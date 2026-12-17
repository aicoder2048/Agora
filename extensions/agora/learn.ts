/** 渐进式学习模式规则：纯函数，不依赖 Pi。 */
import type { Speech } from "./debate.ts";
import { MODERATOR, SPEAKERS, type SpeakerId } from "./speakers.ts";

export const LEARN_LEVELS = ["beginner", "intermediate", "advanced"] as const;
export type LearnLevel = (typeof LEARN_LEVELS)[number];
export const DEFAULT_LEARN_LEVEL: LearnLevel = "intermediate";

export const LEARN_STYLES = ["socratic", "technical", "storytelling"] as const;
export type LearnStyle = (typeof LEARN_STYLES)[number];
export const DEFAULT_LEARN_STYLE: LearnStyle = "socratic";

export const LEARN_DURATIONS = [10, 30, 60] as const;
export type LearnDuration = (typeof LEARN_DURATIONS)[number];
export const DEFAULT_LEARN_DURATION: LearnDuration = 30;

export const DEFAULT_LEARN_TURNS = 8;
export const MAX_LEARN_TURNS = 20;

export interface LearnStage {
	index: number;
	name: string;
	goal: string;
}

export interface LearnConfig {
	level: LearnLevel;
	duration: LearnDuration;
	style: LearnStyle;
	background?: string;
	sourceContext?: string;
	priorContext?: string;
}

export interface LearnSession {
	topic: string;
	guest: SpeakerId;
	turns: number;
	stages: LearnStage[];
	config: LearnConfig;
	speeches: Speech[];
}

interface StageTemplate {
	name: string;
	goal: string;
}

const CANONICAL_STAGES: readonly StageTemplate[] = [
	{
		name: "Intuition",
		goal: "Build an intuitive mental model and explain why this topic matters in everyday terms.",
	},
	{
		name: "Fundamentals",
		goal: "Define the core concepts, key terms, and foundational principles clearly.",
	},
	{
		name: "Mechanics",
		goal: "Walk through how it actually works step by step with a concrete example or numbers.",
	},
	{
		name: "Deep Dive",
		goal: "Explore the subtle structural or technical details behind how the mechanism behaves under pressure.",
	},
	{
		name: "Alternatives & Tradeoffs",
		goal: "Compare competing approaches, design choices, costs, and key constraints.",
	},
	{
		name: "Misconceptions",
		goal: "Expose common myths, traps, and failure modes that mislead learners and practitioners.",
	},
	{
		name: "Application",
		goal: "Show how to apply these ideas to real-world decisions, workflows, or scenarios.",
	},
	{
		name: "Recap",
		goal: "Synthesize 5 crisp key takeaways the listener can remember and use.",
	},
];

const SUBSET_INDICES: Record<number, readonly number[]> = {
	2: [0, 7],
	3: [0, 2, 7],
	4: [0, 2, 6, 7],
	5: [0, 1, 2, 6, 7],
	6: [0, 1, 2, 4, 6, 7],
	7: [0, 1, 2, 3, 4, 6, 7],
};

function speakerName(id: SpeakerId): string {
	return Object.hasOwn(SPEAKERS, id) ? SPEAKERS[id].name : id;
}

export function parseLearnLevel(input?: string): LearnLevel {
	if (input === undefined || !input.trim()) return DEFAULT_LEARN_LEVEL;
	const level = input.trim().toLowerCase();
	if ((LEARN_LEVELS as readonly string[]).includes(level)) return level as LearnLevel;
	throw new Error(`未知的学习难度 "${input}"，可选：${LEARN_LEVELS.join(", ")}`);
}

export function parseLearnStyle(input?: string): LearnStyle {
	if (input === undefined || !input.trim()) return DEFAULT_LEARN_STYLE;
	const style = input.trim().toLowerCase();
	if ((LEARN_STYLES as readonly string[]).includes(style)) return style as LearnStyle;
	throw new Error(`未知的学习风格 "${input}"，可选：${LEARN_STYLES.join(", ")}`);
}

export function parseLearnDuration(input?: string | number): LearnDuration {
	if (input === undefined) return DEFAULT_LEARN_DURATION;
	if (typeof input === "string" && !input.trim()) return DEFAULT_LEARN_DURATION;
	const raw =
		typeof input === "number"
			? String(input)
			: input
					.trim()
					.toLowerCase()
					.replace(/(?:mins?|m)$/, "");
	if (/^\d+$/.test(raw)) {
		const value = Number(raw);
		if ((LEARN_DURATIONS as readonly number[]).includes(value)) {
			return value as LearnDuration;
		}
	}
	throw new Error(`无效的学习时长 "${String(input)}"，可选：${LEARN_DURATIONS.join(", ")}（分钟）`);
}

