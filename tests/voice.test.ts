import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODERATOR, SPEAKERS } from "../extensions/debate/speakers.ts";
import { VoicePlayer } from "../extensions/debate/voice.ts";

test("Qwen 复用进程，按发言顺序播放，合成失败时关闭语音", async () => {
	const bin = await mkdtemp(join(tmpdir(), "debate-test-"));
	const { PATH, DEBATE_VOICE } = process.env;
	const errors: string[] = [];
	const player = new VoicePlayer((error) => errors.push(error));
	try {
		await writeFile(join(bin, "uv"), `#!/usr/bin/env python3
import json, os, sys
for line in sys.stdin:
    request = json.loads(line)
    if request["text"] == "失败":
        print('{"error":"缺少录音"}', flush=True)
        continue
    with open(request["output"], "w") as f:
        print(os.getpid(), request["slot"], request["voice"], request["text"], file=f)
    print('{"ok":true}', flush=True)
`, { mode: 0o700 });
		await writeFile(join(bin, "afplay"), '#!/bin/sh\ncat "$1" >> "$(dirname "$0")/played"\n', { mode: 0o700 });
		process.env.PATH = bin + ":" + PATH;
		process.env.DEBATE_VOICE = "qwen";
		player.enabled = true;
		player.say("**提问**", MODERATOR.voice);
		player.say("回答", SPEAKERS.trump.voice);
		await player.idle();
		expect(errors).toEqual([]);
		const played = await readFile(join(bin, "played"), "utf8");
		expect(played).toMatch(/^(\d+) moderator ryan 提问\n\1 trump uncle_fu 回答\n$/);
		player.say("失败", SPEAKERS.obama.voice);
		await player.idle();
		expect(player.enabled).toBe(false);
		expect(errors).toEqual(["语音已关闭：Qwen3-TTS：缺少录音"]);
	} finally {
		player.stop();
		process.env.PATH = PATH;
		if (DEBATE_VOICE === undefined) delete process.env.DEBATE_VOICE;
		else process.env.DEBATE_VOICE = DEBATE_VOICE;
		await rm(bin, { recursive: true, force: true });
	}
});
