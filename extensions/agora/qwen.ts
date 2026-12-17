import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./qwen.py", import.meta.url));

type Request = { text: string; slot: string; voice: string; output: string };

/** Python 顺序处理每一行，返回同一顺序的结果。 */
export function startQwen(signal: AbortSignal) {
	signal.throwIfAborted();
	const child = spawn("uv", ["run", "--script", script], { detached: true });
	const pending: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
	let failure: Error | undefined;
	let stderr = "";

	function fail(error: Error) {
		failure ??= error;
		for (const request of pending.splice(0)) request.reject(failure);
	}

	function stop() {
		fail(signal.reason);
		// uv 和 Python 在同一进程组内。
		if (child.pid) {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				// 进程组已退出。
			}
		}
	}

	signal.addEventListener("abort", stop, { once: true });
	child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-1024); });
	child.on("error", fail);
	child.stdin.on("error", fail);
	child.on("close", (code) => {
		signal.removeEventListener("abort", stop);
		fail(new Error(`Qwen3-TTS 已退出：${stderr.trim().split("\n").at(-1) || code}`));
	});
	createInterface({ input: child.stdout }).on("line", (line) => {
		const request = pending.shift();
		if (!request) return;
		try {
			const reply = JSON.parse(line);
			if (reply.ok !== true) throw new Error(reply.error || "无效的响应");
			request.resolve();
		} catch (error) {
			request.reject(new Error(`Qwen3-TTS：${error instanceof Error ? error.message : error}`));
		}
	});

	return (request: Request) => new Promise<void>((resolve, reject) => {
		if (failure) return reject(failure);
		pending.push({ resolve, reject });
		child.stdin.write(JSON.stringify(request) + "\n");
	});
}
