/** 辩手的模型、提示词和音色。主持人的模型在 justfile 里。 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Voice {
	voice: string;
	rate: string;
	pitch: string;
	slot: string;
	qwen: string;
}

export interface SpeakerConfig {
	name: string;
	icon: string;
	rgb: readonly [number, number, number];
	model: string;
	thinking: string;
	prompt: string;
	promptText?: string;
	voice: Voice;
}

export interface HostConfig {
	id: string;
	name: string;
	icon: string;
	rgb: readonly [number, number, number];
	voice: Voice;
	prompt?: string;
	promptText?: string;
}

export const DEFAULT_HOST: HostConfig = {
	id: "sorkin",
	name: "Andrew Ross Sorkin",
	icon: "🎤",
	rgb: [214, 168, 70] as readonly [number, number, number],
	voice: { voice: "en-US-GuyNeural", rate: "+12%", pitch: "+0Hz", slot: "moderator", qwen: "ryan" },
};

export const BUILTIN_HOSTS: Record<string, HostConfig> = {
	sorkin: DEFAULT_HOST,
	dwarkesh: {
		id: "dwarkesh",
		name: "Dwarkesh Patel",
		icon: "📖",
		rgb: [94, 179, 219] as readonly [number, number, number],
		prompt: "prompts/hosts/dwarkesh.md",
		voice: { voice: "en-US-AndrewNeural", rate: "+4%", pitch: "+0Hz", slot: "dwarkesh", qwen: "aiden" },
	},
	fridman: {
		id: "fridman",
		name: "Lex Fridman",
		icon: "🌌",
		rgb: [138, 154, 214] as readonly [number, number, number],
		prompt: "prompts/hosts/fridman.md",
		voice: { voice: "en-US-SteffanNeural", rate: "-6%", pitch: "-4Hz", slot: "fridman", qwen: "ryan" },
	},
	rogan: {
		id: "rogan",
		name: "Joe Rogan",
		icon: "🎙️",
		rgb: [219, 126, 78] as readonly [number, number, number],
		prompt: "prompts/hosts/rogan.md",
		voice: { voice: "en-US-ChristopherNeural", rate: "+2%", pitch: "-6Hz", slot: "rogan", qwen: "uncle_fu" },
	},
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const deepseek = "deepseek/deepseek-flash";
const codex = "openai-codex/gpt-6.3-astra";
const DEFAULT_MODEL = deepseek;
const DEFAULT_THINKING = "medium";
const DEFAULT_EDGE_VOICE = "en-US-AndrewNeural";
const DEFAULT_QWEN_VOICE = "ryan";
const DEFAULT_RATE = "+0%";
const DEFAULT_PITCH = "+0Hz";

export const DEFAULT_MAX_CAST = 6;

const FORBIDDEN_IDS = new Set([
	"moderator",
	"__proto__",
	"prototype",
	"constructor",
	"toString",
	"valueOf",
	"hasOwnProperty",
]);
const VALID_ID = /^[a-z0-9][a-z0-9_-]*$/;

function speaker(
	slot: string,
	name: string,
	icon: string,
	rgb: readonly [number, number, number],
	model: string,
	edge: string,
	qwen: string,
	rate = DEFAULT_RATE,
	pitch = DEFAULT_PITCH,
): SpeakerConfig {
	return {
		name,
		icon,
		rgb,
		model,
		thinking: DEFAULT_THINKING,
		prompt: `prompts/${slot}.md`,
		voice: { slot, voice: `en-US-${edge}Neural`, qwen, rate, pitch },
	};
}

export const BUILTIN_SPEAKERS = {
	trump: speaker("trump", "Donald Trump", "🔴", [224, 82, 82], deepseek, "Christopher", "uncle_fu", "+8%", "-6Hz"),
	obama: speaker("obama", "Barack Obama", "🔵", [80, 145, 235], codex, "Eric", "aiden", "-4%", "-8Hz"),
	amodei: speaker("amodei", "Dario Amodei", "🧪", [239, 150, 109], deepseek, "Brian", "ryan"),
	pichai: speaker("pichai", "Sundar Pichai", "🔍", [101, 174, 235], codex, "Andrew", "aiden"),
	hassabis: speaker("hassabis", "Demis Hassabis", "♟️", [133, 160, 255], codex, "Steffan", "ryan"),
	huang: speaker("huang", "Jensen Huang", "💻", [151, 206, 84], deepseek, "Roger", "uncle_fu"),
	nadella: speaker("nadella", "Satya Nadella", "☁️", [99, 196, 217], codex, "Eric", "aiden"),
	zuckerberg: speaker("zuckerberg", "Mark Zuckerberg", "🕶️", [113, 137, 248], deepseek, "Andrew", "ryan"),
	gates: speaker("gates", "Bill Gates", "📚", [81, 184, 189], codex, "Christopher", "uncle_fu"),
	gu: speaker("gu", "Eileen Gu", "🎿", [239, 139, 185], codex, "Ava", "serena"),
	palihapitiya: speaker("palihapitiya", "Chamath Palihapitiya", "📈", [215, 160, 221], deepseek, "Brian", "aiden"),
	rubio: speaker("rubio", "Marco Rubio", "🌐", [234, 157, 105], codex, "Steffan", "ryan"),
	vance: speaker("vance", "JD Vance", "🏭", [171, 151, 230], deepseek, "Roger", "aiden"),
} satisfies Record<string, SpeakerConfig>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || !value.trim()) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function validatePersonaId(id: string): void {
	if (typeof id !== "string" || !id || id !== id.trim()) {
		throw new Error(`无效的角色 ID "${String(id)}"：不能为空或包含空白字符`);
	}
	if (id.toLowerCase() === "moderator") {
		throw new Error('无效的角色 ID "moderator"：该 ID 为主持人保留');
	}
	if (FORBIDDEN_IDS.has(id) || id in Object.prototype) {
		throw new Error(`无效的角色 ID "${id}"：不能使用保留属性名`);
	}
	if (!VALID_ID.test(id)) {
		throw new Error(`无效的角色 ID "${id}"：只能包含小写字母、数字、连字符或下划线，且不能包含空格或逗号`);
	}
}

function validateRgb(value: unknown, id: string): readonly [number, number, number] {
	if (
		!Array.isArray(value) ||
		value.length !== 3 ||
		value.some((n) => typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 255)
	) {
		throw new Error(`角色 "${id}" 的 rgb 必须是 3 个 0-255 之间的整数`);
	}
	return [value[0], value[1], value[2]] as const;
}

function validateVoice(value: unknown, id: string, base?: Voice): Voice {
	if (value !== undefined && !isPlainObject(value)) {
		throw new Error(`角色 "${id}" 的 voice 配置必须是对象`);
	}
	const raw = value ?? {};
	const pick = (field: keyof Voice, fallback: string): string => {
		if (raw[field] === undefined) return fallback;
		return assertNonEmptyString(raw[field], `角色 "${id}" 的 voice.${field}`);
	};
	return {
		slot: pick("slot", base?.slot ?? id),
		voice: pick("voice", base?.voice ?? DEFAULT_EDGE_VOICE),
		qwen: pick("qwen", base?.qwen ?? DEFAULT_QWEN_VOICE),
		rate: pick("rate", base?.rate ?? DEFAULT_RATE),
		pitch: pick("pitch", base?.pitch ?? DEFAULT_PITCH),
	};
}

export function validatePersona(id: string, raw: unknown, base?: SpeakerConfig): SpeakerConfig {
	validatePersonaId(id);
	if (!isPlainObject(raw)) {
		throw new Error(`角色 "${id}" 配置必须是一个对象`);
	}

	const name = raw.name !== undefined ? assertNonEmptyString(raw.name, `角色 "${id}" 的 name`) : base?.name;
	if (!name) throw new Error(`角色 "${id}" 缺少有效的 name`);

	const icon = raw.icon !== undefined ? assertNonEmptyString(raw.icon, `角色 "${id}" 的 icon`) : base?.icon;
	if (!icon) throw new Error(`角色 "${id}" 缺少有效的 icon`);

	const rgb = raw.rgb !== undefined ? validateRgb(raw.rgb, id) : base?.rgb;
	if (!rgb) throw new Error(`角色 "${id}" 缺少有效的 rgb`);

	const model = raw.model !== undefined
		? assertNonEmptyString(raw.model, `角色 "${id}" 的 model`)
		: (base?.model ?? DEFAULT_MODEL);

	const thinking = raw.thinking !== undefined
		? assertNonEmptyString(raw.thinking, `角色 "${id}" 的 thinking`)
		: (base?.thinking ?? DEFAULT_THINKING);

	if (raw.inlinePrompt !== undefined && typeof raw.inlinePrompt !== "boolean") {
		throw new Error(`角色 "${id}" 的 inlinePrompt 必须是布尔值`);
	}
	const rawPrompt = raw.prompt !== undefined ? assertNonEmptyString(raw.prompt, `角色 "${id}" 的 prompt`) : undefined;
	const rawPromptText = raw.promptText !== undefined
		? assertNonEmptyString(raw.promptText, `角色 "${id}" 的 promptText`)
		: undefined;

	let prompt: string;
	let promptText: string | undefined;

	if (raw.inlinePrompt === true) {
		promptText = rawPromptText ?? rawPrompt ?? base?.promptText;
		if (!promptText) {
			throw new Error(`角色 "${id}" 启用了 inlinePrompt，但缺少提示词内容`);
		}
		prompt = rawPromptText !== undefined && rawPrompt !== undefined ? rawPrompt : "";
	} else if (rawPromptText !== undefined) {
		promptText = rawPromptText;
		prompt = rawPrompt ?? base?.prompt ?? "";
	} else if (rawPrompt !== undefined) {
		prompt = rawPrompt;
		promptText = undefined;
	} else if (base) {
		prompt = base.prompt;
		promptText = base.promptText;
	} else {
		throw new Error(`角色 "${id}" 必须提供 prompt 文件路径或 promptText 内联提示词`);
	}

	const voice = validateVoice(raw.voice, id, base?.voice);
	const config: SpeakerConfig = { name, icon, rgb, model, thinking, prompt, voice };
	if (promptText !== undefined) config.promptText = promptText;
	return config;
}

function resolvePersonasPath(explicitPath: string): string {
	if (isAbsolute(explicitPath)) return explicitPath;
	const fromCwd = resolve(process.cwd(), explicitPath);
	if (existsSync(fromCwd)) return fromCwd;
	return resolve(ROOT, explicitPath);
}

function extractPersonaEntries(parsed: unknown, filePath: string): Array<[string, unknown]> {
	if (Array.isArray(parsed)) {
		return parsed.map((item, index) => {
			if (!isPlainObject(item) || typeof item.id !== "string") {
				throw new Error(`角色配置文件（${filePath}）第 ${index + 1} 项必须是包含 id 的对象`);
			}
			return [item.id, item];
		});
	}
	if (isPlainObject(parsed)) {
		if (Array.isArray(parsed.personas)) {
			return extractPersonaEntries(parsed.personas, filePath);
		}
		return Object.entries(parsed).map(([key, value]) => {
			if (isPlainObject(value) && value.id !== undefined && value.id !== key) {
				throw new Error(`角色配置 "${key}" 的字段 id="${String(value.id)}" 与键名不一致`);
			}
			return [key, value];
		});
	}
	throw new Error(`角色配置文件（${filePath}）顶层必须是角色数组或角色映射对象`);
}

export function parseModelOverrides(
	input: string | undefined,
	speakers: Record<string, SpeakerConfig> = SPEAKERS,
): Record<string, string> {
	if (!input || !input.trim()) return {};
	const overrides: Record<string, string> = {};
	const available = Object.keys(speakers).join(", ");

	for (const rawEntry of input.split(",")) {
		const entry = rawEntry.trim();
		if (!entry) {
			throw new Error('模型覆盖列表包含空项，请使用逗号分隔的 "角色ID=模型" 格式');
		}
		const eqIndex = entry.indexOf("=");
		if (eqIndex === -1) {
			throw new Error(`无效的模型覆盖项 "${entry}"：请使用 "角色ID=模型" 格式（如 huang=openai-codex/gpt-6.3-astra）`);
		}
		const id = entry.slice(0, eqIndex).trim();
		const model = entry.slice(eqIndex + 1).trim();
		if (!id) {
			throw new Error(`无效的模型覆盖项 "${entry}"：缺少角色 ID`);
		}
		if (!model) {
			throw new Error(`无效的模型覆盖项 "${entry}"：角色 "${id}" 缺少模型名称`);
		}
		if (id.toLowerCase() === "moderator") {
			throw new Error(`不能通过 AGORA_MODELS 覆盖主持人 "moderator" 的模型，请使用 moderator_model 参数；可选角色：${available}`);
		}
		if (!Object.hasOwn(speakers, id)) {
			throw new Error(`模型覆盖中存在未知角色 "${id}"，可选：${available}`);
		}
		overrides[id] = model;
	}

	return overrides;
}

export function loadSpeakers(
	personasPath?: string,
	modelOverrides = process.env.AGORA_MODELS,
): Record<string, SpeakerConfig> {
	const speakers: Record<string, SpeakerConfig> = { ...BUILTIN_SPEAKERS };
	const explicit = personasPath?.trim() || process.env.AGORA_PERSONAS?.trim();
	let filePath: string | undefined;

	if (explicit) {
		filePath = resolvePersonasPath(explicit);
		if (!existsSync(filePath)) {
			throw new Error(`找不到角色配置文件：${filePath}`);
		}
	} else {
		const defaultPath = resolve(ROOT, "personas.json");
		if (existsSync(defaultPath)) filePath = defaultPath;
	}

	if (filePath) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(filePath, "utf8"));
		} catch (error) {
			throw new Error(`角色配置文件 JSON 解析失败（${filePath}）：${(error as Error).message}`);
		}

		const entries = extractPersonaEntries(parsed, filePath);
		const seen = new Set<string>();
		for (const [id, raw] of entries) {
			if (seen.has(id)) {
				throw new Error(`角色配置文件（${filePath}）中存在重复的角色 ID "${id}"`);
			}
			seen.add(id);
			const base = Object.hasOwn(speakers, id) ? speakers[id] : undefined;
			speakers[id] = validatePersona(id, raw, base);
		}
	}

	const overrides = parseModelOverrides(modelOverrides, speakers);
	for (const [id, model] of Object.entries(overrides)) {
		speakers[id] = { ...speakers[id], model };
	}
	return speakers;
}

export const SPEAKERS: Record<string, SpeakerConfig> = loadSpeakers();

export type SpeakerId = keyof typeof SPEAKERS;

export interface ParseParticipantsOptions {
	min?: number;
	max?: number;
	speakers?: Record<string, SpeakerConfig>;
}

function parseMaxCastEnv(): number {
	const raw = process.env.AGORA_MAX_CAST?.trim();
	if (!raw) return DEFAULT_MAX_CAST;
	if (raw === "0" || raw.toLowerCase() === "unlimited" || raw.toLowerCase() === "infinity") {
		return Infinity;
	}
	const parsed = Number(raw);
	if (!Number.isInteger(parsed) || parsed < 2) {
		throw new Error(`无效的 AGORA_MAX_CAST "${raw}"：请设置大于等于 2 的整数或 unlimited`);
	}
	return parsed;
}

export function parseParticipants(
	input = "trump,obama",
	options: ParseParticipantsOptions = {},
): SpeakerId[] {
	const speakers = options.speakers ?? SPEAKERS;
	const min = options.min ?? 2;
	const max = options.max ?? Infinity;
	const ids = input.split(",").map((id) => id.trim());
	if (ids.some((id) => !id)) {
		throw new Error("参与者名单包含空项，请使用逗号分隔有效的角色 ID");
	}
	if (ids.length < min || ids.length > max) {
		throw new Error(
			Number.isFinite(max) ? `请选择 ${min} 到 ${max} 位参与者` : `请至少选择 ${min} 位参与者`,
		);
	}
	if (new Set(ids).size !== ids.length) throw new Error("请勿重复选择同一位参与者");
	for (const id of ids) {
		if (!Object.hasOwn(speakers, id)) {
			throw new Error(`未知角色 "${id}"，可选：${Object.keys(speakers).join(", ")}`);
		}
	}
	return ids;
}

function isParseOptions(
	value: ParseParticipantsOptions | Record<string, SpeakerConfig> | undefined,
): value is ParseParticipantsOptions {
	if (!value) return true;
	const keys = Object.keys(value);
	return keys.length === 0 || keys.every((k) => k === "min" || k === "max" || k === "speakers");
}

export function parseCast(
	input = "trump,obama",
	optionsOrSpeakers?: ParseParticipantsOptions | Record<string, SpeakerConfig>,
): SpeakerId[] {
	const options: ParseParticipantsOptions = isParseOptions(optionsOrSpeakers)
		? { ...optionsOrSpeakers }
		: { speakers: optionsOrSpeakers };
	return parseParticipants(input, {
		min: options.min ?? 2,
		max: options.max ?? parseMaxCastEnv(),
		speakers: options.speakers ?? SPEAKERS,
	});
}

export const FORMATS = ["debate", "podcast", "boardroom", "pitch", "learn", "salon"] as const;
export type Format = (typeof FORMATS)[number];

export function parseFormat(input = "debate"): Format {
	const format = input.trim();
	if ((FORMATS as readonly string[]).includes(format)) return format as Format;
	throw new Error(`未知格式 "${format}"，可选：${FORMATS.join(", ")}`);
}

export function parseGuest(input = "huang", speakers: Record<string, SpeakerConfig> = SPEAKERS): SpeakerId {
	const id = input.trim();
	if (!id || id.includes(",")) {
		throw new Error(`请选择 1 位嘉宾，可选：${Object.keys(speakers).join(", ")}`);
	}
	if (!Object.hasOwn(speakers, id)) {
		throw new Error(`未知嘉宾 "${id}"，可选：${Object.keys(speakers).join(", ")}`);
	}
	return id;
}

export function parseHostId(
	input = "sorkin",
	speakers: Record<string, SpeakerConfig> = SPEAKERS,
): string {
	const id = input.trim();
	if (!id || id === "sorkin" || id === "moderator") return "sorkin";
	if (Object.hasOwn(BUILTIN_HOSTS, id)) return id;
	if (Object.hasOwn(speakers, id)) return id;
	const available = [...new Set([...Object.keys(BUILTIN_HOSTS), ...Object.keys(speakers)])];
	throw new Error(`未知主持人 "${id}"，可选：${available.join(", ")}`);
}

export function resolveHost(
	input = "sorkin",
	speakers: Record<string, SpeakerConfig> = SPEAKERS,
): HostConfig {
	const id = parseHostId(input, speakers);
	if (Object.hasOwn(BUILTIN_HOSTS, id)) return BUILTIN_HOSTS[id];
	const s = speakers[id];
	const host: HostConfig = {
		id,
		name: s.name,
		icon: s.icon,
		rgb: s.rgb,
		voice: s.voice,
		prompt: s.prompt,
	};
	if (s.promptText !== undefined) host.promptText = s.promptText;
	return host;
}

export function assertHostNotInParticipants(hostId: string, ids: readonly string[]): void {
	if (hostId !== "sorkin" && ids.includes(hostId)) {
		throw new Error(`主持人 "${hostId}" 不能同时作为参与者/嘉宾，请更换 host 或 cast/guest`);
	}
}

export function buildHostAppendPrompt(root: string, host: HostConfig): string | undefined {
	if (host.id === "sorkin") return undefined;
	const rawContent = host.promptText ?? (host.prompt ? readFileSync(resolve(root, host.prompt), "utf8") : undefined);
	if (!rawContent || !rawContent.trim()) {
		throw new Error(`主持人 "${host.id}" 缺少有效的角色提示词`);
	}
	const personaContent = rawContent.trim();
	return `Host Identity Override: For this session you are NOT Andrew Ross Sorkin. You are playing ${host.name} as the host/moderator. Follow all format rules, \`speak\` tool workflow, English AI-simulation disclosure, and length limits from the base host prompt above, but speak in ${host.name}'s voice, personality, and interviewing style based on the persona profile below:\n\n${personaContent}`;
}

export const HOST_ID: string = parseHostId(process.env.AGORA_HOST, SPEAKERS);
export const MODERATOR: HostConfig = resolveHost(process.env.AGORA_HOST, SPEAKERS);

export const FORMAT: Format = parseFormat(process.env.AGORA_FORMAT);
const resolvedSpeakerIds: SpeakerId[] =
	FORMAT === "podcast" || FORMAT === "learn"
		? [parseGuest(process.env.AGORA_GUEST)]
		: FORMAT === "debate"
			? parseCast(process.env.AGORA_CAST)
			: parseParticipants(process.env.AGORA_CAST);
assertHostNotInParticipants(HOST_ID, resolvedSpeakerIds);
export const SPEAKER_IDS: SpeakerId[] = resolvedSpeakerIds;
