import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { appendBadge } from "./statusline.ts";
import { effortBadgeSymbol, formatCcCost, formatCcTokens, formatDuration } from "./format.ts";
import type { DisplayUsage, LoopStatus, PmStatus } from "./host-status.ts";
import type { RunView } from "./run-state.ts";
import { glimmerIndexAt, shimmerSegments } from "./spinner-shimmer.ts";

interface StatusRightInput {
	model: string;

	effort?: string;
	used: number;
	contextWindow: number;
	cost: number;

	pct?: number | null;
	muted: (s: string) => string;
	dim: (s: string) => string;
	sep: string;
}

export const buildStatusRightGroup = (i: StatusRightInput): string => {
	const modelLabel = i.effort ? `${i.model}·${i.effort}` : i.model;
	const rightParts = [i.muted(modelLabel)];
	const pct = typeof i.pct === "number" ? i.pct : i.contextWindow > 0 && i.used > 0 ? Math.min(100, Math.round((i.used / i.contextWindow) * 100)) : null;
	if (pct !== null && (i.contextWindow > 0 && i.used > 0)) {
		rightParts.push(
			`${i.dim("Ctx ")}${i.muted(`${pct}%`)}${i.dim(`(${formatCcTokens(i.used)}/${formatCcTokens(i.contextWindow)})`)}`,
		);
	} else if (pct !== null) {
		rightParts.push(`${i.dim("Ctx ")}${i.muted(`${pct}%`)}`);
	}
	if (i.cost > 0) {
		rightParts.push(i.muted(formatCcCost(i.cost)));
	}
	return rightParts.join(i.sep);
};

export const statusRowLayout = (left: string, right: string, width: number): string[] => {
	const leftW = visibleWidth(left);
	if (right === "") return [truncateToWidth(left, width)];
	const rightW = visibleWidth(right);
	if (leftW + rightW + 2 <= width) {
		const pad = " ".repeat(Math.max(2, width - leftW - rightW));
		return [truncateToWidth(`${left}${pad}${right}`, width)];
	}
	return [truncateToWidth(`${left}  ${right}`, width)];
};

export const pinnedRightLayout = (left: string, right: string, width: number): string => {
	const rightW = visibleWidth(right);
	if (right === "") return truncateToWidth(left, width);
	if (width < rightW) return truncateToWidth(right, width);
	const leftBudget = width - rightW - 2;
	const leftOut = leftBudget > 0 ? truncateToWidth(left, leftBudget, "…") : "";
	const pad = leftOut === "" ? "" : " ".repeat(width - visibleWidth(leftOut) - rightW);
	return truncateToWidth(`${leftOut}${pad}${right}`, width);
};

interface PmModeMetaLike {
	icon: string;
	label: string;
}

export const permissionModeLabel = (
	mode: string | undefined,
	meta: Readonly<Record<string, PmModeMetaLike>> | undefined,
	paintFor: (mode: string) => (s: string) => string,
	gray: (s: string) => string,
): string => {
	if (!mode) return "";
	const paint = paintFor(mode);
	const m = meta?.[mode];
	const icon = m?.icon ?? "●";
	const label = m ? `${m.label.toLowerCase()} mode` : `${mode} mode`;
	return `${paint(`${icon} ${label} on`)}${gray(" (shift+tab to cycle)")}`;
};

const MONEY_SEGMENT = /^\$\d+(?:\.\d+)?$/;

const CTX_SEGMENT = /^\d+(?:\.\d+)?% ctx$/;

export const stripDuplicateStats = (pmStats: string): string =>
	pmStats
		.split(" · ")
		.filter((segment) => segment.length > 0 && !MONEY_SEGMENT.test(segment) && !CTX_SEGMENT.test(segment))
		.join(" · ");

export type StatusTheme = { fg(c: string, s: string): string; bold(s: string): string };

