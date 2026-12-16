import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	buildJudgePrompt,
	formatVerdictMarkdown,
	parseJudgeVerdict,
	runJudge,
	type JudgeVerdict,
} from "../extensions/debate/judge.ts";
import {
	buildFactCheckPrompt,
	checkSpeechClaims,
	formatFactCheckHint,
	formatFactCheckMarkdown,
	parseFactCheckResult,
	type FactCheckResult,
} from "../extensions/debate/factcheck.ts";

const ROOT = resolve(import.meta.dir, "..");

const SAMPLE_VERDICT_JSON = JSON.stringify({
	judge: "Panel Judge A",
	winner: "Barack Obama",
	summary: "Obama engaged directly with follow-ups and grounded his fiscal claims in concrete trade-offs.",
	scores: [
		{
			speaker: "Donald Trump",
			clarity: 7,
			evidence: 5,
			responsiveness: 6,
			persuasion: 8,
			total: 999, // intentionally wrong to verify recomputation
			comment: "Strong framing, but sidestepped tariff incidence.",
		},
		{
			speaker: "Barack Obama",
			clarity: 8,
			evidence: 8,
			responsiveness: 9,
			persuasion: 8,
			comment: "Structured rebuttals with consistent evidence.",
		},
	],
});

describe("judge.ts", () => {
	test("buildJudgePrompt includes topic, participants, transcript, and JSON schema", () => {
		const prompt = buildJudgePrompt(
			"Are broad tariffs good for working families?",
			["Donald Trump", "Barack Obama"],
			"### Donald Trump\nTariffs protect American industry.",
		);
		expect(prompt).toContain("Are broad tariffs good for working families?");
		expect(prompt).toContain("Donald Trump, Barack Obama");
		expect(prompt).toContain("Tariffs protect American industry.");
		expect(prompt).toContain('"clarity"');
		expect(prompt).toContain('"responsiveness"');
	});

	test("parseJudgeVerdict parses raw JSON and recomputes totals", () => {
		const verdict = parseJudgeVerdict(SAMPLE_VERDICT_JSON);
		expect(verdict.judge).toBe("Panel Judge A");
		expect(verdict.winner).toBe("Barack Obama");
		expect(verdict.scores).toHaveLength(2);
		expect(verdict.scores[0].total).toBe(26);
		expect(verdict.scores[1].total).toBe(33);
	});

	test("parseJudgeVerdict extracts JSON from fenced code block and surrounding prose", () => {
		const fenced = `Here is my evaluation:\n\n\`\`\`json\n${SAMPLE_VERDICT_JSON}\n\`\`\`\n\nHope that helps.`;
		const verdict = parseJudgeVerdict(fenced, "GPT-6.2");
		expect(verdict.judge).toBe("GPT-6.2");
		expect(verdict.winner).toBe("Barack Obama");
		expect(verdict.scores[0].total).toBe(26);

		const proseWrapped = `Sure, here is the verdict:\n${SAMPLE_VERDICT_JSON}\nDone.`;
		expect(parseJudgeVerdict(proseWrapped).winner).toBe("Barack Obama");
	});

	test("parseJudgeVerdict defaults judge name when omitted from both JSON and argument", () => {
		const raw = JSON.stringify({
			winner: "Jensen Huang",
			summary: "Clear technical depth.",
			scores: [
				{
					speaker: "Jensen Huang",
					clarity: 9,
					evidence: 8,
					responsiveness: 8,
					persuasion: 9,
					comment: "Concrete supply-chain details.",
				},
			],
		});
		expect(parseJudgeVerdict(raw).judge).toBe("AI Judge");
	});

	test("parseJudgeVerdict rejects malformed output and out-of-range scores", () => {
		expect(() => parseJudgeVerdict("")).toThrow(/empty/i);
		expect(() => parseJudgeVerdict("not json at all")).toThrow(/malformed/i);
		expect(() => parseJudgeVerdict("[]")).toThrow(/object/i);
		expect(() =>
			parseJudgeVerdict(JSON.stringify({ winner: "", summary: "ok", scores: [] })),
		).toThrow(/winner/i);
		expect(() =>
			parseJudgeVerdict(JSON.stringify({ winner: "A", summary: "ok", scores: [] })),
		).toThrow(/scores/i);
		expect(() =>
			parseJudgeVerdict(
				JSON.stringify({
					winner: "A",
					summary: "ok",
					scores: [{ speaker: "A", clarity: 11, evidence: 5, responsiveness: 5, persuasion: 5, comment: "" }],
				}),
			),
		).toThrow(/clarity/i);
		expect(() =>
			parseJudgeVerdict(
				JSON.stringify({
					winner: "A",
					summary: "ok",
					scores: [{ speaker: "A", clarity: 0, evidence: 5, responsiveness: 5, persuasion: 5, comment: "" }],
				}),
			),
		).toThrow(/clarity/i);
		expect(() =>
			parseJudgeVerdict(
				JSON.stringify({
					winner: "A",
					summary: "ok",
					scores: [{ speaker: "A", clarity: "high", evidence: 5, responsiveness: 5, persuasion: 5, comment: "" }],
				}),
			),
		).toThrow(/clarity/i);
	});

	test("formatVerdictMarkdown renders clean scorecard and escapes table pipes", () => {
		expect(formatVerdictMarkdown([])).toBe("");
		const verdicts: JudgeVerdict[] = [
			{
				judge: "Judge One",
				winner: "Barack Obama",
				summary: "Stronger rebuttal discipline.",
				scores: [
					{
						speaker: "Barack Obama",
						clarity: 9,
						evidence: 8,
						responsiveness: 9,
						persuasion: 8,
						total: 34,
						comment: "Good | clear\nrebuttal.",
					},
				],
			},
		];
		const md = formatVerdictMarkdown(verdicts);
		expect(md).toContain("## Judges' Scorecard");
		expect(md).toContain("### Judge One");
		expect(md).toContain("**Winner:** Barack Obama");
		expect(md).toContain("| Barack Obama | 9 | 8 | 9 | 8 | **34** | Good \\| clear rebuttal. |");
	});

	test("runJudge uses injected runner without spawning subprocesses", async () => {
		let receivedPrompt = "";
		const verdict = await runJudge(
			ROOT,
			"AI regulation",
			["Dario Amodei", "Jensen Huang"],
			"### Dario Amodei\nSafety first.\n### Jensen Huang\nOpen innovation first.",
			{
				model: "mock/judge-v1",
				runner: async (prompt) => {
					receivedPrompt = prompt;
					return `\`\`\`json\n${SAMPLE_VERDICT_JSON}\n\`\`\``;
				},
			},
		);
		expect(receivedPrompt).toContain("AI regulation");
		expect(receivedPrompt).toContain("Dario Amodei, Jensen Huang");
		expect(verdict.judge).toBe("mock/judge-v1");
		expect(verdict.winner).toBe("Barack Obama");
		expect(verdict.scores[1].total).toBe(33);
	});
});

