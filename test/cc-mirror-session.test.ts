import test from "node:test";
import assert from "node:assert/strict";
import { createMirrorSession, parseMirrorStatus, type MirrorHost } from "../extensions/lib/cc-mirror-session.ts";
import type { TailRead } from "../extensions/lib/cc-mirror-tail.ts";

const settled = (extra: Partial<TailRead> = {}): TailRead => ({ entries: [], rewritten: false, missing: false, ...extra });

	const finished = { runId: "r1", state: "complete", steps: [{ agent: "worker", label: "a", status: "complete", sessionFile: "/s/a.jsonl" }, { agent: "scout", label: "look", status: "complete", sessionFile: "/s/look.jsonl" }] };

function harness(options: { allowSteer?: boolean; allowStop?: boolean; controls?: boolean; status?: unknown } = {}) {
	const appended: Array<{ kind: string; [key: string]: unknown }> = [];
	const usage: unknown[] = [];
	const notices: string[] = [];
	const steers: unknown[] = [];
	const stops: unknown[] = [];
	const host: MirrorHost = {
		appendEntry: (event) => appended.push(event as never),
		appendUsage: (record) => usage.push(record),
		notify: (message) => notices.push(message),
	};
	let next: TailRead = settled();
	const tail = { read: () => { const r = next; next = settled(); return r; } };
	const session = createMirrorSession({
		asyncDir: "/runs/r1",
		index: 1,
		allowSteer: options.allowSteer ?? true,
		allowStop: options.allowStop ?? true,
		host,
		tail,
		readStatus: () => parseMirrorStatus(JSON.stringify(options.status ?? {
			runId: "r1", mode: "workflow", state: "running",
			steps: [
				{ agent: "worker", label: "a", status: "complete", sessionFile: "/s/a.jsonl" },
				{ agent: "scout", label: "look", status: "running", sessionFile: "/s/look.jsonl" },
			],
		}), 1),
		controls: options.controls === false ? undefined : {
			steer: (_dir, payload) => { steers.push(payload); return "receipt"; },
			stop: (_dir, payload) => { stops.push(payload); return "receipt"; },
		},
	});
	return { session, appended, usage, notices, steers, stops, feed: (read: TailRead) => { next = read; } };
}

test("parseMirrorStatus: the run's state, the child's own session file and a title; unknown JSON yields nothing", () => {
	const status = parseMirrorStatus(JSON.stringify({ runId: "r1", state: "running", sessionFile: "/s/root.jsonl", steps: [{ agent: "scout", label: "demo", status: "running", sessionFile: "/s/child.jsonl" }] }), undefined);
	assert.deepEqual(status, { runId: "r1", state: "running", terminal: false, sessionFile: "/s/root.jsonl", title: "scout · demo", steerPending: 0 });
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "running", steering: { pending: 2 } }), undefined)!.steerPending, 2);
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "running", sessionFile: "/s/root.jsonl", steps: [{ agent: "scout", label: "demo", status: "running", sessionFile: "/s/child.jsonl" }] }), 0)!.sessionFile, "/s/child.jsonl");
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "complete", steps: [{ agent: "a" }, { agent: "b" }] }), undefined)!.terminal, true);
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "running", steps: [{ agent: "a" }, { agent: "b" }] }), undefined)!.title, "2 steps");
	assert.equal(parseMirrorStatus("{not json", undefined), undefined);
	assert.equal(parseMirrorStatus(JSON.stringify({ steps: [] }), 3), undefined, "no such child");
});

test("pump: new session entries become mirror entries in order, usage is recorded per assistant message, and settled tools are reported for re-rendering", () => {
	const h = harness();
	h.feed(settled({ entries: [
		{ type: "message", message: { role: "user", content: [{ type: "text", text: "Task: look" }] } },
		{ type: "message", message: { role: "assistant", provider: "magpie", model: "m", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }], usage: { totalTokens: 5 } } },
		{ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "x" }], isError: false } },
	] }));
	assert.deepEqual(h.session.pump(), { appended: 2, settledTools: ["c1"] });
	assert.deepEqual(h.appended.map((e) => e.kind), ["prompt", "tool"]);
	assert.deepEqual(h.usage, [{ kind: "subagent", provider: "magpie", model: "m", usage: { totalTokens: 5 }, note: "scout · look" }]);
	assert.deepEqual(h.session.pump(), { appended: 0, settledTools: [] });
});

test("a rewritten session file leaves a note and keeps following; a missing file is quiet", () => {
	const h = harness();
	assert.deepEqual(h.session.pump(), { appended: 0, settledTools: [] }, "missing file: nothing");
	h.feed(settled({ rewritten: true, entries: [{ type: "message", message: { role: "user", content: [{ type: "text", text: "again" }] } }] }));
	assert.deepEqual(h.session.pump(), { appended: 2, settledTools: [] });
	assert.deepEqual(h.appended.map((e) => [e.kind, e.text]), [["note", "session file rewritten; showing what follows"], ["prompt", "again"]]);
});

