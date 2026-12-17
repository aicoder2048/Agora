import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StudioPlan } from "../extensions/agora/producer.ts";
import type { ResearchDossier } from "../extensions/agora/research-publish.ts";
import { loadScenario } from "../extensions/agora/scenario.ts";
import { loadSpeakers } from "../extensions/agora/speakers.ts";
import {
	materializeStudioConfig,
	parseStudioCliArgs,
	slugifyStudio,
	parseMaxRoundsCap,
	parseStudioHost,
	loadReviewedPlan,
} from "../scripts/run-studio.ts";

test("parseStudioCliArgs parses goal and --plan-only flag in any position", () => {
	expect(parseStudioCliArgs(["Decide whether to open-source our SDK"])).toEqual({
		goal: "Decide whether to open-source our SDK",
		planOnly: false,
	});

	expect(parseStudioCliArgs(["--plan-only", "Evaluate Series A term sheet"])).toEqual({
		goal: "Evaluate Series A term sheet",
		planOnly: true,
	});

	expect(parseStudioCliArgs(["Evaluate", "Series", "A", "--plan-only"])).toEqual({
		goal: "Evaluate Series A",
		planOnly: true,
	});

	expect(parseStudioCliArgs(["--plan-only=off", "Explore transformer scaling"])).toEqual({
		goal: "Explore transformer scaling",
		planOnly: false,
	});

	expect(() => parseStudioCliArgs([])).toThrow("缺少 Studio 目标");
	expect(() => parseStudioCliArgs(["--plan-only"])).toThrow("缺少 Studio 目标");
	expect(() => parseStudioCliArgs(["--unknown", "goal"])).toThrow("未知参数");
});

test("slugifyStudio produces safe, bounded slugs with fallback", () => {
	expect(slugifyStudio("Decide whether to open-source our SDK?")).toBe(
		"decide-whether-to-open-source-our-sdk",
	);
	expect(slugifyStudio("  AI 基础设施 2026 战略决策!  ")).toBe("ai-基础设施-2026-战略决策");
	expect(slugifyStudio("!!! --- ???")).toBe("studio");
	expect(slugifyStudio("a".repeat(120)).length).toBeLessThanOrEqual(64);
});

