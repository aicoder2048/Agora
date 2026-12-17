import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	buildCoursePlanPrompt,
	buildPriorContext,
	type CompletedEpisodeRecap,
	type CourseSyllabus,
	type EpisodeProgressRecord,
	extractCompletedRecaps,
	formatSyllabusMarkdown,
	getRemainingEpisodeNumbers,
	initCourseProgress,
	normalizeCourseProgress,
	parseCourseArgs,
	parseCourseSyllabus,
	planCourse,
	slugifyCourse,
	updateEpisodeProgress,
} from "../extensions/agora/course.ts";
import {
	loadCourseState,
	parseCourseCliArgs,
	saveCourseState,
} from "../scripts/run-course.ts";

const ROOT = resolve(import.meta.dir, "..");

const SAMPLE_SYLLABUS_JSON = JSON.stringify({
	topic: "Understanding Modern LLM Architecture",
	level: "intermediate",
	style: "socratic",
	episodes: [
		{
			number: 1,
			title: "From Tokens to Vectors: Embeddings and Positional Encoding",
			summary: "Builds intuition for how raw text becomes dense geometry that a neural network can manipulate.",
			learningGoals: [
				"Explain how BPE tokenization trades off vocabulary size and sequence length",
				"Contrast sinusoidal positional encodings with RoPE",
			],
			buildsOn: [],
			suggestedGuest: "hassabis",
		},
		{
			number: 2,
			title: "Attention Is All You Need, Unpacked",
			summary: "Dissects scaled dot-product attention, multi-head projections, and the KV cache bottleneck.",
			learningGoals: [
				"Derive why dot products are scaled by sqrt(d_k)",
				"Explain how KV caching accelerates autoregressive decoding",
			],
			buildsOn: ["Episode 01: token embeddings and RoPE"],
			suggestedGuest: "huang",
		},
		{
			number: 3,
			title: "Scaling Laws, MoE, and Post-Training Alignment",
			summary: "Connects architectural choices to compute budgets, mixture-of-experts routing, and RLHF.",
			learningGoals: [
				"Apply Chinchilla compute-optimal scaling intuition",
				"Compare dense transformers against sparse Mixture-of-Experts",
			],
			buildsOn: ["Episode 01: embeddings", "Episode 02: attention and KV cache"],
			suggestedGuest: "amodei",
		},
	],
});

