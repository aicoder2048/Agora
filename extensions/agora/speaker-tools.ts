import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { evaluateCalc } from "./calc.ts";
import { loadSourceIndexFile, type SourceIndex } from "./source-index.ts";

const cache = new Map<string, SourceIndex | undefined>();

function getIndex(path: string): SourceIndex | undefined {
	if (!cache.has(path)) cache.set(path, loadSourceIndexFile(path));
	return cache.get(path);
}

function text(t: string, isError = false) {
	return { content: [{ type: "text" as const, text: t }], details: {}, ...(isError ? { isError: true } : {}) };
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "calc",
		label: "Calc",
		description:
			"Deterministic calculator. Supports + - * / ^ ** %, parentheses, 15% suffix, sqrt, abs, round, min, max, pow, log, ln, cagr(start, end, years). Use it for any arithmetic instead of computing mentally.",
		parameters: Type.Object({
			expression: Type.String({ minLength: 1, description: "Math expression, e.g. 40 * 15% or cagr(100, 200, 5)" }),
		}),
		async execute(_id, { expression }) {
			try {
				const r = evaluateCalc(expression);
				return text(`${r.expression} = ${r.formatted}`);
			} catch (err) {
				return text(`Calc error: ${err instanceof Error ? err.message : String(err)}`, true);
			}
		},
	});

	pi.registerTool({
		name: "lookup_source",
		label: "Lookup Source",
		description:
			"Search the loaded reference sources and return the most relevant passages with [S#] citation ids.",
		parameters: Type.Object({
			query: Type.String({ minLength: 1, description: "Keywords or question to search for" }),
			topK: Type.Optional(Type.Integer({ minimum: 1, maximum: 8, description: "Max passages (default 3)" })),
		}),
		async execute(_id, { query, topK }) {
			const path = process.env.AGORA_SOURCE_INDEX;
			if (!path) return text("No source index is loaded; no reference sources are available.");
			const index = getIndex(path);
			if (!index) return text("No source index is loaded; no reference sources are available.");
			const hits = index.search(query, topK ?? 3);
			if (!hits.length) return text(`No matching source passages found for "${query}".`);
			return text(index.formatHits(hits));
		},
	});
}
