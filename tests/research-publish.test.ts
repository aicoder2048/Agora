import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
	buildPublishPrompt,
	buildResearchPrompt,
	DEFAULT_PUBLISHER_MODEL,
	DEFAULT_RESEARCH_MODEL,
	DeliverableFileMap,
	formatDossierForHost,
	formatSpeakerBrief,
	parsePublishedDeliverable,
	parseResearchDossier,
	runPostShowPublisher,
	runPreShowResearch,
	type DeliverableType,
	type ResearchDossier,
} from "../extensions/agora/research-publish.ts";
import type { SourceBundle } from "../extensions/agora/sources.ts";

const ROOT = resolve(import.meta.dir, "..");

const SAMPLE_SOURCES: SourceBundle = {
	label: "Q4 Strategy Memo",
	totalChars: 240,
	truncated: false,
	chunks: [
		{
			id: "S1",
			title: "memo.md (1/2)",
			origin: "memo.md",
			text: "GPU cluster utilization averaged 78% in Q4, while inference latency rose 18% during peak hours.",
		},
		{
			id: "S2",
			title: "memo.md (2/2)",
			origin: "memo.md",
			text: "Migrating to custom silicon requires $120M upfront capex with an estimated 22-month payback period.",
		},
	],
};

const SAMPLE_DOSSIER: ResearchDossier = {
	summary:
		"The board must decide whether to invest $120M in custom inference silicon or extend its third-party GPU contracts.",
	keyFacts: [
		{
			fact: "Q4 GPU cluster utilization averaged 78% while peak inference latency rose 18%.",
			citation: "S1",
		},
		{
			fact: "Custom silicon requires $120M upfront capex with a 22-month payback period.",
			citation: "[S2]",
		},
		{
			fact: "Vendor lock-in remains a recurring strategic concern across hyperscalers.",
		},
	],
	speakerBriefs: {
		huang: "Defend full-stack GPU ecosystems, software velocity, and time-to-market advantages over bespoke ASICs.",
		amodei: "Press on safety evaluation overhead, predictable latency, and capital efficiency under frontier scaling.",
	},
	openingQuestions: [
		"Given 78% utilization and an 18% peak latency spike, is custom silicon solving a cost problem or a reliability problem?",
		"What happens to the 22-month payback model if next-generation GPUs cut inference cost per token in half?",
	],
};

const SAMPLE_WHITEBOARD = [
	"## 共享白板（Whiteboard）",
	"",
	"### 主张（Claims）",
	"",
	"- W1: Custom silicon cuts unit inference cost by 35% at scale — amodei",
	"",
	"### 问题（Questions）",
	"",
	"- [ ] W2: Can firmware teams hit the 18-month tape-out schedule? — huang",
].join("\n");

const SAMPLE_TRANSCRIPT = [
	"Andrew Ross Sorkin: Welcome to the boardroom session on custom silicon vs GPU cloud.",
	"Jensen Huang: Full-stack software velocity compounds faster than bespoke chips can tape out.",
	"Dario Amodei: At our inference volume, a 22-month payback is compelling if latency is predictable [S2].",
].join("\n\n");

