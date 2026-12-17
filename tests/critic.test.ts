import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	DEFAULT_CRITIC_MODEL,
	buildCriticPrompt,
	evaluateConvergence,
	formatCriticHint,
	parseConvergenceAssessment,
	shouldStopSession,
	type ConvergenceAssessment,
	type CriticInput,
	type CriticRunner,
} from "../extensions/agora/critic.ts";

const ROOT = resolve(import.meta.dir, "..");

const SAMPLE_INPUT: CriticInput = {
	goal: "Decide whether to adopt a modular monolith or microservices for our 2027 platform rewrite.",
	format: "boardroom",
	exitCriteria: [
		"Architectural trade-offs explicitly compared",
		"Migration timeline and rollback criteria agreed",
		"Final vote recorded",
	],
	round: 2,
	maxRounds: 5,
	transcript: "### Jensen Huang\nA modular monolith keeps iteration velocity high.\n### Satya Nadella\nWe still need clear service boundaries and a phased rollout.",
	whiteboardSummary: "- W1 (claim): Modular monolith reduces operational overhead\n- W2 (question): What triggers rollback?",
};

const SAMPLE_CONTINUE_JSON = JSON.stringify({
	converged: false,
	confidence: 0.62,
	metCriteria: ["Architectural trade-offs explicitly compared"],
	unmetCriteria: [
		"Migration timeline and rollback criteria agreed",
		"Final vote recorded",
	],
	recommendation: "continue",
	nextFocus: "Press executives to define concrete rollback triggers and hold a formal vote.",
	summary: "Trade-offs are clear, but rollout milestones, rollback triggers, and a final vote remain open.",
});

const SAMPLE_CONCLUDE_JSON = JSON.stringify({
	converged: true,
	confidence: 0.88,
	metCriteria: [
		"Architectural trade-offs explicitly compared",
		"Migration timeline and rollback criteria agreed",
		"Final vote recorded",
	],
	unmetCriteria: [],
	recommendation: "conclude",
	nextFocus: "",
	summary: "All exit criteria were satisfied with unanimous agreement on a modular monolith and phased rollback plan.",
});