export function durationToTurns(duration: LearnDuration): number {
	switch (duration) {
		case 10:
			return 4;
		case 30:
			return 8;
		case 60:
			return 12;
	}
}

/** 生成与总轮数匹配的渐进式学习阶段规划。 */
export function buildStagePlan(turns: number): LearnStage[] {
	if (!Number.isInteger(turns) || turns < 1) {
		throw new Error("学习轮数必须是大于等于 1 的整数");
	}
	if (turns === 1) {
		return [
			{
				index: 1,
				name: "Intuition & Recap",
				goal: "Build an intuitive mental model with a concrete example and close with 5 crisp key takeaways.",
			},
		];
	}
	if (turns < CANONICAL_STAGES.length) {
		const indices = SUBSET_INDICES[turns];
		return indices.map((stageIdx, i) => ({
			index: i + 1,
			name: CANONICAL_STAGES[stageIdx].name,
			goal: CANONICAL_STAGES[stageIdx].goal,
		}));
	}
	if (turns === CANONICAL_STAGES.length) {
		return CANONICAL_STAGES.map((stage, i) => ({
			index: i + 1,
			name: stage.name,
			goal: stage.goal,
		}));
	}

	// turns > 8: insert additional Case Study / Deep Dive stages before Misconceptions, Application, Recap
	const prefix = CANONICAL_STAGES.slice(0, 5);
	const suffix = CANONICAL_STAGES.slice(5);
	const extraCount = turns - CANONICAL_STAGES.length;
	const extras: StageTemplate[] = [];
	let caseStudyNum = 0;
	let deepDiveNum = 1;
	for (let i = 0; i < extraCount; i++) {
		if (i % 2 === 0) {
			caseStudyNum += 1;
			extras.push({
				name: `Case Study ${caseStudyNum}`,
				goal: "Examine a concrete real-world case study, tracing the specific decisions, numbers, and outcomes.",
			});
		} else {
			deepDiveNum += 1;
			extras.push({
				name: `Deep Dive ${deepDiveNum}`,
				goal: "Go deeper into an advanced mechanism, edge case, or second-order effect that practitioners face.",
			});
		}
	}

	return [...prefix, ...extras, ...suffix].map((stage, i) => ({
		index: i + 1,
		name: stage.name,
		goal: stage.goal,
	}));
}

/** 解析 `/learn [轮数] 主题`，支持年份开头并校验 1..20 范围。 */
export function parseLearnArgs(args: string, defaultTurns = DEFAULT_LEARN_TURNS): { topic: string; turns: number } {
	const trimmed = args.trim();
	const match = trimmed.match(/^(?:(\d+)\s+)?([\s\S]*)$/);
	const leading = match?.[1] ? Number(match[1]) : undefined;
	const rest = match?.[2]?.trim() ?? "";

	let turns: number;
	let topic: string;
	if (leading !== undefined && leading >= 1900 && leading <= 2100 && rest) {
		turns = defaultTurns;
		topic = trimmed;
	} else {
		turns = leading ?? defaultTurns;
		topic = rest;
	}

	if (!topic || /^\d+$/.test(topic)) {
		throw new Error("请提供学习主题，例如：/learn 8 Transformer 注意力机制如何工作");
	}
	if (!Number.isInteger(turns) || turns < 1 || turns > MAX_LEARN_TURNS) {
		throw new Error(`轮数必须在 1 到 ${MAX_LEARN_TURNS} 之间`);
	}
	return { topic, turns };
}

export function isLearnFinished(session: LearnSession): boolean {
	return session.speeches.length >= session.turns;
}

/** 下一个问题属于第几轮（从 1 开始）。 */
export function currentLearnTurn(session: LearnSession): number {
	return Math.min(session.speeches.length + 1, session.turns);
}

/** 返回当前轮次对应的学习阶段。 */
export function currentLearnStage(session: LearnSession): LearnStage {
	const stages = session.stages.length > 0 ? session.stages : buildStagePlan(session.turns);
	const idx = Math.min(Math.max(currentLearnTurn(session) - 1, 0), stages.length - 1);
	return stages[idx];
}

export function assertCanLearnSpeak(
	session: LearnSession | undefined,
	speaker: SpeakerId,
): asserts session is LearnSession {
	if (!session) throw new Error("学习对话还没有开始。请用户先输入 /learn [轮数] 主题");
	if (isLearnFinished(session)) {
		throw new Error("全部学习阶段已经结束，请直接总结 5 条核心要点并道别，不要再调用 speak");
	}
	if (speaker !== session.guest) throw new Error("这位嘉宾未参加本期学习对话");
}

