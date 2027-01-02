import test from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { CCTheme } from "../extensions/lib/cc-rows.ts";
import { createMirrorSession, type MirrorHost } from "../extensions/lib/cc-mirror-session.ts";
import { reduceSessionEntry, type MirrorEvent, type MirrorToolState } from "../extensions/lib/cc-mirror-transcript.ts";
import { renderMirror } from "../mirror/cc-subagent-mirror.ts";

type Theme = CCTheme & { italic(s: string): string; underline(s: string): string; strikethrough(s: string): string };
type MirrorState = Parameters<typeof renderMirror>[0];

/** Counts its calls: every layout pass paints through the theme, a frame served from a cache paints nothing. */
const countingTheme = () => {
	let calls = 0;
	const theme: Theme = {
		fg: (_c, s) => {
			calls++;
			return s;
		},
		bold: (s) => {
			calls++;
			return s;
		},
		italic: (s) => s,
		underline: (s) => s,
		strikethrough: (s) => s,
	};
	return { theme, count: () => calls };
};

/** Counts every read of the args: callArgsFor reads them once per ccCall built. */
const countingArgs = (command: string) => {
	let reads = 0;
	const target = { command };
	const args = new Proxy(target, {
		get: (t, key) => {
			reads++;
			return t[key as keyof typeof t];
		},
	});
	return { args, reads: () => reads };
};

const quiet: MirrorHost = { appendEntry: () => undefined, appendUsage: () => undefined, notify: () => undefined };
const mount = () => {
	const session = createMirrorSession({ asyncDir: "/runs/r1", allowSteer: false, allowStop: false, host: quiet, tail: { read: () => ({ entries: [], rewritten: false, missing: false }) }, readStatus: () => undefined, controls: undefined, now: () => 0 });
	const state: MirrorState = { session, expanded: false, model: undefined };
	return { state, session };
};
const textResult = (text: string) => ({ content: [{ type: "text", text }], isError: false });
const settledCall = (args: unknown, result: MirrorToolState["result"]): MirrorToolState => ({ name: "bash", args, status: "success", result });
const toolEvent = (toolCallId: string): MirrorEvent => ({ kind: "tool", toolCallId });
const toolResult = (toolCallId: string, text: string): unknown => ({ type: "message", message: { role: "toolResult", toolCallId, toolName: "bash", content: [{ type: "text", text }], isError: false } });

test("a settled tool row is laid out once per width: steady frames paint nothing and build no call row, a new width is laid out", () => {
	const { state, session } = mount();
	const { theme, count } = countingTheme();
	const { args, reads } = countingArgs("ls -la");
	session.transcript.tools.set("c1", settledCall(args, textResult("word ".repeat(40).trim())));
	const row = renderMirror(state, toolEvent("c1"), theme);
	const wide = row.render(80);
	assert.ok(wide.length > 1, "a call row and result rows");
	const laidOut = count();
	const built = reads();
	assert.ok(laidOut > 0 && built > 0);
	for (let frame = 0; frame < 5; frame++) assert.deepEqual(row.render(80), wide);
	assert.equal(count(), laidOut, "steady frames re-lay out nothing");
	assert.equal(reads(), built, "the call row is built once");
	const narrow = row.render(40);
	assert.ok(count() > laidOut, "a new width is laid out");
	assert.ok(narrow.every((line) => visibleWidth(line) <= 40));
	assert.equal(reads(), built, "from the same call row: a resize re-lays out, it does not rebuild");
});

test("a running tool row builds its call row once; the row shows the result the reducer writes into the same object when the call settles", () => {
	const { state, session } = mount();
	const { theme } = countingTheme();
	const { args, reads } = countingArgs("sleep 240");
	session.transcript.tools.set("c1", { name: "bash", args, status: "running", result: undefined });
	const row = renderMirror(state, toolEvent("c1"), theme);
	const running = row.render(80);
	assert.equal(running.length, 1, "no result yet");
	row.render(80);
	row.render(80);
	const built = reads();
	const runningTool = session.transcript.tools.get("c1");
	assert.deepEqual(reduceSessionEntry(toolResult("c1", "a\nb"), session.transcript), [{ kind: "tool-settled", toolCallId: "c1" }]);
	assert.equal(session.transcript.tools.get("c1"), runningTool, "the reducer settles the call in place: same reference");
	const settled = row.render(80);
	assert.ok(settled.length > running.length, "the result rows follow the call row");
	assert.equal(reads(), built + 1, "one rebuild for the settled state");
	assert.deepEqual(row.render(80), settled);
	assert.equal(reads(), built + 1, "and steady again");
});

test("ctrl+o, a replaced tool object and invalidate() each rebuild the row", () => {
	const { state, session } = mount();
	const { theme, count } = countingTheme();
	const { args, reads } = countingArgs("ls");
	session.transcript.tools.set("c1", settledCall(args, textResult("l1\nl2\nl3\nl4\nl5")));
	const row = renderMirror(state, toolEvent("c1"), theme);
	const folded = row.render(80);
	assert.match(folded.at(-1)!, /\+3 lines/);
	const laidOut = count();
	const built = reads();

	state.expanded = true;
	const open = row.render(80);
	assert.equal(open.length, 6, "the call row and all five lines");
	assert.ok(count() > laidOut && reads() > built, "ctrl+o lays the result out again");
	const openLaidOut = count();
	row.render(80);
	assert.equal(count(), openLaidOut, "steady once more");

	state.expanded = false;
	assert.deepEqual(row.render(80), folded, "folded again");
	session.transcript.tools.set("c1", settledCall(args, textResult("rewritten")));
	const after = count();
	const replaced = row.render(80);
	assert.ok(count() > after, "a new tool object is laid out");
	assert.match(replaced.at(-1)!, /rewritten/, "the result shown is the new one");

	row.invalidate();
	const before = count();
	row.render(80);
	assert.ok(count() > before, "invalidate() drops the cache");
});

test("a thinking row is laid out once per width and toggle state: steady frames paint nothing, ctrl+t, a new width and invalidate() lay it out again", () => {
	const { state, session } = mount();
	const { theme, count } = countingTheme();
	const row = renderMirror(state, { kind: "thinking", text: "line one\nline two" }, theme);
	assert.deepEqual(row.render(80), ["✻ Thinking… (ctrl+t to expand)"]);
	const laidOut = count();
	row.render(80);
	row.render(80);
	assert.equal(count(), laidOut, "steady frames paint nothing");

	assert.equal(session.toggleThinking(), true);
	const open = row.render(80);
	assert.deepEqual(open, ["✻ Thinking (ctrl+t to collapse)", "  line one", "  line two"]);
	assert.ok(count() > laidOut, "ctrl+t lays the open rows out");
	const openLaidOut = count();
	row.render(80);
	assert.equal(count(), openLaidOut, "steady again");

	const narrow = row.render(40);
	assert.deepEqual(narrow, open);
	assert.ok(count() > openLaidOut, "a new width is laid out");

	row.invalidate();
	const before = count();
	row.render(40);
	assert.ok(count() > before, "invalidate() drops the cache");
});
