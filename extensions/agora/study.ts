/** 学习模式课后产出：根据节目文字稿与参考资料生成结构化学习笔记（study-notes.md）与自测题（quiz.md）。 */
import { formatSourceContext, formatSourcesMarkdown, type SourceBundle } from "./sources.ts";
import { DEFAULT_UTILITY_MODEL, runUtilityPrompt } from "./utility-runner.ts";

export const DEFAULT_STUDY_MODEL = DEFAULT_UTILITY_MODEL;

export interface QuizQuestion {
	question: string;
	choices?: string[];
	answer: string;
	explanation: string;
	citations?: string[];
}

export interface StudyPack {
	summary: string;
	keyTakeaways: string[];
	concepts: { term: string; definition: string }[];
	misconceptions: string[];
	quiz: QuizQuestion[];
	citations: string[];
}

export interface StudyOptions {
	model?: string;
	sourceBundle?: SourceBundle;
	signal?: AbortSignal;
	runner?: (prompt: string) => Promise<string>;
}

/** 构造发给学习笔记生成器的完整提示词。 */
export function buildStudyPrompt(
	topic: string,
	guest: string,
	transcript: string,
	sourceBundle?: SourceBundle,
): string {
	const parts: string[] = [
		`Learning Topic: ${topic}`,
		`Teacher / Guest: ${guest}`,
		"",
	];

	if (sourceBundle && sourceBundle.chunks.length > 0) {
		parts.push(formatSourceContext(sourceBundle), "");
	}

	parts.push(
		"Episode Transcript:",
		transcript.trim(),
		"",
		"Synthesize this learning episode into a concise, high-signal study pack and return ONLY a valid JSON object matching this exact schema:",
		'{ "summary": "string", "keyTakeaways": ["string"], "concepts": [{ "term": "string", "definition": "string" }], "misconceptions": ["string"], "quiz": [{ "question": "string", "choices": ["optional string"], "answer": "string", "explanation": "string", "citations": ["optional S1"] }], "citations": ["S1"] }',
	);

	return parts.join("\n");
}

function extractJsonText(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Study pack output is empty");

	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]?.trim()) return fenced[1].trim();

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		return trimmed.slice(firstBrace, lastBrace + 1);
	}
	return trimmed;
}

function parseStringArray(value: unknown, field: string, allowEmpty: boolean): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`Malformed study pack: "${field}" must be an array of strings`);
	}
	const items = value.map((entry, index) => {
		if (typeof entry !== "string" || !entry.trim()) {
			throw new Error(`Malformed study pack: ${field}[${index}] must be a non-empty string`);
		}
		return entry.trim();
	});
	if (!allowEmpty && items.length === 0) {
		throw new Error(`Malformed study pack: "${field}" must be a non-empty array`);
	}
	return items;
}

function parseOptionalStringArray(value: unknown, field: string): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) {
		throw new Error(`Malformed study pack: "${field}" must be an array of strings`);
	}
	const items = value
		.map((entry, index) => {
			if (typeof entry !== "string") {
				throw new Error(`Malformed study pack: ${field}[${index}] must be a string`);
			}
			return entry.trim();
		})
		.filter(Boolean);
	return items.length > 0 ? items : undefined;
}

/** 从模型输出中提取并校验结构化学习包。 */
export function parseStudyPack(raw: string): StudyPack {
	const jsonText = extractJsonText(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(`Malformed study pack JSON: ${error instanceof Error ? error.message : String(error)}`);
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Malformed study pack: expected a JSON object");
	}
	const record = parsed as Record<string, unknown>;

	if (typeof record.summary !== "string" || !record.summary.trim()) {
		throw new Error('Malformed study pack: missing non-empty "summary"');
	}
	const keyTakeaways = parseStringArray(record.keyTakeaways, "keyTakeaways", false);

	if (!Array.isArray(record.concepts)) {
		throw new Error('Malformed study pack: "concepts" must be an array');
	}
	const concepts = record.concepts.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`Malformed study pack: concepts[${index}] must be an object`);
		}
		const item = entry as Record<string, unknown>;
		if (typeof item.term !== "string" || !item.term.trim()) {
			throw new Error(`Malformed study pack: concepts[${index}] missing non-empty "term"`);
		}
		if (typeof item.definition !== "string" || !item.definition.trim()) {
			throw new Error(`Malformed study pack: concepts[${index}] missing non-empty "definition"`);
		}
		return {
			term: item.term.trim(),
			definition: item.definition.trim(),
		};
	});

	const misconceptions =
		record.misconceptions === undefined ? [] : parseStringArray(record.misconceptions, "misconceptions", true);

	if (!Array.isArray(record.quiz) || record.quiz.length === 0) {
		throw new Error('Malformed study pack: "quiz" must be a non-empty array');
	}
	const quiz: QuizQuestion[] = record.quiz.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`Malformed study pack: quiz[${index}] must be an object`);
		}
		const item = entry as Record<string, unknown>;
		if (typeof item.question !== "string" || !item.question.trim()) {
			throw new Error(`Malformed study pack: quiz[${index}] missing non-empty "question"`);
		}
		if (typeof item.answer !== "string" || !item.answer.trim()) {
			throw new Error(`Malformed study pack: quiz[${index}] missing non-empty "answer"`);
		}
		if (typeof item.explanation !== "string" || !item.explanation.trim()) {
			throw new Error(`Malformed study pack: quiz[${index}] missing non-empty "explanation"`);
		}
		const choices = parseOptionalStringArray(item.choices, `quiz[${index}].choices`);
		const citations = parseOptionalStringArray(item.citations, `quiz[${index}].citations`);
		return {
			question: item.question.trim(),
			...(choices ? { choices } : {}),
			answer: item.answer.trim(),
			explanation: item.explanation.trim(),
			...(citations ? { citations } : {}),
		};
	});

	const citations = record.citations === undefined ? [] : parseStringArray(record.citations, "citations", true);

	return {
		summary: record.summary.trim(),
		keyTakeaways,
		concepts,
		misconceptions,
		quiz,
		citations,
	};
}

