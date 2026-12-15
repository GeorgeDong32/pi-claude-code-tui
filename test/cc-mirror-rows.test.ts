import test from "node:test";
import assert from "node:assert/strict";
import { markdownThemeFrom, mirrorHintRow, mirrorNoteRow, mirrorQueuedRow, mirrorThinkingRows } from "../extensions/lib/cc-mirror-rows.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { CCTheme } from "../extensions/lib/cc-rows.ts";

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

test("the hint line says what can be done from here, and nothing about what cannot", () => {
	const base = { title: "scout · demo", state: "running", steerPending: 0 };
	assert.equal(
		mirrorHintRow(identity, { ...base, canSteer: true, canStop: true }, 160),
		"⎿ mirror · scout · demo · running · Enter steers · option+enter queues · /stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit",
	);
	assert.equal(
		mirrorHintRow(identity, { ...base, canSteer: false, canStop: false }, 160),
		"⎿ mirror · scout · demo · running · read-only · ctrl+t thinking · ctrl+o tools · ctrl+d quit",
	);
	assert.equal(
		mirrorHintRow(identity, { ...base, canSteer: false, canStop: true }, 160),
		"⎿ mirror · scout · demo · running · /stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit",
	);
	assert.equal(visibleWidth(mirrorHintRow(identity, { ...base, canSteer: true, canStop: true }, 20)) <= 20, true, "never wider than the terminal");
	assert.equal(
		mirrorHintRow(identity, { ...base, steerPending: 2, canSteer: true, canStop: true }, 160),
		"⎿ mirror · scout · demo · running · 2 steers pending · Enter steers · option+enter queues · /stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit",
		"a child inside a long tool call reads steers only when it returns, so the queue is shown",
	);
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
