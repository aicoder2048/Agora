/** 目标收敛评估器（Goal Critic）：基于显式退出条件评估会话是否已收敛并给出下一轮聚焦建议。 */
import { DEFAULT_UTILITY_MODEL, runUtilityPrompt } from "./utility-runner.ts";

export const DEFAULT_CRITIC_MODEL = DEFAULT_UTILITY_MODEL;
const DEFAULT_MIN_CONFIDENCE = 0.7;

export type CriticRecommendation = "continue" | "conclude";

export interface ConvergenceAssessment {
	converged: boolean;
	confidence: number;
	metCriteria: string[];
	unmetCriteria: string[];
	recommendation: CriticRecommendation;
	nextFocus: string;
	summary: string;
}

export interface CriticInput {
	goal: string;
	format: string;
	exitCriteria: string[];
	round: number;
	maxRounds: number;
	transcript: string;
	whiteboardSummary?: string;
}

export type CriticRunner = (prompt: string) => Promise<string>;

export interface CriticOptions {
	model?: string;
	signal?: AbortSignal;
	runner?: CriticRunner;
}

/** 构造发给目标收敛评估器的完整提示词。 */
export function buildCriticPrompt(input: CriticInput): string {
	const criteriaLines = input.exitCriteria.length
		? input.exitCriteria.map((criterion, index) => `${index + 1}. ${criterion.trim()}`)
		: ["(No explicit exit criteria provided — evaluate whether the goal has been thoroughly satisfied.)"];

	const sections = [
		`Session Goal: ${input.goal.trim()}`,
		`Format: ${input.format.trim()}`,
		`Progress: Round ${input.round} of ${input.maxRounds}`,
		"",
		"Exit Criteria:",
		...criteriaLines,
	];

	if (input.whiteboardSummary?.trim()) {
		sections.push("", "Whiteboard Summary:", input.whiteboardSummary.trim());
	}

	sections.push(
		"",
		"Transcript So Far:",
		input.transcript.trim(),
		"",
		"Evaluate whether the session has converged on the goal and exit criteria, and return ONLY a valid JSON object matching this exact schema:",
		'{ "converged": boolean, "confidence": 0.0-1.0, "metCriteria": ["string"], "unmetCriteria": ["string"], "recommendation": "continue" | "conclude", "nextFocus": "string", "summary": "string" }',
	);

	return sections.join("\n");
}

function extractJsonText(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Goal critic output is empty");

	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]?.trim()) return fenced[1].trim();

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		return trimmed.slice(firstBrace, lastBrace + 1);
	}
	return trimmed;
}

function validateStringArray(value: unknown, field: string): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`Malformed convergence assessment: "${field}" must be an array of strings`);
	}
	return value.map((entry, index) => {
		if (typeof entry !== "string") {
			throw new Error(`Malformed convergence assessment: ${field}[${index}] must be a string`);
		}
		return entry.trim();
	}).filter((item) => item.length > 0);
}

