/** 多集播客课程生成器：规划结构化课程大纲、生成连续性上下文与 Markdown 课程手册。 */
import { DEFAULT_UTILITY_MODEL, runUtilityPrompt } from "./utility-runner.ts";

export const DEFAULT_COURSE_MODEL = DEFAULT_UTILITY_MODEL;
export const DEFAULT_COURSE_COUNT = 6;
export const MIN_COURSE_COUNT = 2;
export const MAX_COURSE_COUNT = 12;

export interface CourseEpisodeSpec {
	number: number;
	title: string;
	summary: string;
	learningGoals: string[];
	buildsOn: string[];
	suggestedGuest?: string;
}

export interface CourseSyllabus {
	topic: string;
	level: string;
	style: string;
	episodes: CourseEpisodeSpec[];
}

export interface CompletedEpisodeRecap {
	number: number;
	title: string;
	summary: string;
	transcriptPath?: string;
	mp3Path?: string;
	notesPath?: string;
	quizPath?: string;
}

export type EpisodeStatus = "pending" | "completed" | "failed";

export interface EpisodeProgressRecord {
	number: number;
	status: EpisodeStatus;
	episodeDir?: string;
	recap?: CompletedEpisodeRecap;
	error?: string;
	updatedAt?: string;
}

export interface EpisodeProgressUpdate {
	status: EpisodeStatus;
	episodeDir?: string;
	recap?: CompletedEpisodeRecap;
	error?: string;
	updatedAt?: string;
}

export interface CoursePlanPromptOptions {
	level?: string;
	style?: string;
	background?: string;
	availableGuests?: { id: string; name: string }[];
	sourceContext?: string;
}

export interface PlanCourseOptions extends CoursePlanPromptOptions {
	model?: string;
	signal?: AbortSignal;
	runner?: (prompt: string) => Promise<string>;
}

/** 校验并解析课程主题与集数（默认 6 集，范围 2..12）。 */
export function parseCourseArgs(topic: string, count?: string | number): { topic: string; count: number } {
	const cleanedTopic = typeof topic === "string" ? topic.trim() : "";
	if (!cleanedTopic) {
		throw new Error("课程主题不能为空");
	}

	if (count === undefined || (typeof count === "string" && !count.trim())) {
		return { topic: cleanedTopic, count: DEFAULT_COURSE_COUNT };
	}

	let parsed: number;
	if (typeof count === "number") {
		parsed = count;
	} else if (typeof count === "string") {
		const trimmed = count.trim();
		if (!/^\d+$/.test(trimmed)) {
			throw new Error(`无效的课程集数 "${trimmed}"：请输入 ${MIN_COURSE_COUNT} 到 ${MAX_COURSE_COUNT} 之间的整数`);
		}
		parsed = Number(trimmed);
	} else {
		throw new Error(`无效的课程集数：请输入 ${MIN_COURSE_COUNT} 到 ${MAX_COURSE_COUNT} 之间的整数`);
	}

	if (!Number.isInteger(parsed) || parsed < MIN_COURSE_COUNT || parsed > MAX_COURSE_COUNT) {
		throw new Error(`课程集数必须在 ${MIN_COURSE_COUNT} 到 ${MAX_COURSE_COUNT} 之间，当前为 ${parsed}`);
	}

	return { topic: cleanedTopic, count: parsed };
}

/** 将课程主题转换为安全的目录 slug。 */
export function slugifyCourse(text: string): string {
	const normalized = text
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
	const slug = normalized
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");
	return slug || "course";
}

/** 构造发给课程规划师的完整提示词。 */
export function buildCoursePlanPrompt(
	topic: string,
	count: number,
	options?: CoursePlanPromptOptions,
): string {
	const level = options?.level?.trim() || "intermediate";
	const style = options?.style?.trim() || "socratic";
	const lines: string[] = [
		`Course Topic: ${topic.trim()}`,
		`Number of Episodes: ${count}`,
		`Target Level: ${level}`,
		`Teaching Style: ${style}`,
	];

	if (options?.background?.trim()) {
		lines.push(`Learner Background: ${options.background.trim()}`);
	}

	if (options?.availableGuests?.length) {
		lines.push("");
		lines.push("Available Guests (choose `suggestedGuest` strictly from these IDs):");
		for (const guest of options.availableGuests) {
			lines.push(`- ${guest.id}: ${guest.name}`);
		}
	}

	if (options?.sourceContext?.trim()) {
		lines.push("");
		lines.push("Source Material (ground the curriculum and progression in these sources):");
		lines.push(options.sourceContext.trim());
	}

	lines.push(
		"",
		`Design a progressive ${count}-episode podcast course where each episode explicitly builds on preceding episodes without repeating them.`,
		"Return ONLY a valid JSON object matching this exact schema:",
		'{ "topic": "string", "level": "string", "style": "string", "episodes": [{ "number": 1, "title": "string", "summary": "string", "learningGoals": ["string"], "buildsOn": ["string"], "suggestedGuest": "optional guest id" }] }',
	);

	return lines.join("\n");
}

