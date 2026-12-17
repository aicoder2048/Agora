import { execFile } from "node:child_process";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Format } from "./speakers.ts";

const execute = promisify(execFile);
type Line = { name: string; text: string; audio?: string };

export type TurnTelemetry = {
	speaker: string;
	speakerName: string;
	model: string;
	round: number;
	latencyMs: number;
	inputTokens?: number;
	outputTokens?: number;
	totalTokens?: number;
	cost?: number;
};

export type EpisodeMeta = {
	format: Format;
	topic: string;
	rounds: number;
	participants: string[];
	startedAt: string;
	finishedAt: string;
	durationMs: number;
	totals: {
		turns: number;
		latencyMs: number;
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
		cost: number;
	};
	turns: TurnTelemetry[];
};

export class Episode {
	private readonly lines: Line[] = [];
	private readonly sections: string[] = [];
	private readonly extraFiles = new Map<string, string>();
	private readonly telemetry: TurnTelemetry[] = [];
	private readonly startedAt = new Date();
	private folder?: Promise<string>;
	private finished?: Promise<string>;
	hasAudio = false;

	constructor(
		private readonly root: string,
		private readonly topic: string,
		private readonly rounds: number,
		private readonly participants: string[],
		private readonly format: Format = "debate",
	) {}

	private formatFolderSlug(): string {
		const d = this.startedAt;
		const pad = (n: number) => String(n).padStart(2, "0");
		const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`;
		const topicSlug = this.topic
			.normalize("NFKC")
			.toLowerCase()
			.replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40)
			.replace(/-+$/g, "") || "episode";
		return `${stamp}_${this.format}_${topicSlug}`;
	}

	private async createFolder() {
		const base = resolve(this.root, "episodes");
		await mkdir(base, { recursive: true });
		const stem = this.formatFolderSlug();
		for (let n = 1; n < 10_000; n++) {
			const candidate = join(base, n === 1 ? stem : `${stem}-${n}`);
			try {
				await mkdir(candidate);
				return candidate;
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code === "EEXIST") continue;
				throw error;
			}
		}
		throw new Error(`无法为剧集创建唯一目录：${stem}`);
	}

	record(name: string, text: string) {
		const line: Line = { name, text };
		const index = this.lines.push(line);
		return async (file: string) => {
			const dir = await (this.folder ??= this.createFolder());
			const tracks = join(dir, ".tracks");
			await mkdir(tracks, { recursive: true });
			const audio = index + ".wav";
			await copyFile(file, join(tracks, audio));
			line.audio = audio;
		};
	}

	/** 附加可选的 Markdown 附录章节（如观众提问、事实核查、AI 评委裁决）。 */
	addSection(markdown: string) {
		const trimmed = markdown.trim();
		if (trimmed) this.sections.push(trimmed);
	}

	/** 附加导出到剧集目录的额外文件（如 study-notes.md、quiz.md）。 */
	addExtraFile(filename: string, content: string) {
		const safeName = basename(filename.trim());
		if (!safeName || safeName === "." || safeName === "..") return;
		if (!content.trim()) return;
		this.extraFiles.set(safeName, content);
	}

	/** 记录单轮发言遥测数据（耗时、token、费用），结束时导出为 meta.json。 */
	addTelemetry(entry: TurnTelemetry): void {
		this.telemetry.push(entry);
	}

	/** 播放队列清空后调用。缺少任何一段录音时只保留文字稿。 */
	finish(): Promise<string> {
		return this.finished ??= this.save();
	}

	private formatMetadata(): { header: string; meta: string; title: string } {
		switch (this.format) {
			case "podcast":
				return {
					header: `# Agora Podcast · ${this.topic}`,
					meta: `Format: Podcast · Scheduled questions: ${this.rounds} · Host: ${this.participants[0]} · Guest: ${this.participants.slice(1).join(", ")}`,
					title: `title=Agora Podcast · AI simulation · ${this.topic}`,
				};
			case "boardroom":
				return {
					header: `# Agora Boardroom · ${this.topic}`,
					meta: `Format: Boardroom · Agenda items: ${this.rounds} · Chair: ${this.participants[0]} · Executives: ${this.participants.slice(1).join(", ")}`,
					title: `title=Agora Boardroom · AI simulation · ${this.topic}`,
				};
			case "pitch":
				return {
					header: `# Agora Pitch · ${this.topic}`,
					meta: `Format: Pitch · Q&A rounds: ${this.rounds} · Host: ${this.participants[0]} · Founder: ${this.participants[1] ?? ""} · Investors: ${this.participants.slice(2).join(", ")}`,
					title: `title=Agora Pitch · AI simulation · ${this.topic}`,
				};
			case "learn":
				return {
					header: `# Agora Learn · ${this.topic}`,
					meta: `Format: Learn · Scheduled stages: ${this.rounds} · Host: ${this.participants[0]} · Expert: ${this.participants.slice(1).join(", ")}`,
					title: `title=Agora Learn · AI simulation · ${this.topic}`,
				};
			case "salon":
				return {
					header: `# Agora Salon · ${this.topic}`,
					meta: `Format: Salon · Rounds: ${this.rounds} · Host: ${this.participants[0]} · Panelists: ${this.participants.slice(1).join(", ")}`,
					title: `title=Agora Salon · AI simulation · ${this.topic}`,
				};
			default:
				return {
					header: `# Agora · ${this.topic}`,
					meta: `Scheduled rounds: ${this.rounds} · Cast: ${this.participants.join(", ")}`,
					title: `title=Agora · AI simulation · ${this.topic}`,
				};
		}
	}

	private async save() {
		const dir = await (this.folder ??= this.createFolder());
		const tracks = join(dir, ".tracks");
		const { header, meta, title } = this.formatMetadata();
		const transcript = [
			header,
			"AI simulation. The speakers and their remarks are fictional recreations.",
			meta,
			...this.lines.map(({ name, text }) => `### ${name}\n\n${text}`),
			...this.sections,
		].join("\n\n");
		try {
			await writeFile(join(dir, "transcript.md"), transcript + "\n");
			if (this.telemetry.length > 0) {
				const finishedAt = new Date();
				const totals = this.telemetry.reduce(
					(acc, turn) => ({
						turns: acc.turns + 1,
						latencyMs: acc.latencyMs + turn.latencyMs,
						inputTokens: acc.inputTokens + (turn.inputTokens ?? 0),
						outputTokens: acc.outputTokens + (turn.outputTokens ?? 0),
						totalTokens: acc.totalTokens + (turn.totalTokens ?? (turn.inputTokens ?? 0) + (turn.outputTokens ?? 0)),
						cost: acc.cost + (turn.cost ?? 0),
					}),
					{ turns: 0, latencyMs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: 0 },
				);
				totals.cost = Math.round(totals.cost * 1e8) / 1e8;
				const metaPayload: EpisodeMeta = {
					format: this.format,
					topic: this.topic,
					rounds: this.rounds,
					participants: [...this.participants],
					startedAt: this.startedAt.toISOString(),
					finishedAt: finishedAt.toISOString(),
					durationMs: Math.max(0, finishedAt.getTime() - this.startedAt.getTime()),
					totals,
					turns: [...this.telemetry],
				};
				await writeFile(join(dir, "meta.json"), JSON.stringify(metaPayload, null, 2) + "\n");
			}
			for (const [filename, content] of this.extraFiles) {
				const normalized = content.endsWith("\n") ? content : content + "\n";
				await writeFile(join(dir, filename), normalized);
			}
			if (this.lines.length && this.lines.every(line => line.audio)) {
				const list = this.lines.map(line => "file " + line.audio).join("\n");
				await writeFile(join(tracks, "list.txt"), list + "\n");
				await execute("ffmpeg", [
					"-nostdin", "-v", "error", "-xerror", "-f", "concat", "-i", "list.txt",
					"-metadata", title,
					"-codec:a", "libmp3lame", "-b:a", "128k", "episode.mp3",
				], { cwd: tracks });
				await rename(join(tracks, "episode.mp3"), join(dir, "episode.mp3"));
				this.hasAudio = true;
			}
			return dir;
		} finally {
			await rm(tracks, { recursive: true, force: true });
		}
	}
}
