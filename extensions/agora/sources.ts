/** NotebookLM 风格的资料摄取：支持本地文件、目录、PDF 与网页 URL，切分为带引用编号 [S1]..[Sn] 的资料块。 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

export const DEFAULT_MAX_TOTAL_CHARS = 24_000;
export const DEFAULT_MAX_CHUNK_CHARS = 3_000;

const SUPPORTED_TEXT_EXTS = new Set([
	".md",
	".txt",
	".json",
	".html",
	".htm",
	".ts",
	".js",
	".py",
	".rs",
	".go",
	".csv",
]);

const SKIPPED_DIRS = new Set(["node_modules", "__pycache__", "episodes", "voices"]);

export interface SourceChunk {
	id: string;
	title: string;
	origin: string;
	text: string;
}

export interface SourceBundle {
	label: string;
	chunks: SourceChunk[];
	totalChars: number;
	truncated: boolean;
}

export interface LoadSourcesOptions {
	cwd?: string;
	maxTotalChars?: number;
	maxChunkChars?: number;
	fetcher?: (url: string) => Promise<{ text: string; contentType?: string }>;
	pdfExtractor?: (filePath: string) => Promise<string>;
}

interface RawSourceDoc {
	title: string;
	origin: string;
	text: string;
	labelHint: string;
}

/** 判断字符串是否为单个 http(s) URL（不含空白字符）。 */
export function isUrl(input: string): boolean {
	return /^https?:\/\/\S+$/i.test(input.trim());
}

function resolveLocalPath(rawPath: string, cwd?: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "~") return homedir();
	if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
	return resolve(cwd ?? process.cwd(), trimmed);
}

function splitSpecEntries(input: string, cwd?: string): string[] {
	const trimmed = input.trim();
	if (!trimmed) return [];
	if (existsSync(resolveLocalPath(trimmed, cwd))) {
		return [trimmed];
	}
	if (!trimmed.includes(",")) return [trimmed];
	return trimmed
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
}

/** 判断输入是否为资料源（URL、已存在的本地文件/目录，或逗号分隔的多个资料源）。 */
export function isSourceSpec(input: string, cwd?: string): boolean {
	const entries = splitSpecEntries(input, cwd);
	if (entries.length === 0) return false;
	return entries.every((entry) => isUrl(entry) || existsSync(resolveLocalPath(entry, cwd)));
}

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	mdash: "—",
	ndash: "–",
	hellip: "…",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
	copy: "©",
};

function decodeHtmlEntities(text: string): string {
	return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
		if (entity.startsWith("#x") || entity.startsWith("#X")) {
			const code = Number.parseInt(entity.slice(2), 16);
			return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		}
		if (entity.startsWith("#")) {
			const code = Number.parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		}
		return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
	});
}

/** 清理 HTML，移除脚本/样式/导航标签并提取标题与正文文本。 */
export function stripHtml(html: string): { title?: string; text: string } {
	const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const rawTitle = titleMatch?.[1]
		? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " "))
				.replace(/\s+/g, " ")
				.trim()
		: undefined;
	const title = rawTitle || undefined;

	let cleaned = html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<(script|style|nav|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
		.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "\n")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|section|article|main|header|footer|h[1-6]|li|tr|blockquote|pre)>/gi, "\n\n")
		.replace(/<[^>]+>/g, " ");

	cleaned = decodeHtmlEntities(cleaned);
	const text = cleaned
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return { title, text };
}

function splitLongText(text: string, maxChunkChars: number): string[] {
	const sentences = text
		.split(/(?<=[.!?。！？])\s+/)
		.map((s) => s.trim())
		.filter(Boolean);

	const result: string[] = [];
	let current = "";

	const pushHardSlices = (segment: string) => {
		let rest = segment.trim();
		while (rest.length > maxChunkChars) {
			let cut = rest.lastIndexOf(" ", maxChunkChars);
			if (cut < Math.floor(maxChunkChars * 0.5)) cut = maxChunkChars;
			result.push(rest.slice(0, cut).trim());
			rest = rest.slice(cut).trim();
		}
		if (rest) current = rest;
	};

	for (const sentence of sentences) {
		if (sentence.length > maxChunkChars) {
			if (current) {
				result.push(current);
				current = "";
			}
			pushHardSlices(sentence);
			continue;
		}
		if (!current) {
			current = sentence;
		} else if (current.length + 1 + sentence.length <= maxChunkChars) {
			current += " " + sentence;
		} else {
			result.push(current);
			current = sentence;
		}
	}
	if (current) result.push(current);
	return result;
}

