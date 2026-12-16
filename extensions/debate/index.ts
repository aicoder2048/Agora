/** Agora 扩展：支持 `/debate`、`/podcast`、`/boardroom`、`/pitch`、`/learn`、`/salon`，以及观众提问、场景与突发事件、实时事实核查、独立 AI 评委、资料溯源学习笔记与语音。 */
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { AudienceQueue, formatHostHint, formatTranscriptSection, parseAudienceInput } from "./audience.ts";
import {
	assertCanSpeak, buildDebaterMessage, currentRound, type Debate, isFinished, nextStep, parseDebateArgs, type Speech,
} from "./debate.ts";
import { Episode } from "./episode.ts";
import { checkSpeechClaims, type FactCheckResult, formatFactCheckHint, formatFactCheckMarkdown } from "./factcheck.ts";
import {
	assertCanBoardroomSpeak,
	assertCanPitchSpeak,
	assertCanSalonSpeak,
	type Boardroom,
	buildBoardroomMessage,
	buildPitchMessage,
	buildSalonMessage,
	currentBoardroomRound,
	currentPitchPhase,
	currentPitchQaRound,
	currentSalonRound,
	FORMAT_META,
	isBoardroomFinished,
	isPitchFinished,
	isSalonFinished,
	nextBoardroomStep,
	nextPitchStep,
	nextSalonStep,
	parseBoardroomArgs,
	parsePitchArgs,
	parseSalonArgs,
	type Pitch,
	type Salon,
	salonPhase,
} from "./formats.ts";
import { formatVerdictMarkdown, type JudgeVerdict, runJudge } from "./judge.ts";
import {
	assertCanLearnSpeak,
	buildLearnGuestMessage,
	buildLearnStartPrompt,
	buildStagePlan,
	currentLearnStage,
	currentLearnTurn,
	durationToTurns,
	isLearnFinished,
	type LearnConfig,
	type LearnSession,
	type LearnStage,
	nextLearnStep,
	parseLearnArgs,
	parseLearnDuration,
	parseLearnLevel,
	parseLearnStyle,
} from "./learn.ts";
import {
	assertCanInterview, buildGuestMessage, currentTurn, isPodcastFinished, nextPodcastStep, parsePodcastArgs, type Podcast,
} from "./podcast.ts";
import {
	boardroomProgressLine,
	learnProgressLine,
	pitchProgressLine,
	podcastProgressLine,
	progressLine,
	renderBanner,
	renderQuestion,
	renderSpeech,
	salonProgressLine,
} from "./render.ts";
import { runDebater } from "./run.ts";
import {
	drainRoundEvents,
	formatBreakingNews,
	formatPrivateObjectivePrompt,
	getPrivateObjective,
	injectBreakingEvent,
	loadScenario,
	type Scenario,
	type ScenarioEvent,
} from "./scenario.ts";
import { formatSourceContext, formatSourcesMarkdown, isSourceSpec, loadSources, type SourceBundle } from "./sources.ts";
import { FORMAT, type Format, MODERATOR, SPEAKERS, SPEAKER_IDS, type SpeakerId } from "./speakers.ts";
import { formatQuizMarkdown, formatStudyNotesMarkdown, generateStudyPack, type StudyPack } from "./study.ts";
import { VoicePlayer } from "./voice.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const START = "debate-start";
const PODCAST_START = "podcast-start";
const BOARDROOM_START = "boardroom-start";
const PITCH_START = "pitch-start";
const LEARN_START = "learn-start";
const LEARN_GUEST_PROMPT = "prompts/learn-guest.md";
const SALON_START = "salon-start";
const SALON_GUEST_PROMPT = "prompts/salon-guest.md";
const TOOL = "speak";

type SpeechDetails = Speech & { round: number; rounds: number; format?: Format; phaseLabel?: string };
type DebateStartDetails = Pick<Debate, "topic" | "rounds"> & { cast?: string[] };
type PodcastStartDetails = { topic: string; turns: number; guest: SpeakerId };
type BoardroomStartDetails = { topic: string; rounds: number; cast: string[] };
type PitchStartDetails = { topic: string; rounds: number; cast: string[] };
type SalonStartDetails = { topic: string; rounds: number; cast: string[] };
type LearnStartDetails = {
	topic: string;
	turns: number;
	guest: SpeakerId;
	stages: LearnStage[];
	config: LearnConfig;
};

type Session =
	| { format: "debate"; state: Debate }
	| { format: "podcast"; state: Podcast }
	| { format: "boardroom"; state: Boardroom }
	| { format: "pitch"; state: Pitch }
	| { format: "learn"; state: LearnSession }
	| { format: "salon"; state: Salon };

const roster = SPEAKER_IDS.map((id) => `${id} = ${SPEAKERS[id].name}`).join(", ");

function resolveScenarioPath(input: string): string {
	if (isAbsolute(input)) return input;
	const fromCwd = resolve(process.cwd(), input);
	if (existsSync(fromCwd)) return fromCwd;
	return resolve(ROOT, input);
}

function isSessionFinished(current: Session): boolean {
	switch (current.format) {
		case "debate":
			return isFinished(current.state);
		case "podcast":
			return isPodcastFinished(current.state);
		case "boardroom":
			return isBoardroomFinished(current.state);
		case "pitch":
			return isPitchFinished(current.state);
		case "learn":
			return isLearnFinished(current.state);
		case "salon":
			return isSalonFinished(current.state);
	}
}