test("submit: Enter steers the child, option+enter queues a follow-up, the sent text is remembered so the echo is not shown twice", () => {
	const h = harness();
	h.feed(settled({ entries: [{ type: "message", message: { role: "user", content: [{ type: "text", text: "改做 B" }] } }] }));
	assert.deepEqual(h.session.submit("改做 B"), { action: "handled" });
	assert.deepEqual(h.steers, [{ message: "改做 B", mode: "steer", targetIndex: 1, source: "cc-mirror" }]);
	assert.deepEqual(h.appended, [{ kind: "steer", text: "改做 B", mode: "steer" }]);
	assert.deepEqual(h.session.submit("第二条", "followUp"), { action: "handled" });
	assert.deepEqual(h.steers[1], { message: "第二条", mode: "follow_up", targetIndex: 1, source: "cc-mirror" });
	h.session.pump();
	assert.deepEqual(h.appended.filter((e) => e.kind === "prompt"), [], "the echo of the first message is swallowed");
	h.feed(settled({ entries: [{ type: "message", message: { role: "user", content: [{ type: "text", text: "from the parent" }] } }] }));
	h.session.pump();
	assert.deepEqual(h.appended.at(-1), { kind: "prompt", text: "from the parent" });
});

test("submit: /stop stops the child, other slash commands and empty input are refused with a reason, and nothing is sent without permission or after the run ended", () => {
	const h = harness();
	assert.deepEqual(h.session.submit("/stop"), { action: "handled" });
	assert.deepEqual(h.stops, [{ source: "cc-mirror" }]);
	assert.deepEqual(h.notices, ["Stop requested."]);
	assert.deepEqual(h.session.submit("/model"), { action: "handled" });
	assert.equal(h.steers.length, 0);
	assert.match(h.notices.at(-1)!, /only \/stop/);
	assert.deepEqual(h.session.submit("   "), { action: "handled" });
	assert.equal(h.notices.length, 2, "an empty submit says nothing");

	const readOnly = harness({ allowSteer: false, allowStop: false });
	readOnly.session.submit("hello");
	readOnly.session.submit("/stop");
	assert.deepEqual([readOnly.steers, readOnly.stops, readOnly.appended], [[], [], []]);
	assert.match(readOnly.notices[0]!, /read-only/);
	assert.match(readOnly.notices[1]!, /not allowed/);

	const done = harness({ status: finished });
	done.session.submit("hello");
	assert.equal(done.steers.length, 0);
	assert.match(done.notices.at(-1)!, /complete/);

	const noControls = harness({ controls: false });
	noControls.session.submit("hello");
	assert.equal(noControls.steers.length, 0);
	assert.match(noControls.notices.at(-1)!, /unavailable/);
});

test("guardSubmit: pi runs built-in slash commands before input handlers, so every command but /stop is refused at the key level", () => {
	const h = harness();
	assert.equal(h.session.guardSubmit("/stop"), false);
	assert.equal(h.session.guardSubmit("  hello  "), false);
	assert.equal(h.session.guardSubmit(""), false);
	assert.equal(h.session.guardSubmit("/model"), true);
	assert.equal(h.session.guardSubmit("/compact now"), true);
	assert.deepEqual(h.notices, ["mirror: only /stop is available here (/model was not run).", "mirror: only /stop is available here (/compact was not run)."]);
});

test("toggles: thinking and tool details flip independently and report a redraw", () => {
	const h = harness();
	assert.deepEqual([h.session.thinkingExpanded, h.session.toolsExpanded], [false, false]);
	assert.equal(h.session.toggleThinking(), true);
	assert.equal(h.session.toggleTools(), true);
	assert.deepEqual([h.session.thinkingExpanded, h.session.toolsExpanded], [true, true]);
	assert.equal(h.session.toggleThinking(), false);
	assert.equal(h.session.toolsExpanded, true);
});

test("the hint says what the mirror can do right now", () => {
	const h = harness();
	assert.deepEqual(h.session.hint(), { title: "scout · look", state: "running", steerPending: 0, canSteer: true, canStop: true });
	const quiet = harness({ allowSteer: false, allowStop: false, controls: false });
	assert.deepEqual(quiet.session.hint(), { title: "scout · look", state: "running", steerPending: 0, canSteer: false, canStop: false });
	const done = harness({ allowStop: true, status: finished });
	assert.deepEqual(done.session.hint(), { title: "scout · look", state: "complete", steerPending: 0, canSteer: false, canStop: false }, "a finished run offers neither");
});