describe("research-publish prompts and constants", () => {
	test("default models and DeliverableFileMap match specification", () => {
		expect(DEFAULT_RESEARCH_MODEL).toBe("openai-codex/gpt-6.3-astra");
		expect(DEFAULT_PUBLISHER_MODEL).toBe("openai-codex/gpt-6.3-astra");
		expect(DeliverableFileMap).toEqual({
			"decision-memo": "decision-memo.md",
			"diligence-qa": "diligence-qa.md",
			flashcards: "flashcards.md",
			"synthesis-brief": "synthesis-brief.md",
		});
	});

	test("prompts/researcher.md and prompts/publisher.md exist with required schema guidance", async () => {
		const researcherPath = resolve(ROOT, "prompts/researcher.md");
		const publisherPath = resolve(ROOT, "prompts/publisher.md");

		expect(existsSync(researcherPath)).toBe(true);
		expect(existsSync(publisherPath)).toBe(true);

		const researcherPrompt = await readFile(researcherPath, "utf8");
		expect(researcherPrompt).toContain('"summary"');
		expect(researcherPrompt).toContain('"keyFacts"');
		expect(researcherPrompt).toContain('"speakerBriefs"');
		expect(researcherPrompt).toContain('"openingQuestions"');
		expect(researcherPrompt).toContain("JSON");

		const publisherPrompt = await readFile(publisherPath, "utf8");
		expect(publisherPrompt).toContain("decision-memo");
		expect(publisherPrompt).toContain("diligence-qa");
		expect(publisherPrompt).toContain("flashcards");
		expect(publisherPrompt).toContain("synthesis-brief");
		expect(publisherPrompt).toContain('"title"');
		expect(publisherPrompt).toContain('"markdown"');
		expect(publisherPrompt).toContain("JSON");
	});
});

describe("pre-show researcher", () => {
	test("buildResearchPrompt includes goal, roster (strings and objects), and optional sources", () => {
		const withoutSources = buildResearchPrompt("Evaluate custom silicon capex", ["huang", "amodei"]);
		expect(withoutSources).toContain("Session Goal: Evaluate custom silicon capex");
		expect(withoutSources).toContain("- huang");
		expect(withoutSources).toContain("- amodei");
		expect(withoutSources).not.toContain("[S1]");

		const withSources = buildResearchPrompt(
			"Evaluate custom silicon capex",
			[
				{ id: "huang", name: "Jensen Huang", role: "Chip CEO" },
				{ id: "amodei", name: "Dario Amodei" },
			],
			SAMPLE_SOURCES,
		);
		expect(withSources).toContain("- huang (Jensen Huang — Chip CEO)");
		expect(withSources).toContain("- amodei (Dario Amodei)");
		expect(withSources).toContain("[S1] memo.md (1/2)");
		expect(withSources).toContain("[S2] memo.md (2/2)");
		expect(withSources).toContain('"speakerBriefs"');
	});

	test("parseResearchDossier parses raw, fenced, and prose-wrapped JSON", () => {
		const rawJson = JSON.stringify(SAMPLE_DOSSIER);
		expect(parseResearchDossier(rawJson)).toEqual(SAMPLE_DOSSIER);

		const fenced = `Here is the dossier:\n\`\`\`json\n${rawJson}\n\`\`\`\nDone.`;
		expect(parseResearchDossier(fenced)).toEqual(SAMPLE_DOSSIER);

		const wrapped = `Preamble text ${rawJson} trailing text`;
		expect(parseResearchDossier(wrapped)).toEqual(SAMPLE_DOSSIER);
	});

	test("parseResearchDossier validates required fields and rejects malformed outputs", () => {
		expect(() => parseResearchDossier("")).toThrow(/empty/i);
		expect(() => parseResearchDossier("{not-json")).toThrow(/Malformed research dossier JSON/);
		expect(() => parseResearchDossier("[]")).toThrow(/expected a JSON object/);
		expect(() =>
			parseResearchDossier(JSON.stringify({ ...SAMPLE_DOSSIER, summary: "   " })),
		).toThrow(/summary/);
		expect(() =>
			parseResearchDossier(JSON.stringify({ ...SAMPLE_DOSSIER, keyFacts: [{ fact: "" }] })),
		).toThrow(/keyFacts\[0\]/);
		expect(() =>
			parseResearchDossier(JSON.stringify({ ...SAMPLE_DOSSIER, keyFacts: [{ fact: "ok", citation: 42 }] })),
		).toThrow(/citation/);
		expect(() =>
			parseResearchDossier(JSON.stringify({ ...SAMPLE_DOSSIER, speakerBriefs: { huang: "" } })),
		).toThrow(/speakerBriefs/);
		expect(() =>
			parseResearchDossier(JSON.stringify({ ...SAMPLE_DOSSIER, openingQuestions: [] })),
		).toThrow(/openingQuestions/);
	});

	test("formatDossierForHost formats summary, facts with normalized citations, questions, and speaker angles", () => {
		const hostText = formatDossierForHost(SAMPLE_DOSSIER);
		expect(hostText).toContain("## Pre-Show Research Dossier");
		expect(hostText).toContain("### Summary");
		expect(hostText).toContain(SAMPLE_DOSSIER.summary);
		expect(hostText).toContain("### Key Facts");
		expect(hostText).toContain("- Q4 GPU cluster utilization averaged 78% while peak inference latency rose 18%. [S1]");
		expect(hostText).toContain("- Custom silicon requires $120M upfront capex with a 22-month payback period. [S2]");
		expect(hostText).toContain("- Vendor lock-in remains a recurring strategic concern across hyperscalers.");
		expect(hostText).toContain("1. Given 78% utilization");
		expect(hostText).toContain("2. What happens to the 22-month payback model");
		expect(hostText).toContain("- **huang**:");
		expect(hostText).toContain("- **amodei**:");
	});

	test("formatSpeakerBrief returns tailored brief for present speaker and undefined for absent speaker", () => {
		const huangBrief = formatSpeakerBrief(SAMPLE_DOSSIER, "huang");
		expect(huangBrief).toBeDefined();
		expect(huangBrief).toContain("Pre-Show Speaker Brief (huang)");
		expect(huangBrief).toContain(SAMPLE_DOSSIER.speakerBriefs.huang);
		expect(huangBrief).toContain("[S1]");
		expect(huangBrief).not.toContain(SAMPLE_DOSSIER.speakerBriefs.amodei);

		expect(formatSpeakerBrief(SAMPLE_DOSSIER, "gates")).toBeUndefined();
		expect(formatSpeakerBrief(SAMPLE_DOSSIER, "   ")).toBeUndefined();
	});

	test("runPreShowResearch invokes injectable runner and parses dossier", async () => {
		let capturedPrompt = "";
		const dossier = await runPreShowResearch(
			ROOT,
			"Decide Q4 silicon roadmap",
			["huang", "amodei"],
			{
				sourceBundle: SAMPLE_SOURCES,
				runner: async (prompt) => {
					capturedPrompt = prompt;
					return `\`\`\`json\n${JSON.stringify(SAMPLE_DOSSIER)}\n\`\`\``;
				},
			},
		);

		expect(capturedPrompt).toContain("Session Goal: Decide Q4 silicon roadmap");
		expect(capturedPrompt).toContain("- huang");
		expect(capturedPrompt).toContain("[S1]");
		expect(dossier).toEqual(SAMPLE_DOSSIER);
	});
});