// Loop pill (LOOP-UI-01 mirror): `⟳ N loops (eta)` while any job is active, else
// `◐ N loops paused`; empty string when core has no loop channel. Pure formatting.
export function formatLoopPill(loop: LoopStatus | null | undefined, now: number, theme: StatusTheme): string {
	if (!loop) return "";
	if (loop.activeCount > 0) {
		const rem = loop.nextFireAt !== null ? Math.max(0, loop.nextFireAt - now) : null;
		let eta = "";
		if (rem !== null) {
			if (rem < 60_000) eta = "<1m";
			else {
				const totalMins = Math.ceil(rem / 60_000);
				if (totalMins < 60) eta = `${totalMins}m`;
				else if (totalMins < 1440) {
					const h = Math.floor(totalMins / 60);
					const m = totalMins % 60;
					eta = m > 0 ? `${h}h${m}m` : `${h}h`;
				} else eta = `${Math.floor(totalMins / 1440)}d`;
			}
		}
		const n = loop.activeCount;
		return ` ${theme.fg("accent", `· ⟳ ${n === 1 ? "1 loop" : `${n} loops`}${eta ? ` (${eta})` : ""}`)}`;
	}
	if (loop.pausedCount > 0) {
		const n = loop.pausedCount;
		return ` ${theme.fg("warning", `· ◐ ${n === 1 ? "1 loop paused" : `${n} loops paused`}`)}`;
	}
	return "";
}

interface FooterComposeInput {
	statuslineOn: boolean;
	badgeOn: boolean;
	lines: string[];
	badgeText: string;
	badgePaint: (s: string) => string;
	hints: string;
	coreFooter?: readonly string[];
	width: number;
}

// Everything the status row and the footer need for one frame, gathered by the
// session; both renderers below are pure functions of it.
export interface StatusFrame {
	width: number;
	now: number;
	modelName: string;
	effort: string | undefined;
	usage: DisplayUsage;
	pm: PmStatus;
	bgShells: number;
	loop?: LoopStatus | null;
	run: RunView;
	statusline: { on: boolean; badge: boolean; lines: readonly string[]; hasOutput: boolean };
	noticeChip: string;
	editorHasText: boolean;
	coreFooter: readonly string[];
}

import { gray, RESET } from "./cc-style.ts";

const CLAUDE_WARNING = "\x1b[38;2;255;204;0m";
const CLAUDE_PLAN = "\x1b[38;2;102;153;153m";
const yellow = (s: string) => `${CLAUDE_WARNING}${s}${RESET}`;
const teal = (s: string) => `${CLAUDE_PLAN}${s}${RESET}`;

const PM_MODE_PAINT: Record<string, (s: string) => string> = {
	ask: gray,
	plan: teal,
	auto: yellow,
	bypass: (s) => `\x1b[38;2;255;102;102m${s}${RESET}`,
};

const BLOSSOM = ["·", "✢", "✱", "✶", "✻", "✽"];
export const SPINNER_FRAMES = [...BLOSSOM, ...[...BLOSSOM].reverse()];

const HINTS = "· ! for bash mode · ctrl+p model · ctrl+o tools";

export const composeFooterLines = (input: FooterComposeInput): string[] => {
	const out: string[] = [];
	if (input.statuslineOn && input.lines.length > 0) {
		// pi-tui's main screen throws on a rendered line wider than the terminal, and a
		// custom script knows nothing about the row width.
		const first = truncateToWidth(input.lines[0]!, input.width, "…");
		let line0 = first;
		if (input.badgeOn && input.badgeText) {
			line0 = appendBadge(first, input.badgePaint(input.badgeText), input.width) ?? first;
		}
		out.push(line0, ...input.lines.slice(1).map((line) => truncateToWidth(line, input.width, "…")));
	}
	if (input.coreFooter && input.coreFooter.length > 0) {
		for (const line of input.coreFooter) out.push(truncateToWidth(line, input.width, "…"));
	}
	if (input.hints !== "") out.push(input.hints);
	return out.length > 0 ? out : [""];
};

