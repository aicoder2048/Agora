import { expect, test } from "bun:test";
import {
	assertCanLearnSpeak,
	buildLearnGuestMessage,
	buildLearnStartPrompt,
	buildStagePlan,
	currentLearnStage,
	currentLearnTurn,
	DEFAULT_LEARN_DURATION,
	DEFAULT_LEARN_LEVEL,
	DEFAULT_LEARN_STYLE,
	DEFAULT_LEARN_TURNS,
	durationToTurns,
	isLearnFinished,
	MAX_LEARN_TURNS,
	nextLearnStep,
	parseLearnArgs,
	parseLearnDuration,
	parseLearnLevel,
	parseLearnStyle,
	type LearnConfig,
	type LearnSession,
} from "../extensions/debate/learn.ts";
import type { SpeakerId } from "../extensions/debate/speakers.ts";

function makeSession(
	turns: number,
	spokenCount: number,
	options: { guest?: SpeakerId; config?: Partial<LearnConfig>; topic?: string } = {},
): LearnSession {
	const guest = options.guest ?? "huang";
	const config: LearnConfig = {
		level: "intermediate",
		duration: 30,
		style: "socratic",
		...options.config,
	};
	return {
		topic: options.topic ?? "How Transformer attention works",
		guest,
		turns,
		stages: buildStagePlan(turns),
		config,
		speeches: Array.from({ length: spokenCount }, (_, i) => ({
			speaker: guest,
			question: `Question ${i + 1}`,
			text: `Answer ${i + 1}`,
		})),
	};
}

test("解析学习难度、风格与时长，以及时长到轮数的映射", () => {
	expect(DEFAULT_LEARN_LEVEL).toBe("intermediate");
	expect(parseLearnLevel()).toBe("intermediate");
	expect(parseLearnLevel("")).toBe("intermediate");
	expect(parseLearnLevel("  ")).toBe("intermediate");
	expect(parseLearnLevel("beginner")).toBe("beginner");
	expect(parseLearnLevel(" ADVANCED ")).toBe("advanced");
	for (const bad of ["novice", "expert", "1"]) {
		expect(() => parseLearnLevel(bad)).toThrow();
	}

	expect(DEFAULT_LEARN_STYLE).toBe("socratic");
	expect(parseLearnStyle()).toBe("socratic");
	expect(parseLearnStyle("   ")).toBe("socratic");
	expect(parseLearnStyle("technical")).toBe("technical");
	expect(parseLearnStyle(" Storytelling ")).toBe("storytelling");
	for (const bad of ["lecture", "debate", "casual"]) {
		expect(() => parseLearnStyle(bad)).toThrow();
	}

	expect(DEFAULT_LEARN_DURATION).toBe(30);
	expect(parseLearnDuration()).toBe(30);
	expect(parseLearnDuration("")).toBe(30);
	expect(parseLearnDuration(10)).toBe(10);
	expect(parseLearnDuration("10")).toBe(10);
	expect(parseLearnDuration("10m")).toBe(10);
	expect(parseLearnDuration("30min")).toBe(30);
	expect(parseLearnDuration("60mins")).toBe(60);
	expect(parseLearnDuration(60)).toBe(60);
	for (const bad of [0, 15, 45, 90, "20", "abc", "-10"]) {
		expect(() => parseLearnDuration(bad)).toThrow();
	}

	expect(durationToTurns(10)).toBe(4);
	expect(durationToTurns(30)).toBe(8);
	expect(durationToTurns(60)).toBe(12);
});

