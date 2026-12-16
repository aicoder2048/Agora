import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	chunkText,
	formatSourceContext,
	formatSourcesMarkdown,
	isSourceSpec,
	isUrl,
	loadSources,
	stripHtml,
	type SourceBundle,
} from "../extensions/debate/sources.ts";
import {
	buildStudyPrompt,
	formatQuizMarkdown,
	formatStudyNotesMarkdown,
	generateStudyPack,
	parseStudyPack,
	type StudyPack,
} from "../extensions/debate/study.ts";

const ROOT = resolve(import.meta.dir, "..");

const SAMPLE_STUDY_PACK: StudyPack = {
	summary:
		"Transformers replace recurrence with self-attention, allowing parallel sequence modeling and direct long-range dependencies across tokens.",
	keyTakeaways: [
		"Self-attention compares every token against every other token in parallel.",
		"Scaled dot-product attention divides by sqrt(d_k) to keep softmax gradients well-behaved.",
		"Multi-head attention lets the model attend to different representation subspaces simultaneously.",
		"Positional encodings inject token order because attention itself is permutation-equivariant.",
		"Residual connections and layer normalization stabilize deep encoder-decoder stacks.",
	],
	concepts: [
		{
			term: "Scaled Dot-Product Attention",
			definition: "Computes softmax(QK^T / sqrt(d_k))V so large key dimensions do not saturate softmax.",
		},
		{
			term: "Multi-Head Attention",
			definition: "Projects Q, K, and V into multiple lower-dimensional heads and concatenates their outputs.",
		},
	],
	misconceptions: [
		"Self-attention does not know token order automatically; positional encodings are required.",
	],
	quiz: [
		{
			question: "Why is the dot product QK^T divided by sqrt(d_k)?",
			choices: [
				"To reduce memory usage during training",
				"To prevent dot products from growing large and pushing softmax into tiny-gradient regions",
				"To enforce causal masking in the decoder",
				"To normalize token embeddings to unit length",
			],
			answer: "B. To prevent dot products from growing large and pushing softmax into tiny-gradient regions",
			explanation: "When d_k is large, dot products have variance proportional to d_k, causing softmax saturation.",
			citations: ["S1"],
		},
		{
			question: "Why does a Transformer need positional encodings?",
			answer: "Because self-attention is permutation-equivariant and has no built-in notion of sequence order.",
			explanation: "Without positional signals, shuffling input tokens would simply shuffle the outputs identically.",
			citations: ["S1", "S2"],
		},
	],
	citations: ["S1", "S2"],
};

