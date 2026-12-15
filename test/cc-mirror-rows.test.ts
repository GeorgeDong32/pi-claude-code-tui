import test from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { CCTheme } from "../extensions/lib/cc-rows.ts";
import type { MirrorDockView } from "../extensions/lib/cc-mirror-session.ts";
import { markdownThemeFrom, mirrorFooterRow, mirrorNoteRow, mirrorQueuedRow, mirrorStatusRow, mirrorThinkingRows } from "../extensions/lib/cc-mirror-rows.ts";

const identity: CCTheme & { italic(s: string): string; underline(s: string): string; strikethrough(s: string): string } = {
	fg: (_c, s) => s,
	bold: (s) => s,
	italic: (s) => s,
	underline: (s) => s,
	strikethrough: (s) => s,
};

test("note, queued and thinking rows are dim one-liners; expanded thinking is indented under its header and wraps to the width", () => {
	assert.equal(mirrorNoteRow(identity, "context compacted"), "· context compacted");
	assert.deepEqual(mirrorQueuedRow(identity, "steer"), []);
	assert.deepEqual(mirrorQueuedRow(identity, "follow_up"), ["  (queued for the next turn boundary)"]);
	assert.deepEqual(mirrorThinkingRows(identity, "多行\n想法", false, 80), ["✻ Thinking… (ctrl+t to expand)"]);
	assert.deepEqual(mirrorThinkingRows(identity, "多行\n想法", true, 80), ["✻ Thinking (ctrl+t to collapse)", "  多行", "  想法"]);
	const long = mirrorThinkingRows(identity, "word ".repeat(30).trim(), true, 34);
	assert.equal(long[0], "✻ Thinking (ctrl+t to collapse)");
	assert.ok(long.length > 4, "wrapped across several lines");
	assert.ok(long.slice(1).every((line) => line.startsWith("  ") && visibleWidth(line) <= 34), long.join("|"));
	assert.ok(visibleWidth(mirrorThinkingRows(identity, "x", true, 12)[0]!) <= 12, "a header wider than the terminal is cut, never wrapped");
});

const view = (over: Partial<MirrorDockView>): MirrorDockView => ({
	phase: "idle",
	stateLabel: "running",
	agent: "scout",
	model: { provider: "magpie", id: "zhipu/glm-5.4" },
	effort: "high",
	usage: { context: 2_050, input: 2000, output: 50, cacheRead: 0, cost: 0.02, calls: 1 },
	steerPending: 0,
	canSteer: true,
	canStop: true,
	verb: "Cooking",
	elapsedMs: undefined,
	lastTurnLine: undefined,
	runMs: undefined,
	...over,
});
const model = { label: "glm-5.4", contextWindow: 200_000 };