function extractJsonText(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("Course planner output is empty");

	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]?.trim()) return fenced[1].trim();

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		return trimmed.slice(firstBrace, lastBrace + 1);
	}
	return trimmed;
}

function parseStringArray(value: unknown, label: string, required: boolean): string[] {
	if (value === undefined || value === null) {
		if (required) throw new Error(`Malformed course syllabus: missing non-empty "${label}" array`);
		return [];
	}
	if (!Array.isArray(value)) {
		throw new Error(`Malformed course syllabus: "${label}" must be an array of strings`);
	}
	const items: string[] = [];
	for (let i = 0; i < value.length; i++) {
		const entry = value[i];
		if (typeof entry !== "string") {
			throw new Error(`Malformed course syllabus: ${label}[${i}] must be a string`);
		}
		const trimmed = entry.trim();
		if (trimmed) items.push(trimmed);
	}
	if (required && items.length === 0) {
		throw new Error(`Malformed course syllabus: "${label}" must contain at least one non-empty string`);
	}
	return items;
}

/** 从模型输出中提取、校验并规范化课程大纲。 */
export function parseCourseSyllabus(
	raw: string,
	fallbackTopic: string,
	expectedCount?: number,
): CourseSyllabus {
	const jsonText = extractJsonText(raw);
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch (error) {
		throw new Error(
			`Malformed course syllabus JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Malformed course syllabus: expected a JSON object");
	}
	const record = parsed as Record<string, unknown>;

	if (!Array.isArray(record.episodes) || record.episodes.length === 0) {
		throw new Error('Malformed course syllabus: "episodes" must be a non-empty array');
	}
	if (expectedCount !== undefined && record.episodes.length !== expectedCount) {
		throw new Error(
			`Malformed course syllabus: expected ${expectedCount} episodes, got ${record.episodes.length}`,
		);
	}

	const episodes: CourseEpisodeSpec[] = record.episodes.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`Malformed course syllabus: episodes[${index}] must be an object`);
		}
		const item = entry as Record<string, unknown>;

		if (typeof item.title !== "string" || !item.title.trim()) {
			throw new Error(`Malformed course syllabus: episodes[${index}] missing non-empty "title"`);
		}
		if (typeof item.summary !== "string" || !item.summary.trim()) {
			throw new Error(`Malformed course syllabus: episodes[${index}] missing non-empty "summary"`);
		}

		const learningGoals = parseStringArray(item.learningGoals, `episodes[${index}].learningGoals`, true);
		const buildsOn = parseStringArray(item.buildsOn, `episodes[${index}].buildsOn`, false);

		let suggestedGuest: string | undefined;
		if (item.suggestedGuest !== undefined && item.suggestedGuest !== null) {
			if (typeof item.suggestedGuest !== "string") {
				throw new Error(`Malformed course syllabus: episodes[${index}].suggestedGuest must be a string`);
			}
			const trimmedGuest = item.suggestedGuest.trim();
			if (trimmedGuest) suggestedGuest = trimmedGuest;
		}

		const spec: CourseEpisodeSpec = {
			number: index + 1,
			title: item.title.trim(),
			summary: item.summary.trim(),
			learningGoals,
			buildsOn,
		};
		if (suggestedGuest !== undefined) spec.suggestedGuest = suggestedGuest;
		return spec;
	});

	const topic =
		(typeof record.topic === "string" && record.topic.trim()) ||
		fallbackTopic.trim() ||
		"Untitled Course";
	const level =
		(typeof record.level === "string" && record.level.trim()) || "intermediate";
	const style =
		(typeof record.style === "string" && record.style.trim()) || "socratic";

	return { topic, level, style, episodes };
}

function escapeCell(text: string): string {
	return text.replaceAll("|", "\\|").replace(/\r?\n+/g, " ").trim();
}

function padEpisodeNumber(num: number): string {
	return String(num).padStart(2, "0");
}

function formatArtifactLinks(
	recap: CompletedEpisodeRecap | undefined,
	record?: EpisodeProgressRecord,
): string {
	if (!recap) {
		if (record?.status === "failed") return "Failed";
		return "Pending";
	}
	const links: string[] = [];
	if (recap.transcriptPath) links.push(`[Transcript](${recap.transcriptPath})`);
	if (recap.mp3Path) links.push(`[MP3](${recap.mp3Path})`);
	if (recap.notesPath) links.push(`[Notes](${recap.notesPath})`);
	if (recap.quizPath) links.push(`[Quiz](${recap.quizPath})`);
	return links.length ? links.join(" · ") : "Completed";
}

/** 将课程大纲及已完成集数格式化为可读的 `syllabus.md`。 */
export function formatSyllabusMarkdown(
	syllabus: CourseSyllabus,
	completed?: CompletedEpisodeRecap[],
	progress?: EpisodeProgressRecord[],
): string {
	const completedMap = new Map<number, CompletedEpisodeRecap>();
	for (const item of completed ?? []) {
		completedMap.set(item.number, item);
	}
	const progressMap = new Map<number, EpisodeProgressRecord>();
	for (const item of progress ?? []) {
		progressMap.set(item.number, item);
	}

	const rows = syllabus.episodes.map((ep) => {
		const num = padEpisodeNumber(ep.number);
		const guest = ep.suggestedGuest ? escapeCell(ep.suggestedGuest) : "—";
		const goals = ep.learningGoals.map(escapeCell).join("; ");
		const artifacts = formatArtifactLinks(completedMap.get(ep.number), progressMap.get(ep.number));
		return `| ${num} | ${escapeCell(ep.title)} | ${guest} | ${goals} | ${artifacts} |`;
	});

	const details = syllabus.episodes.map((ep) => {
		const num = padEpisodeNumber(ep.number);
		const recap = completedMap.get(ep.number);
		const record = progressMap.get(ep.number);
		const block: string[] = [
			`### Episode ${num}: ${ep.title}`,
			"",
			ep.summary,
		];
		if (ep.suggestedGuest) {
			block.push("", `**Suggested Guest:** ${ep.suggestedGuest}`);
		}
		if (ep.buildsOn.length > 0) {
			block.push("", `**Builds On:** ${ep.buildsOn.join("; ")}`);
		}
		block.push("", "**Learning Goals:**");
		for (const goal of ep.learningGoals) {
			block.push(`- ${goal}`);
		}
		if (recap) {
			block.push("", `**Artifacts:** ${formatArtifactLinks(recap, record)}`);
		} else if (record?.status === "failed") {
			block.push("", `**Status:** Failed${record.error ? ` (${record.error})` : ""}`);
		}
		return block.join("\n");
	});

	const metaParts = [
		`Level: ${syllabus.level}`,
		`Style: ${syllabus.style}`,
		`Episodes: ${syllabus.episodes.length}`,
	];
	if (completed && completed.length > 0) {
		metaParts.push(`Completed: ${completedMap.size}/${syllabus.episodes.length}`);
	}

	return [
		`# Agora Course · ${syllabus.topic}`,
		"",
		metaParts.join(" · "),
		"",
		"## Syllabus",
		"",
		"| # | Episode | Guest | Learning Goals | Artifacts |",
		"| --- | --- | --- | --- | --- |",
		...rows,
		"",
		"## Episode Details",
		"",
		details.join("\n\n"),
	].join("\n");
}