test("materializeStudioConfig writes plan, dossier, personas, and loadable merged scenario", async () => {
	const studioDir = await mkdtemp(join(tmpdir(), "agora-studio-int-"));
	try {
		const plan: StudioPlan = {
			format: "boardroom",
			host: "sorkin",
			cast: ["huang", "nadella", "cfo_custom"],
			inlinePersonas: {
				cfo_custom: {
					name: "Elena Vance",
					icon: "💼",
					rgb: [120, 180, 220],
					promptText: "You are a disciplined Fortune 500 CFO focused on gross margin and payback.",
				},
			},
			topic: "Should we double GPU capex in FY27?",
			maxRounds: 4,
			exitCriteria: [
				"Quantify 3-year ROI and payback window",
				"Identify top two supply-chain or power risks",
				"Record a clear approve/defer vote from each executive",
			],
			deliverableType: "decision-memo",
			scenario: {
				briefing: "Board meeting ahead of Q4 capital allocation lock.",
				objectives: {
					huang: "Push for aggressive cluster expansion to lock in supply.",
				},
			},
		};

		const dossier: ResearchDossier = {
			summary: "Power availability and inference utilization are the primary constraints on FY27 capex.",
			keyFacts: [
				{ fact: "Inference utilization averaged 68% last quarter.", citation: "S1" },
				{ fact: "Substation lead times are now 18-24 months." },
			],
			speakerBriefs: {
				huang: "Highlight rack-scale TCO improvements on next-gen systems.",
				nadella: "Press on enterprise demand durability and cloud utilization.",
			},
			openingQuestions: [
				"What utilization threshold justifies doubling capex?",
				"How should we phase commitments against power delivery?",
			],
		};

		const paths = await materializeStudioConfig(studioDir, plan, dossier);

		expect(existsSync(paths.planJsonPath)).toBe(true);
		expect(existsSync(paths.planMdPath)).toBe(true);
		expect(existsSync(paths.dossierJsonPath)).toBe(true);
		expect(existsSync(paths.dossierMdPath)).toBe(true);
		expect(paths.personasPath).toBeDefined();
		expect(existsSync(paths.personasPath!)).toBe(true);
		expect(existsSync(paths.scenarioPath)).toBe(true);

		const savedPlan = JSON.parse(await readFile(paths.planJsonPath, "utf8")) as StudioPlan;
		expect(savedPlan.topic).toBe(plan.topic);
		expect(savedPlan.exitCriteria).toEqual(plan.exitCriteria);

		const planMd = await readFile(paths.planMdPath, "utf8");
		expect(planMd).toContain("# Agora Studio Plan · Should we double GPU capex in FY27?");
		expect(planMd).toContain("`decision-memo`");

		const dossierMd = await readFile(paths.dossierMdPath, "utf8");
		expect(dossierMd).toContain("## Pre-Show Research Dossier");
		expect(dossierMd).toContain("Inference utilization averaged 68% last quarter. [S1]");

		// Personas file loads cleanly through loadSpeakers
		const speakers = loadSpeakers(paths.personasPath);
		expect(speakers.cfo_custom.name).toBe("Elena Vance");
		expect(speakers.cfo_custom.promptText).toContain("Fortune 500 CFO");

		// Scenario file loads cleanly through loadScenario and merges briefing + objectives
		const scenario = await loadScenario(paths.scenarioPath);
		expect(scenario.title).toBe(plan.topic);
		expect(scenario.briefing).toContain("Board meeting ahead of Q4 capital allocation lock.");
		expect(scenario.briefing).toContain("Pre-Show Research Dossier");
		expect(scenario.objectives.huang).toContain("Push for aggressive cluster expansion");
		expect(scenario.objectives.huang).toContain("Highlight rack-scale TCO improvements");
		expect(scenario.objectives.nadella).toContain("Press on enterprise demand durability");
		expect(scenario.events).toEqual([]);
	} finally {
		await rm(studioDir, { recursive: true, force: true });
	}
});

test("materializeStudioConfig omits personas.json when inlinePersonas is absent", async () => {
	const studioDir = await mkdtemp(join(tmpdir(), "agora-studio-nopersona-"));
	try {
		const plan: StudioPlan = {
			format: "learn",
			host: "dwarkesh",
			guest: "hassabis",
			topic: "Reinforcement learning from first principles",
			maxRounds: 6,
			exitCriteria: ["Explain Bellman optimality", "Contrast model-free and model-based RL"],
			deliverableType: "flashcards",
		};
		const dossier: ResearchDossier = {
			summary: "Focus on core RL intuitions before scaling to AlphaZero.",
			keyFacts: [],
			speakerBriefs: {
				hassabis: "Use concrete game-playing examples to ground planning vs. value estimation.",
			},
			openingQuestions: ["Why does delayed reward make RL fundamentally harder than supervised learning?"],
		};

		const paths = await materializeStudioConfig(studioDir, plan, dossier);
		expect(paths.personasPath).toBeUndefined();
		expect(existsSync(join(studioDir, "personas.json"))).toBe(false);

		const scenario = await loadScenario(paths.scenarioPath);
		expect(scenario.objectives.hassabis).toContain("game-playing examples");
	} finally {
		await rm(studioDir, { recursive: true, force: true });
	}
});