describe("factcheck.ts", () => {
	test("buildFactCheckPrompt includes topic, speaker, and speech", () => {
		const prompt = buildFactCheckPrompt(
			"Trade policy",
			"Donald Trump",
			"Tariffs raised $500 billion last month alone.",
		);
		expect(prompt).toContain("Trade policy");
		expect(prompt).toContain("Donald Trump");
		expect(prompt).toContain("Tariffs raised $500 billion last month alone.");
	});

	test("parseFactCheckResult handles object, fenced JSON, bare array, and empty opinion speech", () => {
		const wrapped = `\`\`\`json
{
  "items": [
    { "claim": "Supreme Court struck down reciprocal tariffs in Feb 2026", "rating": "ACCURATE", "note": "Matches Feb 2026 ruling." },
    { "claim": "Oil prices fell after the Iran war began", "rating": "False", "note": "The conflict pushed oil prices higher." }
  ]
}
\`\`\``;
		const parsed = parseFactCheckResult(wrapped, "Donald Trump", 1);
		expect(parsed.speaker).toBe("Donald Trump");
		expect(parsed.round).toBe(1);
		expect(parsed.items).toEqual([
			{
				claim: "Supreme Court struck down reciprocal tariffs in Feb 2026",
				rating: "accurate",
				note: "Matches Feb 2026 ruling.",
			},
			{
				claim: "Oil prices fell after the Iran war began",
				rating: "false",
				note: "The conflict pushed oil prices higher.",
			},
		]);

		const bareArray = parseFactCheckResult(
			JSON.stringify([{ claim: "Unattributed study says X", rating: "unproven", note: "No public source." }]),
			"Barack Obama",
			2,
		);
		expect(bareArray.items[0].rating).toBe("unverified");

		const opinionOnly = parseFactCheckResult('{ "items": [] }', "Barack Obama", 3);
		expect(opinionOnly).toEqual({ speaker: "Barack Obama", round: 3, items: [] });
	});

	test("parseFactCheckResult throws clear errors on malformed JSON or invalid rating", () => {
		expect(() => parseFactCheckResult("", "A", 1)).toThrow(/empty/i);
		expect(() => parseFactCheckResult("{bad json", "A", 1)).toThrow(/malformed/i);
		expect(() => parseFactCheckResult('{"foo": "bar"}', "A", 1)).toThrow(/items/i);
		expect(() =>
			parseFactCheckResult('{"items":[{"claim":"X","rating":"banana","note":"n"}]}', "A", 1),
		).toThrow(/unknown rating/i);
		expect(() =>
			parseFactCheckResult('{"items":[{"claim":"","rating":"false","note":"n"}]}', "A", 1),
		).toThrow(/claim/i);
	});

	test("formatFactCheckHint returns undefined for empty or all-accurate results, and concise hint for flagged claims", () => {
		const empty: FactCheckResult = { speaker: "Barack Obama", round: 1, items: [] };
		expect(formatFactCheckHint(empty)).toBeUndefined();

		const allAccurate: FactCheckResult = {
			speaker: "Barack Obama",
			round: 1,
			items: [{ claim: "Midterms were Nov 3, 2026", rating: "accurate", note: "Correct date." }],
		};
		expect(formatFactCheckHint(allAccurate)).toBeUndefined();

		const mixed: FactCheckResult = {
			speaker: "Donald Trump",
			round: 2,
			items: [
				{ claim: "Correct fact", rating: "accurate", note: "Verified." },
				{ claim: "Oil dropped 50%", rating: "false", note: "Oil prices rose during the Iran conflict." },
				{ claim: "Everyone agrees", rating: "misleading", note: "Economists are divided." },
				{ claim: "Secret poll shows 90%", rating: "unverified", note: "No such poll is public." },
			],
		};
		const hint = formatFactCheckHint(mixed);
		expect(hint).toBeDefined();
		expect(hint).toContain("Donald Trump (Round 2)");
		expect(hint).toContain("[FALSE]");
		expect(hint).toContain("[MISLEADING]");
		expect(hint).toContain("[UNVERIFIED]");
		expect(hint).not.toContain("Correct fact");
	});

	test("formatFactCheckMarkdown renders appendix and omits empty rounds", () => {
		expect(formatFactCheckMarkdown([])).toBe("");
		expect(formatFactCheckMarkdown([{ speaker: "A", round: 1, items: [] }])).toBe("");

		const md = formatFactCheckMarkdown([
			{ speaker: "A", round: 1, items: [] },
			{
				speaker: "Donald Trump",
				round: 1,
				items: [
					{ claim: "605,000 deported", rating: "misleading", note: "Admin-reported | not independently audited." },
				],
			},
		]);
		expect(md).toContain("## Fact-Check Log");
		expect(md).toContain("### Round 1 — Donald Trump");
		expect(md).toContain("| 605,000 deported | MISLEADING | Admin-reported \\| not independently audited. |");
	});

	test("checkSpeechClaims uses injected runner without spawning subprocesses", async () => {
		let receivedPrompt = "";
		const result = await checkSpeechClaims(
			ROOT,
			"Energy prices",
			"Barack Obama",
			2,
			"The Supreme Court struck down reciprocal tariffs in February 2026.",
			{
				runner: async (prompt) => {
					receivedPrompt = prompt;
					return JSON.stringify({
						items: [
							{
								claim: "Supreme Court struck down reciprocal tariffs in February 2026",
								rating: "accurate",
								note: "Confirmed by February 2026 ruling.",
							},
						],
					});
				},
			},
		);
		expect(receivedPrompt).toContain("Energy prices");
		expect(receivedPrompt).toContain("Barack Obama");
		expect(result.round).toBe(2);
		expect(result.items).toHaveLength(1);
		expect(result.items[0].rating).toBe("accurate");
	});
});

describe("prompt files", () => {
	test("prompts/judge.md exists and includes rubric, JSON format, and Dec 2026 context", async () => {
		const content = await readFile(resolve(ROOT, "prompts/judge.md"), "utf8");
		expect(content.length).toBeGreaterThan(200);
		expect(content).toContain("December 2026");
		expect(content).toContain('"winner"');
		expect(content).toContain('"responsiveness"');
		expect(content).toContain("JSON");
	});

	test("prompts/factchecker.md exists and includes ratings, JSON format, and Dec 2026 context", async () => {
		const content = await readFile(resolve(ROOT, "prompts/factchecker.md"), "utf8");
		expect(content.length).toBeGreaterThan(200);
		expect(content).toContain("December 2026");
		expect(content).toContain('"items"');
		expect(content).toContain("misleading");
		expect(content).toContain("unverified");
		expect(content).toContain("JSON");
	});
});