/** 格式化为 study-notes.md。 */
export function formatStudyNotesMarkdown(
	topic: string,
	guest: string,
	pack: StudyPack,
	sourceBundle?: SourceBundle,
): string {
	const sections: string[] = [
		`# Study Notes · ${topic}`,
		`Teacher / Guest: ${guest}`,
		`## Summary\n\n${pack.summary}`,
		`## Key Takeaways\n\n${pack.keyTakeaways.map((item) => `- ${item}`).join("\n")}`,
	];

	if (pack.concepts.length > 0) {
		sections.push(
			`## Core Concepts\n\n${pack.concepts.map((c) => `- **${c.term}**: ${c.definition}`).join("\n")}`,
		);
	}

	if (pack.misconceptions.length > 0) {
		sections.push(
			`## Misconceptions Cleared\n\n${pack.misconceptions.map((m) => `- ${m}`).join("\n")}`,
		);
	}

	if (sourceBundle && sourceBundle.chunks.length > 0) {
		sections.push(formatSourcesMarkdown(sourceBundle));
	} else if (pack.citations.length > 0) {
		sections.push(`## Sources & References\n\n${pack.citations.map((c) => `- ${c}`).join("\n")}`);
	}

	return sections.join("\n\n");
}

function formatChoiceLine(choice: string, index: number): string {
	if (/^[A-Za-z][.)]\s+/.test(choice)) return `   - ${choice}`;
	const letter = String.fromCharCode(65 + index);
	return `   - ${letter}. ${choice}`;
}

function formatCitationTag(citation: string): string {
	return /^\[.*\]$/.test(citation) ? citation : `[${citation}]`;
}

/** 格式化为 quiz.md：题目在前，答案与解析独立放在底部。 */
export function formatQuizMarkdown(topic: string, pack: StudyPack): string {
	const questionBlocks = pack.quiz.map((q, index) => {
		const lines = [`${index + 1}. ${q.question}`];
		if (q.choices && q.choices.length > 0) {
			lines.push(...q.choices.map((choice, cIndex) => formatChoiceLine(choice, cIndex)));
		}
		return lines.join("\n");
	});

	const answerBlocks = pack.quiz.map((q, index) => {
		const citeSuffix =
			q.citations && q.citations.length > 0
				? ` *(${q.citations.map(formatCitationTag).join(", ")})*`
				: "";
		return `${index + 1}. **Answer:** ${q.answer}\n   **Explanation:** ${q.explanation}${citeSuffix}`;
	});

	return [
		`# Self-Check Quiz · ${topic}`,
		"## Questions",
		questionBlocks.join("\n\n"),
		"---",
		"## Answer Key & Explanations",
		answerBlocks.join("\n\n"),
	].join("\n\n");
}

/** 运行学习笔记与自测题生成器，返回结构化 StudyPack。 */
export async function generateStudyPack(
	root: string,
	topic: string,
	guest: string,
	transcript: string,
	options?: StudyOptions,
): Promise<StudyPack> {
	const prompt = buildStudyPrompt(topic, guest, transcript, options?.sourceBundle);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/study-notes.md", prompt, {
				label: "Study pack generator",
				model: options?.model,
				signal: options?.signal,
			});
	return parseStudyPack(raw);
}
