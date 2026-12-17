// 主持人一轮里没调用 speak 就停下时，提醒它继续。
// 有的模型会把问题当普通文字写出来就结束这一轮，节目就停在半路。

export const MAX_HOST_NUDGES = 2;

export interface HostRunOutcome {
	sessionActive: boolean;
	finished: boolean;
	concluded: boolean;
	aborted: boolean;
	spokeThisRun: boolean;
	/** 连续提醒次数；主持人一调用 speak 就清零。 */
	nudgesSoFar: number;
}

export function shouldNudgeHost(outcome: HostRunOutcome): boolean {
	if (!outcome.sessionActive || outcome.aborted) return false;
	if (outcome.finished || outcome.concluded) return false;
	if (outcome.spokeThisRun) return false;
	return outcome.nudgesSoFar < MAX_HOST_NUDGES;
}

export function buildHostNudge(): string {
	return [
		"[Flow Hint] The session is not finished, but your last turn ended without calling the speak tool, so no participant was given the floor.",
		"Call the speak tool now to hand your current question to the next participant, following the format's flow.",
		"Do not repeat the text you already said; it has been shown and recorded.",
	].join(" ");
}

/**
 * 一次 agent_settled 之后做什么。提醒了主持人，节目还会继续，所以不收尾。
 * 无头运行（studio / course）由扩展在收尾完成后自己让 pi 退出：
 * 调用方若在 agent_end 就关 stdin，pi 会立刻关机，打断语音合成和学习笔记。
 */
export function planSettle(input: { nudged: boolean; headless: boolean }): { finishEpisode: boolean; shutdown: boolean } {
	if (input.nudged) return { finishEpisode: false, shutdown: false };
	return { finishEpisode: true, shutdown: input.headless };
}
