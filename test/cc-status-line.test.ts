/**
 * cc-status-line table tests: right-group assembly (pct math, omission
 * rules), the left/right join's three branches, and the footer mode chip
 * (MODE_META present/absent, unknown-mode paint fallback).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";

import {
	buildStatusRightGroup,
	formatLoopPill,
	renderFooterRows,
	renderStatusRow,
	type StatusFrame,
	permissionModeLabel,
	pinnedRightLayout,
	statusRowLayout,
} from "../extensions/lib/cc-status-line.ts";
import type { LoopStatus } from "../extensions/lib/host-status.ts";

const muted = (s: string) => `[m]${s}[/m]`;
const dim = (s: string) => `[d]${s}[/d]`;
const gray = (s: string) => `[g]${s}[/g]`;
const sep = "|";

test("right group: model·effort label, Ctx pct clamped, cost omitted at zero", () => {
	assert.equal(
		buildStatusRightGroup({ model: "sonnet", effort: "high", used: 1200, contextWindow: 200_000, cost: 0.5, muted, dim, sep }),
		"[m]sonnet·high[/m]|[d]Ctx [/d][m]1%[/m][d](1k/200k)[/d]|[m]$0.50[/m]",
	);
	assert.equal(
		buildStatusRightGroup({ model: "sonnet", used: 0, contextWindow: 200_000, cost: 0, muted, dim, sep }),
		"[m]sonnet[/m]",
		"no usage and no cost → model only",
	);
	// pct clamps at 100 and rounds; used>0 + win=0 omits Ctx entirely.
	assert.ok(
		buildStatusRightGroup({ model: "m", used: 500_000, contextWindow: 200_000, cost: 0, muted, dim, sep }).includes("[m]100%[/m]"),
		"pct clamps at 100",
	);
	assert.equal(
		buildStatusRightGroup({ model: "m", used: 5, contextWindow: 0, cost: 0, muted, dim, sep }),
		"[m]m[/m]",
		"win=0 omits the Ctx segment",
	);
});

test("statusRowLayout: three branches — empty right, fits with min gap, squeeze", () => {
	// empty right → plain left truncation (ellipsis form is pi-tui's own)
	assert.deepEqual(statusRowLayout("left", "", 10), ["left"]);
	const cut = statusRowLayout("0123456789A", "", 10)[0]!;
	assert.ok(cut.startsWith("0123456") && !cut.includes("89A"), `truncated to width: ${JSON.stringify(cut)}`);
	// fits exactly (leftW + rightW + 2 === width): pad is exactly 2
	assert.deepEqual(statusRowLayout("ab", "cd", 6), ["ab  cd"]);
	assert.deepEqual(statusRowLayout("ab", "cd", 10), ["ab      cd"], "pad grows to fill");
	// cannot fit: squeeze to 2-space join, then truncate to width
	const squeezed = statusRowLayout("ab", "cdef", 7)[0]!;
	assert.ok(squeezed.startsWith("ab  ") && !squeezed.includes("ef"), `squeezed and truncated: ${JSON.stringify(squeezed)}`);
});

test("permissionModeLabel: meta shapes the label, absent meta falls back to bare mode", () => {
	const paintFor = (mode: string) => (mode === "plan" ? (s: string) => `<p>${s}</p>` : gray);
	assert.equal(
		permissionModeLabel("plan", { plan: { icon: "◐", label: "Plan" } }, paintFor, gray),
		"<p>◐ plan mode on</p>[g] (shift+tab to cycle)[/g]",
	);
	assert.equal(
		permissionModeLabel("ask", undefined, paintFor, gray),
		"[g]● ask mode on[/g][g] (shift+tab to cycle)[/g]",
		"no meta → default dot + bare key + default paint",
	);
	assert.equal(permissionModeLabel("", { ask: { icon: "?", label: "Ask" } }, paintFor, gray), "", "no mode → empty chip");
});

// ---------------------------------------------------------------------------
// P1-2 step 1 (U1): stripDuplicateStats — full-segment numeric dedupe only.

import { stripDuplicateStats } from "../extensions/lib/cc-status-line.ts";

test("U-T1: strips complete $ and % ctx segments, keeps everything else", () => {
	assert.equal(
		stripDuplicateStats("↑1.2k · ↓300 · R3k · ⚡45 tok/s · $0.012 · 3% ctx"),
		"↑1.2k · ↓300 · R3k · ⚡45 tok/s",
	);
	assert.equal(stripDuplicateStats("↑1 · ↓2"), "↑1 · ↓2");
	assert.equal(stripDuplicateStats(""), "");
});

test("U-T1: true zeros still count as numbers present (not treated as missing)", () => {
	assert.equal(stripDuplicateStats("$0.000 · 0% ctx"), "");
	assert.equal(stripDuplicateStats("↑1 · $0 · ↓2"), "↑1 · ↓2");
	assert.equal(stripDuplicateStats("↑1 · 0% ctx · ↓2"), "↑1 · ↓2");
});

test("U-T1: decimals match; loose look-alikes and unknown text survive", () => {
	assert.equal(stripDuplicateStats("$1.50 · 12.5% ctx"), "");
	// NOT full numeric segments — user/core text must never be eaten.
	assert.equal(stripDuplicateStats("$reasons · 3% ctxfoo · ↑1"), "$reasons · 3% ctxfoo · ↑1");
	assert.equal(stripDuplicateStats("cost $x ~ 3 % ctx"), "cost $x ~ 3 % ctx");
});

test("U-T1: only-cost or only-ctx shapes", () => {
	assert.equal(stripDuplicateStats("↑1.2k · $0.012"), "↑1.2k");
	assert.equal(stripDuplicateStats("↑1.2k · 3% ctx"), "↑1.2k");
});

// ── N-T9b (spec 2026-10-13-cc-notices): pinnedRightLayout ─────────────────

test("N-T9b pinnedRightLayout: right side always survives", () => {
	// Fits: right-aligned with >= 2 spaces between.
	assert.equal(pinnedRightLayout("left", "right", 20), "left           right");
	// Left overflows: left truncated with ellipsis, right whole.
	const row = pinnedRightLayout("a".repeat(60), "right", 20);
	assert.ok(row.includes("right") && visibleWidth(row) === 20, row);
	// Row narrower than the right side: the right side is truncated (only
	// possible case), left dropped entirely.
	const tiny = pinnedRightLayout("left", "a-very-long-right-side", 10);
	assert.equal(visibleWidth(tiny), 10);
	assert.ok(!tiny.includes("left"));
	// Empty right → plain truncated left (same as statusRowLayout, no padding).
	assert.equal(pinnedRightLayout("left", "", 10), "left");
	// Exact fit boundary: width == leftW + rightW + 2.
	assert.equal(pinnedRightLayout("abc", "xy", 7), "abc  xy");
});

// ---------------------------------------------------------------------------
// Frame-driven rendering: literal frames in, rows out — no session involved.

const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };

const frame = (over: Partial<StatusFrame> = {}): StatusFrame => ({
	width: 120,
	now: 10_000,
	modelName: "GLM",
	effort: "medium",
	usage: { cost: 0, usedPercent: null, usedTokens: null, contextWindow: 0, totalInput: 0, totalOutput: 0, structured: null },
	pm: { workingStats: "", mode: "ask" },
	bgShells: 0,
	loop: null,
	run: { running: false, compacting: false, spinnerIdx: 0, runStart: 0, verb: "Working", lastWorkedLine: "" },
	statusline: { on: false, badge: false, lines: [], hasOutput: false },
	noticeChip: "",
	editorHasText: false,
	coreFooter: [],
	...over,
});

test("frame status row: idle shows the right group; running shows spinner · shimmered verb · duration · pm stats", () => {
	const idle = renderStatusRow(frame(), plain).join("\n");
	assert.ok(idle.includes("GLM"), "model in the right group");

	const running = renderStatusRow(
		frame({ now: 12_500, run: { running: true, compacting: false, spinnerIdx: 1, runStart: 10_000, verb: "Baking", lastWorkedLine: "" }, pm: { workingStats: "↑1.2k · ↓300 · $0.012", mode: "" } }),
		plain,
	).join("\n");
	assert.ok(running.includes("Baking…"), "verb");
	assert.ok(running.includes("esc to interrupt"), "interrupt hint");
	assert.ok(running.includes("↑1.2k · ↓300"), "pm stats ride the running line");

	const compacting = renderStatusRow(frame({ run: { running: false, compacting: true, spinnerIdx: 0, runStart: 0, verb: "", lastWorkedLine: "" } }), plain).join("\n");
	assert.ok(compacting.includes("Compacting context…") && compacting.includes("esc to cancel"));

	const done = renderStatusRow(frame({ run: { running: false, compacting: false, spinnerIdx: 0, runStart: 0, verb: "", lastWorkedLine: "Baked for 3s" } }), plain).join("\n");
	assert.ok(done.includes("Baked for 3s"), "completion line while idle");
});

test("frame status row: while running, structured usage owns the left stats; a statusline script with output yields the right group", () => {
	const structured = renderStatusRow(
		frame({
			effort: undefined,
			run: { running: true, compacting: false, spinnerIdx: 0, runStart: 9_000, verb: "Working", lastWorkedLine: "" },
			usage: { cost: 1.5, usedPercent: 13, usedTokens: 150_000, contextWindow: 1_000_000, totalInput: 1_200_000, totalOutput: 30_000, structured: { input: 1_200_000, output: 30_000, cacheRead: 500_000, tps: 45 } },
		}),
		plain,
	).join("\n");
	assert.ok(structured.includes("↑1.2M") && structured.includes("↓30k") && structured.includes("R500k") && structured.includes("⚡45 tok/s"));

	const scripted = renderStatusRow(frame({ statusline: { on: true, badge: false, lines: ["x"], hasOutput: true }, usage: { ...frame().usage, cost: 1.5, usedPercent: 13 } }), plain).join("\n");
	assert.ok(!scripted.includes("$1.50"), "script output owns the numbers; the right group steps aside");
});

test("frame footer: hints row variants — plain, bg pill, typing hides hints, chip pins right, core footer rows sit between", () => {
	const hints = renderFooterRows(frame(), plain, true);
	assert.equal(hints.length, 1);
	assert.ok(hints[0]!.includes("· ! for bash mode · ctrl+p model · ctrl+o tools"));

	const pill = renderFooterRows(frame({ bgShells: 2 }), plain, true)[0]!;
	assert.ok(pill.includes("· 2 shells"), pill);

	const typing = renderFooterRows(frame({ bgShells: 2, editorHasText: true }), plain, true)[0]!;
	assert.ok(!typing.includes("shell") && !typing.includes("! for bash mode"), `label only: ${typing}`);

	const chip = renderFooterRows(frame({ noticeChip: "⚠ 2 notices · /notice" }), plain, true)[0]!;
	assert.ok(chip.trimEnd().endsWith("⚠ 2 notices · /notice"), "chip is the right edge");

	const stacked = renderFooterRows(frame({ coreFooter: ["core note"], statusline: { on: true, badge: false, lines: ["sl line"], hasOutput: true } }), plain, true);
	assert.deepEqual(stacked, ["sl line", "core note", stacked[2]]);
	assert.ok(stacked[2]!.includes("! for bash mode"));

	assert.deepEqual(renderFooterRows(frame(), plain, false), [""]);
});

test("frame footer: the effort badge is appended to the first statusline line only when the badge is on and effort is known", () => {
	const on = renderFooterRows(frame({ statusline: { on: true, badge: true, lines: ["sl line"], hasOutput: true } }), plain, true);
	assert.ok(on[0]!.includes("medium · /effort"), on[0]!);
	const off = renderFooterRows(frame({ statusline: { on: true, badge: false, lines: ["sl line"], hasOutput: true } }), plain, true);
	assert.ok(!off[0]!.includes("/effort"));
});

const loop = (over: Partial<LoopStatus>): LoopStatus => ({ activeCount: 0, pausedCount: 0, nextFireAt: null, ...over });

test("formatLoopPill: active shows a countdown in accent; paused shows a warning count; empty otherwise", () => {
	const now = 10_000_000;
	assert.equal(formatLoopPill(loop({ activeCount: 1, nextFireAt: now + 240_000 }), now, plain), " · ⟳ 1 loop (4m)");
	assert.equal(formatLoopPill(loop({ activeCount: 2, nextFireAt: now + 30_000 }), now, plain), " · ⟳ 2 loops (<1m)");
	assert.equal(formatLoopPill(loop({ activeCount: 1, nextFireAt: now + 90 * 60_000 }), now, plain), " · ⟳ 1 loop (1h30m)");
	assert.equal(formatLoopPill(loop({ activeCount: 1, nextFireAt: now + 120 * 60_000 }), now, plain), " · ⟳ 1 loop (2h)");
	assert.equal(formatLoopPill(loop({ activeCount: 1, nextFireAt: now + 96 * 3_600_000 }), now, plain), " · ⟳ 1 loop (4d)");
	assert.equal(formatLoopPill(loop({ activeCount: 1, nextFireAt: null }), now, plain), " · ⟳ 1 loop");
	assert.equal(formatLoopPill(loop({ pausedCount: 1 }), now, plain), " · ◐ 1 loop paused");
	assert.equal(formatLoopPill(loop({ pausedCount: 3 }), now, plain), " · ◐ 3 loops paused");
	assert.equal(formatLoopPill(loop({}), now, plain), "", "zero active and zero paused → no pill");
	assert.equal(formatLoopPill(null, now, plain), "", "no loop channel → no pill");
	// negative remaining time clamps to <1m rather than going negative
	assert.equal(formatLoopPill(loop({ activeCount: 1, nextFireAt: now - 5_000 }), now, plain), " · ⟳ 1 loop (<1m)");
});

test("formatLoopPill: eta rounds at minute granularity — no 60m, 1h60m or 23h60m", () => {
	const now = 10_000_000;
	const eta = (rem: number): string => formatLoopPill(loop({ activeCount: 1, nextFireAt: now + rem }), now, plain);
	assert.equal(eta(3_599_000), " · ⟳ 1 loop (1h)", "59m59s rounds up to 1h, not 60m");
	assert.equal(eta(7_199_000), " · ⟳ 1 loop (2h)", "1h59m59s rounds up to 2h, not 1h60m");
	assert.equal(eta(86_399_000), " · ⟳ 1 loop (1d)", "23h59m59s rounds up to 1d, not 23h60m");
	assert.equal(eta(60_000), " · ⟳ 1 loop (1m)");
	assert.equal(eta(3_600_000), " · ⟳ 1 loop (1h)");
	assert.equal(eta(5_400_000), " · ⟳ 1 loop (1h30m)");
	assert.equal(eta(86_400_000), " · ⟳ 1 loop (1d)");
	assert.equal(eta(59_999), " · ⟳ 1 loop (<1m)");
});

test("frame footer: the loop pill rides after the bg pill, retreats while typing, survives the chip pinning", () => {
	const withLoop = frame({ bgShells: 1, loop: loop({ activeCount: 1, nextFireAt: 10_000 + 240_000 }) });
	const hintsRow = renderFooterRows(withLoop, plain, true)[0]!;
	assert.ok(hintsRow.includes("· 1 shell") && hintsRow.includes("· ⟳ 1 loop (4m)"), hintsRow);
	const typed = renderFooterRows(frame({ bgShells: 1, editorHasText: true, loop: loop({ activeCount: 1, nextFireAt: 10_000 + 240_000 }) }), plain, true)[0]!;
	assert.ok(!typed.includes("⟳"), `typing drops the pill: ${typed}`);
	const chip = renderFooterRows(frame({ loop: loop({ pausedCount: 2 }), noticeChip: "⚠ 2 notices · /notice" }), plain, true)[0]!;
	assert.ok(chip.includes("· ◐ 2 loops paused") && chip.trimEnd().endsWith("⚠ 2 notices · /notice"), chip);
	const narrow = renderFooterRows(frame({ width: 40, loop: loop({ activeCount: 2, nextFireAt: 10_000 + 3_600_000 }) }), plain, true)[0]!;
	assert.ok(visibleWidth(narrow) <= 40, `narrow row is cut: ${visibleWidth(narrow)}`);
});

test("frame footer: a statusline script row wider than the terminal is cut to the row width", () => {
	// pi-tui's main screen throws and stops the TUI when a rendered line is wider
	// than the terminal; a custom script knows nothing about the row width.
	const rows = renderFooterRows(frame({ width: 80, statusline: { on: true, badge: false, lines: ["x".repeat(200), "y".repeat(150), "ok"], hasOutput: true } }), plain, true);
	assert.deepEqual(rows.map(visibleWidth), [80, 80, 2, 80]);
});
