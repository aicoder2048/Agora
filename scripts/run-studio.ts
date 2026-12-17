#!/usr/bin/env bun
/** Agora Autonomous Studio 运行器：目标规划 → 会前研究 → 收敛驱动 RPC 录制 → 会后交付物出版。 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { FORMAT_META } from "../extensions/agora/formats.ts";
import {
	formatStudioPlanMarkdown,
	planStudioRun,
	type StudioPlan,
} from "../extensions/agora/producer.ts";
import {
	formatDossierForHost,
	formatSpeakerBrief,
	type ResearchDossier,
	runPostShowPublisher,
	runPreShowResearch,
} from "../extensions/agora/research-publish.ts";
import type { Scenario } from "../extensions/agora/scenario.ts";
import { formatSourceContext, loadSources, type SourceBundle } from "../extensions/agora/sources.ts";
import {
	BUILTIN_HOSTS,
	buildHostAppendPrompt,
	loadSpeakers,
	resolveHost,
	SPEAKERS,
} from "../extensions/agora/speakers.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MODERATOR_MODEL = "openai-codex/gpt-6.3-astra";

export interface StudioCliArgs {
	goal: string;
	planOnly: boolean;
}

export interface MaterializedStudioPaths {
	planJsonPath: string;
	planMdPath: string;
	dossierJsonPath: string;
	dossierMdPath: string;
	personasPath?: string;
	scenarioPath: string;
}

/** 解析 Studio CLI 参数：支持 `<goal>` 与 `--plan-only`。 */
export function parseStudioCliArgs(argv: string[]): StudioCliArgs {
	let planOnly = false;
	const goalParts: string[] = [];

	for (const rawArg of argv) {
		const arg = rawArg.trim();
		if (!arg) continue;
		if (arg === "--plan-only" || arg === "--plan-only=on" || arg === "--plan-only=true") {
			planOnly = true;
			continue;
		}
		if (arg === "--plan-only=off" || arg === "--plan-only=false") {
			planOnly = false;
			continue;
		}
		if (arg.startsWith("--")) {
			throw new Error(`未知参数 "${arg}"：仅支持 --plan-only`);
		}
		goalParts.push(arg);
	}

	const goal = goalParts.join(" ").trim();
	if (!goal) {
		throw new Error('缺少 Studio 目标，例如：just studio "Decide whether to open-source our core SDK"');
	}

	return { goal, planOnly };
}

/** 将 Studio 目标转换为安全的目录 slug。 */
export function slugifyStudio(goal: string): string {
	const normalized = goal
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
	const slug = normalized
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");
	return slug || "studio";
}

function buildMergedScenario(plan: StudioPlan, dossier: ResearchDossier): Scenario {
	const briefingParts: string[] = [];
	if (plan.scenario?.briefing?.trim()) {
		briefingParts.push(plan.scenario.briefing.trim());
	}
	const hostDossier = formatDossierForHost(dossier).trim();
	if (hostDossier) {
		briefingParts.push(hostDossier);
	}
	const briefing = briefingParts.join("\n\n") || dossier.summary.trim() || plan.topic;

	const objectives: Record<string, string> = {};
	const speakerIds = new Set<string>([
		...Object.keys(plan.scenario?.objectives ?? {}),
		...Object.keys(dossier.speakerBriefs),
	]);
	for (const speakerId of speakerIds) {
		const id = speakerId.trim();
		if (!id) continue;
		const planObjective = plan.scenario?.objectives?.[id]?.trim();
		const speakerBrief = formatSpeakerBrief(dossier, id)?.trim();
		const combined = [planObjective, speakerBrief].filter((part): part is string => Boolean(part)).join("\n\n");
		if (combined) {
			objectives[id] = combined;
		}
	}

	return {
		title: plan.topic,
		briefing,
		objectives,
		events: [],
	};
}

