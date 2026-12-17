import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SourceBundle, SourceChunk } from "./sources.ts";

export type SourceSearchHit = { id: string; source: string; score: number; snippet: string; text: string };

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

export function tokenize(text: string): string[] {
	const tokens: string[] = [];
	const lower = text.toLowerCase();
	for (const m of lower.matchAll(/[\p{L}\p{N}]+/gu)) {
		const w = m[0];
		if (!CJK.test(w)) {
			tokens.push(w);
			continue;
		}
		// Split into CJK runs and non-CJK runs.
		for (const part of w.match(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+|[^\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g) ?? []) {
			if (!CJK.test(part)) {
				tokens.push(part);
			} else if (part.length === 1) {
				tokens.push(part);
			} else {
				for (let i = 0; i < part.length - 1; i++) tokens.push(part.slice(i, i + 2));
			}
		}
	}
	return tokens;
}

function makeSnippet(text: string, terms: Set<string>, max = 240): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= max) return flat;
	const lower = flat.toLowerCase();
	let pos = -1;
	for (const t of terms) {
		const i = lower.indexOf(t);
		if (i >= 0 && (pos < 0 || i < pos)) pos = i;
	}
	const start = Math.max(0, (pos < 0 ? 0 : pos) - 60);
	const slice = flat.slice(start, start + max);
	return `${start > 0 ? "…" : ""}${slice}${start + max < flat.length ? "…" : ""}`;
}

export class SourceIndex {
	private readonly bundle: SourceBundle;
	private readonly docs: { chunk: SourceChunk; tf: Map<string, number>; len: number }[];
	private readonly df = new Map<string, number>();
	private readonly avgLen: number;

	constructor(bundle: SourceBundle) {
		this.bundle = bundle;
		this.docs = bundle.chunks.map((chunk) => {
			const toks = tokenize(`${chunk.title} ${chunk.text}`);
			const tf = new Map<string, number>();
			for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
			for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
			return { chunk, tf, len: toks.length };
		});
		this.avgLen = this.docs.length ? this.docs.reduce((s, d) => s + d.len, 0) / this.docs.length : 0;
	}

	search(query: string, topK = 3): SourceSearchHit[] {
		const qTerms = [...new Set(tokenize(query))];
		if (!qTerms.length || !this.docs.length || topK < 1) return [];
		const N = this.docs.length;
		const k1 = 1.5;
		const b = 0.75;
		const hits: SourceSearchHit[] = [];
		for (const d of this.docs) {
			let score = 0;
			for (const t of qTerms) {
				const f = d.tf.get(t);
				if (!f) continue;
				const n = this.df.get(t) ?? 0;
				const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
				score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / (this.avgLen || 1)));
			}
			if (score > 0) {
				hits.push({
					id: d.chunk.id,
					source: d.chunk.origin || d.chunk.title,
					score,
					snippet: makeSnippet(d.chunk.text, new Set(qTerms)),
					text: d.chunk.text,
				});
			}
		}
		hits.sort((a, b2) => b2.score - a.score);
		return hits.slice(0, topK);
	}

	formatHits(hits: SourceSearchHit[]): string {
		if (!hits.length) return "No matching source passages found.";
		return hits
			.map((h) => `[${h.id.replace(/^\[|\]$/g, "")}] (${h.source}, score ${h.score.toFixed(2)})\n${h.text.trim()}`)
			.join("\n\n");
	}

	toJSON(): SourceBundle {
		return this.bundle;
	}

	static fromJSON(data: unknown): SourceIndex {
		const d = data as Partial<SourceBundle> | null;
		if (!d || typeof d !== "object" || !Array.isArray(d.chunks)) throw new Error("Invalid source index data");
		const chunks: SourceChunk[] = d.chunks.map((c) => {
			if (!c || typeof c.id !== "string" || typeof c.text !== "string") throw new Error("Invalid source chunk");
			return { id: c.id, title: String(c.title ?? ""), origin: String(c.origin ?? ""), text: c.text };
		});
		return new SourceIndex({
			label: String(d.label ?? ""),
			chunks,
			totalChars: typeof d.totalChars === "number" ? d.totalChars : chunks.reduce((s, c) => s + c.text.length, 0),
			truncated: Boolean(d.truncated),
		});
	}
}

export async function writeSourceIndexFile(bundle: SourceBundle, filePath: string): Promise<void> {
	await mkdir(dirname(filePath), { recursive: true });
	await writeFile(filePath, JSON.stringify(bundle), "utf8");
}

export function loadSourceIndexFile(filePath: string): SourceIndex | undefined {
	try {
		return SourceIndex.fromJSON(JSON.parse(readFileSync(filePath, "utf8")));
	} catch {
		return undefined;
	}
}