describe("critic.ts", () => {
	test("exports expected default model", () => {
		expect(DEFAULT_CRITIC_MODEL).toBe("openai-codex/gpt-6.3-astra");
	});

	test("buildCriticPrompt includes goal, format, round progress, exit criteria, optional whiteboard, and transcript", () => {
		const prompt = buildCriticPrompt(SAMPLE_INPUT);
		expect(prompt).toContain(SAMPLE_INPUT.goal);
		expect(prompt).toContain("Format: boardroom");
		expect(prompt).toContain("Round 2 of 5");
		expect(prompt).toContain("1. Architectural trade-offs explicitly compared");
		expect(prompt).toContain("2. Migration timeline and rollback criteria agreed");
		expect(prompt).toContain("3. Final vote recorded");
		expect(prompt).toContain("Whiteboard Summary:");
		expect(prompt).toContain("W2 (question): What triggers rollback?");
		expect(prompt).toContain("Jensen Huang");
		expect(prompt).toContain('"converged"');
		expect(prompt).toContain('"recommendation"');

		const withoutOptional = buildCriticPrompt({
			...SAMPLE_INPUT,
			exitCriteria: [],
			whiteboardSummary: undefined,
		});
		expect(withoutOptional).not.toContain("Whiteboard Summary:");
		expect(withoutOptional).toContain("No explicit exit criteria provided");
	});

	test("parseConvergenceAssessment parses raw JSON, fenced JSON, and prose-wrapped JSON", () => {
		const rawParsed = parseConvergenceAssessment(SAMPLE_CONTINUE_JSON);
		expect(rawParsed).toEqual({
			converged: false,
			confidence: 0.62,
			metCriteria: ["Architectural trade-offs explicitly compared"],
			unmetCriteria: [
				"Migration timeline and rollback criteria agreed",
				"Final vote recorded",
			],
			recommendation: "continue",
			nextFocus: "Press executives to define concrete rollback triggers and hold a formal vote.",
			summary: "Trade-offs are clear, but rollout milestones, rollback triggers, and a final vote remain open.",
		});

		const fenced = `Here is the assessment:\n\n\`\`\`json\n${SAMPLE_CONCLUDE_JSON}\n\`\`\`\n\nAll done.`;
		const fencedParsed = parseConvergenceAssessment(fenced);
		expect(fencedParsed.converged).toBe(true);
		expect(fencedParsed.confidence).toBe(0.88);
		expect(fencedParsed.recommendation).toBe("conclude");
		expect(fencedParsed.unmetCriteria).toEqual([]);

		const proseWrapped = `Assessment follows:\n${SAMPLE_CONTINUE_JSON}\nEnd of assessment.`;
		const proseParsed = parseConvergenceAssessment(proseWrapped);
		expect(proseParsed.converged).toBe(false);
		expect(proseParsed.recommendation).toBe("continue");

		const upperCaseRec = parseConvergenceAssessment(
			JSON.stringify({
				converged: true,
				confidence: 1,
				metCriteria: ["All done"],
				unmetCriteria: [],
				recommendation: "CONCLUDE",
				summary: "Complete.",
			}),
		);
		expect(upperCaseRec.recommendation).toBe("conclude");
		expect(upperCaseRec.nextFocus).toBe("");
	});

	test("parseConvergenceAssessment rejects malformed JSON and invalid field types or ranges", () => {
		expect(() => parseConvergenceAssessment("")).toThrow(/empty/i);
		expect(() => parseConvergenceAssessment("not json")).toThrow(/malformed/i);
		expect(() => parseConvergenceAssessment("[]")).toThrow(/object/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: "yes",
					confidence: 0.8,
					metCriteria: [],
					unmetCriteria: [],
					recommendation: "conclude",
					nextFocus: "",
					summary: "ok",
				}),
			),
		).toThrow(/converged/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: true,
					confidence: 1.2,
					metCriteria: [],
					unmetCriteria: [],
					recommendation: "conclude",
					nextFocus: "",
					summary: "ok",
				}),
			),
		).toThrow(/confidence/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: true,
					confidence: -0.1,
					metCriteria: [],
					unmetCriteria: [],
					recommendation: "conclude",
					nextFocus: "",
					summary: "ok",
				}),
			),
		).toThrow(/confidence/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: false,
					confidence: 0.5,
					metCriteria: [],
					unmetCriteria: [],
					recommendation: "stop",
					nextFocus: "",
					summary: "ok",
				}),
			),
		).toThrow(/recommendation/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: false,
					confidence: 0.5,
					metCriteria: "not-an-array",
					unmetCriteria: [],
					recommendation: "continue",
					nextFocus: "",
					summary: "ok",
				}),
			),
		).toThrow(/metCriteria/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: false,
					confidence: 0.5,
					metCriteria: [],
					unmetCriteria: [123],
					recommendation: "continue",
					nextFocus: "",
					summary: "ok",
				}),
			),
		).toThrow(/unmetCriteria/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: false,
					confidence: 0.5,
					metCriteria: [],
					unmetCriteria: [],
					recommendation: "continue",
					nextFocus: 42,
					summary: "ok",
				}),
			),
		).toThrow(/nextFocus/i);

		expect(() =>
			parseConvergenceAssessment(
				JSON.stringify({
					converged: false,
					confidence: 0.5,
					metCriteria: [],
					unmetCriteria: [],
					recommendation: "continue",
					nextFocus: "Ask more",
					summary: "   ",
				}),
			),
		).toThrow(/summary/i);
	});

	test("shouldStopSession enforces hard maxRounds cap, early convergence, confidence threshold, and recommendation alignment", () => {
		const notConverged = parseConvergenceAssessment(SAMPLE_CONTINUE_JSON);
		const convergedHigh = parseConvergenceAssessment(SAMPLE_CONCLUDE_JSON);

		// Hard maxRounds cap always stops, even if not converged
		const atCap = shouldStopSession(notConverged, 5, 5);
		expect(atCap.stop).toBe(true);
		expect(atCap.reason).toContain("5/5");

		const pastCap = shouldStopSession(notConverged, 6, 5);
		expect(pastCap.stop).toBe(true);

		// Early convergence when converged + conclude + confidence >= 0.7
		const earlyStop = shouldStopSession(convergedHigh, 2, 5);
		expect(earlyStop.stop).toBe(true);
		expect(earlyStop.reason).toContain("Converged");

		// Custom higher minConfidence threshold blocks early stop
		const strictThreshold = shouldStopSession(convergedHigh, 2, 5, { minConfidence: 0.95 });
		expect(strictThreshold.stop).toBe(false);
		expect(strictThreshold.reason).toContain("0.95");

		// Low-confidence converged assessment continues
		const lowConfidence: ConvergenceAssessment = {
			...convergedHigh,
			confidence: 0.69,
		};
		const lowConfResult = shouldStopSession(lowConfidence, 2, 5);
		expect(lowConfResult.stop).toBe(false);
		expect(lowConfResult.reason).toContain("below threshold");

		// Recommendation mismatch (converged=true, recommendation="continue") continues
		const mismatchContinue: ConvergenceAssessment = {
			...convergedHigh,
			recommendation: "continue",
		};
		const mismatchResult = shouldStopSession(mismatchContinue, 2, 5);
		expect(mismatchResult.stop).toBe(false);
		expect(mismatchResult.reason).toContain("continue");

		// Not converged even if recommendation="conclude" continues
		const notConvergedConclude: ConvergenceAssessment = {
			...notConverged,
			confidence: 0.95,
			recommendation: "conclude",
		};
		const notConvResult = shouldStopSession(notConvergedConclude, 2, 5);
		expect(notConvResult.stop).toBe(false);
		expect(notConvResult.reason).toContain("Not yet converged");
	});

	test("evaluateConvergence uses injected runner without spawning subprocesses", async () => {
		let receivedPrompt = "";
		const runner: CriticRunner = async (prompt) => {
			receivedPrompt = prompt;
			return `\`\`\`json\n${SAMPLE_CONTINUE_JSON}\n\`\`\``;
		};

		const assessment = await evaluateConvergence(ROOT, SAMPLE_INPUT, {
			model: "mock/critic-v1",
			runner,
		});

		expect(receivedPrompt).toContain(SAMPLE_INPUT.goal);
		expect(receivedPrompt).toContain("Round 2 of 5");
		expect(assessment.converged).toBe(false);
		expect(assessment.confidence).toBe(0.62);
		expect(assessment.unmetCriteria).toHaveLength(2);
		expect(assessment.recommendation).toBe("continue");
	});

	test("formatCriticHint formats unmet criteria and nextFocus concisely", () => {
		const assessment = parseConvergenceAssessment(SAMPLE_CONTINUE_JSON);
		const hint = formatCriticHint(assessment);
		expect(hint).toContain("62%");
		expect(hint).toContain("continue");
		expect(hint).toContain("Unmet criteria:");
		expect(hint).toContain("- Migration timeline and rollback criteria agreed");
		expect(hint).toContain("- Final vote recorded");
		expect(hint).toContain("Next focus: Press executives to define concrete rollback triggers and hold a formal vote.");

		const concluded = parseConvergenceAssessment(SAMPLE_CONCLUDE_JSON);
		const concludedHint = formatCriticHint(concluded);
		expect(concludedHint).toContain("88%");
		expect(concludedHint).toContain("Summary:");
		expect(concludedHint).not.toContain("Unmet criteria:");
	});
});

describe("prompt file", () => {
	test("prompts/goal-critic.md exists and documents strict JSON convergence schema", async () => {
		const content = await readFile(resolve(ROOT, "prompts/goal-critic.md"), "utf8");
		expect(content.length).toBeGreaterThan(200);
		expect(content).toContain('"converged"');
		expect(content).toContain('"confidence"');
		expect(content).toContain('"metCriteria"');
		expect(content).toContain('"unmetCriteria"');
		expect(content).toContain('"recommendation"');
		expect(content).toContain('"nextFocus"');
		expect(content).toContain('"summary"');
		expect(content).toContain("JSON");
	});
});
