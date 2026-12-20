/*
This oracle owns the width contract of the status row and the footer rows:
every row that `statusRowLayout`, `pinnedRightLayout` and `composeFooterLines`
return fits the row it is drawn on, and the left and right parts keep their
places while the row shrinks. It is checked on the strings those three calls
return. It owns `extensions/lib/cc-status-line.ts#statusRowLayout`,
`extensions/lib/cc-status-line.ts#pinnedRightLayout`,
`extensions/lib/cc-status-line.ts#composeFooterLines` and
`extensions/lib/statusline.ts#appendBadge` (the badge's own return, by `badge-value`).

```ts
statusRowLayout("ab", "cd", 10) // → ["ab      cd"]: the right part sits at the right edge, gap ≥ 2
pinnedRightLayout("a".repeat(60), "right", 20) // → the start of the left part, "…", ≥ 2 spaces, "right"
composeFooterLines({ …lines: ["abc"], badgeOn: true, badgeText: "effort", width: 9 }) // → ["abc  effort"]: the badge fills the row exactly
statusRowLayout("ab", "cdef", 7) // → "ab  " followed by the start of "cdef" and pi-tui's truncation dots
statusRowLayout("left", "", 10) // → ["left"]: no right part, no padding
composeFooterLines({ …lines: ["x".repeat(200)], width: 80 }) // → every row at most 80 cells wide
```

Why does the right part not simply follow the left? A row is one terminal
line: pi-tui's main screen throws `Rendered line N exceeds terminal width` and
stops the TUI when a component hands it a wider line, and a line is only as
wide as its widest part. So each row is laid out from two cell budgets, the
left width and the right width, against the row width.

The row width decides among three cases. With room for both parts and a gap of
at least two cells, the row is the left part, spaces up to the row width, and
the right part at the right edge. Without room, `statusRowLayout` keeps the
left part and the two-space gap and cuts the right part; `pinnedRightLayout`
keeps the right part whole and cuts the left part to a budget, ending it with
"…". Once the row is narrower than the right part, the right part itself is
cut and nothing of the left part is drawn. An empty right part means a plain
truncated left part with no padding. In the footer, a statusline script's line
is cut to the row like every other row; an effort badge joins the first of
those lines when the line, two cells and the badge fill at most the row, and
then sits at the right edge, exactly at the edge when the three fill the row.

When a law breaks, the caller sees one of three things: the TUI stops with the
width error above; a chip that should sit at the right edge jumps to the left;
or the left part loses cells it still had room for.

The model needs only the two cell budgets and the row width: it says which
case the row is in and, where the law gives an exact row, what that row is.
The histories vary the parts over ASCII, wide CJK and emoji cells and SGR
colour, and the row width over the case boundaries: exact fit, one cell short,
no room for the left part, one spare cell, the first left cell, zero, and the
badge's exact fit. The driver calls the three functions and observes their rows; it never observes how
a row was built. The check measures rows with pi-tui's `visibleWidth`, the same
measure the main screen enforces, and compares exact rows where a law states
one. Text is made of letters, "漢", "👍" and SGR sequences only (a part with no
cells is the empty string): the parts never contain a dot, so a run of dots at
the end of a row is always pi-tui's truncation marker, whose exact form is
pi-tui's own.

Limits: with an empty left part, `pinnedRightLayout` draws the right part at
the left edge while `statusRowLayout` pads it to the right edge; the authority
does not say which is intended, so neither is required here. With one spare
cell beside the right part, the right part survives but is not moved to the
right edge; the authority covers only rows with room for a gap. Control
characters in a part (tab, CR, LF, NUL) are outside these laws: the histories
do not generate them. The order of the footer's sections and the badge are
pinned by `test/cc-status-line.test.ts`, not here. Two guards are equivalent
as written and no law can tell them apart: `statusRowLayout`'s fit check at
exactly two spare cells gives the same row as the squeeze branch below it (a
two-space join), and `renderFooterRows`' `coreFooter.length > 0` over an
empty array loops zero times either way.
*/

