import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type MarkdownTheme } from "@earendil-works/pi-tui";

import { expandKeyHint, thinkingToggleHint } from "./cc-style.ts";
import type { CCTheme } from "./cc-rows.ts";
import { buildStatusRightGroup, SPINNER_FRAMES, statusRowLayout } from "./cc-status-line.ts";
import { formatDuration } from "./format.ts";
import { SPINNER_TICK_MS, shimmerSegments, glimmerIndexAt } from "./spinner-shimmer.ts";
import type { MirrorDockView } from "./cc-mirror-session.ts";

type FullTheme = CCTheme & { italic(s: string): string; underline(s: string): string; strikethrough(s: string): string };

// pi's own chat derives the Markdown theme from the Theme's named colors, and pi-tui's Markdown throws on a theme that lacks a key.
export const markdownThemeFrom = (theme: CCTheme): MarkdownTheme => {
	const full = theme as FullTheme;
	return {
		heading: (t) => theme.fg("mdHeading", t),
		link: (t) => theme.fg("mdLink", t),
		linkUrl: (t) => theme.fg("mdLinkUrl", t),
		code: (t) => theme.fg("mdCode", t),
		codeBlock: (t) => theme.fg("mdCodeBlock", t),
		codeBlockBorder: (t) => theme.fg("mdCodeBlockBorder", t),
		quote: (t) => theme.fg("mdQuote", t),
		quoteBorder: (t) => theme.fg("mdQuoteBorder", t),
		hr: (t) => theme.fg("mdHr", t),
		listBullet: (t) => theme.fg("mdListBullet", t),
		bold: (t) => full.bold(t),
		italic: (t) => full.italic(t),
		underline: (t) => full.underline(t),
		strikethrough: (t) => full.strikethrough(t),
	};
};

export const mirrorNoteRow = (theme: CCTheme, text: string): string => theme.fg("dim", `· ${text}`);

export const mirrorQueuedRow = (theme: CCTheme, mode: string): string[] =>
	mode === "follow_up" ? [theme.fg("dim", "  (queued for the next turn boundary)")] : [];

export const mirrorThinkingRows = (theme: CCTheme, text: string, expanded: boolean, width: number): string[] => {
	const head = truncateToWidth(theme.fg("dim", expanded ? `✻ Thinking (${thinkingToggleHint()} to collapse)` : `✻ Thinking… (${thinkingToggleHint()} to expand)`), width, "…");
	if (!expanded) return [head];
	return [head, ...wrapTextWithAnsi(text, Math.max(1, width - 2)).map((line) => truncateToWidth(theme.fg("dim", `  ${line}`), width, "…"))];
};

/** What the main session knows about its own model, looked up for the child's. */
export interface MirrorModelInfo {
	label: string;
	contextWindow: number;
}

/** The status row the main session would draw for the child: its turn on the left, its model and usage on the right. */
export const mirrorStatusRow = (theme: CCTheme, view: MirrorDockView, model: MirrorModelInfo | undefined, width: number, now: number): string[] => {
	const dim = (s: string): string => theme.fg("dim", s);
	const accent = (s: string): string => theme.fg("accent", s);
	const suffix = view.steerPending > 0 ? ` · ${view.steerPending} steer${view.steerPending === 1 ? "" : "s"} pending` : !view.canSteer && !view.canStop ? " · read-only" : "";
	let left: string;
	if (view.phase === "running" || view.phase === "queued") {
		const elapsed = view.elapsedMs ?? 0;
		const frame = SPINNER_FRAMES[Math.floor(now / SPINNER_TICK_MS) % SPINNER_FRAMES.length]!;
		const verbText = `${view.phase === "queued" ? "Queued" : view.verb}…`;
		const seg = shimmerSegments(verbText, glimmerIndexAt(elapsed, visibleWidth(verbText)));
		const painted = (seg.before ? accent(seg.before) : "") + (seg.shimmer ? theme.fg("borderAccent", seg.shimmer) : "") + (seg.after ? accent(seg.after) : "");
		left = `${accent(frame)} ${painted} ${dim(`(${formatDuration(elapsed)}${suffix})`)}`;
	} else if (view.phase === "terminal") left = dim(`✻ Run ${view.stateLabel} · ${formatDuration(view.runMs ?? 0)}${suffix}`);
	else if (view.phase === "unavailable") left = dim(`✻ Status unavailable${suffix}`);
	else left = view.lastTurnLine ? dim(`${view.lastTurnLine}${suffix}`) : "";
	const right = buildStatusRightGroup({
		model: model?.label ?? view.model?.id ?? "subagent",
		effort: view.effort,
		used: view.usage.context,
		contextWindow: model?.contextWindow ?? 0,
		cost: view.usage.cost,
		pct: undefined,
		muted: (s) => theme.fg("muted", s),
		dim,
		sep: theme.fg("dim", "│"),
	});
	return statusRowLayout(left, right, width);
};

/** The keys that do something in the mirror, in the footer's own words. */
export const mirrorFooterRow = (theme: CCTheme, view: Pick<MirrorDockView, "canSteer" | "canStop">, width: number): string => {
	const parts = view.canSteer ? ["enter steer", "opt+enter queue"] : [];
	if (view.canStop) parts.push("/stop");
	if (!view.canSteer && !view.canStop) parts.unshift("read-only");
	parts.push(`${thinkingToggleHint()} thinking`, `${expandKeyHint()} tools`, "ctrl+d quit");
	return truncateToWidth(theme.fg("dim", parts.join(" · ")), Math.max(1, width), "…");
};
