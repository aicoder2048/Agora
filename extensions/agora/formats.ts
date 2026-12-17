/** 多格式对话规则与元数据注册表：纯函数，不依赖 Pi。 */
import { MODERATOR, SPEAKERS, type SpeakerId } from "./speakers.ts";

export type ConversationFormat = "debate" | "podcast" | "boardroom" | "pitch" | "learn" | "salon";

export interface FormatMeta {
	id: ConversationFormat;
	title: string;
	command: `/${ConversationFormat}`;
	hostPrompt: string;
	guestPrompt?: string;
	guestAppendPrompt?: string;
	unit: string;
	defaultRounds: number;
	maxRounds: number;
	minParticipants: number;
	maxParticipants: number;
}

export const FORMAT_META: Record<ConversationFormat, FormatMeta> = {
	debate: {
		id: "debate",
		title: "辩论",
		command: "/debate",
		hostPrompt: "prompts/moderator.md",
		unit: "轮",
		defaultRounds: 3,
		maxRounds: 10,
		minParticipants: 2,
		maxParticipants: 6,
	},
	podcast: {
		id: "podcast",
		title: "播客访谈",
		command: "/podcast",
		hostPrompt: "prompts/podcast-host.md",
		guestPrompt: "prompts/podcast-guest.md",
		unit: "问",
		defaultRounds: 6,
		maxRounds: 20,
		minParticipants: 1,
		maxParticipants: 1,
	},
	boardroom: {
		id: "boardroom",
		title: "董事会",
		command: "/boardroom",
		hostPrompt: "prompts/boardroom-host.md",
		unit: "议程",
		defaultRounds: 3,
		maxRounds: 10,
		minParticipants: 2,
		maxParticipants: 6,
	},
	pitch: {
		id: "pitch",
		title: "创业路演",
		command: "/pitch",
		hostPrompt: "prompts/pitch-host.md",
		guestPrompt: "prompts/pitch-guest.md",
		unit: "环节",
		defaultRounds: 2,
		maxRounds: 6,
		minParticipants: 2,
		maxParticipants: 6,
	},
	learn: {
		id: "learn",
		title: "学习播客",
		command: "/learn",
		hostPrompt: "prompts/learn-host.md",
		guestPrompt: "prompts/learn-guest.md",
		guestAppendPrompt: "prompts/learn-guest.md",
		unit: "步",
		defaultRounds: 8,
		maxRounds: 20,
		minParticipants: 1,
		maxParticipants: 1,
	},
	salon: {
		id: "salon",
		title: "圆桌沙龙",
		command: "/salon",
		hostPrompt: "prompts/salon-host.md",
		guestPrompt: "prompts/salon-guest.md",
		guestAppendPrompt: "prompts/salon-guest.md",
		unit: "轮",
		defaultRounds: 3,
		maxRounds: 10,
		minParticipants: 2,
		maxParticipants: Infinity,
	},
};

export interface FormatSpeech {
	speaker: string;
	question: string;
	text: string;
}

export type SpeakerNameMap = Record<string, { name: string }>;

function displayName(speaker: string, speakers: SpeakerNameMap = SPEAKERS): string {
	return Object.hasOwn(speakers, speaker) ? speakers[speaker].name : speaker;
}

function parseTopicAndCount(
	args: string,
	defaultCount: number,
	maxCount: number,
	unitLabel: string,
	example: string,
): { topic: string; rounds: number } {
	const match = args.trim().match(/^(?:(\d+)\s+)?([\s\S]*)$/);
	const rounds = match?.[1] ? Number(match[1]) : defaultCount;
	const topic = match?.[2]?.trim() ?? "";
	if (!topic || /^\d+$/.test(topic)) {
		throw new Error(`请提供主题，例如：${example}`);
	}
	if (rounds < 1 || rounds > maxCount) {
		throw new Error(`${unitLabel}数必须在 1 到 ${maxCount} 之间`);
	}
	return { topic, rounds };
}

/* =========================== Boardroom (董事会) =========================== */

export const DEFAULT_BOARDROOM_ROUNDS = FORMAT_META.boardroom.defaultRounds;
export const MAX_BOARDROOM_ROUNDS = FORMAT_META.boardroom.maxRounds;