/** 为第 K 集生成简明的前置集数连续性摘要，避免重复讲解已学内容。 */
export function buildPriorContext(completed: CompletedEpisodeRecap[]): string {
	if (!completed.length) return "";
	const ordered = [...completed].sort((a, b) => a.number - b.number);
	const lines = [
		"Completed prior episodes in this course (explicitly build on these concepts without repeating their introductory explanations):",
		...ordered.map(
			(ep) => `- Episode ${padEpisodeNumber(ep.number)}: ${ep.title.trim()} — ${ep.summary.trim()}`,
		),
	];
	return lines.join("\n");
}

/** 从课程大纲初始化每集的进度记录（默认全部为 pending）。 */
export function initCourseProgress(syllabus: CourseSyllabus): EpisodeProgressRecord[] {
	return [...syllabus.episodes]
		.sort((a, b) => a.number - b.number)
		.map((ep) => ({
			number: ep.number,
			status: "pending" as const,
		}));
}

/** 将已保存的进度记录（或旧版仅含 completed 的状态）与课程大纲对齐规范化。 */
export function normalizeCourseProgress(
	syllabus: CourseSyllabus,
	progress?: EpisodeProgressRecord[],
	completed?: CompletedEpisodeRecap[],
): EpisodeProgressRecord[] {
	const completedMap = new Map<number, CompletedEpisodeRecap>();
	for (const recap of completed ?? []) {
		completedMap.set(recap.number, recap);
	}

	const progressMap = new Map<number, EpisodeProgressRecord>();
	for (const record of progress ?? []) {
		progressMap.set(record.number, record);
	}

	return initCourseProgress(syllabus).map((base) => {
		const existing = progressMap.get(base.number);
		const fallbackRecap = completedMap.get(base.number);

		if (existing) {
			const normalized: EpisodeProgressRecord = {
				number: base.number,
				status: existing.status,
			};
			if (existing.episodeDir) normalized.episodeDir = existing.episodeDir;
			if (existing.recap) {
				normalized.recap = existing.recap;
			} else if (existing.status === "completed" && fallbackRecap) {
				normalized.recap = fallbackRecap;
			}
			if (existing.status === "failed" && existing.error) {
				normalized.error = existing.error;
			}
			if (existing.updatedAt) normalized.updatedAt = existing.updatedAt;
			return normalized;
		}

		if (fallbackRecap) {
			return {
				number: base.number,
				status: "completed",
				recap: fallbackRecap,
			};
		}

		return base;
	});
}

