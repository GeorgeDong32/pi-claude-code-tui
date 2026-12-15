import test from "node:test";
import assert from "node:assert/strict";
import { createMirrorTranscript, reduceSessionEntry, type MirrorTranscriptState } from "../extensions/lib/cc-mirror-transcript.ts";

// Shapes below are copied from a real pi-subagents child session.jsonl (pi 1.10.0).
const message = (role: string, content: unknown, extra: Record<string, unknown> = {}) => ({ type: "message", id: "e1", parentId: "p", timestamp: "2026-12-15T04:00:00.000Z", message: { role, content, ...extra } });
const kinds = (state: MirrorTranscriptState, entry: unknown) => reduceSessionEntry(entry, state).map((event) => event.kind);

test("the first user message is the prompt; assistant blocks come out in order with one live tool row per tool call", () => {
	const state = createMirrorTranscript();
	assert.deepEqual(reduceSessionEntry(message("user", [{ type: "text", text: "Task: 统计条目" }]), state), [{ kind: "prompt", text: "Task: 统计条目" }]);
	const events = reduceSessionEntry(message("assistant", [
		{ type: "thinking", thinking: "先看目录" },
		{ type: "text", text: "开始。" },
		{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "sleep 240" } },
		{ type: "toolCall", id: "c2", name: "read", arguments: { path: "/a" } },
	], { provider: "magpie", model: "glm-5.4", usage: { input: 10, output: 2, totalTokens: 12 } }), state);
	assert.deepEqual(events.map((e) => e.kind), ["thinking", "text", "tool", "tool", "usage"]);
	assert.deepEqual(events[0], { kind: "thinking", text: "先看目录" });
	assert.deepEqual(events[4], { kind: "usage", provider: "magpie", model: "glm-5.4", usage: { input: 10, output: 2, totalTokens: 12 } });
	assert.deepEqual([...state.tools.keys()], ["c1", "c2"]);
	assert.deepEqual(state.tools.get("c1"), { name: "bash", args: { command: "sleep 240" }, status: "running", result: undefined });
});

test("a tool result settles its row by toolCallId; an error result settles it as error; an unknown id still gets a settled row", () => {
	const state = createMirrorTranscript();
	reduceSessionEntry(message("assistant", [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }]), state);
	const settled = reduceSessionEntry(message("toolResult", [{ type: "text", text: "a\nb" }], { toolCallId: "c1", toolName: "bash", isError: false, durationMs: 5 }), state);
	assert.deepEqual(settled, [{ kind: "tool-settled", toolCallId: "c1" }]);
	assert.deepEqual(state.tools.get("c1"), { name: "bash", args: { command: "ls" }, status: "success", result: { content: [{ type: "text", text: "a\nb" }], isError: false } });
	reduceSessionEntry(message("assistant", [{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "false" } }]), state);
	reduceSessionEntry(message("toolResult", [{ type: "text", text: "boom" }], { toolCallId: "c2", toolName: "bash", isError: true, durationMs: 5 }), state);
	assert.equal(state.tools.get("c2")!.status, "error");
	const orphan = reduceSessionEntry(message("toolResult", [{ type: "text", text: "late" }], { toolCallId: "zz", toolName: "write", isError: false, durationMs: 1 }), state);
	assert.deepEqual(orphan, [{ kind: "tool", toolCallId: "zz" }]);
	assert.deepEqual(state.tools.get("zz"), { name: "write", args: undefined, status: "success", result: { content: [{ type: "text", text: "late" }], isError: false } });
});

test("a user message the mirror itself sent is not shown twice; one steered from elsewhere is shown as a prompt", () => {
	const state = createMirrorTranscript();
	state.sent.push("改做 B 方案", "第二条");
	assert.deepEqual(reduceSessionEntry(message("user", [{ type: "text", text: "  改做 B 方案 " }]), state), []);
	assert.deepEqual(state.sent, ["第二条"]);
	assert.deepEqual(reduceSessionEntry(message("user", [{ type: "text", text: "父会话发来的" }]), state), [{ kind: "prompt", text: "父会话发来的" }]);
	assert.deepEqual(reduceSessionEntry(message("user", [{ type: "text", text: "Mid-run steering from the parent orchestrator:\n第二条\nIncorporate this guidance at the next safe point." }]), state), [], "pi-subagents wraps a delivered steer");
	assert.deepEqual(state.sent, []);
});

