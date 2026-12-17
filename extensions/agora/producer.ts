/** Autonomous Producer：根据用户自然语言目标规划 Agora 节目格式、阵容、退出标准与交付物。 */
import {
	DEFAULT_LEARN_DURATION,
	DEFAULT_LEARN_LEVEL,
	DEFAULT_LEARN_STYLE,
	LEARN_DURATIONS,
	LEARN_LEVELS,
	LEARN_STYLES,
	type LearnDuration,
	type LearnLevel,
	type LearnStyle,
} from "./learn.ts";
import { BUILTIN_HOSTS, FORMATS, SPEAKERS, type Format } from "./speakers.ts";
import { DEFAULT_UTILITY_MODEL, runUtilityPrompt } from "./utility-runner.ts";

export const DEFAULT_PRODUCER_MODEL = DEFAULT_UTILITY_MODEL;
export const DELIVERABLE_TYPES = [
	"decision-memo",
	"diligence-qa",
	"flashcards",
	"synthesis-brief",
] as const;
export type DeliverableType = (typeof DELIVERABLE_TYPES)[number];

export const MULTI_SPEAKER_MAX_ROUNDS = 10;
export const SINGLE_GUEST_MAX_ROUNDS = 12;

const VALID_PERSONA_ID = /^[a-z0-9][a-z0-9_-]*$/;
const FORBIDDEN_PERSONA_IDS = new Set([
	"moderator",
	"__proto__",
	"prototype",
	"constructor",
	"toString",
	"valueOf",
	"hasOwnProperty",
]);

export interface InlinePersonaSpec {
	name: string;
	icon: string;
	rgb: readonly [number, number, number];
	promptText: string;
	model?: string;
	thinking?: string;
}

export interface StudioScenarioSpec {
	briefing: string;
	objectives: Record<string, string>;
}

export interface StudioLearnConfig {
	level: LearnLevel;
	duration: LearnDuration;
	style: LearnStyle;
	background?: string;
}

export interface StudioPlan {
	format: Format;
	host: string;
	cast?: string[];
	guest?: string;
	inlinePersonas?: Record<string, InlinePersonaSpec>;
	topic: string;
	maxRounds: number;
	exitCriteria: string[];
	deliverableType: DeliverableType;
	scenario?: StudioScenarioSpec;
	learnConfig?: StudioLearnConfig;
}

export type ProducerRunner = (prompt: string) => Promise<string>;

export interface ProducerPromptOptions {
	hosts: readonly string[];
	speakers: readonly string[];
	sourceSummary?: string;
	/** 用户指定的主持人；制片人必须用它，且不能把它排进阵容。 */
	fixedHost?: string;
	/** 用户指定的轮数上限。 */
	maxRoundsCap?: number;
}

export interface ParseStudioPlanOptions {
	validHosts?: readonly string[];
	validSpeakers?: readonly string[];
}

export interface PlanStudioRunOptions {
	hosts?: readonly string[];
	speakers?: readonly string[];
	sourceSummary?: string;
	fixedHost?: string;
	maxRoundsCap?: number;
	model?: string;
	signal?: AbortSignal;
	runner?: ProducerRunner;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSingleGuestFormat(format: Format): boolean {
	return format === "podcast" || format === "learn";
}

function maxRoundsForFormat(format: Format): number {
	return isSingleGuestFormat(format) ? SINGLE_GUEST_MAX_ROUNDS : MULTI_SPEAKER_MAX_ROUNDS;
}

/** 构造发给 Autonomous Producer 的完整提示词。 */
export function buildProducerPrompt(goal: string, options: ProducerPromptOptions): string {
	const cleanedGoal = goal.trim();
	const lines: string[] = [
		`User Goal: ${cleanedGoal}`,
		`Available Hosts: ${options.hosts.join(", ")}`,
		`Available Speakers: ${options.speakers.join(", ")}`,
	];
	if (options.fixedHost) {
		lines.push(`Required Host: ${options.fixedHost} (use exactly this host; never put them in cast or guest)`);
	}
	if (options.maxRoundsCap) {
		lines.push(`Round Limit: maxRounds must not exceed ${options.maxRoundsCap}`);
	}

	if (options.sourceSummary?.trim()) {
		lines.push(
			"",
			"Source Summary (ground the topic, casting, and exit criteria in this material):",
			options.sourceSummary.trim(),
		);
	}

	lines.push(
		"",
		"Design the best Agora session plan to achieve the user's goal.",
		"Rules:",
		`- format: one of ${FORMATS.join(" | ")}`,
		"- host: choose from Available Hosts or Available Speakers; NEVER collide with cast/guest",
		"- participants: use guest (1 speaker) for podcast/learn; use cast (2+ distinct speakers) for debate/boardroom/pitch/salon",
		`- maxRounds: integer 1..${MULTI_SPEAKER_MAX_ROUNDS} for multi-speaker formats, 1..${SINGLE_GUEST_MAX_ROUNDS} for podcast/learn`,
		"- exitCriteria: 2-5 concrete, observable completion conditions",
		`- deliverableType: one of ${DELIVERABLE_TYPES.join(" | ")}`,
		"- optional: inlinePersonas, scenario ({ briefing, objectives }), learnConfig ({ level, duration, style, background })",
		"Return ONLY a single valid JSON object matching the StudioPlan schema.",
	);

	return lines.join("\n");
}

function extractJsonText(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Producer output is empty");

	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]?.trim()) return fenced[1].trim();

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		return trimmed.slice(firstBrace, lastBrace + 1);
	}
	return trimmed;
}

