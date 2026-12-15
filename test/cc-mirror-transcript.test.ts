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