function getSessionParticipants(current: Session): string[] {
	switch (current.format) {
		case "podcast":
		case "learn":
			return [SPEAKERS[current.state.guest]?.name ?? current.state.guest];
		case "boardroom":
		case "pitch":
		case "salon":
			return current.state.cast.map((id) => SPEAKERS[id]?.name ?? id);
		case "debate":
			return SPEAKER_IDS.map((id) => SPEAKERS[id]?.name ?? id);
	}
}

function buildSessionTranscript(current: Session): string {
	return current.state.speeches
		.map((s) => {
			const name = SPEAKERS[s.speaker]?.name ?? s.speaker;
			return `[${MODERATOR.name} → ${name}] ${s.question}\n\n[${name}] ${s.text}`;
		})
		.join("\n\n");
}

function pitchStage(pitch: Pitch): { round: number; rounds: number; phaseLabel: string } {
	const totalStages = pitch.rounds + 2;
	const phase = currentPitchPhase(pitch);
	if (phase === "pitch") return { round: 1, rounds: totalStages, phaseLabel: "创始人路演" };
	if (phase === "qa") {
		const qaRound = currentPitchQaRound(pitch);
		return { round: 1 + qaRound, rounds: totalStages, phaseLabel: `问答第 ${qaRound} 轮` };
	}
	return { round: totalStages, rounds: totalStages, phaseLabel: "最终表决" };
}

function toolMeta(format: Format): { label: string; description: string; questionDesc: string } {
	switch (format) {
		case "podcast":
			return {
				label: "访谈",
				description: "向嘉宾提问。启动嘉宾的 Pi Agent，让他回答主持人的问题，并返回他的原话。每次只调用一次。",
				questionDesc: "Ask the guest in English. The audience will see your exact words.",
			};
		case "boardroom":
			return {
				label: "发言",
				description: "请一位与会高管发言。启动该高管的 Pi Agent，让他回应主席的问题，并返回他的原话。每次只调用一次。",
				questionDesc: "Address the executive in English. The boardroom will see your exact words.",
			};
		case "pitch":
			return {
				label: "路演",
				description: "请创始人或投资人发言。启动对应角色的 Pi Agent，并返回他的原话。每次只调用一次。",
				questionDesc: "Prompt the founder or investor in English. Everyone will see your exact words.",
			};
		case "learn":
			return {
				label: "讲解",
				description: "向受访专家提问并推进当前学习阶段。启动专家的 Pi Agent，并返回他的原话。每次只调用一次。",
				questionDesc: "Ask the expert in English to advance the current learning stage. The listener will see your exact words.",
			};
		case "salon":
			return {
				label: "沙龙发言",
				description: "请一位沙龙嘉宾发言。启动该嘉宾的 Pi Agent，让他回应主持人和其他嘉宾的观点，并返回他的原话。每次只调用一次。",
				questionDesc: "Prompt the salon panelist in English to build on or challenge prior perspectives. Everyone will see your exact words.",
			};
		default:
			return {
				label: "发言",
				description: "请一位辩手发言。启动该辩手的 Pi Agent，让他回答主持人的问题，并返回他的原话。每次只调用一次。",
				questionDesc: "Ask the debater in English. The audience will see your exact words.",
			};
	}
}

