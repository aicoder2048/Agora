export type CalcResult = { expression: string; value: number; formatted: string };

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Tok[] {
	const out: Tok[] = [];
	let i = 0;
	while (i < src.length) {
		const c = src[i]!;
		if (/\s/.test(c)) {
			i++;
		} else if (/[0-9.]/.test(c)) {
			let j = i;
			while (j < src.length && /[0-9_,.]/.test(src[j]!)) j++;
			let raw = src.slice(i, j);
			// don't swallow a trailing comma (function arg separator)
			while (raw.endsWith(",")) {
				raw = raw.slice(0, -1);
				j--;
			}
			// commas only valid as thousands separators (e.g. 1,000); otherwise treat as separator
			let text = raw;
			if (raw.includes(",")) {
				if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) text = raw.replace(/,/g, "");
				else {
					const k = raw.indexOf(",");
					text = raw.slice(0, k);
					j = i + k;
				}
			}
			text = text.replace(/_/g, "");
			if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) throw new Error(`Invalid number "${src.slice(i, j)}"`);
			out.push({ t: "num", v: Number(text) });
			i = j;
		} else if (/[A-Za-z_]/.test(c)) {
			let j = i;
			while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j++;
			out.push({ t: "id", v: src.slice(i, j).toLowerCase() });
			i = j;
		} else if (c === "*" && src[i + 1] === "*") {
			out.push({ t: "op", v: "^" });
			i += 2;
		} else if ("+-*/%^(),".includes(c)) {
			out.push({ t: "op", v: c });
			i++;
		} else {
			throw new Error(`Unexpected character "${c}"`);
		}
	}
	return out;
}

const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

function fin(x: number, what: string): number {
	if (!Number.isFinite(x)) throw new Error(`${what} gave a non-finite result`);
	return x;
}

const FUNCS: Record<string, (a: number[]) => number> = {
	sqrt: (a) => {
		need("sqrt", a, 1, 1);
		if (a[0]! < 0) throw new Error("sqrt of negative number");
		return Math.sqrt(a[0]!);
	},
	abs: (a) => (need("abs", a, 1, 1), Math.abs(a[0]!)),
	round: (a) => {
		need("round", a, 1, 2);
		const d = a[1] ?? 0;
		if (!Number.isInteger(d) || d < 0 || d > 15) throw new Error("round digits must be an integer 0-15");
		const f = 10 ** d;
		return Math.round((a[0]! + Number.EPSILON * Math.sign(a[0]!)) * f) / f;
	},
	min: (a) => (need("min", a, 1, Infinity), Math.min(...a)),
	max: (a) => (need("max", a, 1, Infinity), Math.max(...a)),
	pow: (a) => (need("pow", a, 2, 2), fin(Math.pow(a[0]!, a[1]!), "pow")),
	log: (a) => {
		need("log", a, 1, 1);
		if (a[0]! <= 0) throw new Error("log of non-positive number");
		return Math.log10(a[0]!);
	},
	ln: (a) => {
		need("ln", a, 1, 1);
		if (a[0]! <= 0) throw new Error("ln of non-positive number");
		return Math.log(a[0]!);
	},
	cagr: (a) => {
		need("cagr", a, 3, 3);
		const [s, e, y] = a as [number, number, number];
		if (s <= 0 || e <= 0) throw new Error("cagr requires positive start and end values");
		if (y <= 0) throw new Error("cagr requires years > 0");
		return Math.pow(e / s, 1 / y) - 1;
	},
};

function need(name: string, a: number[], min: number, max: number): void {
	if (a.length < min || a.length > max) {
		throw new Error(`${name}() takes ${min === max ? min : `${min}-${max === Infinity ? "n" : max}`} argument(s), got ${a.length}`);
	}
}

class Parser {
	private p = 0;
	constructor(private readonly toks: Tok[]) {}

