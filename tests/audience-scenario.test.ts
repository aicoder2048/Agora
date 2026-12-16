import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	AudienceQueue,
	formatHostHint,
	formatTranscriptSection,
	parseAudienceInput,
} from "../extensions/debate/audience.ts";
import {
	drainRoundEvents,
	formatBreakingNews,
	formatPrivateObjectivePrompt,
	getPrivateObjective,
	injectBreakingEvent,
	loadScenario,
	type Scenario,
} from "../extensions/debate/scenario.ts";

const ROOT = resolve(import.meta.dir, "..");

describe("audience", () => {
	test("parseAudienceInput 解析普通提问并去除首尾空白", () => {
		expect(parseAudienceInput("  What about grid power?  ")).toEqual({
			text: "What about grid power?",
		});
	});

	test("parseAudienceInput 解析 @target 定向提问并规范化大小写", () => {
		expect(parseAudienceInput("@Huang What about power?")).toEqual({
			target: "huang",
			text: "What about power?",
		});
		expect(parseAudienceInput("@amodei: How do audits scale?")).toEqual({
			target: "amodei",
			text: "How do audits scale?",
		});
		expect(parseAudienceInput("@rubio，出口管制怎么执行？")).toEqual({
			target: "rubio",
			text: "出口管制怎么执行？",
		});
	});

	test("parseAudienceInput 不会把句中 @ 误判为定向目标", () => {
		expect(parseAudienceInput("Should we ask @huang about power?")).toEqual({
			text: "Should we ask @huang about power?",
		});
	});

	test("parseAudienceInput 拒绝空内容或仅有 @target 的输入", () => {
		expect(() => parseAudienceInput("")).toThrow("提问内容");
		expect(() => parseAudienceInput("   ")).toThrow("提问内容");
		expect(() => parseAudienceInput("@huang")).toThrow("具体提问内容");
		expect(() => parseAudienceInput("@huang   ")).toThrow("具体提问内容");
	});

	test("AudienceQueue 入队、查看待问与按顺序消费", () => {
		const queue = new AudienceQueue();
		expect(queue.peekPending()).toEqual([]);
		expect(queue.consumeNext()).toBeUndefined();

		const q1 = queue.enqueue("@huang What about power?");
		const q2 = queue.enqueue("  How do we prevent job loss?  ");
		const q3 = queue.enqueue("What about export rules?", "@Rubio");

		expect(q1.id).toBe(1);
		expect(q1.target).toBe("huang");
		expect(q1.text).toBe("What about power?");
		expect(q1.asked).toBe(false);
		expect(typeof q1.submittedAt).toBe("number");

		expect(q2.id).toBe(2);
		expect(q2.target).toBeUndefined();
		expect(q2.text).toBe("How do we prevent job loss?");

		expect(q3.id).toBe(3);
		expect(q3.target).toBe("rubio");

		expect(queue.peekPending().map((q) => q.id)).toEqual([1, 2, 3]);

		const first = queue.consumeNext();
		expect(first?.id).toBe(1);
		expect(first?.asked).toBe(true);
		expect(queue.peekPending().map((q) => q.id)).toEqual([2, 3]);

		expect(queue.consumeNext()?.id).toBe(2);
		expect(queue.consumeNext()?.id).toBe(3);
		expect(queue.consumeNext()).toBeUndefined();
		expect(queue.peekPending()).toEqual([]);
	});

	test("AudienceQueue.enqueue 拒绝空文本", () => {
		const queue = new AudienceQueue();
		expect(() => queue.enqueue("   ")).toThrow();
		expect(() => queue.enqueue("   ", "huang")).toThrow();
	});

	test("formatHostHint 支持指定嘉宾名称、回退到 target ID 以及不定向提问", () => {
		const queue = new AudienceQueue();
		const targeted = queue.enqueue("@huang What about power?");
		const general = queue.enqueue("How do we prevent job loss?");

		const withName = formatHostHint(targeted, "Jensen Huang");
		expect(withName).toContain("Jensen Huang");
		expect(withName).toContain("What about power?");

		const fallbackTarget = formatHostHint(targeted);
		expect(fallbackTarget).toContain("huang");
		expect(fallbackTarget).toContain("What about power?");

		const untargeted = formatHostHint(general);
		expect(untargeted).toContain("How do we prevent job loss?");
		expect(untargeted).not.toContain("指定给");
	});

	test("formatTranscriptSection 仅输出已提问的观众问题", () => {
		const queue = new AudienceQueue();
		queue.enqueue("@huang What about power?");
		queue.enqueue("How do we prevent job loss?");
		queue.enqueue("@rubio Will Congress act?");

		expect(formatTranscriptSection(queue.all())).toBe("");

		queue.consumeNext();
		queue.consumeNext();

		const section = formatTranscriptSection(queue.all());
		expect(section).toContain("## Audience Questions");
		expect(section).toContain("1. (@huang) What about power?");
		expect(section).toContain("2. How do we prevent job loss?");
		expect(section).not.toContain("Will Congress act?");
	});
});