const footerLineText = (frame: StatusFrame, theme: StatusTheme): string => {
	const chip = frame.noticeChip;
	const status = frame.pm;
	const label = permissionModeLabel(status.mode, status.meta, (mode) => PM_MODE_PAINT[mode] ?? gray, gray);
	const bgCount = frame.bgShells;
	const bgPill =
		bgCount > 0
			? ` ${theme.fg("accent", `· ${bgCount === 1 ? "1 shell" : `${bgCount} shells`}`)}`
			: "";
	const loopPill = formatLoopPill(frame.loop ?? null, frame.now, theme);
	if (chip === "") {
		if (frame.editorHasText) return truncateToWidth(label, frame.width, "");
		const hints = theme.fg("dim", HINTS);
		return truncateToWidth(`${label}${bgPill}${loopPill} ${hints}`, frame.width);
	}
	const left = frame.editorHasText ? label : `${label}${bgPill}${loopPill} ${theme.fg("dim", HINTS)}`;
	return pinnedRightLayout(left, chip, frame.width);
};

export const renderStatusRow = (frame: StatusFrame, theme: StatusTheme): string[] => {
	const { width } = frame;
	const sep = theme.fg("dim", "│");
	const muted = (s: string) => theme.fg("muted", s);
	const display = frame.usage;
	const scriptHasOutput = frame.statusline.hasOutput;
	const rightOwnsNumbers = !scriptHasOutput;
	const rightShowsNumbers = display.cost > 0 || display.usedPercent !== null;
	let pmStats: string;
	if (display.structured) {
		const parts = [`↑${formatCcTokens(display.structured.input)}`, `↓${formatCcTokens(display.structured.output)}`];
		if (display.structured.cacheRead > 0) parts.push(`R${formatCcTokens(display.structured.cacheRead)}`);
		if (display.structured.tps > 0) parts.push(`⚡${Math.round(display.structured.tps)} tok/s`);
		pmStats = parts.join(" · ");
	} else {
		const pmStatsRaw = frame.pm.workingStats;
		pmStats = scriptHasOutput || rightShowsNumbers ? stripDuplicateStats(pmStatsRaw) : pmStatsRaw;
	}
	const now = frame.now;
	const rv = frame.run;
	const spinnerPaint = (s: string) => theme.fg("accent", s);
	const verbText = `${rv.verb}…`;
	const seg = shimmerSegments(verbText, glimmerIndexAt(now - rv.runStart, visibleWidth(verbText)));
	const verbPainted =
		(seg.before ? spinnerPaint(seg.before) : "") +
		(seg.shimmer ? theme.fg("borderAccent", seg.shimmer) : "") +
		(seg.after ? spinnerPaint(seg.after) : "");
	const left = rv.compacting
		? `${spinnerPaint(SPINNER_FRAMES[rv.spinnerIdx % SPINNER_FRAMES.length]!)} ${spinnerPaint("Compacting context…")} ${theme.fg("dim", "(esc to cancel)")}`
		: rv.running
			? `${spinnerPaint(SPINNER_FRAMES[rv.spinnerIdx % SPINNER_FRAMES.length]!)} ${verbPainted} ${theme.fg("dim", `(${formatDuration(now - rv.runStart)} · esc to interrupt)`)}${pmStats ? ` ${theme.fg("dim", pmStats)}` : ""}`
			: rv.lastWorkedLine
				? theme.fg("dim", rv.lastWorkedLine)
				: "";
	const right = !rightOwnsNumbers
		? ""
		: buildStatusRightGroup({
				model: frame.modelName || "no model",
				effort: frame.effort,
				used: display.usedTokens ?? 0,
				contextWindow: display.contextWindow,
				cost: display.cost,
				pct: display.usedPercent,
				muted,
				dim: (t) => theme.fg("dim", t),
				sep,
			});
	return statusRowLayout(left, right, width);
};

export const renderFooterRows = (frame: StatusFrame, theme: StatusTheme, includeHints: boolean): string[] => {
	const coreFooter = frame.coreFooter.map((line) => theme.fg("dim", line));
	return composeFooterLines({
		statuslineOn: frame.statusline.on,
		badgeOn: frame.statusline.badge,
		lines: [...frame.statusline.lines],
		coreFooter,
		badgeText: (() => {
			if (!frame.statusline.badge) return "";
			const effort = frame.effort;
			return effort && effort !== "off" ? `${effortBadgeSymbol(effort)} ${effort} · /effort` : "";
		})(),
		badgePaint: (s) => theme.fg("muted", s),
		hints: includeHints ? footerLineText(frame, theme) : "",
		width: frame.width,
	});
};
