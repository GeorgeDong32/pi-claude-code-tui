/*
This oracle owns what the status row and the footer rows say, for any frame the session hands
them. It owns `extensions/lib/cc-status-line.ts#renderStatusRow`,
`extensions/lib/cc-status-line.ts#buildStatusRightGroup` and
`extensions/lib/cc-status-line.ts#renderFooterRows` — with them, through their call trees,
`footerLineText`, `permissionModeLabel`, `stripDuplicateStats`, the mode paints and the hints.

Laws:
- status-row-content: For every frame, the status row's left part is `Compacting context…` with
  `(esc to cancel)` while a compaction is under way; the spinner frame, the verb under its
  shimmer and `(elapsed · esc to interrupt)`, followed by the usage statistics when there are
  any, while a run is under way; the last completion line otherwise, or nothing. Its right part
  is `model·effort│Ctx p% (used/window)│$cost`, each part only when it has something to show,
  and there is no right part when the statusline script printed.
- footer-content: For every frame, the footer rows are, in order, the statusline script's lines
  (the effort badge closing the first line when the badge is on and the effort is known), the
  core footer's lines, and the package's own line: the permission mode with
  `(shift+tab to cycle)`, the background-shell pill, the session-loop pill and the hints, the
  hints alone dropped while the editor has text; a notice chip sits at the right edge of that
  line. A frame with nothing to show still yields one blank row.
Authority: test/cc-status-line.test.ts, the five `frame …` tests; test/statusline.test.ts,
`composeFooterLines: …`; README, "Working indicators and session information".

```ts
renderStatusRow(frame({ phase: "idle", worked: "✻ Worked for 3s" }), theme) // → the completion line, dim, then the right group
renderStatusRow(frame({ phase: "running", cost: 0.042, stats: "$0.042 · 23% ctx · ↑1k" }), theme) // → spinner, verb, `(3s · esc to interrupt) · ↑1k`, then `m·high│Ctx 23% (46k/200k)│$0.04`
renderFooterRows(frame({ mode: "plan", shells: 2, chip: "⚠ core" }), theme, true) // → `⏸ plan mode on (shift+tab to cycle) · 2 shells · ! for bash…          ⚠ core`
renderFooterRows(frame({ loop: { activeCount: 1, pausedCount: 0, nextFireAt: NOW + 240_000 } }), theme, true) // → `… · ⟳ 1 loop (4m) · ! for bash…`, the pill painted accent, right after the shell pill
renderFooterRows(frame({ loop: { activeCount: 0, pausedCount: 2, nextFireAt: null } }), theme, true) // → `… · ◐ 2 loops paused · ! for bash…`, painted warning
renderFooterRows(frame({ script: ["a", "b"], badge: true, effort: "low" }), theme, true) // → `a                     ○ low · /effort`, `b`, then the package's line
```

A frame is described by small choices: the row width (ample, or tight, so rows are cut), the model name and effort, the run (idle, running or compacting,
how long ago it started, its verb in ASCII or wide cells, the spinner index, the last completion
line), the usage (plain or structured, used tokens, the context window, the cost, a known or
unknown percentage), the permission mode (ask, plan, auto, bypass, another mode or none; the
meta present, absent, or without that mode; the working statistics it publishes), background
shells, the statusline script (on or off, badge on or off, up to three lines, output or none),
a notice chip, whether the editor has text, core footer lines, and whether hints are included.

The driver builds the frame and renders both rows with a theme that paints each colour as its
own SGR code, so a row says both its text and its colours; the literal colours of the permission
modes are CC's own and are part of the promise. The model states each rule with its own
arithmetic (token and cost formats, durations, the spinner cycle and the shimmer band, the
badge's place) and lays the parts out for an ample width; pi-tui's `visibleWidth` measures both
sides, and lays the rows out with the width oracle's layout functions and pi-tui's truncation,
which it treats as given.

Limits: how a row is cut is the width oracle's (test/cc-status-line.oracle.ts), not this one's:
tight widths are judged on the width bound alone. The shimmer's place in the verb is part of the
promise because a verb that lost its shimmer looks frozen; its band and cycle are CC's. A mutant that makes the module itself fail to load
(a module initializer replaced by a value the spread cannot iterate) is reported as a setup
error, not judged: the oracle file imports the module statically, as every caller does.
*/