describe("sources.ts", () => {
	let tempDir: string;

	beforeAll(async () => {
		tempDir = await mkdtemp(join(tmpdir(), "agora-sources-test-"));
		await writeFile(
			join(tempDir, "attention.md"),
			"# Attention Is All You Need\n\nSelf-attention relates different positions of a single sequence.\n\nScaled dot-product attention divides by sqrt(d_k).",
		);
		await writeFile(join(tempDir, "paper.pdf"), "%PDF-1.4 fake pdf bytes");
		await writeFile(join(tempDir, "notes.txt"), "Plain text notes about KV cache.");
		await writeFile(join(tempDir, "binary.bin"), "not supported");

		const subDir = join(tempDir, "docs");
		await mkdir(join(subDir, "b-nested"), { recursive: true });
		await mkdir(join(subDir, ".hidden-dir"), { recursive: true });
		await mkdir(join(subDir, "node_modules", "pkg"), { recursive: true });
		await mkdir(join(subDir, "__pycache__"), { recursive: true });
		await mkdir(join(subDir, "episodes"), { recursive: true });
		await mkdir(join(subDir, "voices"), { recursive: true });

		await writeFile(join(subDir, "a-intro.md"), "Alpha intro content.");
		await writeFile(join(subDir, "b-nested", "c-code.ts"), "export const x = 42;");
		await writeFile(join(subDir, ".secret.md"), "Should be skipped.");
		await writeFile(join(subDir, ".hidden-dir", "hidden.md"), "Should be skipped.");
		await writeFile(join(subDir, "node_modules", "pkg", "index.js"), "Should be skipped.");
		await writeFile(join(subDir, "__pycache__", "mod.py"), "Should be skipped.");
		await writeFile(join(subDir, "episodes", "transcript.md"), "Should be skipped.");
		await writeFile(join(subDir, "voices", "sample.txt"), "Should be skipped.");
		await writeFile(join(subDir, "ignore.png"), "binary image");
	});

	afterAll(async () => {
		await rm(tempDir, { recursive: true, force: true });
	});

	test("isUrl detects single http/https URLs and rejects whitespace/prose", () => {
		expect(isUrl("https://arxiv.org/abs/1706.03762")).toBe(true);
		expect(isUrl("HTTP://example.com/page")).toBe(true);
		expect(isUrl("https://a.com how does this work?")).toBe(false);
		expect(isUrl("https://a.com, https://b.com")).toBe(false);
		expect(isUrl("paper.pdf")).toBe(false);
		expect(isUrl("How do transformers work?")).toBe(false);
	});

	test("isSourceSpec identifies URLs, existing files/dirs, and comma-separated combinations (including URL-first)", () => {
		expect(isSourceSpec("https://example.com/article")).toBe(true);
		expect(isSourceSpec("attention.md", tempDir)).toBe(true);
		expect(isSourceSpec("docs", tempDir)).toBe(true);
		expect(isSourceSpec("attention.md, https://example.com/a, notes.txt", tempDir)).toBe(true);
		expect(isSourceSpec("https://a.com, https://b.com", tempDir)).toBe(true);
		expect(isSourceSpec("https://a.com,https://b.com", tempDir)).toBe(true);
		expect(isSourceSpec("https://a.com, notes.md".replace("notes.md", "notes.txt"), tempDir)).toBe(true);

		expect(isSourceSpec("https://a.com, nonexistent.md", tempDir)).toBe(false);
		expect(isSourceSpec("https://a.com,nonexistent.md", tempDir)).toBe(false);
		expect(isSourceSpec("https://a.com how does this work?", tempDir)).toBe(false);
		expect(isSourceSpec("missing-file.md", tempDir)).toBe(false);
		expect(isSourceSpec("How do transformers work?", tempDir)).toBe(false);
		expect(isSourceSpec("AI, economics, and policy", tempDir)).toBe(false);
		expect(isSourceSpec("attention.md, nonexistent.md", tempDir)).toBe(false);
		expect(isSourceSpec("   ", tempDir)).toBe(false);
	});

	test("stripHtml removes scripts, styles, nav, decodes entities, and extracts title", () => {
		const html = `<!doctype html>
<html>
  <head>
    <title>Attention &amp; Transformers &mdash; ArXiv</title>
    <style>body { color: red; }</style>
    <script>console.log("ignore me");</script>
  </head>
  <body>
    <nav><a href="/">Home</a> <a href="/about">About</a></nav>
    <!-- secret comment -->
    <main>
      <h1>Abstract</h1>
      <p>Transformers use self-attention &lt;O(n^2)&gt; &amp; positional encoding&#39;s benefits.</p>
      <p>Second paragraph with &#8220;quotes&#8221; and&nbsp;spacing. Out-of-range: &#99999999; &#x110000;.</p>
    </main>
  </body>
</html>`;
		const result = stripHtml(html);
		expect(result.title).toBe("Attention & Transformers — ArXiv");
		expect(result.text).toContain("Abstract");
		expect(result.text).toContain("Transformers use self-attention <O(n^2)> & positional encoding's benefits.");
		expect(result.text).toContain('Second paragraph with “quotes” and spacing. Out-of-range: &#99999999; &#x110000;.');
		expect(result.text).not.toContain("console.log");
		expect(result.text).not.toContain("color: red");
		expect(result.text).not.toContain("Home");
		expect(result.text).not.toContain("secret comment");
	});

	test("chunkText splits cleanly on paragraph and sentence boundaries", () => {
		expect(chunkText("   \n\n  ")).toEqual([]);

		const text = [
			"First paragraph is short.",
			"Second paragraph is also short.",
			"Third sentence one. Third sentence two. Third sentence three.",
		].join("\n\n");

		const chunks = chunkText(text, 65);
		expect(chunks.length).toBeGreaterThanOrEqual(2);
		for (const chunk of chunks) {
			expect(chunk.length).toBeLessThanOrEqual(65);
		}
		expect(chunks.join(" ")).toContain("First paragraph is short.");
		expect(chunks.join(" ")).toContain("Third sentence three.");

		const longParagraph = "Sentence alpha is here. Sentence beta follows closely. Sentence gamma ends it.";
		const sentenceChunks = chunkText(longParagraph, 40);
		expect(sentenceChunks).toEqual([
			"Sentence alpha is here.",
			"Sentence beta follows closely.",
			"Sentence gamma ends it.",
		]);
	});

	test("loadSources loads a single local markdown file with auto-derived label", async () => {
		const bundle = await loadSources("attention.md", { cwd: tempDir });
		expect(bundle.label).toBe("attention");
		expect(bundle.truncated).toBe(false);
		expect(bundle.chunks).toHaveLength(1);
		expect(bundle.chunks[0].id).toBe("S1");
		expect(bundle.chunks[0].origin).toBe("attention.md");
		expect(bundle.chunks[0].text).toContain("Scaled dot-product attention");
		expect(bundle.totalChars).toBe(bundle.chunks[0].text.length);
	});

	test("loadSources recursively reads a directory deterministically and skips ignored folders/dotfiles", async () => {
		const bundle = await loadSources("docs", { cwd: tempDir });
		expect(bundle.label).toBe("docs");
		expect(bundle.chunks.map((c) => c.origin)).toEqual(["a-intro.md", join("b-nested", "c-code.ts")]);
		expect(bundle.chunks.map((c) => c.id)).toEqual(["S1", "S2"]);
		expect(bundle.chunks[0].text).toContain("Alpha intro content.");
		expect(bundle.chunks[1].text).toContain("export const x = 42;");
	});

	test("loadSources fetches and strips HTML URLs (including arXiv abs pages)", async () => {
		const bundle = await loadSources("https://arxiv.org/abs/1706.03762", {
			fetcher: async (url) => ({
				contentType: "text/html; charset=utf-8",
				text: `<html><head><title>[1706.03762] Attention Is All You Need</title></head><body><nav>arXiv</nav><p>We propose the Transformer, based solely on attention mechanisms. Source: ${url}</p></body></html>`,
			}),
		});
		expect(bundle.label).toBe("[1706.03762] Attention Is All You Need");
		expect(bundle.chunks).toHaveLength(1);
		expect(bundle.chunks[0].id).toBe("S1");
		expect(bundle.chunks[0].origin).toBe("https://arxiv.org/abs/1706.03762");
		expect(bundle.chunks[0].text).toContain("We propose the Transformer");
		expect(bundle.chunks[0].text).not.toContain("arXiv");
	});

	test("loadSources extracts PDF via injected pdfExtractor and wraps extractor failures in Chinese", async () => {
		const bundle = await loadSources("paper.pdf", {
			cwd: tempDir,
			pdfExtractor: async (filePath) => {
				expect(filePath.endsWith("paper.pdf")).toBe(true);
				return "Page 1: Multi-head attention.\n\nPage 2: Encoder-decoder stack.";
			},
		});
		expect(bundle.label).toBe("paper");
		expect(bundle.chunks).toHaveLength(1);
		expect(bundle.chunks[0].text).toContain("Multi-head attention");

		await expect(
			loadSources("paper.pdf", {
				cwd: tempDir,
				pdfExtractor: async () => {
					throw new Error("corrupt pdf");
				},
			}),
		).rejects.toThrow(/无法提取 PDF 文本/);
	});

	test("loadSources supports comma-separated sources and enforces maxTotalChars truncation", async () => {
		const bundle = await loadSources("attention.md, https://example.com/guide", {
			cwd: tempDir,
			maxTotalChars: 120,
			maxChunkChars: 70,
			fetcher: async () => ({
				contentType: "text/plain",
				text: "Remote guide content that explains attention mechanisms in great detail across many words.",
			}),
		});
		expect(bundle.label).toBe("attention + example.com/guide");
		expect(bundle.truncated).toBe(true);
		expect(bundle.totalChars).toBeLessThanOrEqual(120);
		expect(bundle.chunks.length).toBeGreaterThanOrEqual(2);
		expect(bundle.chunks[0].id).toBe("S1");
		expect(bundle.chunks[1].id).toBe("S2");
	});

	test("loadSources splits URL-first comma-separated specs with or without spaces", async () => {
		const seen: string[] = [];
		const bundle = await loadSources("https://a.example/one,https://b.example/two, notes.txt", {
			cwd: tempDir,
			fetcher: async (url) => {
				seen.push(url);
				return { contentType: "text/plain", text: `Body from ${url}` };
			},
		});
		expect(seen).toEqual(["https://a.example/one", "https://b.example/two"]);
		expect(bundle.chunks.map((c) => c.origin)).toEqual([
			"https://a.example/one",
			"https://b.example/two",
			"notes.txt",
		]);
		expect(bundle.chunks.map((c) => c.id)).toEqual(["S1", "S2", "S3"]);
	});

	test("formatSourceContext and formatSourcesMarkdown render citations cleanly", async () => {
		const bundle: SourceBundle = {
			label: "attention",
			chunks: [
				{ id: "S1", title: "attention.md", origin: "attention.md", text: "Self-attention overview." },
			],
			totalChars: 24,
			truncated: true,
		};
		const ctx = formatSourceContext(bundle);
		expect(ctx).toContain("Source Material: attention");
		expect(ctx).toContain("[S1] attention.md (attention.md)");
		expect(ctx).toContain("Self-attention overview.");
		expect(ctx).toContain("truncated");

		const md = formatSourcesMarkdown(bundle);
		expect(md).toContain("## Sources & References");
		expect(md).toContain("- **[S1]** attention.md — `attention.md`");
		expect(md).toContain("truncated");
	});
});

