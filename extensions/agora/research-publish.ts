/** 会前研究与会后出版：为 Studio 模式生成结构化会前研报（ResearchDossier）与会后交付物（PublishedDeliverable）。 */
import { formatSourceContext, type SourceBundle } from "./sources.ts";
import { DEFAULT_UTILITY_MODEL, runUtilityPrompt } from "./utility-runner.ts";

export const DEFAULT_RESEARCH_MODEL = DEFAULT_UTILITY_MODEL;
export const DEFAULT_PUBLISHER_MODEL = DEFAULT_UTILITY_MODEL;

export const DeliverableFileMap = {
	"decision-memo": "decision-memo.md",
	"diligence-qa": "diligence-qa.md",
	flashcards: "flashcards.md",
	"synthesis-brief": "synthesis-brief.md",
} as const;

export type DeliverableType = keyof typeof DeliverableFileMap;

export interface ResearchKeyFact {
	fact: string;
	citation?: string;
}

export interface ResearchDossier {
	summary: string;
	keyFacts: ResearchKeyFact[];
	speakerBriefs: Record<string, string>;
	openingQuestions: string[];
}

export interface ResearchSpeakerInfo {
	id: string;
	name?: string;
	role?: string;
}

export type ResearchSpeakerInput = string | ResearchSpeakerInfo;

export interface PreShowResearchOptions {
	model?: string;
	sourceBundle?: SourceBundle;
	signal?: AbortSignal;
	runner?: (prompt: string) => Promise<string>;
}

export interface PublishedDeliverable {
	deliverableType: DeliverableType;
	filename: string;
	title: string;
	markdown: string;
}

export interface PublishInput {
	goal: string;
	deliverableType: DeliverableType;
	transcript: string;
	whiteboardMarkdown?: string;
	sourceBundle?: SourceBundle;
}

export interface PostShowPublishOptions {
	model?: string;
	signal?: AbortSignal;
	runner?: (prompt: string) => Promise<string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertDeliverableType(value: string): DeliverableType {
	if (!Object.hasOwn(DeliverableFileMap, value)) {
		throw new Error(
			`Unknown deliverableType "${value}": expected one of ${Object.keys(DeliverableFileMap).join(", ")}`,
		);
	}
	return value as DeliverableType;
}

function formatSpeakerRosterLine(speaker: ResearchSpeakerInput): string {
	if (typeof speaker === "string") {
		const id = speaker.trim();
		return `- ${id}`;
	}
	const id = speaker.id.trim();
	const details: string[] = [];
	if (speaker.name?.trim()) details.push(speaker.name.trim());
	if (speaker.role?.trim()) details.push(speaker.role.trim());
	return details.length > 0 ? `- ${id} (${details.join(" — ")})` : `- ${id}`;
}

function normalizeCitationTag(citation: string): string {
	const trimmed = citation.trim();
	return /^\[.*\]$/.test(trimmed) ? trimmed : `[${trimmed}]`;
}

function extractJsonText(raw: string, label: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error(`${label} output is empty`);

	// If the response already looks like a raw JSON object, parse/slice it directly
	// so fenced code blocks INSIDE string fields (e.g., ```sh ... ```) are not matched.
	if (trimmed.startsWith("{")) {
		const lastBrace = trimmed.lastIndexOf("}");
		if (lastBrace > 0) return trimmed.slice(0, lastBrace + 1);
	}

	// Only strip a single outer markdown fence wrapping the JSON payload.
	const outerFenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
	if (outerFenced?.[1]?.trim()) return outerFenced[1].trim();

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		return trimmed.slice(firstBrace, lastBrace + 1);
	}
	return trimmed;
}

/** 构造发给会前研究员的完整提示词。 */
export function buildResearchPrompt(
	goal: string,
	speakers: readonly ResearchSpeakerInput[],
	sourceBundle?: SourceBundle,
): string {
	const parts: string[] = [
		`Session Goal: ${goal.trim()}`,
		"",
		"Speaker Roster:",
		...(speakers.length > 0 ? speakers.map(formatSpeakerRosterLine) : ["- (unspecified)"]),
		"",
	];

	if (sourceBundle && sourceBundle.chunks.length > 0) {
		parts.push(formatSourceContext(sourceBundle), "");
	}

	parts.push(
		"Produce a concise, high-signal pre-show research dossier and return ONLY a valid JSON object matching this exact schema:",
		'{ "summary": "string", "keyFacts": [{ "fact": "string", "citation": "optional S1" }], "speakerBriefs": { "<speakerId>": "string" }, "openingQuestions": ["string"] }',
	);

	return parts.join("\n");
}

