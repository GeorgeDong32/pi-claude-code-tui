import test from "node:test";
import assert from "node:assert/strict";
import { createMirrorSession, parseMirrorStatus, type MirrorHost } from "../extensions/lib/cc-mirror-session.ts";
import type { TailRead } from "../extensions/lib/cc-mirror-tail.ts";

const finishedStatus = { runId: "r1", state: "complete", startedAt: 1_000, endedAt: 61_000, steps: [{ agent: "worker", label: "a", status: "complete", sessionFile: "/s/a.jsonl" }, { agent: "scout", label: "look", status: "complete", sessionFile: "/s/look.jsonl" }] };
const settled = (extra: Partial<TailRead> = {}): TailRead => ({ entries: [], rewritten: false, missing: false, ...extra });

function harness(options: { allowSteer?: boolean; allowStop?: boolean; controls?: boolean; status?: unknown; state?: string; pending?: number; now?: number } = {}) {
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
	const steps = [
		{ agent: "worker", label: "a", status: "complete", sessionFile: "/s/a.jsonl" },
		{ agent: "scout", label: "look", status: options.state ?? "running", sessionFile: "/s/look.jsonl" },
	];
	const statusDoc = (options.status ?? { runId: "r1", mode: "workflow", state: options.state ?? "running", startedAt: 1_000, steps, ...(options.pending === undefined ? {} : { steering: { pending: options.pending } }) }) as Record<string, unknown>;
	let statusJson = JSON.stringify(statusDoc);
	let reads = 0;
	let clock = options.now ?? 70_000;
	const session = createMirrorSession({
		asyncDir: "/runs/r1",
		index: 1,
		allowSteer: options.allowSteer ?? true,
		allowStop: options.allowStop ?? true,
		host,
		tail,
		readStatus: () => {
			reads++;
			return parseMirrorStatus(statusJson, 1);
		},
		controls: options.controls === false ? undefined : {
			steer: (_dir, payload) => { steers.push(payload); return "receipt"; },
			stop: (_dir, payload) => { stops.push(payload); return "receipt"; },
		},
		now: () => clock,
		pickRunVerb: () => "Cooking",
		pickCompletionVerb: () => "Cogitated",
	});
	return { session, appended, usage, notices, steers, stops, feed: (read: TailRead) => { next = read; }, tick: (ms: number) => { clock += ms; }, reads: () => reads, rewrite: (patch: Record<string, unknown>) => { statusJson = JSON.stringify({ ...statusDoc, ...patch }); } };
}

const user = (text: string, at: number): unknown => ({ type: "message", timestamp: new Date(at).toISOString(), message: { role: "user", content: [{ type: "text", text }], timestamp: new Date(at).toISOString() } });
const assistant = (at: number, extra: Record<string, unknown> = {}): unknown => ({ type: "message", message: { role: "assistant", provider: "magpie", model: "zhipu/glm-5.4", content: [{ type: "text", text: "done" }], stopReason: "stop", durationMs: 4000, usage: { input: 1000, output: 50, cacheRead: 0, cacheWrite: 0, cost: { total: 0.02 } }, timestamp: new Date(at).toISOString(), ...extra } });

test("parseMirrorStatus: the run's state and times, the child's own session file, the agent's bare name for the row and its titled form for usage notes", () => {
	const status = parseMirrorStatus(JSON.stringify({ runId: "r1", state: "running", startedAt: 5, endedAt: 9, sessionFile: "/s/root.jsonl", steps: [{ agent: "scout", label: "demo", status: "running", sessionFile: "/s/child.jsonl" }] }), undefined);
	assert.deepEqual(status, { runId: "r1", state: "running", terminal: false, sessionFile: "/s/root.jsonl", agent: "scout", title: "scout · demo", steerPending: 0, startedAt: 5, endedAt: 9 });
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "running", steering: { pending: 2 } }), undefined)!.steerPending, 2);
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "complete", steps: [{ agent: "a" }, { agent: "b" }] }), undefined)!.agent, "subagent");
	assert.equal(parseMirrorStatus(JSON.stringify({ runId: "r1", state: "complete", steps: [{ agent: "a" }, { agent: "b" }] }), undefined)!.title, "2 steps");
	assert.equal(parseMirrorStatus("{not json", undefined), undefined);
	assert.equal(parseMirrorStatus(JSON.stringify({ steps: [] }), 3), undefined, "no such child");
});