import { differs, oracleProperty, pass, violation, type FixedHistory, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import { visibleWidth } from "@earendil-works/pi-tui";
import fc from "fast-check";
import { composeFooterLines, pinnedRightLayout, statusRowLayout } from "../extensions/lib/cc-status-line.ts";
import { appendBadge } from "../extensions/lib/statusline.ts";

interface Text {
	ascii: number;
	cjk: number;
	emoji: number;
	painted: boolean;
}

type WidthMode = "random" | "exact-fit" | "one-short" | "right-only" | "right-plus-one" | "first-left-cell" | "room-for-left" | "zero" | "one" | "badge-exact-fit";

interface History {
	widthMode: WidthMode;
	width: number;
	left: Text;
	right: Text;
	footer: {
		on: boolean;
		badgeOn: boolean;
		badge: Text;
		lineCount: number;
		line0: Text;
		line1: Text;
		line2: Text;
		coreCount: number;
		core0: Text;
		core1: Text;
		hintsLen: number;
	};
}

interface Plan {
	width: number;
	left: string;
	right: string;
	leftW: number;
	rightW: number;
	footer: { statuslineOn: boolean; badgeOn: boolean; badge: string; badgeW: number; lines: string[]; line0W: number; coreFooter: string[]; hints: string };
	states: string[];
}

interface Expected {
	width: number;
	left: string;
	right: string;
	leftW: number;
	rightW: number;
	rightAligned: string | null;
	firstFooterRow: string | null;
	badgeValue: string | null;
}

const textOf = (t: Text): string => {
	const s = "a".repeat(t.ascii) + "漢".repeat(t.cjk) + "👍".repeat(t.emoji);
	return t.painted && s !== "" ? `\x1b[31m${s}\x1b[0m` : s;
};
const cellsOf = (t: Text): number => t.ascii + 2 * t.cjk + 2 * t.emoji;

const SGR = /\x1b\[[0-9;]*m/g;
const plain = (s: string): string => s.replace(SGR, "");
const marker = /\.{1,3}$/;
const cutPart = (row: string): string => plain(row).replace(marker, "");

const textArb: fc.Arbitrary<Text> = fc.record({ ascii: fc.nat({ max: 9 }), cjk: fc.nat({ max: 3 }), emoji: fc.nat({ max: 2 }), painted: fc.boolean() });

const historyArb: fc.Arbitrary<History> = fc.record({
	widthMode: fc.constantFrom<WidthMode>("random", "exact-fit", "one-short", "right-only", "right-plus-one", "first-left-cell", "room-for-left", "zero", "one", "badge-exact-fit"),
	width: fc.integer({ min: 0, max: 30 }),
	left: textArb,
	right: textArb,
	footer: fc.record({
		on: fc.boolean(),
		badgeOn: fc.boolean(),
		badge: textArb,
		lineCount: fc.nat({ max: 3 }),
		line0: textArb,
		line1: textArb,
		line2: textArb,
		coreCount: fc.nat({ max: 2 }),
		core0: textArb,
		core1: textArb,
		hintsLen: fc.nat({ max: 9 }),
	}),
});

const resolve = (h: History): Plan => {
	const left = textOf(h.left);
	const right = textOf(h.right);
	const leftW = cellsOf(h.left);
	const rightW = cellsOf(h.right);
	const width =
		h.widthMode === "exact-fit"
			? leftW + rightW + 2
			: h.widthMode === "one-short"
				? leftW + rightW + 1
				: h.widthMode === "right-only"
					? rightW
					: h.widthMode === "right-plus-one"
						? rightW + 1
						: h.widthMode === "first-left-cell"
							? rightW + 3
							: h.widthMode === "room-for-left"
								? rightW + 2 + Math.max(1, Math.ceil(leftW / 2))
								: h.widthMode === "zero"
									? 0
									: h.widthMode === "one"
										? 1
										: h.widthMode === "badge-exact-fit"
											? cellsOf(h.footer.line0) + 2 + cellsOf(h.footer.badge)
											: h.width;
	const f = h.footer;
	const lines = [f.line0, f.line1, f.line2].slice(0, f.lineCount).map(textOf);
	const badge = f.badgeOn ? textOf(f.badge) : "";
	const footer = { statuslineOn: f.on, badgeOn: f.badgeOn, badge, badgeW: cellsOf(f.badge), lines, line0W: cellsOf(f.line0), coreFooter: [f.core0, f.core1].slice(0, f.coreCount).map(textOf), hints: "h".repeat(Math.min(f.hintsLen, width)) };
	const states: string[] = [];
	if (rightW > 0 && width < rightW) states.push("right-wider-than-row");
	if (rightW > 0 && width >= rightW && width < rightW + 2) states.push("no-room-for-left");
	if (rightW > 0 && leftW > 1 && width === rightW + 3) states.push("first-left-cell");
	if (rightW > 0 && leftW > 0) {
		const budget = width - rightW - 2;
		if (budget > 0 && budget < leftW) states.push("room-for-left");
		if (width === leftW + rightW + 2) states.push("exact-fit");
		if (width > leftW + rightW + 2) states.push("fits-with-gap");
	}
	if (right === "" && left !== "") states.push("empty-right");
	if (left === "" && right !== "") states.push("empty-left");
	if (width === 0) states.push("zero-width");
	if (f.on && f.lineCount > 0 && badge !== "" && width === cellsOf(f.line0) + 2 + cellsOf(f.badge)) states.push("badge-exact-fit");
	if (f.on && [f.line0, f.line1, f.line2].slice(0, f.lineCount).some((t) => cellsOf(t) > width)) states.push("script-line-overflows-row");
	return { width, left, right, leftW, rightW, footer, states };
};

const model = (plan: Plan): Expected => {
	const room = plan.left !== "" && plan.right !== "" && plan.width >= plan.leftW + plan.rightW + 2;
	return {
		width: plan.width,
		left: plan.left,
		right: plan.right,
		leftW: plan.leftW,
		rightW: plan.rightW,
		rightAligned: room ? `${plan.left}${" ".repeat(plan.width - plan.leftW - plan.rightW)}${plan.right}` : null,
		firstFooterRow:
			plan.footer.statuslineOn && plan.footer.lines.length > 0 && plan.footer.badge !== "" && plan.footer.line0W <= plan.width
				? plan.footer.line0W + 2 + plan.footer.badgeW <= plan.width
					? `${plan.footer.lines[0]}${" ".repeat(plan.width - plan.footer.line0W - plan.footer.badgeW)}${plan.footer.badge}`
					: plan.footer.lines[0]!
				: null,
		badgeValue: plan.footer.badge === "" || plan.width <= 0 || plan.leftW + 2 + plan.footer.badgeW > plan.width ? null : plan.left + " ".repeat(plan.width - plan.leftW - plan.footer.badgeW) + plan.footer.badge,
	};
};

const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void): void => {
	for (const s of plan.states) observe("reach", s);
	try {
		observe("status", statusRowLayout(plan.left, plan.right, plan.width)[0]);
		observe("pinned", pinnedRightLayout(plan.left, plan.right, plan.width));
		observe("badgeValue", appendBadge(plan.left, plan.footer.badge, plan.width));
		observe(
			"footer",
			composeFooterLines({
				statuslineOn: plan.footer.statuslineOn,
				badgeOn: plan.footer.badgeOn,
				lines: plan.footer.lines,
				badgeText: plan.footer.badge,
				badgePaint: (s) => s,
				hints: plan.footer.hints,
				// No core lines is the footer input's absent optional, not an empty list.
			coreFooter: plan.footer.coreFooter.length === 0 ? undefined : plan.footer.coreFooter,
				width: plan.width,
			}),
		);
		observe("returned", ["statusRowLayout", "pinnedRightLayout", "composeFooterLines"]);
	} catch (thrown) {
		// A throw is an observation like any other, so a law decides it.
		observe("error", String((thrown as Error)?.message ?? thrown));
	}
};

const value = (obs: ReadonlyArray<Observation>, checkpoint: string): unknown => obs.find((o) => o.checkpoint === checkpoint)?.value;


const small = (t: Text, min: number): Text => ({ ascii: Math.max(min, t.ascii), cjk: t.cjk, emoji: t.emoji, painted: t.painted });
const letterOnly = (t: Text, ascii: number): Text => ({ ascii, cjk: 0, emoji: 0, painted: t.painted });

const constructedHistories = [
	{ name: "exact fit", enters: ["exact-fit"], build: (g: History): History => ({ ...g, widthMode: "exact-fit", left: small(g.left, 3), right: small(g.right, 3) }) },
	{ name: "one cell short", enters: ["room-for-left"], build: (g: History): History => ({ ...g, widthMode: "one-short", left: small(g.left, 3), right: small(g.right, 3) }) },
	{ name: "no room for the left part", enters: ["no-room-for-left"], build: (g: History): History => ({ ...g, widthMode: "right-only", right: small(g.right, 3) }) },
	{ name: "one spare cell", enters: ["no-room-for-left"], build: (g: History): History => ({ ...g, widthMode: "right-plus-one", right: small(g.right, 3) }) },
	{ name: "first left cell", enters: ["first-left-cell"], build: (g: History): History => ({ ...g, widthMode: "first-left-cell", left: small(g.left, 3), right: small(g.right, 3) }) },
	{ name: "room for part of the left", enters: ["room-for-left"], build: (g: History): History => ({ ...g, widthMode: "room-for-left", left: letterOnly(g.left, 8), right: letterOnly(g.right, 4) }) },
	{ name: "fits with a gap", enters: ["fits-with-gap"], build: (g: History): History => ({ ...g, widthMode: "random", width: 30, left: letterOnly(g.left, 3), right: letterOnly(g.right, 3) }) },
	{ name: "empty right part", enters: ["empty-right"], build: (g: History): History => ({ ...g, widthMode: "random", width: 30, left: letterOnly(g.left, 3), right: { ascii: 0, cjk: 0, emoji: 0, painted: false } }) },
	{ name: "empty left part", enters: ["empty-left"], build: (g: History): History => ({ ...g, left: { ascii: 0, cjk: 0, emoji: 0, painted: false }, right: small(g.right, 3) }) },
	{ name: "zero width", enters: ["zero-width", "right-wider-than-row"], build: (g: History): History => ({ ...g, widthMode: "zero", right: small(g.right, 3) }) },
	{ name: "badge fits exactly", enters: ["badge-exact-fit"], build: (g: History): History => ({ ...g, widthMode: "badge-exact-fit", footer: { ...g.footer, on: true, badgeOn: true, lineCount: 1, line0: letterOnly(g.footer.line0, 3), badge: letterOnly(g.footer.badge, 4) } }) },
	{
		name: "script line wider than the row",
		enters: ["script-line-overflows-row"],
		build: (g: History): History => ({ ...g, widthMode: "one", footer: { ...g.footer, on: true, lineCount: 3, line0: small(g.footer.line0, 3) } }),
	},
];

const states: ReadonlyArray<string> = ["badge-exact-fit", "right-wider-than-row", "no-room-for-left", "first-left-cell", "room-for-left", "exact-fit", "fits-with-gap", "empty-right", "empty-left", "zero-width", "script-line-overflows-row"];
const fixedHistories: ReadonlyArray<FixedHistory<History>> = [
	{ name: "N-T9b fits", history: { widthMode: "random", width: 20, left: letterOnly({ ascii: 0, cjk: 0, emoji: 0, painted: false }, 5), right: letterOnly({ ascii: 0, cjk: 0, emoji: 0, painted: false }, 5), footer: { on: false, badgeOn: false, badge: { ascii: 0, cjk: 0, emoji: 0, painted: false }, lineCount: 0, line0: { ascii: 0, cjk: 0, emoji: 0, painted: false }, line1: { ascii: 0, cjk: 0, emoji: 0, painted: false }, line2: { ascii: 0, cjk: 0, emoji: 0, painted: false }, coreCount: 0, core0: { ascii: 0, cjk: 0, emoji: 0, painted: false }, core1: { ascii: 0, cjk: 0, emoji: 0, painted: false }, hintsLen: 0 } } },
	{ name: "statusRowLayout squeeze", history: { widthMode: "random", width: 7, left: letterOnly({ ascii: 0, cjk: 0, emoji: 0, painted: false }, 2), right: letterOnly({ ascii: 0, cjk: 0, emoji: 0, painted: false }, 4), footer: { on: false, badgeOn: false, badge: { ascii: 0, cjk: 0, emoji: 0, painted: false }, lineCount: 0, line0: { ascii: 0, cjk: 0, emoji: 0, painted: false }, line1: { ascii: 0, cjk: 0, emoji: 0, painted: false }, line2: { ascii: 0, cjk: 0, emoji: 0, painted: false }, coreCount: 0, core0: { ascii: 0, cjk: 0, emoji: 0, painted: false }, core1: { ascii: 0, cjk: 0, emoji: 0, painted: false }, hintsLen: 0 } } },
];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 200, fixedSeeds: [1, 2], constructed: constructedHistories, fixed: fixedHistories, states };


