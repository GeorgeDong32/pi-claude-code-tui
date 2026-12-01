// jq `//` alternative operator: null/false/undefined → alt; 0 and "" stay.
export function jqAlt<T>(value: T | null | undefined | false, alt: NonNullable<T> | T): T {
	return value === null || value === undefined || value === false ? alt : value;
}

export const SL_ANSI = {
	RESET: "\x1b[39m",
	DIR: "\x1b[38;2;229;229;229m",
	GIT: "\x1b[38;2;154;205;255m",
	MODEL: "\x1b[38;2;255;175;0m",
	CTX: "\x1b[38;2;152;152;152m",
	SEP: "\x1b[38;2;120;120;120m",
} as const;

export interface StatuslineGitSegment {
	branch: string;
	dirty: number;
}

export interface RenderDefaultStatuslineOptions {

	cwd?: string;

	home?: string;

	git?: StatuslineGitSegment | null;
}

// Mirrors the script's jq `tok` rule (≥1M → "X.XM", ≥1k → "Xk").
export function formatTokens(n: number): string {
	if (n >= 1_000_000) {
		return `${Math.round((n / 1_000_000) * 10) / 10}M`;
	}
	if (n >= 1000) {
		return `${Math.round(n / 1000)}k`;
	}
	return `${n}`;
}

// Mirrors the script's jq cost rule: ≥$0.01 → cents precision, below → raw; "$0" is dropped by the composer.
export function formatCost(usd: number): string {
	if (usd >= 0.01) {
		return `$${Math.round(usd * 100) / 100}`;
	}
	return `$${usd}`;
}

function asNumber(value: unknown): number {
	const n = typeof value === "number" ? value : Number(value);
	return Number.isFinite(n) ? n : 0;
}

// Byte-identical to the bash script fed the same input; segments drop right-to-left when the width cannot fit.
// JS `.length` stands in for bash `${#var}` (a character count): fine for the BMP-only text emitted here.
export function renderDefaultStatusline(input: unknown, width: number, options: RenderDefaultStatuslineOptions = {}): string {
	const doc = (input ?? {}) as {
		model?: { display_name?: unknown } | null;
		pi?: { cost_usd?: unknown } | null;
		context_window?: { used_percentage?: unknown; context_window_size?: unknown } | null;
	};

	const rawName = jqAlt(doc?.model?.display_name, "?");
	const model = typeof rawName === "string" ? rawName : `${rawName}`;
	const costUsd = asNumber(jqAlt(doc?.pi?.cost_usd, 0));
	const pct = asNumber(jqAlt(doc?.context_window?.used_percentage, 0));
	const windowSize = asNumber(jqAlt(doc?.context_window?.context_window_size, 0));

	const costStr = formatCost(costUsd);
	const pctStr = `${pct}%`;
	const usedTok = formatTokens(Math.round((pct * windowSize) / 100));
	const winTok = formatTokens(windowSize);

	const cwd = options.cwd ?? process.cwd();
	const home = options.home ?? process.env.HOME ?? "";
	const dir = home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;

	let plain = 0;
	let seg = "";
	const add = (paint: string, text: string): void => {
		if (seg !== "") {
			plain += 3;
			seg += `${SL_ANSI.SEP} │ ${SL_ANSI.RESET}`;
		}
		plain += text.length;
		seg += `${paint}${text}${SL_ANSI.RESET}`;
	};
	const fits = (segmentWidth: number): boolean => plain + 3 + segmentWidth + 1 <= width;

	plain += dir.length;
	seg = `${SL_ANSI.DIR}${dir}${SL_ANSI.RESET}`;

	const git = options.git ?? null;
	if (git && git.branch !== "") {
		const gitSeg = `◆ ${git.branch} ${git.dirty}`;
		if (fits(gitSeg.length)) add(SL_ANSI.GIT, gitSeg);
	}
	if (fits(model.length)) add(SL_ANSI.MODEL, model);
	const ctxSeg = `Ctx ${pctStr} (${usedTok}/${winTok})`;
	if (fits(ctxSeg.length)) add(SL_ANSI.CTX, ctxSeg);
	if (costStr !== "$0" && fits(costStr.length)) add(SL_ANSI.CTX, costStr);

	return seg;
}