test("buildStagePlan 为 1、4、8、12 轮生成合理的渐进阶段规划", () => {
	const plan1 = buildStagePlan(1);
	expect(plan1).toHaveLength(1);
	expect(plan1[0].index).toBe(1);
	expect(plan1[0].name).toContain("Intuition");
	expect(plan1[0].name).toContain("Recap");

	const plan4 = buildStagePlan(4);
	expect(plan4).toHaveLength(4);
	expect(plan4.map((s) => s.index)).toEqual([1, 2, 3, 4]);
	expect(plan4[0].name).toBe("Intuition");
	expect(plan4[3].name).toBe("Recap");
	expect(plan4.some((s) => s.name === "Mechanics")).toBe(true);

	const plan8 = buildStagePlan(8);
	expect(plan8.map((s) => s.name)).toEqual([
		"Intuition",
		"Fundamentals",
		"Mechanics",
		"Deep Dive",
		"Alternatives & Tradeoffs",
		"Misconceptions",
		"Application",
		"Recap",
	]);
	expect(plan8.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
	for (const stage of plan8) {
		expect(stage.goal.length).toBeGreaterThan(10);
	}

	const plan12 = buildStagePlan(12);
	expect(plan12).toHaveLength(12);
	expect(plan12.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	expect(plan12[0].name).toBe("Intuition");
	expect(plan12.slice(-3).map((s) => s.name)).toEqual(["Misconceptions", "Application", "Recap"]);
	const inserted = plan12.slice(5, 9).map((s) => s.name);
	expect(inserted.every((name) => name.startsWith("Case Study") || name.startsWith("Deep Dive"))).toBe(true);

	for (const bad of [0, -1, 1.5, Number.NaN]) {
		expect(() => buildStagePlan(bad)).toThrow();
	}
});

test("parseLearnArgs 支持默认轮数、自定义默认轮数、年份开头和越界报错", () => {
	expect(DEFAULT_LEARN_TURNS).toBe(8);
	expect(MAX_LEARN_TURNS).toBe(20);

	expect(parseLearnArgs("Transformer attention")).toEqual({ topic: "Transformer attention", turns: 8 });
	expect(parseLearnArgs("Transformer attention", 4)).toEqual({ topic: "Transformer attention", turns: 4 });
	expect(parseLearnArgs("12 Transformer attention", 4)).toEqual({ topic: "Transformer attention", turns: 12 });
	expect(parseLearnArgs("2028年AI基础设施演进")).toEqual({ topic: "2028年AI基础设施演进", turns: 8 });
	expect(parseLearnArgs("2026 AI chip economics")).toEqual({ topic: "2026 AI chip economics", turns: 8 });

	for (const args of ["", "   ", "8", "0 Transformers", "21 Transformers"]) {
		expect(() => parseLearnArgs(args)).toThrow();
	}
	expect(() => parseLearnArgs("Transformers", 0)).toThrow();
	expect(() => parseLearnArgs("Transformers", 21)).toThrow();
});

test("学习轮次推进、阶段定位、嘉宾校验与结束指引", () => {
	expect(() => assertCanLearnSpeak(undefined, "huang")).toThrow("还没有开始");
	expect(() => assertCanLearnSpeak(makeSession(4, 0, { guest: "huang" }), "gates")).toThrow("未参加");
	expect(() => assertCanLearnSpeak(makeSession(4, 0, { guest: "huang" }), "huang")).not.toThrow();

	const turn1 = makeSession(4, 0);
	expect(currentLearnTurn(turn1)).toBe(1);
	expect(currentLearnStage(turn1).name).toBe("Intuition");
	expect(isLearnFinished(turn1)).toBe(false);
	const step1 = nextLearnStep(turn1);
	expect(step1).toContain("1/4");
	expect(step1).toContain("Intuition");
	expect(step1).toContain(currentLearnStage(turn1).goal);

	const turnLast = makeSession(4, 3);
	expect(currentLearnTurn(turnLast)).toBe(4);
	expect(currentLearnStage(turnLast).name).toBe("Recap");
	expect(isLearnFinished(turnLast)).toBe(false);
	const stepLast = nextLearnStep(turnLast);
	expect(stepLast).toContain("4/4");
	expect(stepLast).toContain("Recap");
	expect(stepLast).toContain("最后一个阶段");

	const done = makeSession(4, 4);
	expect(currentLearnTurn(done)).toBe(4);
	expect(isLearnFinished(done)).toBe(true);
	expect(() => assertCanLearnSpeak(done, "huang")).toThrow("已经结束");
	const stepDone = nextLearnStep(done);
	expect(stepDone).toContain("5");
	expect(stepDone).toContain("不要再调用 speak");
});

test("buildLearnGuestMessage 包含听众画像、当前阶段、历史记录、先修背景与资料引用要求", () => {
	const session = makeSession(4, 1, {
		guest: "huang",
		config: {
			level: "advanced",
			duration: 10,
			style: "technical",
			background: "Systems engineer familiar with CUDA",
			priorContext: "Episode 1 covered matrix multiplication throughput limits.",
			sourceContext: "[S1] FlashAttention reduces HBM reads from O(N^2) to O(N).\n[S2] Tiling fits QKV blocks in SRAM.",
		},
	});

	const msg = buildLearnGuestMessage(session, "Walk me through the tiling loop step by step.");
	for (const part of [
		"How Transformer attention works",
		"Andrew Ross Sorkin",
		"Jensen Huang",
		"advanced",
		"technical",
		"Systems engineer familiar with CUDA",
		"第 2/4 轮",
		"Mechanics",
		"Episode 1 covered matrix multiplication throughput limits.",
		"[S1] FlashAttention reduces HBM reads",
		"[S1]",
		"资料之外",
		"[主持人] Question 1",
		"[Jensen Huang] Answer 1",
		"[主持人] Walk me through the tiling loop step by step.",
	]) {
		expect(msg).toContain(part);
	}
	expect(msg).not.toContain("最后一次发言");
});

test("buildLearnStartPrompt 包含英文 AI 声明、路线图与可选上下文", () => {
	const session = makeSession(4, 0, {
		guest: "hassabis",
		topic: "AlphaFold protein folding",
		config: {
			level: "beginner",
			duration: 10,
			style: "storytelling",
			background: "High school biology teacher",
			priorContext: "Covered amino acids in Episode 1.",
			sourceContext: "[S1] AlphaFold2 achieved median GDT score of 92.4 at CASP14.",
		},
	});

	const prompt = buildLearnStartPrompt(session);
	for (const part of [
		"AI-simulated",
		"AI simulation disclosure",
		"Andrew Ross Sorkin",
		"Demis Hassabis",
		"AlphaFold protein folding",
		"level=beginner",
		"style=storytelling",
		"High school biology teacher",
		"1. Intuition:",
		"4. Recap:",
		"Covered amino acids in Episode 1.",
		"[S1] AlphaFold2 achieved median GDT score of 92.4 at CASP14.",
		"call speak for Stage 1",
	]) {
		expect(prompt).toContain(part);
	}
});

test("学习模式主持人与嘉宾提示词文件存在并包含核心约定", async () => {
	const hostPrompt = await Bun.file(new URL("../prompts/learn-host.md", import.meta.url)).text();
	for (const part of ["Andrew Ross Sorkin", "AI 模拟", "speak", "[S1]", "[流程提示]", "80", "5 条"]) {
		expect(hostPrompt).toContain(part);
	}

	const guestPrompt = await Bun.file(new URL("../prompts/learn-guest.md", import.meta.url)).text();
	for (const part of ["the host", "[S1]", "90 to 180 words", "debate-specific"]) {
		expect(guestPrompt).toContain(part);
	}
});