describe("course.ts", () => {
	describe("parseCourseArgs", () => {
		test("parses valid topic with default, numeric, and string counts", () => {
			expect(parseCourseArgs("Understanding LLM architecture")).toEqual({
				topic: "Understanding LLM architecture",
				count: 6,
			});
			expect(parseCourseArgs("  Distributed Systems  ", "")).toEqual({
				topic: "Distributed Systems",
				count: 6,
			});
			expect(parseCourseArgs("Compilers", 2)).toEqual({ topic: "Compilers", count: 2 });
			expect(parseCourseArgs("Compilers", "12")).toEqual({ topic: "Compilers", count: 12 });
			expect(parseCourseArgs("Compilers", " 8 ")).toEqual({ topic: "Compilers", count: 8 });
		});

		test("rejects empty topic and out-of-range or non-integer counts", () => {
			expect(() => parseCourseArgs("")).toThrow(/主题不能为空/);
			expect(() => parseCourseArgs("   ")).toThrow(/主题不能为空/);
			expect(() => parseCourseArgs("LLMs", 1)).toThrow(/2.*12/);
			expect(() => parseCourseArgs("LLMs", 13)).toThrow(/2.*12/);
			expect(() => parseCourseArgs("LLMs", 4.5)).toThrow(/2.*12/);
			expect(() => parseCourseArgs("LLMs", "abc")).toThrow(/无效的课程集数/);
			expect(() => parseCourseArgs("LLMs", "-3")).toThrow(/无效的课程集数/);
		});
	});

	describe("slugifyCourse", () => {
		test("creates safe folder slugs for ASCII, symbols, unicode, and edge inputs", () => {
			expect(slugifyCourse("Understanding modern LLM architecture")).toBe(
				"understanding-modern-llm-architecture",
			);
			expect(slugifyCourse("  C++ / Rust: Systems & Memory!  ")).toBe("c-rust-systems-memory");
			expect(slugifyCourse("Café & Résumé: Design")).toBe("cafe-resume-design");
			expect(slugifyCourse("现代大模型架构")).toBe("现代大模型架构");
			expect(slugifyCourse("   !!!///...   ")).toBe("course");
			const longSlug = slugifyCourse("a".repeat(100));
			expect(longSlug.length).toBeLessThanOrEqual(64);
		});
	});

	describe("buildCoursePlanPrompt", () => {
		test("includes topic, count, options, guests, sourceContext, and JSON schema", () => {
			const prompt = buildCoursePlanPrompt("Modern LLM Architecture", 4, {
				level: "advanced",
				style: "technical",
				background: "Senior backend engineer new to ML",
				availableGuests: [
					{ id: "huang", name: "Jensen Huang" },
					{ id: "amodei", name: "Dario Amodei" },
				],
				sourceContext: "[S1] Attention Is All You Need (arxiv.org)",
			});

			expect(prompt).toContain("Course Topic: Modern LLM Architecture");
			expect(prompt).toContain("Number of Episodes: 4");
			expect(prompt).toContain("Target Level: advanced");
			expect(prompt).toContain("Teaching Style: technical");
			expect(prompt).toContain("Learner Background: Senior backend engineer new to ML");
			expect(prompt).toContain("- huang: Jensen Huang");
			expect(prompt).toContain("- amodei: Dario Amodei");
			expect(prompt).toContain("[S1] Attention Is All You Need (arxiv.org)");
			expect(prompt).toContain('"learningGoals"');
			expect(prompt).toContain('"buildsOn"');
		});
	});

	describe("parseCourseSyllabus", () => {
		test("parses valid raw JSON syllabus", () => {
			const syllabus = parseCourseSyllabus(SAMPLE_SYLLABUS_JSON, "Fallback Topic", 3);
			expect(syllabus.topic).toBe("Understanding Modern LLM Architecture");
			expect(syllabus.level).toBe("intermediate");
			expect(syllabus.style).toBe("socratic");
			expect(syllabus.episodes).toHaveLength(3);
			expect(syllabus.episodes[0].number).toBe(1);
			expect(syllabus.episodes[1].suggestedGuest).toBe("huang");
			expect(syllabus.episodes[2].buildsOn).toEqual([
				"Episode 01: embeddings",
				"Episode 02: attention and KV cache",
			]);
		});

		test("extracts JSON from fenced markdown block and surrounding prose", () => {
			const fenced = `Here is your course syllabus:\n\n\`\`\`json\n${SAMPLE_SYLLABUS_JSON}\n\`\`\`\n\nEnjoy!`;
			const parsed = parseCourseSyllabus(fenced, "Fallback", 3);
			expect(parsed.episodes).toHaveLength(3);
			expect(parsed.episodes[0].title).toContain("From Tokens to Vectors");

			const proseWrapped = `Syllabus:\n${SAMPLE_SYLLABUS_JSON}\nEnd of output.`;
			expect(parseCourseSyllabus(proseWrapped, "Fallback", 3).episodes[2].suggestedGuest).toBe("amodei");
		});

		test("normalizes 1-based episode numbering and applies fallbackTopic when omitted", () => {
			const raw = JSON.stringify({
				episodes: [
					{
						number: 0,
						title: "Part A",
						summary: "Intro",
						learningGoals: ["Goal 1"],
					},
					{
						number: 99,
						title: "Part B",
						summary: "Next",
						learningGoals: ["Goal 2"],
						buildsOn: ["Part A"],
					},
				],
			});
			const syllabus = parseCourseSyllabus(raw, "Fallback Course Topic", 2);
			expect(syllabus.topic).toBe("Fallback Course Topic");
			expect(syllabus.level).toBe("intermediate");
			expect(syllabus.style).toBe("socratic");
			expect(syllabus.episodes.map((e) => e.number)).toEqual([1, 2]);
			expect(syllabus.episodes[0].buildsOn).toEqual([]);
		});

		test("rejects malformed JSON, missing fields, and mismatched episode counts", () => {
			expect(() => parseCourseSyllabus("", "Topic")).toThrow(/empty/i);
			expect(() => parseCourseSyllabus("not json", "Topic")).toThrow(/malformed/i);
			expect(() => parseCourseSyllabus("[]", "Topic")).toThrow(/object/i);
			expect(() => parseCourseSyllabus(JSON.stringify({ episodes: [] }), "Topic")).toThrow(/episodes/i);
			expect(() => parseCourseSyllabus(SAMPLE_SYLLABUS_JSON, "Topic", 5)).toThrow(/expected 5 episodes/i);
			expect(() =>
				parseCourseSyllabus(
					JSON.stringify({
						episodes: [{ title: "", summary: "ok", learningGoals: ["g1"] }],
					}),
					"Topic",
				),
			).toThrow(/title/i);
			expect(() =>
				parseCourseSyllabus(
					JSON.stringify({
						episodes: [{ title: "Ep 1", summary: "", learningGoals: ["g1"] }],
					}),
					"Topic",
				),
			).toThrow(/summary/i);
			expect(() =>
				parseCourseSyllabus(
					JSON.stringify({
						episodes: [{ title: "Ep 1", summary: "ok", learningGoals: [] }],
					}),
					"Topic",
				),
			).toThrow(/learningGoals/i);
			expect(() =>
				parseCourseSyllabus(
					JSON.stringify({
						episodes: [{ title: "Ep 1", summary: "ok", learningGoals: ["g1"], suggestedGuest: 42 }],
					}),
					"Topic",
				),
			).toThrow(/suggestedGuest/i);
		});
	});

	describe("formatSyllabusMarkdown", () => {
		test("renders pending syllabus table and updates with completed artifact links", () => {
			const syllabus: CourseSyllabus = parseCourseSyllabus(SAMPLE_SYLLABUS_JSON, "LLM", 3);
			const initialMd = formatSyllabusMarkdown(syllabus);

			expect(initialMd).toContain("# Agora Course · Understanding Modern LLM Architecture");
			expect(initialMd).toContain("Level: intermediate · Style: socratic · Episodes: 3");
			expect(initialMd).toContain("| 01 | From Tokens to Vectors: Embeddings and Positional Encoding | hassabis |");
			expect(initialMd).toContain("| Pending |");
			expect(initialMd).toContain("### Episode 02: Attention Is All You Need, Unpacked");

			const completed: CompletedEpisodeRecap[] = [
				{
					number: 1,
					title: syllabus.episodes[0].title,
					summary: syllabus.episodes[0].summary,
					transcriptPath: "../../episodes/ep1/transcript.md",
					mp3Path: "../../episodes/ep1/episode.mp3",
					notesPath: "../../episodes/ep1/study-notes.md",
					quizPath: "../../episodes/ep1/quiz.md",
				},
			];
			const updatedMd = formatSyllabusMarkdown(syllabus, completed);
			expect(updatedMd).toContain("Completed: 1/3");
			expect(updatedMd).toContain("[Transcript](../../episodes/ep1/transcript.md)");
			expect(updatedMd).toContain("[MP3](../../episodes/ep1/episode.mp3)");
			expect(updatedMd).toContain("[Notes](../../episodes/ep1/study-notes.md)");
			expect(updatedMd).toContain("[Quiz](../../episodes/ep1/quiz.md)");
		});

		test("escapes pipe characters in table cells", () => {
			const syllabus: CourseSyllabus = {
				topic: "A | B",
				level: "beginner",
				style: "storytelling",
				episodes: [
					{
						number: 1,
						title: "Sync | Async",
						summary: "Covers concurrency.",
						learningGoals: ["Compare A | B models"],
						buildsOn: [],
					},
				],
			};
			const md = formatSyllabusMarkdown(syllabus);
			expect(md).toContain("Sync \\| Async");
			expect(md).toContain("Compare A \\| B models");
		});
	});

	describe("buildPriorContext", () => {
		test("returns empty string when no episodes completed and sorted brief otherwise", () => {
			expect(buildPriorContext([])).toBe("");

			const recaps: CompletedEpisodeRecap[] = [
				{
					number: 2,
					title: "Attention Unpacked",
					summary: "Covered scaled dot-product attention and KV cache.",
				},
				{
					number: 1,
					title: "Tokens & Embeddings",
					summary: "Covered BPE tokenization and RoPE.",
				},
			];
			const context = buildPriorContext(recaps);
			expect(context).toContain("without repeating");
			const ep1Index = context.indexOf("Episode 01: Tokens & Embeddings");
			const ep2Index = context.indexOf("Episode 02: Attention Unpacked");
			expect(ep1Index).toBeGreaterThan(-1);
			expect(ep2Index).toBeGreaterThan(ep1Index);
		});
	});

	describe("planCourse", () => {
		test("uses injected runner to plan and parse a course syllabus", async () => {
			let capturedPrompt = "";
			const syllabus = await planCourse(ROOT, "Understanding Modern LLM Architecture", 3, {
				level: "intermediate",
				style: "socratic",
				background: "Software engineer",
				availableGuests: [
					{ id: "hassabis", name: "Demis Hassabis" },
					{ id: "huang", name: "Jensen Huang" },
					{ id: "amodei", name: "Dario Amodei" },
				],
				runner: async (prompt) => {
					capturedPrompt = prompt;
					return `\`\`\`json\n${SAMPLE_SYLLABUS_JSON}\n\`\`\``;
				},
			});

			expect(capturedPrompt).toContain("Course Topic: Understanding Modern LLM Architecture");
			expect(capturedPrompt).toContain("Number of Episodes: 3");
			expect(capturedPrompt).toContain("Learner Background: Software engineer");
			expect(syllabus.episodes).toHaveLength(3);
			expect(syllabus.episodes[0].number).toBe(1);
			expect(syllabus.episodes[2].number).toBe(3);
		});

		test("validates args before invoking runner", async () => {
			let called = false;
			await expect(
				planCourse(ROOT, "Topic", 1, {
					runner: async () => {
						called = true;
						return SAMPLE_SYLLABUS_JSON;
					},
				}),
			).rejects.toThrow(/2.*12/);
			expect(called).toBe(false);
		});
	});

	describe("prompts/course-planner.md", () => {
		test("exists and specifies strict JSON output and pedagogical requirements", async () => {
			const content = await readFile(resolve(ROOT, "prompts/course-planner.md"), "utf8");
			expect(content).toContain("STRICT JSON");
			expect(content).toContain('"episodes"');
			expect(content).toContain('"learningGoals"');
			expect(content).toContain('"buildsOn"');
			expect(content).toContain('"suggestedGuest"');
		});
	});

	describe("resumable course progress", () => {
		const syllabus = parseCourseSyllabus(SAMPLE_SYLLABUS_JSON, "LLM", 3);

		test("initCourseProgress creates pending records for all episodes in order", () => {
			const progress = initCourseProgress(syllabus);
			expect(progress).toEqual([
				{ number: 1, status: "pending" },
				{ number: 2, status: "pending" },
				{ number: 3, status: "pending" },
			]);
		});

		test("updateEpisodeProgress marks completed and failed immutably and clears error on retry success", () => {
			const initial = initCourseProgress(syllabus);
			const recap1: CompletedEpisodeRecap = {
				number: 1,
				title: syllabus.episodes[0].title,
				summary: syllabus.episodes[0].summary,
				transcriptPath: "../../episodes/ep1/transcript.md",
			};

			const afterEp1 = updateEpisodeProgress(initial, 1, {
				status: "completed",
				episodeDir: "../../episodes/ep1",
				recap: recap1,
				updatedAt: "2026-01-01T00:01:00.000Z",
			});
			expect(initial[0].status).toBe("pending");
			expect(afterEp1[0]).toEqual({
				number: 1,
				status: "completed",
				episodeDir: "../../episodes/ep1",
				recap: recap1,
				updatedAt: "2026-01-01T00:01:00.000Z",
			});

			const afterEp2Fail = updateEpisodeProgress(afterEp1, 2, {
				status: "failed",
				error: "RPC timeout",
				updatedAt: "2026-01-01T00:05:00.000Z",
			});
			expect(afterEp2Fail[1]).toEqual({
				number: 2,
				status: "failed",
				error: "RPC timeout",
				updatedAt: "2026-01-01T00:05:00.000Z",
			});

			const recap2: CompletedEpisodeRecap = {
				number: 2,
				title: syllabus.episodes[1].title,
				summary: syllabus.episodes[1].summary,
				transcriptPath: "../../episodes/ep2/transcript.md",
			};
			const afterEp2Retry = updateEpisodeProgress(afterEp2Fail, 2, {
				status: "completed",
				episodeDir: "../../episodes/ep2",
				recap: recap2,
				updatedAt: "2026-01-01T00:10:00.000Z",
			});
			expect(afterEp2Retry[1].status).toBe("completed");
			expect(afterEp2Retry[1].error).toBeUndefined();
			expect(afterEp2Retry[1].recap).toEqual(recap2);
		});

		test("getRemainingEpisodeNumbers skips completed episodes and keeps failed and pending in order", () => {
			let progress = initCourseProgress(syllabus);
			progress = updateEpisodeProgress(progress, 1, {
				status: "completed",
				recap: {
					number: 1,
					title: syllabus.episodes[0].title,
					summary: syllabus.episodes[0].summary,
				},
			});
			progress = updateEpisodeProgress(progress, 2, {
				status: "failed",
				error: "network error",
			});

			expect(getRemainingEpisodeNumbers(syllabus, progress)).toEqual([2, 3]);

			const allDone = updateEpisodeProgress(
				updateEpisodeProgress(progress, 2, { status: "completed" }),
				3,
				{ status: "completed" },
			);
			expect(getRemainingEpisodeNumbers(syllabus, allDone)).toEqual([]);
		});

		test("extractCompletedRecaps returns sorted recaps and rebuilds priorContext cleanly", () => {
			const unordered: EpisodeProgressRecord[] = [
				{
					number: 3,
					status: "completed",
					recap: {
						number: 3,
						title: syllabus.episodes[2].title,
						summary: syllabus.episodes[2].summary,
					},
				},
				{
					number: 2,
					status: "failed",
					error: "transient failure",
				},
				{
					number: 1,
					status: "completed",
					recap: {
						number: 1,
						title: syllabus.episodes[0].title,
						summary: syllabus.episodes[0].summary,
					},
				},
			];

			const recaps = extractCompletedRecaps(unordered, syllabus);
			expect(recaps.map((r) => r.number)).toEqual([1, 3]);

			const priorContext = buildPriorContext(recaps);
			expect(priorContext).toContain("Episode 01: From Tokens to Vectors");
			expect(priorContext).toContain("Episode 03: Scaling Laws, MoE, and Post-Training Alignment");
			expect(priorContext).not.toContain("Episode 02");
			expect(priorContext.indexOf("Episode 01")).toBeLessThan(priorContext.indexOf("Episode 03"));
		});

		test("normalizeCourseProgress supports legacy course state with only completed recaps", () => {
			const legacyCompleted: CompletedEpisodeRecap[] = [
				{
					number: 1,
					title: syllabus.episodes[0].title,
					summary: syllabus.episodes[0].summary,
				},
			];
			const normalized = normalizeCourseProgress(syllabus, undefined, legacyCompleted);
			expect(normalized.map((r) => [r.number, r.status])).toEqual([
				[1, "completed"],
				[2, "pending"],
				[3, "pending"],
			]);
			expect(normalized[0].recap).toEqual(legacyCompleted[0]);
		});

		test("formatSyllabusMarkdown reflects failed episodes when progress is provided", () => {
			let progress = initCourseProgress(syllabus);
			progress = updateEpisodeProgress(progress, 2, {
				status: "failed",
				error: "model rate limit",
			});
			const md = formatSyllabusMarkdown(syllabus, [], progress);
			expect(md).toContain("| Failed |");
			expect(md).toContain("**Status:** Failed (model rate limit)");
		});

		test("parseCourseCliArgs handles --resume and standard new-course arguments", () => {
			expect(parseCourseCliArgs(["--resume", "courses/2026-test"])).toEqual({
				mode: "resume",
				courseDir: "courses/2026-test",
			});
			expect(parseCourseCliArgs(["--resume=courses/2026-test"])).toEqual({
				mode: "resume",
				courseDir: "courses/2026-test",
			});
			expect(() => parseCourseCliArgs(["--resume"])).toThrow(/--resume/);
			expect(parseCourseCliArgs(["Distributed Systems", "4"])).toEqual({
				mode: "new",
				topic: "Distributed Systems",
				count: 4,
			});
		});

		test("saveCourseState and loadCourseState persist progress and detect missing state", async () => {
			const dir = await mkdtemp(join(tmpdir(), "agora-course-test-"));
			try {
				await expect(loadCourseState(dir)).rejects.toThrow(/找不到课程状态文件/);

				let progress = initCourseProgress(syllabus);
				progress = updateEpisodeProgress(progress, 1, {
					status: "completed",
					episodeDir: "../../episodes/ep1",
					recap: {
						number: 1,
						title: syllabus.episodes[0].title,
						summary: syllabus.episodes[0].summary,
						transcriptPath: "../../episodes/ep1/transcript.md",
					},
					updatedAt: "2026-01-01T00:01:00.000Z",
				});
				progress = updateEpisodeProgress(progress, 2, {
					status: "failed",
					error: "episode crashed",
					updatedAt: "2026-01-01T00:02:00.000Z",
				});

				await saveCourseState(dir, syllabus, progress, { host: "sorkin", level: "intermediate" });
				const loaded = await loadCourseState(dir);
				expect(loaded.completed.map((c) => c.number)).toEqual([1]);
				expect(loaded.progress.map((p) => p.status)).toEqual(["completed", "failed", "pending"]);
				expect(loaded.progress[1].error).toBe("episode crashed");
				expect(getRemainingEpisodeNumbers(loaded.syllabus, loaded.progress)).toEqual([2, 3]);
				expect(buildPriorContext(loaded.completed)).toContain("Episode 01:");

				// Legacy course.json without progress array still loads cleanly
				await writeFile(
					join(dir, "course.json"),
					JSON.stringify({ syllabus, completed: loaded.completed }, null, 2),
				);
				const legacyLoaded = await loadCourseState(dir);
				expect(legacyLoaded.progress.map((p) => p.status)).toEqual(["completed", "pending", "pending"]);
			} finally {
				await rm(dir, { recursive: true, force: true });
			}
		});
	});
});
