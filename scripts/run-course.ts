#!/usr/bin/env bun
/** Agora 多集播客课程运行器：规划 N 集课程大纲并依次生成连贯剧集。 */
import { formatRpcNotice, missingAudioWarning } from "../extensions/agora/rpc-notice.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
	buildPriorContext,
	type CompletedEpisodeRecap,
	type CourseEpisodeSpec,
	type CourseSyllabus,
	type EpisodeProgressRecord,
	extractCompletedRecaps,
	formatSyllabusMarkdown,
	getRemainingEpisodeNumbers,
	initCourseProgress,
	normalizeCourseProgress,
	parseCourseArgs,
	planCourse,
	slugifyCourse,
	updateEpisodeProgress,
} from "../extensions/agora/course.ts";
import {
	assertHostNotInParticipants,
	buildHostAppendPrompt,
	loadSpeakers,
	resolveHost,
	type SpeakerConfig,
} from "../extensions/agora/speakers.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// 包含本地 qwen 语音合成的时间：长节目合成要比录制慢得多。
const EPISODE_TIMEOUT_MS = 90 * 60_000;
const DEFAULT_MODERATOR_MODEL = "openai-codex/gpt-6.3-astra";

function durationToTurns(rawDuration: string | undefined): number {
	const value = (rawDuration ?? "30").trim();
	if (value === "10") return 4;
	if (value === "30") return 8;
	if (value === "60") return 12;
	const parsed = Number(value);
	if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 20) return parsed;
	return 8;
}

