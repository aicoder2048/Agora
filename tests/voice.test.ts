import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODERATOR, SPEAKERS } from "../extensions/agora/speakers.ts";
import { VoicePlayer } from "../extensions/agora/voice.ts";

test("Qwen 复用进程，按发言顺序播放；一段合成失败改用 edge-tts，edge 也失败才关闭语音", async () => {
	const bin = await mkdtemp(join(tmpdir(), "debate-test-"));
	const { PATH, AGORA_VOICE } = process.env;
	const errors: string[] = [];
	const player = new VoicePlayer((error) => errors.push(error));
	try {
		await writeFile(join(bin, "uv"), `#!/usr/bin/env python3
import json, os, sys
for line in sys.stdin:
    request = json.loads(line)
    if "失败" in request["text"]:
        print('{"error":"缺少录音"}', flush=True)
        continue
    with open(request["output"], "w") as f:
        print(os.getpid(), request["slot"], request["voice"], request["text"], file=f)
    print('{"ok":true}', flush=True)
`, { mode: 0o700 });
		await writeFile(join(bin, "afplay"), '#!/bin/sh\ncat "$1" >> "$(dirname "$0")/played"\n', { mode: 0o700 });
		process.env.PATH = bin + ":" + PATH;
		process.env.AGORA_VOICE = "qwen";
		player.enabled = true;
		player.say("**提问**", MODERATOR.voice);
		player.say("回答", SPEAKERS.trump.voice);
		await player.idle();
		expect(errors).toEqual([]);
		const played = await readFile(join(bin, "played"), "utf8");
		expect(played).toMatch(/^(\d+) moderator ryan 提问\n\1 trump uncle_fu 回答\n$/);
		// qwen 合成一段失败：这一段改用 edge-tts，语音不关闭，节目照样有完整录音。
		await writeFile(join(bin, "edge-tts"), `#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in --file) f="$2"; shift 2;; --write-media) o="$2"; shift 2;; *) shift;; esac; done
if grep -q 彻底失败 "$f"; then echo "edge offline" >&2; exit 1; fi
printf 'edge ' > "$o"; cat "$f" >> "$o"; echo >> "$o"
`, { mode: 0o700 });
		await writeFile(join(bin, "ffmpeg"), `#!/bin/sh
for a in "$@"; do last="$a"; done
while [ $# -gt 0 ]; do case "$1" in -i) i="$2"; shift 2;; *) shift;; esac; done
cp "$i" "$last"
`, { mode: 0o700 });
		player.say("失败", SPEAKERS.obama.voice);
		await player.idle();
		expect(player.enabled).toBe(true);
		expect(errors).toEqual(["qwen 合成失败，这一段改用 edge-tts：Qwen3-TTS：缺少录音"]);
		expect(await readFile(join(bin, "played"), "utf8")).toEndWith("edge 失败\n");

		// edge-tts 也失败，才关闭语音。
		player.say("彻底失败", SPEAKERS.obama.voice);
		await player.idle();
		expect(player.enabled).toBe(false);
		expect(errors.at(-1)).toStartWith("语音已关闭：");
	} finally {
		player.stop();
		process.env.PATH = PATH;
		if (AGORA_VOICE === undefined) delete process.env.AGORA_VOICE;
		else process.env.AGORA_VOICE = AGORA_VOICE;
		await rm(bin, { recursive: true, force: true });
	}
});

