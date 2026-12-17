#!/usr/bin/env bun
/** Agora Autonomous Studio 运行器：目标规划 → 会前研究 → 收敛驱动 RPC 录制 → 会后交付物出版。 */
import { formatRpcNotice, missingAudioWarning } from "../extensions/agora/rpc-notice.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { FORMAT_META } from "../extensions/agora/formats.ts";
import {
	formatStudioPlanMarkdown,
	parseStudioPlan,
	planStudioRun,
	SINGLE_GUEST_MAX_ROUNDS,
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
	parseHostId,
	resolveHost,
	SPEAKERS,
} from "../extensions/agora/speakers.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 包含本地 qwen 语音合成的时间：长节目合成要比录制慢得多。
const SESSION_TIMEOUT_MS = 90 * 60_000;
const DEFAULT_MODERATOR_MODEL = "openai-codex/gpt-6.3-astra";

export interface StudioCliArgs {
	goal: string;
	planOnly: boolean;
	/** 执行已审阅的方案目录（studio-run），跳过规划。 */
	runDir?: string;
}

/** 规划时连同方案一起保存的原始请求，供 studio-run 复用。 */
export interface StudioRequest {
	goal: string;
	source?: string;
}

export interface MaterializedStudioPaths {
	planJsonPath: string;
	planMdPath: string;
	dossierJsonPath: string;
	dossierMdPath: string;
	personasPath?: string;
	scenarioPath: string;
}

/** 解析 Studio CLI 参数：支持 `<goal>`、`--plan-only` 与 `--run <方案目录>`。 */
export function parseStudioCliArgs(argv: string[]): StudioCliArgs {
	let planOnly = false;
	const goalParts: string[] = [];

	let runDir: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i].trim();
		if (!arg) continue;
		if (arg === "--run") {
			const dir = argv[i + 1]?.trim();
			if (!dir || dir.startsWith("--")) {
				throw new Error("--run 需要一个方案目录，例如：just studio-run studio/2026-...-my-goal");
			}
			runDir = dir;
			i++;
			continue;
		}
		if (arg === "--plan-only" || arg === "--plan-only=on" || arg === "--plan-only=true") {
			planOnly = true;
			continue;
		}
		if (arg === "--plan-only=off" || arg === "--plan-only=false") {
			planOnly = false;
			continue;
		}
		if (arg.startsWith("--")) {
			throw new Error(`未知参数 "${arg}"：仅支持 --plan-only 和 --run <方案目录>`);
		}
		goalParts.push(arg);
	}

	const goal = goalParts.join(" ").trim();
	if (runDir) {
		if (planOnly) throw new Error("--run 执行已有方案，不能同时加 --plan-only");
		return { goal, planOnly, runDir };
	}
	if (!goal) {
		throw new Error('缺少 Studio 目标，例如：just studio "Decide whether to open-source our core SDK"');
	}

	return { goal, planOnly };
}

