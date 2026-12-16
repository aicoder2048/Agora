import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	assertHostNotInParticipants,
	buildHostAppendPrompt,
	BUILTIN_HOSTS,
	BUILTIN_SPEAKERS,
	DEFAULT_HOST,
	FORMATS,
	loadSpeakers,
	parseCast,
	parseFormat,
	parseGuest,
	parseHostId,
	parseModelOverrides,
	parseParticipants,
	resolveHost,
	SPEAKERS,
	validatePersona,
} from "../extensions/debate/speakers.ts";
import { resolveEpisodeGuest } from "../scripts/run-course.ts";

const ROOT = new URL("..", import.meta.url).pathname;

async function withTempDir(fn: (dir: string) => Promise<void>) {
	const dir = await mkdtemp(join(tmpdir(), "agora-personas-test-"));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

test("validatePersona 支持文件路径提示词、内联提示词、默认值与覆盖合并", () => {
	const fileBased = validatePersona("turing", {
		name: "Alan Turing",
		icon: "🧠",
		rgb: [90, 180, 240],
		prompt: "prompts/turing.md",
	});
	expect(fileBased).toEqual({
		name: "Alan Turing",
		icon: "🧠",
		rgb: [90, 180, 240],
		model: "deepseek/deepseek-flash",
		thinking: "medium",
		prompt: "prompts/turing.md",
		voice: {
			slot: "turing",
			voice: "en-US-AndrewNeural",
			qwen: "ryan",
			rate: "+0%",
			pitch: "+0Hz",
		},
	});
	expect("promptText" in fileBased).toBe(false);

	const inlineFlag = validatePersona("curie", {
		name: "Marie Curie",
		icon: "☢️",
		rgb: [120, 220, 160],
		inlinePrompt: true,
		prompt: "You are Marie Curie.",
	});
	expect(inlineFlag.prompt).toBe("");
	expect(inlineFlag.promptText).toBe("You are Marie Curie.");

	const explicitInline = validatePersona("shannon", {
		name: "Claude Shannon",
		icon: "📡",
		rgb: [200, 150, 90],
		promptText: "You are Claude Shannon.",
		voice: { rate: "+5%", qwen: "aiden" },
	});
	expect(explicitInline.prompt).toBe("");
	expect(explicitInline.promptText).toBe("You are Claude Shannon.");
	expect(explicitInline.voice.rate).toBe("+5%");
	expect(explicitInline.voice.qwen).toBe("aiden");
	expect(explicitInline.voice.slot).toBe("shannon");

	const overridden = validatePersona(
		"trump",
		{ model: "openai-codex/gpt-6.3-astra", voice: { rate: "+10%" } },
		BUILTIN_SPEAKERS.trump,
	);
	expect(overridden.name).toBe("Donald Trump");
	expect(overridden.model).toBe("openai-codex/gpt-6.3-astra");
	expect(overridden.prompt).toBe("prompts/trump.md");
	expect(overridden.voice.rate).toBe("+10%");
	expect(overridden.voice.qwen).toBe("uncle_fu");
});

test("validatePersona 拒绝非法 ID、保留键和无效字段", () => {
	const validBody = { name: "Test", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/test.md" };
	for (const badId of [
		"",
		"  ",
		"moderator",
		"Moderator",
		"constructor",
		"__proto__",
		"prototype",
		"toString",
		"hasOwnProperty",
		"bad id",
		"a,b",
		"UpperCase",
		"-leading",
	]) {
		expect(() => validatePersona(badId, validBody)).toThrow();
	}

	const invalidBodies: unknown[] = [
		null,
		[],
		"string",
		{ icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md" },
		{ name: " ", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md" },
		{ name: "A", rgb: [1, 2, 3], prompt: "prompts/a.md" },
		{ name: "A", icon: "🎭", rgb: [1, 2], prompt: "prompts/a.md" },
		{ name: "A", icon: "🎭", rgb: [-1, 2, 3], prompt: "prompts/a.md" },
		{ name: "A", icon: "🎭", rgb: [1, 256, 3], prompt: "prompts/a.md" },
		{ name: "A", icon: "🎭", rgb: [1.5, 2, 3], prompt: "prompts/a.md" },
		{ name: "A", icon: "🎭", rgb: [1, 2, 3] },
		{ name: "A", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md", model: "" },
		{ name: "A", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md", thinking: "" },
		{ name: "A", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md", inlinePrompt: "yes" },
		{ name: "A", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md", voice: "invalid" },
		{ name: "A", icon: "🎭", rgb: [1, 2, 3], prompt: "prompts/a.md", voice: { rate: "" } },
	];
	for (const body of invalidBodies) {
		expect(() => validatePersona("custom", body)).toThrow();
	}
});

test("loadSpeakers 可直接加载 personas.example.json 并与内置角色合并", () => {
	const loaded = loadSpeakers("personas.example.json");
	expect(Object.keys(loaded).length).toBe(Object.keys(BUILTIN_SPEAKERS).length + 4);
	expect(loaded.feynman.name).toBe("Richard Feynman");
	expect(loaded.feynman.promptText).toContain("Richard Feynman");
	expect(loaded.buffett.name).toBe("Warren Buffett");
	expect(loaded.buffett.prompt).toBe("prompts/buffett.md");
	expect(loaded.buffett.promptText).toContain("Warren Buffett");
	expect(loaded.munger.name).toBe("Charlie Munger");
	expect(loaded.jobs.name).toBe("Steve Jobs");
	expect(loaded.trump.name).toBe("Donald Trump");
});

test("loadSpeakers 支持数组、personas 包装对象和映射表，并校验错误文件", async () => {
	await withTempDir(async (dir) => {
		const wrappedPath = join(dir, "wrapped.json");
		await writeFile(
			wrappedPath,
			JSON.stringify({
				personas: [
					{
						id: "lovelace",
						name: "Ada Lovelace",
						icon: "📐",
						rgb: [190, 130, 230],
						promptText: "You are Ada Lovelace.",
					},
					{
						id: "obama",
						thinking: "high",
					},
				],
			}),
		);
		const wrapped = loadSpeakers(wrappedPath);
		expect(wrapped.lovelace.name).toBe("Ada Lovelace");
		expect(wrapped.obama.thinking).toBe("high");
		expect(wrapped.obama.name).toBe("Barack Obama");

		const mapPath = join(dir, "map.json");
		await writeFile(
			mapPath,
			JSON.stringify({
				munger: {
					name: "Charlie Munger",
					icon: "📖",
					rgb: [140, 170, 120],
					prompt: "prompts/munger.md",
				},
			}),
		);
		const mapped = loadSpeakers(mapPath);
		expect(mapped.munger.voice.slot).toBe("munger");

		const dupPath = join(dir, "dup.json");
		await writeFile(
			dupPath,
			JSON.stringify([
				{ id: "dup", name: "A", icon: "🅰️", rgb: [1, 2, 3], prompt: "prompts/a.md" },
				{ id: "dup", name: "B", icon: "🅱️", rgb: [4, 5, 6], prompt: "prompts/b.md" },
			]),
		);
		expect(() => loadSpeakers(dupPath)).toThrow("重复");

		const badJsonPath = join(dir, "bad.json");
		await writeFile(badJsonPath, "{ not valid json");
		expect(() => loadSpeakers(badJsonPath)).toThrow("JSON");

		const protoPath = join(dir, "proto.json");
		await writeFile(
			protoPath,
			'{"__proto__": {"name": "Evil", "icon": "💀", "rgb": [0, 0, 0], "prompt": "prompts/x.md"}}',
		);
		expect(() => loadSpeakers(protoPath)).toThrow();

		expect(() => loadSpeakers(join(dir, "missing.json"))).toThrow("找不到");
	});
});

test("parseParticipants 与 parseCast 支持任意人数参与者并保持默认 6 人上限兼容", () => {
	const allBuiltinIds = Object.keys(BUILTIN_SPEAKERS);
	expect(allBuiltinIds.length).toBeGreaterThan(6);

	expect(parseParticipants(allBuiltinIds.join(","))).toEqual(allBuiltinIds);
	expect(parseParticipants("gu,huang,gates,obama,trump,rubio,vance")).toHaveLength(7);

	const expanded = loadSpeakers("personas.example.json");
	const allExpandedIds = Object.keys(expanded);
	expect(parseParticipants(allExpandedIds.join(","), { speakers: expanded })).toEqual(allExpandedIds);
	expect(parseCast(allExpandedIds.join(","), { max: Infinity, speakers: expanded })).toEqual(allExpandedIds);

	// Default parseCast keeps 6-person ceiling for backwards compatibility with cast.test.ts
	expect(() => parseCast("gu,obama,gates,huang,trump,rubio,vance")).toThrow();
	expect(parseCast("gu,obama,gates,huang,trump,rubio,vance", { max: 7 })).toHaveLength(7);

	// Rejection cases
	for (const bad of ["", "huang", "huang,", "huang,huang", "huang,moderator", "huang,unknown", "huang,constructor"]) {
		expect(() => parseParticipants(bad)).toThrow();
	}

	// Custom guest parsing
	expect(parseGuest("feynman", expanded)).toBe("feynman");
	expect(() => parseGuest("feynman", SPEAKERS)).toThrow();
});

test("Format 支持 debate、podcast、boardroom、pitch、learn、salon，并通过环境变量生效", () => {
	expect(FORMATS).toEqual(["debate", "podcast", "boardroom", "pitch", "learn", "salon"]);
	expect(parseFormat("boardroom")).toBe("boardroom");
	expect(parseFormat(" pitch ")).toBe("pitch");
	expect(parseFormat("learn")).toBe("learn");
	expect(parseFormat("salon")).toBe("salon");
	expect(() => parseFormat("townhall")).toThrow();

	// Custom personas + boardroom with 8 participants (exceeds default 6-person debate cap)
	const boardroomProc = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { FORMAT, SPEAKER_IDS, SPEAKERS } from "./extensions/debate/speakers.ts";
			console.log(JSON.stringify({
				format: FORMAT,
				ids: SPEAKER_IDS,
				feynman: SPEAKERS.feynman?.name,
			}));
			`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_PERSONAS: "personas.example.json",
				AGORA_FORMAT: "boardroom",
				AGORA_CAST: "feynman,buffett,huang,amodei,gates,nadella,pichai,hassabis",
			},
		},
	);
	expect(boardroomProc.exitCode).toBe(0);
	expect(JSON.parse(boardroomProc.stdout.toString())).toEqual({
		format: "boardroom",
		ids: ["feynman", "buffett", "huang", "amodei", "gates", "nadella", "pichai", "hassabis"],
		feynman: "Richard Feynman",
	});

	// Debate with AGORA_MAX_CAST=unlimited allows >6 participants
	const unlimitedDebate = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { FORMAT, SPEAKER_IDS } from "./extensions/debate/speakers.ts";
			console.log(JSON.stringify([FORMAT, SPEAKER_IDS.length]));
			`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_FORMAT: "debate",
				AGORA_MAX_CAST: "unlimited",
				AGORA_CAST: "gu,obama,gates,huang,trump,rubio,vance",
			},
		},
	);
	expect(unlimitedDebate.exitCode).toBe(0);
	expect(JSON.parse(unlimitedDebate.stdout.toString())).toEqual(["debate", 7]);

	// Podcast with custom persona guest
	const customPodcast = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { FORMAT, SPEAKER_IDS, SPEAKERS } from "./extensions/debate/speakers.ts";
			console.log(JSON.stringify([FORMAT, SPEAKER_IDS, SPEAKERS[SPEAKER_IDS[0]].name]));
			`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_PERSONAS: "personas.example.json",
				AGORA_FORMAT: "podcast",
				AGORA_GUEST: "buffett",
			},
		},
	);
	expect(customPodcast.exitCode).toBe(0);
	expect(JSON.parse(customPodcast.stdout.toString())).toEqual(["podcast", ["buffett"], "Warren Buffett"]);

	// Salon with custom personas and >6 participants + host collision check
	const customSalon = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { FORMAT, SPEAKER_IDS } from "./extensions/debate/speakers.ts";
			console.log(JSON.stringify([FORMAT, SPEAKER_IDS.length]));
			`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_PERSONAS: "personas.example.json",
				AGORA_FORMAT: "salon",
				AGORA_CAST: "feynman,buffett,munger,jobs,huang,hassabis,gates",
			},
		},
	);
	expect(customSalon.exitCode).toBe(0);
	expect(JSON.parse(customSalon.stdout.toString())).toEqual(["salon", 7]);

	const salonHostCollision = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`import "./extensions/debate/speakers.ts";`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_FORMAT: "salon",
				AGORA_HOST: "huang",
				AGORA_CAST: "huang,hassabis",
			},
		},
	);
	expect(salonHostCollision.exitCode).not.toBe(0);
	expect(salonHostCollision.stderr.toString()).toContain('主持人 "huang" 不能同时作为参与者/嘉宾');
});