test("the status row is the main session's: its turn or last line on the left, the child's model and usage on the right", () => {
	const running = mirrorStatusRow(identity, view({ phase: "running", elapsedMs: 10_000 }), model, 120, 0)[0]!;
	assert.match(running, /^\S Cooking… \(10s\)/, running);
	assert.match(running, /glm-5\.4·high/, running);
	assert.match(running, /Ctx 1%/, running);
	assert.match(running, /\$0\.02$/, running);
	assert.match(mirrorStatusRow(identity, view({ phase: "running", elapsedMs: 10_000, steerPending: 2 }), model, 120, 0)[0]!, /\(10s · 2 steers pending\)/);
	assert.match(mirrorStatusRow(identity, view({ phase: "running", elapsedMs: 65_000, canSteer: false, canStop: false }), model, 120, 0)[0]!, /\(1m 5s · read-only\)/);
	assert.match(mirrorStatusRow(identity, view({ phase: "queued", elapsedMs: 5_000 }), model, 120, 0)[0]!, /^\S Queued… \(5s\)/);
	assert.match(mirrorStatusRow(identity, view({ lastTurnLine: "✻ Cogitated for 20s · 15:08" }), model, 120, 0)[0]!, /^\S*✻ Cogitated for 20s · 15:08/);
	assert.match(mirrorStatusRow(identity, view({ lastTurnLine: "✻ Cogitated for 20s · 15:08", steerPending: 1, canSteer: false }), model, 120, 0)[0]!, /✻ Cogitated for 20s · 15:08 · 1 steer pending/);
	assert.match(mirrorStatusRow(identity, view({ phase: "terminal", stateLabel: "complete", runMs: 180_000, canSteer: false, canStop: false }), model, 120, 0)[0]!, /✻ Run complete · 3m 0s · read-only/);
	assert.match(mirrorStatusRow(identity, view({ phase: "unavailable", canSteer: false, canStop: false }), undefined, 120, 0)[0]!, /✻ Status unavailable · read-only/);
	assert.match(mirrorStatusRow(identity, view({ phase: "unavailable" }), undefined, 120, 0)[0]!, /zhipu\/glm-5\.4/, "no model looked up: the id");
	assert.match(mirrorStatusRow(identity, view({ phase: "unavailable", model: undefined }), undefined, 120, 0)[0]!, /subagent/, "no model at all: the word");
	assert.doesNotMatch(mirrorStatusRow(identity, view({ phase: "idle" }), { label: "glm-5.4", contextWindow: 0 }, 120, 0)[0]!, /Ctx/, "no window on record: no Ctx segment");
	assert.match(mirrorStatusRow(identity, view({ phase: "idle" }), { label: "glm-5.4", contextWindow: 4_000 }, 120, 0)[0]!, /Ctx 51%/, "the window comes from the lookup, not from this session's model");
	assert.equal(mirrorStatusRow(identity, view({ phase: "idle" }), model, 120, 0).length, 1);
	assert.ok(visibleWidth(mirrorStatusRow(identity, view({ phase: "running", elapsedMs: 10_000 }), model, 40, 0)[0]!) <= 40, "never wider than the pane");
});

test("the status row's spinner frame advances with the clock, one glyph per tick", () => {
	const first = (now: number): string => mirrorStatusRow(identity, view({ phase: "running", elapsedMs: 10_000 }), model, 120, now)[0]![0]!;
	assert.equal(first(0), first(199), "within a tick the frame holds");
	assert.notEqual(first(0), first(200), "the next tick moves it");
});

test("the status row paints the running verb the way the main session does: accent frame, shimmering verb, dim elapsed", () => {
	const seen: string[] = [];
	const recording: CCTheme = { ...identity, fg: (color, s) => { seen.push(color); return s; } };
	mirrorStatusRow(recording, view({ phase: "running", elapsedMs: 10_000 }), model, 120, 0);
	assert.equal(seen.filter((c) => c === "accent").length >= 2, true, "the frame and the verb");
	assert.equal(seen.includes("dim"), true, "the elapsed part");
});

test("the footer row names only the keys that do something here", () => {
	const keys = { canSteer: true, canStop: true };
	assert.equal(mirrorFooterRow(identity, keys, 160), "enter steer · opt+enter queue · /stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit");
	assert.equal(mirrorFooterRow(identity, { canSteer: false, canStop: false }, 160), "read-only · ctrl+t thinking · ctrl+o tools · ctrl+d quit");
	assert.equal(mirrorFooterRow(identity, { canSteer: false, canStop: true }, 160), "/stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit");
	assert.equal(visibleWidth(mirrorFooterRow(identity, keys, 20)) <= 20, true, "never wider than the pane");
});

test("the Markdown theme is derived exactly the way pi's own chat derives it from the Theme's named colors", () => {
	const seen: string[] = [];
	const recording = {
		...identity,
		fg: (color: string, s: string) => {
			seen.push(color);
			return s;
		},
	};
	const md = markdownThemeFrom(recording as unknown as CCTheme);
	const text = (fn: (s: string) => string): string => fn("x");
	const names = [
		text(md.heading), text(md.link), text(md.linkUrl), text(md.code), text(md.codeBlock), text(md.codeBlockBorder), text(md.quote), text(md.quoteBorder), text(md.hr), text(md.listBullet),
	];
	assert.deepEqual(names, Array(10).fill("x"));
	assert.deepEqual(seen, ["mdHeading", "mdLink", "mdLinkUrl", "mdCode", "mdCodeBlock", "mdCodeBlockBorder", "mdQuote", "mdQuoteBorder", "mdHr", "mdListBullet"]);
	assert.equal(md.bold("x"), "x");
	assert.equal(md.italic("x"), "x");
	assert.equal(md.underline("x"), "x");
	assert.equal(md.strikethrough("x"), "x");
});