export default function (pi: ExtensionAPI) {
	let session: Session | undefined;
	let ui: ExtensionContext | undefined;
	let episode: Episode | undefined;
	let audience = new AudienceQueue();
	let scenario: Scenario | undefined;
	let activeEvents: ScenarioEvent[] = [];
	let factCheckEnabled = process.env.AGORA_FACTCHECK === "on";
	let factCheckResults: FactCheckResult[] = [];
	let judgeVerdicts: JudgeVerdict[] = [];
	let activeSourceBundle: SourceBundle | undefined;
	let generatedStudyPack: StudyPack | undefined;
	let lastEpisodeDir: string | undefined;

	const voice = new VoicePlayer((message) => {
		ui?.ui.notify(message, "warning");
		showProgress();
	});

	function say(text: string, person: typeof MODERATOR | (typeof SPEAKERS)[SpeakerId]) {
		if (!text.trim()) return;
		voice.say(text, person.voice, episode?.record(person.name, text));
	}

	function resetRunState() {
		audience = new AudienceQueue();
		factCheckResults = [];
		judgeVerdicts = [];
		activeEvents = [];
		activeSourceBundle = undefined;
		generatedStudyPack = undefined;
		lastEpisodeDir = undefined;
		if (scenario) {
			for (const event of scenario.events) event.triggered = false;
			activeEvents.push(...drainRoundEvents(scenario, 1));
		}
	}

	function openingScenarioContext(): string {
		if (!scenario) return "";
		const parts = [`Scenario (${scenario.title}): ${scenario.briefing}`];
		const news = formatBreakingNews(activeEvents);
		if (news) parts.push(news);
		return ` ${parts.join(" ")}`;
	}

	async function evaluateWithJudge(signal?: AbortSignal): Promise<JudgeVerdict | undefined> {
		const current = session;
		if (!current || current.state.speeches.length === 0) return undefined;
		try {
			ui?.ui.notify("独立 AI 评委正在打分裁决……", "info");
			const verdict = await runJudge(
				ROOT,
				current.state.topic,
				getSessionParticipants(current),
				buildSessionTranscript(current),
				{ signal },
			);
			judgeVerdicts.push(verdict);
			ui?.ui.notify(`AI 评委裁决 · 胜出：${verdict.winner} — ${verdict.summary}`, "info");
			return verdict;
		} catch (error) {
			if ((error as Error)?.name !== "AbortError") {
				ui?.ui.notify(`AI 评委打分失败：${(error as Error).message}`, "warning");
			}
			return undefined;
		}
	}

	async function generateAndAttachStudyPack(signal?: AbortSignal): Promise<StudyPack | undefined> {
		const current = session;
		if (!current || current.state.speeches.length === 0) return undefined;
		const guestName = getSessionParticipants(current)[0] ?? MODERATOR.name;
		try {
			ui?.ui.notify("正在生成学习笔记（study-notes.md）与自测题（quiz.md）……", "info");
			const pack = await generateStudyPack(
				ROOT,
				current.state.topic,
				guestName,
				buildSessionTranscript(current),
				{ sourceBundle: activeSourceBundle, signal },
			);
			generatedStudyPack = pack;
			const notesMd = formatStudyNotesMarkdown(current.state.topic, guestName, pack, activeSourceBundle);
			const quizMd = formatQuizMarkdown(current.state.topic, pack);
			if (episode) {
				episode.addExtraFile("study-notes.md", notesMd);
				episode.addExtraFile("quiz.md", quizMd);
			} else if (lastEpisodeDir) {
				await writeFile(join(lastEpisodeDir, "study-notes.md"), notesMd.endsWith("\n") ? notesMd : notesMd + "\n");
				await writeFile(join(lastEpisodeDir, "quiz.md"), quizMd.endsWith("\n") ? quizMd : quizMd + "\n");
			}
			ui?.ui.notify(
				`已生成学习笔记与自测题（共 ${pack.quiz.length} 题）：${pack.summary}`,
				"info",
			);
			return pack;
		} catch (error) {
			if ((error as Error)?.name !== "AbortError") {
				ui?.ui.notify(`生成学习笔记/自测题失败：${(error as Error).message}`, "warning");
			}
			return undefined;
		}
	}

	async function finishEpisode() {
		const current = episode;
		if (!current) return;
		episode = undefined;
		try {
			const audienceSection = formatTranscriptSection(audience.all());
			if (audienceSection) current.addSection(audienceSection);
			const fcSection = formatFactCheckMarkdown(factCheckResults);
			if (fcSection) current.addSection(fcSection);
			const judgeSection = formatVerdictMarkdown(judgeVerdicts);
			if (judgeSection) current.addSection(judgeSection);

			await voice.idle();
			const folder = await current.finish();
			lastEpisodeDir = folder;
			ui?.ui.notify(`已保存${current.hasAudio ? "录音和文字稿" : "文字稿"} · ${folder}`, "info");
		} catch (error) {
			ui?.ui.notify(`导出失败：${error}`, "warning");
		}
	}

	function showProgress() {
		if (!ui?.hasUI) return;
		let line: string | undefined;
		if (session) {
			switch (session.format) {
				case "podcast":
					line = podcastProgressLine(session.state, voice.enabled, ui.ui.theme);
					break;
				case "boardroom":
					line = boardroomProgressLine(session.state, voice.enabled, ui.ui.theme);
					break;
				case "pitch":
					line = pitchProgressLine(session.state, voice.enabled, ui.ui.theme);
					break;
				case "learn":
					line = learnProgressLine(session.state, voice.enabled, ui.ui.theme);
					break;
				case "salon":
					line = salonProgressLine(session.state, voice.enabled, ui.ui.theme);
					break;
				case "debate":
					line = progressLine(session.state, voice.enabled, ui.ui.theme);
					break;
			}
		}
		ui.ui.setWidget("debate", line ? [line] : undefined);
	}

	/** 恢复会话或切换分支时，从会话记录重建节目状态。 */
	function restore(ctx: ExtensionContext) {
		ui = ctx;
		session = undefined;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom_message" && entry.customType === START) {
				const saved = entry.details as DebateStartDetails;
				const cast = saved.cast ?? ["trump", "obama"];
				session = FORMAT === "debate" && cast.join(",") === SPEAKER_IDS.join(",")
					? { format: "debate", state: { topic: saved.topic, rounds: saved.rounds, speeches: [] } }
					: undefined;
			} else if (entry.type === "custom_message" && entry.customType === PODCAST_START) {
				const saved = entry.details as PodcastStartDetails;
				session = FORMAT === "podcast" && saved.guest === SPEAKER_IDS[0]
					? { format: "podcast", state: { topic: saved.topic, guest: saved.guest, turns: saved.turns, speeches: [] } }
					: undefined;
			} else if (entry.type === "custom_message" && entry.customType === BOARDROOM_START) {
				const saved = entry.details as BoardroomStartDetails;
				const cast = saved.cast ?? [];
				session = FORMAT === "boardroom" && cast.join(",") === SPEAKER_IDS.join(",")
					? { format: "boardroom", state: { topic: saved.topic, rounds: saved.rounds, cast, speeches: [] } }
					: undefined;
			} else if (entry.type === "custom_message" && entry.customType === PITCH_START) {
				const saved = entry.details as PitchStartDetails;
				const cast = saved.cast ?? [];
				session = FORMAT === "pitch" && cast.join(",") === SPEAKER_IDS.join(",")
					? { format: "pitch", state: { topic: saved.topic, rounds: saved.rounds, cast, speeches: [] } }
					: undefined;
			} else if (entry.type === "custom_message" && entry.customType === LEARN_START) {
				const saved = entry.details as LearnStartDetails;
				session = FORMAT === "learn" && saved.guest === SPEAKER_IDS[0]
					? {
						format: "learn",
						state: {
							topic: saved.topic,
							guest: saved.guest,
							turns: saved.turns,
							stages: saved.stages?.length ? saved.stages : buildStagePlan(saved.turns),
							config: saved.config ?? { level: "intermediate", duration: 30, style: "socratic" },
							speeches: [],
						},
					}
					: undefined;
			} else if (entry.type === "custom_message" && entry.customType === SALON_START) {
				const saved = entry.details as SalonStartDetails;
				const cast = saved.cast ?? [];
				session = FORMAT === "salon" && cast.join(",") === SPEAKER_IDS.join(",")
					? { format: "salon", state: { topic: saved.topic, rounds: saved.rounds, cast, speeches: [] } }
					: undefined;
			} else if (entry.type === "message" && entry.message.role === "toolResult") {
				const { toolName, isError, details } = entry.message;
				if (toolName === TOOL && !isError && details) {
					session?.state.speeches.push(details as unknown as SpeechDetails);
				}
			}
		}
		showProgress();
	}

	pi.on("session_start", async (_event, ctx) => {
		voice.playback = ctx.mode === "tui";
		voice.enabled = (voice.playback || process.env.AGORA_RECORD === "on") && process.env.DEBATE_VOICE !== "off";
		restore(ctx);
		const scenarioPath = process.env.AGORA_SCENARIO?.trim();
		if (scenarioPath) {
			try {
				scenario = await loadScenario(resolveScenarioPath(scenarioPath));
				ctx.ui.notify(`已加载场景：${scenario.title}`, "info");
			} catch (error) {
				ctx.ui.notify(`加载场景失败：${(error as Error).message}`, "warning");
			}
		}
	});
	pi.on("session_tree", async (_event, ctx) => {
		voice.stop();
		await finishEpisode();
		restore(ctx);
	});
	pi.on("session_shutdown", () => {
		voice.stop();
		return finishEpisode();
	});
	pi.on("agent_settled", async (event) => {
		if (event.aborted) {
			voice.stop();
		} else {
			if (
				session &&
				session.format === "learn" &&
				isLearnFinished(session.state) &&
				session.state.speeches.length > 0 &&
				episode &&
				!generatedStudyPack
			) {
				await generateAndAttachStudyPack();
			}
			if (
				process.env.AGORA_JUDGE === "on" &&
				session &&
				isSessionFinished(session) &&
				session.state.speeches.length > 0 &&
				judgeVerdicts.length === 0
			) {
				await evaluateWithJudge();
			}
		}
		await finishEpisode();
	});

	// 主持人的开场白和总结是普通回复，在这里送去朗读。
	pi.on("message_end", (event) => {
		if (!session || event.message.role !== "assistant") return;
		if (event.message.stopReason === "aborted") return voice.stop();
		const text = event.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
		say(text, MODERATOR);
	});

	pi.registerMessageRenderer(START, (message, _options, theme) => {
		const details = message.details as DebateStartDetails;
		return renderBanner({ topic: details.topic, rounds: details.rounds, format: "debate", cast: details.cast }, theme);
	});
	pi.registerMessageRenderer(PODCAST_START, (message, _options, theme) => {
		const details = message.details as PodcastStartDetails;
		return renderBanner({ topic: details.topic, rounds: details.turns, format: "podcast", guest: details.guest }, theme);
	});
	pi.registerMessageRenderer(BOARDROOM_START, (message, _options, theme) => {
		const details = message.details as BoardroomStartDetails;
		return renderBanner({ topic: details.topic, rounds: details.rounds, format: "boardroom", cast: details.cast }, theme);
	});
	pi.registerMessageRenderer(PITCH_START, (message, _options, theme) => {
		const details = message.details as PitchStartDetails;
		return renderBanner({ topic: details.topic, rounds: details.rounds, format: "pitch", cast: details.cast }, theme);
	});
	pi.registerMessageRenderer(LEARN_START, (message, _options, theme) => {
		const details = message.details as LearnStartDetails;
		return renderBanner({ topic: details.topic, rounds: details.turns, format: "learn", guest: details.guest }, theme);
	});
	pi.registerMessageRenderer(SALON_START, (message, _options, theme) => {
		const details = message.details as SalonStartDetails;
		return renderBanner({ topic: details.topic, rounds: details.rounds, format: "salon", cast: details.cast }, theme);
	});

	if (FORMAT === "debate") {
		pi.registerCommand("debate", {
			description: "开始辩论：/debate [轮数，默认 3] 辩题",
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) return ctx.ui.notify("当前辩论还在进行，按 Esc 可以中断", "warning");
				let start: Pick<Debate, "topic" | "rounds">;
				try {
					start = parseDebateArgs(args);
				} catch (error) {
					return ctx.ui.notify((error as Error).message, "error");
				}
				voice.stop();
				await finishEpisode();
				resetRunState();
				session = { format: "debate", state: { ...start, speeches: [] } };
				if (process.env.AGORA_RECORD === "on") {
					episode = new Episode(ROOT, start.topic, start.rounds, [MODERATOR.name, ...SPEAKER_IDS.map((id) => SPEAKERS[id].name)], "debate");
				}
				showProgress();
				pi.sendMessage(
					{
						customType: START,
						content: `Start an English-language AI simulation. Moderator: ${MODERATOR.name}. Debaters: ${roster}. Rounds: ${start.rounds}. Each debater speaks once per round. Open with the AI disclosure and introductions, then call ${TOOL} for the first question. Topic: ${start.topic}${openingScenarioContext()}`,
						display: true,
						details: { ...start, cast: SPEAKER_IDS },
					},
					{ triggerTurn: true },
				);
			},
		});
	} else if (FORMAT === "podcast") {
		pi.registerCommand("podcast", {
			description: "开始播客访谈：/podcast [问题数，默认 6] 主题",
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) return ctx.ui.notify("当前访谈还在进行，按 Esc 可以中断", "warning");
				let start: { topic: string; turns: number };
				try {
					start = parsePodcastArgs(args);
				} catch (error) {
					return ctx.ui.notify((error as Error).message, "error");
				}
				voice.stop();
				await finishEpisode();
				resetRunState();
				const guest = SPEAKER_IDS[0];
				session = { format: "podcast", state: { topic: start.topic, guest, turns: start.turns, speeches: [] } };
				if (process.env.AGORA_RECORD === "on") {
					episode = new Episode(ROOT, start.topic, start.turns, [MODERATOR.name, SPEAKERS[guest].name], "podcast");
				}
				showProgress();
				pi.sendMessage(
					{
						customType: PODCAST_START,
						content: `Start an English-language AI-simulated one-on-one podcast interview. Host: ${MODERATOR.name}. Guest: ${guest} = ${SPEAKERS[guest].name}. Scheduled questions: ${start.turns}. Open with the AI simulation disclosure, introduce your guest and the topic, then call ${TOOL} for your first question. Topic: ${start.topic}${openingScenarioContext()}`,
						display: true,
						details: { topic: start.topic, turns: start.turns, guest },
					},
					{ triggerTurn: true },
				);
			},
		});
	} else if (FORMAT === "boardroom") {
		pi.registerCommand("boardroom", {
			description: "开始董事会：/boardroom [议程数，默认 3] 议题",
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) return ctx.ui.notify("当前会议还在进行，按 Esc 可以中断", "warning");
				let start: { topic: string; rounds: number };
				try {
					start = parseBoardroomArgs(args);
				} catch (error) {
					return ctx.ui.notify((error as Error).message, "error");
				}
				voice.stop();
				await finishEpisode();
				resetRunState();
				const cast = [...SPEAKER_IDS];
				session = { format: "boardroom", state: { topic: start.topic, rounds: start.rounds, cast, speeches: [] } };
				if (process.env.AGORA_RECORD === "on") {
					episode = new Episode(ROOT, start.topic, start.rounds, [MODERATOR.name, ...cast.map((id) => SPEAKERS[id].name)], "boardroom");
				}
				showProgress();
				pi.sendMessage(
					{
						customType: BOARDROOM_START,
						content: `Start an English-language AI-simulated executive boardroom meeting. Chair: ${MODERATOR.name}. Executives: ${roster}. Agenda items: ${start.rounds}. Each executive speaks once per agenda item, culminating in a final vote. Open with the AI simulation disclosure, frame the agenda, then call ${TOOL} for the first executive. Topic: ${start.topic}${openingScenarioContext()}`,
						display: true,
						details: { topic: start.topic, rounds: start.rounds, cast },
					},
					{ triggerTurn: true },
				);
			},
		});
	} else if (FORMAT === "pitch") {
		pi.registerCommand("pitch", {
			description: "开始创业路演：/pitch [问答轮数，默认 2] 创业项目",
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) return ctx.ui.notify("当前路演还在进行，按 Esc 可以中断", "warning");
				let start: { topic: string; rounds: number };
				try {
					start = parsePitchArgs(args);
				} catch (error) {
					return ctx.ui.notify((error as Error).message, "error");
				}
				voice.stop();
				await finishEpisode();
				resetRunState();
				const cast = [...SPEAKER_IDS];
				const founder = cast[0];
				const investors = cast.slice(1).map((id) => `${id} = ${SPEAKERS[id].name}`).join(", ");
				session = { format: "pitch", state: { topic: start.topic, rounds: start.rounds, cast, speeches: [] } };
				if (process.env.AGORA_RECORD === "on") {
					episode = new Episode(ROOT, start.topic, start.rounds, [MODERATOR.name, ...cast.map((id) => SPEAKERS[id].name)], "pitch");
				}
				showProgress();
				pi.sendMessage(
					{
						customType: PITCH_START,
						content: `Start an English-language AI-simulated startup pitch session. Host: ${MODERATOR.name}. Founder: ${founder} = ${SPEAKERS[founder].name}. Investors: ${investors}. Structure: founder pitch, ${start.rounds} Q&A rounds, then final invest/pass verdicts. Open with the AI simulation disclosure, introduce the founder and investors, then call ${TOOL} for the founder's pitch. Startup: ${start.topic}${openingScenarioContext()}`,
						display: true,
						details: { topic: start.topic, rounds: start.rounds, cast },
					},
					{ triggerTurn: true },
				);
			},
		});
	} else if (FORMAT === "salon") {
		pi.registerCommand("salon", {
			description: "开始圆桌沙龙：/salon [轮数，默认 3] 主题",
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) return ctx.ui.notify("当前沙龙还在进行，按 Esc 可以中断", "warning");
				let start: { topic: string; rounds: number };
				try {
					start = parseSalonArgs(args);
				} catch (error) {
					return ctx.ui.notify((error as Error).message, "error");
				}
				voice.stop();
				await finishEpisode();
				resetRunState();
				const cast = [...SPEAKER_IDS];
				session = { format: "salon", state: { topic: start.topic, rounds: start.rounds, cast, speeches: [] } };
				if (process.env.AGORA_RECORD === "on") {
					episode = new Episode(ROOT, start.topic, start.rounds, [MODERATOR.name, ...cast.map((id) => SPEAKERS[id].name)], "salon");
				}
				showProgress();
				pi.sendMessage(
					{
						customType: SALON_START,
						content: `Start an English-language AI-simulated roundtable salon conversation. Host: ${MODERATOR.name}. Panelists: ${roster}. Rounds: ${start.rounds}. Each panelist speaks once per round, engaging with prior speakers' ideas in a collaborative, exploratory discussion. Open with the AI simulation disclosure, introduce the panelists and theme, then call ${TOOL} for the first panelist. Topic: ${start.topic}${openingScenarioContext()}`,
						display: true,
						details: { topic: start.topic, rounds: start.rounds, cast },
					},
					{ triggerTurn: true },
				);
			},
		});
	} else {
		pi.registerCommand("learn", {
			description: "开始渐进式学习播客：/learn [轮数] 主题（或本地文件/目录/URL）",
			handler: async (args, ctx) => {
				if (!ctx.isIdle()) return ctx.ui.notify("当前学习播客还在进行，按 Esc 可以中断", "warning");
				let parsed: { topic: string; turns: number };
				let level: LearnConfig["level"];
				let duration: LearnConfig["duration"];
				let style: LearnConfig["style"];
				try {
					level = parseLearnLevel(process.env.AGORA_LEVEL);
					duration = parseLearnDuration(process.env.AGORA_DURATION);
					style = parseLearnStyle(process.env.AGORA_STYLE);
					parsed = parseLearnArgs(args, durationToTurns(duration));
				} catch (error) {
					return ctx.ui.notify((error as Error).message, "error");
				}

				const background = process.env.AGORA_BACKGROUND?.trim() || undefined;
				const priorContext = process.env.AGORA_PRIOR_CONTEXT?.trim() || undefined;
				const envSource = process.env.AGORA_SOURCE?.trim();

				let bundle: SourceBundle | undefined;
				let topic = parsed.topic;
				try {
					if (envSource) {
						bundle = await loadSources(envSource, { cwd: ROOT });
					} else if (isSourceSpec(parsed.topic, ROOT)) {
						bundle = await loadSources(parsed.topic, { cwd: ROOT });
						topic = bundle.label;
					}
				} catch (error) {
					return ctx.ui.notify(`加载参考资料失败：${(error as Error).message}`, "error");
				}

				voice.stop();
				await finishEpisode();
				resetRunState();
				activeSourceBundle = bundle;

				const guest = SPEAKER_IDS[0];
				const stages = buildStagePlan(parsed.turns);
				const config: LearnConfig = {
					level,
					duration,
					style,
					...(background ? { background } : {}),
					...(bundle ? { sourceContext: formatSourceContext(bundle) } : {}),
					...(priorContext ? { priorContext } : {}),
				};
				const learnState: LearnSession = {
					topic,
					guest,
					turns: parsed.turns,
					stages,
					config,
					speeches: [],
				};
				session = { format: "learn", state: learnState };
				if (process.env.AGORA_RECORD === "on") {
					episode = new Episode(ROOT, topic, parsed.turns, [MODERATOR.name, SPEAKERS[guest].name], "learn");
					if (bundle) {
						const sourcesSection = formatSourcesMarkdown(bundle);
						if (sourcesSection) episode.addSection(sourcesSection);
					}
				}
				if (bundle) {
					ctx.ui.notify(`已加载参考资料：${bundle.label}（${bundle.chunks.length} 个资料块）`, "info");
				}
				showProgress();
				const startContent = buildLearnStartPrompt(learnState) + openingScenarioContext();
				pi.sendMessage(
					{
						customType: LEARN_START,
						content: startContent,
						display: true,
						details: { topic, turns: parsed.turns, guest, stages, config },
					},
					{ triggerTurn: true },
				);
			},
		});
	}

	pi.registerCommand("voice", {
		description: "打开或关闭语音",
		handler: async (_args, ctx) => {
			voice.enabled = !voice.enabled;
			if (!voice.enabled) voice.stop();
			ctx.ui.notify(voice.enabled ? "语音已打开" : "语音已关闭", "info");
			showProgress();
		},
	});

	pi.registerCommand("ask", {
		description: "提交观众提问：/ask [@角色ID] 问题内容",
		handler: async (args, ctx) => {
			try {
				const parsed = parseAudienceInput(args);
				if (parsed.target && !SPEAKER_IDS.includes(parsed.target)) {
					return ctx.ui.notify(`当前场次没有角色 "@${parsed.target}"，可选：${SPEAKER_IDS.join(", ")}`, "error");
				}
				const q = audience.enqueue(parsed.text, parsed.target);
				const targetNote = q.target ? `（给 ${SPEAKERS[q.target]?.name ?? q.target}）` : "";
				ctx.ui.notify(`已加入观众提问队列${targetNote}，待提问 ${audience.peekPending().length} 条`, "info");
			} catch (error) {
				ctx.ui.notify((error as Error).message, "error");
			}
		},
	});

	pi.registerCommand("scenario", {
		description: "加载场景配置（私密目标与突发事件）：/scenario <JSON文件路径>",
		handler: async (args, ctx) => {
			const input = args.trim();
			if (!input) return ctx.ui.notify("请提供场景 JSON 文件路径，例如：/scenario scenarios/example-ai-crisis.json", "error");
			try {
				scenario = await loadScenario(resolveScenarioPath(input));
				activeEvents = [];
				const objectiveCount = Object.keys(scenario.objectives).length;
				ctx.ui.notify(`已加载场景：${scenario.title}（${objectiveCount} 条私密目标，${scenario.events.length} 条事件）`, "info");
			} catch (error) {
				ctx.ui.notify((error as Error).message, "error");
			}
		},
	});

	pi.registerCommand("event", {
		description: "注入突发事件：/event <事件标题>",
		handler: async (args, ctx) => {
			try {
				if (!scenario) {
					scenario = {
						title: "Live Scenario",
						briefing: session?.state.topic ?? "Live session",
						objectives: {},
						events: [],
					};
				}
				const event = injectBreakingEvent(scenario, args);
				ctx.ui.notify(`已注入突发事件：${event.headline}`, "info");
			} catch (error) {
				ctx.ui.notify((error as Error).message, "error");
			}
		},
	});

	pi.registerCommand("factcheck", {
		description: "打开或关闭实时事实核查",
		handler: async (_args, ctx) => {
			factCheckEnabled = !factCheckEnabled;
			ctx.ui.notify(factCheckEnabled ? "实时事实核查已开启" : "实时事实核查已关闭", "info");
		},
	});

	pi.registerCommand("judge", {
		description: "运行独立 AI 评委对当前节目打分裁决",
		handler: async (_args, ctx) => {
			if (!session || session.state.speeches.length === 0) {
				return ctx.ui.notify("还没有可评分的发言记录", "error");
			}
			await evaluateWithJudge();
		},
	});

	pi.registerCommand("notes", {
		description: "生成当前学习节目的结构化学习笔记（study-notes.md）与自测题（quiz.md）",
		handler: async (_args, ctx) => {
			if (!session || session.state.speeches.length === 0) {
				return ctx.ui.notify("还没有可生成学习笔记的对话记录", "error");
			}
			await generateAndAttachStudyPack();
		},
	});

	pi.registerCommand("quiz", {
		description: "生成当前学习节目的自测题（quiz.md）与学习笔记（study-notes.md）",
		handler: async (_args, ctx) => {
			if (!session || session.state.speeches.length === 0) {
				return ctx.ui.notify("还没有可生成自测题的对话记录", "error");
			}
			await generateAndAttachStudyPack();
		},
	});

	const meta = toolMeta(FORMAT);
	pi.registerTool({
		name: TOOL,
		label: meta.label,
		description: meta.description,
		parameters: Type.Object({
			speaker: Type.Unsafe<SpeakerId>(StringEnum(SPEAKER_IDS, { description: roster })),
			question: Type.String({
				minLength: 1,
				description: meta.questionDesc,
			}),
		}),
		executionMode: "sequential",
		renderShell: "self",

		async execute(_id, { speaker, question }, signal, onUpdate) {
			let message: string;
			let details: (text: string) => SpeechDetails;
			let runOptions: { appendSystemPrompt?: string } | undefined;
			let round: number;
			let topic: string;
			let recordAndNext: (speech: Speech) => { hint: string; nextRound: number; finished: boolean };

			if (FORMAT === "podcast") {
				const current = session?.format === "podcast" ? session.state : undefined;
				assertCanInterview(current, speaker);
				round = currentTurn(current);
				const rounds = current.turns;
				topic = current.topic;
				message = buildGuestMessage(current, question);
				runOptions = FORMAT_META.podcast.guestPrompt ? { appendSystemPrompt: FORMAT_META.podcast.guestPrompt } : undefined;
				details = (text) => ({ speaker, question, text, round, rounds, format: "podcast" });
				recordAndNext = (speech) => {
					current.speeches.push(speech);
					return {
						hint: nextPodcastStep(current),
						nextRound: currentTurn(current),
						finished: isPodcastFinished(current),
					};
				};
			} else if (FORMAT === "boardroom") {
				const current = session?.format === "boardroom" ? session.state : undefined;
				assertCanBoardroomSpeak(current, speaker);
				round = currentBoardroomRound(current);
				const rounds = current.rounds;
				topic = current.topic;
				message = buildBoardroomMessage(current, speaker, question);
				details = (text) => ({ speaker, question, text, round, rounds, format: "boardroom" });
				recordAndNext = (speech) => {
					current.speeches.push(speech);
					return {
						hint: nextBoardroomStep(current),
						nextRound: currentBoardroomRound(current),
						finished: isBoardroomFinished(current),
					};
				};
			} else if (FORMAT === "pitch") {
				const current = session?.format === "pitch" ? session.state : undefined;
				assertCanPitchSpeak(current, speaker);
				const stage = pitchStage(current);
				round = stage.round;
				topic = current.topic;
				message = buildPitchMessage(current, speaker, question);
				runOptions = FORMAT_META.pitch.guestPrompt ? { appendSystemPrompt: FORMAT_META.pitch.guestPrompt } : undefined;
				details = (text) => ({
					speaker,
					question,
					text,
					round: stage.round,
					rounds: stage.rounds,
					format: "pitch",
					phaseLabel: stage.phaseLabel,
				});
				recordAndNext = (speech) => {
					current.speeches.push(speech);
					return {
						hint: nextPitchStep(current),
						nextRound: pitchStage(current).round,
						finished: isPitchFinished(current),
					};
				};
			} else if (FORMAT === "learn") {
				const current = session?.format === "learn" ? session.state : undefined;
				assertCanLearnSpeak(current, speaker);
				round = currentLearnTurn(current);
				const rounds = current.turns;
				const stage = currentLearnStage(current);
				topic = current.topic;
				message = buildLearnGuestMessage(current, question);
				runOptions = { appendSystemPrompt: LEARN_GUEST_PROMPT };
				details = (text) => ({
					speaker,
					question,
					text,
					round,
					rounds,
					format: "learn",
					phaseLabel: stage.name,
				});
				recordAndNext = (speech) => {
					current.speeches.push(speech);
					return {
						hint: nextLearnStep(current),
						nextRound: currentLearnTurn(current),
						finished: isLearnFinished(current),
					};
				};
			} else if (FORMAT === "salon") {
				const current = session?.format === "salon" ? session.state : undefined;
				assertCanSalonSpeak(current, speaker);
				round = currentSalonRound(current);
				const rounds = current.rounds;
				topic = current.topic;
				message = buildSalonMessage(current, speaker, question);
				runOptions = { appendSystemPrompt: SALON_GUEST_PROMPT };
				details = (text) => ({
					speaker,
					question,
					text,
					round,
					rounds,
					format: "salon",
					phaseLabel: salonPhase(round, rounds),
				});
				recordAndNext = (speech) => {
					current.speeches.push(speech);
					return {
						hint: nextSalonStep(current),
						nextRound: currentSalonRound(current),
						finished: isSalonFinished(current),
					};
				};
			} else {
				const current = session?.format === "debate" ? session.state : undefined;
				assertCanSpeak(current, speaker);
				round = currentRound(current);
				const rounds = current.rounds;
				topic = current.topic;
				message = buildDebaterMessage(current, speaker, question);
				details = (text) => ({ speaker, question, text, round, rounds });
				recordAndNext = (speech) => {
					current.speeches.push(speech);
					return {
						hint: nextStep(current),
						nextRound: currentRound(current),
						finished: isFinished(current),
					};
				};
			}

			// 仅向当前发言者注入已触发的突发事件和该角色专属私密目标（私密目标不共享给他人，也不写入公开记录）。
			const speakerMessageParts = [message];
			if (activeEvents.length > 0) {
				const news = formatBreakingNews(activeEvents);
				if (news) speakerMessageParts.push(news);
			}
			const privateObjective = getPrivateObjective(scenario, speaker);
			if (privateObjective) {
				const objectivePrompt = formatPrivateObjectivePrompt(privateObjective);
				if (objectivePrompt) speakerMessageParts.push(objectivePrompt);
			}
			const speakerMessage = speakerMessageParts.join("\n\n");

			const stopVoice = () => voice.stop();
			signal?.addEventListener("abort", stopVoice, { once: true });
			try {
				say(question, MODERATOR);
				onUpdate?.({ content: [], details: details("") });
				const { text, usage } = await runDebater(
					ROOT,
					speaker,
					speakerMessage,
					signal,
					(partial) => onUpdate?.({ content: [{ type: "text", text: partial }], details: details(partial) }),
					runOptions,
				);
				// 先开始合成，再等主持人问完才往下走，这样文字最多比声音领先一次发言。
				const asked = voice.idle();
				say(text, SPEAKERS[speaker]);
				await asked;
				signal?.throwIfAborted();

				const result = details(text);
				const { hint, nextRound, finished } = recordAndNext({ speaker, question, text });
				showProgress();

				const extraHints: string[] = [];

				// 1) 实时事实核查（失败不中断节目）
				if (factCheckEnabled) {
					try {
						const fcResult = await checkSpeechClaims(ROOT, topic, SPEAKERS[speaker].name, round, text, { signal });
						factCheckResults.push(fcResult);
						const fcHint = formatFactCheckHint(fcResult);
						if (fcHint) {
							ui?.ui.notify(`事实核查提示（${SPEAKERS[speaker].name}）：发现存疑声明`, "warning");
							extraHints.push(fcHint);
						}
					} catch (error) {
						if ((error as Error)?.name === "AbortError") throw error;
						ui?.ui.notify(`事实核查失败：${(error as Error).message}`, "warning");
					}
				}

				// 2) 触发下一轮场景事件或即时注入的突发事件
				if (!finished && scenario) {
					const newlyTriggered = drainRoundEvents(scenario, nextRound);
					if (newlyTriggered.length > 0) {
						activeEvents.push(...newlyTriggered);
						const news = formatBreakingNews(newlyTriggered);
						if (news) {
							ui?.ui.notify(`突发进展：${newlyTriggered.map((e) => e.headline).join("；")}`, "info");
							extraHints.push(news);
						}
					}
				}

				// 3) 取出下一条待提问的观众问题
				if (!finished) {
					const audienceQuestion = audience.consumeNext();
					if (audienceQuestion) {
						const targetName = audienceQuestion.target ? SPEAKERS[audienceQuestion.target]?.name : undefined;
						extraHints.push(formatHostHint(audienceQuestion, targetName));
					}
				}

				const fullHint = [hint, ...extraHints].join("\n\n");
				return {
					content: [{ type: "text", text: `[${SPEAKERS[speaker].name}] ${text}\n\n[流程提示] ${fullHint}` }],
					details: result,
					usage,
				};
			} finally {
				signal?.removeEventListener("abort", stopVoice);
			}
		},

		renderCall: (args, theme) => renderQuestion(SPEAKER_IDS.find((id) => id === args.speaker), args.question ?? "", theme),
		renderResult(result, { isPartial }, theme, context) {
			const details = result.details as SpeechDetails | undefined;
			if (context.isError || !details?.speaker) {
				const message = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
				return new Text(theme.fg("error", message), 1, 0);
			}
			return renderSpeech(details, isPartial, theme);
		},
	});
}