test("parseModelOverrides 支持单个/多个模型覆盖、空格裁剪、自定义角色与错误校验", () => {
	expect(parseModelOverrides(undefined, BUILTIN_SPEAKERS)).toEqual({});
	expect(parseModelOverrides("", BUILTIN_SPEAKERS)).toEqual({});
	expect(parseModelOverrides("   ", BUILTIN_SPEAKERS)).toEqual({});

	expect(parseModelOverrides("huang=anthropic/claude-sonnet-4-5", BUILTIN_SPEAKERS)).toEqual({
		huang: "anthropic/claude-sonnet-4-5",
	});

	expect(
		parseModelOverrides(
			" huang = openai-codex/gpt-6.3-astra , amodei = ollama/llama3:8b , obama = provider/model=v1 ",
			BUILTIN_SPEAKERS,
		),
	).toEqual({
		huang: "openai-codex/gpt-6.3-astra",
		amodei: "ollama/llama3:8b",
		obama: "provider/model=v1",
	});

	// Custom persona override
	const expanded = loadSpeakers("personas.example.json");
	expect(parseModelOverrides("feynman=anthropic/claude-opus-4-5", expanded)).toEqual({
		feynman: "anthropic/claude-opus-4-5",
	});
	const loadedWithOverride = loadSpeakers("personas.example.json", "feynman=anthropic/claude-opus-4-5");
	expect(loadedWithOverride.feynman.model).toBe("anthropic/claude-opus-4-5");
	expect(BUILTIN_SPEAKERS.huang.model).toBe("deepseek/deepseek-flash");

	// Malformed entries
	for (const bad of [
		"huang",
		"=anthropic/claude-sonnet-4-5",
		"huang=",
		"huang=   ",
		"huang=anthropic/claude-sonnet-4-5,",
		",huang=anthropic/claude-sonnet-4-5",
		"huang=anthropic/claude-sonnet-4-5,,obama=deepseek/deepseek-flash",
	]) {
		expect(() => parseModelOverrides(bad, BUILTIN_SPEAKERS)).toThrow();
	}

	// Unknown speaker ID lists available IDs
	expect(() => parseModelOverrides("unknown=openai/gpt-5", BUILTIN_SPEAKERS)).toThrow("huang");
	expect(() => parseModelOverrides("constructor=openai/gpt-5", BUILTIN_SPEAKERS)).toThrow("未知角色");

	// Moderator rejection
	expect(() => parseModelOverrides("moderator=openai/gpt-5", BUILTIN_SPEAKERS)).toThrow("moderator_model");
	expect(() => parseModelOverrides("Moderator=openai/gpt-5", BUILTIN_SPEAKERS)).toThrow("moderator_model");
});