/** 从模型输出中提取并校验目标收敛评估结果。 */
export function parseConvergenceAssessment(raw: string): ConvergenceAssessment {
	const jsonText = extractJsonText(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(
			`Malformed convergence assessment JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Malformed convergence assessment: expected a JSON object");
	}
	const record = parsed as Record<string, unknown>;

	if (typeof record.converged !== "boolean") {
		throw new Error('Malformed convergence assessment: "converged" must be a boolean');
	}

	if (
		typeof record.confidence !== "number" ||
		!Number.isFinite(record.confidence) ||
		record.confidence < 0 ||
		record.confidence > 1
	) {
		throw new Error(
			`Malformed convergence assessment: "confidence" must be a number between 0 and 1, got ${String(record.confidence)}`,
		);
	}

	if (typeof record.recommendation !== "string") {
		throw new Error('Malformed convergence assessment: "recommendation" must be "continue" or "conclude"');
	}
	const normalizedRec = record.recommendation.trim().toLowerCase();
	if (normalizedRec !== "continue" && normalizedRec !== "conclude") {
		throw new Error(
			`Malformed convergence assessment: invalid "recommendation" "${record.recommendation}", expected "continue" or "conclude"`,
		);
	}

	const metCriteria = validateStringArray(record.metCriteria, "metCriteria");
	const unmetCriteria = validateStringArray(record.unmetCriteria, "unmetCriteria");

	if (record.nextFocus !== undefined && typeof record.nextFocus !== "string") {
		throw new Error('Malformed convergence assessment: "nextFocus" must be a string');
	}

	if (typeof record.summary !== "string" || !record.summary.trim()) {
		throw new Error('Malformed convergence assessment: missing non-empty "summary"');
	}

	return {
		converged: record.converged,
		confidence: record.confidence,
		metCriteria,
		unmetCriteria,
		recommendation: normalizedRec,
		nextFocus: (record.nextFocus ?? "").trim(),
		summary: record.summary.trim(),
	};
}

/** 判断会话是否应停止：达到最大轮数必停，或满足收敛 + 建议结束 + 置信度阈值时提前结束。 */
export function shouldStopSession(
	assessment: ConvergenceAssessment,
	round: number,
	maxRounds: number,
	options?: { minConfidence?: number },
): { stop: boolean; reason: string } {
	const minConfidence = options?.minConfidence ?? DEFAULT_MIN_CONFIDENCE;

	if (round >= maxRounds) {
		return {
			stop: true,
			reason: `Reached maximum round limit (${round}/${maxRounds}).`,
		};
	}

	if (
		assessment.converged &&
		assessment.recommendation === "conclude" &&
		assessment.confidence >= minConfidence
	) {
		return {
			stop: true,
			reason: `Converged at round ${round}/${maxRounds} with confidence ${assessment.confidence.toFixed(2)} (>= ${minConfidence.toFixed(2)}).`,
		};
	}

	if (!assessment.converged) {
		return {
			stop: false,
			reason: `Not yet converged at round ${round}/${maxRounds} (${assessment.unmetCriteria.length} unmet criteria).`,
		};
	}

	if (assessment.recommendation !== "conclude") {
		return {
			stop: false,
			reason: `Critic recommended "${assessment.recommendation}" despite convergence flag at round ${round}/${maxRounds}.`,
		};
	}

	return {
		stop: false,
		reason: `Convergence confidence ${assessment.confidence.toFixed(2)} is below threshold ${minConfidence.toFixed(2)} at round ${round}/${maxRounds}.`,
	};
}

/** 生成给主持人的简明收敛提示，列出未满足条件与下一轮聚焦点。 */
export function formatCriticHint(assessment: ConvergenceAssessment): string {
	const lines: string[] = [
		`Goal Critic (confidence ${Math.round(assessment.confidence * 100)}%, recommendation: ${assessment.recommendation}):`,
	];

	if (assessment.unmetCriteria.length > 0) {
		lines.push("Unmet criteria:");
		for (const criterion of assessment.unmetCriteria) {
			lines.push(`- ${criterion}`);
		}
	}

	if (assessment.nextFocus.trim()) {
		lines.push(`Next focus: ${assessment.nextFocus.trim()}`);
	} else if (assessment.unmetCriteria.length === 0) {
		lines.push(`Summary: ${assessment.summary}`);
	}

	return lines.join("\n");
}

/** 运行目标收敛评估器并返回结构化收敛评估。 */
export async function evaluateConvergence(
	root: string,
	input: CriticInput,
	options?: CriticOptions,
): Promise<ConvergenceAssessment> {
	const prompt = buildCriticPrompt(input);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/goal-critic.md", prompt, {
				label: "Goal critic",
				model: options?.model,
				signal: options?.signal,
			});
	return parseConvergenceAssessment(raw);
}
