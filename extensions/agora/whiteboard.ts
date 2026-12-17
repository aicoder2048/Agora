export type WhiteboardCategory = "claim" | "tradeoff" | "vote" | "question";

export type WhiteboardEntry = {
	id: string;
	category: WhiteboardCategory;
	text: string;
	speaker?: string;
	resolved?: boolean;
	createdAt: string;
};

const LABELS: Record<WhiteboardCategory, string> = {
	claim: "主张",
	tradeoff: "权衡",
	vote: "表决",
	question: "待解",
};
const ORDER: WhiteboardCategory[] = ["claim", "tradeoff", "vote", "question"];

export class Whiteboard {
	private entries: WhiteboardEntry[] = [];
	private counter = 0;

	add(category: WhiteboardCategory, text: string, speaker?: string): WhiteboardEntry {
		if (!ORDER.includes(category)) throw new Error(`未知类别 / Unknown whiteboard category: ${category}`);
		const t = text.trim();
		if (!t) throw new Error("白板内容不能为空 / Whiteboard text must not be empty.");
		const entry: WhiteboardEntry = {
			id: `W${++this.counter}`,
			category,
			text: t,
			createdAt: new Date().toISOString(),
		};
		if (speaker?.trim()) entry.speaker = speaker.trim();
		this.entries.push(entry);
		return entry;
	}

	resolve(id: string): WhiteboardEntry {
		const entry = this.entries.find((e) => e.id === id);
		if (!entry) throw new Error(`未找到白板条目 / Whiteboard entry not found: ${id}`);
		entry.resolved = true;
		return entry;
	}

	all(): readonly WhiteboardEntry[] {
		return this.entries;
	}

	byCategory(cat: WhiteboardCategory): WhiteboardEntry[] {
		return this.entries.filter((e) => e.category === cat);
	}

	openQuestions(): WhiteboardEntry[] {
		return this.entries.filter((e) => e.category === "question" && !e.resolved);
	}

	reset(): void {
		this.entries = [];
		this.counter = 0;
	}

	formatCompactSummary(): string | undefined {
		if (this.entries.length === 0) return undefined;
		const parts: string[] = [];
		const n = (c: WhiteboardCategory) => this.byCategory(c).length;
		if (n("claim")) parts.push(`${n("claim")} 主张`);
		if (n("tradeoff")) parts.push(`${n("tradeoff")} 权衡`);
		if (n("vote")) parts.push(`${n("vote")} 表决`);
		const open = this.openQuestions().length;
		if (open) parts.push(`${open} 待解`);
		if (parts.length === 0) return `📋 白板：${this.entries.length} 条`;
		return `📋 白板：${parts.join(" · ")}`;
	}

	formatMarkdown(): string {
		if (this.entries.length === 0) return "";
		const titles: Record<WhiteboardCategory, string> = {
			claim: "主张（Claims）",
			tradeoff: "权衡（Tradeoffs）",
			vote: "表决（Votes）",
			question: "问题（Questions）",
		};
		const lines = ["## 共享白板（Whiteboard）", ""];
		for (const cat of ORDER) {
			const items = this.byCategory(cat);
			if (items.length === 0) continue;
			lines.push(`### ${titles[cat]}`, "");
			for (const e of items) {
				const who = e.speaker ? ` — ${e.speaker}` : "";
				if (cat === "question") lines.push(`- [${e.resolved ? "x" : " "}] ${e.id}: ${e.text}${who}`);
				else lines.push(`- ${e.id}: ${e.text}${who}`);
			}
			lines.push("");
		}
		return `${lines.join("\n").trimEnd()}\n`;
	}
}