export interface Boardroom {
	topic: string;
	rounds: number;
	cast: string[];
	speeches: FormatSpeech[];
}

/** 解析 `/boardroom [议程数] 议题`。 */
export function parseBoardroomArgs(args: string): { topic: string; rounds: number } {
	return parseTopicAndCount(
		args,
		DEFAULT_BOARDROOM_ROUNDS,
		MAX_BOARDROOM_ROUNDS,
		"议程",
		"/boardroom 3 是否应该将下一代算力预算加倍？",
	);
}

/** 根据当前轮次和总轮次返回董事会结构化议程阶段。 */
export function boardroomAgenda(round: number, totalRounds: number): string {
	if (totalRounds <= 1) return "界定问题、权衡取舍与最终表决";
	if (round <= 1) return "界定问题与核心目标";
	if (round >= totalRounds) return "最终决策与表决";
	return "权衡取舍与风险辩论";
}

export function isBoardroomFinished(boardroom: Boardroom): boolean {
	if (boardroom.cast.length === 0) return true;
	return boardroom.speeches.length >= boardroom.rounds * boardroom.cast.length;
}

/** 下一次发言属于第几项议程（从 1 开始）。 */
export function currentBoardroomRound(boardroom: Boardroom): number {
	if (boardroom.cast.length === 0) return boardroom.rounds;
	return Math.min(Math.floor(boardroom.speeches.length / boardroom.cast.length) + 1, boardroom.rounds);
}

/** 当前议程还没有发言的高管。 */
export function pendingBoardroomSpeakers(boardroom: Boardroom): string[] {
	if (isBoardroomFinished(boardroom)) return [];
	const start = (currentBoardroomRound(boardroom) - 1) * boardroom.cast.length;
	const spoken = boardroom.speeches.slice(start).map((s) => s.speaker);
	return boardroom.cast.filter((id) => !spoken.includes(id));
}

export function assertCanBoardroomSpeak(
	boardroom: Boardroom | undefined,
	speaker: string,
	speakers: SpeakerNameMap = SPEAKERS,
): asserts boardroom is Boardroom {
	if (!boardroom) throw new Error("董事会还没有开始。请用户先输入 /boardroom [议程数] 议题");
	if (boardroom.cast.length < FORMAT_META.boardroom.minParticipants) {
		throw new Error(`董事会至少需要 ${FORMAT_META.boardroom.minParticipants} 位成员`);
	}
	if (isBoardroomFinished(boardroom)) {
		throw new Error("全部议程已经结束，请直接宣布决议并总结，不要再调用 speak");
	}
	if (!boardroom.cast.includes(speaker)) {
		throw new Error("这位高管未参加本次董事会");
	}
	const pending = pendingBoardroomSpeakers(boardroom);
	if (!pending.includes(speaker)) {
		const next = pending.map((id) => displayName(id, speakers)).join("、");
		throw new Error(`${displayName(speaker, speakers)} 本议程已经发言，现在应该请 ${next}`);
	}
}

/** 发给与会高管的消息：议题、当前议程阶段、完整记录和当前问题。 */
export function buildBoardroomMessage(
	boardroom: Boardroom,
	speaker: string,
	question: string,
	speakers: SpeakerNameMap = SPEAKERS,
): string {
	const round = currentBoardroomRound(boardroom);
	const agenda = boardroomAgenda(round, boardroom.rounds);
	const history = boardroom.speeches
		.map(
			(s) =>
				`[主席 → ${displayName(s.speaker, speakers)}] ${s.question}\n\n[${displayName(s.speaker, speakers)}] ${s.text}`,
		)
		.join("\n\n");
	const closingHint =
		round === boardroom.rounds ? "。这是你最后一次发言，请明确给出你的表决立场与执行条件" : "";
	const sessionState = [
		`会议议题：${boardroom.topic}`,
		`会议主席：${MODERATOR.name}。与会高管：${boardroom.cast.map((id) => displayName(id, speakers)).join("、")}。`,
		`进度：第 ${round} 项议程，共 ${boardroom.rounds} 项议程（${agenda}）${closingHint}`,
	].join("\n\n");
	const transcript = history ? `此前的会议记录：\n\n${history}` : "会议刚刚开始，还没有人发言。";
	return [
		`<session_state>\n${sessionState}\n</session_state>`,
		`<transcript>\n${transcript}\n</transcript>`,
		`<current_question>\n现在轮到你（${displayName(speaker, speakers)}）：\n\n[主席] ${question}\n</current_question>`,
	].join("\n\n");
}