export function resolveEpisodeGuest(
	fixedGuest: string | undefined,
	episode: CourseEpisodeSpec,
	speakers: Record<string, SpeakerConfig>,
	hostId = "sorkin",
): string {
	const explicit = fixedGuest?.trim();
	if (explicit && explicit.toLowerCase() !== "auto") {
		if (!Object.hasOwn(speakers, explicit)) {
			throw new Error(`未知嘉宾 "${explicit}"，可选：${Object.keys(speakers).join(", ")}`);
		}
		assertHostNotInParticipants(hostId, [explicit]);
		return explicit;
	}
	const suggested = episode.suggestedGuest?.trim();
	if (suggested && Object.hasOwn(speakers, suggested) && (hostId === "sorkin" || suggested !== hostId)) {
		return suggested;
	}
	if (Object.hasOwn(speakers, "huang") && hostId !== "huang") {
		return "huang";
	}
	const fallback = Object.keys(speakers).find((id) => id !== hostId);
	if (!fallback) {
		throw new Error(`主持人 "${hostId}" 不能同时作为参与者/嘉宾，请更换 host 或增加可用嘉宾`);
	}
	return fallback;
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

function toPosixRelPath(fromDir: string, targetPath: string): string {
	return relative(fromDir, targetPath).replaceAll("\\", "/");
}

function collectEpisodeArtifacts(
	courseDir: string,
	episodeDir: string | undefined,
): Pick<CompletedEpisodeRecap, "transcriptPath" | "mp3Path" | "notesPath" | "quizPath"> {
	if (!episodeDir) return {};
	const pick = (filename: string): string | undefined => {
		const full = join(episodeDir, filename);
		return existsSync(full) ? toPosixRelPath(courseDir, full) : undefined;
	};
	return {
		transcriptPath: pick("transcript.md"),
		mp3Path: pick("episode.mp3"),
		notesPath: pick("study-notes.md"),
		quizPath: pick("quiz.md"),
	};
}

async function runLearnEpisodeRpc(options: {
	root: string;
	model: string;
	guest: string;
	turns: number;
	episode: CourseEpisodeSpec;
	priorContext: string;
	hostAppendPrompt?: string;
	env: Record<string, string>;
}): Promise<void> {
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
		"--system-prompt", "prompts/learn-host.md",
	];
	if (options.hostAppendPrompt) {
		args.push("--append-system-prompt", options.hostAppendPrompt);
	}

	const timeout = AbortSignal.timeout(EPISODE_TIMEOUT_MS);
	const proc = spawn("pi", args, {
		cwd: options.root,
		stdio: ["pipe", "pipe", "pipe"],
		env: {
			...process.env,
			...options.env,
			// 节目收尾后由扩展让 pi 退出（见 nudge.ts planSettle）。
			AGORA_HEADLESS: "on",
			AGORA_FORMAT: "learn",
			AGORA_GUEST: options.guest,
			AGORA_PRIOR_CONTEXT: options.priorContext,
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

	const command = `/learn ${options.turns} ${options.episode.title}`;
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
			throw new Error(`Episode ${options.episode.number} timed out after ${EPISODE_TIMEOUT_MS / 60_000} minutes`);
		}
		throw error;
	}

	if (rpcError) {
		throw new Error(`Episode ${options.episode.number} RPC error: ${rpcError}`);
	}
	if (code !== 0 && !finished) {
		throw new Error(
			`Episode ${options.episode.number} failed (exit code ${code}): ${stderr.trim() || "unknown error"}`,
		);
	}
}

export type CourseCliArgs =
	| { mode: "new"; topic: string; count: number }
	| { mode: "resume"; courseDir: string };

export interface CourseRunConfig {
	host?: string;
	guest?: string;
	level?: string;
	duration?: string;
	style?: string;
	background?: string;
	source?: string;
}

export interface CourseStateFile {
	syllabus: CourseSyllabus;
	completed: CompletedEpisodeRecap[];
	progress: EpisodeProgressRecord[];
	config?: CourseRunConfig;
}

export function parseCourseCliArgs(argv: string[]): CourseCliArgs {
	const resumeIdx = argv.findIndex((arg) => arg === "--resume" || arg.startsWith("--resume="));
	if (resumeIdx !== -1) {
		const token = argv[resumeIdx]!;
		const rawDir = token.startsWith("--resume=")
			? token.slice("--resume=".length).trim()
			: (argv[resumeIdx + 1] ?? "").trim();
		if (!rawDir || rawDir.startsWith("--")) {
			throw new Error("缺少课程目录：请使用 --resume <course-dir>");
		}
		return { mode: "resume", courseDir: rawDir };
	}

	const { topic, count } = parseCourseArgs(argv[0] ?? "", argv[1]);
	return { mode: "new", topic, count };
}

function resolveCourseDirPath(rawDir: string, root: string): string {
	const fromCwd = resolve(rawDir);
	if (existsSync(fromCwd)) return fromCwd;
	const fromRoot = resolve(root, rawDir);
	if (existsSync(fromRoot)) return fromRoot;
	return fromCwd;
}

export async function loadCourseState(courseDir: string): Promise<CourseStateFile> {
	const statePath = join(courseDir, "course.json");
	if (!existsSync(statePath)) {
		throw new Error(`找不到课程状态文件：${statePath}`);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(statePath, "utf8"));
	} catch (error) {
		throw new Error(
			`无法解析课程状态文件 ${statePath}：${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`无效的课程状态文件：${statePath}`);
	}
	const raw = parsed as Record<string, unknown>;
	const syllabus = raw.syllabus as CourseSyllabus | undefined;
	if (!syllabus || !Array.isArray(syllabus.episodes) || syllabus.episodes.length === 0) {
		throw new Error(`课程状态文件缺少有效的 syllabus.episodes：${statePath}`);
	}

	const rawCompleted = Array.isArray(raw.completed) ? (raw.completed as CompletedEpisodeRecap[]) : [];
	const rawProgress = Array.isArray(raw.progress) ? (raw.progress as EpisodeProgressRecord[]) : undefined;
	const progress = normalizeCourseProgress(syllabus, rawProgress, rawCompleted);
	const completed = extractCompletedRecaps(progress, syllabus);
	const config =
		raw.config && typeof raw.config === "object" && !Array.isArray(raw.config)
			? (raw.config as CourseRunConfig)
			: undefined;

	return { syllabus, completed, progress, ...(config ? { config } : {}) };
}

export async function saveCourseState(
	courseDir: string,
	syllabus: CourseSyllabus,
	progress: EpisodeProgressRecord[],
	config?: CourseRunConfig,
): Promise<CompletedEpisodeRecap[]> {
	const completed = extractCompletedRecaps(progress, syllabus);
	const payload: CourseStateFile = {
		syllabus,
		completed,
		progress,
		...(config ? { config } : {}),
	};
	await writeFile(
		join(courseDir, "course.json"),
		JSON.stringify(payload, null, 2) + "\n",
	);
	await writeFile(
		join(courseDir, "syllabus.md"),
		formatSyllabusMarkdown(syllabus, completed, progress) + "\n",
	);
	return completed;
}

async function main(): Promise<void> {
	const cli = parseCourseCliArgs(process.argv.slice(2));

	const envFixedGuest = process.env.AGORA_GUEST?.trim();
	const envLevel = process.env.AGORA_LEVEL?.trim();
	const envDuration = process.env.AGORA_DURATION?.trim();
	const envStyle = process.env.AGORA_STYLE?.trim();
	const envBackground = process.env.AGORA_BACKGROUND?.trim() || undefined;
	const envSourceSpec = process.env.AGORA_SOURCE?.trim() || undefined;
	const record = process.env.AGORA_RECORD?.trim() || "on";
	const voice = process.env.AGORA_VOICE?.trim() || "on";
	const planOnly = (process.env.AGORA_PLAN_ONLY?.trim() || "off").toLowerCase();
	const model = process.env.AGORA_MODERATOR_MODEL?.trim() || DEFAULT_MODERATOR_MODEL;

	if (planOnly !== "on" && planOnly !== "off") {
		throw new Error(`无效的 AGORA_PLAN_ONLY "${planOnly}"：请设置 on 或 off`);
	}

	const speakers = loadSpeakers();

	let courseDir: string;
	let syllabus: CourseSyllabus;
	let progress: EpisodeProgressRecord[];
	let completed: CompletedEpisodeRecap[];
	let fixedGuest: string | undefined;
	let level: string;
	let duration: string;
	let style: string;
	let background: string | undefined;
	let sourceSpec: string | undefined;
	let hostIdInput: string | undefined;

	if (cli.mode === "resume") {
		courseDir = resolveCourseDirPath(cli.courseDir, ROOT);
		const loaded = await loadCourseState(courseDir);
		syllabus = loaded.syllabus;
		progress = loaded.progress;
		completed = loaded.completed;

		hostIdInput = process.env.AGORA_HOST?.trim() || loaded.config?.host;
		fixedGuest = envFixedGuest || loaded.config?.guest;
		level = envLevel || loaded.config?.level || syllabus.level || "intermediate";
		duration = envDuration || loaded.config?.duration || "30";
		style = envStyle || loaded.config?.style || syllabus.style || "socratic";
		background = envBackground || loaded.config?.background;
		sourceSpec = envSourceSpec || loaded.config?.source;
	} else {
		hostIdInput = process.env.AGORA_HOST?.trim();
		fixedGuest = envFixedGuest;
		level = envLevel || "intermediate";
		duration = envDuration || "30";
		style = envStyle || "socratic";
		background = envBackground;
		sourceSpec = envSourceSpec;

		// Step 1: Optional source grounding
		let sourceContext: string | undefined;
		if (sourceSpec) {
			console.log(`正在加载参考资料：${sourceSpec}`);
			const sourcesMod = await import("../extensions/agora/sources.ts");
			const bundle = await sourcesMod.loadSources(sourceSpec, { cwd: ROOT });
			sourceContext = sourcesMod.formatSourceContext(bundle);
		}

		// Step 2: Plan course syllabus
		const host = resolveHost(hostIdInput, speakers);
		if (fixedGuest && fixedGuest.toLowerCase() !== "auto") {
			if (!Object.hasOwn(speakers, fixedGuest)) {
				throw new Error(`未知嘉宾 "${fixedGuest}"，可选：${Object.keys(speakers).join(", ")}`);
			}
			assertHostNotInParticipants(host.id, [fixedGuest]);
		}
		const availableGuests = Object.entries(speakers)
			.filter(([id]) => host.id === "sorkin" || id !== host.id)
			.map(([id, cfg]) => ({
				id,
				name: cfg.name,
			}));

		console.log(`正在规划 ${cli.count} 集课程大纲：「${cli.topic}」（${level} / ${style}）...`);
		syllabus = await planCourse(ROOT, cli.topic, cli.count, {
			model,
			level,
			style,
			background,
			availableGuests,
			sourceContext,
		});

		const timestamp = new Date().toISOString().replaceAll(":", "-");
		courseDir = resolve(ROOT, "courses", `${timestamp}-${slugifyCourse(syllabus.topic)}`);
		await mkdir(courseDir, { recursive: true });

		progress = initCourseProgress(syllabus);
		const runConfig: CourseRunConfig = {
			host: host.id,
			...(fixedGuest ? { guest: fixedGuest } : {}),
			level,
			duration,
			style,
			...(background ? { background } : {}),
			...(sourceSpec ? { source: sourceSpec } : {}),
		};
		completed = await saveCourseState(courseDir, syllabus, progress, runConfig);

		const syllabusPath = join(courseDir, "syllabus.md");
		console.log("");
		console.log(formatSyllabusMarkdown(syllabus, completed, progress));
		console.log("");
		console.log(`课程大纲已保存：${syllabusPath}`);

		// Step 3: Stop early in plan-only mode
		if (planOnly === "on") {
			console.log("已启用 AGORA_PLAN_ONLY=on，审阅大纲后可关闭该选项或使用 `just course-resume` 开始生成剧集。");
			return;
		}
	}

	const host = resolveHost(hostIdInput, speakers);
	if (fixedGuest && fixedGuest.toLowerCase() !== "auto") {
		if (!Object.hasOwn(speakers, fixedGuest)) {
			throw new Error(`未知嘉宾 "${fixedGuest}"，可选：${Object.keys(speakers).join(", ")}`);
		}
		assertHostNotInParticipants(host.id, [fixedGuest]);
	}
	const hostAppendPrompt = buildHostAppendPrompt(ROOT, host);
	const turns = durationToTurns(duration);
	const runConfig: CourseRunConfig = {
		host: host.id,
		...(fixedGuest ? { guest: fixedGuest } : {}),
		level,
		duration,
		style,
		...(background ? { background } : {}),
		...(sourceSpec ? { source: sourceSpec } : {}),
	};

	const syllabusPath = join(courseDir, "syllabus.md");
	const remainingNumbers = new Set(getRemainingEpisodeNumbers(syllabus, progress));
	const remainingEpisodes = syllabus.episodes.filter((ep) => remainingNumbers.has(ep.number));

	if (cli.mode === "resume") {
		console.log(`正在恢复课程：「${syllabus.topic}」（${courseDir}）`);
		console.log(
			`已完成 ${completed.length}/${syllabus.episodes.length} 集，待生成 ${remainingEpisodes.length} 集。`,
		);
	}

	if (remainingEpisodes.length === 0) {
		console.log(`全部 ${syllabus.episodes.length} 集课程均已完成！课程手册：${syllabusPath}`);
		return;
	}

	// Step 4: Sequentially generate remaining episodes
	const episodesRoot = resolve(ROOT, "episodes");
	const sharedEnv: Record<string, string> = {
		AGORA_HOST: host.id,
		AGORA_LEVEL: level,
		AGORA_DURATION: duration,
		AGORA_STYLE: style,
		AGORA_RECORD: record,
		AGORA_VOICE: voice,
	};
	if (background) sharedEnv.AGORA_BACKGROUND = background;
	if (sourceSpec) sharedEnv.AGORA_SOURCE = sourceSpec;

	for (const episode of remainingEpisodes) {
		const epNum = String(episode.number).padStart(2, "0");
		const guest = resolveEpisodeGuest(fixedGuest, episode, speakers, host.id);
		const priorContext = buildPriorContext(completed);

		console.log(
			`\n[${epNum}/${String(syllabus.episodes.length).padStart(2, "0")}] 正在生成：${episode.title}（嘉宾：${guest}，${turns} 轮）...`,
		);

		const beforeDirs = await listEpisodeDirs(episodesRoot);
		try {
			await runLearnEpisodeRpc({
				root: ROOT,
				model,
				guest,
				turns,
				episode,
				priorContext,
				hostAppendPrompt,
				env: sharedEnv,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			progress = updateEpisodeProgress(progress, episode.number, {
				status: "failed",
				error: message,
			});
			completed = await saveCourseState(courseDir, syllabus, progress, runConfig);
			const relCourseDir = toPosixRelPath(ROOT, courseDir);
			throw new Error(
				`${message}\n进度已保存至 ${join(courseDir, "course.json")}，可使用以下命令恢复：\n  just course-resume "${relCourseDir}"`,
			);
		}

		const episodeDir = await findNewEpisodeDir(episodesRoot, beforeDirs);
		const audioWarning = episodeDir && record === "on" ? missingAudioWarning(voice, episodeDir) : undefined;
		if (audioWarning) console.warn(audioWarning);
		const artifacts = collectEpisodeArtifacts(courseDir, episodeDir);
		const recap: CompletedEpisodeRecap = {
			number: episode.number,
			title: episode.title,
			summary: episode.summary,
			...artifacts,
		};
		progress = updateEpisodeProgress(progress, episode.number, {
			status: "completed",
			episodeDir: episodeDir ? toPosixRelPath(courseDir, episodeDir) : undefined,
			recap,
		});

		completed = await saveCourseState(courseDir, syllabus, progress, runConfig);
		console.log(`已完成第 ${epNum} 集，已更新：${syllabusPath}`);
	}

	console.log(`\n全部 ${syllabus.episodes.length} 集课程已生成完成！课程手册：${syllabusPath}`);
}

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
