import { buildCompletionLine } from "./format.ts";

export type MirrorToolStatus = "running" | "success" | "error";

export interface MirrorToolState {
	name: string;
	args: unknown;
	status: MirrorToolStatus;
	result: { content: unknown; isError: boolean } | undefined;
}

export type MirrorEvent =
	| { kind: "prompt"; text: string }
	| { kind: "text"; text: string }
	| { kind: "thinking"; text: string }
	| { kind: "tool"; toolCallId: string }
	| { kind: "tool-settled"; toolCallId: string }
	| { kind: "usage"; provider: string; model: string; usage: unknown }
	| { kind: "note"; text: string }
	| { kind: "steer"; text: string; mode: string }
	| { kind: "turn-done"; line: string; stopReason: string };

/** The turn the child is on: started by the message it is answering, not yet ended by its reply. */
export interface MirrorTurn {
	startTs: number | undefined;
}

export interface MirrorTurnEnd {
	durationMs: number;
	endTs: number;
	stopReason: string;
}

/** The child's latest context and its running cost, as its assistant messages report them. */
export interface MirrorUsage {
	context: number;
	input: number;
	output: number;
	cacheRead: number;
	cost: number;
	calls: number;
}

export interface MirrorTranscriptState {
	tools: Map<string, MirrorToolState>;
	/**
	 * Messages this mirror steered, in order. pi-subagents delivers a steer to the child wrapped in its own
	 * instructions, so the child's session echoes it back as a longer user message that contains the original.
	 */
	sent: string[];
	turn: MirrorTurn | undefined;
	lastTurn: MirrorTurnEnd | undefined;
	model: { provider: string; id: string } | undefined;
	effort: string | undefined;
	usage: MirrorUsage;
	startedTs: number | undefined;
	lastTs: number | undefined;
}

export interface MirrorTranscriptDeps {
	pickCompletionVerb?: () => string;
}

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : undefined);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** pi writes timestamps as ISO-8601 strings; an epoch in milliseconds is taken too. */
const ts = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined);
const textOf = (content: unknown): string =>
	Array.isArray(content) ? content.map((block) => text(dict(block)?.text)).filter(Boolean).join("\n") : "";

// pi ends an assistant turn with stop, length, error or aborted; a turn that goes on to a tool call ends with toolUse.
const TURN_ENDS = new Set(["stop", "length", "error", "aborted"]);
// The main session draws its completion line only for a turn that took a second or more (RunStateMachine.endRun).
const LINE_MIN_MS = 1000;

const emptyUsage = (): MirrorUsage => ({ context: 0, input: 0, output: 0, cacheRead: 0, cost: 0, calls: 0 });

export const createMirrorTranscript = (_deps: MirrorTranscriptDeps = {}): MirrorTranscriptState => ({
	tools: new Map(),
	sent: [],
	turn: undefined,
	lastTurn: undefined,
	model: undefined,
	effort: undefined,
	usage: emptyUsage(),
	startedTs: undefined,
	lastTs: undefined,
});

/** One parsed session entry of the child, turned into what the mirror shows next. Never throws. */
export const reduceSessionEntry = (entry: unknown, state: MirrorTranscriptState, deps: MirrorTranscriptDeps = {}): MirrorEvent[] => {
	const root = dict(entry);
	if (!root) return [];
	const message = dict(root.message);
	const at = ts(message?.timestamp) ?? ts(root.timestamp);
	if (at !== undefined) {
		state.lastTs = at;
		state.startedTs ??= at;
	}
	if (root.type === "compaction") return [{ kind: "note", text: "context compacted" }];
	if (root.type === "model_change") {
		const id = text(root.modelId);
		if (id) state.model = { provider: text(root.provider), id };
		return [];
	}
	if (root.type === "thinking_level_change") {
		state.effort = text(root.thinkingLevel) || state.effort;
		return [];
	}
	if (root.type !== "message" || !message) return [];
	const role = text(message.role);
	if (role === "user") {
		const body = textOf(message.content).trim();
		if (!body) return [];
		state.turn = { startTs: at };
		const echoed = state.sent.findIndex((sent) => sent !== "" && body.includes(sent));
		if (echoed >= 0) {
			state.sent.splice(echoed, 1);
			return [];
		}
		return [{ kind: "prompt", text: body }];
	}
	if (role === "assistant") {
		const events: MirrorEvent[] = [];
		let callsTool = false;
		for (const raw of Array.isArray(message.content) ? message.content : []) {
			const block = dict(raw);
			if (!block) continue;
			if (block.type === "thinking") {
				const thinking = text(block.thinking);
				if (thinking) events.push({ kind: "thinking", text: thinking });
			} else if (block.type === "text") {
				const body = text(block.text);
				if (body) events.push({ kind: "text", text: body });
			} else if (block.type === "toolCall") {
				const toolCallId = text(block.id);
				if (!toolCallId) continue;
				callsTool = true;
				state.tools.set(toolCallId, { name: text(block.name), args: block.arguments, status: "running", result: undefined });
				events.push({ kind: "tool", toolCallId });
			}
		}
		const reported = dict(message.usage);
		if (reported) {
			const input = num(reported.input);
			const cacheRead = num(reported.cacheRead) + num(reported.cacheRead1h ?? 0);
			const output = num(reported.output);
			state.usage = {
				context: input + cacheRead + num(reported.cacheWrite) + output,
				input,
				output,
				cacheRead,
				cost: state.usage.cost + num(dict(reported.cost)?.total),
				calls: state.usage.calls + 1,
			};
		}
		const provider = text(message.provider);
		const id = text(message.model);
		if (provider && id) state.model = { provider, id };
		const stopReason = text(message.stopReason);
		if (TURN_ENDS.has(stopReason) || (stopReason === "" && !callsTool)) {
			const endTs = at ?? state.lastTs ?? 0;
			// A reply that ends a turn nobody opened (a transcript followed from the middle) takes its own duration.
			const startTs = state.turn?.startTs ?? endTs - num(message.durationMs);
			const durationMs = Math.max(0, endTs - startTs);
			state.turn = undefined;
			state.lastTurn = { durationMs, endTs, stopReason: stopReason || "stop" };
			if (durationMs >= LINE_MIN_MS) events.push({ kind: "turn-done", line: buildCompletionLine((deps.pickCompletionVerb ?? ((): string => "Cogitated"))(), durationMs, endTs), stopReason: state.lastTurn.stopReason });
		}
		if (reported) events.push({ kind: "usage", provider, model: id, usage: message.usage });
		return events;
	}
	if (role === "toolResult") {
		const toolCallId = text(message.toolCallId);
		if (!toolCallId) return [];
		const isError = message.isError === true;
		const result = { content: message.content, isError };
		const tool = state.tools.get(toolCallId);
		if (tool) {
			tool.status = isError ? "error" : "success";
			tool.result = result;
			return [{ kind: "tool-settled", toolCallId }];
		}
		state.tools.set(toolCallId, { name: text(message.toolName), args: undefined, status: isError ? "error" : "success", result });
		return [{ kind: "tool", toolCallId }];
	}
	return [];
};