test("bookkeeping entries, system prompts and empty blocks produce nothing; a compaction leaves a note", () => {
	const state = createMirrorTranscript();
	for (const entry of [
		{ type: "session", version: 3, id: "s", cwd: "/w", message: {} },
		{ type: "model_change", provider: "magpie", modelId: "glm-5.4", message: {} },
		{ type: "thinking_level_change", thinkingLevel: "high", message: {} },
		{ type: "session_info", name: "scout: demo", message: {} },
		{ type: "custom_message", customType: "mode", display: false, content: "bypass", details: {}, message: {} },
		message("system", ""),
		message("assistant", [{ type: "text", text: "" }, { type: "thinking", thinking: "" }]),
	]) assert.deepEqual(reduceSessionEntry(entry, state), [], JSON.stringify(entry).slice(0, 80));
	assert.deepEqual(reduceSessionEntry({ type: "compaction", summary: "…", message: {} }, state), [{ kind: "note", text: "context compacted" }]);
	assert.deepEqual(reduceSessionEntry({ type: "something-new", message: {} }, state), []);
});

test("a malformed entry never throws", () => {
	const state = createMirrorTranscript();
	for (const entry of [null, undefined, 42, "x", {}, { type: "message" }, { type: "message", message: { role: "assistant", content: "not a list" } }, { type: "message", message: { role: "assistant", content: [{ type: "toolCall" }, null, 7] } }]) {
		assert.doesNotThrow(() => reduceSessionEntry(entry, state));
	}
	assert.equal(state.tools.size, 0);
	assert.deepEqual(kinds(state, { type: "message", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }), ["text"]);
});

test("a turn runs from the message that started it to the reply that ended it, and takes the main session's completion line", () => {
	const state = createMirrorTranscript({ pickCompletionVerb: () => "Cogitated" });
	const t0 = Date.parse("2026-12-15T07:08:00.000Z");
	const at = (s: number): string => new Date(t0 + s * 1000).toISOString();
	assert.deepEqual(reduceSessionEntry(message("user", [{ type: "text", text: "Task: look" }], { timestamp: at(0) }), state), [{ kind: "prompt", text: "Task: look" }]);
	assert.equal(state.turn?.startTs, t0);
	const mid = reduceSessionEntry(message("assistant", [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }], { timestamp: at(5), stopReason: "toolUse", durationMs: 3000 }), state);
	assert.deepEqual(mid.map((e) => e.kind), ["tool"], "a tool call goes on: no line");
	assert.ok(state.turn, "still in the turn");
	const end = reduceSessionEntry(message("assistant", [{ type: "text", text: "done" }], { timestamp: at(20), stopReason: "stop", durationMs: 4000 }), state);
	const local = new Date(t0 + 20_000);
	const hhmm = `${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`;
	assert.deepEqual(end, [{ kind: "text", text: "done" }, { kind: "turn-done", line: `✻ Cogitated for 20s · ${hhmm}`, stopReason: "stop" }]);
	assert.equal(state.turn, undefined);
	assert.deepEqual(state.lastTurn, { durationMs: 20_000, endTs: t0 + 20_000, stopReason: "stop" });
	assert.deepEqual({ startedTs: state.startedTs, lastTs: state.lastTs, context: state.usage.context, calls: state.usage.calls }, { startedTs: t0, lastTs: t0 + 20_000, context: 0, calls: 0 }, "no usage reported: nothing counted");
});