describe("post-show publisher", () => {
	test("buildPublishPrompt includes goal, deliverableType, transcript, optional whiteboard, and optional sources", () => {
		const prompt = buildPublishPrompt({
			goal: "Decide whether to build custom inference silicon",
			deliverableType: "decision-memo",
			transcript: SAMPLE_TRANSCRIPT,
			whiteboardMarkdown: SAMPLE_WHITEBOARD,
			sourceBundle: SAMPLE_SOURCES,
		});

		expect(prompt).toContain("Session Goal: Decide whether to build custom inference silicon");
		expect(prompt).toContain("Deliverable Type: decision-memo (decision-memo.md)");
		expect(prompt).toContain("Shared Whiteboard:");
		expect(prompt).toContain("W1: Custom silicon cuts unit inference cost by 35% at scale");
		expect(prompt).toContain("[S1] memo.md (1/2)");
		expect(prompt).toContain("Episode Transcript:");
		expect(prompt).toContain("Jensen Huang:");
	});

	test("parsePublishedDeliverable parses output and rejects invalid types or malformed JSON", () => {
		const parsed = parsePublishedDeliverable(
			'```json\n{"title":"Q4 Silicon Decision Memo","markdown":"# Q4 Silicon Decision Memo\\n\\nRecommend phased investment."}\n```',
			"decision-memo",
		);
		expect(parsed).toEqual({
			deliverableType: "decision-memo",
			filename: "decision-memo.md",
			title: "Q4 Silicon Decision Memo",
			markdown: "# Q4 Silicon Decision Memo\n\nRecommend phased investment.",
		});

		// Regression: raw JSON and outer-fenced JSON whose markdown field contains inner ```sh``` code blocks
		const mdWithFence = "# Flashcards\n\n```sh\njust studio \"Learn Agora\"\n```";
		const rawWithInnerFence = JSON.stringify({ title: "Flashcards", markdown: mdWithFence });
		expect(parsePublishedDeliverable(rawWithInnerFence, "flashcards")).toEqual({
			deliverableType: "flashcards",
			filename: "flashcards.md",
			title: "Flashcards",
			markdown: mdWithFence,
		});
		expect(parsePublishedDeliverable(`\`\`\`json\n${rawWithInnerFence}\n\`\`\``, "flashcards")).toEqual({
			deliverableType: "flashcards",
			filename: "flashcards.md",
			title: "Flashcards",
			markdown: mdWithFence,
		});

		expect(() => parsePublishedDeliverable("", "decision-memo")).toThrow(/empty/i);
		expect(() => parsePublishedDeliverable("{bad", "decision-memo")).toThrow(/Malformed published deliverable JSON/);
		expect(() =>
			parsePublishedDeliverable(JSON.stringify({ title: "", markdown: "# Hi" }), "decision-memo"),
		).toThrow(/title/);
		expect(() =>
			parsePublishedDeliverable(JSON.stringify({ title: "Hi", markdown: "   " }), "decision-memo"),
		).toThrow(/markdown/);
		expect(() =>
			parsePublishedDeliverable(
				JSON.stringify({ title: "Hi", markdown: "# Hi" }),
				"unknown-type" as DeliverableType,
			),
		).toThrow(/Unknown deliverableType/);
	});

	test("runPostShowPublisher supports all 4 deliverable types with mock runner and exact filename mapping", async () => {
		const cases: Array<{ type: DeliverableType; expectedFilename: string; title: string; markdown: string }> = [
			{
				type: "decision-memo",
				expectedFilename: "decision-memo.md",
				title: "Custom Silicon Decision Memo",
				markdown: "# Custom Silicon Decision Memo\n\n## Recommendation\n\nProceed with pilot [S2].",
			},
			{
				type: "diligence-qa",
				expectedFilename: "diligence-qa.md",
				title: "Silicon Capex Diligence Q&A",
				markdown: "# Silicon Capex Diligence Q&A\n\n### Q1: Payback period?\n22 months [S2].",
			},
			{
				type: "flashcards",
				expectedFilename: "flashcards.md",
				title: "Inference Economics Flashcards",
				markdown: "# Inference Economics Flashcards\n\n1. **Q:** What was Q4 GPU utilization?\n   **A:** 78% [S1].",
			},
			{
				type: "synthesis-brief",
				expectedFilename: "synthesis-brief.md",
				title: "Hardware vs Software Velocity Synthesis",
				markdown: "# Hardware vs Software Velocity Synthesis\n\n## Key Tensions\n\nTape-out risk vs unit economics.",
			},
		];

		for (const item of cases) {
			let capturedPrompt = "";
			const result = await runPostShowPublisher(
				ROOT,
				{
					goal: "Evaluate custom inference silicon",
					deliverableType: item.type,
					transcript: SAMPLE_TRANSCRIPT,
					whiteboardMarkdown: SAMPLE_WHITEBOARD,
					sourceBundle: SAMPLE_SOURCES,
				},
				{
					runner: async (prompt) => {
						capturedPrompt = prompt;
						return JSON.stringify({ title: item.title, markdown: item.markdown });
					},
				},
			);

			expect(capturedPrompt).toContain(`Deliverable Type: ${item.type} (${item.expectedFilename})`);
			expect(result).toEqual({
				deliverableType: item.type,
				filename: item.expectedFilename,
				title: item.title,
				markdown: item.markdown,
			});
		}
	});
});
