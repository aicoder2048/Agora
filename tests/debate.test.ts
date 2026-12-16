import { expect, test } from "bun:test";
import {
	assertCanSpeak, buildDebaterMessage, currentRound, type Debate, isFinished, nextStep, parseDebateArgs,
} from "../extensions/debate/debate.ts";
import type { SpeakerId } from "../extensions/debate/speakers.ts";

const debate = (rounds: number, ...speakers: SpeakerId[]): Debate => ({
	topic: "关税", rounds,
	speeches: speakers.map((speaker, i) => ({ speaker, question: `问${i}`, text: `答${i}` })),
});

test("默认三轮", () => expect(parseDebateArgs("关税好吗")).toEqual({ topic: "关税好吗", rounds: 3 }));
test("可以指定轮数", () => expect(parseDebateArgs("5 关税好吗")).toEqual({ topic: "关税好吗", rounds: 5 }));
test("以年份开头的辩题不会被当成轮数", () => expect(parseDebateArgs("2028年谁会赢").topic).toBe("2028年谁会赢"));
test("没有辩题时报错", () => {
	expect(() => parseDebateArgs("")).toThrow();
	expect(() => parseDebateArgs("3")).toThrow();
});
test("轮数越界时报错", () => {
	expect(() => parseDebateArgs("0 关税")).toThrow();
	expect(() => parseDebateArgs("11 关税")).toThrow();
});
test("辩论没开始时不能发言", () => expect(() => assertCanSpeak(undefined, "trump")).toThrow("还没有开始"));
test("同一轮不能连说两次", () => expect(() => assertCanSpeak(debate(3, "trump"), "trump")).toThrow("Obama"));
test("新一轮可以由上一轮最后发言的人先说", () =>
	expect(() => assertCanSpeak(debate(3, "trump", "obama"), "obama")).not.toThrow());
test("三轮共六次发言后结束", () => {
	expect(isFinished(debate(3, "trump", "obama", "obama", "trump", "trump"))).toBe(false);
	const done = debate(3, "trump", "obama", "obama", "trump", "trump", "obama");
	expect(isFinished(done)).toBe(true);
	expect(() => assertCanSpeak(done, "trump")).toThrow("已经结束");
	expect(nextStep(done)).toContain("总结");
});
test("两人都说完才进入下一轮", () => {
	expect(currentRound(debate(3, "trump"))).toBe(1);
	expect(currentRound(debate(3, "trump", "obama"))).toBe(2);
});
test("辩手能看到完整记录和当前问题", () => {
	const message = buildDebaterMessage(debate(1, "trump"), "obama", "您怎么看？");
	for (const part of ["关税", "[Donald Trump] 答0", "[主持人] 您怎么看？", "最后一次发言"]) expect(message).toContain(part);
});