/** 从模型输出中提取并校验会前研报（ResearchDossier）。 */
export function parseResearchDossier(raw: string): ResearchDossier {
	const jsonText = extractJsonText(raw, "Pre-show researcher");
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(
			`Malformed research dossier JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!isPlainObject(parsed)) {
		throw new Error("Malformed research dossier: expected a JSON object");
	}

	if (typeof parsed.summary !== "string" || !parsed.summary.trim()) {
		throw new Error('Malformed research dossier: missing non-empty "summary"');
	}

	if (!Array.isArray(parsed.keyFacts)) {
		throw new Error('Malformed research dossier: "keyFacts" must be an array');
	}
	const keyFacts: ResearchKeyFact[] = parsed.keyFacts.map((entry, index) => {
		if (!isPlainObject(entry)) {
			throw new Error(`Malformed research dossier: keyFacts[${index}] must be an object`);
		}
		if (typeof entry.fact !== "string" || !entry.fact.trim()) {
			throw new Error(`Malformed research dossier: keyFacts[${index}] missing non-empty "fact"`);
		}
		if (entry.citation !== undefined && typeof entry.citation !== "string") {
			throw new Error(`Malformed research dossier: keyFacts[${index}].citation must be a string`);
		}
		const citation = typeof entry.citation === "string" && entry.citation.trim() ? entry.citation.trim() : undefined;
		return {
			fact: entry.fact.trim(),
			...(citation ? { citation } : {}),
		};
	});

	if (!isPlainObject(parsed.speakerBriefs)) {
		throw new Error('Malformed research dossier: "speakerBriefs" must be an object');
	}
	const speakerBriefs: Record<string, string> = {};
	for (const [speakerId, brief] of Object.entries(parsed.speakerBriefs)) {
		const id = speakerId.trim();
		if (!id) {
			throw new Error('Malformed research dossier: "speakerBriefs" contains an empty speaker ID');
		}
		if (typeof brief !== "string" || !brief.trim()) {
			throw new Error(`Malformed research dossier: speakerBriefs["${id}"] must be a non-empty string`);
		}
		speakerBriefs[id] = brief.trim();
	}

	if (!Array.isArray(parsed.openingQuestions) || parsed.openingQuestions.length === 0) {
		throw new Error('Malformed research dossier: "openingQuestions" must be a non-empty array');
	}
	const openingQuestions = parsed.openingQuestions.map((entry, index) => {
		if (typeof entry !== "string" || !entry.trim()) {
			throw new Error(`Malformed research dossier: openingQuestions[${index}] must be a non-empty string`);
		}
		return entry.trim();
	});

	return {
		summary: parsed.summary.trim(),
		keyFacts,
		speakerBriefs,
		openingQuestions,
	};
}

/** 将会前研报格式化为主持人可读的上下文简报。 */
export function formatDossierForHost(dossier: ResearchDossier): string {
	const sections: string[] = [
		"## Pre-Show Research Dossier",
		`### Summary\n\n${dossier.summary}`,
	];

	if (dossier.keyFacts.length > 0) {
		const factLines = dossier.keyFacts.map((item) =>
			item.citation ? `- ${item.fact} ${normalizeCitationTag(item.citation)}` : `- ${item.fact}`,
		);
		sections.push(`### Key Facts\n\n${factLines.join("\n")}`);
	}

	if (dossier.openingQuestions.length > 0) {
		const questionLines = dossier.openingQuestions.map((q, index) => `${index + 1}. ${q}`);
		sections.push(`### Suggested Opening Questions\n\n${questionLines.join("\n")}`);
	}

	const briefEntries = Object.entries(dossier.speakerBriefs);
	if (briefEntries.length > 0) {
		const briefLines = briefEntries.map(([speakerId, brief]) => `- **${speakerId}**: ${brief}`);
		sections.push(`### Speaker Angles\n\n${briefLines.join("\n")}`);
	}

	return sections.join("\n\n");
}

