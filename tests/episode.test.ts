import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Episode } from "../extensions/debate/episode.ts";

function tone(root: string, hz: number) {
	const file = join(root, hz + ".wav");
	execFileSync("ffmpeg", [
		"-loglevel", "error", "-f", "lavfi", "-i", `sine=f=${hz}:d=1:r=24000`, file,
	]);
	return file;
}

test("Episode exports transcript and playable audio in speaking order", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-test-"));
	try {
		const episode = new Episode(root, "Paper or digital?", 1, ["A", "B"]);
		const first = episode.record("A", "Books!");
		const second = episode.record("B", "Screens!");
		await second(tone(root, 880));
		await first(tone(root, 440));
		const dir = await episode.finish();
		expect(await episode.finish()).toBe(dir);
		expect(episode.hasAudio).toBe(true);
		expect((await readdir(dir)).sort()).toEqual(["episode.mp3", "transcript.md"]);
		const transcript = await readFile(join(dir, "transcript.md"), "utf8");
		expect(transcript).toMatch(/AI simulation.*A.*Books!.*B.*Screens!/s);
		const audio = execFileSync("ffmpeg", [
			"-loglevel", "error", "-i", join(dir, "episode.mp3"), "-f", "s16le", "-",
		]);
		const pcm = new Int16Array(audio.buffer, audio.byteOffset, audio.length / 2);
		expect(pcm.length).toBe(48000);
		const cycles = (samples: Int16Array) =>
			samples.filter((sample, i) => sample > 0 && samples[i - 1] <= 0).length;
		expect(cycles(pcm.slice(0, 24000))).toBeCloseTo(440, -1);
		expect(cycles(pcm.slice(24000))).toBeCloseTo(880, -1);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Muted and partially voiced episodes keep separate transcripts without partial audio", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-test-"));
	try {
		const dirs = new Set<string>();
		for (const partial of [true, false]) {
			const episode = new Episode(root, "Test", 1, ["A", "B"]);
			const first = episode.record("A", "One");
			if (partial) await first(tone(root, 440));
			episode.record("B", "Two");
			const dir = await episode.finish();
			dirs.add(dir);
			expect(episode.hasAudio).toBe(false);
			expect(await readdir(dir)).toEqual(["transcript.md"]);
			expect(await readFile(join(dir, "transcript.md"), "utf8")).toContain("Two");
		}
		expect(dirs.size).toBe(2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
