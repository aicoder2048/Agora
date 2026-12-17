/** 播客规则：纯函数，不依赖 Pi。 */
import type { Speech } from "./debate.ts";
import { MODERATOR, SPEAKERS, type SpeakerId } from "./speakers.ts";

export const DEFAULT_TURNS = 6;
export const MAX_TURNS = 20;

export interface Podcast {
	topic: string;
	guest: SpeakerId;
	turns: number;
	speeches: Speech[];
}

/** 解析 `/podcast [问题数] 主题`。 */
export function parsePodcastArgs(args: string): { topic: string; turns: number } {
	const match = args.trim().match(/^(?:(\d+)\s+)?([\s\S]*)$/);
	const turns = match?.[1] ? Number(match[1]) : DEFAULT_TURNS;
	const topic = match?.[2]?.trim() ?? "";
	if (!topic || /^\d+$/.test(topic)) throw new Error("请提供访谈主题，例如：/podcast 6 AI 基础设施与算力的未来");
	if (turns < 1 || turns > MAX_TURNS) throw new Error(`问题数必须在 1 到 ${MAX_TURNS} 之间`);
	return { topic, turns };
}

export function isPodcastFinished(podcast: Podcast): boolean {
	return podcast.speeches.length >= podcast.turns;
}

/** 下一个问题属于第几个（从 1 开始）。 */
export function currentTurn(podcast: Podcast): number {
	return Math.min(podcast.speeches.length + 1, podcast.turns);
}

export function assertCanInterview(podcast: Podcast | undefined, speaker: SpeakerId): asserts podcast is Podcast {
	if (!podcast) throw new Error("访谈还没有开始。请用户先输入 /podcast [问题数] 主题");
	if (isPodcastFinished(podcast)) throw new Error("全部访谈问题已经结束，请直接总结并道别，不要再调用 speak");
	if (speaker !== podcast.guest) throw new Error("这位嘉宾未参加本期播客");
}

/** 发给嘉宾的消息：主题、进度、完整对话记录和当前问题。 */
export function buildGuestMessage(podcast: Podcast, question: string): string {
	const turn = currentTurn(podcast);
	const guestName = SPEAKERS[podcast.guest].name;
	const history = podcast.speeches
		.map((s) => `[主持人] ${s.question}\n\n[${guestName}] ${s.text}`)
		.join("\n\n");
	const sessionState = [
		`访谈主题：${podcast.topic}`,
		`主持人：${MODERATOR.name}。嘉宾：${guestName}。`,
		`进度：第 ${turn} 个问题，共 ${podcast.turns} 个问题`,
	].join("\n\n");
	const transcript = history ? `此前的对话记录：\n\n${history}` : "访谈刚刚开始，还没有对话记录。";
	return [
		`<session_state>\n${sessionState}\n</session_state>`,
		`<transcript>\n${transcript}\n</transcript>`,
		`<current_question>\n现在轮到你（${guestName}）：\n\n[主持人] ${question}\n</current_question>`,
	].join("\n\n");
}

/** 告诉主持人下一步做什么。 */
export function nextPodcastStep(podcast: Podcast): string {
	if (isPodcastFinished(podcast)) return "全部访谈问题已经结束。请直接总结本次对话并向嘉宾和听众道别，不要再调用 speak。";
	const turn = currentTurn(podcast);
	const guestName = SPEAKERS[podcast.guest].name;
	return `接下来是第 ${turn}/${podcast.turns} 个问题${turn === podcast.turns ? "（最后一个问题）" : ""}，请继续向 ${guestName} 提问或追问。`;
}
