export type StageAction = "grant_rebuttal" | "call_straw_poll" | "inject_pivot" | "conclude";

export type StageEvent = {
	action: StageAction;
	speaker?: string;
	detail: string;
	timestamp: string;
};

type Rebuttal = { speaker: string; reason: string };

export class StageController {
	private readonly maxRebuttals: number;
	private rebuttalsGranted = 0;
	private concluded = false;
	private pending: Rebuttal | undefined;
	private events: StageEvent[] = [];

	constructor(options: { maxRebuttals?: number } = {}) {
		this.maxRebuttals = Math.max(0, options.maxRebuttals ?? 2);
	}

	private record(action: StageAction, detail: string, speaker?: string): void {
		const event: StageEvent = { action, detail, timestamp: new Date().toISOString() };
		if (speaker !== undefined) event.speaker = speaker;
		this.events.push(event);
	}

	private assertActive(): void {
		if (this.concluded) throw new Error("节目已提前结束 / Session already concluded; no further stage actions allowed.");
	}

	grantRebuttal(
		speaker: string,
		reason: string,
		validSpeakers: readonly string[],
	): { ok: true; remainingRebuttals: number; directive: string } {
		this.assertActive();
		if (!validSpeakers.includes(speaker)) {
			throw new Error(`无效发言人 / Invalid speaker "${speaker}". Valid: ${validSpeakers.join(", ")}`);
		}
		if (this.rebuttalsGranted >= this.maxRebuttals) {
			throw new Error(`反驳次数已达上限 / Rebuttal limit reached (max ${this.maxRebuttals}).`);
		}
		const trimmed = reason.trim();
		this.rebuttalsGranted++;
		this.pending = { speaker, reason: trimmed };
		this.record("grant_rebuttal", trimmed, speaker);
		const remainingRebuttals = this.maxRebuttals - this.rebuttalsGranted;
		return {
			ok: true,
			remainingRebuttals,
			directive: `Grant ${speaker} a brief rebuttal now (call speak for ${speaker}). Reason: ${trimmed}. Remaining rebuttals: ${remainingRebuttals}.`,
		};
	}

	callStrawPoll(question: string): { ok: true; directive: string } {
		this.assertActive();
		const q = question.trim();
		if (!q) throw new Error("投票问题不能为空 / Straw poll question must not be empty.");
		this.record("call_straw_poll", q);
		return {
			ok: true,
			directive: `Call a straw poll: ask every participant in turn to answer briefly (yes/no plus one-sentence reason): ${q}`,
		};
	}

	injectPivot(headline: string, detail?: string): { ok: true; directive: string } {
		this.assertActive();
		const h = headline.trim();
		if (!h) throw new Error("转折标题不能为空 / Pivot headline must not be empty.");
		const d = detail?.trim();
		this.record("inject_pivot", d ? `${h} — ${d}` : h);
		return {
			ok: true,
			directive: `Narrative pivot: announce "${h}"${d ? ` (${d})` : ""} and have participants react to it in their next turns.`,
		};
	}

	conclude(reason: string): { ok: true; directive: string } {
		this.assertActive();
		const r = reason.trim();
		this.concluded = true;
		this.pending = undefined;
		this.record("conclude", r);
		return {
			ok: true,
			directive: `Stop calling speak. Move directly to your closing summary now. Reason: ${r}`,
		};
	}

	isConcluded(): boolean {
		return this.concluded;
	}

	pendingRebuttal(): Rebuttal | undefined {
		return this.pending ? { ...this.pending } : undefined;
	}

	consumeRebuttal(): Rebuttal | undefined {
		const p = this.pending;
		this.pending = undefined;
		return p;
	}

	history(): readonly StageEvent[] {
		return this.events;
	}

	reset(): void {
		this.rebuttalsGranted = 0;
		this.concluded = false;
		this.pending = undefined;
		this.events = [];
	}
}
