/** 语音播放：Edge 或 Qwen3-TTS 合成，afplay 播放。所有发言按顺序排队，不会重叠。 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startQwen } from "./qwen.ts";
import type { Voice } from "./speakers.ts";

function run(command: string, args: string[], signal: AbortSignal): Promise<void> {
	return new Promise((done, fail) => {
		const proc = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], signal });
		let stderr = "";
		proc.stderr.on("data", (chunk) => (stderr += chunk));
		proc.on("error", fail);
		proc.on("close", (code) =>
			code === 0 ? done() : fail(new Error(`${command} 失败：${stderr.trim().split("\n").at(-1) || code}`)),
		);
	});
}

export class VoicePlayer {
	private queue: Promise<void> = Promise.resolve();
	private abort = new AbortController();
	private qwen?: ReturnType<typeof startQwen>;
	enabled = false;
	playback = true;

	constructor(private readonly onError: (message: string) => void) {}

	private async synthesize(text: string, voice: Voice, signal: AbortSignal) {
		if (process.env.AGORA_VOICE !== "qwen") return this.synthesizeEdge(text, voice, signal);
		try {
			return await this.synthesizeQwen(text, voice, signal);
		} catch (error) {
			if (signal.aborted) throw error;
			// 一段合成失败（如三次都没过质量检查）不该让整期丢掉录音：这一段改用 edge-tts。
			this.onError(`qwen 合成失败，这一段改用 edge-tts：${error instanceof Error ? error.message : error}`);
			return this.synthesizeEdge(text, voice, signal);
		}
	}

	private async synthesizeQwen(text: string, { qwen, slot }: Voice, signal: AbortSignal) {
		const dir = await mkdtemp(join(tmpdir(), "debate-voice-"));
		try {
			signal.throwIfAborted();
			const output = join(dir, "speech.wav");
			this.qwen ??= startQwen(signal);
			await this.qwen({ text, slot, voice: qwen, output });
			return output;
		} catch (error) {
			await rm(dir, { recursive: true, force: true });
			throw error;
		}
	}

	private async synthesizeEdge(text: string, { voice, rate, pitch }: Voice, signal: AbortSignal) {
		const dir = await mkdtemp(join(tmpdir(), "debate-voice-"));
		try {
			signal.throwIfAborted();
			const raw = join(dir, "edge.mp3");
			const output = join(dir, "speech.wav");
			await writeFile(join(dir, "text.txt"), text);
			await run("edge-tts", [
				"--file", join(dir, "text.txt"), `--voice=${voice}`, `--rate=${rate}`, `--pitch=${pitch}`,
				"--write-media", raw,
			], signal);
			await run("ffmpeg", [
				"-nostdin", "-v", "error", "-i", raw, "-af", "loudnorm=I=-20:TP=-1.5:LRA=11",
				"-ar", "24000", "-ac", "1", output,
			], signal);
			return output;
		} catch (error) {
			await rm(dir, { recursive: true, force: true });
			throw error;
		}
	}

	/** 提前启动 Qwen3-TTS 并预热模型与参考录音 embedding。 */
	prewarm(slots?: string[]): void {
		if (!this.enabled || process.env.AGORA_VOICE !== "qwen") return;
		const { signal } = this.abort;
		try {
			this.qwen ??= startQwen(signal);
		} catch (error) {
			if (!signal.aborted) {
				this.onError(`语音预热失败：${error instanceof Error ? error.message : error}`);
			}
			return;
		}
		const send = this.qwen as (request: unknown) => Promise<void>;
		void send({ warmup: true, slots: slots ?? [] }).catch((error) => {
			if (!signal.aborted) {
				this.onError(`语音预热失败：${error instanceof Error ? error.message : error}`);
			}
		});
	}

	/** 加入队列。合成立即开始，播放要等前面的人说完。 */
	say(text: string, voice: Voice, save?: (file: string) => Promise<void>): void {
		text = text
			.replace(/\[S\d+(?:[\s,–-]*S?\d+)*\]/g, "")
			.replace(/[*_`#>]/g, "")
			.replace(/\s+([,.:!?])/g, "$1")
			.replace(/\s+/g, " ")
			.trim();
		if (!this.enabled || !text) return;
		const { signal } = this.abort;
		const audio = this.synthesize(text, voice, signal);
		audio.catch(() => {}); // 错误在下面轮到播放时处理
		this.queue = this.queue.then(async () => {
			let file: string | undefined;
			try {
				file = await audio;
				signal.throwIfAborted();
				try {
					await save?.(file);
				} catch (error) {
					this.onError(`保存音频失败：${error instanceof Error ? error.message : error}`);
				}
				signal.throwIfAborted();
				if (this.playback) await run("afplay", [file], signal);
			} catch (error) {
				if (!signal.aborted) {
					this.stop();
					this.enabled = false;
					this.onError(`语音已关闭：${error instanceof Error ? error.message : error}`);
				}
			} finally {
				if (file) await rm(dirname(file), { recursive: true, force: true });
			}
		});
	}

	/** 等到已排队的话全部说完。 */
	idle(): Promise<void> {
		return this.queue;
	}

	/** 立即停止，并清空队列。 */
	stop(): void {
		this.abort.abort();
		this.qwen = undefined;
		this.abort = new AbortController();
	}
}