describe("study.ts", () => {
	const sampleBundle: SourceBundle = {
		label: "Attention Is All You Need",
		chunks: [
			{
				id: "S1",
				title: "Attention Is All You Need",
				origin: "https://arxiv.org/abs/1706.03762",
				text: "Scaled dot-product attention divides by sqrt(d_k).",
			},
		],
		totalChars: 51,
		truncated: false,
	};

	test("buildStudyPrompt includes topic, guest, transcript, optional sources, and JSON schema", () => {
		const prompt = buildStudyPrompt(
			"How Transformers Work",
			"Jensen Huang",
			"### Andrew Ross Sorkin\nWhy self-attention?\n\n### Jensen Huang\nParallelism.",
			sampleBundle,
		);
		expect(prompt).toContain("Learning Topic: How Transformers Work");
		expect(prompt).toContain("Teacher / Guest: Jensen Huang");
		expect(prompt).toContain("[S1] Attention Is All You Need");
		expect(prompt).toContain("Parallelism.");
		expect(prompt).toContain('"keyTakeaways"');
		expect(prompt).toContain('"quiz"');
	});

	test("parseStudyPack parses raw JSON, fenced JSON, and prose-wrapped JSON", () => {
		const raw = JSON.stringify(SAMPLE_STUDY_PACK);
		expect(parseStudyPack(raw)).toEqual(SAMPLE_STUDY_PACK);

		const fenced = `Here is the study pack:\n\n\`\`\`json\n${raw}\n\`\`\`\n\nEnjoy!`;
		expect(parseStudyPack(fenced).quiz).toHaveLength(2);

		const proseWrapped = `Output:\n${raw}\nDone.`;
		expect(parseStudyPack(proseWrapped).concepts[0].term).toBe("Scaled Dot-Product Attention");
	});

	test("parseStudyPack throws clear errors on empty or malformed output", () => {
		expect(() => parseStudyPack("")).toThrow(/empty/i);
		expect(() => parseStudyPack("not json at all")).toThrow(/Malformed study pack JSON/i);
		expect(() => parseStudyPack("[]")).toThrow(/expected a JSON object/i);
		expect(() => parseStudyPack(JSON.stringify({ summary: "" }))).toThrow(/summary/i);
		expect(() =>
			parseStudyPack(
				JSON.stringify({
					summary: "Valid summary",
					keyTakeaways: [],
					concepts: [],
					misconceptions: [],
					quiz: [],
				}),
			),
		).toThrow(/keyTakeaways/i);
		expect(() =>
			parseStudyPack(
				JSON.stringify({
					summary: "Valid summary",
					keyTakeaways: ["One takeaway"],
					concepts: [{ term: "Attention" }],
					misconceptions: [],
					quiz: SAMPLE_STUDY_PACK.quiz,
				}),
			),
		).toThrow(/definition/i);
		expect(() =>
			parseStudyPack(
				JSON.stringify({
					summary: "Valid summary",
					keyTakeaways: ["One takeaway"],
					concepts: [],
					misconceptions: [],
					quiz: [],
				}),
			),
		).toThrow(/quiz/i);
	});

	test("formatStudyNotesMarkdown renders all sections including Sources & References", () => {
		const md = formatStudyNotesMarkdown("How Transformers Work", "Jensen Huang", SAMPLE_STUDY_PACK, sampleBundle);
		expect(md).toContain("# Study Notes · How Transformers Work");
		expect(md).toContain("Teacher / Guest: Jensen Huang");
		expect(md).toContain("## Summary");
		expect(md).toContain("## Key Takeaways");
		expect(md).toContain("## Core Concepts");
		expect(md).toContain("- **Scaled Dot-Product Attention**:");
		expect(md).toContain("## Misconceptions Cleared");
		expect(md).toContain("## Sources & References");
		expect(md).toContain("**[S1]**");
	});

	test("formatQuizMarkdown puts Questions first and Answer Key & Explanations at the bottom", () => {
		const md = formatQuizMarkdown("How Transformers Work", SAMPLE_STUDY_PACK);
		expect(md).toContain("# Self-Check Quiz · How Transformers Work");
		const questionsIdx = md.indexOf("## Questions");
		const answerKeyIdx = md.indexOf("## Answer Key & Explanations");
		expect(questionsIdx).toBeGreaterThan(-1);
		expect(answerKeyIdx).toBeGreaterThan(questionsIdx);

		expect(md).toContain("1. Why is the dot product QK^T divided by sqrt(d_k)?");
		expect(md).toContain("   - A. To reduce memory usage during training");
		expect(md).toContain("   - B. To prevent dot products from growing large");
		expect(md).toContain("**Answer:** B. To prevent dot products");
		expect(md).toContain("*([S1])*");
		expect(md).toContain("*([S1], [S2])*");
	});

	test("generateStudyPack uses injected runner and returns parsed StudyPack", async () => {
		let capturedPrompt = "";
		const pack = await generateStudyPack(
			ROOT,
			"How Transformers Work",
			"Jensen Huang",
			"### Jensen Huang\nAttention connects all tokens in parallel.",
			{
				sourceBundle: sampleBundle,
				runner: async (prompt) => {
					capturedPrompt = prompt;
					return `\`\`\`json\n${JSON.stringify(SAMPLE_STUDY_PACK)}\n\`\`\``;
				},
			},
		);
		expect(capturedPrompt).toContain("Learning Topic: How Transformers Work");
		expect(capturedPrompt).toContain("[S1] Attention Is All You Need");
		expect(pack.summary).toBe(SAMPLE_STUDY_PACK.summary);
		expect(pack.quiz).toHaveLength(2);
	});

	test("prompts/study-notes.md exists and documents the StudyPack JSON schema", async () => {
		const promptDoc = await readFile(resolve(ROOT, "prompts/study-notes.md"), "utf8");
		expect(promptDoc).toContain('"summary"');
		expect(promptDoc).toContain('"keyTakeaways"');
		expect(promptDoc).toContain('"concepts"');
		expect(promptDoc).toContain('"misconceptions"');
		expect(promptDoc).toContain('"quiz"');
		expect(promptDoc).toContain('"citations"');
	});
});
