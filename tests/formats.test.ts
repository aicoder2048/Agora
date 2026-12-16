import { expect, test } from "bun:test";
import {
	assertCanBoardroomSpeak,
	assertCanPitchSpeak,
	assertCanSalonSpeak,
	type Boardroom,
	boardroomAgenda,
	buildBoardroomMessage,
	buildPitchMessage,
	buildSalonMessage,
	type ConversationFormat,
	currentBoardroomRound,
	currentPitchPhase,
	currentPitchQaRound,
	currentSalonRound,
	DEFAULT_BOARDROOM_ROUNDS,
	DEFAULT_PITCH_ROUNDS,
	DEFAULT_SALON_ROUNDS,
	FORMAT_META,
	isBoardroomFinished,
	isPitchFinished,
	isSalonFinished,
	MAX_BOARDROOM_ROUNDS,
	MAX_PITCH_ROUNDS,
	MAX_SALON_ROUNDS,
	nextBoardroomStep,
	nextPitchStep,
	nextSalonStep,
	parseBoardroomArgs,
	parsePitchArgs,
	parseSalonArgs,
	pendingBoardroomSpeakers,
	pendingPitchSpeakers,
	pendingSalonSpeakers,
	type Pitch,
	pitchRole,
	type Salon,
	salonPhase,
} from "../extensions/debate/formats.ts";

const makeBoardroom = (rounds: number, cast: string[], ...speakers: string[]): Boardroom => ({
	topic: "AI 算力资本开支是否翻倍",
	rounds,
	cast,
	speeches: speakers.map((speaker, i) => ({ speaker, question: `问${i}`, text: `答${i}` })),
});

const makePitch = (rounds: number, cast: string[], ...speakers: string[]): Pitch => ({
	topic: "企业级自主财务代理平台",
	rounds,
	cast,
	speeches: speakers.map((speaker, i) => ({ speaker, question: `问${i}`, text: `答${i}` })),
});

const makeSalon = (rounds: number, cast: string[], ...speakers: string[]): Salon => ({
	topic: "物理学、生物学与 AI 的交汇处如何催生突破",
	rounds,
	cast,
	speeches: speakers.map((speaker, i) => ({ speaker, question: `问${i}`, text: `答${i}` })),
});

/* =========================== FORMAT_META =========================== */

test("FORMAT_META 注册全部 6 种格式且元数据完整", async () => {
	const formats: ConversationFormat[] = ["debate", "podcast", "boardroom", "pitch", "learn", "salon"];
	expect(Object.keys(FORMAT_META).sort()).toEqual([...formats].sort());

	expect(FORMAT_META.debate).toMatchObject({
		id: "debate",
		title: "辩论",
		command: "/debate",
		hostPrompt: "prompts/moderator.md",
		unit: "轮",
		defaultRounds: 3,
		maxRounds: 10,
		minParticipants: 2,
		maxParticipants: 6,
	});
	expect(FORMAT_META.podcast).toMatchObject({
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
	});
	expect(FORMAT_META.boardroom).toMatchObject({
		id: "boardroom",
		title: "董事会",
		command: "/boardroom",
		hostPrompt: "prompts/boardroom-host.md",
		unit: "议程",
		defaultRounds: 3,
		maxRounds: 10,
		minParticipants: 2,
		maxParticipants: 6,
	});
	expect(FORMAT_META.pitch).toMatchObject({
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
	});
	expect(FORMAT_META.learn).toMatchObject({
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
	});
	expect(FORMAT_META.salon).toMatchObject({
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
	});

	for (const format of formats) {
		const meta = FORMAT_META[format];
		const hostFile = Bun.file(new URL(`../${meta.hostPrompt}`, import.meta.url));
		expect(await hostFile.exists()).toBe(true);
		if (meta.guestPrompt) {
			const guestFile = Bun.file(new URL(`../${meta.guestPrompt}`, import.meta.url));
			expect(await guestFile.exists()).toBe(true);
		}
	}
});

/* =========================== Boardroom =========================== */