const replace = (obs: ReadonlyArray<Observation>, checkpoint: string, value_: unknown): ReadonlyArray<Observation> => obs.map((o) => (o.checkpoint === checkpoint ? { checkpoint, value: value_ } : o));

oracleProperty<History, Expected, Plan>({
	id: "rows-fit",
	// The badge's early return for a row without width only saves work: the width law above sees the same null either way.
	work: { ratio: 1.04 },
	law: {
		statement:
			"For every left part, right part, footer input and integer row width from 0 up, every row returned by statusRowLayout, pinnedRightLayout and composeFooterLines has a visible width of at most the row width.",
		authority:
			"AGENTS.md › 代码约定 › 6「宽度计算用 visibleWidth / truncateToWidth」; pi-tui 1.8.0 tui-main-screen.js doRender() throws `Rendered line N exceeds terminal width` and stops the TUI on a wider row; README › Status line: “It drops segments as terminal width decreases.”",
		limits: "Rows are measured with pi-tui's visibleWidth, the same measure the main screen enforces. Parts contain letters, 漢, 👍 and SGR sequences only. The hints row arrives already cut to the row width by renderFooterRows, so the histories generate it within the row.",
	},
	histories,
owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
		resolve,
	model,
	driver,
	check: (_plan, obs, expected) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "rows-fit");
		const status = value(obs, "status");
		const pinned = value(obs, "pinned");
		const footer = value(obs, "footer");
		if (typeof status !== "string" || typeof pinned !== "string" || !Array.isArray(footer)) return violation("rows", "the driver did not report the three results");
		const rows: Array<[string, string]> = [["status", status], ["pinned", pinned], ...footer.map((row, i): [string, string] => [`footer[${i}]`, row])];
		for (const [where, row] of rows) {
			const w = visibleWidth(row);
			if (w > expected.width) return violation(where, `visible width ${w} exceeds the row width ${expected.width}`, "rows-fit", { actual: row, expected: `≤ ${expected.width} cells` });
		}
		return pass;
	},
	calibrations: [
		{
			name: "a footer row one cell too wide is rejected",
			law: "rows-fit",
			history: { constructed: "fits with a gap" },
			corrupt: (trace) => {
				const rows = value(trace, "footer");
				return Array.isArray(rows) ? replace(trace, "footer", [...rows, "x".repeat(40)]) : undefined;
			},
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "no-throw",
	law: {
		statement: "For every left part, right part, footer input and integer row width from 0 up, statusRowLayout, pinnedRightLayout and composeFooterLines return.",
		authority: "AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 1「render() / updateDisplay() 里绝不抛异常」.",
		limits: "An infinite or negative row width is not a row width and is outside the domain.",
	},
	histories,
owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
		resolve,
	model,
	driver,
	check: (_plan, obs) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "no-throw");
		const returned = value(obs, "returned");
		if (JSON.stringify(returned) !== JSON.stringify(["statusRowLayout", "pinnedRightLayout", "composeFooterLines"])) return violation("returned", "a call did not return", "no-throw");
		return pass;
	},
	calibrations: [
		{
			name: "a lost return is rejected",
			law: "no-throw",
			history: { constructed: "zero width" },
			corrupt: (trace) => trace.filter((o) => o.checkpoint !== "returned"),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "right-part-survives",
	law: {
		statement: "For every left part, non-empty right part and row width of at least the right part's width, pinnedRightLayout ends its row with the whole right part.",
		authority:
			"test/cc-status-line.test.ts › “N-T9b pinnedRightLayout: right side always survives”: “Left overflows: left truncated with ellipsis, right whole”; “Row narrower than the right side: the right side is truncated …, left dropped entirely”.",
		limits: "Below the right part's width the row is the start of the right part plus pi-tui's truncation marker; rows-fit covers its width.",
	},
	histories,
owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
		resolve,
	model,
	driver,
	check: (plan, obs) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "right-part-survives");
		const pinned = value(obs, "pinned");
		if (typeof pinned !== "string") return violation("pinned", "the driver did not report the row");
		if (plan.right === "" || plan.width < plan.rightW) return pass;
		return differs("pinned", "right-part-survives", pinned.endsWith(plan.right) ? "ends with the right part" : pinned, "ends with the right part") ?? pass;
	},
	calibrations: [
		{
			name: "a row that drops the right part is rejected",
			law: "right-part-survives",
			history: { constructed: "exact fit" },
			corrupt: (trace) => replace(trace, "pinned", ""),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "right-part-at-right-edge",
	law: {
		statement:
			"For every non-empty left part, non-empty right part and row width of at least the two widths plus two cells, statusRowLayout and pinnedRightLayout return the left part, at least two spaces, and the right part at the right edge, filling the row.",
		authority:
			"test/cc-status-line.test.ts › “N-T9b pinnedRightLayout: right side always survives”: “Fits: right-aligned with >= 2 spaces between”, `pinnedRightLayout(\"abc\", \"xy\", 7)` is `\"abc  xy\"`; “statusRowLayout: three branches”: `statusRowLayout(\"ab\", \"cd\", 10)` is `[\"ab      cd\"]`, “pad grows to fill”.",
		limits: "An empty left part is outside this law: see the file's limits.",
	},
	histories,
owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
		resolve,
	model,
	driver,
	check: (_plan, obs, expected) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "right-part-at-right-edge");
		if (expected.rightAligned === null) return pass;
		const status = value(obs, "status");
		const pinned = value(obs, "pinned");
		if (typeof status !== "string" || typeof pinned !== "string") return violation("rows", "the driver did not report the rows");
		return differs("status", "right-part-at-right-edge", status, expected.rightAligned) ?? differs("pinned", "right-part-at-right-edge", pinned, expected.rightAligned) ?? pass;
	},
	calibrations: [
		{
			name: "a left-aligned right part is rejected",
			law: "right-part-at-right-edge",
			history: { constructed: "fits with a gap" },
			corrupt: (trace, plan) => replace(trace, "status", `${plan.left}  ${plan.right}`),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "cut-keeps-the-order",
	law: {
		statement:
			"For every left part, non-empty right part and row width without room for both and a two-cell gap: statusRowLayout's row is the start of the left part, two spaces, then the right part, followed by pi-tui's truncation marker when it was cut; and when some cells remain for the left part, pinnedRightLayout's row is the start of the left part ending in …, at least two spaces, then the whole right part.",
		authority:
			"test/cc-status-line.test.ts › “statusRowLayout: three branches”: “cannot fit: squeeze to 2-space join, then truncate to width”, “empty right → plain left truncation (ellipsis form is pi-tui's own)”; “N-T9b”: “Left overflows: left truncated with ellipsis, right whole”.",
		limits: "The truncation marker's exact form is pi-tui's own; with no cell for the left part, pinnedRightLayout draws the right part alone.",
	},
	histories,
owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
		resolve,
	model,
	driver,
	check: (plan, obs) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "cut-keeps-the-order");
		if (plan.right === "" || plan.width >= plan.leftW + plan.rightW + 2) return pass;
		const status = value(obs, "status");
		const pinned = value(obs, "pinned");
		if (typeof status !== "string" || typeof pinned !== "string") return violation("rows", "the driver did not report the rows");
		const squeezed = `${plan.left}  ${plan.right}`;
		if (!plain(squeezed).startsWith(cutPart(status))) return violation("status", "the row is not the start of the left part, two spaces, then the right part", "cut-keeps-the-order", { actual: status, expected: `starts with ${JSON.stringify(plain(squeezed).slice(0, plan.width))}` });
		const budget = plan.width - plan.rightW - 2;
		if (budget > 0 && plan.leftW > budget) {
			const text = plain(pinned);
			const cut = text.indexOf("…");
			const rightText = plain(plan.right);
			const gap = text.slice(cut + 1, text.length - rightText.length);
			if (cut < 0 || !plain(plan.left).startsWith(text.slice(0, cut)) || gap.length < 2 || !gap.startsWith("  ") || !text.endsWith(rightText)) {
				return violation("pinned", "the row is not the start of the left part, …, ≥ 2 spaces, then the whole right part", "cut-keeps-the-order", { actual: pinned, expected: `start of the left part cut to ${budget} cells, …, ≥ 2 spaces, ${plan.right}` });
			}
		}
		return pass;
	},
	calibrations: [
		{
			name: "a row that skips the left part is rejected",
			law: "cut-keeps-the-order",
			history: { constructed: "one cell short" },
			corrupt: (trace) => replace(trace, "status", "  "),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "no-right-part",
	law: {
		statement: "For every left part and row width: with an empty right part, statusRowLayout and pinnedRightLayout return the left part when it fits, else the start of the left part followed by pi-tui's truncation marker, with no padding.",
		authority: "test/cc-status-line.test.ts › “N-T9b”: “Empty right → plain truncated left (same as statusRowLayout, no padding)”; “statusRowLayout: three branches”: `statusRowLayout(\"left\", \"\", 10)` is `[\"left\"]`.",
		limits: "The truncation marker's exact form is pi-tui's own.",
	},
	histories,
owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
		resolve,
	model,
	driver,
	check: (plan, obs) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "no-right-part");
		if (plan.right !== "") return pass;
		const status = value(obs, "status");
		const pinned = value(obs, "pinned");
		if (typeof status !== "string" || typeof pinned !== "string") return violation("rows", "the driver did not report the rows");
		const expected = plan.leftW <= plan.width ? plan.left : `the start of ${JSON.stringify(plan.left)} plus the truncation marker`;
		const ok = (row: string): boolean => (plan.leftW <= plan.width ? row === plan.left : plain(plan.left).startsWith(cutPart(row)) && plain(row) !== plain(plan.left));
		return differs("status", "no-right-part", ok(status) ? expected : status, expected) ?? differs("pinned", "no-right-part", ok(pinned) ? expected : pinned, expected) ?? pass;
	},
	calibrations: [
		{
			name: "a padded left part is rejected",
			law: "no-right-part",
			history: { constructed: "empty right part" },
			corrupt: (trace, plan) => replace(trace, "status", `${plan.left} `),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "badge-when-it-fits",
	law: {
		statement:
			"For every first statusline line that fits the row as it is, badge text and row width: with room for the line, two cells and the badge, the first footer row is the line, spaces, and the badge at the right edge, filling the row; without room, the first footer row is the line alone.",
		authority:
			"README › Status line: “An optional effort badge appears at the right when space allows.”; test/cc-status-line.test.ts › “the effort badge is appended to the first statusline line only when the badge is on and effort is known”.",
		limits: "Only a first line that already fits the row is covered: the row a cut first line makes is pi-tui's truncation plus the badge.",
	},
	histories,
	owns: [
		"extensions/lib/cc-status-line.ts#statusRowLayout",
		"extensions/lib/cc-status-line.ts#pinnedRightLayout",
		"extensions/lib/cc-status-line.ts#composeFooterLines",
	],
	resolve,
	model,
	driver,
	check: (_plan, obs, expected) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("rows", `a call threw: ${thrown}`, "badge-when-it-fits");
		if (expected.firstFooterRow === null) return pass;
		const rows = value(obs, "footer");
		if (!Array.isArray(rows)) return violation("footer[0]", "the driver did not report the footer rows");
		return differs("footer[0]", "badge-when-it-fits", rows[0], expected.firstFooterRow) ?? pass;
	},
	calibrations: [
		{
			name: "a dropped badge at the exact fit is rejected",
			law: "badge-when-it-fits",
			history: { constructed: "badge fits exactly" },
			corrupt: (trace, plan) => replace(trace, "footer", plan.footer.lines.slice(0, 1)),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "badge-value",
	law: {
		statement:
			"For every line, badge and integer row width from 0 up, appendBadge returns null when the badge is empty, when the row has no width, or when the line, two cells and the badge do not fit the row; otherwise the line, spaces up to the row width, then the badge.",
		authority: "test/statusline.test.ts, `appendBadge: right-aligns with at least a 2-column gap` and `appendBadge: no room → null (script output never mangled)`.",
		limits: "A caller that never hands it an empty badge or a row without width sees only the fit rule; the return itself is judged because a caller may read it directly.",
	},
	histories,
	owns: ["extensions/lib/statusline.ts#appendBadge"],
	resolve,
	model,
	driver,
	check: (_plan, obs, expected) => {
		const thrown = value(obs, "error");
		if (thrown !== undefined) return violation("badgeValue", `appendBadge threw: ${thrown}`, "badge-value");
		return differs("badgeValue", "badge-value", value(obs, "badgeValue"), expected.badgeValue, "the badge's return") ?? pass;
	},
	calibrations: [
		{
			name: "a null returned as undefined is rejected",
			law: "badge-value",
			history: { constructed: "zero width" },
			corrupt: (trace) => replace(trace, "badgeValue", undefined),
			driver,
		},
	],
});
