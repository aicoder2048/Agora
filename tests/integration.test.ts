import { expect, mock, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { AudienceQueue, formatTranscriptSection } from "../extensions/agora/audience.ts";
import { Episode } from "../extensions/agora/episode.ts";
import { formatFactCheckMarkdown } from "../extensions/agora/factcheck.ts";
import { type Boardroom, FORMAT_META, type Pitch, type Salon, salonPhase } from "../extensions/agora/formats.ts";
import { formatVerdictMarkdown } from "../extensions/agora/judge.ts";
import { buildStagePlan, type LearnSession } from "../extensions/agora/learn.ts";
import { loadSpeakers } from "../extensions/agora/speakers.ts";

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

mock.module("@earendil-works/pi-tui", () => ({
	visibleWidth: (text: string) => stripAnsi(text).length,
	truncateToWidth: (text: string, width: number, ellipsis = "…") => {
		const plain = stripAnsi(text);
		if (plain.length <= width) return text;
		return plain.slice(0, Math.max(0, width - ellipsis.length)) + ellipsis;
	},
	wrapTextWithAnsi: (text: string, width: number) => {
		if (!text) return [""];
		const out: string[] = [];
		for (let i = 0; i < text.length; i += Math.max(1, width)) {
			out.push(text.slice(i, i + Math.max(1, width)));
		}
		return out;
	},
	Text: class {
		constructor(public text: string) {}
		render() {
			return [this.text];
		}
		invalidate() {}
	},
}));

const {
	boardroomProgressLine,
	learnProgressLine,
	pitchProgressLine,
	podcastProgressLine,
	progressLine,
	renderBanner,
	renderSpeech,
	salonProgressLine,
} = await import("../extensions/agora/render.ts");

const mockTheme = {
	bold: (s: string) => s,
	fg: (_color: string, s: string) => s,
} as unknown as Theme;

test("Episode exports boardroom transcript with audience, fact-check, and judge appendix sections", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-int-boardroom-"));
	try {
		const episode = new Episode(
			root,
			"Double next-gen compute capex?",
			3,
			["Andrew Ross Sorkin", "Jensen Huang", "Satya Nadella", "Sundar Pichai"],
			"boardroom",
		);
		episode.record("Andrew Ross Sorkin", "Let's open the boardroom session.");
		episode.record("Jensen Huang", "Accelerated computing demand is surging.");

		const queue = new AudienceQueue();
		queue.enqueue("@huang How do you manage power constraints?");
		queue.consumeNext();
		queue.enqueue("Unasked question should not appear");

		episode.addSection("");
		episode.addSection(formatTranscriptSection(queue.all()));
		episode.addSection(
			formatFactCheckMarkdown([
				{
					speaker: "Jensen Huang",
					round: 1,
					items: [{ claim: "Demand doubled YoY", rating: "accurate", note: "Consistent with filings." }],
				},
			]),
		);
		episode.addSection(
			formatVerdictMarkdown([
				{
					judge: "AI Judge",
					winner: "Jensen Huang",
					summary: "Clear strategic framing and concrete numbers.",
					scores: [
						{
							speaker: "Jensen Huang",
							clarity: 9,
							evidence: 8,
							responsiveness: 8,
							persuasion: 9,
							total: 34,
							comment: "Strong execution.",
						},
					],
				},
			]),
		);

		const dir = await episode.finish();
		expect(await readdir(dir)).toEqual(["transcript.md"]);
		const transcript = await readFile(join(dir, "transcript.md"), "utf8");

		for (const expected of [
			"# Agora Boardroom · Double next-gen compute capex?",
			"Format: Boardroom · Agenda items: 3 · Chair: Andrew Ross Sorkin · Executives: Jensen Huang, Satya Nadella, Sundar Pichai",
			"## Audience Questions",
			"(@huang) How do you manage power constraints?",
			"## Fact-Check Log",
			"Demand doubled YoY",
			"## Judges' Scorecard",
			"**Winner:** Jensen Huang",
		]) {
			expect(transcript).toContain(expected);
		}
		expect(transcript).not.toContain("Unasked question should not appear");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Episode exports pitch transcript with founder and investors metadata", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-int-pitch-"));
	try {
		const episode = new Episode(
			root,
			"Autonomous CFO for SMBs",
			2,
			["Andrew Ross Sorkin", "Mark Zuckerberg", "Chamath Palihapitiya", "Bill Gates"],
			"pitch",
		);
		episode.record("Mark Zuckerberg", "We automate SMB finance end-to-end.");
		const dir = await episode.finish();
		const transcript = await readFile(join(dir, "transcript.md"), "utf8");
		expect(transcript).toContain("# Agora Pitch · Autonomous CFO for SMBs");
		expect(transcript).toContain(
			"Format: Pitch · Q&A rounds: 2 · Host: Andrew Ross Sorkin · Founder: Mark Zuckerberg · Investors: Chamath Palihapitiya, Bill Gates",
		);
		expect(transcript).toContain("We automate SMB finance end-to-end.");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("renderBanner renders all 4 formats with proper titles and role labels", () => {
	const debateText = stripAnsi(
		renderBanner({ topic: "Tariffs", rounds: 3, format: "debate", cast: ["trump", "obama"] }, mockTheme)
			.render(90)
			.join("\n"),
	);
	expect(debateText).toContain("今晚辩题");
	expect(debateText).toContain("VS");
	expect(debateText).toContain("共 3 轮");

	const podcastText = stripAnsi(
		renderBanner({ topic: "AI Chips", rounds: 6, format: "podcast", guest: "huang" }, mockTheme)
			.render(90)
			.join("\n"),
	);
	expect(podcastText).toContain("本期播客");
	expect(podcastText).toContain("嘉宾");
	expect(podcastText).toContain("Jensen Huang");

	const boardroomText = stripAnsi(
		renderBanner({ topic: "Capex Plan", rounds: 3, format: "boardroom", cast: ["huang", "nadella", "pichai"] }, mockTheme)
			.render(90)
			.join("\n"),
	);
	expect(boardroomText).toContain("董事会");
	expect(boardroomText).toContain("与会高管");
	expect(boardroomText).toContain("共 3 项议程");

	const pitchText = stripAnsi(
		renderBanner({ topic: "AI CFO", rounds: 2, format: "pitch", cast: ["zuckerberg", "palihapitiya", "gates"] }, mockTheme)
			.render(90)
			.join("\n"),
	);
	expect(pitchText).toContain("创业路演");
	expect(pitchText).toContain("创始人");
	expect(pitchText).toContain("Mark Zuckerberg");
	expect(pitchText).toContain("投资人");
	expect(pitchText).toContain("Chamath Palihapitiya");
	expect(pitchText).toContain("环节");
});

test("renderSpeech renders unit labels for all 4 formats and phaseLabel for pitch", () => {
	const cases = [
		{ format: "debate" as const, expected: "第 1/3 轮" },
		{ format: "podcast" as const, expected: "第 2/6 问" },
		{ format: "boardroom" as const, expected: "第 1/3 议程" },
		{ format: "pitch" as const, phaseLabel: "创始人路演", expected: "创始人路演 · 第 1/4 环节" },
	];

	for (const c of cases) {
		const rendered = stripAnsi(
			renderSpeech(
				{
					speaker: "huang",
					text: "Sample speech content.",
					round: c.format === "podcast" ? 2 : 1,
					rounds: c.format === "podcast" ? 6 : c.format === "pitch" ? 4 : 3,
					format: c.format,
					phaseLabel: c.phaseLabel,
				},
				false,
				mockTheme,
			)
				.render(90)
				.join("\n"),
		);
		expect(rendered).toContain("Jensen Huang");
		expect(rendered).toContain(c.expected);
		expect(rendered).toContain("Sample speech content.");
	}
});

test("boardroomProgressLine and pitchProgressLine track progress cleanly", () => {
	const boardroom: Boardroom = {
		topic: "Capex",
		rounds: 2,
		cast: ["huang", "nadella"],
		speeches: [{ speaker: "huang", question: "Q1", text: "A1" }],
	};
	const brLine = stripAnsi(boardroomProgressLine(boardroom, false, mockTheme));
	expect(brLine).toContain("第 1/2 议程");
	expect(brLine).toContain("🔇 语音关");

	const pitch: Pitch = {
		topic: "AI CFO",
		rounds: 1,
		cast: ["zuckerberg", "palihapitiya", "gates"],
		speeches: [{ speaker: "zuckerberg", question: "Pitch?", text: "Here is our pitch." }],
	};
	const pitchQaLine = stripAnsi(pitchProgressLine(pitch, true, mockTheme));
	expect(pitchQaLine).toContain("问答第 1/1 轮");
	expect(pitchQaLine).toContain("🔊 语音开");
});

test("FORMAT_META registers learn format with expected metadata and prompt files", async () => {
	expect(FORMAT_META.learn).toMatchObject({
		id: "learn",
		title: "学习播客",
		command: "/learn",
		hostPrompt: "prompts/learn-host.md",
		guestPrompt: "prompts/learn-guest.md",
		guestAppendPrompt: "prompts/learn-guest.md",
		unit: "步",
		defaultRounds: 8,
		maxRounds: 20,
		minParticipants: 1,
		maxParticipants: 1,
	});
	expect(await Bun.file(new URL("../prompts/learn-host.md", import.meta.url)).exists()).toBe(true);
	expect(await Bun.file(new URL("../prompts/learn-guest.md", import.meta.url)).exists()).toBe(true);
});

test("Episode exports learn transcript along with study-notes.md and quiz.md extra files", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-int-learn-"));
	try {
		const episode = new Episode(
			root,
			"Reinforcement Learning from First Principles",
			4,
			["Andrew Ross Sorkin", "Demis Hassabis"],
			"learn",
		);
		episode.record("Andrew Ross Sorkin", "Welcome to Agora Learn.");
		episode.record("Demis Hassabis", "Think of an agent learning through reward signals [S1].");
		episode.addSection("## Sources & References\n\n- **[S1]** rl-notes.md — `rl-notes.md`");
		episode.addExtraFile("study-notes.md", "# Study Notes · Reinforcement Learning\n\n## Summary\n\nKey ideas.");
		episode.addExtraFile("quiz.md", "# Self-Check Quiz · Reinforcement Learning\n\n1. What is a reward signal?");

		const dir = await episode.finish();
		const files = (await readdir(dir)).sort();
		expect(files).toEqual(["quiz.md", "study-notes.md", "transcript.md"]);

		const transcript = await readFile(join(dir, "transcript.md"), "utf8");
		expect(transcript).toContain("# Agora Learn · Reinforcement Learning from First Principles");
		expect(transcript).toContain(
			"Format: Learn · Scheduled stages: 4 · Host: Andrew Ross Sorkin · Expert: Demis Hassabis",
		);
		expect(transcript).toContain("## Sources & References");

		const notes = await readFile(join(dir, "study-notes.md"), "utf8");
		expect(notes).toContain("# Study Notes · Reinforcement Learning");

		const quiz = await readFile(join(dir, "quiz.md"), "utf8");
		expect(quiz).toContain("# Self-Check Quiz · Reinforcement Learning");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("renderBanner, renderSpeech, and learnProgressLine render learn format properly", () => {
	const banner = stripAnsi(
		renderBanner({ topic: "Attention Is All You Need", rounds: 4, format: "learn", guest: "hassabis" }, mockTheme)
			.render(90)
			.join("\n"),
	);
	expect(banner).toContain("本期学习播客");
	expect(banner).toContain("Demis Hassabis");
	expect(banner).toContain("共 4 个阶段");

	const speech = stripAnsi(
		renderSpeech(
			{
				speaker: "hassabis",
				text: "Self-attention lets every token attend to every other token.",
				round: 1,
				rounds: 4,
				format: "learn",
				phaseLabel: "Intuition",
			},
			false,
			mockTheme,
		)
			.render(90)
			.join("\n"),
	);
	expect(speech).toContain("Demis Hassabis");
	expect(speech).toContain("Intuition · 第 1/4 步");

	const learnSession: LearnSession = {
		topic: "Attention Is All You Need",
		guest: "hassabis",
		turns: 4,
		stages: buildStagePlan(4),
		config: { level: "intermediate", duration: 10, style: "socratic" },
		speeches: [{ speaker: "hassabis", question: "Q1", text: "A1" }],
	};
	const progress = stripAnsi(learnProgressLine(learnSession, true, mockTheme));
	expect(progress).toContain("●○○○");
	expect(progress).toContain("第 2/4 步 · Mechanics");
	expect(progress).toContain("🔊 语音开");

	const finishedSession: LearnSession = {
		...learnSession,
		speeches: Array.from({ length: 4 }, (_, i) => ({ speaker: "hassabis", question: `Q${i + 1}`, text: `A${i + 1}` })),
	};
	const finishedProgress = stripAnsi(learnProgressLine(finishedSession, false, mockTheme));
	expect(finishedProgress).toContain("●●●●");
	expect(finishedProgress).toContain("总结");
	expect(finishedProgress).toContain("🔇 语音关");
});

test("personas.example.json loads feynman, buffett, munger, and jobs cleanly for learn mode", () => {
	const speakers = loadSpeakers("personas.example.json");
	expect(speakers.feynman.name).toBe("Richard Feynman");
	expect(speakers.buffett.name).toBe("Warren Buffett");
	expect(speakers.munger.name).toBe("Charlie Munger");
	expect(speakers.jobs.name).toBe("Steve Jobs");

	const learnProc = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { FORMAT, SPEAKER_IDS, SPEAKERS } from "./extensions/agora/speakers.ts";
			console.log(JSON.stringify([FORMAT, SPEAKER_IDS, SPEAKERS[SPEAKER_IDS[0]].name]));
			`,
		],
		{
			cwd: new URL("..", import.meta.url).pathname,
			env: {
				...process.env,
				AGORA_PERSONAS: "personas.example.json",
				AGORA_FORMAT: "learn",
				AGORA_GUEST: "munger",
			},
		},
	);
	expect(learnProc.exitCode).toBe(0);
	expect(JSON.parse(learnProc.stdout.toString())).toEqual(["learn", ["munger"], "Charlie Munger"]);
});

test("Episode exports salon transcript with host and panelists metadata", async () => {
	const root = await mkdtemp(join(tmpdir(), "agora-int-salon-"));
	try {
		const episode = new Episode(
			root,
			"What makes great scientific taste?",
			3,
			["Andrew Ross Sorkin", "Jensen Huang", "Demis Hassabis", "Bill Gates"],
			"salon",
		);
		episode.record("Andrew Ross Sorkin", "Welcome to tonight's roundtable salon.");
		episode.record("Demis Hassabis", "Taste is choosing the right problem before the field notices.");

		const dir = await episode.finish();
		expect(await readdir(dir)).toEqual(["transcript.md"]);
		const transcript = await readFile(join(dir, "transcript.md"), "utf8");
		expect(transcript).toContain("# Agora Salon · What makes great scientific taste?");
		expect(transcript).toContain(
			"Format: Salon · Rounds: 3 · Host: Andrew Ross Sorkin · Panelists: Jensen Huang, Demis Hassabis, Bill Gates",
		);
		expect(transcript).toContain("Taste is choosing the right problem before the field notices.");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("renderBanner, renderSpeech, and salonProgressLine render salon format properly", () => {
	const banner = stripAnsi(
		renderBanner(
			{ topic: "The future of human creativity", rounds: 3, format: "salon", cast: ["huang", "hassabis", "gates"] },
			mockTheme,
		)
			.render(90)
			.join("\n"),
	);
	expect(banner).toContain("圆桌沙龙");
	expect(banner).toContain("沙龙嘉宾");
	expect(banner).toContain("Jensen Huang · Demis Hassabis");
	expect(banner).toContain("Bill Gates");
	expect(banner).toContain("主持人 Andrew Ross Sorkin · 共 3 轮");

	const speech = stripAnsi(
		renderSpeech(
			{
				speaker: "hassabis",
				text: "Building on Jensen's point, creativity thrives at the intersection of disciplines.",
				round: 2,
				rounds: 3,
				format: "salon",
				phaseLabel: salonPhase(2, 3),
			},
			false,
			mockTheme,
		)
			.render(90)
			.join("\n"),
	);
	expect(speech).toContain("Demis Hassabis");
	expect(speech).toContain(`${salonPhase(2, 3)} · 第 2/3 轮`);

	const salon: Salon = {
		topic: "The future of human creativity",
		rounds: 2,
		cast: ["huang", "hassabis", "gates"],
		speeches: [{ speaker: "huang", question: "Q1", text: "A1" }],
	};
	const progress = stripAnsi(salonProgressLine(salon, true, mockTheme));
	expect(progress).toContain("●○○ ○○○");
	expect(progress).toContain(`第 1/2 轮（${salonPhase(1, 2)}）`);
	expect(progress).toContain("🔊 语音开");

	const finishedSalon: Salon = {
		...salon,
		speeches: Array.from({ length: 6 }, (_, i) => ({
			speaker: salon.cast[i % salon.cast.length],
			question: `Q${i + 1}`,
			text: `A${i + 1}`,
		})),
	};
	const finishedProgress = stripAnsi(salonProgressLine(finishedSalon, false, mockTheme));
	expect(finishedProgress).toContain("●●● ●●●");
	expect(finishedProgress).toContain("总结");
	expect(finishedProgress).toContain("🔇 语音关");
});

test("all 6 progress line helpers render optional telemetry suffix while preserving backward compatibility", () => {
	const telemetryWithCost = { turns: 2, totalTokens: 1400, totalCost: 0.012, totalLatencyMs: 4200 };
	const telemetryNoCost = { turns: 1, totalTokens: 650, totalCost: 0, totalLatencyMs: 1250 };
	const emptyTelemetry = { turns: 0, totalTokens: 0, totalCost: 0, totalLatencyMs: 0 };

	const debate = { topic: "AI", rounds: 2, speeches: [{ speaker: "trump", question: "Q1", text: "A1" }] };
	const podcast = { topic: "AI", guest: "huang", turns: 3, speeches: [{ speaker: "huang", question: "Q1", text: "A1" }] };
	const boardroom: Boardroom = {
		topic: "Capex",
		rounds: 2,
		cast: ["huang", "nadella"],
		speeches: [{ speaker: "huang", question: "Q1", text: "A1" }],
	};
	const pitch: Pitch = {
		topic: "AI CFO",
		rounds: 1,
		cast: ["zuckerberg", "palihapitiya"],
		speeches: [{ speaker: "zuckerberg", question: "Q1", text: "A1" }],
	};
	const learnSession: LearnSession = {
		topic: "Attention",
		guest: "hassabis",
		turns: 4,
		stages: buildStagePlan(4),
		config: { level: "intermediate", duration: 10, style: "socratic" },
		speeches: [{ speaker: "hassabis", question: "Q1", text: "A1" }],
	};
	const salon: Salon = {
		topic: "Creativity",
		rounds: 2,
		cast: ["huang", "hassabis"],
		speeches: [{ speaker: "huang", question: "Q1", text: "A1" }],
	};

	// Omitted or 0-turn telemetry produces identical output
	expect(progressLine(debate, false, mockTheme, emptyTelemetry)).toBe(progressLine(debate, false, mockTheme));
	expect(podcastProgressLine(podcast, false, mockTheme, emptyTelemetry)).toBe(podcastProgressLine(podcast, false, mockTheme));

	// With turns > 0 and cost > 0
	for (const rendered of [
		stripAnsi(progressLine(debate, false, mockTheme, telemetryWithCost)),
		stripAnsi(podcastProgressLine(podcast, true, mockTheme, telemetryWithCost)),
		stripAnsi(boardroomProgressLine(boardroom, false, mockTheme, telemetryWithCost)),
		stripAnsi(pitchProgressLine(pitch, true, mockTheme, telemetryWithCost)),
		stripAnsi(learnProgressLine(learnSession, true, mockTheme, telemetryWithCost)),
		stripAnsi(salonProgressLine(salon, false, mockTheme, telemetryWithCost)),
	]) {
		expect(rendered).toContain("· 1.4k tok · 4.2s · $0.012");
	}

	// With turns > 0 and cost === 0 (no $ cost suffix)
	const noCostRendered = stripAnsi(progressLine(debate, false, mockTheme, telemetryNoCost));
	expect(noCostRendered).toContain("· 650 tok · 1.3s");
	expect(noCostRendered).not.toContain("$");
});

test("bun build compiles extensions/agora/index.ts cleanly", async () => {
	const outdir = await mkdtemp(join(tmpdir(), "agora-build-"));
	try {
		const proc = Bun.spawnSync(
			[
				process.execPath,
				"build",
				"--target=bun",
				"--external=@earendil-works/*",
				"--external=typebox",
				"--no-bundle",
				"--outdir",
				outdir,
				"extensions/agora/index.ts",
			],
			{ cwd: new URL("..", import.meta.url).pathname },
		);
		expect(proc.exitCode).toBe(0);
	} finally {
		await rm(outdir, { recursive: true, force: true });
	}
});

test("bun build compiles speaker-tools.ts cleanly", async () => {
	const outdir = await mkdtemp(join(tmpdir(), "agora-build-st-"));
	try {
		const proc = Bun.spawnSync(
			[
				process.execPath,
				"build",
				"--target=bun",
				"--external=@earendil-works/*",
				"--external=typebox",
				"--no-bundle",
				"--outdir",
				outdir,
				"extensions/agora/speaker-tools.ts",
			],
			{ cwd: new URL("..", import.meta.url).pathname },
		);
		expect(proc.exitCode).toBe(0);
	} finally {
		await rm(outdir, { recursive: true, force: true });
	}
});

test("Whiteboard markdown attaches to Episode transcript export", async () => {
	const { Whiteboard } = await import("../extensions/agora/whiteboard.ts");
	const root = await mkdtemp(join(tmpdir(), "agora-int-wb-"));
	try {
		const wb = new Whiteboard();
		wb.add("claim", "Open models will win on cost.", "huang");
		wb.add("question", "Who pays for safety evals?");
		const episode = new Episode(root, "Open vs closed", 2, ["Andrew Ross Sorkin", "Jensen Huang"], "salon");
		episode.record("Andrew Ross Sorkin", "Welcome.");
		const md = wb.formatMarkdown();
		expect(md).not.toBe("");
		episode.addSection(md);
		const dir = await episode.finish();
		const transcript = await readFile(join(dir, "transcript.md"), "utf8");
		expect(transcript).toContain("Whiteboard");
		expect(transcript).toContain("Open models will win on cost.");
		expect(transcript).toContain("Who pays for safety evals?");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