/** 告诉主席下一步做什么。 */
export function nextBoardroomStep(boardroom: Boardroom, speakers: SpeakerNameMap = SPEAKERS): string {
	if (isBoardroomFinished(boardroom)) {
		return "全部议程已经结束。请总结各方共识、核心分歧与最终表决结果，宣布董事会决议并结束会议，不要再调用 speak。";
	}
	const round = currentBoardroomRound(boardroom);
	const agenda = boardroomAgenda(round, boardroom.rounds);
	const next = pendingBoardroomSpeakers(boardroom)
		.map((id) => displayName(id, speakers))
		.join(" 或 ");
	const finalTag = round === boardroom.rounds ? "，最后一项" : "";
	return `接下来是第 ${round}/${boardroom.rounds} 项议程（${agenda}${finalTag}），请 ${next} 发言。`;
}

/* =========================== Pitch (创业路演) =========================== */

export const DEFAULT_PITCH_ROUNDS = FORMAT_META.pitch.defaultRounds;
export const MAX_PITCH_ROUNDS = FORMAT_META.pitch.maxRounds;

export type PitchRole = "founder" | "investor";
export type PitchPhase = "pitch" | "qa" | "verdict";

export interface Pitch {
	topic: string;
	/** 投资人问答轮数（总流程固定为：1 轮创始人路演 -> rounds 轮投资人问答 -> 1 轮投资人最终表决）。 */
	rounds: number;
	/** 第一位为创始人，其余为投资人。 */
	cast: string[];
	speeches: FormatSpeech[];
}

/** 解析 `/pitch [问答轮数] 创业项目`。 */
export function parsePitchArgs(args: string): { topic: string; rounds: number } {
	return parseTopicAndCount(
		args,
		DEFAULT_PITCH_ROUNDS,
		MAX_PITCH_ROUNDS,
		"问答轮",
		"/pitch 2 面向中小企业的 AI 财务自动化平台",
	);
}

/** 返回成员在路演中的角色：cast[0] 为 founder，其余为 investor；不在名单中返回 undefined。 */
export function pitchRole(cast: readonly string[], speaker: string): PitchRole | undefined {
	if (cast.length === 0) return undefined;
	if (speaker === cast[0]) return "founder";
	if (cast.slice(1).includes(speaker)) return "investor";
	return undefined;
}

function pitchInvestors(cast: readonly string[]): string[] {
	return cast.slice(1);
}

function pitchTotalSpeeches(pitch: Pitch): number {
	const investorCount = pitchInvestors(pitch.cast).length;
	if (pitch.cast.length < 2) return 0;
	// 1 (founder pitch) + rounds * (investors + 1 founder response) + investors (final verdicts)
	return 1 + pitch.rounds * (investorCount + 1) + investorCount;
}

export function isPitchFinished(pitch: Pitch): boolean {
	if (pitch.cast.length < 2) return true;
	return pitch.speeches.length >= pitchTotalSpeeches(pitch);
}

/** 当前所处的路演阶段：pitch（创始人路演）-> qa（投资人问答）-> verdict（最终表决）。 */
export function currentPitchPhase(pitch: Pitch): PitchPhase {
	const investorCount = pitchInvestors(pitch.cast).length;
	if (pitch.speeches.length === 0) return "pitch";
	const qaEnd = 1 + pitch.rounds * (investorCount + 1);
	if (pitch.speeches.length < qaEnd) return "qa";
	return "verdict";
}

/** 在 qa 阶段时返回当前是第几轮问答（从 1 开始）。 */
export function currentPitchQaRound(pitch: Pitch): number {
	const investorCount = pitchInvestors(pitch.cast).length;
	if (investorCount === 0 || pitch.speeches.length < 1) return 1;
	const qaOffset = pitch.speeches.length - 1;
	return Math.min(Math.floor(qaOffset / (investorCount + 1)) + 1, pitch.rounds);
}

