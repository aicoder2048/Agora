import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { DEFAULT_COURSE_MODEL } from "../extensions/agora/course.ts";
import { DEFAULT_CRITIC_MODEL } from "../extensions/agora/critic.ts";
import { DEFAULT_FACTCHECK_MODEL } from "../extensions/agora/factcheck.ts";
import { DEFAULT_JUDGE_MODEL } from "../extensions/agora/judge.ts";
import { DEFAULT_PRODUCER_MODEL } from "../extensions/agora/producer.ts";
import { DEFAULT_PUBLISHER_MODEL, DEFAULT_RESEARCH_MODEL } from "../extensions/agora/research-publish.ts";
import { DEFAULT_STUDY_MODEL } from "../extensions/agora/study.ts";
import {
	buildUtilityPiArgs,
	DEFAULT_UTILITY_MODEL,
	DEFAULT_UTILITY_THINKING,
	resolveUtilityModel,
	resolveUtilityThinking,
} from "../extensions/agora/utility-runner.ts";

describe("utility-runner single source of truth", () => {
	test("all 8 utility agent defaults derive from DEFAULT_UTILITY_MODEL", () => {
		expect(DEFAULT_UTILITY_MODEL).toBe("openai-codex/gpt-6.3-astra");
		expect(DEFAULT_UTILITY_THINKING).toBe("medium");
		expect(DEFAULT_JUDGE_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_FACTCHECK_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_STUDY_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_COURSE_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_PRODUCER_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_CRITIC_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_RESEARCH_MODEL).toBe(DEFAULT_UTILITY_MODEL);
		expect(DEFAULT_PUBLISHER_MODEL).toBe(DEFAULT_UTILITY_MODEL);
	});

	test("resolveUtilityModel and resolveUtilityThinking follow explicit > env > default precedence", () => {
		expect(resolveUtilityModel(undefined, {})).toBe(DEFAULT_UTILITY_MODEL);
		expect(resolveUtilityModel(undefined, { AGORA_UTILITY_MODEL: "deepseek/deepseek-flash" })).toBe(
			"deepseek/deepseek-flash",
		);
		expect(resolveUtilityModel("custom/model", { AGORA_UTILITY_MODEL: "deepseek/deepseek-flash" })).toBe(
			"custom/model",
		);
		expect(resolveUtilityModel("   ", { AGORA_UTILITY_MODEL: "  env/model  " })).toBe("env/model");

		expect(resolveUtilityThinking(undefined, {})).toBe(DEFAULT_UTILITY_THINKING);
		expect(resolveUtilityThinking(undefined, { AGORA_UTILITY_THINKING: "high" })).toBe("high");
		expect(resolveUtilityThinking("low", { AGORA_UTILITY_THINKING: "high" })).toBe("low");
	});

	test("buildUtilityPiArgs enforces zero-tool stateless sandbox flags", () => {
		const args = buildUtilityPiArgs("/repo", "prompts/judge.md", {
			model: "openai-codex/gpt-6.3-astra",
			thinking: "medium",
		});
		expect(args).toEqual([
			"-p",
			"--mode",
			"json",
			"--no-session",
			"--no-extensions",
			"--no-skills",
			"--no-prompt-templates",
			"--no-mcp",
			"--no-tools",
			"--model",
			"openai-codex/gpt-6.3-astra",
			"--thinking",
			"medium",
			"--system-prompt",
			resolve("/repo", "prompts/judge.md"),
		]);
	});
});