import { differs, oracleProperty, pass, violation, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import { truncateToWidth } from "@earendil-works/pi-tui";
import fc from "fast-check";
import { pinnedRightLayout, renderFooterRows, renderStatusRow, statusRowLayout, type StatusFrame } from "../extensions/lib/cc-status-line.ts";
import { appendBadge } from "../extensions/lib/statusline.ts";

type Effort = "none" | "off" | "minimal" | "low" | "medium" | "high" | "max";
type Mode = "none" | "ask" | "plan" | "auto" | "bypass" | "custom";
type Meta = "absent" | "covers" | "lacks";

interface History {
	tight: boolean;
	width: number;
	modelLen: number;
	modelEmpty: boolean;
	effort: Effort;
	phase: "idle" | "running" | "compacting";
	agoMs: number;
	verbLen: number;
	verbWide: boolean;
	spinnerIdx: number;
	workedLen: number;
	structured: boolean;
	used: number;
	window: number;
	cost: number;
	percent: number;
	percentKnown: boolean;
	sInput: number;
	sOutput: number;
	sCacheRead: number;
	sTps: number;
	mode: Mode;
	meta: Meta;
	stats: "none" | "money-ctx" | "plain" | "gaps";
	bgShells: number;
	loop: "none" | "empty" | "active" | "paused";
	loopCount: number;
	loopNoEta: boolean;
	loopRemMs: number;
	scriptOn: boolean;
	badgeOn: boolean;
	scriptLines: number;
	scriptHasOutput: boolean;
	chipLen: number;
	editorHasText: boolean;
	coreLines: number;
	includeHints: boolean;
}

interface Plan {
	h: History;
	frame: StatusFrame;
	states: string[];
}

interface Expected {
	status: string[] | null;
	footer: string[] | null;
	width: number;
}

const AMPLE = 240;
const NOW = 1_000_000;
const HINTS = "· ! for bash mode · ctrl+p model · ctrl+o tools";
// The values a history may hold; the constructed histories draw from the same lists as the arbitrary.
const COSTS = [0, 0.004, 0.02, 1.5] as const;
const WINDOWS = [0, 1000, 200_000, 1_000_000] as const;
const TPS = [0, 12.4, 88] as const;

// The observation's encoding: every theme colour is its own SGR code, so a row carries its text and its colours.
const CODES: Record<string, number> = { accent: 31, dim: 2, muted: 90, borderAccent: 94 };
const paint = (color: string, s: string): string => `\x1b[${CODES[color] ?? 97}m${s}\x1b[39m`;
const theme = { fg: paint, bold: (s: string): string => `\x1b[1m${s}\x1b[22m` };
const dim = (s: string): string => paint("dim", s);
const muted = (s: string): string => paint("muted", s);
const accent = (s: string): string => paint("accent", s);

// CC's own colours for the permission modes, as the package writes them.
const CC = { gray: "\x1b[38;2;153;153;153m", yellow: "\x1b[38;2;255;204;0m", teal: "\x1b[38;2;102;153;153m", red: "\x1b[38;2;255;102;102m", reset: "\x1b[39m" };
const cc = (code: string, s: string): string => `${code}${s}${CC.reset}`;
const gray = (s: string): string => cc(CC.gray, s);
const PM_PAINT: Record<string, (s: string) => string> = { ask: gray, plan: (s) => cc(CC.teal, s), auto: (s) => cc(CC.yellow, s), bypass: (s) => cc(CC.red, s) };
const META: Record<string, { icon: string; label: string }> = { ask: { icon: "?", label: "Ask" }, plan: { icon: "⏸", label: "Plan" }, auto: { icon: "↻", label: "Auto" }, bypass: { icon: "!", label: "Bypass" }, custom: { icon: "◇", label: "Custom Mode" } };

// Histories -----------------------------------------------------------------------------------------

const historyArb: fc.Arbitrary<History> = fc.record({
	tight: fc.boolean(),
	width: fc.integer({ min: 4, max: 40 }),
	modelLen: fc.integer({ min: 1, max: 10 }),
	modelEmpty: fc.boolean(),
	effort: fc.constantFrom<Effort>("none", "off", "minimal", "low", "medium", "high", "max"),
	phase: fc.constantFrom<History["phase"]>("idle", "running", "compacting"),
	agoMs: fc.integer({ min: 0, max: 200_000 }),
	verbLen: fc.integer({ min: 1, max: 9 }),
	verbWide: fc.boolean(),
	spinnerIdx: fc.integer({ min: 0, max: 40 }),
	workedLen: fc.nat({ max: 12 }),
	structured: fc.boolean(),
	used: fc.oneof(fc.constantFrom(0, 1, 999, 1000, 46_000, 999_999), fc.integer({ min: 0, max: 2_500_000 })),
	window: fc.constantFrom(...WINDOWS),
	cost: fc.constantFrom(...COSTS),
	percent: fc.integer({ min: 0, max: 130 }),
	percentKnown: fc.boolean(),
	sInput: fc.integer({ min: 0, max: 50_000 }),
	sOutput: fc.integer({ min: 0, max: 5_000 }),
	sCacheRead: fc.integer({ min: 0, max: 9_000 }),
	sTps: fc.constantFrom(...TPS),
	mode: fc.constantFrom<Mode>("none", "ask", "plan", "auto", "bypass", "custom"),
	meta: fc.constantFrom<Meta>("absent", "covers", "lacks"),
	stats: fc.constantFrom<History["stats"]>("none", "money-ctx", "plain", "gaps"),
	bgShells: fc.nat({ max: 3 }),
	loop: fc.constantFrom<History["loop"]>("none", "empty", "active", "paused"),
	loopCount: fc.nat({ max: 3 }),
	loopNoEta: fc.boolean(),
	loopRemMs: fc.oneof(
		fc.constantFrom(0, 60_000, 3_599_000, 3_600_000, 5_400_000, 7_199_000, 7_200_000, 86_399_000, 86_400_000, 172_800_000),
		fc.integer({ min: 0, max: 200_000_000 }),
	),
	scriptOn: fc.boolean(),
	badgeOn: fc.boolean(),
	scriptLines: fc.nat({ max: 3 }),
	scriptHasOutput: fc.boolean(),
	chipLen: fc.nat({ max: 8 }),
	editorHasText: fc.boolean(),
	coreLines: fc.nat({ max: 2 }),
	includeHints: fc.boolean(),
});

const base: History = {
	tight: false, width: 20, modelLen: 4, modelEmpty: false, effort: "none", phase: "idle", agoMs: 0, verbLen: 5, verbWide: false, spinnerIdx: 0, workedLen: 0,
	structured: false, used: 0, window: WINDOWS[2], cost: 0, percent: 0, percentKnown: false, sInput: 0, sOutput: 0, sCacheRead: 0, sTps: 0,
	mode: "none", meta: "absent", stats: "none", bgShells: 0, loop: "none", loopCount: 0, loopNoEta: false, loopRemMs: 0, scriptOn: false, badgeOn: false, scriptLines: 0, scriptHasOutput: false, chipLen: 0, editorHasText: false, coreLines: 0, includeHints: true,
};
const history = (over: Partial<History>): History => ({ ...base, ...over });

const constructedHistories: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{ name: "idle with nothing to show", enters: ["idle-without-completion", "no-right-numbers", "blank-footer-row", "typed-text-hides-hints"], build: (): History => history({ editorHasText: true }) },
	{ name: "idle after a turn", enters: ["last-completion-line", "whole-right-group"], build: (): History => history({ workedLen: 6, effort: "high", used: 46_000, cost: COSTS[2] }) },
	{ name: "running with structured usage over a wide verb", enters: ["running", "structured-stats", "shimmer-over-wide-cells"], build: (): History => history({ phase: "running", agoMs: 65_000, verbWide: true, structured: true, sInput: 1500, sOutput: 300, sCacheRead: 200, sTps: TPS[2], spinnerIdx: 5 }) },
	{ name: "running with the mode's statistics stripped", enters: ["running", "pm-stats-stripped"], build: (): History => history({ phase: "running", agoMs: 9_000, stats: "money-ctx", cost: COSTS[2] }) },
	{ name: "running with the mode's duplicates kept", enters: ["running", "pm-stats-kept"], build: (): History => history({ phase: "running", agoMs: 1_400, stats: "money-ctx" }) },
	{ name: "running with the mode's duplicates stripped by the percentage", enters: ["running", "pm-stats-stripped"], build: (): History => history({ phase: "running", agoMs: 1_400, stats: "money-ctx", percentKnown: true, percent: 23 }) },
	{ name: "running with a gap in the mode's statistics", enters: ["running", "pm-stats-kept"], build: (): History => history({ phase: "running", agoMs: 1_400, stats: "gaps" }) },
	{ name: "compacting", enters: ["compacting"], build: (): History => history({ phase: "compacting", agoMs: 1_000, spinnerIdx: 3 }) },
	{ name: "the script printed", enters: ["script-owns-numbers", "badge-closes-first-line"], build: (): History => history({ scriptOn: true, scriptLines: 2, scriptHasOutput: true, used: 1000, cost: COSTS[2], effort: "low", badgeOn: true, coreLines: 1 }) },
	{ name: "a known percentage without a window", enters: ["pct-without-window"], build: (): History => history({ percentKnown: true, percent: 37, window: 0 }) },
	{ name: "ask with its meta", enters: ["mode-ask", "mode-with-meta"], build: (): History => history({ mode: "ask", meta: "covers" }) },
	{ name: "plan without its meta", enters: ["mode-plan", "mode-without-meta"], build: (): History => history({ mode: "plan", meta: "absent" }) },
	{ name: "auto with its meta", enters: ["mode-auto", "mode-with-meta"], build: (): History => history({ mode: "auto", meta: "covers", bgShells: 1 }) },
	{ name: "bypass without its meta", enters: ["mode-bypass", "mode-without-meta"], build: (): History => history({ mode: "bypass", meta: "absent" }) },
	{ name: "a meta without the mode", enters: ["mode-custom", "mode-outside-meta"], build: (): History => history({ mode: "custom", meta: "lacks" }) },
	{ name: "shells and a chip", enters: ["shell-pill", "chip-at-right-edge"], build: (): History => history({ mode: "plan", meta: "covers", bgShells: 2, chipLen: 5 }) },
	{ name: "an active loop with a minute eta", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 240_000 }) },
	{ name: "two active loops with an hours eta", enters: ["loop-pill"], build: (): History => history({ mode: "auto", meta: "covers", loop: "active", loopCount: 2, loopRemMs: 5_400_000 }) },
	{ name: "a paused loop pill", enters: ["loop-paused-pill"], build: (): History => history({ loop: "paused", loopCount: 2 }) },
	{ name: "a loop pill hidden by typed text", enters: ["typed-text-hides-hints", "loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 30_000, editorHasText: true }) },
	{ name: "a loop pill and a chip", enters: ["loop-pill", "chip-at-right-edge"], build: (): History => history({ loop: "active", loopCount: 3, loopRemMs: 100_000_000, chipLen: 5 }) },
	{ name: "an active loop with no next fire", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopNoEta: true }) },
	{ name: "an empty loop channel", enters: ["idle-without-completion", "no-right-numbers"], build: (): History => history({ loop: "empty" }) },
	{ name: "a loop eta on the hour", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 7_200_000 }) },
	{ name: "a loop eta rounding up to the hour", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 3_599_000 }) },
	{ name: "a loop eta rounding up to two hours", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 7_199_000 }) },
	{ name: "a loop eta at the minute boundary", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 2, loopRemMs: 60_000 }) },
	{ name: "a loop eta at the day boundary", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 86_400_000 }) },
	{ name: "a loop eta rounding up to the day", enters: ["loop-pill"], build: (): History => history({ loop: "active", loopCount: 1, loopRemMs: 86_399_000 }) },
	{ name: "a chip beside typed text", enters: ["chip-beside-typed-text"], build: (): History => history({ mode: "auto", editorHasText: true, chipLen: 4 }) },
	{ name: "typing", enters: ["typed-text-hides-hints", "shell-pill"], build: (): History => history({ mode: "auto", editorHasText: true, bgShells: 1 }) },
	{ name: "hints left out", enters: ["hints-left-out"], build: (): History => history({ mode: "bypass", includeHints: false, coreLines: 1 }) },
	{ name: "the badge on the script's first line", enters: ["badge-closes-first-line"], build: (): History => history({ scriptOn: true, scriptLines: 2, badgeOn: true, effort: "medium" }) },
	{ name: "no badge without an effort", enters: ["badge-without-effort"], build: (): History => history({ scriptOn: true, scriptLines: 1, badgeOn: true, effort: "off" }) },
	{ name: "a tight row", enters: ["tight"], build: (): History => history({ tight: true, width: 12, phase: "running", scriptOn: true, scriptLines: 1, chipLen: 4 }) },
];