/** 将 Studio 规划与会前研报落地为目录中的配置文件（plan/dossier/personas/scenario）。 */
export async function materializeStudioConfig(
	studioDir: string,
	plan: StudioPlan,
	dossier: ResearchDossier,
): Promise<MaterializedStudioPaths> {
	await mkdir(studioDir, { recursive: true });

	const planJsonPath = join(studioDir, "plan.json");
	const planMdPath = join(studioDir, "plan.md");
	const dossierJsonPath = join(studioDir, "dossier.json");
	const dossierMdPath = join(studioDir, "dossier.md");
	const scenarioPath = join(studioDir, "scenario.json");

	await writeFile(planJsonPath, JSON.stringify(plan, null, 2) + "\n");
	await writeFile(planMdPath, formatStudioPlanMarkdown(plan) + "\n");
	await writeFile(dossierJsonPath, JSON.stringify(dossier, null, 2) + "\n");
	await writeFile(dossierMdPath, formatDossierForHost(dossier) + "\n");

	let personasPath: string | undefined;
	if (plan.inlinePersonas && Object.keys(plan.inlinePersonas).length > 0) {
		personasPath = join(studioDir, "personas.json");
		await writeFile(personasPath, JSON.stringify(plan.inlinePersonas, null, 2) + "\n");
	}

	const scenario = buildMergedScenario(plan, dossier);
	await writeFile(scenarioPath, JSON.stringify(scenario, null, 2) + "\n");

	return {
		planJsonPath,
		planMdPath,
		dossierJsonPath,
		dossierMdPath,
		...(personasPath ? { personasPath } : {}),
		scenarioPath,
	};
}

async function listEpisodeDirs(episodesRoot: string): Promise<Set<string>> {
	if (!existsSync(episodesRoot)) return new Set();
	const entries = await readdir(episodesRoot, { withFileTypes: true });
	return new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
}

async function findNewEpisodeDir(
	episodesRoot: string,
	before: Set<string>,
): Promise<string | undefined> {
	if (!existsSync(episodesRoot)) return undefined;
	const entries = await readdir(episodesRoot, { withFileTypes: true });
	const added = entries
		.filter((e) => e.isDirectory() && !before.has(e.name))
		.map((e) => join(episodesRoot, e.name));
	if (!added.length) return undefined;
	if (added.length === 1) return added[0];

	const withMtime = await Promise.all(
		added.map(async (dir) => ({ dir, mtime: (await stat(dir)).mtimeMs })),
	);
	withMtime.sort((a, b) => b.mtime - a.mtime);
	return withMtime[0]?.dir;
}

async function runStudioSessionRpc(options: {
	root: string;
	model: string;
	plan: StudioPlan;
	goal: string;
	hostAppendPrompt?: string;
	env: Record<string, string>;
}): Promise<void> {
	const formatMeta = FORMAT_META[options.plan.format];
	const clampedRounds = Math.min(options.plan.maxRounds, formatMeta.maxRounds);
	const args = [
		"--mode", "rpc",
		"--no-session",
		"--no-extensions",
		"--extension", "extensions/agora/index.ts",
		"--no-skills",
		"--no-prompt-templates",
		"--no-mcp",
		"--tools", "speak,search_source,stage_control,whiteboard,verify_claim",
		"--model", options.model,
		"--thinking", "medium",
		"--system-prompt", formatMeta.hostPrompt,
	];
	if (options.hostAppendPrompt) {
		args.push("--append-system-prompt", options.hostAppendPrompt);
	}

	const timeout = AbortSignal.timeout(SESSION_TIMEOUT_MS);
	const proc = spawn("pi", args, {
		cwd: options.root,
		stdio: ["pipe", "pipe", "pipe"],
		env: {
			...process.env,
			...options.env,
		},
		signal: timeout,
	});

	let stderr = "";
	let rpcError: string | undefined;
	let finished = false;
	proc.stderr.on("data", (chunk) => {
		stderr += chunk.toString();
	});
	proc.stdin.on("error", () => {});

	const command = `/${options.plan.format} ${clampedRounds} ${options.plan.topic}`;
	proc.stdin.write(JSON.stringify({ type: "prompt", message: command }) + "\n");

	const exited = new Promise<number | null>((done, fail) => {
		proc.on("error", fail);
		proc.on("close", done);
	});

	const read = (async () => {
		for await (const line of createInterface({ input: proc.stdout })) {
			if (!line.startsWith("{")) continue;
			let event: Record<string, unknown>;
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (event.type === "response" && event.success === false) {
				rpcError = typeof event.error === "string" ? event.error : "RPC command failed";
				proc.stdin.end();
			} else if (event.type === "agent_end") {
				finished = true;
				proc.stdin.end();
			}
		}
	})();

	let code: number | null;
	try {
		[code] = await Promise.all([exited, read]);
	} catch (error) {
		if (timeout.aborted) {
			throw new Error(`Studio session timed out after ${SESSION_TIMEOUT_MS / 60_000} minutes`);
		}
		throw error;
	}

	if (rpcError) {
		throw new Error(`Studio session RPC error: ${rpcError}`);
	}
	if (code !== 0 && !finished) {
		throw new Error(
			`Studio session failed (exit code ${code}): ${stderr.trim() || "unknown error"}`,
		);
	}
}