describe("scenario", () => {
	const makeScenario = (): Scenario => ({
		title: "Test Crisis",
		briefing: "Shared public briefing.",
		objectives: {
			huang: "Secret NVIDIA objective",
			amodei: "Secret Anthropic objective",
		},
		events: [
			{ round: 2, headline: "Round 2 Leak", detail: "Draft rule leaked." },
			{ round: 3, headline: "Round 3 Release", detail: "New weights dropped." },
		],
	});

	test("loadScenario 可正确加载示例场景 scenarios/example-ai-crisis.json", async () => {
		const scenario = await loadScenario(join(ROOT, "scenarios/example-ai-crisis.json"));
		expect(scenario.title.length).toBeGreaterThan(0);
		expect(scenario.briefing.length).toBeGreaterThan(0);
		expect(Object.keys(scenario.objectives).sort()).toEqual(["amodei", "huang", "rubio"]);
		expect(scenario.events.length).toBeGreaterThanOrEqual(2);
		expect(scenario.events.map((e) => e.round)).toEqual([2, 3]);
		expect(scenario.events.every((e) => e.triggered === false)).toBe(true);
	});

	test("loadScenario 对缺失文件或非法 JSON/字段给出清晰中文报错", async () => {
		await expect(loadScenario(join(ROOT, "scenarios/does-not-exist.json"))).rejects.toThrow("无法读取场景文件");

		const dir = await mkdtemp(join(tmpdir(), "agora-scenario-"));
		try {
			const write = async (name: string, content: string) => {
				const path = join(dir, name);
				await writeFile(path, content, "utf8");
				return path;
			};

			await expect(loadScenario(await write("bad.json", "{not-json"))).rejects.toThrow("JSON 格式无效");
			await expect(loadScenario(await write("no-title.json", JSON.stringify({ briefing: "b", objectives: {}, events: [] })))).rejects.toThrow("title");
			await expect(loadScenario(await write("no-briefing.json", JSON.stringify({ title: "t", objectives: {}, events: [] })))).rejects.toThrow("briefing");
			await expect(loadScenario(await write("bad-obj.json", JSON.stringify({ title: "t", briefing: "b", objectives: { huang: "" }, events: [] })))).rejects.toThrow("objectives");
			await expect(loadScenario(await write("bad-round.json", JSON.stringify({
				title: "t", briefing: "b", objectives: {},
				events: [{ round: 0, headline: "h", detail: "d" }],
			})))).rejects.toThrow("round");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("getPrivateObjective 严格按辩手隔离私密目标且不泄露给他人", () => {
		const scenario = makeScenario();

		const huangObj = getPrivateObjective(scenario, "huang");
		const amodeiObj = getPrivateObjective(scenario, "amodei");
		const rubioObj = getPrivateObjective(scenario, "rubio");

		expect(huangObj).toBe("Secret NVIDIA objective");
		expect(huangObj).not.toContain("Anthropic");

		expect(amodeiObj).toBe("Secret Anthropic objective");
		expect(amodeiObj).not.toContain("NVIDIA");

		expect(rubioObj).toBeUndefined();
		expect(getPrivateObjective(undefined, "huang")).toBeUndefined();
		expect(getPrivateObjective(scenario, "toString")).toBeUndefined();
	});

	test("formatPrivateObjectivePrompt 包含私密目标并要求不得泄露", () => {
		const prompt = formatPrivateObjectivePrompt("Protect domestic cloud adoption");
		expect(prompt).toContain("Protect domestic cloud adoption");
		expect(prompt).toContain("仅你可见");
		expect(prompt).toContain("不要逐字复述");
		expect(formatPrivateObjectivePrompt("   ")).toBe("");
	});

	test("drainRoundEvents 按轮次触发且对同一轮幂等", () => {
		const scenario = makeScenario();

		expect(drainRoundEvents(undefined, 1)).toEqual([]);
		expect(drainRoundEvents(scenario, 1)).toEqual([]);

		const r2First = drainRoundEvents(scenario, 2);
		expect(r2First).toHaveLength(1);
		expect(r2First[0].headline).toBe("Round 2 Leak");
		expect(r2First[0].triggered).toBe(true);

		// 同一轮重复调用不会再次触发
		expect(drainRoundEvents(scenario, 2)).toEqual([]);

		const r3 = drainRoundEvents(scenario, 3);
		expect(r3).toHaveLength(1);
		expect(r3[0].headline).toBe("Round 3 Release");
		expect(drainRoundEvents(scenario, 3)).toEqual([]);
	});

	test("injectBreakingEvent 支持盘中实时注入并只触发一次", () => {
		const scenario = makeScenario();
		expect(() => injectBreakingEvent(scenario, "   ")).toThrow("标题");

		const injected = injectBreakingEvent(scenario, "TSMC halts emergency wafers", "Fab 18 paused after inspection.");
		expect(injected.headline).toBe("TSMC halts emergency wafers");
		expect(injected.detail).toBe("Fab 18 paused after inspection.");
		expect(injected.triggered).toBe(false);

		const drained = drainRoundEvents(scenario, 1);
		expect(drained).toHaveLength(1);
		expect(drained[0].headline).toBe("TSMC halts emergency wafers");
		expect(drained[0].triggered).toBe(true);

		// 后续轮次不会重复触发已消费的即时事件
		expect(drainRoundEvents(scenario, 1)).toEqual([]);
		const r2 = drainRoundEvents(scenario, 2);
		expect(r2.map((e) => e.headline)).toEqual(["Round 2 Leak"]);
	});

	test("formatBreakingNews 格式化单条与多条突发进展", () => {
		expect(formatBreakingNews([])).toBe("");
		const text = formatBreakingNews([
			{ round: 2, headline: "Rule Leaked", detail: "90-day hardware verification." },
			{ headline: "Market Halted", detail: "" },
		]);
		expect(text).toContain("[突发进展]");
		expect(text).toContain("**Rule Leaked**：90-day hardware verification.");
		expect(text).toContain("- **Market Halted**");
	});
});