const states: ReadonlyArray<string> = [
	"idle-without-completion", "last-completion-line", "running", "compacting", "shimmer-over-wide-cells", "structured-stats", "pm-stats-stripped", "pm-stats-kept",
	"script-owns-numbers", "whole-right-group", "no-right-numbers", "pct-without-window",
	"mode-ask", "mode-plan", "mode-auto", "mode-bypass", "mode-custom", "mode-with-meta", "mode-without-meta", "mode-outside-meta",
	"shell-pill", "loop-pill", "loop-paused-pill", "chip-at-right-edge", "chip-beside-typed-text", "typed-text-hides-hints", "hints-left-out", "badge-closes-first-line", "badge-without-effort", "blank-footer-row", "tight",
];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 120, fixedSeeds: [3, 5], constructed: constructedHistories, states };

const scriptRows = (h: History): boolean => h.scriptOn && h.scriptLines > 0;
const showsNumbers = (h: History): boolean => h.cost > 0 || h.percentKnown;
const hasPct = (h: History): boolean => h.percentKnown || (h.window > 0 && h.used > 0);
const blankFooter = (h: History): boolean => !scriptRows(h) && h.coreLines === 0 && (!h.includeHints || (h.mode === "none" && h.editorHasText && h.chipLen === 0));

const statesOf = (h: History): string[] => {
	const s: string[] = [];
	if (h.phase === "idle") s.push(h.workedLen > 0 ? "last-completion-line" : "idle-without-completion");
	if (h.phase === "running") s.push("running");
	if (h.phase === "compacting") s.push("compacting");
	if (h.phase === "running" && h.verbWide) s.push("shimmer-over-wide-cells");
	if (h.phase === "running" && h.structured) s.push("structured-stats");
	if (h.phase === "running" && !h.structured && h.stats !== "none") s.push(h.scriptHasOutput || showsNumbers(h) ? "pm-stats-stripped" : "pm-stats-kept");
	if (h.scriptHasOutput) s.push("script-owns-numbers");
	else if (h.cost > 0 && hasPct(h)) s.push("whole-right-group");
	else if (h.cost === 0 && !hasPct(h)) s.push("no-right-numbers");
	if (h.percentKnown && h.window === 0) s.push("pct-without-window");
	if (h.mode !== "none") s.push(`mode-${h.mode}`, h.meta === "covers" ? "mode-with-meta" : h.meta === "lacks" ? "mode-outside-meta" : "mode-without-meta");
	if (h.includeHints && h.bgShells > 0) s.push("shell-pill");
	if (h.includeHints && h.loop === "active" && h.loopCount > 0) s.push("loop-pill");
	if (h.includeHints && h.loop === "paused" && h.loopCount > 0) s.push("loop-paused-pill");
	if (h.includeHints && h.chipLen > 0) s.push(h.editorHasText ? "chip-beside-typed-text" : "chip-at-right-edge");
	if (h.includeHints && h.editorHasText && h.chipLen === 0) s.push("typed-text-hides-hints");
	if (!h.includeHints) s.push("hints-left-out");
	if (scriptRows(h) && h.badgeOn) s.push(h.effort === "none" || h.effort === "off" ? "badge-without-effort" : "badge-closes-first-line");
	if (blankFooter(h)) s.push("blank-footer-row");
	if (h.tight) s.push("tight");
	return s;
};