/** 当前环节轮到发言的成员列表。 */
export function pendingPitchSpeakers(pitch: Pitch): string[] {
	if (isPitchFinished(pitch)) return [];
	const founder = pitch.cast[0];
	const investors = pitchInvestors(pitch.cast);
	const phase = currentPitchPhase(pitch);

	if (phase === "pitch") {
		return [founder];
	}

	if (phase === "qa") {
		const slotSize = investors.length + 1;
		const qaOffset = pitch.speeches.length - 1;
		const roundStart = 1 + Math.floor(qaOffset / slotSize) * slotSize;
		const posInRound = qaOffset % slotSize;
		if (posInRound === investors.length) {
			return [founder];
		}
		const spokenInvestors = pitch.speeches.slice(roundStart).map((s) => s.speaker);
		return investors.filter((id) => !spokenInvestors.includes(id));
	}

	// verdict phase: each investor delivers invest/pass verdict once
	const verdictStart = 1 + pitch.rounds * (investors.length + 1);
	const spokenVerdicts = pitch.speeches.slice(verdictStart).map((s) => s.speaker);
	return investors.filter((id) => !spokenVerdicts.includes(id));
}

export function assertCanPitchSpeak(
	pitch: Pitch | undefined,
	speaker: string,
	speakers: SpeakerNameMap = SPEAKERS,
): asserts pitch is Pitch {
	if (!pitch) throw new Error("路演还没有开始。请用户先输入 /pitch [问答轮数] 创业项目");
	if (pitch.cast.length < FORMAT_META.pitch.minParticipants) {
		throw new Error("路演至少需要 1 位创始人和 1 位投资人");
	}
	if (isPitchFinished(pitch)) {
		throw new Error("路演和投资人表决已经全部结束，请直接总结，不要再调用 speak");
	}
	if (!pitch.cast.includes(speaker)) {
		throw new Error("这位嘉宾未参加本场路演");
	}
	const pending = pendingPitchSpeakers(pitch);
	if (!pending.includes(speaker)) {
		const next = pending.map((id) => displayName(id, speakers)).join("、");
		const phase = currentPitchPhase(pitch);
		if (phase === "pitch") {
			throw new Error(`现在是创始人路演环节，应该先请创始人 ${next} 发言`);
		}
		if (phase === "verdict" && pitchRole(pitch.cast, speaker) === "founder") {
			throw new Error(`最终投资表决环节由投资人发言，现在应该请 ${next}`);
		}
		throw new Error(`${displayName(speaker, speakers)} 当前环节不能发言，现在应该请 ${next}`);
	}
}

function roleLabel(role: PitchRole | undefined): string {
	if (role === "founder") return "创始人";
	if (role === "investor") return "投资人";
	return "嘉宾";
}

/** 发给创始人或投资人的消息：项目、角色、当前环节指引、完整记录和当前问题。 */
export function buildPitchMessage(
	pitch: Pitch,
	speaker: string,
	question: string,
	speakers: SpeakerNameMap = SPEAKERS,
): string {
	const founder = pitch.cast[0];
	const investors = pitchInvestors(pitch.cast);
	const role = pitchRole(pitch.cast, speaker);
	const phase = currentPitchPhase(pitch);

	let phaseLine: string;
	if (phase === "pitch") {
		phaseLine = "当前环节：创始人路演（你是创始人，请清晰阐述愿景、产品、商业模式、护城河与融资需求）";
	} else if (phase === "qa") {
		const qaRound = currentPitchQaRound(pitch);
		phaseLine =
			role === "investor"
				? `当前环节：投资人问答第 ${qaRound}/${pitch.rounds} 轮（你是投资人，请围绕单位经济模型、壁垒、市场规模与核心风险尖锐追问）`
				: `当前环节：投资人问答第 ${qaRound}/${pitch.rounds} 轮（你是创始人，请正面回应投资人的质疑并给出具体依据）`;
	} else {
		phaseLine =
			"当前环节：最终投资表决（你是投资人，这是你最后一次发言，请明确给出投资或放弃的决定，并说明核心理由与估值/条款条件）";
	}

	const history = pitch.speeches
		.map((s) => {
			const name = displayName(s.speaker, speakers);
			const tag = roleLabel(pitchRole(pitch.cast, s.speaker));
			return `[主持人 → ${name}（${tag}）] ${s.question}\n\n[${name}（${tag}）] ${s.text}`;
		})
		.join("\n\n");

	const sessionState = [
		`路演项目：${pitch.topic}`,
		`主持人：${MODERATOR.name}。创始人：${displayName(founder, speakers)}。投资人：${investors.map((id) => displayName(id, speakers)).join("、")}。`,
		phaseLine,
	].join("\n\n");
	const transcript = history ? `此前的路演记录：\n\n${history}` : "路演刚刚开始，还没有人发言。";
	return [
		`<session_state>\n${sessionState}\n</session_state>`,
		`<transcript>\n${transcript}\n</transcript>`,
		`<current_question>\n现在轮到你（${displayName(speaker, speakers)}，${roleLabel(role)}）：\n\n[主持人] ${question}\n</current_question>`,
	].join("\n\n");
}

