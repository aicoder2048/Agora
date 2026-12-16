import { expect, test } from "bun:test";
import { parseCast, SPEAKERS } from "../extensions/debate/speakers.ts";

test("选择辩手保留顺序，默认名单不变", () => {
	expect(parseCast()).toEqual(["trump", "obama"]);
	expect(parseCast("gu, amodei,huang")).toEqual(["gu", "amodei", "huang"]);
	expect(parseCast("rubio,vance,obama,pichai,nadella,gates")).toHaveLength(6);
});

test("拒绝空名单、重复、未注册和超出人数限制的辩手", () => {
	for (const cast of ["", "gu", "gu,", "gu, gu", "gu,constructor", "gu,moderator", "gu,obama,gates,huang,trump,rubio,vance"]) {
		expect(() => parseCast(cast)).toThrow();
	}
});

test("每位辩手都有独立的音色槽位和角色提示词", async () => {
	for (const [id, speaker] of Object.entries(SPEAKERS)) {
		expect(speaker.voice.slot).toBe(id);
		expect(await Bun.file(new URL("../" + speaker.prompt, import.meta.url)).text()).toContain(speaker.name);
	}
});

test("三位辩手各说一次才进入下一轮", () => {
	const result = Bun.spawnSync([process.execPath, "-e", `
		import {currentRound, pendingSpeakers, isFinished} from "./extensions/debate/debate.ts";
		const d = { rounds: 2, speeches: [{speaker:"gu"}, {speaker:"huang"}] };
		const before = [currentRound(d), pendingSpeakers(d)];
		d.speeches.push({ speaker: "gates" });
		const after = [currentRound(d), pendingSpeakers(d)];
		d.speeches.push(...d.speeches);
		console.log(JSON.stringify([before, after, isFinished(d)]));
	`], { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, AGORA_CAST: "gu,huang,gates" } });
	expect(result.exitCode).toBe(0);
	expect(JSON.parse(result.stdout.toString())).toEqual([[1, ["gates"]], [2, ["gu", "huang", "gates"]], true]);
});
