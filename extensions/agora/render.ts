/** 辩论、播客、董事会、路演、学习播客与圆桌沙龙界面：开场横幅、主持人提问、发言卡片、进度条。 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { currentRound, type Debate, isFinished } from "./debate.ts";
import {
	type Boardroom,
	boardroomAgenda,
	currentBoardroomRound,
	currentPitchPhase,
	currentPitchQaRound,
	currentSalonRound,
	FORMAT_META,
	isBoardroomFinished,
	isPitchFinished,
	isSalonFinished,
	type Pitch,
	type Salon,
	salonPhase,
} from "./formats.ts";
import { currentLearnStage, currentLearnTurn, isLearnFinished, type LearnSession } from "./learn.ts";
import { currentTurn, isPodcastFinished, type Podcast } from "./podcast.ts";
import { FORMAT, type Format, MODERATOR, SPEAKERS, SPEAKER_IDS, type SpeakerId } from "./speakers.ts";

const MAX_WIDTH = 100;

type Rgb = readonly [number, number, number];
const paint = ([r, g, b]: Rgb, text: string) => `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;

const lines = (render: (width: number) => string[]): Component => ({
	render: (width) => render(Math.min(width, MAX_WIDTH)).map((line) => truncateToWidth(line, width, "")),
	invalidate() {},
});

/** 中文换行：留出两列，把行首的标点挪回上一行末尾。 */
function wrap(text: string, width: number): string[] {
	const result: string[] = [];
	for (const line of wrapTextWithAnsi(text, Math.max(1, width - 2))) {
		const punctuation = result.length > 0 ? line.match(/^[，。！？；：、）》」』”’]/)?.[0] : undefined;
		if (punctuation) result[result.length - 1] += punctuation;
		const rest = punctuation ? line.slice(punctuation.length) : line;
		if (rest || !punctuation) result.push(rest);
	}
	return result;
}

