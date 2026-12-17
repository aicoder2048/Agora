import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	buildProducerPrompt,
	DEFAULT_PRODUCER_MODEL,
	DELIVERABLE_TYPES,
	formatStudioPlanMarkdown,
	MULTI_SPEAKER_MAX_ROUNDS,
	parseStudioPlan,
	planStudioRun,
	SINGLE_GUEST_MAX_ROUNDS,
	type ProducerRunner,
	type StudioPlan,
} from "../extensions/agora/producer.ts";

const ROOT = resolve(import.meta.dir, "..");

const SAMPLE_BOARDROOM_PLAN = {
	format: "boardroom",
	host: "sorkin",
	cast: ["huang", "nadella", "amodei"],
	topic: "Should our enterprise AI platform build custom inference silicon or partner with hyperscalers?",
	maxRounds: 3,
	exitCriteria: [
		"Each executive states a clear build-vs-buy recommendation with CAPEX and latency trade-offs",
		"Supply-chain and vendor lock-in risks are challenged and answered",
		"Committee reaches a final vote with explicit revisit triggers",
	],
	deliverableType: "decision-memo",
	scenario: {
		briefing: "The board must decide on a 3-year $2B inference infrastructure commitment before Q3.",
		objectives: {
			huang: "Advocate for full-stack GPU platforms and software ecosystem velocity.",
			nadella: "Protect gross margins and favor multi-cloud optionality.",
		},
	},
};

const SAMPLE_LEARN_PLAN = {
	format: "learn",
	host: "dwarkesh",
	guest: "hassabis",
	topic: "How AlphaFold 3 predicts biomolecular interactions",
	maxRounds: 12,
	exitCriteria: [
		"Listener can explain the shift from Evoformer to Pairformer and diffusion head",
		"Key failure modes and experimental validation limits are concretely illustrated",
	],
	deliverableType: "flashcards",
	learnConfig: {
		level: "intermediate",
		duration: 30,
		style: "socratic",
		background: "ML engineer familiar with transformers but new to structural biology",
	},
};