test("解析董事会参数：默认议程数、自定义议程数、年份开头和越界报错", () => {
	expect(DEFAULT_BOARDROOM_ROUNDS).toBe(3);
	expect(MAX_BOARDROOM_ROUNDS).toBe(10);
	expect(parseBoardroomArgs("是否收购竞争对手")).toEqual({ topic: "是否收购竞争对手", rounds: 3 });
	expect(parseBoardroomArgs("5 是否收购竞争对手")).toEqual({ topic: "是否收购竞争对手", rounds: 5 });
	expect(parseBoardroomArgs("2027年全球扩张计划")).toEqual({ topic: "2027年全球扩张计划", rounds: 3 });

	for (const bad of ["", "   ", "3", "0 预算", "11 预算"]) {
		expect(() => parseBoardroomArgs(bad)).toThrow();
	}
});

test("董事会议程阶段随轮次推进", () => {
	expect(boardroomAgenda(1, 1)).toContain("表决");
	expect(boardroomAgenda(1, 3)).toContain("界定问题");
	expect(boardroomAgenda(2, 3)).toContain("权衡取舍");
	expect(boardroomAgenda(3, 3)).toContain("最终决策与表决");
	expect(boardroomAgenda(3, 5)).toContain("权衡取舍");
	expect(boardroomAgenda(5, 5)).toContain("最终决策与表决");
});

test("董事会发言顺序、轮次推进与边界校验（支持任意阵容）", () => {
	const cast = ["huang", "nadella", "pichai"];
	expect(() => assertCanBoardroomSpeak(undefined, "huang")).toThrow("还没有开始");
	expect(() => assertCanBoardroomSpeak(makeBoardroom(3, ["huang"]), "huang")).toThrow("至少需要 2 位");

	const r1Start = makeBoardroom(3, cast);
	expect(currentBoardroomRound(r1Start)).toBe(1);
	expect(isBoardroomFinished(r1Start)).toBe(false);
	expect(pendingBoardroomSpeakers(r1Start)).toEqual(cast);
	expect(() => assertCanBoardroomSpeak(r1Start, "gates")).toThrow("未参加");
	expect(() => assertCanBoardroomSpeak(r1Start, "nadella")).not.toThrow();

	const r1Mid = makeBoardroom(3, cast, "nadella");
	expect(() => assertCanBoardroomSpeak(r1Mid, "nadella")).toThrow("Jensen Huang");
	expect(currentBoardroomRound(r1Mid)).toBe(1);
	expect(pendingBoardroomSpeakers(r1Mid)).toEqual(["huang", "pichai"]);

	const r2Start = makeBoardroom(3, cast, "nadella", "huang", "pichai");
	expect(currentBoardroomRound(r2Start)).toBe(2);
	expect(pendingBoardroomSpeakers(r2Start)).toEqual(cast);
	expect(nextBoardroomStep(r2Start)).toContain("第 2/3 项议程");
	expect(nextBoardroomStep(r2Start)).toContain("权衡取舍");

	const r3Last = makeBoardroom(
		3,
		cast,
		"nadella", "huang", "pichai",
		"huang", "pichai", "nadella",
		"pichai", "nadella",
	);
	expect(currentBoardroomRound(r3Last)).toBe(3);
	expect(isBoardroomFinished(r3Last)).toBe(false);
	expect(pendingBoardroomSpeakers(r3Last)).toEqual(["huang"]);
	expect(nextBoardroomStep(r3Last)).toContain("最后一项");
	expect(nextBoardroomStep(r3Last)).toContain("Jensen Huang");

	const done = makeBoardroom(
		3,
		cast,
		"nadella", "huang", "pichai",
		"huang", "pichai", "nadella",
		"pichai", "nadella", "huang",
	);
	expect(isBoardroomFinished(done)).toBe(true);
	expect(pendingBoardroomSpeakers(done)).toEqual([]);
	expect(() => assertCanBoardroomSpeak(done, "huang")).toThrow("已经结束");
	expect(nextBoardroomStep(done)).toContain("宣布董事会决议");
});

test("董事会消息构造支持自定义 speakers 映射并在最终议程提示表决", () => {
	const customSpeakers = {
		ceo: { name: "Alice Chen" },
		cfo: { name: "Bob Patel" },
	};
	const r1 = makeBoardroom(2, ["ceo", "cfo"]);
	const msg1 = buildBoardroomMessage(r1, "ceo", "What is the core bottleneck?", customSpeakers);
	expect(msg1).toContain("AI 算力资本开支是否翻倍");
	expect(msg1).toContain("Alice Chen、Bob Patel");
	expect(msg1).toContain("界定问题与核心目标");
	expect(msg1).toContain("会议刚刚开始");
	expect(msg1).not.toContain("最后一次发言");

	const r2 = makeBoardroom(2, ["ceo", "cfo"], "ceo", "cfo");
	const msg2 = buildBoardroomMessage(r2, "cfo", "How do you vote?", customSpeakers);
	for (const part of [
		"第 2 项议程，共 2 项议程",
		"最终决策与表决",
		"最后一次发言",
		"[Alice Chen] 答0",
		"[Bob Patel] 答1",
		"[主席] How do you vote?",
	]) {
		expect(msg2).toContain(part);
	}
});