/** 按段落与句子边界将长文本切分为不超过 maxChunkChars 的块。 */
export function chunkText(text: string, maxChunkChars = DEFAULT_MAX_CHUNK_CHARS): string[] {
	const limit = Math.max(1, Math.floor(maxChunkChars));
	const normalized = text.replace(/\r\n?/g, "\n").trim();
	if (!normalized) return [];

	const paragraphs = normalized
		.split(/\n\s*\n+/)
		.map((p) => p.trim())
		.filter(Boolean);

	const chunks: string[] = [];
	let current = "";

	for (const para of paragraphs) {
		if (para.length > limit) {
			if (current) {
				chunks.push(current);
				current = "";
			}
			chunks.push(...splitLongText(para, limit));
			continue;
		}
		if (!current) {
			current = para;
		} else if (current.length + 2 + para.length <= limit) {
			current += "\n\n" + para;
		} else {
			chunks.push(current);
			current = para;
		}
	}
	if (current) chunks.push(current);
	return chunks;
}

const PYPDF_SCRIPT = [
	"import sys",
	"try:",
	"    from pypdf import PdfReader",
	"except ImportError:",
	"    from PyPDF2 import PdfReader",
	"reader = PdfReader(sys.argv[1])",
	"print('\\n\\n'.join((page.extract_text() or '') for page in reader.pages))",
].join("\n");

async function defaultPdfExtractor(filePath: string): Promise<string> {
	const errors: string[] = [];

	try {
		const { stdout } = await execute("pdftotext", [filePath, "-"], { maxBuffer: 32 * 1024 * 1024 });
		if (stdout.trim()) return stdout;
		errors.push("pdftotext 返回空内容");
	} catch (error) {
		errors.push(`pdftotext: ${error instanceof Error ? error.message : String(error)}`);
	}

	try {
		const { stdout } = await execute("uv", ["run", "--offline", "--with", "pypdf", "python", "-c", PYPDF_SCRIPT, filePath], {
			maxBuffer: 32 * 1024 * 1024,
		});
		if (stdout.trim()) return stdout;
		errors.push("uv/pypdf 返回空内容");
	} catch (error) {
		errors.push(`uv/pypdf: ${error instanceof Error ? error.message : String(error)}`);
	}

	try {
		const { stdout } = await execute("python3", ["-c", PYPDF_SCRIPT, filePath], {
			maxBuffer: 32 * 1024 * 1024,
		});
		if (stdout.trim()) return stdout;
		errors.push("python3/pypdf 返回空内容");
	} catch (error) {
		errors.push(`python3/pypdf: ${error instanceof Error ? error.message : String(error)}`);
	}

	throw new Error(
		`无法提取 PDF 文本（${basename(filePath)}）。请安装 pdftotext（如 brew install poppler）或 Python pypdf 库。详情：${errors.join("；")}`,
	);
}

async function defaultFetcher(url: string): Promise<{ text: string; contentType?: string }> {
	const response = await fetch(url, {
		headers: { "user-agent": "Agora-Learner/1.0" },
	});
	if (!response.ok) {
		throw new Error(`抓取网页失败（${response.status} ${response.statusText}）：${url}`);
	}
	const text = await response.text();
	const contentType = response.headers.get("content-type") ?? undefined;
	return { text, contentType };
}