/** 告诉主持人下一步做什么。 */
export function nextPitchStep(pitch: Pitch, speakers: SpeakerNameMap = SPEAKERS): string {
	if (isPitchFinished(pitch)) {
		return "路演和投资人表决已经全部结束。请总结项目亮点、核心风险以及各位投资人的最终决定与条款，宣布本期路演结束，不要再调用 speak。";
	}
	const phase = currentPitchPhase(pitch);
	const pending = pendingPitchSpeakers(pitch);
	const next = pending.map((id) => displayName(id, speakers)).join(" 或 ");

	if (phase === "pitch") {
		return `接下来是创始人路演环节，请创始人 ${next} 阐述项目。`;
	}
	if (phase === "qa") {
		const qaRound = currentPitchQaRound(pitch);
		const isFounderTurn = pending.length === 1 && pitchRole(pitch.cast, pending[0]) === "founder";
		return isFounderTurn
			? `接下来是投资人问答第 ${qaRound}/${pitch.rounds} 轮，请创始人 ${next} 回应投资人的质疑。`
			: `接下来是投资人问答第 ${qaRound}/${pitch.rounds} 轮，请投资人 ${next} 提问或质疑。`;
	}
	return `接下来是最终投资表决环节，请投资人 ${next} 给出投资或放弃的最终决定及条款。`;
}

/* =========================== Salon (圆桌沙龙) =========================== */

export const DEFAULT_SALON_ROUNDS = FORMAT_META.salon.defaultRounds;
export const MAX_SALON_ROUNDS = FORMAT_META.salon.maxRounds;

export interface Salon {
	topic: string;
	rounds: number;
	cast: SpeakerId[];
	speeches: FormatSpeech[];
}

/** 解析 `/salon [轮数] 主题`。 */
export function parseSalonArgs(args: string): { topic: string; rounds: number } {
	return parseTopicAndCount(
		args,
		DEFAULT_SALON_ROUNDS,
		MAX_SALON_ROUNDS,
		"轮",
		"/salon 3 物理学、生物学与 AI 的交汇处如何催生突破？",
	);
}

/** 根据当前轮次和总轮次返回圆桌沙龙阶段：首轮多元视角、中段思想碰撞、末轮融会贯通。 */
export function salonPhase(round: number, rounds: number): string {
	if (round <= 1) return "多元视角";
	if (rounds >= 2 && round >= rounds) return "融会贯通";
	return "思想碰撞";
}

export function isSalonFinished(salon: Salon): boolean {
	if (salon.cast.length === 0) return true;
	return salon.speeches.length >= salon.rounds * salon.cast.length;
}

/** 下一次发言属于第几轮（从 1 开始）。 */
export function currentSalonRound(salon: Salon): number {
	if (salon.cast.length === 0) return salon.rounds;
	return Math.min(Math.floor(salon.speeches.length / salon.cast.length) + 1, salon.rounds);
}

