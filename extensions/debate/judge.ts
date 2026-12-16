/** 独立 AI 评委：对完整辩论记录进行多维度打分与裁决。 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

export const DEFAULT_JUDGE_MODEL = "openai-codex/gpt-6.2-sol";
const TIMEOUT_MS = 5 * 60_000;

export interface SpeakerScore {
	speaker: string;
	clarity: number;
	evidence: number;
	responsiveness: number;
	persuasion: number;
	total: number;
	comment: string;
}

export interface JudgeVerdict {
	judge: string;
	winner: string;
	summary: string;
	scores: SpeakerScore[];
}

export interface JudgeOptions {
	model?: string;
	signal?: AbortSignal;
	runner?: (prompt: string) => Promise<string>;
}

/** 构造发给评委的完整提示词。 */
export function buildJudgePrompt(topic: string, participants: string[], transcript: string): string {
	const cast = participants.length ? participants.join(", ") : "(unspecified)";
	return [
		`Debate Topic: ${topic}`,
		`Participants: ${cast}`,
		"",
		"Transcript:",
		transcript.trim(),
		"",
		"Evaluate each participant impartially and return ONLY a valid JSON object matching this exact schema:",
		'{ "judge": "string", "winner": "string", "summary": "string", "scores": [{ "speaker": "string", "clarity": 1-10, "evidence": 1-10, "responsiveness": 1-10, "persuasion": 1-10, "total": 4-40, "comment": "string" }] }',
	].join("\n");
}

function extractJsonText(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Judge output is empty");

	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]?.trim()) return fenced[1].trim();

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		return trimmed.slice(firstBrace, lastBrace + 1);
	}
	return trimmed;
}

function validateScore(value: unknown, field: string, speaker: string): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 10) {
		throw new Error(`Invalid "${field}" score for ${speaker}: expected a number between 1 and 10, got ${String(value)}`);
	}
	return value;
}

/** 从模型输出中提取并校验评委裁决。 */
export function parseJudgeVerdict(raw: string, judgeName?: string): JudgeVerdict {
	const jsonText = extractJsonText(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(`Malformed judge verdict JSON: ${error instanceof Error ? error.message : String(error)}`);
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Malformed judge verdict: expected a JSON object");
	}
	const record = parsed as Record<string, unknown>;

	if (typeof record.winner !== "string" || !record.winner.trim()) {
		throw new Error("Malformed judge verdict: missing non-empty \"winner\"");
	}
	if (typeof record.summary !== "string" || !record.summary.trim()) {
		throw new Error("Malformed judge verdict: missing non-empty \"summary\"");
	}
	if (!Array.isArray(record.scores) || record.scores.length === 0) {
		throw new Error("Malformed judge verdict: \"scores\" must be a non-empty array");
	}

	const scores: SpeakerScore[] = record.scores.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`Malformed judge verdict: scores[${index}] must be an object`);
		}
		const item = entry as Record<string, unknown>;
		if (typeof item.speaker !== "string" || !item.speaker.trim()) {
			throw new Error(`Malformed judge verdict: scores[${index}] missing non-empty "speaker"`);
		}
		const speaker = item.speaker.trim();
		const clarity = validateScore(item.clarity, "clarity", speaker);
		const evidence = validateScore(item.evidence, "evidence", speaker);
		const responsiveness = validateScore(item.responsiveness, "responsiveness", speaker);
		const persuasion = validateScore(item.persuasion, "persuasion", speaker);
		const total = clarity + evidence + responsiveness + persuasion;
		if (item.comment !== undefined && typeof item.comment !== "string") {
			throw new Error(`Malformed judge verdict: scores[${index}].comment must be a string`);
		}
		return {
			speaker,
			clarity,
			evidence,
			responsiveness,
			persuasion,
			total,
			comment: (item.comment ?? "").trim(),
		};
	});

	const judge =
		judgeName?.trim() ||
		(typeof record.judge === "string" && record.judge.trim()) ||
		"AI Judge";

	return {
		judge,
		winner: record.winner.trim(),
		summary: record.summary.trim(),
		scores,
	};
}

function escapeCell(text: string): string {
	return text.replaceAll("|", "\\|").replace(/\r?\n+/g, " ").trim();
}

/** 将一位或多位评委的裁决格式化为 Markdown 计分表。 */
export function formatVerdictMarkdown(verdicts: JudgeVerdict[]): string {
	if (!verdicts.length) return "";
	const sections = verdicts.map((verdict) => {
		const rows = verdict.scores.map(
			(s) =>
				`| ${escapeCell(s.speaker)} | ${s.clarity} | ${s.evidence} | ${s.responsiveness} | ${s.persuasion} | **${s.total}** | ${escapeCell(s.comment)} |`,
		);
		return [
			`### ${verdict.judge}`,
			"",
			`**Winner:** ${verdict.winner}`,
			"",
			verdict.summary,
			"",
			"| Speaker | Clarity | Evidence | Responsiveness | Persuasion | Total | Comment |",
			"| --- | ---: | ---: | ---: | ---: | ---: | --- |",
			...rows,
		].join("\n");
	});
	return ["## Judges' Scorecard", "", ...sections].join("\n\n").replace(/\n{3,}/g, "\n\n");
}

interface PiAssistantMessage {
	role?: string;
	stopReason?: string;
	errorMessage?: string;
	content?: Array<{ type: string; text?: string }>;
}

async function runPiPrompt(
	root: string,
	systemPromptRelPath: string,
	model: string,
	prompt: string,
	signal: AbortSignal | undefined,
): Promise<string> {
	const args = [
		"-p", "--mode", "json", "--no-session",
		"--no-extensions", "--no-skills", "--no-prompt-templates", "--no-mcp", "--no-tools",
		"--model", model,
		"--thinking", "low",
		"--system-prompt", resolve(root, systemPromptRelPath),
	];
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const proc = spawn("pi", args, {
		cwd: root,
		stdio: ["pipe", "pipe", "pipe"],
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	proc.stdin.on("error", () => {});
	proc.stdin.end(prompt);

	let stderr = "";
	let final: PiAssistantMessage | undefined;
	proc.stderr.on("data", (chunk) => (stderr += chunk));
	const exited = new Promise<number | null>((done, fail) => {
		proc.on("error", fail);
		proc.on("close", done);
	});
	const read = (async () => {
		for await (const line of createInterface({ input: proc.stdout })) {
			if (!line.startsWith("{")) continue;
			const event = JSON.parse(line);
			if (event.type === "message_end" && event.message?.role === "assistant") {
				final = event.message;
			}
		}
	})();

	let code: number | null;
	try {
		[code] = await Promise.all([exited, read]);
	} catch (error) {
		if (timeout.aborted) throw new Error(`Judge (${model}) timed out after ${TIMEOUT_MS / 60_000} minutes`);
		throw error;
	}
	const text = (final?.content ?? [])
		.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
		.join("")
		.trim();
	if (code !== 0 || !final || final.stopReason === "error" || !text) {
		throw new Error(`Judge (${model}) failed: ${final?.errorMessage || stderr.trim() || `exit code ${code}`}`);
	}
	return text;
}

/** 运行独立 AI 评委并返回结构化裁决。 */
export async function runJudge(
	root: string,
	topic: string,
	participants: string[],
	transcript: string,
	options?: JudgeOptions,
): Promise<JudgeVerdict> {
	const model = options?.model ?? DEFAULT_JUDGE_MODEL;
	const prompt = buildJudgePrompt(topic, participants, transcript);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runPiPrompt(root, "prompts/judge.md", model, prompt, options?.signal);
	return parseJudgeVerdict(raw, options?.model);
}
