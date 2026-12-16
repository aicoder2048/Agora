#!/usr/bin/env bun
/** Agora 多集播客课程运行器：规划 N 集课程大纲并依次生成连贯剧集。 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
	buildPriorContext,
	type CompletedEpisodeRecap,
	type CourseEpisodeSpec,
	type CourseSyllabus,
	formatSyllabusMarkdown,
	parseCourseArgs,
	planCourse,
	slugifyCourse,
} from "../extensions/debate/course.ts";
import {
	assertHostNotInParticipants,
	buildHostAppendPrompt,
	loadSpeakers,
	resolveHost,
	type SpeakerConfig,
} from "../extensions/debate/speakers.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EPISODE_TIMEOUT_MS = 30 * 60_000;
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
		"--extension", "extensions/debate/index.ts",
		"--no-skills",
		"--no-prompt-templates",
		"--no-mcp",
		"--tools", "speak",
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

async function saveCourseState(
	courseDir: string,
	syllabus: CourseSyllabus,
	completed: CompletedEpisodeRecap[],
): Promise<void> {
	await writeFile(
		join(courseDir, "course.json"),
		JSON.stringify({ syllabus, completed }, null, 2) + "\n",
	);
	await writeFile(
		join(courseDir, "syllabus.md"),
		formatSyllabusMarkdown(syllabus, completed) + "\n",
	);
}

async function main(): Promise<void> {
	const rawTopic = process.argv[2] ?? "";
	const rawCount = process.argv[3];
	const { topic, count } = parseCourseArgs(rawTopic, rawCount);

	const fixedGuest = process.env.AGORA_GUEST?.trim();
	const level = process.env.AGORA_LEVEL?.trim() || "intermediate";
	const duration = process.env.AGORA_DURATION?.trim() || "30";
	const turns = durationToTurns(duration);
	const style = process.env.AGORA_STYLE?.trim() || "socratic";
	const background = process.env.AGORA_BACKGROUND?.trim() || undefined;
	const sourceSpec = process.env.AGORA_SOURCE?.trim() || undefined;
	const record = process.env.AGORA_RECORD?.trim() || "on";
	const voice = process.env.DEBATE_VOICE?.trim() || "on";
	const planOnly = (process.env.AGORA_PLAN_ONLY?.trim() || "off").toLowerCase();
	const model = process.env.AGORA_MODERATOR_MODEL?.trim() || DEFAULT_MODERATOR_MODEL;

	if (planOnly !== "on" && planOnly !== "off") {
		throw new Error(`无效的 AGORA_PLAN_ONLY "${planOnly}"：请设置 on 或 off`);
	}

	// Step 1: Optional source grounding
	let sourceContext: string | undefined;
	if (sourceSpec) {
		console.log(`正在加载参考资料：${sourceSpec}`);
		const sourcesMod = await import("../extensions/debate/sources.ts");
		const bundle = await sourcesMod.loadSources(sourceSpec, { cwd: ROOT });
		sourceContext = sourcesMod.formatSourceContext(bundle);
	}

	// Step 2: Plan course syllabus
	const speakers = loadSpeakers();
	const host = resolveHost(process.env.AGORA_HOST, speakers);
	if (fixedGuest && fixedGuest.toLowerCase() !== "auto") {
		if (!Object.hasOwn(speakers, fixedGuest)) {
			throw new Error(`未知嘉宾 "${fixedGuest}"，可选：${Object.keys(speakers).join(", ")}`);
		}
		assertHostNotInParticipants(host.id, [fixedGuest]);
	}
	const hostAppendPrompt = buildHostAppendPrompt(ROOT, host);
	const availableGuests = Object.entries(speakers)
		.filter(([id]) => host.id === "sorkin" || id !== host.id)
		.map(([id, cfg]) => ({
			id,
			name: cfg.name,
		}));

	console.log(`正在规划 ${count} 集课程大纲：「${topic}」（${level} / ${style}）...`);
	const syllabus = await planCourse(ROOT, topic, count, {
		model,
		level,
		style,
		background,
		availableGuests,
		sourceContext,
	});

	const timestamp = new Date().toISOString().replaceAll(":", "-");
	const courseDir = resolve(ROOT, "courses", `${timestamp}-${slugifyCourse(syllabus.topic)}`);
	await mkdir(courseDir, { recursive: true });

	const completed: CompletedEpisodeRecap[] = [];
	await saveCourseState(courseDir, syllabus, completed);

	const syllabusPath = join(courseDir, "syllabus.md");
	console.log("");
	console.log(formatSyllabusMarkdown(syllabus, completed));
	console.log("");
	console.log(`课程大纲已保存：${syllabusPath}`);

	// Step 3: Stop early in plan-only mode
	if (planOnly === "on") {
		console.log("已启用 AGORA_PLAN_ONLY=on，审阅大纲后可关闭该选项开始生成剧集。");
		return;
	}

	// Step 4: Sequentially generate episodes 01..N
	const episodesRoot = resolve(ROOT, "episodes");
	const sharedEnv: Record<string, string> = {
		AGORA_HOST: host.id,
		AGORA_LEVEL: level,
		AGORA_DURATION: duration,
		AGORA_STYLE: style,
		AGORA_RECORD: record,
		DEBATE_VOICE: voice,
	};
	if (background) sharedEnv.AGORA_BACKGROUND = background;
	if (sourceSpec) sharedEnv.AGORA_SOURCE = sourceSpec;

	for (const episode of syllabus.episodes) {
		const epNum = String(episode.number).padStart(2, "0");
		const guest = resolveEpisodeGuest(fixedGuest, episode, speakers, host.id);
		const priorContext = buildPriorContext(completed);

		console.log(
			`\n[${epNum}/${String(syllabus.episodes.length).padStart(2, "0")}] 正在生成：${episode.title}（嘉宾：${guest}，${turns} 轮）...`,
		);

		const beforeDirs = await listEpisodeDirs(episodesRoot);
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

		const episodeDir = await findNewEpisodeDir(episodesRoot, beforeDirs);
		const artifacts = collectEpisodeArtifacts(courseDir, episodeDir);
		completed.push({
			number: episode.number,
			title: episode.title,
			summary: episode.summary,
			...artifacts,
		});

		await saveCourseState(courseDir, syllabus, completed);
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