function parseInlinePersonas(value: unknown): Record<string, InlinePersonaSpec> | undefined {
	if (value === undefined || value === null) return undefined;
	if (!isPlainObject(value)) {
		throw new Error('Malformed studio plan: "inlinePersonas" must be an object');
	}
	const result: Record<string, InlinePersonaSpec> = {};
	for (const [rawId, entry] of Object.entries(value)) {
		const id = rawId.trim();
		if (
			!id ||
			id !== rawId ||
			FORBIDDEN_PERSONA_IDS.has(id.toLowerCase()) ||
			id in Object.prototype ||
			!VALID_PERSONA_ID.test(id)
		) {
			throw new Error(`Malformed studio plan: invalid inline persona ID "${rawId}"`);
		}
		if (!isPlainObject(entry)) {
			throw new Error(`Malformed studio plan: inlinePersonas["${id}"] must be an object`);
		}
		if (typeof entry.name !== "string" || !entry.name.trim()) {
			throw new Error(`Malformed studio plan: inlinePersonas["${id}"] missing non-empty "name"`);
		}
		if (typeof entry.icon !== "string" || !entry.icon.trim()) {
			throw new Error(`Malformed studio plan: inlinePersonas["${id}"] missing non-empty "icon"`);
		}
		if (
			!Array.isArray(entry.rgb) ||
			entry.rgb.length !== 3 ||
			entry.rgb.some((n) => typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 255)
		) {
			throw new Error(`Malformed studio plan: inlinePersonas["${id}"].rgb must be 3 integers in 0..255`);
		}
		if (typeof entry.promptText !== "string" || !entry.promptText.trim()) {
			throw new Error(`Malformed studio plan: inlinePersonas["${id}"] missing non-empty "promptText"`);
		}
		const spec: InlinePersonaSpec = {
			name: entry.name.trim(),
			icon: entry.icon.trim(),
			rgb: [entry.rgb[0], entry.rgb[1], entry.rgb[2]] as const,
			promptText: entry.promptText.trim(),
		};
		if (entry.model !== undefined && entry.model !== null) {
			if (typeof entry.model !== "string" || !entry.model.trim()) {
				throw new Error(`Malformed studio plan: inlinePersonas["${id}"].model must be a non-empty string`);
			}
			spec.model = entry.model.trim();
		}
		if (entry.thinking !== undefined && entry.thinking !== null) {
			if (typeof entry.thinking !== "string" || !entry.thinking.trim()) {
				throw new Error(`Malformed studio plan: inlinePersonas["${id}"].thinking must be a non-empty string`);
			}
			spec.thinking = entry.thinking.trim();
		}
		result[id] = spec;
	}
	return Object.keys(result).length > 0 ? result : undefined;
}

