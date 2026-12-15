import { truncateToWidth, wrapTextWithAnsi, type MarkdownTheme } from "@earendil-works/pi-tui";

import { expandKeyHint, thinkingToggleHint } from "./cc-style.ts";
import type { CCTheme } from "./cc-rows.ts";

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

export interface MirrorHintInfo {
	title: string;
	state: string;
	steerPending: number;
	canSteer: boolean;
	canStop: boolean;
}

export const mirrorHintRow = (theme: CCTheme, info: MirrorHintInfo, width: number): string => {
	const parts = ["⎿ mirror", info.title, info.state];
	if (info.steerPending > 0) parts.push(`${info.steerPending} steer${info.steerPending === 1 ? "" : "s"} pending`);
	if (info.canSteer) parts.push("Enter steers", "option+enter queues");
	if (info.canStop) parts.push("/stop");
	if (!info.canSteer && !info.canStop) parts.push("read-only");
	parts.push(`${thinkingToggleHint()} thinking`, `${expandKeyHint()} tools`, "ctrl+d quit");
	return truncateToWidth(theme.fg("dim", parts.join(" · ")), Math.max(1, width), "…");
};
