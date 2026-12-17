/** 后台评估与规划子智能体的统一无状态运行器（单一事实来源：默认模型、思考深度与零工具沙箱参数）。 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

export const DEFAULT_UTILITY_MODEL = "openai-codex/gpt-6.3-astra";
export const DEFAULT_UTILITY_THINKING = "medium";
export const DEFAULT_UTILITY_TIMEOUT_MS = 5 * 60_000;

export interface UtilityRunOptions {
	label?: string;
	model?: string;
	thinking?: string;
	timeoutMs?: number;
	signal?: AbortSignal;
}

export function resolveUtilityModel(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): string {
	return explicit?.trim() || env.AGORA_UTILITY_MODEL?.trim() || DEFAULT_UTILITY_MODEL;
}

export function resolveUtilityThinking(
	explicit?: string,
	env: Record<string, string | undefined> = process.env,
): string {
	return explicit?.trim() || env.AGORA_UTILITY_THINKING?.trim() || DEFAULT_UTILITY_THINKING;
}

export function buildUtilityPiArgs(
	root: string,
	systemPromptRelPath: string,
	options?: { model?: string; thinking?: string },
): string[] {
	const model = resolveUtilityModel(options?.model);
	const thinking = resolveUtilityThinking(options?.thinking);
	return [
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
		model,
		"--thinking",
		thinking,
		"--system-prompt",
		resolve(root, systemPromptRelPath),
	];
}

export async function runUtilityPrompt(
	root: string,
	systemPromptRelPath: string,
	prompt: string,
	options?: UtilityRunOptions,
): Promise<string> {
	const label = options?.label ?? "Utility agent";
	const model = resolveUtilityModel(options?.model);
	const thinking = resolveUtilityThinking(options?.thinking);
	const timeoutMs = options?.timeoutMs ?? DEFAULT_UTILITY_TIMEOUT_MS;
	const args = buildUtilityPiArgs(root, systemPromptRelPath, { model, thinking });

	const timeout = AbortSignal.timeout(timeoutMs);
	const proc = spawn("pi", args, {
		cwd: root,
		stdio: ["pipe", "pipe", "pipe"],
		signal: options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
	});
	proc.stdin.on("error", () => {});
	proc.stdin.end(prompt);

	let stderr = "";
	let finalText = "";
	let finalError = "";
	let finalStopReason = "";
	proc.stderr.on("data", (chunk) => {
		stderr += chunk.toString();
	});

	const exited = new Promise<number | null>((done, fail) => {
		proc.on("error", fail);
		proc.on("close", done);
	});

	const read = (async () => {
		for await (const line of createInterface({ input: proc.stdout })) {
			if (!line.startsWith("{")) continue;
			let event: Record<string, unknown>;
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (event.type === "message_end" && event.message && typeof event.message === "object") {
				const msg = event.message as {
					role?: string;
					content?: Array<{ type?: string; text?: string }>;
					stopReason?: string;
					errorMessage?: string;
				};
				if (msg.role === "assistant") {
					finalStopReason = msg.stopReason ?? "";
					finalError = msg.errorMessage ?? "";
					finalText = (msg.content ?? [])
						.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
						.join("")
						.trim();
				}
			}
		}
	})();

	let code: number | null;
	try {
		[code] = await Promise.all([exited, read]);
	} catch (error) {
		if (timeout.aborted) {
			throw new Error(`${label} (${model}) timed out after ${timeoutMs / 60_000} minutes`);
		}
		throw error;
	}

	if (code !== 0 || finalStopReason === "error" || !finalText) {
		throw new Error(
			`${label} (${model}) failed: ${finalError || stderr.trim() || `exit code ${code}`}`,
		);
	}
	return finalText;
}
