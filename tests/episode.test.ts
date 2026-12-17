import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Episode, type EpisodeMeta } from "../extensions/agora/episode.ts";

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

test("Episode writes meta.json with aggregated totals and per-turn telemetry", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-meta-test-"));
	try {
		const episode = new Episode(
			root,
			"Should AI weights be open?",
			2,
			["Andrew Ross Sorkin", "Jensen Huang", "Dario Amodei"],
			"debate",
		);
		episode.record("Jensen Huang", "Open models accelerate global innovation.");
		episode.addTelemetry({
			speaker: "huang",
			speakerName: "Jensen Huang",
			model: "anthropic/claude-sonnet-4-6",
			round: 1,
			latencyMs: 1850,
			inputTokens: 600,
			outputTokens: 250,
			totalTokens: 850,
			cost: 0.0045,
		});
		episode.record("Dario Amodei", "Frontier safety requires careful release norms.");
		episode.addTelemetry({
			speaker: "amodei",
			speakerName: "Dario Amodei",
			model: "openai-codex/gpt-5.4",
			round: 1,
			latencyMs: 2350,
			inputTokens: 400,
			outputTokens: 150,
			cost: 0.0075,
		});

		const dir = await episode.finish();
		expect((await readdir(dir)).sort()).toEqual(["meta.json", "transcript.md"]);

		const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as EpisodeMeta;
		expect(meta.format).toBe("debate");
		expect(meta.topic).toBe("Should AI weights be open?");
		expect(meta.rounds).toBe(2);
		expect(meta.participants).toEqual(["Andrew Ross Sorkin", "Jensen Huang", "Dario Amodei"]);
		expect(typeof meta.startedAt).toBe("string");
		expect(typeof meta.finishedAt).toBe("string");
		expect(meta.durationMs).toBeGreaterThanOrEqual(0);
		expect(meta.totals).toEqual({
			turns: 2,
			latencyMs: 4200,
			inputTokens: 1000,
			outputTokens: 400,
			totalTokens: 1400,
			cost: 0.012,
		});
		expect(meta.turns).toHaveLength(2);
		expect(meta.turns[0].speaker).toBe("huang");
		expect(meta.turns[1].speaker).toBe("amodei");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Episode creates human-readable local-time folder names with format and topic slug", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-slug-test-"));
	try {
		const ep1 = new Episode(root, "Agora v2.0 Crash Course!", 4, ["Sorkin", "Huang"], "learn");
		ep1.record("Sorkin", "Welcome.");
		const dir1 = await ep1.finish();
		const name1 = dir1.split("/").pop()!;
		expect(name1).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}_learn_agora-v2-0-crash-course$/);

		// Same topic in the same minute gets a clean -2 suffix instead of colliding
		const ep2 = new Episode(root, "Agora v2.0 Crash Course!", 4, ["Sorkin", "Huang"], "learn");
		ep2.record("Sorkin", "Welcome again.");
		const dir2 = await ep2.finish();
		const name2 = dir2.split("/").pop()!;
		expect(name2).toBe(`${name1}-2`);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