/** 发给受访专家的消息：主题、听众画像、当前阶段、可选先修/参考资料、历史记录与当前问题。 */
export function buildLearnGuestMessage(session: LearnSession, question: string): string {
	const turn = currentLearnTurn(session);
	const stage = currentLearnStage(session);
	const guestName = speakerName(session.guest);
	const profileParts = [
		`难度：${session.config.level}`,
		`风格：${session.config.style}`,
		`目标时长：${session.config.duration} 分钟`,
	];
	if (session.config.background?.trim()) {
		profileParts.push(`听众背景：${session.config.background.trim()}`);
	}

	const sessionState = [
		`学习主题：${session.topic}`,
		`主持人：${MODERATOR.name}。嘉宾：${guestName}。`,
		`听众画像：${profileParts.join("；")}。`,
		`进度：第 ${turn}/${session.turns} 轮 — 当前阶段「${stage.name}」（目标：${stage.goal}）`,
	].join("\n\n");

	const sections: string[] = [`<session_state>\n${sessionState}\n</session_state>`];

	if (session.config.priorContext?.trim()) {
		sections.push(
			`<prior_context>\n先修课程背景（此前集数已讲过，请直接承接推进，不要重复基础概念）：\n\n${session.config.priorContext.trim()}\n</prior_context>`,
		);
	}

	if (session.config.sourceContext?.trim()) {
		sections.push(
			`<sources>\n参考资料（事实性主张必须立足以下资料，并在相关处用 [S1]、[S2] 等标注来源编号；如果超出资料范围进行外推或补充，请明确说明这是资料之外的推断）：\n\n${session.config.sourceContext.trim()}\n</sources>`,
		);
	}

	const history = session.speeches
		.map((s) => `[主持人] ${s.question}\n\n[${guestName}] ${s.text}`)
		.join("\n\n");
	const transcript = history ? `此前的对话记录：\n\n${history}` : "学习对话刚刚开始，还没有对话记录。";
	sections.push(`<transcript>\n${transcript}\n</transcript>`);
	sections.push(`<current_question>\n现在轮到你（${guestName}）：\n\n[主持人] ${question}\n</current_question>`);

	return sections.join("\n\n");
}

/** 告诉主持人下一步推进到哪个阶段，或何时做最终总结。 */
export function nextLearnStep(session: LearnSession): string {
	if (isLearnFinished(session)) {
		return "全部学习阶段已经结束。请直接做出收尾总结：清晰提炼 5 条核心要点（Recap），感谢嘉宾和听众，宣布本期学习节目结束，不要再调用 speak。";
	}
	const turn = currentLearnTurn(session);
	const stage = currentLearnStage(session);
	const guestName = speakerName(session.guest);
	const finalTag = turn === session.turns ? "（最后一个阶段）" : "";
	return `接下来是第 ${turn}/${session.turns} 轮${finalTag} — 阶段「${stage.name}」（目标：${stage.goal}）。请继续向 ${guestName} 提问或追问，引导听众完成本阶段目标。`;
}

/** 构造发给主持人 Sorkin 的开场指令。 */
export function buildLearnStartPrompt(session: LearnSession): string {
	const guestName = speakerName(session.guest);
	const stages = session.stages.length > 0 ? session.stages : buildStagePlan(session.turns);
	const firstStage = stages[0];
	const roadmap = stages.map((s) => `${s.index}. ${s.name}: ${s.goal}`).join("\n");

	const parts: string[] = [
		`Start an English-language AI-simulated progressive learning podcast episode. Host: ${MODERATOR.name}. Guest: ${session.guest} = ${guestName}. Topic: ${session.topic}.`,
		`Learner profile: level=${session.config.level}, style=${session.config.style}, target duration=${session.config.duration} minutes (${session.turns} turns).`,
	];

	if (session.config.background?.trim()) {
		parts.push(`Learner background: ${session.config.background.trim()}`);
	}

	parts.push(`Progressive learning roadmap (${stages.length} stages):\n${roadmap}`);

	if (session.config.priorContext?.trim()) {
		parts.push(
			`Prior course context (already covered in earlier episodes; build on it without repeating basics):\n${session.config.priorContext.trim()}`,
		);
	}

	if (session.config.sourceContext?.trim()) {
		parts.push(
			`Source material (ground the discussion in these excerpts, reference [S1]..[Sn] citations where helpful, and press the guest to flag anything that extrapolates beyond the sources):\n${session.config.sourceContext.trim()}`,
		);
	}

	parts.push(
		`Open in spoken American English with the mandatory AI simulation disclosure (clearly stating that all voices and personas are AI-simulated), briefly introduce ${guestName} and today's learning topic, then call speak for Stage 1 (${firstStage.name}: ${firstStage.goal}).`,
	);

	return parts.join("\n\n");
}
