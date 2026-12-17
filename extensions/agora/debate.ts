/** 辩论规则：纯函数，不依赖 Pi。 */
import { MODERATOR, SPEAKERS, SPEAKER_IDS, type SpeakerId } from "./speakers.ts";

export const DEFAULT_ROUNDS = 3;
export const MAX_ROUNDS = 10;

export interface Speech {
	speaker: SpeakerId;
	question: string;
	text: string;
}

export interface Debate {
	topic: string;
	rounds: number;
	speeches: Speech[];
}

/** 解析 `/debate [轮数] 辩题`。 */
export function parseDebateArgs(args: string): { topic: string; rounds: number } {
	const match = args.trim().match(/^(?:(\d+)\s+)?([\s\S]*)$/);
	const rounds = match?.[1] ? Number(match[1]) : DEFAULT_ROUNDS;
	const topic = match?.[2]?.trim() ?? "";
	if (!topic || /^\d+$/.test(topic)) throw new Error("请提供辩题，例如：/debate 3 关税对普通家庭利大于弊吗？");
	if (rounds < 1 || rounds > MAX_ROUNDS) throw new Error(`轮数必须在 1 到 ${MAX_ROUNDS} 之间`);
	return { topic, rounds };
}

export function isFinished(debate: Debate): boolean {
	return debate.speeches.length >= debate.rounds * SPEAKER_IDS.length;
}

/** 下一次发言属于第几轮（从 1 开始）。 */
export function currentRound(debate: Debate): number {
	return Math.min(Math.floor(debate.speeches.length / SPEAKER_IDS.length) + 1, debate.rounds);
}

/** 本轮还没有发言的辩手。 */
export function pendingSpeakers(debate: Debate): SpeakerId[] {
	if (isFinished(debate)) return [];
	const spoken = debate.speeches.slice((currentRound(debate) - 1) * SPEAKER_IDS.length).map((s) => s.speaker);
	return SPEAKER_IDS.filter((id) => !spoken.includes(id));
}

export function assertCanSpeak(debate: Debate | undefined, speaker: SpeakerId): asserts debate is Debate {
	if (!debate) throw new Error("辩论还没有开始。请用户先输入 /debate [轮数] 辩题");
	if (isFinished(debate)) throw new Error("全部轮次已经结束，请直接总结，不要再调用 speak");
	if (!SPEAKER_IDS.includes(speaker)) throw new Error("这位辩手未参加本场辩论");
	if (!pendingSpeakers(debate).includes(speaker)) {
		const next = pendingSpeakers(debate).map((id) => SPEAKERS[id].name).join("、");
		throw new Error(`${SPEAKERS[speaker].name} 本轮已经发言，现在应该请 ${next}`);
	}
}

/** 发给辩手的消息：辩题、进度、完整记录和当前问题。 */
export function buildDebaterMessage(debate: Debate, speaker: SpeakerId, question: string): string {
	const round = currentRound(debate);
	const history = debate.speeches
		.map((s) => `[主持人 → ${SPEAKERS[s.speaker].name}] ${s.question}\n\n[${SPEAKERS[s.speaker].name}] ${s.text}`)
		.join("\n\n");
	const sessionState = [
		`辩题：${debate.topic}`,
		`主持人：${MODERATOR.name}。辩手：${SPEAKER_IDS.map((id) => SPEAKERS[id].name).join("、")}。`,
		`进度：第 ${round} 轮，共 ${debate.rounds} 轮${round === debate.rounds ? "。这是你最后一次发言" : ""}`,
	].join("\n\n");
	const transcript = history ? `此前的辩论记录：\n\n${history}` : "辩论刚刚开始，还没有人发言。";
	return [
		`<session_state>\n${sessionState}\n</session_state>`,
		`<transcript>\n${transcript}\n</transcript>`,
		`<current_question>\n现在轮到你（${SPEAKERS[speaker].name}）：\n\n[主持人] ${question}\n</current_question>`,
	].join("\n\n");
}

/** 告诉主持人下一步做什么。 */
export function nextStep(debate: Debate): string {
	if (isFinished(debate)) return "全部轮次已经结束。请直接总结并宣布辩论结束，不要再调用 speak。";
	const round = currentRound(debate);
	const next = pendingSpeakers(debate).map((id) => SPEAKERS[id].name).join(" 或 ");
	return `接下来是第 ${round}/${debate.rounds} 轮${round === debate.rounds ? "（最后一轮）" : ""}，请 ${next} 发言。`;
}