/** 提取并格式化单个角色的会前准备简报；若研报中未包含该角色则返回 undefined。 */
export function formatSpeakerBrief(dossier: ResearchDossier, speakerId: string): string | undefined {
	const id = speakerId.trim();
	if (!id || !Object.hasOwn(dossier.speakerBriefs, id)) return undefined;
	const brief = dossier.speakerBriefs[id]?.trim();
	if (!brief) return undefined;

	const lines: string[] = [
		`## Pre-Show Speaker Brief (${id})`,
		"",
		brief,
	];

	if (dossier.keyFacts.length > 0) {
		lines.push("", "### Key Reference Facts");
		for (const item of dossier.keyFacts) {
			lines.push(item.citation ? `- ${item.fact} ${normalizeCitationTag(item.citation)}` : `- ${item.fact}`);
		}
	}

	return lines.join("\n");
}

/** 构造发给会后出版商的完整提示词。 */
export function buildPublishPrompt(input: PublishInput): string {
	const deliverableType = assertDeliverableType(input.deliverableType);
	const filename = DeliverableFileMap[deliverableType];

	const parts: string[] = [
		`Session Goal: ${input.goal.trim()}`,
		`Deliverable Type: ${deliverableType} (${filename})`,
		"",
	];

	if (input.whiteboardMarkdown?.trim()) {
		parts.push("Shared Whiteboard:", input.whiteboardMarkdown.trim(), "");
	}

	if (input.sourceBundle && input.sourceBundle.chunks.length > 0) {
		parts.push(formatSourceContext(input.sourceBundle), "");
	}

	parts.push(
		"Episode Transcript:",
		input.transcript.trim(),
		"",
		`Synthesize this episode into a publication-ready "${deliverableType}" deliverable and return ONLY a valid JSON object matching this exact schema:`,
		'{ "title": "string", "markdown": "string" }',
	);

	return parts.join("\n");
}

/** 从模型输出中提取并校验会后交付物（PublishedDeliverable）。 */
export function parsePublishedDeliverable(
	raw: string,
	deliverableType: DeliverableType,
): PublishedDeliverable {
	const validType = assertDeliverableType(deliverableType);
	const jsonText = extractJsonText(raw, "Post-show publisher");
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(
			`Malformed published deliverable JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!isPlainObject(parsed)) {
		throw new Error("Malformed published deliverable: expected a JSON object");
	}
	if (typeof parsed.title !== "string" || !parsed.title.trim()) {
		throw new Error('Malformed published deliverable: missing non-empty "title"');
	}
	if (typeof parsed.markdown !== "string" || !parsed.markdown.trim()) {
		throw new Error('Malformed published deliverable: missing non-empty "markdown"');
	}

	return {
		deliverableType: validType,
		filename: DeliverableFileMap[validType],
		title: parsed.title.trim(),
		markdown: parsed.markdown.trim(),
	};
}

/** 运行会前研究 Agent，返回结构化 ResearchDossier。 */
export async function runPreShowResearch(
	root: string,
	goal: string,
	speakers: readonly ResearchSpeakerInput[],
	options?: PreShowResearchOptions,
): Promise<ResearchDossier> {
	const prompt = buildResearchPrompt(goal, speakers, options?.sourceBundle);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/researcher.md", prompt, {
				label: "Pre-show researcher",
				model: options?.model,
				signal: options?.signal,
			});
	return parseResearchDossier(raw);
}

/** 运行会后出版 Agent，返回结构化 PublishedDeliverable。 */
export async function runPostShowPublisher(
	root: string,
	input: PublishInput,
	options?: PostShowPublishOptions,
): Promise<PublishedDeliverable> {
	const prompt = buildPublishPrompt(input);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/publisher.md", prompt, {
				label: "Post-show publisher",
				model: options?.model,
				signal: options?.signal,
			});
	return parsePublishedDeliverable(raw, input.deliverableType);
}
