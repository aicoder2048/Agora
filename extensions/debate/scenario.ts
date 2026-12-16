/** 私密目标与动态演进场景：纯逻辑，不依赖 Pi。 */
import { readFile } from "node:fs/promises";

export interface ScenarioEvent {
	round?: number;
	headline: string;
	detail: string;
	triggered?: boolean;
}

export interface Scenario {
	title: string;
	briefing: string;
	objectives: Record<string, string>;
	events: ScenarioEvent[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从 JSON 文件加载并校验场景配置。 */
export async function loadScenario(filePath: string): Promise<Scenario> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch (error) {
		throw new Error(`无法读取场景文件 "${filePath}"：${(error as Error).message}`);
	}

	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch (error) {
		throw new Error(`场景文件 JSON 格式无效：${(error as Error).message}`);
	}

	if (!isPlainObject(data)) throw new Error("场景文件顶层必须是一个 JSON 对象");

	const title = typeof data.title === "string" ? data.title.trim() : "";
	if (!title) throw new Error("场景缺少有效的 title（非空字符串）");

	const briefing = typeof data.briefing === "string" ? data.briefing.trim() : "";
	if (!briefing) throw new Error("场景缺少有效的 briefing（非空字符串）");

	if (!isPlainObject(data.objectives)) throw new Error("场景缺少有效的 objectives（对象）");
	const objectives: Record<string, string> = {};
	for (const [speakerId, value] of Object.entries(data.objectives)) {
		const id = speakerId.trim();
		if (!id) throw new Error("场景 objectives 包含空的辩手 ID");
		if (typeof value !== "string" || !value.trim()) {
			throw new Error(`场景 objectives["${id}"] 必须是非空字符串`);
		}
		objectives[id] = value.trim();
	}

	if (!Array.isArray(data.events)) throw new Error("场景缺少有效的 events（数组）");
	const events: ScenarioEvent[] = data.events.map((item, index) => {
		if (!isPlainObject(item)) throw new Error(`场景 events[${index}] 必须是对象`);

		const headline = typeof item.headline === "string" ? item.headline.trim() : "";
		if (!headline) throw new Error(`场景 events[${index}] 缺少有效的 headline`);

		if (typeof item.detail !== "string") throw new Error(`场景 events[${index}] 缺少有效的 detail`);
		const detail = item.detail.trim();

		let round: number | undefined;
		if (item.round !== undefined) {
			if (typeof item.round !== "number" || !Number.isInteger(item.round) || item.round < 1) {
				throw new Error(`场景 events[${index}].round 必须是大于等于 1 的整数`);
			}
			round = item.round;
		}

		if (item.triggered !== undefined && typeof item.triggered !== "boolean") {
			throw new Error(`场景 events[${index}].triggered 必须是布尔值`);
		}

		return {
			...(round !== undefined ? { round } : {}),
			headline,
			detail,
			triggered: item.triggered ?? false,
		};
	});

	return { title, briefing, objectives, events };
}

/** 仅返回指定辩手的私密目标，不会暴露其他人的目标。 */
export function getPrivateObjective(scenario: Scenario | undefined, speakerId: string): string | undefined {
	if (!scenario || !Object.hasOwn(scenario.objectives, speakerId)) return undefined;
	const objective = scenario.objectives[speakerId]?.trim();
	return objective || undefined;
}

/** 生成仅注入给单个辩手的私密目标提示词（不共享给其他辩手，也不写入公开记录）。 */
export function formatPrivateObjectivePrompt(objective: string): string {
	const goal = objective.trim();
	if (!goal) return "";
	return [
		"[私密目标 — 仅你可见，切勿向主持人、其他参与者或观众透露]",
		goal,
		"请在发言中自然地推进这一目标，不要逐字复述或暴露你拥有私密指令。",
	].join("\n");
}

/** 提取指定轮次新触发的事件（以及尚未触发的即时注入事件），并标记为已触发，确保每个事件只触发一次。 */
export function drainRoundEvents(scenario: Scenario | undefined, round: number): ScenarioEvent[] {
	if (!scenario) return [];
	const triggered: ScenarioEvent[] = [];
	for (const event of scenario.events) {
		if (event.triggered) continue;
		if (event.round === round || event.round === undefined) {
			event.triggered = true;
			triggered.push(event);
		}
	}
	return triggered;
}

/** 支持在节目进行中通过 `/event <text>` 注入突发进展。 */
export function injectBreakingEvent(scenario: Scenario, headline: string, detail = ""): ScenarioEvent {
	const cleanHeadline = headline.trim();
	if (!cleanHeadline) throw new Error("请提供突发事件标题，例如：/event 商务部发布紧急出口管制新规");
	const event: ScenarioEvent = {
		headline: cleanHeadline,
		detail: detail.trim(),
		triggered: false,
	};
	scenario.events.push(event);
	return event;
}

/** 将突发事件格式化为供主持人和后续辩手阅读的播报文本。 */
export function formatBreakingNews(events: ScenarioEvent[]): string {
	if (events.length === 0) return "";
	const lines = events.map((event) =>
		event.detail ? `- **${event.headline}**：${event.detail}` : `- **${event.headline}**`,
	);
	return `[突发进展]\n${lines.join("\n")}`;
}