test("bun build compiles scripts/run-studio.ts and extensions/agora/index.ts cleanly", async () => {
	const outdir = await mkdtemp(join(tmpdir(), "agora-studio-build-"));
	const root = new URL("..", import.meta.url).pathname;
	try {
		const studioBuild = Bun.spawnSync(
			[
				process.execPath,
				"build",
				"--target=bun",
				"--no-bundle",
				"--outdir",
				outdir,
				"scripts/run-studio.ts",
			],
			{ cwd: root },
		);
		expect(studioBuild.exitCode).toBe(0);

		const indexBuild = Bun.spawnSync(
			[
				process.execPath,
				"build",
				"--target=bun",
				"--external=@earendil-works/*",
				"--external=typebox",
				"--no-bundle",
				"--outdir",
				outdir,
				"extensions/agora/index.ts",
			],
			{ cwd: root },
		);
		expect(indexBuild.exitCode).toBe(0);
	} finally {
		await rm(outdir, { recursive: true, force: true });
	}
});

test("studio host: empty lets the producer choose, a known ID locks it, an unknown ID fails fast", () => {
	expect(parseStudioHost(undefined)).toBeUndefined();
	expect(parseStudioHost("  ")).toBeUndefined();
	expect(parseStudioHost("fridman")).toBe("fridman");
	expect(() => parseStudioHost("nobody-here")).toThrow();
});

test("studio max_rounds: empty means no cap, 1..12 accepted, anything else rejected", () => {
	expect(parseMaxRoundsCap("")).toBeUndefined();
	expect(parseMaxRoundsCap("4")).toBe(4);
	expect(() => parseMaxRoundsCap("0")).toThrow(/max_rounds/);
	expect(() => parseMaxRoundsCap("13")).toThrow(/max_rounds/);
	expect(() => parseMaxRoundsCap("2.5")).toThrow(/max_rounds/);
});

test("parseStudioCliArgs --run takes a plan directory and needs no goal", () => {
	expect(parseStudioCliArgs(["--run", "studio/2026-x-goal"])).toEqual({
		goal: "",
		planOnly: false,
		runDir: "studio/2026-x-goal",
	});
	expect(() => parseStudioCliArgs(["--run"])).toThrow("--run");
	expect(() => parseStudioCliArgs(["--run", "studio/a", "--plan-only"])).toThrow("--plan-only");
});

const REVIEWED_PLAN: StudioPlan = {
	format: "learn",
	host: "dwarkesh",
	guest: "amodei",
	topic: "Agentic engineering from first principles",
	maxRounds: 4,
	exitCriteria: ["Explain prompt vs context engineering"],
	deliverableType: "flashcards",
};

test("loadReviewedPlan reads plan.json plus the saved goal and source", async () => {
	const dir = await mkdtemp(join(tmpdir(), "studio-run-"));
	try {
		await writeFile(join(dir, "plan.json"), JSON.stringify(REVIEWED_PLAN));
		await writeFile(join(dir, "request.json"), JSON.stringify({ goal: "Teach me agentic engineering", source: "README.md" }));
		const loaded = await loadReviewedPlan(dir);
		expect(loaded.plan.host).toBe("dwarkesh");
		expect(loaded.plan.maxRounds).toBe(4);
		expect(loaded.goal).toBe("Teach me agentic engineering");
		expect(loaded.source).toBe("README.md");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("loadReviewedPlan falls back to the plan topic for older plans without request.json", async () => {
	const dir = await mkdtemp(join(tmpdir(), "studio-run-"));
	try {
		await writeFile(join(dir, "plan.json"), JSON.stringify(REVIEWED_PLAN));
		const loaded = await loadReviewedPlan(dir);
		expect(loaded.goal).toBe("Agentic engineering from first principles");
		expect(loaded.source).toBeUndefined();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("loadReviewedPlan rejects a missing or edited-into-invalid plan", async () => {
	const dir = await mkdtemp(join(tmpdir(), "studio-run-"));
	try {
		await expect(loadReviewedPlan(dir)).rejects.toThrow("plan.json");
		await writeFile(join(dir, "plan.json"), JSON.stringify({ ...REVIEWED_PLAN, guest: "nobody-here" }));
		await expect(loadReviewedPlan(dir)).rejects.toThrow("nobody-here");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