test("turn ends: length, error and aborted end it too; a turn under a second gets no line; without a start the reply's own duration stands in", () => {
	const verbs = { pickCompletionVerb: () => "Cogitated" };
	for (const stopReason of ["length", "error", "aborted", "stop"]) {
		const state = createMirrorTranscript(verbs);
		reduceSessionEntry(message("user", [{ type: "text", text: "go" }], { timestamp: "2026-12-15T07:08:00.000Z" }), state);
		const events = reduceSessionEntry(message("assistant", [{ type: "text", text: "x" }], { timestamp: "2026-12-15T07:08:30.000Z", stopReason }), state);
		assert.deepEqual(events.map((e) => e.kind), ["text", "turn-done"], stopReason);
		assert.equal(state.lastTurn?.stopReason, stopReason);
	}
	const quick = createMirrorTranscript(verbs);
	reduceSessionEntry(message("user", [{ type: "text", text: "go" }], { timestamp: "2026-12-15T07:08:00.000Z" }), quick);
	assert.deepEqual(reduceSessionEntry(message("assistant", [{ type: "text", text: "x" }], { timestamp: "2026-12-15T07:08:00.400Z", stopReason: "stop" }), quick).map((e) => e.kind), ["text"]);
	assert.equal(quick.lastTurn?.durationMs, 400, "remembered for the row, not drawn in the transcript");
	const orphan = createMirrorTranscript(verbs);
	const late = reduceSessionEntry(message("assistant", [{ type: "text", text: "x" }], { timestamp: "2026-12-15T07:08:10.000Z", stopReason: "", durationMs: 7000 }), orphan);
	assert.deepEqual(late.map((e) => e.kind), ["text", "turn-done"], "a reply with no tool call ends an unstarted turn");
	assert.equal(orphan.lastTurn?.durationMs, 7000, "the reply's own duration");
});

test("the row's facts come off the transcript: the model, the thinking level and the latest context with its running cost", () => {
	const state = createMirrorTranscript();
	assert.deepEqual(reduceSessionEntry({ type: "model_change", provider: "magpie", modelId: "zhipu/glm-5.4", message: {} }, state), []);
	assert.deepEqual(state.model, { provider: "magpie", id: "zhipu/glm-5.4" });
	assert.deepEqual(reduceSessionEntry({ type: "thinking_level_change", thinkingLevel: "high", message: {} }, state), []);
	assert.equal(state.effort, "high");
	assert.deepEqual(reduceSessionEntry({ type: "thinking_level_change", message: {} }, state), []);
	assert.equal(state.effort, "high", "an empty level changes nothing");
	reduceSessionEntry(message("assistant", [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }], { provider: "magpie", model: "glm-other", stopReason: "toolUse", usage: { input: 1000, cacheRead: 3000, cacheWrite: 500, output: 100, cost: { total: 0.01 } } }), state);
	reduceSessionEntry(message("assistant", [{ type: "text", text: "ok" }], { stopReason: "stop", usage: { input: 4500, output: 200, cacheRead: 300, cost: { total: 0.02 } } }), state);
	assert.deepEqual(state.usage, { context: 5000, input: 4500, output: 200, cacheRead: 300, cost: 0.03, calls: 2 }, "the latest context is the latest message's, the cost accumulates");
	assert.deepEqual(state.model, { provider: "magpie", id: "glm-other" }, "the latest reply's model wins");
	assert.deepEqual({ startedTs: state.startedTs, lastTs: state.lastTs }, { startedTs: Date.parse("2026-12-15T04:00:00.000Z"), lastTs: Date.parse("2026-12-15T04:00:00.000Z") }, "the entry's timestamp is the clock when the message carries none");
});

test("a tool call with no stop reason keeps the turn open; exactly one second earns the line", () => {
	const state = createMirrorTranscript({ pickCompletionVerb: () => "Cogitated" });
	reduceSessionEntry(message("user", [{ type: "text", text: "go" }], { timestamp: "2026-12-15T07:08:00.000Z" }), state);
	assert.deepEqual(reduceSessionEntry(message("assistant", [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }]), state).map((e) => e.kind), ["tool"]);
	assert.ok(state.turn, "no stop reason and a tool call: the turn goes on");
	assert.deepEqual(reduceSessionEntry(message("assistant", [{ type: "text", text: "ok" }], { timestamp: "2026-12-15T07:08:01.000Z", stopReason: "stop" }), state).map((e) => e.kind), ["text", "turn-done"]);
});