/** 当前轮次还没有发言的沙龙嘉宾。 */
export function pendingSalonSpeakers(salon: Salon): SpeakerId[] {
	if (isSalonFinished(salon)) return [];
	const start = (currentSalonRound(salon) - 1) * salon.cast.length;
	const spoken = salon.speeches.slice(start).map((s) => s.speaker);
	return salon.cast.filter((id) => !spoken.includes(id));
}

export function assertCanSalonSpeak(
	salon: Salon | undefined,
	speaker: SpeakerId,
	speakers: SpeakerNameMap = SPEAKERS,
): asserts salon is Salon {
	if (!salon) throw new Error("圆桌沙龙还没有开始。请用户先输入 /salon [轮数] 主题");
	if (salon.cast.length < FORMAT_META.salon.minParticipants) {
		throw new Error(`圆桌沙龙至少需要 ${FORMAT_META.salon.minParticipants} 位嘉宾`);
	}
	if (isSalonFinished(salon)) {
		throw new Error("全部沙龙轮次已经结束，请直接总结并收尾，不要再调用 speak");
	}
	if (!salon.cast.includes(speaker)) {
		throw new Error("这位嘉宾未参加本次圆桌沙龙");
	}
	const pending = pendingSalonSpeakers(salon);
	if (!pending.includes(speaker)) {
		const next = pending.map((id) => displayName(id, speakers)).join("、");
		throw new Error(`${displayName(speaker, speakers)} 本轮已经发言，现在应该请 ${next}`);
	}
}

/** 发给沙龙嘉宾的消息：主题、所有嘉宾与当前阶段、完整对话历史及跨界协作提示。 */
export function buildSalonMessage(
	salon: Salon,
	speaker: SpeakerId,
	question: string,
	speakers: SpeakerNameMap = SPEAKERS,
): string {
	const round = currentSalonRound(salon);
	const phase = salonPhase(round, salon.rounds);
	const history = salon.speeches
		.map(
			(s) =>
				`[主持人 → ${displayName(s.speaker, speakers)}] ${s.question}\n\n[${displayName(s.speaker, speakers)}] ${s.text}`,
		)
		.join("\n\n");
	const phaseHint =
		round === salon.rounds && salon.rounds >= 2
			? "。这是你最后一次发言，请结合前面各位嘉宾的洞见，提炼跨界共鸣、关键启发或值得继续追问的开放问题"
			: history
				? "。这是一场合作式跨界圆桌沙龙而非辩论赛，请认真倾听并延伸、呼应或从你的学科视角丰富前面嘉宾的观点"
				: "。这是一场合作式跨界圆桌沙龙而非辩论赛，请从你独特的学科视角与经验出发，为这场对话抛砖引玉";
	const sessionState = [
		`圆桌主题：${salon.topic}`,
		`主持人：${MODERATOR.name}。沙龙嘉宾：${salon.cast.map((id) => displayName(id, speakers)).join("、")}。`,
		`进度：第 ${round} 轮，共 ${salon.rounds} 轮（${phase}）${phaseHint}`,
	].join("\n\n");
	const transcript = history ? `此前的沙龙对话：\n\n${history}` : "圆桌沙龙刚刚开始，还没有人发言。";
	return [
		`<session_state>\n${sessionState}\n</session_state>`,
		`<transcript>\n${transcript}\n</transcript>`,
		`<current_question>\n现在轮到你（${displayName(speaker, speakers)}）：\n\n[主持人] ${question}\n</current_question>`,
	].join("\n\n");
}

/** 告诉主持人下一步做什么。 */
export function nextSalonStep(salon: Salon, speakers: SpeakerNameMap = SPEAKERS): string {
	if (isSalonFinished(salon)) {
		return "全部沙龙轮次已经结束。请总结本场圆桌浮现的跨界共识、思想火花与值得继续探索的开放问题，感谢各位嘉宾并结束沙龙，不要再调用 speak。";
	}
	const round = currentSalonRound(salon);
	const phase = salonPhase(round, salon.rounds);
	const next = pendingSalonSpeakers(salon)
		.map((id) => displayName(id, speakers))
		.join(" 或 ");
	const finalTag = round === salon.rounds ? "，最后一轮" : "";
	return `接下来是第 ${round}/${salon.rounds} 轮（${phase}${finalTag}），请 ${next} 发言。`;
}