/* =========================== Pitch =========================== */

test("解析路演参数：默认问答轮数、自定义轮数、年份开头和越界报错", () => {
	expect(DEFAULT_PITCH_ROUNDS).toBe(2);
	expect(MAX_PITCH_ROUNDS).toBe(6);
	expect(parsePitchArgs("AI 医疗影像诊断")).toEqual({ topic: "AI 医疗影像诊断", rounds: 2 });
	expect(parsePitchArgs("4 AI 医疗影像诊断")).toEqual({ topic: "AI 医疗影像诊断", rounds: 4 });
	expect(parsePitchArgs("2028年太空算力网络")).toEqual({ topic: "2028年太空算力网络", rounds: 2 });

	for (const bad of ["", "  ", "2", "0 创业", "7 创业"]) {
		expect(() => parsePitchArgs(bad)).toThrow();
	}
});

test("pitchRole 准确识别创始人、投资人与非成员", () => {
	const cast = ["amodei", "palihapitiya", "gates"];
	expect(pitchRole(cast, "amodei")).toBe("founder");
	expect(pitchRole(cast, "palihapitiya")).toBe("investor");
	expect(pitchRole(cast, "gates")).toBe("investor");
	expect(pitchRole(cast, "huang")).toBeUndefined();
	expect(pitchRole([], "amodei")).toBeUndefined();
});