test("prewarm 提前启动 Qwen 并发送 warmup 请求，后续 say 复用同一进程", async () => {
	const bin = await mkdtemp(join(tmpdir(), "debate-prewarm-"));
	const { PATH, AGORA_VOICE } = process.env;
	const errors: string[] = [];
	const player = new VoicePlayer((error) => errors.push(error));
	try {
		await writeFile(join(bin, "uv"), `#!/usr/bin/env python3
import json, os, sys
log = os.path.join(os.path.dirname(sys.argv[0]), "requests.jsonl")
for line in sys.stdin:
    request = json.loads(line)
    with open(log, "a") as f:
        f.write(json.dumps({"pid": os.getpid(), "req": request}) + "\\n")
    if request.get("warmup"):
        print('{"ok":true,"warmed":true}', flush=True)
        continue
    with open(request["output"], "w") as f:
        print(os.getpid(), request["slot"], request["text"], file=f)
    print('{"ok":true}', flush=True)
`, { mode: 0o700 });
		await writeFile(join(bin, "afplay"), '#!/bin/sh\ncat "$1" >> "$(dirname "$0")/played"\n', { mode: 0o700 });
		process.env.PATH = bin + ":" + PATH;
		process.env.AGORA_VOICE = "qwen";

		// 未启用时 prewarm 不应启动进程
		player.enabled = false;
		player.prewarm(["moderator"]);

		// 非 qwen 模式时 prewarm 不应启动进程
		player.enabled = true;
		process.env.AGORA_VOICE = "edge";
		player.prewarm(["moderator"]);

		// 启用且为 qwen 时发送 warmup，随后 say 复用同一进程
		process.env.AGORA_VOICE = "qwen";
		player.prewarm(["moderator", "trump"]);
		player.say("Hello", MODERATOR.voice);
		await player.idle();

		expect(errors).toEqual([]);
		const records = (await readFile(join(bin, "requests.jsonl"), "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(records).toHaveLength(2);
		expect(records[0].req).toEqual({ warmup: true, slots: ["moderator", "trump"] });
		expect(records[1].req.slot).toBe("moderator");
		expect(records[1].req.text).toBe("Hello");
		expect(records[0].pid).toBe(records[1].pid);
	} finally {
		player.stop();
		process.env.PATH = PATH;
		if (AGORA_VOICE === undefined) delete process.env.AGORA_VOICE;
		else process.env.AGORA_VOICE = AGORA_VOICE;
		await rm(bin, { recursive: true, force: true });
	}
});

test("prewarm 失败时通过 onError 报告且不崩溃，stop 中止时不报错", async () => {
	const bin = await mkdtemp(join(tmpdir(), "debate-prewarm-err-"));
	const { PATH, AGORA_VOICE } = process.env;
	const errors: string[] = [];
	let notifyError: (() => void) | undefined;
	const player = new VoicePlayer((error) => {
		errors.push(error);
		notifyError?.();
	});
	try {
		await writeFile(join(bin, "uv"), `#!/usr/bin/env python3
import json, sys, time
for line in sys.stdin:
    request = json.loads(line)
    if request.get("slots") == ["fail"]:
        print('{"error":"模型加载失败"}', flush=True)
    else:
        time.sleep(5)
        print('{"ok":true,"warmed":true}', flush=True)
`, { mode: 0o700 });
		process.env.PATH = bin + ":" + PATH;
		process.env.AGORA_VOICE = "qwen";
		player.enabled = true;

		const gotError = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("等待 prewarm 错误超时")), 3000);
			notifyError = () => {
				clearTimeout(timer);
				resolve();
			};
		});
		player.prewarm(["fail"]);
		await gotError;
		expect(errors).toEqual(["语音预热失败：Qwen3-TTS：模型加载失败"]);
		expect(player.enabled).toBe(true);

		// stop 中止进行中的 prewarm 不应再触发 onError
		player.stop();
		errors.length = 0;
		notifyError = undefined;
		player.prewarm(["slow"]);
		player.stop();
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(errors).toEqual([]);
	} finally {
		player.stop();
		process.env.PATH = PATH;
		if (AGORA_VOICE === undefined) delete process.env.AGORA_VOICE;
		else process.env.AGORA_VOICE = AGORA_VOICE;
		await rm(bin, { recursive: true, force: true });
	}
});

test("say 过滤 [S#] 来源引用标记，且无头录制模式（playback=false）在 idle 前完成保存而不调用 afplay", async () => {
	const bin = await mkdtemp(join(tmpdir(), "debate-citations-"));
	const { PATH, AGORA_VOICE } = process.env;
	const errors: string[] = [];
	const saved: string[] = [];
	const player = new VoicePlayer((error) => errors.push(error));
	try {
		await writeFile(join(bin, "uv"), `#!/usr/bin/env python3
import json, sys
for line in sys.stdin:
    request = json.loads(line)
    with open(request["output"], "w") as f:
        f.write(request["text"])
    print('{"ok":true}', flush=True)
`, { mode: 0o700 });
		await writeFile(join(bin, "afplay"), '#!/bin/sh\necho "SHOULD_NOT_PLAY" >&2\nexit 1\n', { mode: 0o700 });
		process.env.PATH = bin + ":" + PATH;
		process.env.AGORA_VOICE = "qwen";
		player.enabled = true;
		player.playback = false;

		player.say("[S1][S2]", MODERATOR.voice, async (file) => {
			saved.push(await readFile(file, "utf8"));
		});
		player.say("Pick **Learn** for structured lessons [S1][S2] and notes [S3–S5].", MODERATOR.voice, async (file) => {
			saved.push(await readFile(file, "utf8"));
		});
		await player.idle();

		expect(errors).toEqual([]);
		expect(saved).toEqual(["Pick Learn for structured lessons and notes."]);
	} finally {
		player.stop();
		process.env.PATH = PATH;
		if (AGORA_VOICE === undefined) delete process.env.AGORA_VOICE;
		else process.env.AGORA_VOICE = AGORA_VOICE;
		await rm(bin, { recursive: true, force: true });
	}
});