test("AGORA_MODELS 环境变量覆盖 SPEAKERS 模型且不修改 BUILTIN_SPEAKERS", () => {
	const proc = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { BUILTIN_SPEAKERS, SPEAKERS } from "./extensions/debate/speakers.ts";
			console.log(JSON.stringify({
				active: SPEAKERS.huang.model,
				builtin: BUILTIN_SPEAKERS.huang.model,
				unchanged: SPEAKERS.trump.model,
			}));
			`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_MODELS: "huang=anthropic/claude-sonnet-4-5",
			},
		},
	);
	expect(proc.exitCode).toBe(0);
	expect(JSON.parse(proc.stdout.toString())).toEqual({
		active: "anthropic/claude-sonnet-4-5",
		builtin: "deepseek/deepseek-flash",
		unchanged: "deepseek/deepseek-flash",
	});
});

test("parseHostId 与 resolveHost 支持默认 sorkin、moderator 别名、内置/自定义角色及错误校验", () => {
	expect(parseHostId()).toBe("sorkin");
	expect(parseHostId("")).toBe("sorkin");
	expect(parseHostId("   ")).toBe("sorkin");
	expect(parseHostId("sorkin")).toBe("sorkin");
	expect(parseHostId("moderator")).toBe("sorkin");
	expect(parseHostId(" huang ")).toBe("huang");

	expect(resolveHost()).toEqual(DEFAULT_HOST);
	expect(resolveHost("sorkin")).toEqual(DEFAULT_HOST);
	expect(resolveHost("moderator")).toEqual(DEFAULT_HOST);
	expect(DEFAULT_HOST.name).toBe("Andrew Ross Sorkin");
	expect(DEFAULT_HOST.voice.slot).toBe("moderator");

	const huangHost = resolveHost("huang");
	expect(huangHost.id).toBe("huang");
	expect(huangHost.name).toBe("Jensen Huang");
	expect(huangHost.icon).toBe(BUILTIN_SPEAKERS.huang.icon);
	expect(huangHost.rgb).toEqual(BUILTIN_SPEAKERS.huang.rgb);
	expect(huangHost.voice).toEqual(BUILTIN_SPEAKERS.huang.voice);
	expect(huangHost.prompt).toBe("prompts/huang.md");

	const expanded = loadSpeakers("personas.example.json");
	expect(parseHostId("feynman", expanded)).toBe("feynman");
	const feynmanHost = resolveHost("feynman", expanded);
	expect(feynmanHost.id).toBe("feynman");
	expect(feynmanHost.name).toBe("Richard Feynman");
	expect(feynmanHost.promptText).toContain("Richard Feynman");

	expect(() => parseHostId("unknown")).toThrow('未知主持人 "unknown"');
	expect(() => parseHostId("unknown")).toThrow("sorkin");
	expect(() => parseHostId("constructor")).toThrow("未知主持人");
	expect(() => resolveHost("feynman", BUILTIN_SPEAKERS)).toThrow('未知主持人 "feynman"');
});

test("buildHostAppendPrompt 对 sorkin 返回 undefined，对内置与自定义主持人生成身份覆盖提示词", () => {
	expect(buildHostAppendPrompt(ROOT, DEFAULT_HOST)).toBeUndefined();

	const huangAppend = buildHostAppendPrompt(ROOT, resolveHost("huang"));
	expect(huangAppend).toBeDefined();
	expect(huangAppend).toContain("Host Identity Override");
	expect(huangAppend).toContain("NOT Andrew Ross Sorkin");
	expect(huangAppend).toContain("Jensen Huang");
	expect(huangAppend).toContain("`speak` tool workflow");

	const expanded = loadSpeakers("personas.example.json");
	const feynmanAppend = buildHostAppendPrompt(ROOT, resolveHost("feynman", expanded));
	expect(feynmanAppend).toBeDefined();
	expect(feynmanAppend).toContain("Richard Feynman");
	expect(feynmanAppend).toContain("NOT Andrew Ross Sorkin");
});

test("assertHostNotInParticipants 与环境变量 AGORA_HOST 生效并阻止主持人与参与者冲突", () => {
	expect(() => assertHostNotInParticipants("sorkin", ["trump", "obama"])).not.toThrow();
	expect(() => assertHostNotInParticipants("obama", ["huang", "amodei"])).not.toThrow();
	expect(() => assertHostNotInParticipants("huang", ["huang"])).toThrow("不能同时作为参与者/嘉宾");
	expect(() => assertHostNotInParticipants("obama", ["trump", "obama"])).toThrow("不能同时作为参与者/嘉宾");

	// Valid custom host in debate mode
	const obamaHostProc = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`
			import { HOST_ID, MODERATOR, SPEAKER_IDS } from "./extensions/debate/speakers.ts";
			console.log(JSON.stringify({
				hostId: HOST_ID,
				name: MODERATOR.name,
				slot: MODERATOR.voice.slot,
				speakers: SPEAKER_IDS,
			}));
			`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_FORMAT: "debate",
				AGORA_HOST: "obama",
				AGORA_CAST: "huang,amodei",
			},
		},
	);
	expect(obamaHostProc.exitCode).toBe(0);
	expect(JSON.parse(obamaHostProc.stdout.toString())).toEqual({
		hostId: "obama",
		name: "Barack Obama",
		slot: "obama",
		speakers: ["huang", "amodei"],
	});

	// Host == guest collision in podcast mode
	const collisionProc = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			`import "./extensions/debate/speakers.ts";`,
		],
		{
			cwd: ROOT,
			env: {
				...process.env,
				AGORA_FORMAT: "podcast",
				AGORA_HOST: "huang",
				AGORA_GUEST: "huang",
			},
		},
	);
	expect(collisionProc.exitCode).not.toBe(0);
	expect(collisionProc.stderr.toString()).toContain('主持人 "huang" 不能同时作为参与者/嘉宾');
});

test("resolveEpisodeGuest 在自动选人时跳过 AGORA_HOST 且拒绝显式冲突", () => {
	const ep = { number: 1, title: "Intro", summary: "Summary", suggestedGuest: "huang" };
	expect(resolveEpisodeGuest(undefined, ep, BUILTIN_SPEAKERS, "sorkin")).toBe("huang");
	expect(resolveEpisodeGuest("auto", ep, BUILTIN_SPEAKERS, "huang")).not.toBe("huang");
	expect(() => resolveEpisodeGuest("huang", ep, BUILTIN_SPEAKERS, "huang")).toThrow("不能同时作为参与者/嘉宾");
});

test("BUILTIN_HOSTS 包含 sorkin、dwarkesh、fridman、rogan 且支持 parseHostId、resolveHost 与 buildHostAppendPrompt", () => {
	expect(Object.keys(BUILTIN_HOSTS)).toEqual(["sorkin", "dwarkesh", "fridman", "rogan"]);
	expect(BUILTIN_HOSTS.sorkin).toBe(DEFAULT_HOST);

	const dedicatedHosts = [
		{ id: "dwarkesh", name: "Dwarkesh Patel", icon: "📖", slot: "dwarkesh", voice: "en-US-AndrewNeural", qwen: "aiden" },
		{ id: "fridman", name: "Lex Fridman", icon: "🌌", slot: "fridman", voice: "en-US-SteffanNeural", qwen: "ryan" },
		{ id: "rogan", name: "Joe Rogan", icon: "🎙️", slot: "rogan", voice: "en-US-ChristopherNeural", qwen: "uncle_fu" },
	] as const;

	for (const expected of dedicatedHosts) {
		expect(parseHostId(expected.id)).toBe(expected.id);
		expect(parseHostId(` ${expected.id} `)).toBe(expected.id);

		const host = resolveHost(expected.id);
		expect(host).toEqual(BUILTIN_HOSTS[expected.id]);
		expect(host.id).toBe(expected.id);
		expect(host.name).toBe(expected.name);
		expect(host.icon).toBe(expected.icon);
		expect(host.voice.slot).toBe(expected.slot);
		expect(host.voice.voice).toBe(expected.voice);
		expect(host.voice.qwen).toBe(expected.qwen);
		expect(host.prompt).toBe(`prompts/hosts/${expected.id}.md`);

		const promptPath = join(ROOT, host.prompt!);
		expect(existsSync(promptPath)).toBe(true);
		const promptContent = readFileSync(promptPath, "utf8");
		expect(promptContent).toContain(expected.name);

		const append = buildHostAppendPrompt(ROOT, host);
		expect(append).toBeDefined();
		expect(append).toContain("Host Identity Override");
		expect(append).toContain("NOT Andrew Ross Sorkin");
		expect(append).toContain(expected.name);
		expect(append).toContain("`speak` tool workflow");
	}

	// Unknown host error lists all built-in hosts and speakers
	expect(() => parseHostId("unknown")).toThrow("dwarkesh");
	expect(() => parseHostId("unknown")).toThrow("fridman");
	expect(() => parseHostId("unknown")).toThrow("rogan");
	expect(() => parseHostId("unknown")).toThrow("huang");
});

test("环境变量 AGORA_HOST 支持 dwarkesh、fridman、rogan 内置主持人", () => {
	const cases = [
		{ id: "dwarkesh", name: "Dwarkesh Patel", slot: "dwarkesh", format: "learn", extraEnv: { AGORA_GUEST: "hassabis" } },
		{ id: "fridman", name: "Lex Fridman", slot: "fridman", format: "salon", extraEnv: { AGORA_CAST: "huang,hassabis" } },
		{ id: "rogan", name: "Joe Rogan", slot: "rogan", format: "podcast", extraEnv: { AGORA_GUEST: "huang" } },
	] as const;

	for (const c of cases) {
		const proc = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				`
				import { HOST_ID, MODERATOR, buildHostAppendPrompt } from "./extensions/debate/speakers.ts";
				const append = buildHostAppendPrompt(process.cwd(), MODERATOR);
				console.log(JSON.stringify({
					hostId: HOST_ID,
					name: MODERATOR.name,
					slot: MODERATOR.voice.slot,
					hasAppend: Boolean(append && append.includes(MODERATOR.name)),
				}));
				`,
			],
			{
				cwd: ROOT,
				env: {
					...process.env,
					AGORA_FORMAT: c.format,
					AGORA_HOST: c.id,
					...c.extraEnv,
				},
			},
		);
		expect(proc.exitCode).toBe(0);
		expect(JSON.parse(proc.stdout.toString())).toEqual({
			hostId: c.id,
			name: c.name,
			slot: c.slot,
			hasAppend: true,
		});
	}
});