function parseScenario(value: unknown): StudioScenarioSpec | undefined {
	if (value === undefined || value === null) return undefined;
	if (!isPlainObject(value)) {
		throw new Error('Malformed studio plan: "scenario" must be an object');
	}
	if (typeof value.briefing !== "string" || !value.briefing.trim()) {
		throw new Error('Malformed studio plan: scenario missing non-empty "briefing"');
	}
	const objectives: Record<string, string> = {};
	if (value.objectives !== undefined && value.objectives !== null) {
		if (!isPlainObject(value.objectives)) {
			throw new Error('Malformed studio plan: scenario "objectives" must be an object');
		}
		for (const [speakerId, objective] of Object.entries(value.objectives)) {
			const id = speakerId.trim();
			if (!id) throw new Error("Malformed studio plan: scenario objectives contains empty speaker ID");
			if (typeof objective !== "string" || !objective.trim()) {
				throw new Error(`Malformed studio plan: scenario.objectives["${id}"] must be a non-empty string`);
			}
			objectives[id] = objective.trim();
		}
	}
	return { briefing: value.briefing.trim(), objectives };
}

function parseLearnConfig(value: unknown): StudioLearnConfig | undefined {
	if (value === undefined || value === null) return undefined;
	if (!isPlainObject(value)) {
		throw new Error('Malformed studio plan: "learnConfig" must be an object');
	}

	let level: LearnLevel = DEFAULT_LEARN_LEVEL;
	if (value.level !== undefined && value.level !== null) {
		if (typeof value.level !== "string") {
			throw new Error('Malformed studio plan: learnConfig "level" must be a string');
		}
		const normalized = value.level.trim().toLowerCase();
		if (!(LEARN_LEVELS as readonly string[]).includes(normalized)) {
			throw new Error(
				`Malformed studio plan: invalid learnConfig.level "${value.level}" (expected ${LEARN_LEVELS.join(" | ")})`,
			);
		}
		level = normalized as LearnLevel;
	}

	let duration: LearnDuration = DEFAULT_LEARN_DURATION;
	if (value.duration !== undefined && value.duration !== null) {
		const rawDuration =
			typeof value.duration === "number"
				? value.duration
				: typeof value.duration === "string" && /^\d+$/.test(value.duration.trim())
					? Number(value.duration.trim())
					: NaN;
		if (!(LEARN_DURATIONS as readonly number[]).includes(rawDuration)) {
			throw new Error(
				`Malformed studio plan: invalid learnConfig.duration "${String(value.duration)}" (expected ${LEARN_DURATIONS.join(" | ")})`,
			);
		}
		duration = rawDuration as LearnDuration;
	}

	let style: LearnStyle = DEFAULT_LEARN_STYLE;
	if (value.style !== undefined && value.style !== null) {
		if (typeof value.style !== "string") {
			throw new Error('Malformed studio plan: learnConfig "style" must be a string');
		}
		const normalized = value.style.trim().toLowerCase();
		if (!(LEARN_STYLES as readonly string[]).includes(normalized)) {
			throw new Error(
				`Malformed studio plan: invalid learnConfig.style "${value.style}" (expected ${LEARN_STYLES.join(" | ")})`,
			);
		}
		style = normalized as LearnStyle;
	}

	const config: StudioLearnConfig = { level, duration, style };
	if (value.background !== undefined && value.background !== null) {
		if (typeof value.background !== "string") {
			throw new Error('Malformed studio plan: learnConfig "background" must be a string');
		}
		const trimmed = value.background.trim();
		if (trimmed) config.background = trimmed;
	}
	return config;
}

