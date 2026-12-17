/** 实时事实核查：对单次辩手发言中的可验证事实声明进行核查。 */
import { DEFAULT_UTILITY_MODEL, runUtilityPrompt } from "./utility-runner.ts";

export const DEFAULT_FACTCHECK_MODEL = DEFAULT_UTILITY_MODEL;

export type ClaimRating = "accurate" | "misleading" | "unverified" | "false";

export interface FactCheckItem {
	claim: string;
	rating: ClaimRating;
	note: string;
}

export interface FactCheckResult {
	speaker: string;
	round: number;
	items: FactCheckItem[];
}

export interface FactCheckOptions {
	model?: string;
	signal?: AbortSignal;
	runner?: (prompt: string) => Promise<string>;
}

const VALID_RATINGS = new Set<ClaimRating>(["accurate", "misleading", "unverified", "false"]);

const RATING_ALIASES: Record<string, ClaimRating> = {
	accurate: "accurate",
	true: "accurate",
	correct: "accurate",
	verified: "accurate",
	misleading: "misleading",
	"partially true": "misleading",
	"half true": "misleading",
	exaggerated: "misleading",
	"lacks context": "misleading",
	unverified: "unverified",
	unproven: "unverified",
	unsupported: "unverified",
	unknown: "unverified",
	false: "false",
	inaccurate: "false",
	incorrect: "false",
	"mostly false": "false",
};

/** 构造发给事实核查员的提示词。 */
export function buildFactCheckPrompt(topic: string, speakerName: string, speech: string): string {
	return [
		`Debate Topic: ${topic}`,
		`Speaker: ${speakerName}`,
		"",
		"Speech:",
		speech.trim(),
		"",
		"Extract only verifiable factual claims (ignore opinions, predictions, and value judgments) and return ONLY a valid JSON object matching this exact schema:",
		'{ "items": [{ "claim": "string", "rating": "accurate" | "misleading" | "unverified" | "false", "note": "string" }] }',
		'If the speech contains no verifiable factual claims, return { "items": [] }.',
	].join("\n");
}

function extractJsonText(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Fact-check output is empty");

	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]?.trim()) return fenced[1].trim();

	const firstObj = trimmed.indexOf("{");
	const lastObj = trimmed.lastIndexOf("}");
	const firstArr = trimmed.indexOf("[");
	const lastArr = trimmed.lastIndexOf("]");

	if (firstArr !== -1 && lastArr > firstArr && (firstObj === -1 || firstArr < firstObj)) {
		return trimmed.slice(firstArr, lastArr + 1);
	}
	if (firstObj !== -1 && lastObj > firstObj) {
		return trimmed.slice(firstObj, lastObj + 1);
	}
	return trimmed;
}

function normalizeRating(rawRating: unknown, index: number): ClaimRating {
	if (typeof rawRating !== "string" || !rawRating.trim()) {
		throw new Error(`Malformed fact-check item[${index}]: missing "rating"`);
	}
	const key = rawRating.trim().toLowerCase().replace(/[_-]+/g, " ");
	const normalized = RATING_ALIASES[key];
	if (normalized && VALID_RATINGS.has(normalized)) return normalized;
	throw new Error(`Malformed fact-check item[${index}]: unknown rating "${rawRating}"`);
}

/** 从模型输出中提取并规范化事实核查结果。 */
export function parseFactCheckResult(raw: string, speaker: string, round: number): FactCheckResult {
	const jsonText = extractJsonText(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(`Malformed fact-check JSON: ${error instanceof Error ? error.message : String(error)}`);
	}

	let rawItems: unknown;
	if (Array.isArray(parsed)) {
		rawItems = parsed;
	} else if (parsed && typeof parsed === "object") {
		const record = parsed as Record<string, unknown>;
		rawItems = record.items ?? record.claims;
	}

	if (!Array.isArray(rawItems)) {
		throw new Error('Malformed fact-check output: expected an array or object with "items" array');
	}

	const items: FactCheckItem[] = rawItems.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`Malformed fact-check item[${index}]: expected an object`);
		}
		const item = entry as Record<string, unknown>;
		if (typeof item.claim !== "string" || !item.claim.trim()) {
			throw new Error(`Malformed fact-check item[${index}]: missing non-empty "claim"`);
		}
		if (item.note !== undefined && typeof item.note !== "string") {
			throw new Error(`Malformed fact-check item[${index}]: "note" must be a string`);
		}
		return {
			claim: item.claim.trim(),
			rating: normalizeRating(item.rating, index),
			note: (item.note ?? "").trim(),
		};
	});

	return { speaker, round, items };
}

/** 仅当存在 misleading、false 或 unverified 条目时，返回给主持人的简明追问提示。 */
export function formatFactCheckHint(result: FactCheckResult): string | undefined {
	const flagged = result.items.filter((item) => item.rating !== "accurate");
	if (!flagged.length) return undefined;
	const lines = flagged.map((item) => {
		const tag = item.rating.toUpperCase();
		const detail = item.note ? ` — ${item.note}` : "";
		return `- [${tag}] "${item.claim}"${detail}`;
	});
	return [
		`Fact-check alert for ${result.speaker} (Round ${result.round}):`,
		...lines,
	].join("\n");
}

function escapeCell(text: string): string {
	return text.replaceAll("|", "\\|").replace(/\r?\n+/g, " ").trim();
}

/** 将整场辩论的事实核查记录格式化为 Markdown 附录。 */
export function formatFactCheckMarkdown(results: FactCheckResult[]): string {
	const nonEmpty = results.filter((r) => r.items.length > 0);
	if (!nonEmpty.length) return "";
	const sections = nonEmpty.map((result) => {
		const rows = result.items.map(
			(item) =>
				`| ${escapeCell(item.claim)} | ${item.rating.toUpperCase()} | ${escapeCell(item.note)} |`,
		);
		return [
			`### Round ${result.round} — ${result.speaker}`,
			"",
			"| Claim | Rating | Note |",
			"| --- | --- | --- |",
			...rows,
		].join("\n");
	});
	return ["## Fact-Check Log", "", ...sections].join("\n\n").replace(/\n{3,}/g, "\n\n");
}

/** 对单次发言运行事实核查并返回结构化结果。 */
export async function checkSpeechClaims(
	root: string,
	topic: string,
	speakerName: string,
	round: number,
	speech: string,
	options?: FactCheckOptions,
): Promise<FactCheckResult> {
	const prompt = buildFactCheckPrompt(topic, speakerName, speech);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/factchecker.md", prompt, {
				label: "Fact-checker",
				model: options?.model,
				signal: options?.signal,
			});
	return parseFactCheckResult(raw, speakerName, round);
}