/** 不可变更新单集进度状态（completed 时清除历史 error，failed 时记录 error）。 */
export function updateEpisodeProgress(
	progress: EpisodeProgressRecord[],
	episodeNumber: number,
	update: EpisodeProgressUpdate,
): EpisodeProgressRecord[] {
	const updatedAt = update.updatedAt ?? new Date().toISOString();
	let found = false;

	const buildRecord = (prev?: EpisodeProgressRecord): EpisodeProgressRecord => {
		const next: EpisodeProgressRecord = {
			number: episodeNumber,
			status: update.status,
			updatedAt,
		};
		if (update.status === "completed") {
			const episodeDir = update.episodeDir ?? prev?.episodeDir;
			const recap = update.recap ?? prev?.recap;
			if (episodeDir) next.episodeDir = episodeDir;
			if (recap) next.recap = recap;
		} else if (update.status === "failed") {
			const episodeDir = update.episodeDir ?? prev?.episodeDir;
			if (episodeDir) next.episodeDir = episodeDir;
			if (update.error !== undefined) next.error = update.error;
		}
		return next;
	};

	const result = progress.map((record) => {
		if (record.number !== episodeNumber) return record;
		found = true;
		return buildRecord(record);
	});

	if (!found) {
		result.push(buildRecord());
		result.sort((a, b) => a.number - b.number);
	}

	return result;
}

/** 计算仍需执行的集数编号（包含 pending 与 failed，跳过 completed，按课程顺序返回）。 */
export function getRemainingEpisodeNumbers(
	syllabus: CourseSyllabus,
	progress: EpisodeProgressRecord[],
): number[] {
	const statusMap = new Map<number, EpisodeStatus>();
	for (const record of progress) {
		statusMap.set(record.number, record.status);
	}

	return [...syllabus.episodes]
		.sort((a, b) => a.number - b.number)
		.filter((ep) => statusMap.get(ep.number) !== "completed")
		.map((ep) => ep.number);
}

/** 从进度记录中提取按集数升序排列的 CompletedEpisodeRecap[]，供 buildPriorContext 与 formatSyllabusMarkdown 使用。 */
export function extractCompletedRecaps(
	progress: EpisodeProgressRecord[],
	syllabus?: CourseSyllabus,
): CompletedEpisodeRecap[] {
	const specMap = new Map<number, CourseEpisodeSpec>();
	for (const ep of syllabus?.episodes ?? []) {
		specMap.set(ep.number, ep);
	}

	const recaps: CompletedEpisodeRecap[] = [];
	for (const record of progress) {
		if (record.status !== "completed") continue;
		if (record.recap) {
			recaps.push(record.recap);
			continue;
		}
		const spec = specMap.get(record.number);
		if (spec) {
			recaps.push({
				number: spec.number,
				title: spec.title,
				summary: spec.summary,
			});
		}
	}

	return recaps.sort((a, b) => a.number - b.number);
}

/** 调用课程规划师（或注入的 runner）生成结构化 N 集课程大纲。 */
export async function planCourse(
	root: string,
	topic: string,
	count: number,
	options?: PlanCourseOptions,
): Promise<CourseSyllabus> {
	const parsed = parseCourseArgs(topic, count);
	const prompt = buildCoursePlanPrompt(parsed.topic, parsed.count, options);
	const raw = options?.runner
		? await options.runner(prompt)
		: await runUtilityPrompt(root, "prompts/course-planner.md", prompt, {
				label: "Course planner",
				model: options?.model,
				signal: options?.signal,
			});
	const syllabus = parseCourseSyllabus(raw, parsed.topic, parsed.count);
	return {
		...syllabus,
		level: syllabus.level || options?.level?.trim() || "intermediate",
		style: syllabus.style || options?.style?.trim() || "socratic",
	};
}
