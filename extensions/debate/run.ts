/** 用 `pi -p` 启动一位辩手，流式返回他的发言。 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { SPEAKERS, type SpeakerId } from "./speakers.ts";

const TIMEOUT_MS = 5 * 60_000;

export async function runDebater(
	root: string,
	speaker: SpeakerId,
	message: string,
	signal: AbortSignal | undefined,
	onText: (text: string) => void,
	options?: { appendSystemPrompt?: string },
): Promise<{ text: string; usage: Usage }> {
	const { model, thinking, prompt, promptText, name } = SPEAKERS[speaker];
	const systemPrompt = promptText ?? resolve(root, prompt);
	const args = [
		"-p", "--mode", "json", "--no-session",
		// 辩手只说话：不加载扩展、skills、MCP 和任何工具。AGENTS.md 照常加载。
		"--no-extensions", "--no-skills", "--no-prompt-templates", "--no-mcp", "--no-tools",
		"--model", model,
		"--thinking", thinking,
		"--system-prompt", systemPrompt,
	];
	if (options?.appendSystemPrompt) {
		args.push("--append-system-prompt", resolve(root, options.appendSystemPrompt));
	}
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const proc = spawn("pi", args, {
		cwd: root,
		stdio: ["pipe", "pipe", "pipe"],
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	proc.stdin.on("error", () => {});
	proc.stdin.end(message);

	let streamed = "";
	let stderr = "";
	let final: AssistantMessage | undefined;
	proc.stderr.on("data", (chunk) => (stderr += chunk));
	const exited = new Promise<number | null>((done, fail) => {
		proc.on("error", fail);
		proc.on("close", done);
	});
	const read = (async () => {
		for await (const line of createInterface({ input: proc.stdout })) {
			if (!line.startsWith("{")) continue;
			const event = JSON.parse(line);
			if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
				streamed += event.assistantMessageEvent.delta;
				onText(streamed);
			} else if (event.type === "message_start" && event.message.role === "assistant") {
				streamed = ""; // 自动重试时从头开始
			} else if (event.type === "message_end" && event.message.role === "assistant") {
				final = event.message;
			}
		}
	})();

	let code: number | null;
	try {
		[code] = await Promise.all([exited, read]);
	} catch (error) {
		if (timeout.aborted) throw new Error(`${name} 超过 ${TIMEOUT_MS / 60_000} 分钟没有说完`);
		throw error;
	}
	const text = (final?.content ?? [])
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("")
		.trim();
	if (code !== 0 || !final || final.stopReason === "error" || !text) {
		throw new Error(`${name}（${model}）发言失败：${final?.errorMessage || stderr.trim() || `退出码 ${code}`}`);
	}
	return { text, usage: final.usage };
}
