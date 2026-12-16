import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Episode } from "../extensions/debate/episode.ts";
import {
	assertCanInterview,
	buildGuestMessage,
	currentTurn,
	DEFAULT_TURNS,
	isPodcastFinished,
	MAX_TURNS,
	nextPodcastStep,
	parsePodcastArgs,
	type Podcast,
} from "../extensions/debate/podcast.ts";
import { parseCast, parseFormat, parseGuest, type SpeakerId } from "../extensions/debate/speakers.ts";

const podcast = (turns: number, count: number, guest: SpeakerId = "huang"): Podcast => ({
	topic: "算力变便宜之后",
	guest,
	turns,
	speeches: Array.from({ length: count }, (_, i) => ({
		speaker: guest,
		question: `问${i}`,
		text: `答${i}`,
	})),
});

function tone(root: string, hz: number) {
	const file = join(root, hz + ".wav");
	execFileSync("ffmpeg", [
		"-loglevel", "error", "-f", "lavfi", "-i", `sine=f=${hz}:d=1:r=24000`, file,
	]);
	return file;
}

test("选择播客嘉宾与格式校验，辩论名单仍拒绝单人", () => {
	expect(parseGuest()).toBe("huang");
	expect(parseGuest(" huang ")).toBe("huang");
	expect(parseGuest("rubio")).toBe("rubio");
	for (const guest of ["", "   ", "huang,rubio", "moderator", "unknown", "constructor"]) {
		expect(() => parseGuest(guest)).toThrow();
	}

	expect(parseFormat()).toBe("debate");
	expect(parseFormat("debate")).toBe("debate");
	expect(parseFormat(" podcast ")).toBe("podcast");
	for (const format of ["", "interview", "panel"]) {
		expect(() => parseFormat(format)).toThrow();
	}

	expect(() => parseCast("huang")).toThrow();
});

test("播客环境变量只激活单嘉宾名单", () => {
	const result = Bun.spawnSync([process.execPath, "-e", `
		import { FORMAT, SPEAKER_IDS } from "./extensions/debate/speakers.ts";
		console.log(JSON.stringify([FORMAT, SPEAKER_IDS]));
	`], {
		cwd: new URL("..", import.meta.url).pathname,
		env: { ...process.env, AGORA_FORMAT: "podcast", AGORA_GUEST: "huang" },
	});
	expect(result.exitCode).toBe(0);
	expect(JSON.parse(result.stdout.toString())).toEqual(["podcast", ["huang"]]);
});

test("解析播客参数：默认问题数、指定问题数、年份开头和越界报错", () => {
	expect(DEFAULT_TURNS).toBe(6);
	expect(MAX_TURNS).toBe(20);
	expect(parsePodcastArgs("算力变便宜之后")).toEqual({ topic: "算力变便宜之后", turns: 6 });
	expect(parsePodcastArgs("8 算力变便宜之后")).toEqual({ topic: "算力变便宜之后", turns: 8 });
	expect(parsePodcastArgs("2028年AI会怎样")).toEqual({ topic: "2028年AI会怎样", turns: 6 });
	for (const args of ["", "6", "0 算力", "21 算力"]) {
		expect(() => parsePodcastArgs(args)).toThrow();
	}
});

test("播客问题进度、嘉宾校验与结束指引", () => {
	expect(() => assertCanInterview(undefined, "huang")).toThrow("还没有开始");
	expect(() => assertCanInterview(podcast(3, 0, "huang"), "rubio")).toThrow();
	expect(() => assertCanInterview(podcast(3, 0, "huang"), "huang")).not.toThrow();

	const first = podcast(3, 0);
	expect(currentTurn(first)).toBe(1);
	expect(isPodcastFinished(first)).toBe(false);
	expect(nextPodcastStep(first)).toContain("1/3");

	const last = podcast(3, 2);
	expect(currentTurn(last)).toBe(3);
	expect(isPodcastFinished(last)).toBe(false);
	expect(nextPodcastStep(last)).toContain("3/3");
	expect(nextPodcastStep(last)).toContain("最后一个问题");

	const done = podcast(3, 3);
	expect(currentTurn(done)).toBe(3);
	expect(isPodcastFinished(done)).toBe(true);
	expect(() => assertCanInterview(done, "huang")).toThrow("已经结束");
	expect(nextPodcastStep(done)).toContain("总结");
});

test("嘉宾消息包含完整问答记录与当前问题，不含辩论结辩指令", () => {
	const message = buildGuestMessage(podcast(2, 1, "huang"), "您怎么看？");
	for (const part of [
		"算力变便宜之后",
		"Andrew Ross Sorkin",
		"Jensen Huang",
		"[主持人] 问0",
		"[Jensen Huang] 答0",
		"[主持人] 您怎么看？",
	]) {
		expect(message).toContain(part);
	}
	expect(message).not.toContain("最后一次发言");
});

test("Podcast episode exports transcript metadata and playable audio", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-podcast-test-"));
	try {
		const episode = new Episode(root, "Cheap compute", 2, ["Andrew Ross Sorkin", "Jensen Huang"], "podcast");
		const hostLine = episode.record("Andrew Ross Sorkin", "Welcome to the show.");
		const guestLine = episode.record("Jensen Huang", "Great to be here.");
		await guestLine(tone(root, 880));
		await hostLine(tone(root, 440));

		const dir = await episode.finish();
		expect(episode.hasAudio).toBe(true);
		expect((await readdir(dir)).sort()).toEqual(["episode.mp3", "transcript.md"]);

		const transcript = await readFile(join(dir, "transcript.md"), "utf8");
		for (const part of [
			"Podcast",
			"AI simulation",
			"Scheduled questions: 2",
			"Host: Andrew Ross Sorkin",
			"Guest: Jensen Huang",
			"Welcome to the show.",
			"Great to be here.",
		]) {
			expect(transcript).toContain(part);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Muted and partially voiced podcast episodes export transcript only", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-podcast-test-"));
	try {
		for (const partial of [false, true]) {
			const episode = new Episode(root, "Cheap compute", 2, ["Andrew Ross Sorkin", "Jensen Huang"], "podcast");
			const hostLine = episode.record("Andrew Ross Sorkin", "First question.");
			if (partial) await hostLine(tone(root, 440));
			episode.record("Jensen Huang", "First answer.");

			const dir = await episode.finish();
			expect(episode.hasAudio).toBe(false);
			expect(await readdir(dir)).toEqual(["transcript.md"]);
			const transcript = await readFile(join(dir, "transcript.md"), "utf8");
			expect(transcript).toContain("Podcast");
			expect(transcript).toContain("Host: Andrew Ross Sorkin");
			expect(transcript).toContain("Guest: Jensen Huang");
			expect(transcript).toContain("First answer.");
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("播客主持人和嘉宾提示词文件存在并包含核心约定", async () => {
	const hostPrompt = await Bun.file(new URL("../prompts/podcast-host.md", import.meta.url)).text();
	expect(hostPrompt).toContain("AI 模拟");
	expect(hostPrompt).toContain("speak");

	const guestPrompt = await Bun.file(new URL("../prompts/podcast-guest.md", import.meta.url)).text();
	expect(guestPrompt).toContain("one-on-one podcast");
	expect(guestPrompt).toContain("the host");
});
