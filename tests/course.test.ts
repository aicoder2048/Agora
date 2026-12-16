import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	buildCoursePlanPrompt,
	buildPriorContext,
	type CompletedEpisodeRecap,
	type CourseSyllabus,
	formatSyllabusMarkdown,
	parseCourseArgs,
	parseCourseSyllabus,
	planCourse,
	slugifyCourse,
} from "../extensions/debate/course.ts";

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
});
