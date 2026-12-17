import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateCalc } from "../extensions/agora/calc.ts";
import { loadSourceIndexFile, SourceIndex, writeSourceIndexFile } from "../extensions/agora/source-index.ts";
import type { SourceBundle } from "../extensions/agora/sources.ts";

const bundle: SourceBundle = {
	label: "test",
	totalChars: 0,
	truncated: false,
	chunks: [
		{ id: "S1", title: "Rates", origin: "a.md", text: "Interest rates rise when inflation accelerates. The central bank raises rates." },
		{ id: "S2", title: "Cooking", origin: "b.md", text: "Bread needs flour, water, yeast and salt." },
		{ id: "S3", title: "人工智能", origin: "c.md", text: "人工智能正在改变金融行业，机器学习模型用于风险管理。" },
		{ id: "S4", title: "Banks", origin: "d.md", text: "Banks lend money. Inflation erodes savings." },
	],
};

describe("SourceIndex", () => {
	const idx = new SourceIndex(bundle);
	test("ranks relevant chunk first", () => {
		const hits = idx.search("inflation rates");
		expect(hits[0]!.id).toBe("S1");
		expect(hits.map((h) => h.id)).not.toContain("S2");
		for (let i = 1; i < hits.length; i++) expect(hits[i - 1]!.score).toBeGreaterThanOrEqual(hits[i]!.score);
	});
	test("topK limits", () => {
		expect(idx.search("inflation", 1)).toHaveLength(1);
		expect(idx.search("inflation", 5).length).toBe(2);
	});
	test("CJK query", () => {
		expect(idx.search("金融行业")[0]!.id).toBe("S3");
		expect(idx.search("机器学习")[0]!.id).toBe("S3");
	});
	test("case-insensitive", () => {
		expect(idx.search("YEAST")[0]!.id).toBe("S2");
	});
	test("no match / empty", () => {
		expect(idx.search("zzzzqq")).toEqual([]);
		expect(idx.search("   ")).toEqual([]);
		expect(new SourceIndex({ ...bundle, chunks: [] }).search("a")).toEqual([]);
		expect(idx.formatHits([])).toContain("No matching");
	});
	test("formatHits has citations", () => {
		const out = idx.formatHits(idx.search("bread"));
		expect(out).toContain("[S2]");
		expect(out).toContain("flour");
	});
	test("json + file round trip", async () => {
		const copy = SourceIndex.fromJSON(JSON.parse(JSON.stringify(idx.toJSON())));
		expect(copy.search("bread")[0]!.id).toBe("S2");
		const file = join(mkdtempSync(join(tmpdir(), "agora-idx-")), "sub", "index.json");
		await writeSourceIndexFile(bundle, file);
		expect(JSON.parse(readFileSync(file, "utf8")).chunks).toHaveLength(4);
		expect(loadSourceIndexFile(file)!.search("bread")[0]!.id).toBe("S2");
		expect(loadSourceIndexFile(`${file}.missing`)).toBeUndefined();
		expect(() => SourceIndex.fromJSON({})).toThrow();
	});
});

describe("evaluateCalc", () => {
	const v = (s: string) => evaluateCalc(s).value;
	test("precedence and parens", () => {
		expect(v("2 + 3 * 4")).toBe(14);
		expect(v("(2 + 3) * 4")).toBe(20);
		expect(v("2 ^ 3 ^ 2")).toBe(512);
		expect(v("2 ** 10")).toBe(1024);
		expect(v("-2 ^ 2")).toBe(-4);
		expect(v("+5 - -3")).toBe(8);
		expect(v("10 / 4")).toBe(2.5);
	});
	test("percent and modulo", () => {
		expect(v("40 * 15%")).toBeCloseTo(6);
		expect(v("50%")).toBe(0.5);
		expect(v("10 % 3")).toBe(1);
	});
	test("numbers", () => {
		expect(v("1_000_000 + 1")).toBe(1000001);
		expect(v("1,000 * 2")).toBe(2000);
		expect(evaluateCalc("1000 * 1.5").formatted).toBe("1500");
	});
	test("functions", () => {
		expect(v("sqrt(16)")).toBe(4);
		expect(v("abs(-3)")).toBe(3);
		expect(v("round(3.14159, 2)")).toBe(3.14);
		expect(v("round(2.6)")).toBe(3);
		expect(v("min(3, 1, 2)")).toBe(1);
		expect(v("max(3, 1, 2)")).toBe(3);
		expect(v("pow(2, 8)")).toBe(256);
		expect(v("log(1000)")).toBeCloseTo(3);
		expect(v("ln(1)")).toBe(0);
		expect(v("cagr(100, 200, 5)")).toBeCloseTo(0.14869835, 6);
		expect(v("cagr(100, 121, 2)")).toBeCloseTo(0.1);
	});
	test("errors", () => {
		expect(() => evaluateCalc("1/0")).toThrow(/zero/i);
		expect(() => evaluateCalc("")).toThrow();
		expect(() => evaluateCalc("2 +")).toThrow();
		expect(() => evaluateCalc("(1 + 2")).toThrow();
		expect(() => evaluateCalc("foo + 1")).toThrow(/Unknown identifier/);
		expect(() => evaluateCalc("foo(1)")).toThrow(/Unknown function/);
		expect(() => evaluateCalc("sqrt(-1)")).toThrow();
		expect(() => evaluateCalc("10 ^ 1000")).toThrow(/non-finite/);
		expect(() => evaluateCalc("1 2")).toThrow();
	});
	test("injection rejected", () => {
		for (const s of [
			"process.exit(1)",
			"constructor",
			"__proto__",
			"toString()",
			"globalThis",
			"require('fs')",
			"1; 2",
			"`1`",
			"this.constructor",
		]) {
			expect(() => evaluateCalc(s)).toThrow();
		}
	});
});

describe("speaker-tools", () => {
	test("bun build compiles", async () => {
		const proc = Bun.spawn(
			["bun", "build", "extensions/agora/speaker-tools.ts", "--target", "bun", "--external", "@earendil-works/pi-coding-agent", "--external", "typebox"],
			{ cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
		);
		const code = await proc.exited;
		const out = await new Response(proc.stdout).text();
		expect(code).toBe(0);
		expect(out).toContain("lookup_source");
		expect(out).toContain("calc");
	});
});