	parse(): number {
		if (!this.toks.length) throw new Error("Empty expression");
		const v = this.expr();
		if (this.p < this.toks.length) throw new Error(`Unexpected token "${this.show(this.toks[this.p]!)}"`);
		return v;
	}
	private show(t: Tok): string {
		return String(t.v);
	}
	private peekOp(...ops: string[]): string | undefined {
		const t = this.toks[this.p];
		return t && t.t === "op" && ops.includes(t.v) ? t.v : undefined;
	}
	private expr(): number {
		let v = this.term();
		for (let op = this.peekOp("+", "-"); op; op = this.peekOp("+", "-")) {
			this.p++;
			const r = this.term();
			v = op === "+" ? v + r : v - r;
		}
		return v;
	}
	private term(): number {
		let v = this.unary();
		for (;;) {
			const op = this.peekOp("*", "/");
			if (op) {
				this.p++;
				const r = this.unary();
				if (op === "/" && r === 0) throw new Error("Division by zero");
				v = op === "*" ? v * r : v / r;
				continue;
			}
			// binary modulo: `%` followed by an operand start
			if (this.peekOp("%") && this.startsOperand(this.toks[this.p + 1])) {
				this.p++;
				const r = this.unary();
				if (r === 0) throw new Error("Modulo by zero");
				v = v % r;
				continue;
			}
			return v;
		}
	}
	private startsOperand(t: Tok | undefined): boolean {
		return !!t && (t.t === "num" || t.t === "id" || (t.t === "op" && (t.v === "(" || t.v === "-" || t.v === "+")));
	}
	private unary(): number {
		const op = this.peekOp("+", "-");
		if (op) {
			this.p++;
			const v = this.unary();
			return op === "-" ? -v : v;
		}
		return this.power();
	}
	private power(): number {
		const base = this.postfix();
		if (this.peekOp("^")) {
			this.p++;
			const exp = this.unary(); // right-associative, allows -exponent
			if (base === 0 && exp < 0) throw new Error("Division by zero");
			return fin(Math.pow(base, exp), "Exponentiation");
		}
		return base;
	}
	private postfix(): number {
		let v = this.primary();
		while (this.peekOp("%") && !this.startsOperand(this.toks[this.p + 1])) {
			this.p++;
			v /= 100;
		}
		return v;
	}
	private primary(): number {
		const t = this.toks[this.p];
		if (!t) throw new Error("Unexpected end of expression");
		if (t.t === "num") {
			this.p++;
			return t.v;
		}
		if (t.t === "op" && t.v === "(") {
			this.p++;
			const v = this.expr();
			if (!this.peekOp(")")) throw new Error("Missing closing parenthesis");
			this.p++;
			return v;
		}
		if (t.t === "id") {
			this.p++;
			if (this.peekOp("(")) {
				if (!Object.hasOwn(FUNCS, t.v)) throw new Error(`Unknown function "${t.v}"`);
				this.p++;
				const args: number[] = [];
				if (!this.peekOp(")")) {
					args.push(this.expr());
					while (this.peekOp(",")) {
						this.p++;
						args.push(this.expr());
					}
				}
				if (!this.peekOp(")")) throw new Error("Missing closing parenthesis");
				this.p++;
				return fin(FUNCS[t.v]!(args), `${t.v}()`);
			}
			if (Object.hasOwn(CONSTS, t.v)) return CONSTS[t.v]!;
			throw new Error(`Unknown identifier "${t.v}"`);
		}
		throw new Error(`Unexpected token "${this.show(t)}"`);
	}
}

function format(n: number): string {
	if (Number.isInteger(n) && Math.abs(n) < 1e21) return n.toLocaleString("en-US", { useGrouping: false });
	const r = Number(n.toPrecision(12));
	return String(r);
}

export function evaluateCalc(expression: string): CalcResult {
	if (typeof expression !== "string" || !expression.trim()) throw new Error("Empty expression");
	if (expression.length > 500) throw new Error("Expression too long");
	const value = fin(new Parser(tokenize(expression)).parse(), "Expression");
	const v = Object.is(value, -0) ? 0 : value;
	return { expression: expression.trim(), value: v, formatted: format(v) };
}
