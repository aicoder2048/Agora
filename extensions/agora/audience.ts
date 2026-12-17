/** 观众互动队列：纯函数与状态管理，不依赖 Pi。 */

export interface AudienceQuestion {
	id: number;
	text: string;
	target?: string;
	submittedAt: number;
	asked: boolean;
}

/** 解析观众提问输入，支持可选的 `@speakerId 问题内容` 定向语法。 */
export function parseAudienceInput(raw: string): { text: string; target?: string } {
	const trimmed = raw.trim();
	if (!trimmed) throw new Error("请输入观众提问内容，例如：/ask @huang 算力电力瓶颈怎么解决？");

	const match = trimmed.match(/^@([a-zA-Z0-9_-]+)(?:[:：,，]?\s*([\s\S]*))?$/);
	if (!match) return { text: trimmed };

	const target = match[1].toLowerCase();
	const text = (match[2] ?? "").trim();
	if (!text) throw new Error(`请输入给 @${target} 的具体提问内容`);
	return { text, target };
}

function normalizeTarget(target?: string): string | undefined {
	const cleaned = target?.trim().replace(/^@/, "").toLowerCase();
	return cleaned || undefined;
}

export class AudienceQueue {
	private readonly questions: AudienceQuestion[] = [];
	private nextId = 1;

	enqueue(text: string, target?: string): AudienceQuestion {
		const explicitTarget = normalizeTarget(target);
		const parsed = explicitTarget ? { text: text.trim(), target: explicitTarget } : parseAudienceInput(text);
		if (!parsed.text) throw new Error("请输入观众提问内容，例如：/ask @huang 算力电力瓶颈怎么解决？");

		const question: AudienceQuestion = {
			id: this.nextId++,
			text: parsed.text,
			...(parsed.target ? { target: parsed.target } : {}),
			submittedAt: Date.now(),
			asked: false,
		};
		this.questions.push(question);
		return question;
	}

	peekPending(): AudienceQuestion[] {
		return this.questions.filter((q) => !q.asked);
	}

	consumeNext(): AudienceQuestion | undefined {
		const next = this.questions.find((q) => !q.asked);
		if (!next) return undefined;
		next.asked = true;
		return next;
	}

	all(): AudienceQuestion[] {
		return [...this.questions];
	}
}

/** 生成追加到主持人 `[流程提示]` 中的观众提问指令。 */
export function formatHostHint(q: AudienceQuestion, speakerName?: string): string {
	const addressee = speakerName?.trim() || q.target;
	if (addressee) {
		return `观众提问（指定给 ${addressee}）：“${q.text}”。请在下一个问题中自然融入这个观众提问并向 ${addressee} 发问。`;
	}
	return `观众提问：“${q.text}”。请在下一个问题中自然融入这个观众提问。`;
}

/** 将节目中已采用的观众提问格式化为文字稿附录。 */
export function formatTranscriptSection(questions: AudienceQuestion[]): string {
	const asked = questions.filter((q) => q.asked);
	if (asked.length === 0) return "";
	const lines = asked.map((q, index) => {
		const prefix = q.target ? `(@${q.target}) ` : "";
		return `${index + 1}. ${prefix}${q.text}`;
	});
	return `## Audience Questions\n\n${lines.join("\n")}`;
}
