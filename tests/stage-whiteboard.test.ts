import { describe, expect, test } from "bun:test";
import { StageController } from "../extensions/agora/stage-control.ts";
import { Whiteboard } from "../extensions/agora/whiteboard.ts";

const SPEAKERS = ["a", "b"];

describe("StageController", () => {
	test("rebuttal cap and remaining count", () => {
		const s = new StageController();
		expect(s.grantRebuttal("a", "r1", SPEAKERS).remainingRebuttals).toBe(1);
		expect(s.grantRebuttal("b", "r2", SPEAKERS).remainingRebuttals).toBe(0);
		expect(() => s.grantRebuttal("a", "r3", SPEAKERS)).toThrow(/上限|limit/);
	});
	test("custom cap", () => {
		const s = new StageController({ maxRebuttals: 1 });
		s.grantRebuttal("a", "x", SPEAKERS);
		expect(() => s.grantRebuttal("a", "y", SPEAKERS)).toThrow();
	});
	test("invalid speaker does not consume quota", () => {
		const s = new StageController({ maxRebuttals: 1 });
		expect(() => s.grantRebuttal("zzz", "x", SPEAKERS)).toThrow(/zzz/);
		expect(s.grantRebuttal("a", "x", SPEAKERS).ok).toBe(true);
	});
	test("pending and consume", () => {
		const s = new StageController();
		expect(s.pendingRebuttal()).toBeUndefined();
		s.grantRebuttal("a", "why", SPEAKERS);
		expect(s.pendingRebuttal()).toEqual({ speaker: "a", reason: "why" });
		expect(s.consumeRebuttal()).toEqual({ speaker: "a", reason: "why" });
		expect(s.consumeRebuttal()).toBeUndefined();
		expect(s.pendingRebuttal()).toBeUndefined();
	});
	test("straw poll and pivot", () => {
		const s = new StageController();
		expect(s.callStrawPoll("Ship it?").directive).toContain("Ship it?");
		const p = s.injectPivot("Breaking", "details");
		expect(p.directive).toContain("Breaking");
		expect(p.directive).toContain("details");
		expect(() => s.callStrawPoll("  ")).toThrow();
		expect(() => s.injectPivot("")).toThrow();
		expect(s.history().map((e) => e.action)).toEqual(["call_straw_poll", "inject_pivot"]);
	});
	test("conclude blocks further actions", () => {
		const s = new StageController();
		s.grantRebuttal("a", "x", SPEAKERS);
		const c = s.conclude("consensus");
		expect(c.directive).toContain("closing summary");
		expect(s.isConcluded()).toBe(true);
		expect(s.pendingRebuttal()).toBeUndefined();
		expect(() => s.grantRebuttal("b", "y", SPEAKERS)).toThrow(/结束|concluded/);
		expect(() => s.callStrawPoll("q")).toThrow();
		expect(() => s.injectPivot("h")).toThrow();
		expect(() => s.conclude("again")).toThrow();
	});
	test("history records speaker and timestamp; reset clears", () => {
		const s = new StageController();
		s.grantRebuttal("a", "x", SPEAKERS);
		const h = s.history();
		expect(h[0]?.speaker).toBe("a");
		expect(h[0]?.timestamp).toMatch(/^\d{4}-/);
		s.conclude("done");
		s.reset();
		expect(s.isConcluded()).toBe(false);
		expect(s.history()).toHaveLength(0);
		expect(s.grantRebuttal("a", "x", SPEAKERS).remainingRebuttals).toBe(1);
	});
});

describe("Whiteboard", () => {
	test("sequential ids and validation", () => {
		const w = new Whiteboard();
		expect(w.add("claim", " X ", "a").id).toBe("W1");
		expect(w.add("tradeoff", "Y").id).toBe("W2");
		expect(w.all()[0]?.text).toBe("X");
		expect(w.all()[1]?.speaker).toBeUndefined();
		expect(() => w.add("claim", "  ")).toThrow();
	});
	test("resolve and open questions", () => {
		const w = new Whiteboard();
		const q = w.add("question", "Why?");
		w.add("question", "How?");
		expect(w.openQuestions()).toHaveLength(2);
		expect(w.resolve(q.id).resolved).toBe(true);
		expect(w.openQuestions().map((e) => e.text)).toEqual(["How?"]);
		expect(() => w.resolve("W99")).toThrow();
		expect(w.byCategory("question")).toHaveLength(2);
	});
	test("compact summary", () => {
		const w = new Whiteboard();
		expect(w.formatCompactSummary()).toBeUndefined();
		w.add("claim", "a");
		w.add("claim", "b");
		w.add("tradeoff", "c");
		w.add("vote", "d");
		w.add("question", "e");
		expect(w.formatCompactSummary()).toBe("📋 白板：2 主张 · 1 权衡 · 1 表决 · 1 待解");
	});
	test("markdown formatting and empty state", () => {
		const w = new Whiteboard();
		expect(w.formatMarkdown()).toBe("");
		w.add("claim", "AI is good", "huang");
		const q1 = w.add("question", "Cost?");
		w.add("question", "Risk?");
		w.resolve(q1.id);
		const md = w.formatMarkdown();
		expect(md).toContain("## 共享白板（Whiteboard）");
		expect(md).toContain("- W1: AI is good — huang");
		expect(md).toContain("- [x] W2: Cost?");
		expect(md).toContain("- [ ] W3: Risk?");
		expect(md).not.toContain("Tradeoffs");
	});
	test("reset restarts ids", () => {
		const w = new Whiteboard();
		w.add("claim", "a");
		w.reset();
		expect(w.all()).toHaveLength(0);
		expect(w.add("claim", "b").id).toBe("W1");
	});
});