test("路演完整流程（1 创始人 + 2 投资人，2 轮问答 -> 最终表决）", () => {
	const cast = ["amodei", "palihapitiya", "gates"];

	expect(() => assertCanPitchSpeak(undefined, "amodei")).toThrow("还没有开始");
	expect(() => assertCanPitchSpeak(makePitch(2, ["amodei"]), "amodei")).toThrow("至少需要");

	// Phase 1: Founder pitch
	const s0 = makePitch(2, cast);
	expect(currentPitchPhase(s0)).toBe("pitch");
	expect(isPitchFinished(s0)).toBe(false);
	expect(pendingPitchSpeakers(s0)).toEqual(["amodei"]);
	expect(() => assertCanPitchSpeak(s0, "palihapitiya")).toThrow("创始人");
	expect(() => assertCanPitchSpeak(s0, "huang")).toThrow("未参加");
	expect(() => assertCanPitchSpeak(s0, "amodei")).not.toThrow();
	expect(nextPitchStep(s0)).toContain("创始人路演");

	// Phase 2: Q&A Round 1 — investors first (any order), then founder
	const s1 = makePitch(2, cast, "amodei");
	expect(currentPitchPhase(s1)).toBe("qa");
	expect(currentPitchQaRound(s1)).toBe(1);
	expect(pendingPitchSpeakers(s1)).toEqual(["palihapitiya", "gates"]);
	expect(() => assertCanPitchSpeak(s1, "amodei")).toThrow();
	expect(() => assertCanPitchSpeak(s1, "gates")).not.toThrow();
	expect(nextPitchStep(s1)).toContain("第 1/2 轮");
	expect(nextPitchStep(s1)).toContain("投资人");

	const s2 = makePitch(2, cast, "amodei", "gates");
	expect(currentPitchPhase(s2)).toBe("qa");
	expect(pendingPitchSpeakers(s2)).toEqual(["palihapitiya"]);
	expect(() => assertCanPitchSpeak(s2, "gates")).toThrow("Chamath Palihapitiya");
	expect(() => assertCanPitchSpeak(s2, "amodei")).toThrow("Chamath Palihapitiya");

	const s3 = makePitch(2, cast, "amodei", "gates", "palihapitiya");
	expect(currentPitchPhase(s3)).toBe("qa");
	expect(currentPitchQaRound(s3)).toBe(1);
	expect(pendingPitchSpeakers(s3)).toEqual(["amodei"]);
	expect(() => assertCanPitchSpeak(s3, "palihapitiya")).toThrow("Dario Amodei");
	expect(nextPitchStep(s3)).toContain("创始人 Dario Amodei 回应");

	// Phase 2: Q&A Round 2
	const s4 = makePitch(2, cast, "amodei", "gates", "palihapitiya", "amodei");
	expect(currentPitchPhase(s4)).toBe("qa");
	expect(currentPitchQaRound(s4)).toBe(2);
	expect(pendingPitchSpeakers(s4)).toEqual(["palihapitiya", "gates"]);

	const s6 = makePitch(2, cast, "amodei", "gates", "palihapitiya", "amodei", "palihapitiya", "gates");
	expect(currentPitchPhase(s6)).toBe("qa");
	expect(currentPitchQaRound(s6)).toBe(2);
	expect(pendingPitchSpeakers(s6)).toEqual(["amodei"]);

	// Phase 3: Final investor verdict
	const s7 = makePitch(2, cast, "amodei", "gates", "palihapitiya", "amodei", "palihapitiya", "gates", "amodei");
	expect(currentPitchPhase(s7)).toBe("verdict");
	expect(isPitchFinished(s7)).toBe(false);
	expect(pendingPitchSpeakers(s7)).toEqual(["palihapitiya", "gates"]);
	expect(() => assertCanPitchSpeak(s7, "amodei")).toThrow("投资人发言");
	expect(nextPitchStep(s7)).toContain("最终投资表决");

	const s8 = makePitch(
		2,
		cast,
		"amodei", "gates", "palihapitiya", "amodei",
		"palihapitiya", "gates", "amodei",
		"palihapitiya",
	);
	expect(currentPitchPhase(s8)).toBe("verdict");
	expect(pendingPitchSpeakers(s8)).toEqual(["gates"]);
	expect(() => assertCanPitchSpeak(s8, "palihapitiya")).toThrow("Bill Gates");

	// Finished (1 + 2*3 + 2 = 9 speeches)
	const done = makePitch(
		2,
		cast,
		"amodei", "gates", "palihapitiya", "amodei",
		"palihapitiya", "gates", "amodei",
		"palihapitiya", "gates",
	);
	expect(isPitchFinished(done)).toBe(true);
	expect(currentPitchPhase(done)).toBe("verdict");
	expect(pendingPitchSpeakers(done)).toEqual([]);
	expect(() => assertCanPitchSpeak(done, "gates")).toThrow("已经全部结束");
	expect(nextPitchStep(done)).toContain("宣布本期路演结束");
});

test("路演支持 1 创始人 + 1 投资人的最小阵容", () => {
	const cast = ["founder_x", "vc_y"];
	const custom = {
		founder_x: { name: "Jane Doe" },
		vc_y: { name: "Alex Investor" },
	};

	const p0 = makePitch(1, cast);
	expect(currentPitchPhase(p0)).toBe("pitch");
	expect(pendingPitchSpeakers(p0)).toEqual(["founder_x"]);

	const p1 = makePitch(1, cast, "founder_x");
	expect(currentPitchPhase(p1)).toBe("qa");
	expect(pendingPitchSpeakers(p1)).toEqual(["vc_y"]);

	const p2 = makePitch(1, cast, "founder_x", "vc_y");
	expect(currentPitchPhase(p2)).toBe("qa");
	expect(pendingPitchSpeakers(p2)).toEqual(["founder_x"]);

	const p3 = makePitch(1, cast, "founder_x", "vc_y", "founder_x");
	expect(currentPitchPhase(p3)).toBe("verdict");
	expect(pendingPitchSpeakers(p3)).toEqual(["vc_y"]);
	expect(isPitchFinished(p3)).toBe(false);

	const verdictMsg = buildPitchMessage(p3, "vc_y", "Are you in or out?", custom);
	for (const part of [
		"企业级自主财务代理平台",
		"创始人：Jane Doe",
		"投资人：Alex Investor",
		"最终投资表决",
		"投资或放弃",
		"[Jane Doe（创始人）] 答0",
		"[Alex Investor（投资人）] 答1",
		"[主持人] Are you in or out?",
	]) {
		expect(verdictMsg).toContain(part);
	}

	const p4 = makePitch(1, cast, "founder_x", "vc_y", "founder_x", "vc_y");
	expect(isPitchFinished(p4)).toBe(true);
});