/** 圆角卡片，标题嵌在上边框里。 */
function card(width: number, color: Rgb, title: string, note: string, body: string[]): string[] {
	const inner = Math.max(1, width - 4);
	const head = truncateToWidth(title, inner - 2, "…");
	const tail = visibleWidth(head) + visibleWidth(note) + 4 <= inner ? ` ${note} ` : "";
	const fill = Math.max(0, width - 5 - visibleWidth(head) - visibleWidth(tail) - (tail ? 1 : 0));
	const edge = (text: string) => paint(color, text);
	return [
		`${edge("╭─")} ${head} ${edge("─".repeat(fill))}${tail}${tail ? edge("─╮") : edge("╮")}`,
		...body
			.flatMap((text) => (text ? wrap(text, inner) : [""]))
			.map((line) => `${edge("│")} ${line}${" ".repeat(Math.max(0, inner - visibleWidth(line)))} ${edge("│")}`),
		edge(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
	];
}

function paintSpeaker(id: SpeakerId, theme: Theme): string {
	const sp = SPEAKERS[id];
	return sp ? paint(sp.rgb, theme.bold(sp.name)) : theme.bold(id);
}

export function renderBanner(
	info: { topic: string; rounds: number; format?: Format; guest?: SpeakerId; cast?: SpeakerId[] },
	theme: Theme,
): Component {
	const format = info.format ?? FORMAT;
	const ids = info.cast && info.cast.length > 0 ? info.cast : SPEAKER_IDS;

	if (format === "podcast") {
		const guestId = info.guest ?? ids[0];
		return lines((width) => [
			"",
			...card(width, MODERATOR.rgb, theme.bold("本期播客"), theme.fg("dim", "Agora · AI 模拟 · 非本人言论"), [
				"",
				theme.bold(info.topic),
				"",
				theme.fg("muted", "嘉宾 ") + paintSpeaker(guestId, theme),
				theme.fg("muted", `主持人 ${MODERATOR.name} · 共 ${info.rounds} 个问题`),
				"",
			]),
		]);
	}

	if (format === "learn") {
		const guestId = info.guest ?? ids[0];
		return lines((width) => [
			"",
			...card(width, MODERATOR.rgb, theme.bold("本期学习播客"), theme.fg("dim", "Agora · AI 模拟 · 非本人言论"), [
				"",
				theme.bold(info.topic),
				"",
				theme.fg("muted", "专家 ") + paintSpeaker(guestId, theme),
				theme.fg("muted", `主持人 ${MODERATOR.name} · 共 ${info.rounds} 个阶段`),
				"",
			]),
		]);
	}

	if (format === "boardroom") {
		const executives = ids.map((id) => paintSpeaker(id, theme)).join(theme.fg("dim", " · "));
		return lines((width) => [
			"",
			...card(
				width,
				MODERATOR.rgb,
				theme.bold(FORMAT_META.boardroom.title),
				theme.fg("dim", "Agora · AI 模拟 · 非本人言论"),
				[
					"",
					theme.bold(info.topic),
					"",
					theme.fg("muted", "与会高管 ") + executives,
					theme.fg("muted", `主席 ${MODERATOR.name} · 共 ${info.rounds} 项${FORMAT_META.boardroom.unit}`),
					"",
				],
			),
		]);
	}

	if (format === "pitch") {
		const founderId = ids[0];
		const investorIds = ids.slice(1);
		const investorLine = investorIds.map((id) => paintSpeaker(id, theme)).join(theme.fg("dim", " · "));
		return lines((width) => [
			"",
			...card(
				width,
				MODERATOR.rgb,
				theme.bold(FORMAT_META.pitch.title),
				theme.fg("dim", "Agora · AI 模拟 · 非本人言论"),
				[
					"",
					theme.bold(info.topic),
					"",
					theme.fg("muted", "创始人 ") + paintSpeaker(founderId, theme),
					theme.fg("muted", "投资人 ") + investorLine,
					theme.fg("muted", `主持人 ${MODERATOR.name} · 共 ${info.rounds} 轮问答 + 最终表决（${FORMAT_META.pitch.unit}）`),
					"",
				],
			),
		]);
	}

	if (format === "salon") {
		const panelists = ids.map((id) => paintSpeaker(id, theme)).join(theme.fg("dim", " · "));
		return lines((width) => [
			"",
			...card(
				width,
				MODERATOR.rgb,
				theme.bold(FORMAT_META.salon.title),
				theme.fg("dim", "Agora · AI 模拟 · 非本人言论"),
				[
					"",
					theme.bold(info.topic),
					"",
					theme.fg("muted", "沙龙嘉宾 ") + panelists,
					theme.fg("muted", `主持人 ${MODERATOR.name} · 共 ${info.rounds} ${FORMAT_META.salon.unit}`),
					"",
				],
			),
		]);
	}

	const names = ids.map((id) => paintSpeaker(id, theme));
	const versus = names.length === 2 ? [names.join(theme.fg("dim", "  VS  "))] : names;
	return lines((width) => [
		"",
		...card(width, MODERATOR.rgb, theme.bold("今晚辩题"), theme.fg("dim", "Agora · AI 模拟 · 非本人言论"), [
			"",
			theme.bold(info.topic),
			"",
			...versus,
			theme.fg("muted", `主持人 ${MODERATOR.name} · 共 ${info.rounds} 轮`),
			"",
		]),
	]);
}

export function renderQuestion(speaker: SpeakerId | undefined, question: string, theme: Theme): Component {
	const target = speaker && SPEAKERS[speaker];
	return lines((width) => [
		"",
		`${MODERATOR.icon} ${paint(MODERATOR.rgb, theme.bold(MODERATOR.name))}${target ? theme.fg("dim", " → ") + paint(target.rgb, target.name) : ""}`,
		...wrap(question, width - 3).map((line) => `${paint(MODERATOR.rgb, "┃")}  ${line}`),
		"",
	]);
}

export function renderSpeech(
	speech: { speaker: SpeakerId; text: string; round: number; rounds: number; format?: Format; phaseLabel?: string },
	speaking: boolean,
	theme: Theme,
): Component {
	const { name, icon, rgb, model } = SPEAKERS[speech.speaker];
	const format = speech.format ?? FORMAT;
	const unit = FORMAT_META[format].unit;
	const progress = speech.phaseLabel
		? `${speech.phaseLabel} · 第 ${speech.round}/${speech.rounds} ${unit}`
		: `第 ${speech.round}/${speech.rounds} ${unit}`;
	const title = `${icon} ${paint(rgb, theme.bold(name))} ${theme.fg("muted", progress)}`;
	const text = speech.text ? speech.text + (speaking ? paint(rgb, "▌") : "") : theme.fg("dim", "正在思考……");
	return lines((width) => card(width, rgb, title, theme.fg("dim", model.split("/")[1] ?? model), text.split("\n")));
}

export type SessionTelemetrySummary = {
	turns: number;
	totalTokens: number;
	totalCost: number;
	totalLatencyMs: number;
};

function formatCompactTokens(tokens: number): string {
	if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tok`;
	if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k tok`;
	return `${Math.round(tokens)} tok`;
}

function formatCompactCost(cost: number): string {
	return cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(3)}`;
}

function telemetrySuffix(telemetry: SessionTelemetrySummary | undefined, theme: Theme): string {
	if (!telemetry || telemetry.turns <= 0) return "";
	const parts = [
		formatCompactTokens(telemetry.totalTokens),
		`${(telemetry.totalLatencyMs / 1_000).toFixed(1)}s`,
	];
	if (telemetry.totalCost > 0) parts.push(formatCompactCost(telemetry.totalCost));
	return ` ${theme.fg("dim", `· ${parts.join(" · ")}`)}`;
}

function voiceStatus(voiceOn: boolean, theme: Theme): string {
	return theme.fg("dim", `${voiceOn ? "🔊 语音开" : "🔇 语音关"}（/voice 切换）`);
}

export function progressLine(
	debate: Debate,
	voiceOn: boolean,
	theme: Theme,
	telemetry?: SessionTelemetrySummary,
): string {
	const dots = Array.from({ length: debate.rounds * SPEAKER_IDS.length }, (_, i) => {
		const speech = debate.speeches[i];
		const gap = i > 0 && i % SPEAKER_IDS.length === 0 ? " " : "";
		return gap + (speech ? paint(SPEAKERS[speech.speaker].rgb, "●") : theme.fg("dim", "○"));
	}).join("");
	const status = isFinished(debate) ? "总结" : `第 ${currentRound(debate)}/${debate.rounds} 轮`;
	return `${dots}  ${theme.bold(status)}  ${voiceStatus(voiceOn, theme)}${telemetrySuffix(telemetry, theme)}`;
}

export function podcastProgressLine(
	podcast: Podcast,
	voiceOn: boolean,
	theme: Theme,
	telemetry?: SessionTelemetrySummary,
): string {
	const guestRgb = SPEAKERS[podcast.guest].rgb;
	const dots = Array.from({ length: podcast.turns }, (_, i) =>
		i < podcast.speeches.length ? paint(guestRgb, "●") : theme.fg("dim", "○"),
	).join("");
	const status = isPodcastFinished(podcast) ? "收尾" : `第 ${currentTurn(podcast)}/${podcast.turns} 问`;
	return `${dots}  ${theme.bold(status)}  ${voiceStatus(voiceOn, theme)}${telemetrySuffix(telemetry, theme)}`;
}

export function boardroomProgressLine(
	boardroom: Boardroom,
	voiceOn: boolean,
	theme: Theme,
	telemetry?: SessionTelemetrySummary,
): string {
	const castSize = Math.max(1, boardroom.cast.length);
	const dots = Array.from({ length: boardroom.rounds * castSize }, (_, i) => {
		const speech = boardroom.speeches[i];
		const gap = i > 0 && i % castSize === 0 ? " " : "";
		const rgb = speech ? SPEAKERS[speech.speaker]?.rgb ?? MODERATOR.rgb : undefined;
		return gap + (rgb ? paint(rgb, "●") : theme.fg("dim", "○"));
	}).join("");
	const round = currentBoardroomRound(boardroom);
	const status = isBoardroomFinished(boardroom)
		? "决议"
		: `第 ${round}/${boardroom.rounds} 议程（${boardroomAgenda(round, boardroom.rounds)}）`;
	return `${dots}  ${theme.bold(status)}  ${voiceStatus(voiceOn, theme)}${telemetrySuffix(telemetry, theme)}`;
}

export function pitchProgressLine(
	pitch: Pitch,
	voiceOn: boolean,
	theme: Theme,
	telemetry?: SessionTelemetrySummary,
): string {
	const investorCount = Math.max(0, pitch.cast.length - 1);
	const total = pitch.cast.length < 2 ? 0 : 1 + pitch.rounds * (investorCount + 1) + investorCount;
	const dots = Array.from({ length: total }, (_, i) => {
		const speech = pitch.speeches[i];
		const rgb = speech ? SPEAKERS[speech.speaker]?.rgb ?? MODERATOR.rgb : undefined;
		return rgb ? paint(rgb, "●") : theme.fg("dim", "○");
	}).join("");
	let status: string;
	if (isPitchFinished(pitch)) {
		status = "总结";
	} else {
		const phase = currentPitchPhase(pitch);
		if (phase === "pitch") status = "创始人路演";
		else if (phase === "qa") status = `问答第 ${currentPitchQaRound(pitch)}/${pitch.rounds} 轮`;
		else status = "最终表决";
	}
	return `${dots}  ${theme.bold(status)}  ${voiceStatus(voiceOn, theme)}${telemetrySuffix(telemetry, theme)}`;
}

export function learnProgressLine(
	session: LearnSession,
	voiceOn: boolean,
	theme: Theme,
	telemetry?: SessionTelemetrySummary,
): string {
	const guestRgb = SPEAKERS[session.guest]?.rgb ?? MODERATOR.rgb;
	const dots = Array.from({ length: session.turns }, (_, i) =>
		i < session.speeches.length ? paint(guestRgb, "●") : theme.fg("dim", "○"),
	).join("");
	const stage = currentLearnStage(session);
	const status = isLearnFinished(session)
		? "总结"
		: `第 ${currentLearnTurn(session)}/${session.turns} 步 · ${stage.name}`;
	return `${dots}  ${theme.bold(status)}  ${voiceStatus(voiceOn, theme)}${telemetrySuffix(telemetry, theme)}`;
}

export function salonProgressLine(
	salon: Salon,
	voiceOn: boolean,
	theme: Theme,
	telemetry?: SessionTelemetrySummary,
): string {
	const castSize = salon.cast.length;
	const dots = Array.from({ length: salon.rounds * castSize }, (_, i) => {
		const speech = salon.speeches[i];
		const gap = i > 0 && i % castSize === 0 ? " " : "";
		const rgb = speech ? SPEAKERS[speech.speaker]?.rgb ?? MODERATOR.rgb : undefined;
		return gap + (rgb ? paint(rgb, "●") : theme.fg("dim", "○"));
	}).join("");
	const round = currentSalonRound(salon);
	const status = isSalonFinished(salon)
		? "总结"
		: `第 ${round}/${salon.rounds} 轮（${salonPhase(round, salon.rounds)}）`;
	return `${dots}  ${theme.bold(status)}  ${voiceStatus(voiceOn, theme)}${telemetrySuffix(telemetry, theme)}`;
}