function looksLikeHtml(text: string, contentType?: string, url?: string): boolean {
	if (contentType && /html|xhtml/i.test(contentType)) return true;
	if (url && /arxiv\.org\/abs\//i.test(url)) return true;
	return /^\s*(<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(text);
}

function cleanFileLabel(filePath: string): string {
	const base = basename(filePath);
	const ext = extname(base);
	return ext ? base.slice(0, -ext.length) : base;
}

function cleanUrlLabel(url: string): string {
	try {
		const parsed = new URL(url);
		const segs = parsed.pathname.split("/").filter(Boolean);
		if (segs.length > 0) return `${parsed.hostname}/${segs[segs.length - 1]}`;
		return parsed.hostname;
	} catch {
		return url;
	}
}

async function loadLocalFile(
	filePath: string,
	originLabel: string,
	pdfExtractor: (filePath: string) => Promise<string>,
): Promise<RawSourceDoc> {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".pdf") {
		let extracted: string;
		try {
			extracted = await pdfExtractor(filePath);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			throw new Error(msg.startsWith("无法提取 PDF") ? msg : `无法提取 PDF 文本（${basename(filePath)}）：${msg}`);
		}
		return {
			title: cleanFileLabel(filePath),
			origin: originLabel,
			text: extracted.trim(),
			labelHint: cleanFileLabel(filePath),
		};
	}

	if (!SUPPORTED_TEXT_EXTS.has(ext)) {
		throw new Error(`不支持的资料文件类型（${ext || "无扩展名"}）：${originLabel}`);
	}

	const raw = await readFile(filePath, "utf8");
	if (ext === ".html" || ext === ".htm") {
		const stripped = stripHtml(raw);
		const label = stripped.title || cleanFileLabel(filePath);
		return {
			title: label,
			origin: originLabel,
			text: stripped.text,
			labelHint: label,
		};
	}

	return {
		title: originLabel,
		origin: originLabel,
		text: raw.trim(),
		labelHint: cleanFileLabel(filePath),
	};
}

async function collectDirectoryFiles(dirPath: string): Promise<string[]> {
	const entries = await readdir(dirPath, { withFileTypes: true });
	entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

	const files: string[] = [];
	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		if (entry.isDirectory()) {
			if (SKIPPED_DIRS.has(entry.name)) continue;
			const nested = await collectDirectoryFiles(join(dirPath, entry.name));
			files.push(...nested);
		} else if (entry.isFile()) {
			const ext = extname(entry.name).toLowerCase();
			if (SUPPORTED_TEXT_EXTS.has(ext) || ext === ".pdf") {
				files.push(join(dirPath, entry.name));
			}
		}
	}
	return files;
}

async function loadUrlSource(
	url: string,
	fetcher: (url: string) => Promise<{ text: string; contentType?: string }>,
): Promise<RawSourceDoc> {
	const { text, contentType } = await fetcher(url);
	if (looksLikeHtml(text, contentType, url)) {
		const stripped = stripHtml(text);
		const label = stripped.title || cleanUrlLabel(url);
		return {
			title: label,
			origin: url,
			text: stripped.text,
			labelHint: label,
		};
	}
	const label = cleanUrlLabel(url);
	return {
		title: label,
		origin: url,
		text: text.trim(),
		labelHint: label,
	};
}

function trimToBudget(text: string, remaining: number): string {
	if (text.length <= remaining) return text;
	if (remaining <= 40) return text.slice(0, remaining).trimEnd();
	const cut = text.lastIndexOf(" ", remaining);
	if (cut > Math.floor(remaining * 0.6)) {
		return text.slice(0, cut).trimEnd();
	}
	return text.slice(0, remaining).trimEnd();
}