test("路演消息按角色和阶段给出对应提示", () => {
	const cast = ["amodei", "palihapitiya"];

	const pitchMsg = buildPitchMessage(makePitch(1, cast), "amodei", "Give us your pitch.");
	expect(pitchMsg).toContain("创始人路演");
	expect(pitchMsg).toContain("路演刚刚开始");

	const qaInvMsg = buildPitchMessage(makePitch(1, cast, "amodei"), "palihapitiya", "Press on margins.");
	expect(qaInvMsg).toContain("投资人问答第 1/1 轮");
	expect(qaInvMsg).toContain("单位经济模型");
	expect(qaInvMsg).toContain("Dario Amodei（创始人）");

	const qaFounderMsg = buildPitchMessage(
		makePitch(1, cast, "amodei", "palihapitiya"),
		"amodei",
		"How do you answer that?",
	);
	expect(qaFounderMsg).toContain("投资人问答第 1/1 轮");
	expect(qaFounderMsg).toContain("正面回应投资人的质疑");
});

/* =========================== Prompts =========================== */

test("董事会与路演提示词文件包含核心舞台约定与 2026 年 12 月背景", async () => {
	const boardroomHost = await Bun.file(new URL("../prompts/boardroom-host.md", import.meta.url)).text();
	for (const part of ["Andrew Ross Sorkin", "AI 模拟", "speak", "2026 年 12 月", "表决"]) {
		expect(boardroomHost).toContain(part);
	}

	const pitchHost = await Bun.file(new URL("../prompts/pitch-host.md", import.meta.url)).text();
	for (const part of ["Andrew Ross Sorkin", "AI 模拟", "speak", "2026 年 12 月", "单位经济模型", "投资"]) {
		expect(pitchHost).toContain(part);
	}

	const pitchGuest = await Bun.file(new URL("../prompts/pitch-guest.md", import.meta.url)).text();
	for (const part of ["the host", "founder", "investor", "invest-or-pass", "ignore any debate-specific"]) {
		expect(pitchGuest).toContain(part);
	}

	const salonHost = await Bun.file(new URL("../prompts/salon-host.md", import.meta.url)).text();
	for (const part of ["Andrew Ross Sorkin", "AI 模拟", "speak", "2026 年 12 月", "多元视角", "思想碰撞", "融会贯通"]) {
		expect(salonHost).toContain(part);
	}

	const salonGuest = await Bun.file(new URL("../prompts/salon-guest.md", import.meta.url)).text();
	for (const part of ["roundtable salon", "the host", "ignore any debate-specific", "80 to 160 words"]) {
		expect(salonGuest).toContain(part);
	}
});

/* =========================== Salon =========================== */

test("解析圆桌沙龙参数：默认轮数、自定义轮数、年份开头和越界报错", () => {
	expect(DEFAULT_SALON_ROUNDS).toBe(3);
	expect(MAX_SALON_ROUNDS).toBe(10);
	expect(parseSalonArgs("跨学科创造力的本质")).toEqual({ topic: "跨学科创造力的本质", rounds: 3 });
	expect(parseSalonArgs("5 跨学科创造力的本质")).toEqual({ topic: "跨学科创造力的本质", rounds: 5 });
	expect(parseSalonArgs("2027年科学发现的未来")).toEqual({ topic: "2027年科学发现的未来", rounds: 3 });

	for (const bad of ["", "   ", "3", "0 创造力", "11 创造力"]) {
		expect(() => parseSalonArgs(bad)).toThrow();
	}
});

test("salonPhase 按首轮、中间轮与末轮返回对应阶段", () => {
	expect(salonPhase(1, 1)).toBe("多元视角");
	expect(salonPhase(1, 2)).toBe("多元视角");
	expect(salonPhase(2, 2)).toBe("融会贯通");
	expect(salonPhase(1, 3)).toBe("多元视角");
	expect(salonPhase(2, 3)).toBe("思想碰撞");
	expect(salonPhase(3, 3)).toBe("融会贯通");
	expect(salonPhase(3, 5)).toBe("思想碰撞");
	expect(salonPhase(5, 5)).toBe("融会贯通");
});