// Resolve: the frame the driver hands the renderer ----------------------------------------------------

const model_ = (h: History): string => (h.modelEmpty ? "" : "m".repeat(h.modelLen));
const effortOf = (h: History): string | undefined => (h.effort === "none" ? undefined : h.effort);
const verbOf = (h: History): string => (h.verbWide ? "漢" : "v").repeat(h.verbLen);
const workedOf = (h: History): string => (h.workedLen > 0 ? `✻ W${"o".repeat(h.workedLen)}` : "");
const statsOf = (h: History): string => (h.stats === "none" ? "" : h.stats === "money-ctx" ? "$0.042 · 23% ctx · ↑1k" : h.stats === "plain" ? "↑1k · ↓2k" : "↑1k ·  · ↓2k");
const scriptLinesOf = (h: History): string[] => Array.from({ length: h.scriptLines }, (_, i) => `s${i}`.repeat(3));
const coreOf = (h: History): string[] => Array.from({ length: h.coreLines }, (_, i) => `core ${i}`);
const chipOf = (h: History): string => "c".repeat(h.chipLen);

const resolve = (h: History): Plan => ({
	h,
	states: statesOf(h),
	frame: {
		width: h.tight ? h.width : AMPLE,
		now: NOW,
		modelName: model_(h),
		effort: effortOf(h),
		usage: {
			cost: h.cost,
			usedPercent: h.percentKnown ? h.percent : null,
			usedTokens: h.used === 0 ? null : h.used,
			contextWindow: h.window,
			totalInput: h.sInput,
			totalOutput: h.sOutput,
			structured: h.structured ? { input: h.sInput, output: h.sOutput, cacheRead: h.sCacheRead, tps: h.sTps } : null,
		},
		pm: { workingStats: statsOf(h), mode: h.mode === "none" ? "" : h.mode, ...(h.meta === "absent" ? {} : { meta: (h.meta === "covers" ? META : h.mode === "plan" ? { ask: META.ask! } : { plan: META.plan! }) as StatusFrame["pm"]["meta"] }) },
		bgShells: h.bgShells,
		loop: h.loop === "none"
			? null
			: h.loop === "empty"
				? { activeCount: 0, pausedCount: 0, nextFireAt: null }
				: h.loop === "active"
					? { activeCount: Math.max(1, h.loopCount), pausedCount: 0, nextFireAt: h.loopNoEta ? null : NOW + h.loopRemMs }
					: { activeCount: 0, pausedCount: Math.max(1, h.loopCount), nextFireAt: null },
		run: { running: h.phase === "running", compacting: h.phase === "compacting", spinnerIdx: h.spinnerIdx, runStart: NOW - h.agoMs, verb: verbOf(h), lastWorkedLine: workedOf(h) },
		statusline: { on: h.scriptOn, badge: h.badgeOn, lines: scriptLinesOf(h), hasOutput: h.scriptHasOutput },
		noticeChip: chipOf(h),
		editorHasText: h.editorHasText,
		coreFooter: coreOf(h),
	},
});