test("pump: new session lines become mirror entries in order, usage is recorded per assistant message, and settled tools are reported for re-rendering", () => {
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

	const done = harness({ status: finishedStatus });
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

test("dock: the row reads queued, running, idle and terminal off the run and the transcript, timing the turn from the message that started it", () => {
	const h = harness({ now: 70_000 });
	assert.equal(h.session.dock().phase, "idle", "running run, no turn yet: the last turn line or nothing");
	assert.equal(h.session.dock().lastTurnLine, undefined);
	assert.equal(h.session.animating(), false);

	h.feed(settled({ entries: [user("Task: look", 60_000), { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }], stopReason: "toolUse" } }] }));
	h.session.pump();
	let view = h.session.dock();
	assert.equal(view.phase, "running");
	assert.equal(view.elapsedMs, 10_000);
	assert.equal(view.verb, "Cooking");
	assert.equal(h.session.animating(), true);
	h.tick(5_000);
	assert.equal(h.session.dock().elapsedMs, 15_000, "the clock moves, the turn start does not");

	h.feed(settled({ entries: [assistant(80_000)] }));
	h.session.pump();
	view = h.session.dock();
	assert.equal(view.phase, "idle", "the reply ended the turn");
	assert.match(view.lastTurnLine ?? "", /^✻ Cogitated for 20s · \d\d:\d\d$/);
	assert.equal(h.session.animating(), false);
	assert.deepEqual({ context: view.usage.context, cost: view.usage.cost, calls: view.usage.calls }, { context: 1050, cost: 0.02, calls: 1 });
	assert.deepEqual(view.model, { provider: "magpie", id: "zhipu/glm-5.4" });

	const queued = harness({ state: "queued", now: 4_000 });
	assert.equal(queued.session.dock().phase, "queued");
	assert.equal(queued.session.dock().elapsedMs, 3_000);
	assert.equal(queued.session.animating(), true);

	const done = harness({ status: finishedStatus, now: 500_000 });
	assert.equal(done.session.dock().phase, "terminal");
	assert.equal(done.session.dock().runMs, 60_000, "the run's own length, not the mirror's clock");
	assert.equal(done.session.animating(), false);
	const openEnded = harness({ status: { runId: "r1", state: "complete", startedAt: 1_000, steps: [{ agent: "worker", label: "a", status: "complete", sessionFile: "/s/a.jsonl" }, { agent: "scout", label: "look", status: "complete", sessionFile: "/s/look.jsonl" }] }, now: 9_000 });
	assert.equal(openEnded.session.dock().runMs, 8_000, "no end time on record: measured when first seen");
	openEnded.tick(60_000);
	assert.equal(openEnded.session.dock().runMs, 8_000, "and kept");
	const lost = createMirrorSession({ asyncDir: "/runs/x", allowSteer: true, allowStop: true, host: { appendEntry: () => undefined, appendUsage: () => undefined, notify: () => undefined }, tail: { read: () => settled({ missing: true }) }, readStatus: () => undefined, controls: undefined, now: () => 1 });
	assert.equal(lost.dock().phase, "unavailable");
});

test("dock: the row offers what the run allows right now and counts the steers the child has not read", () => {
	const live = harness({ pending: 2 }).session.dock();
	assert.deepEqual({ steerPending: live.steerPending, canSteer: live.canSteer, canStop: live.canStop, agent: live.agent }, { steerPending: 2, canSteer: true, canStop: true, agent: "scout" });
	const quiet = harness({ allowSteer: false, allowStop: false, controls: false }).session.dock();
	assert.deepEqual({ canSteer: quiet.canSteer, canStop: quiet.canStop }, { canSteer: false, canStop: false });
	const done = harness({ allowStop: true, status: finishedStatus }).session.dock();
	assert.deepEqual({ canSteer: done.canSteer, canStop: done.canStop }, { canSteer: false, canStop: false }, "a finished run offers neither");
});

test("dock and animating draw off the status the last pump() read: the rows never touch the reader, a poll refreshes it, a change between polls shows at the next one", () => {
	const h = harness({ pending: 1 });
	assert.equal(h.reads(), 1, "one read when the session mounts");
	const mounted = h.reads();
	for (let frame = 0; frame < 3; frame++) {
		assert.equal(h.session.dock().steerPending, 1);
		assert.equal(h.session.animating(), false);
	}
	assert.equal(h.reads(), mounted, "the rows read what pump() left");

	h.rewrite({ state: "complete", endedAt: 61_000, steering: { pending: 0 } });
	assert.equal(h.session.dock().phase, "idle", "a change between polls is not seen yet");
	assert.equal(h.reads(), mounted);
	assert.deepEqual(h.session.pump(), { appended: 0, settledTools: [] });
	assert.equal(h.reads(), mounted + 1, "the poll reads it once");
	assert.equal(h.session.dock().phase, "terminal", "and the rows show it from then on");
	assert.equal(h.session.dock().steerPending, 0);
	assert.equal(h.session.animating(), false);
	for (let frame = 0; frame < 3; frame++) h.session.dock();
	assert.equal(h.reads(), mounted + 1);
});