describe("producer.ts", () => {
	test("exports expected constants", () => {
		expect(DEFAULT_PRODUCER_MODEL).toBe("openai-codex/gpt-6.3-astra");
		expect(DELIVERABLE_TYPES).toEqual([
			"decision-memo",
			"diligence-qa",
			"flashcards",
			"synthesis-brief",
		]);
		expect(MULTI_SPEAKER_MAX_ROUNDS).toBe(10);
		expect(SINGLE_GUEST_MAX_ROUNDS).toBe(12);
	});

	describe("prompts/producer.md", () => {
		test("exists and documents required StudioPlan fields", async () => {
			const promptPath = resolve(ROOT, "prompts/producer.md");
			expect(existsSync(promptPath)).toBe(true);
			const content = await readFile(promptPath, "utf8");
			expect(content).toContain("StudioPlan");
			expect(content).toContain("decision-memo");
			expect(content).toContain("diligence-qa");
			expect(content).toContain("flashcards");
			expect(content).toContain("synthesis-brief");
			expect(content).toContain("exitCriteria");
			expect(content).toContain("maxRounds");
			expect(content).toContain("inlinePersonas");
			expect(content).toContain("learnConfig");
		});
	});

	describe("buildProducerPrompt", () => {
		test("includes goal, available hosts, available speakers, and optional sourceSummary", () => {
			const prompt = buildProducerPrompt("Evaluate whether to acquire a robotics startup", {
				hosts: ["sorkin", "dwarkesh"],
				speakers: ["huang", "nadella", "amodei"],
				sourceSummary: "[S1] Target ARR is $42M with 18-month hardware lead times.",
			});

			expect(prompt).toContain("User Goal: Evaluate whether to acquire a robotics startup");
			expect(prompt).toContain("Available Hosts: sorkin, dwarkesh");
			expect(prompt).toContain("Available Speakers: huang, nadella, amodei");
			expect(prompt).toContain("Source Summary");
			expect(prompt).toContain("Target ARR is $42M");
			expect(prompt).toContain("decision-memo | diligence-qa | flashcards | synthesis-brief");
		});

		test("omits Source Summary section when not provided", () => {
			const prompt = buildProducerPrompt("Learn distributed consensus", {
				hosts: ["sorkin"],
				speakers: ["huang", "hassabis"],
			});
			expect(prompt).not.toContain("Source Summary");
		});
	});

	describe("parseStudioPlan", () => {
		test("parses raw JSON for multi-speaker boardroom with scenario", () => {
			const plan = parseStudioPlan(
				JSON.stringify(SAMPLE_BOARDROOM_PLAN),
				"fallback goal",
				{
					validHosts: ["sorkin", "dwarkesh"],
					validSpeakers: ["huang", "nadella", "amodei"],
				},
			);

			expect(plan.format).toBe("boardroom");
			expect(plan.host).toBe("sorkin");
			expect(plan.cast).toEqual(["huang", "nadella", "amodei"]);
			expect(plan.guest).toBeUndefined();
			expect(plan.maxRounds).toBe(3);
			expect(plan.deliverableType).toBe("decision-memo");
			expect(plan.exitCriteria).toHaveLength(3);
			expect(plan.scenario?.briefing).toContain("$2B");
			expect(plan.scenario?.objectives.huang).toContain("GPU");
		});

		test("parses fenced ```json``` block for single-guest learn plan with learnConfig", () => {
			const fenced = `\`\`\`json\n${JSON.stringify(SAMPLE_LEARN_PLAN, null, 2)}\n\`\`\``;
			const plan = parseStudioPlan(fenced, "fallback goal", {
				validHosts: ["sorkin", "dwarkesh"],
				validSpeakers: ["hassabis", "huang"],
			});

			expect(plan.format).toBe("learn");
			expect(plan.host).toBe("dwarkesh");
			expect(plan.guest).toBe("hassabis");
			expect(plan.cast).toBeUndefined();
			expect(plan.maxRounds).toBe(12);
			expect(plan.deliverableType).toBe("flashcards");
			expect(plan.learnConfig).toEqual({
				level: "intermediate",
				duration: 30,
				style: "socratic",
				background: "ML engineer familiar with transformers but new to structural biology",
			});
		});

		test("parses prose-wrapped JSON and falls back to fallbackGoal when topic is empty", () => {
			const noTopic = { ...SAMPLE_BOARDROOM_PLAN, topic: "   " };
			const wrapped = `Here is the recommended studio plan:\n${JSON.stringify(noTopic)}\nHope this helps!`;
			const plan = parseStudioPlan(wrapped, "Decide custom silicon strategy");
			expect(plan.topic).toBe("Decide custom silicon strategy");
			expect(plan.format).toBe("boardroom");
		});

		test("accepts speaker as host when not colliding with cast/guest", () => {
			const speakerHostPlan = {
				...SAMPLE_BOARDROOM_PLAN,
				host: "obama",
			};
			const plan = parseStudioPlan(JSON.stringify(speakerHostPlan), "goal", {
				validHosts: ["sorkin"],
				validSpeakers: ["obama", "huang", "nadella", "amodei"],
			});
			expect(plan.host).toBe("obama");
		});

		test("accepts custom inlinePersonas and recognizes their IDs as valid speakers", () => {
			const withInline = {
				format: "pitch",
				host: "sorkin",
				cast: ["founder_maya", "palihapitiya", "huang"],
				inlinePersonas: {
					founder_maya: {
						name: "Maya Lin",
						icon: "🚀",
						rgb: [120, 200, 160],
						promptText: "You are Maya Lin, founder of a photonic interconnect startup.",
					},
				},
				topic: "Seed pitch for optical interconnects in AI clusters",
				maxRounds: 4,
				exitCriteria: [
					"Unit economics and tape-out milestones are stress-tested",
					"Investors deliver a clear invest-or-pass verdict",
				],
				deliverableType: "diligence-qa",
			};

			const plan = parseStudioPlan(JSON.stringify(withInline), "pitch", {
				validHosts: ["sorkin"],
				validSpeakers: ["palihapitiya", "huang"],
			});
			expect(plan.cast).toEqual(["founder_maya", "palihapitiya", "huang"]);
			expect(plan.inlinePersonas?.founder_maya.name).toBe("Maya Lin");
		});

		test("rejects host colliding with cast or guest", () => {
			const castCollision = { ...SAMPLE_BOARDROOM_PLAN, host: "huang" };
			expect(() => parseStudioPlan(JSON.stringify(castCollision), "goal")).toThrow(
				/host "huang" cannot also be in participants/,
			);

			const guestCollision = { ...SAMPLE_LEARN_PLAN, host: "hassabis" };
			expect(() => parseStudioPlan(JSON.stringify(guestCollision), "goal")).toThrow(
				/host "hassabis" cannot also be in participants/,
			);
		});

		test("rejects unknown host or speaker when allowlists are supplied", () => {
			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, host: "ghost" }), "goal", {
					validHosts: ["sorkin", "dwarkesh"],
					validSpeakers: ["huang", "nadella", "amodei"],
				}),
			).toThrow(/unknown host "ghost"/);

			expect(() =>
				parseStudioPlan(JSON.stringify(SAMPLE_BOARDROOM_PLAN), "goal", {
					validHosts: ["sorkin"],
					validSpeakers: ["huang", "nadella"],
				}),
			).toThrow(/unknown speaker "amodei"/);
		});

		test("rejects invalid format and invalid deliverableType", () => {
			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, format: "panel" }), "goal"),
			).toThrow(/invalid format "panel"/);

			expect(() =>
				parseStudioPlan(
					JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, deliverableType: "slide-deck" }),
					"goal",
				),
			).toThrow(/invalid deliverableType "slide-deck"/);
		});

		test("rejects empty or missing exitCriteria", () => {
			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, exitCriteria: [] }), "goal"),
			).toThrow(/exitCriteria/);

			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, exitCriteria: ["  "] }), "goal"),
			).toThrow(/exitCriteria/);
		});

		test("validates maxRounds bounds for multi-speaker (1..10) and single-guest (1..12)", () => {
			expect(
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, maxRounds: 10 }), "goal")
					.maxRounds,
			).toBe(10);
			expect(
				parseStudioPlan(JSON.stringify({ ...SAMPLE_LEARN_PLAN, maxRounds: 12 }), "goal")
					.maxRounds,
			).toBe(12);

			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, maxRounds: 11 }), "goal"),
			).toThrow(/between 1 and 10/);

			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_LEARN_PLAN, maxRounds: 13 }), "goal"),
			).toThrow(/between 1 and 12/);

			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, maxRounds: 0 }), "goal"),
			).toThrow(/between 1 and 10/);

			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, maxRounds: 2.5 }), "goal"),
			).toThrow(/between 1 and 10/);
		});

		test("rejects invalid participants for multi-speaker vs single-guest formats", () => {
			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, cast: ["huang"] }), "goal"),
			).toThrow(/at least 2 speakers/);

			expect(() =>
				parseStudioPlan(
					JSON.stringify({ ...SAMPLE_BOARDROOM_PLAN, cast: ["huang", "huang"] }),
					"goal",
				),
			).toThrow(/duplicate speaker/);

			expect(() =>
				parseStudioPlan(JSON.stringify({ ...SAMPLE_LEARN_PLAN, guest: "" }), "goal"),
			).toThrow(/requires a non-empty "guest"/);
		});

		test("rejects empty or non-JSON output", () => {
			expect(() => parseStudioPlan("   ", "goal")).toThrow(/empty/);
			expect(() => parseStudioPlan("not json at all", "goal")).toThrow(/Malformed studio plan JSON/);
		});
	});

	describe("planStudioRun", () => {
		test("builds prompt, invokes injected runner, and returns validated StudioPlan", async () => {
			let capturedPrompt = "";
			const mockRunner: ProducerRunner = async (prompt) => {
				capturedPrompt = prompt;
				return `\`\`\`json\n${JSON.stringify(SAMPLE_BOARDROOM_PLAN)}\n\`\`\``;
			};

			const plan = await planStudioRun(
				ROOT,
				"Decide whether to build custom inference chips",
				{
					hosts: ["sorkin", "dwarkesh"],
					speakers: ["huang", "nadella", "amodei"],
					sourceSummary: "[S1] Current inference spend is $400M/yr.",
					runner: mockRunner,
				},
			);

			expect(capturedPrompt).toContain("User Goal: Decide whether to build custom inference chips");
			expect(capturedPrompt).toContain("Available Hosts: sorkin, dwarkesh");
			expect(capturedPrompt).toContain("Available Speakers: huang, nadella, amodei");
			expect(capturedPrompt).toContain("$400M/yr");
			expect(plan.format).toBe("boardroom");
			expect(plan.cast).toEqual(["huang", "nadella", "amodei"]);
		});

		test("rejects empty goal before calling runner", async () => {
			let called = false;
			const mockRunner: ProducerRunner = async () => {
				called = true;
				return JSON.stringify(SAMPLE_BOARDROOM_PLAN);
			};

			await expect(planStudioRun(ROOT, "   ", { runner: mockRunner })).rejects.toThrow(
				/goal cannot be empty/i,
			);
			expect(called).toBe(false);
		});

		const runnerFor = (plan: object) => {
			const captured = { prompt: "" };
			const runner: ProducerRunner = async (prompt) => {
				captured.prompt = prompt;
				return JSON.stringify(plan);
			};
			return { captured, runner };
		};

		test("fixedHost tells the producer and overrides a different host in the plan", async () => {
			const { captured, runner } = runnerFor(SAMPLE_BOARDROOM_PLAN);
			const plan = await planStudioRun(ROOT, "Decide on chips", {
				hosts: ["sorkin", "fridman"],
				speakers: ["huang", "nadella", "amodei"],
				fixedHost: "fridman",
				runner,
			});
			expect(captured.prompt).toContain("Required Host: fridman");
			expect(plan.host).toBe("fridman");
		});

		test("fixedHost that the producer also cast as a participant is rejected", async () => {
			const { runner } = runnerFor(SAMPLE_BOARDROOM_PLAN);
			await expect(
				planStudioRun(ROOT, "Decide on chips", {
					hosts: ["sorkin"],
					speakers: ["huang", "nadella", "amodei"],
					fixedHost: "huang",
					runner,
				}),
			).rejects.toThrow(/huang/);
		});

		test("maxRoundsCap tells the producer and clamps a larger plan", async () => {
			const { captured, runner } = runnerFor(SAMPLE_LEARN_PLAN);
			const plan = await planStudioRun(ROOT, "Learn AlphaFold", {
				hosts: ["sorkin", "dwarkesh"],
				speakers: ["hassabis"],
				maxRoundsCap: 4,
				runner,
			});
			expect(captured.prompt).toContain("maxRounds must not exceed 4");
			expect(plan.maxRounds).toBe(4);
		});

		test("maxRoundsCap leaves a smaller plan unchanged", async () => {
			const { runner } = runnerFor(SAMPLE_BOARDROOM_PLAN);
			const plan = await planStudioRun(ROOT, "Decide on chips", {
				hosts: ["sorkin"],
				speakers: ["huang", "nadella", "amodei"],
				maxRoundsCap: 8,
				runner,
			});
			expect(plan.maxRounds).toBe(3);
		});
	});

	describe("formatStudioPlanMarkdown", () => {
		test("formats multi-speaker plan with scenario and custom personas cleanly", () => {
			const plan: StudioPlan = {
				...(SAMPLE_BOARDROOM_PLAN as StudioPlan),
				inlinePersonas: {
					cfo_alex: {
						name: "Alex Rivera",
						icon: "💼",
						rgb: [100, 150, 200],
						promptText: "Disciplined enterprise CFO focused on ROIC.",
					},
				},
			};

			const md = formatStudioPlanMarkdown(plan);
			expect(md).toContain(`# Agora Studio Plan · ${plan.topic}`);
			expect(md).toContain("| Format | `boardroom` |");
			expect(md).toContain("| Host | `sorkin` |");
			expect(md).toContain("Cast: `huang`, `nadella`, `amodei`");
			expect(md).toContain("| Max Rounds | 3 |");
			expect(md).toContain("| Deliverable | `decision-memo` |");
			expect(md).toContain("## Exit Criteria");
			expect(md).toContain("1. Each executive states");
			expect(md).toContain("## Scenario");
			expect(md).toContain("### Private Objectives");
			expect(md).toContain("**`huang`**");
			expect(md).toContain("## Custom Personas");
			expect(md).toContain("Alex Rivera");
		});

		test("formats single-guest learn plan with learnConfig cleanly", () => {
			const md = formatStudioPlanMarkdown(SAMPLE_LEARN_PLAN as StudioPlan);
			expect(md).toContain("| Format | `learn` |");
			expect(md).toContain("Guest: `hassabis`");
			expect(md).toContain("## Learn Configuration");
			expect(md).toContain("- **Level:** intermediate");
			expect(md).toContain("- **Duration:** 30 min");
			expect(md).toContain("- **Style:** socratic");
			expect(md).toContain("- **Background:** ML engineer");
		});
	});
});