// Model: what the rows say ---------------------------------------------------------------------------

const tokens = (n: number): string => (n < 1000 ? `${n}` : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1)}M`);
const dollars = (cost: number): string => `$${cost >= 0.01 ? cost.toFixed(2) : cost.toFixed(4)}`;
const duration = (ms: number): string => {
	const s = Math.round(ms / 1000);
	return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};
const BLOSSOM = ["·", "✢", "✱", "✶", "✻", "✽"];
const FRAMES = [...BLOSSOM, ...[...BLOSSOM].reverse()];
const MONEY = /^\$\d+(?:\.\d+)?$/;
const CTX = /^\d+(?:\.\d+)?% ctx$/;
// A money segment and a ctx segment are the ones the right group already shows; exec, since the repo's lint reads RegExp.test( as a registered test.
const duplicate = (segment: string): boolean => MONEY.exec(segment) !== null || CTX.exec(segment) !== null;
const strip = (pmStats: string): string => pmStats.split(" · ").filter((s) => s.length > 0 && !duplicate(s)).join(" · ");
const badgeSymbol = (effort: string): string => (effort === "minimal" || effort === "low" ? "○" : effort === "medium" ? "◐" : effort === "max" ? "◉" : "●");

/** The verb with the shimmer band where the clock put it: a band of three cells, leading in two ticks, trailing out four. */
const shimmered = (verbText: string, elapsedMs: number): string => {
	const visible = verbText.length + verbText.split("漢").length - 1;
	const glimmer = (Math.floor(Math.max(0, elapsedMs) / 200) % (visible + 2 + 4)) - 2;
	const start = Math.max(0, glimmer - 1);
	const end = Math.min(verbText.length, glimmer - 1 + 2 + 1);
	if (start >= verbText.length || end <= 0) return accent(verbText);
	return (start > 0 ? accent(verbText.slice(0, start)) : "") + paint("borderAccent", verbText.slice(start, end)) + (end < verbText.length ? accent(verbText.slice(end)) : "");
};

/** `model·effort│Ctx p% (used/window)│$cost`, each part only when it has something to show. */
const rightGroup = (h: History, sep: string): string => {
	const model = model_(h) || "no model";
	const effort = effortOf(h);
	const used = h.used === 0 ? 0 : h.used;
	const out = [muted(effort ? `${model}·${effort}` : model)];
	const pct = h.percentKnown ? h.percent : h.window > 0 && used > 0 ? Math.min(100, Math.round((used / h.window) * 100)) : null;
	if (pct !== null && h.window > 0 && used > 0) out.push(`${dim("Ctx ")}${muted(`${pct}%`)}${dim(`(${tokens(used)}/${tokens(h.window)})`)}`);
	else if (pct !== null) out.push(`${dim("Ctx ")}${muted(`${pct}%`)}`);
	if (h.cost > 0) out.push(muted(dollars(h.cost)));
	return out.join(sep);
};

const statusRow = (h: History, width: number): string => {
	const sep = dim("│");
	const scriptOwns = h.scriptHasOutput;
	const stats = h.structured
		? [`↑${tokens(h.sInput)}`, `↓${tokens(h.sOutput)}`, ...(h.sCacheRead > 0 ? [`R${tokens(h.sCacheRead)}`] : []), ...(h.sTps > 0 ? [`⚡${Math.round(h.sTps)} tok/s`] : [])].join(" · ")
		: scriptOwns || showsNumbers(h)
			? strip(statsOf(h))
			: statsOf(h);
	const frame = accent(FRAMES[h.spinnerIdx % FRAMES.length]!);
	const left =
		h.phase === "compacting"
			? `${frame} ${accent("Compacting context…")} ${dim("(esc to cancel)")}`
			: h.phase === "running"
				? `${frame} ${shimmered(`${verbOf(h)}…`, h.agoMs)} ${dim(`(${duration(h.agoMs)} · esc to interrupt)`)}${stats ? ` ${dim(stats)}` : ""}`
				: workedOf(h)
					? dim(workedOf(h))
					: "";
	return statusRowLayout(left, scriptOwns ? "" : rightGroup(h, sep), width)[0]!;
};

/** The loop pill the loop channel paints: `· ⟳ N loops (eta)` accent while any job is active, else `· ◐ N loops paused` warning. */
const loopPillOf = (h: History): string => {
	if (h.loop === "none" || h.loop === "empty") return "";
	const n = Math.max(1, h.loopCount);
	if (h.loop === "active") {
		const rem = h.loopNoEta ? null : h.loopRemMs;
		let eta = "";
		if (rem !== null) {
			if (rem < 60_000) eta = "<1m";
			else {
				const totalMins = Math.ceil(rem / 60_000);
				if (totalMins < 60) eta = `${totalMins}m`;
				else if (totalMins < 1440) {
					const hours = Math.floor(totalMins / 60);
					const mins = totalMins % 60;
					eta = mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
				} else eta = `${Math.floor(totalMins / 1440)}d`;
			}
		}
		return ` ${accent(`· ⟳ ${n === 1 ? "1 loop" : `${n} loops`}${eta ? ` (${eta})` : ""}`)}`;
	}
	return ` ${paint("warning", `· ◐ ${n === 1 ? "1 loop paused" : `${n} loops paused`}`)}`;
};

/** The package's own footer line: the mode, the shell pill, the loop pill, the hints, and a chip at the right edge. */
const ownLine = (h: History, width: number): string => {
	const label = h.mode === "none" ? "" : `${(PM_PAINT[h.mode] ?? gray)(`${h.meta === "covers" ? META[h.mode]!.icon : "●"} ${h.meta === "covers" ? META[h.mode]!.label.toLowerCase() : h.mode} mode on`)}${gray(" (shift+tab to cycle)")}`;
	const pill = h.bgShells > 0 ? ` ${accent(`· ${h.bgShells === 1 ? "1 shell" : `${h.bgShells} shells`}`)}` : "";
	const loopPill = loopPillOf(h);
	const chip = chipOf(h);
	if (chip === "") return truncateToWidth(h.editorHasText ? label : `${label}${pill}${loopPill} ${dim(HINTS)}`, width, h.editorHasText ? "" : undefined);
	return pinnedRightLayout(h.editorHasText ? label : `${label}${pill}${loopPill} ${dim(HINTS)}`, chip, width);
};

const footerRows = (h: History, width: number): string[] => {
	const rows: string[] = [];
	const lines = scriptLinesOf(h);
	if (scriptRows(h)) {
		const first = truncateToWidth(lines[0]!, width, "…");
		const badgeText = h.badgeOn && effortOf(h) !== undefined && h.effort !== "off" ? `${badgeSymbol(h.effort)} ${h.effort} · /effort` : "";
		const line0 = h.badgeOn && badgeText !== "" ? (appendBadge(first, muted(badgeText), width) ?? first) : first;
		rows.push(line0, ...lines.slice(1).map((line) => truncateToWidth(line, width, "…")));
	}
	rows.push(...coreOf(h).map((line) => truncateToWidth(dim(line), width, "…")));
	if (h.includeHints) {
		const own = ownLine(h, width);
		if (own !== "") rows.push(own);
	}
	return rows.length > 0 ? rows : [""];
};

const model = (plan: Plan): Expected => {
	const { h } = plan;
	const width = h.tight ? h.width : AMPLE;
	return { status: [statusRow(h, width)], footer: footerRows(h, width), width };
};

// Driver ---------------------------------------------------------------------------------------------

const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void): void => {
	for (const s of plan.states) observe("reach", s);
	try {
		observe("status", renderStatusRow(plan.frame, theme));
		observe("footer", renderFooterRows(plan.frame, theme, plan.h.includeHints));
	} catch (thrown) {
		observe("error", String((thrown as Error)?.message ?? thrown));
	}
};

// Check ---------------------------------------------------------------------------------------------

const value = (obs: ReadonlyArray<Observation>, checkpoint: string): unknown => obs.find((o) => o.checkpoint === checkpoint)?.value;

const rowsOf = (obs: ReadonlyArray<Observation>, checkpoint: string): string[] | undefined => {
	const v = value(obs, checkpoint);
	return Array.isArray(v) && v.every((row) => typeof row === "string") ? (v as string[]) : undefined;
};

const CHECKPOINT: Record<"status-row-content" | "footer-content", "status" | "footer"> = { "status-row-content": "status", "footer-content": "footer" };

const checkRows = (obs: ReadonlyArray<Observation>, expected: Expected, law: "status-row-content" | "footer-content"): ReturnType<typeof differs> => {
	const error = value(obs, "error");
	if (error !== undefined) return violation("rows", `the renderer threw: ${error}`, law);
	const rows = rowsOf(obs, CHECKPOINT[law]);
	if (!rows) return violation(law, "the driver did not report the rows", law);
	return differs(law, law, rows, expected[CHECKPOINT[law]], law === "status-row-content" ? "the status row" : "the footer rows");
};

const replace = (obs: ReadonlyArray<Observation>, checkpoint: string, value_: unknown): ReadonlyArray<Observation> => obs.map((o) => (o.checkpoint === checkpoint ? { checkpoint, value: value_ } : o));

oracleProperty<History, Expected, Plan>({
	id: "status-row-content",
	law: {
		statement:
			"For every frame, the status row's left part is `Compacting context…` with `(esc to cancel)` while a compaction is under way; the spinner frame, the verb under its shimmer and `(elapsed · esc to interrupt)`, followed by the usage statistics when there are any, while a run is under way; the last completion line otherwise, or nothing. Its right part is `model·effort│Ctx p% (used/window)│$cost`, each part only when it has something to show, and there is no right part when the statusline script printed.",
		authority: "test/cc-status-line.test.ts, the `frame status row: …` tests; README, \"Working indicators and session information\".",
		limits: "How a row is cut is the width oracle's (test/cc-status-line.oracle.ts): its layout functions and pi-tui's truncation are given here. The ask entry of the mode paints is the fallback paint, and a badge text computed while the badge is off is never read: neither can be told from its absence.",
	},
	histories,
	owns: ["extensions/lib/cc-status-line.ts#renderStatusRow", "extensions/lib/cc-status-line.ts#buildStatusRightGroup"],
	resolve,
	model,
	driver,
	check: (_plan, obs, expected) => checkRows(obs, expected, "status-row-content") ?? pass,
	calibrations: [
		{
			name: "a cost left out of the right group is rejected",
			law: "status-row-content",
			history: { constructed: "idle after a turn" },
			corrupt: (trace) => {
				const rows = rowsOf(trace, "status");
				return rows && replace(trace, "status", rows.map((row) => row.replace("$0.02", "$0.0")));
			},
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "footer-content",
	law: {
		statement:
			"For every frame, the footer rows are, in order, the statusline script's lines (the effort badge closing the first line when the badge is on and the effort is known), the core footer's lines, and the package's own line: the permission mode with `(shift+tab to cycle)`, the background-shell pill, the session-loop pill — `· ⟳ N loops (eta)` accent-painted while active jobs exist, `· ◐ N loops paused` warning-painted otherwise, absent without a loop channel — and the hints, the hints alone dropped while the editor has text; a notice chip sits at the right edge of that line. A frame with nothing to show still yields one blank row.",
		authority: "test/cc-status-line.test.ts, the `frame footer: …` tests; test/statusline.test.ts, `composeFooterLines: …`; README, \"Working indicators and session information\".",
		limits: "How a row is cut is the width oracle's (test/cc-status-line.oracle.ts): its layout functions and pi-tui's truncation are given here. The ask entry of the mode paints is the fallback paint, and a badge text computed while the badge is off is never read: neither can be told from its absence.",
	},
	histories,
	owns: ["extensions/lib/cc-status-line.ts#renderFooterRows"],
	resolve,
	model,
	driver,
	check: (_plan, obs, expected) => checkRows(obs, expected, "footer-content") ?? pass,
	calibrations: [
		{
			name: "the sections in the wrong order are rejected",
			law: "footer-content",
			history: { constructed: "the script printed" },
			corrupt: (trace) => {
				const rows = rowsOf(trace, "footer");
				return rows && replace(trace, "footer", [...rows].reverse());
			},
			driver,
		},
		{
			name: "the hints kept while typing are rejected",
			law: "footer-content",
			history: { constructed: "typing" },
			corrupt: (trace) => {
				const rows = rowsOf(trace, "footer");
				return rows && replace(trace, "footer", rows.map((row) => `${row} · ! for bash mode`));
			},
			driver,
		},
	],
});