/** 加载单个或多个资料源（本地文件、目录、PDF、URL），切分并分配 [S1]..[Sn] 编号。 */
export async function loadSources(spec: string, options?: LoadSourcesOptions): Promise<SourceBundle> {
	const entries = splitSpecEntries(spec, options?.cwd);
	if (entries.length === 0) {
		throw new Error("未提供有效的资料路径或 URL。");
	}

	const maxTotalChars = Math.max(1, Math.floor(options?.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS));
	const maxChunkChars = Math.max(1, Math.min(maxTotalChars, Math.floor(options?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS)));
	const fetcher = options?.fetcher ?? defaultFetcher;
	const pdfExtractor = options?.pdfExtractor ?? defaultPdfExtractor;

	const docs: RawSourceDoc[] = [];
	const entryLabels: string[] = [];

	for (const entry of entries) {
		if (isUrl(entry)) {
			const doc = await loadUrlSource(entry, fetcher);
			docs.push(doc);
			entryLabels.push(doc.labelHint);
			continue;
		}

		const absPath = resolveLocalPath(entry, options?.cwd);
		let info;
		try {
			info = await stat(absPath);
		} catch {
			throw new Error(`找不到资料路径：${entry}`);
		}

		if (info.isDirectory()) {
			const dirLabel = basename(absPath) || entry;
			entryLabels.push(dirLabel);
			const files = await collectDirectoryFiles(absPath);
			for (const file of files) {
				const rel = relative(absPath, file);
				const doc = await loadLocalFile(file, rel, pdfExtractor);
				doc.title = rel;
				docs.push(doc);
			}
		} else if (info.isFile()) {
			const doc = await loadLocalFile(absPath, basename(absPath), pdfExtractor);
			docs.push(doc);
			entryLabels.push(doc.labelHint);
		} else {
			throw new Error(`不支持的资料路径类型：${entry}`);
		}
	}

	const chunks: SourceChunk[] = [];
	let totalChars = 0;
	let truncated = false;

	outer: for (const doc of docs) {
		const pieces = chunkText(doc.text, maxChunkChars);
		for (let i = 0; i < pieces.length; i++) {
			const piece = pieces[i];
			if (totalChars >= maxTotalChars) {
				truncated = true;
				break outer;
			}
			const title = pieces.length > 1 ? `${doc.title} (${i + 1}/${pieces.length})` : doc.title;
			if (totalChars + piece.length > maxTotalChars) {
				const remaining = maxTotalChars - totalChars;
				const trimmed = trimToBudget(piece, remaining);
				if (trimmed) {
					chunks.push({
						id: `S${chunks.length + 1}`,
						title,
						origin: doc.origin,
						text: trimmed,
					});
					totalChars += trimmed.length;
				}
				truncated = true;
				break outer;
			}
			chunks.push({
				id: `S${chunks.length + 1}`,
				title,
				origin: doc.origin,
				text: piece,
			});
			totalChars += piece.length;
		}
	}

	if (chunks.length === 0) {
		throw new Error(`未从资料中提取到可用文本：${spec}`);
	}

	const uniqueLabels = [...new Set(entryLabels.filter(Boolean))];
	const label =
		uniqueLabels.length <= 2
			? uniqueLabels.join(" + ")
			: `${uniqueLabels.slice(0, 2).join(" + ")} (+${uniqueLabels.length - 2} more)`;

	return {
		label: label || "Source Material",
		chunks,
		totalChars,
		truncated,
	};
}

/** 构造注入提示词的资料上下文块，要求发言紧扣资料并使用 [S1] 引用编号。 */
export function formatSourceContext(bundle: SourceBundle): string {
	if (!bundle.chunks.length) return "";
	const lines: string[] = [
		`Source Material: ${bundle.label}`,
		"Grounding instructions: Base factual claims on the excerpts below whenever possible, cite chunk IDs inline like [S1] or [S2], and clearly distinguish external background knowledge from what is explicitly stated in the sources.",
	];
	if (bundle.truncated) {
		lines.push(`Note: Source excerpts were truncated to ${bundle.totalChars} characters to fit the context budget.`);
	}
	lines.push("");
	for (const chunk of bundle.chunks) {
		lines.push(`[${chunk.id}] ${chunk.title} (${chunk.origin})`);
		lines.push(chunk.text);
		lines.push("");
	}
	return lines.join("\n").trim();
}

/** 格式化为 transcript.md / study-notes.md 的参考文献章节。 */
export function formatSourcesMarkdown(bundle: SourceBundle): string {
	if (!bundle.chunks.length) return "";
	const lines: string[] = [
		"## Sources & References",
		"",
		...bundle.chunks.map((chunk) => `- **[${chunk.id}]** ${chunk.title} — \`${chunk.origin}\``),
	];
	if (bundle.truncated) {
		lines.push("", `*Note: Source excerpts were truncated at ${bundle.totalChars} characters.*`);
	}
	return lines.join("\n");
}