async function main(): Promise<void> {
	const cli = parseStudioCliArgs(process.argv.slice(2));
	const envPlanOnly = (process.env.AGORA_PLAN_ONLY?.trim() || "off").toLowerCase();
	if (envPlanOnly !== "on" && envPlanOnly !== "off") {
		throw new Error(`无效的 AGORA_PLAN_ONLY "${envPlanOnly}"：请设置 on 或 off`);
	}
	const planOnly = cli.planOnly || envPlanOnly === "on";
	const model = process.env.AGORA_MODERATOR_MODEL?.trim() || DEFAULT_MODERATOR_MODEL;
	const voice = process.env.DEBATE_VOICE?.trim() || "on";
	const sourceSpec = process.env.AGORA_SOURCE?.trim() || undefined;

	// Step 1: Optional source grounding
	let sourceBundle: SourceBundle | undefined;
	let sourceSummary: string | undefined;
	if (sourceSpec) {
		console.log(`正在加载参考资料：${sourceSpec}`);
		sourceBundle = await loadSources(sourceSpec, { cwd: ROOT });
		sourceSummary = formatSourceContext(sourceBundle);
	}

	// Step 2: Autonomous Producer planning
	console.log(`正在规划 Studio 方案：「${cli.goal}」...`);
	const plan = await planStudioRun(ROOT, cli.goal, {
		hosts: Object.keys(BUILTIN_HOSTS),
		speakers: Object.keys(SPEAKERS),
		sourceSummary,
	});

	const timestamp = new Date().toISOString().replaceAll(":", "-");
	const studioDir = resolve(ROOT, "studio", `${timestamp}-${slugifyStudio(cli.goal)}`);
	await mkdir(studioDir, { recursive: true });

	const planJsonPath = join(studioDir, "plan.json");
	const planMdPath = join(studioDir, "plan.md");
	await writeFile(planJsonPath, JSON.stringify(plan, null, 2) + "\n");
	await writeFile(planMdPath, formatStudioPlanMarkdown(plan) + "\n");

	console.log("");
	console.log(formatStudioPlanMarkdown(plan));
	console.log("");
	console.log(`Studio 方案已保存：`);
	console.log(`  - ${planMdPath}`);
	console.log(`  - ${planJsonPath}`);

	if (planOnly) {
		console.log("已启用 plan-only 模式，审阅方案后可运行 `just studio` 开始执行。");
		return;
	}

	// Step 3: Pre-show research & config materialization
	const participants = plan.guest ? [plan.guest] : (plan.cast ?? []);
	console.log(`\n正在生成会前研报（参与者：${participants.join(", ")}）...`);
	const dossier = await runPreShowResearch(ROOT, cli.goal, participants, { sourceBundle });
	const materialized = await materializeStudioConfig(studioDir, plan, dossier);
	console.log(`会前研报已保存：${materialized.dossierMdPath}`);

	// Step 4: Spawn headless Pi RPC session with convergence mode enabled
	const studioSpeakers = materialized.personasPath ? loadSpeakers(materialized.personasPath) : SPEAKERS;
	const host = resolveHost(plan.host, studioSpeakers);
	const hostAppendPrompt = buildHostAppendPrompt(ROOT, host);

	const rpcEnv: Record<string, string> = {
		AGORA_FORMAT: plan.format,
		AGORA_HOST: plan.host,
		AGORA_SCENARIO: materialized.scenarioPath,
		AGORA_RECORD: "on",
		AGORA_GOAL: cli.goal,
		AGORA_EXIT_CRITERIA: JSON.stringify(plan.exitCriteria),
		AGORA_CONVERGENCE: "on",
		DEBATE_VOICE: voice,
	};
	if (plan.guest) {
		rpcEnv.AGORA_GUEST = plan.guest;
	} else if (plan.cast) {
		rpcEnv.AGORA_CAST = plan.cast.join(",");
		if (plan.cast.length > 6) {
			rpcEnv.AGORA_MAX_CAST = String(plan.cast.length);
		}
	}
	if (materialized.personasPath) {
		rpcEnv.AGORA_PERSONAS = materialized.personasPath;
	}
	if (sourceSpec) {
		rpcEnv.AGORA_SOURCE = sourceSpec;
	}
	if (plan.learnConfig) {
		rpcEnv.AGORA_LEVEL = plan.learnConfig.level;
		rpcEnv.AGORA_DURATION = String(plan.learnConfig.duration);
		rpcEnv.AGORA_STYLE = plan.learnConfig.style;
		if (plan.learnConfig.background) {
			rpcEnv.AGORA_BACKGROUND = plan.learnConfig.background;
		}
	}

	const episodesRoot = resolve(ROOT, "episodes");
	const beforeDirs = await listEpisodeDirs(episodesRoot);

	console.log(
		`\n正在录制 Studio 节目（格式：${plan.format}，主持人：${host.name}，最多 ${plan.maxRounds} 轮，已开启目标收敛评估）...`,
	);
	await runStudioSessionRpc({
		root: ROOT,
		model,
		plan,
		goal: cli.goal,
		hostAppendPrompt,
		env: rpcEnv,
	});

	// Step 5: Locate new episode transcript and publish deliverable
	const episodeDir = await findNewEpisodeDir(episodesRoot, beforeDirs);
	if (!episodeDir) {
		throw new Error(`未在 ${episodesRoot} 中找到新生成的节目目录`);
	}
	const transcriptPath = join(episodeDir, "transcript.md");
	if (!existsSync(transcriptPath)) {
		throw new Error(`节目目录缺少文字稿：${transcriptPath}`);
	}
	const transcript = await readFile(transcriptPath, "utf8");

	console.log(`\n正在生成会后交付物（${plan.deliverableType}）...`);
	const deliverable = await runPostShowPublisher(ROOT, {
		goal: cli.goal,
		deliverableType: plan.deliverableType,
		transcript,
		sourceBundle,
	});

	const deliverableText = deliverable.markdown.endsWith("\n")
		? deliverable.markdown
		: deliverable.markdown + "\n";
	const studioDeliverablePath = join(studioDir, deliverable.filename);
	const episodeDeliverablePath = join(episodeDir, deliverable.filename);
	await writeFile(studioDeliverablePath, deliverableText);
	await writeFile(episodeDeliverablePath, deliverableText);

	console.log(`\nStudio 节目与交付物已全部生成完成！`);
	console.log(`  - Studio 目录：${studioDir}`);
	console.log(`  - 节目目录：  ${episodeDir}`);
	console.log(`  - 交付物：    ${studioDeliverablePath}`);
	console.log(`  - 节目副本：  ${episodeDeliverablePath}`);
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