/** 从模型输出中提取、校验并规范化 StudioPlan。 */
export function parseStudioPlan(
	raw: string,
	fallbackGoal: string,
	options?: ParseStudioPlanOptions,
): StudioPlan {
	const jsonText = extractJsonText(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(
			`Malformed studio plan JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!isPlainObject(parsed)) {
		throw new Error("Malformed studio plan: expected a JSON object");
	}

	// 1. Validate format
	if (typeof parsed.format !== "string" || !(FORMATS as readonly string[]).includes(parsed.format.trim())) {
		throw new Error(
			`Malformed studio plan: invalid format "${String(parsed.format)}" (expected ${FORMATS.join(" | ")})`,
		);
	}
	const format = parsed.format.trim() as Format;

	// 2. Parse optional inlinePersonas early so their IDs are recognized as valid speakers/hosts
	const inlinePersonas = parseInlinePersonas(parsed.inlinePersonas);
	const inlineIds = new Set(Object.keys(inlinePersonas ?? {}));

	// 3. Validate host
	if (typeof parsed.host !== "string" || !parsed.host.trim()) {
		throw new Error('Malformed studio plan: missing non-empty "host"');
	}
	const host = parsed.host.trim();
	if (options?.validHosts?.length) {
		const allowedHosts = new Set([
			...options.validHosts,
			...(options.validSpeakers ?? []),
			...inlineIds,
		]);
		if (!allowedHosts.has(host)) {
			throw new Error(`Malformed studio plan: unknown host "${host}"`);
		}
	}

	// 4. Validate participants (guest vs cast)
	const allowedSpeakers = options?.validSpeakers?.length
		? new Set([...options.validSpeakers, ...inlineIds])
		: undefined;

	let guest: string | undefined;
	let cast: string[] | undefined;
	let participants: string[];

	if (isSingleGuestFormat(format)) {
		if (typeof parsed.guest !== "string" || !parsed.guest.trim()) {
			throw new Error(`Malformed studio plan: format "${format}" requires a non-empty "guest"`);
		}
		guest = parsed.guest.trim();
		if (allowedSpeakers && !allowedSpeakers.has(guest)) {
			throw new Error(`Malformed studio plan: unknown guest "${guest}"`);
		}
		participants = [guest];
	} else {
		if (!Array.isArray(parsed.cast) || parsed.cast.length < 2) {
			throw new Error(`Malformed studio plan: format "${format}" requires "cast" with at least 2 speakers`);
		}
		const cleanedCast: string[] = [];
		const seen = new Set<string>();
		for (let i = 0; i < parsed.cast.length; i++) {
			const entry = parsed.cast[i];
			if (typeof entry !== "string" || !entry.trim()) {
				throw new Error(`Malformed studio plan: cast[${i}] must be a non-empty string`);
			}
			const id = entry.trim();
			if (seen.has(id)) {
				throw new Error(`Malformed studio plan: duplicate speaker "${id}" in cast`);
			}
			if (allowedSpeakers && !allowedSpeakers.has(id)) {
				throw new Error(`Malformed studio plan: unknown speaker "${id}" in cast`);
			}
			seen.add(id);
			cleanedCast.push(id);
		}
		cast = cleanedCast;
		participants = cleanedCast;
	}

	// 5. Ensure host does not collide with cast/guest
	if (participants.includes(host)) {
		throw new Error(`Malformed studio plan: host "${host}" cannot also be in participants`);
	}

	// 6. Validate maxRounds bounds
	const maxAllowed = maxRoundsForFormat(format);
	if (
		typeof parsed.maxRounds !== "number" ||
		!Number.isInteger(parsed.maxRounds) ||
		parsed.maxRounds < 1 ||
		parsed.maxRounds > maxAllowed
	) {
		throw new Error(
			`Malformed studio plan: "maxRounds" must be an integer between 1 and ${maxAllowed} for format "${format}"`,
		);
	}
	const maxRounds = parsed.maxRounds;

	// 7. Validate exitCriteria
	if (!Array.isArray(parsed.exitCriteria)) {
		throw new Error('Malformed studio plan: "exitCriteria" must be a non-empty array of strings');
	}
	const exitCriteria: string[] = [];
	for (let i = 0; i < parsed.exitCriteria.length; i++) {
		const item = parsed.exitCriteria[i];
		if (typeof item !== "string") {
			throw new Error(`Malformed studio plan: exitCriteria[${i}] must be a string`);
		}
		const trimmed = item.trim();
		if (trimmed) exitCriteria.push(trimmed);
	}
	if (exitCriteria.length === 0) {
		throw new Error('Malformed studio plan: "exitCriteria" must contain at least one non-empty condition');
	}

	// 8. Validate deliverableType
	if (
		typeof parsed.deliverableType !== "string" ||
		!(DELIVERABLE_TYPES as readonly string[]).includes(parsed.deliverableType.trim())
	) {
		throw new Error(
			`Malformed studio plan: invalid deliverableType "${String(parsed.deliverableType)}" (expected ${DELIVERABLE_TYPES.join(" | ")})`,
		);
	}
	const deliverableType = parsed.deliverableType.trim() as DeliverableType;

	// 9. Optional scenario and learnConfig
	const scenario = parseScenario(parsed.scenario);
	const learnConfig = parseLearnConfig(parsed.learnConfig);

	const topic =
		(typeof parsed.topic === "string" && parsed.topic.trim()) ||
		fallbackGoal.trim() ||
		"Untitled Studio Session";

	const plan: StudioPlan = {
		format,
		host,
		...(cast !== undefined ? { cast } : {}),
		...(guest !== undefined ? { guest } : {}),
		...(inlinePersonas !== undefined ? { inlinePersonas } : {}),
		topic,
		maxRounds,
		exitCriteria,
		deliverableType,
		...(scenario !== undefined ? { scenario } : {}),
		...(learnConfig !== undefined ? { learnConfig } : {}),
	};

	return plan;
}

/** 将 StudioPlan 格式化为适合人类审阅的 Markdown（用于 plan_only=on）。 */
export function formatStudioPlanMarkdown(plan: StudioPlan): string {
	const participantLabel = plan.guest
		? `Guest: \`${plan.guest}\``
		: `Cast: ${(plan.cast ?? []).map((id) => `\`${id}\``).join(", ")}`;

	const lines: string[] = [
		`# Agora Studio Plan · ${plan.topic}`,
		"",
		"| Field | Value |",
		"| --- | --- |",
		`| Format | \`${plan.format}\` |`,
		`| Host | \`${plan.host}\` |`,
		`| Participants | ${participantLabel} |`,
		`| Max Rounds | ${plan.maxRounds} |`,
		`| Deliverable | \`${plan.deliverableType}\` |`,
		"",
		"## Exit Criteria",
		"",
		...plan.exitCriteria.map((criterion, index) => `${index + 1}. ${criterion}`),
	];

	if (plan.learnConfig) {
		lines.push(
			"",
			"## Learn Configuration",
			"",
			`- **Level:** ${plan.learnConfig.level}`,
			`- **Duration:** ${plan.learnConfig.duration} min`,
			`- **Style:** ${plan.learnConfig.style}`,
		);
		if (plan.learnConfig.background) {
			lines.push(`- **Background:** ${plan.learnConfig.background}`);
		}
	}

	if (plan.scenario) {
		lines.push("", "## Scenario", "", plan.scenario.briefing);
		const objectiveEntries = Object.entries(plan.scenario.objectives);
		if (objectiveEntries.length > 0) {
			lines.push("", "### Private Objectives", "");
			for (const [speakerId, objective] of objectiveEntries) {
				lines.push(`- **\`${speakerId}\`**: ${objective}`);
			}
		}
	}

	if (plan.inlinePersonas && Object.keys(plan.inlinePersonas).length > 0) {
		lines.push("", "## Custom Personas", "");
		for (const [id, persona] of Object.entries(plan.inlinePersonas)) {
			lines.push(`- ${persona.icon} **${persona.name}** (\`${id}\`): ${persona.promptText}`);
		}
	}

	return lines.join("\n");
}