/** 读取已审阅的方案目录：重新校验 plan.json（可能被手工改过），并取回规划时的目标和资料。 */
export async function loadReviewedPlan(dir: string): Promise<{ plan: StudioPlan; goal: string; source?: string }> {
	const planPath = join(dir, "plan.json");
	if (!existsSync(planPath)) {
		throw new Error(`方案目录里没有 plan.json：${planPath}`);
	}
	const raw = await readFile(planPath, "utf8");
	const plan = parseStudioPlan(raw, "", {
		validHosts: Object.keys(BUILTIN_HOSTS),
		validSpeakers: Object.keys(SPEAKERS),
	});
	const requestPath = join(dir, "request.json");
	let request: Partial<StudioRequest> = {};
	if (existsSync(requestPath)) {
		request = JSON.parse(await readFile(requestPath, "utf8")) as Partial<StudioRequest>;
	}
	const goal = request.goal?.trim() || plan.topic;
	const source = request.source?.trim() || undefined;
	return { plan, goal, source };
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
			// 节目收尾后由扩展让 pi 退出（见 nudge.ts planSettle）。
			AGORA_HEADLESS: "on",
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
			const notice = formatRpcNotice(event);
			if (notice) console.log(notice);
			if (event.type === "response" && event.success === false) {
				rpcError = typeof event.error === "string" ? event.error : "RPC command failed";
				proc.stdin.end();
			} else if (event.type === "agent_end") {
				// 不在这里关 stdin：pi 会立刻关机，打断收尾（语音合成、学习笔记、提醒主持人）。
				// 扩展（AGORA_HEADLESS=on）收尾完成后自己让 pi 退出。
				finished = true;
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

/** 留空时由制片人选主持人；填了就锁定（未知 ID 直接报错）。 */
export function parseStudioHost(raw: string | undefined): string | undefined {
	const value = raw?.trim();
	if (!value) return undefined;
	return parseHostId(value, SPEAKERS);
}

/** 留空时不限；填了必须是 1..SINGLE_GUEST_MAX_ROUNDS 的整数。 */
export function parseMaxRoundsCap(raw: string | undefined): number | undefined {
	const value = raw?.trim();
	if (!value) return undefined;
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1 || n > SINGLE_GUEST_MAX_ROUNDS) {
		throw new Error(`无效的 max_rounds "${value}"：请填 1–${SINGLE_GUEST_MAX_ROUNDS} 的整数，或留空`);
	}
	return n;
}

async function main(): Promise<void> {
	const cli = parseStudioCliArgs(process.argv.slice(2));
	const model = process.env.AGORA_MODERATOR_MODEL?.trim() || DEFAULT_MODERATOR_MODEL;
	const voice = process.env.AGORA_VOICE?.trim() || "on";
	const envSource = process.env.AGORA_SOURCE?.trim() || undefined;

	if (cli.runDir) {
		const studioDir = resolve(ROOT, cli.runDir);
		const reviewed = await loadReviewedPlan(studioDir);
		const sourceSpec = envSource ?? reviewed.source;
		console.log(`正在执行已审阅的方案：${studioDir}`);
		console.log(formatStudioPlanMarkdown(reviewed.plan));
		const sourceBundle = sourceSpec ? await loadStudioSources(sourceSpec) : undefined;
		await executeStudioPlan({ plan: reviewed.plan, goal: reviewed.goal, studioDir, sourceSpec, sourceBundle, model, voice });
		return;
	}

	const envPlanOnly = (process.env.AGORA_PLAN_ONLY?.trim() || "off").toLowerCase();
	if (envPlanOnly !== "on" && envPlanOnly !== "off") {
		throw new Error(`无效的 AGORA_PLAN_ONLY "${envPlanOnly}"：请设置 on 或 off`);
	}
	const planOnly = cli.planOnly || envPlanOnly === "on";
	const sourceSpec = envSource;
	const fixedHost = parseStudioHost(process.env.AGORA_HOST);
	const maxRoundsCap = parseMaxRoundsCap(process.env.AGORA_MAX_ROUNDS);

	// Step 1: Optional source grounding
	const sourceBundle = sourceSpec ? await loadStudioSources(sourceSpec) : undefined;
	const sourceSummary = sourceBundle ? formatSourceContext(sourceBundle) : undefined;

	// Step 2: Autonomous Producer planning
	console.log(`正在规划 Studio 方案：「${cli.goal}」...`);
	const plan = await planStudioRun(ROOT, cli.goal, {
		hosts: Object.keys(BUILTIN_HOSTS),
		speakers: Object.keys(SPEAKERS),
		sourceSummary,
		fixedHost,
		maxRoundsCap,
	});

	const timestamp = new Date().toISOString().replaceAll(":", "-");
	const studioDir = resolve(ROOT, "studio", `${timestamp}-${slugifyStudio(cli.goal)}`);
	await mkdir(studioDir, { recursive: true });

	const planJsonPath = join(studioDir, "plan.json");
	const planMdPath = join(studioDir, "plan.md");
	const request: StudioRequest = sourceSpec ? { goal: cli.goal, source: sourceSpec } : { goal: cli.goal };
	await writeFile(planJsonPath, JSON.stringify(plan, null, 2) + "\n");
	await writeFile(planMdPath, formatStudioPlanMarkdown(plan) + "\n");
	await writeFile(join(studioDir, "request.json"), JSON.stringify(request, null, 2) + "\n");

	console.log("");
	console.log(formatStudioPlanMarkdown(plan));
	console.log("");
	console.log(`Studio 方案已保存：`);
	console.log(`  - ${planMdPath}`);
	console.log(`  - ${planJsonPath}`);

	if (planOnly) {
		const relDir = relative(ROOT, studioDir);
		console.log(`已启用 plan-only 模式。审阅（或手工修改 plan.json）后，运行下面的命令执行这份方案：`);
		console.log(`  just studio-run ${relDir}`);
		console.log("注意：`just studio` 会重新规划，得到的是一份新方案。");
		return;
	}

	await executeStudioPlan({ plan, goal: cli.goal, studioDir, sourceSpec, sourceBundle, model, voice });
}

async function loadStudioSources(sourceSpec: string): Promise<SourceBundle> {
	console.log(`正在加载参考资料：${sourceSpec}`);
	return loadSources(sourceSpec, { cwd: ROOT });
}

/** 第 3–5 步：会前研究 → 收敛驱动录制 → 会后出版。规划和 studio-run 共用。 */
async function executeStudioPlan(options: {
	plan: StudioPlan;
	goal: string;
	studioDir: string;
	sourceSpec?: string;
	sourceBundle?: SourceBundle;
	model: string;
	voice: string;
}): Promise<void> {
	const { plan, studioDir, sourceSpec, sourceBundle, model, voice } = options;
	const cli = { goal: options.goal };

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
		AGORA_VOICE: voice,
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
	const audioWarning = missingAudioWarning(voice, episodeDir);
	if (audioWarning) console.warn(audioWarning);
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