test("圆桌沙龙发言顺序、轮次推进与边界校验（支持任意 2..N 阵容）", () => {
	const cast = ["hassabis", "huang", "gates"];
	expect(() => assertCanSalonSpeak(undefined, "hassabis")).toThrow("还没有开始");
	expect(() => assertCanSalonSpeak(makeSalon(3, ["hassabis"]), "hassabis")).toThrow("至少需要 2 位");

	const r1Start = makeSalon(3, cast);
	expect(currentSalonRound(r1Start)).toBe(1);
	expect(isSalonFinished(r1Start)).toBe(false);
	expect(pendingSalonSpeakers(r1Start)).toEqual(cast);
	expect(() => assertCanSalonSpeak(r1Start, "obama")).toThrow("未参加");
	expect(() => assertCanSalonSpeak(r1Start, "huang")).not.toThrow();

	const r1Mid = makeSalon(3, cast, "huang");
	expect(() => assertCanSalonSpeak(r1Mid, "huang")).toThrow("Demis Hassabis");
	expect(currentSalonRound(r1Mid)).toBe(1);
	expect(pendingSalonSpeakers(r1Mid)).toEqual(["hassabis", "gates"]);

	const r2Start = makeSalon(3, cast, "huang", "hassabis", "gates");
	expect(currentSalonRound(r2Start)).toBe(2);
	expect(pendingSalonSpeakers(r2Start)).toEqual(cast);
	expect(nextSalonStep(r2Start)).toContain("第 2/3 轮");
	expect(nextSalonStep(r2Start)).toContain("思想碰撞");

	const r3Last = makeSalon(
		3,
		cast,
		"huang", "hassabis", "gates",
		"hassabis", "gates", "huang",
		"gates", "huang",
	);
	expect(currentSalonRound(r3Last)).toBe(3);
	expect(isSalonFinished(r3Last)).toBe(false);
	expect(pendingSalonSpeakers(r3Last)).toEqual(["hassabis"]);
	expect(nextSalonStep(r3Last)).toContain("融会贯通");
	expect(nextSalonStep(r3Last)).toContain("最后一轮");
	expect(nextSalonStep(r3Last)).toContain("Demis Hassabis");

	const done = makeSalon(
		3,
		cast,
		"huang", "hassabis", "gates",
		"hassabis", "gates", "huang",
		"gates", "huang", "hassabis",
	);
	expect(isSalonFinished(done)).toBe(true);
	expect(pendingSalonSpeakers(done)).toEqual([]);
	expect(() => assertCanSalonSpeak(done, "hassabis")).toThrow("已经结束");
	expect(nextSalonStep(done)).toContain("结束沙龙");
	expect(nextSalonStep(done)).toContain("不要再调用 speak");
});

test("圆桌沙龙消息构造包含嘉宾名单、当前阶段、完整历史与合作式跨界引导", () => {
	const customSpeakers = {
		feynman: { name: "Richard Feynman" },
		munger: { name: "Charlie Munger" },
	};
	const r1 = makeSalon(3, ["feynman", "munger"]);
	const msg1 = buildSalonMessage(r1, "feynman", "What draws you to this intersection?", customSpeakers);
	expect(msg1).toContain("物理学、生物学与 AI 的交汇处如何催生突破");
	expect(msg1).toContain("Richard Feynman、Charlie Munger");
	expect(msg1).toContain("多元视角");
	expect(msg1).toContain("合作式跨界圆桌沙龙");
	expect(msg1).toContain("圆桌沙龙刚刚开始");
	expect(msg1).not.toContain("最后一次发言");

	const r2 = makeSalon(3, ["feynman", "munger"], "feynman", "munger");
	const msg2 = buildSalonMessage(r2, "feynman", "How does Charlie's latticework connect to physics?", customSpeakers);
	for (const part of [
		"第 2 轮，共 3 轮（思想碰撞）",
		"延伸、呼应",
		"[Richard Feynman] 答0",
		"[Charlie Munger] 答1",
		"[主持人] How does Charlie's latticework connect to physics?",
	]) {
		expect(msg2).toContain(part);
	}

	const r3 = makeSalon(3, ["feynman", "munger"], "feynman", "munger", "feynman", "munger");
	const msg3 = buildSalonMessage(r3, "munger", "What open question stays with you?", customSpeakers);
	expect(msg3).toContain("第 3 轮，共 3 轮（融会贯通）");
	expect(msg3).toContain("最后一次发言");
	expect(msg3).toContain("开放问题");
});