/** 调用 Autonomous Producer（或注入的 runner）生成并校验 StudioPlan。 */
export async function planStudioRun(
	root: string,
	goal: string,
	options?: PlanStudioRunOptions,
): Promise<StudioPlan> {
	const cleanedGoal = typeof goal === "string" ? goal.trim() : "";
	if (!cleanedGoal) {
		throw new Error("Studio goal cannot be empty");
	}
	const hosts = options?.hosts ?? Object.keys(BUILTIN_HOSTS);
	const speakers = options?.speakers ?? Object.keys(SPEAKERS);
	const prompt = buildProducerPrompt(cleanedGoal, {
		hosts,
		speakers,
		sourceSummary: options?.sourceSummary,
		fixedHost: options?.fixedHost,
		maxRoundsCap: options?.maxRoundsCap,
	});
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/producer.md", prompt, {
				label: "Autonomous producer",
				model: options?.model,
				signal: options?.signal,
			});
	const plan = parseStudioPlan(raw, cleanedGoal, {
		validHosts: hosts,
		validSpeakers: speakers,
	});
	return applyUserConstraints(plan, options?.fixedHost, options?.maxRoundsCap);
}

/** 制片人是模型，可能不遵守约束；在这里强制执行用户指定的主持人和轮数上限。 */
function applyUserConstraints(plan: StudioPlan, fixedHost?: string, maxRoundsCap?: number): StudioPlan {
	let constrained = plan;
	if (fixedHost && plan.host !== fixedHost) {
		const participants = plan.guest ? [plan.guest] : (plan.cast ?? []);
		if (participants.includes(fixedHost)) {
			throw new Error(
				`Studio plan cast the required host "${fixedHost}" as a participant; pick another host or rerun`,
			);
		}
		constrained = { ...constrained, host: fixedHost };
	}
	if (maxRoundsCap && constrained.maxRounds > maxRoundsCap) {
		constrained = { ...constrained, maxRounds: maxRoundsCap };
	}
	return constrained;
}
