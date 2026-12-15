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
	| { kind: "steer"; text: string; mode: string };

export interface MirrorTranscriptState {
	tools: Map<string, MirrorToolState>;
	/**
	 * Messages this mirror steered, in order. pi-subagents delivers a steer to the child wrapped in its own
	 * instructions, so the child's session echoes it back as a longer user message that contains the original.
	 */
	sent: string[];
}

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : undefined);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const textOf = (content: unknown): string =>
	Array.isArray(content) ? content.map((block) => text(dict(block)?.text)).filter(Boolean).join("\n") : "";

export const createMirrorTranscript = (): MirrorTranscriptState => ({ tools: new Map(), sent: [] });

/** One parsed session entry of the child, turned into what the mirror shows next. Never throws. */
export const reduceSessionEntry = (entry: unknown, state: MirrorTranscriptState): MirrorEvent[] => {
	const root = dict(entry);
	if (!root) return [];
	if (root.type === "compaction") return [{ kind: "note", text: "context compacted" }];
	if (root.type !== "message") return [];
	const message = dict(root.message);
	if (!message) return [];
	const role = text(message.role);
	if (role === "user") {
		const body = textOf(message.content).trim();
		if (!body) return [];
		const echoed = state.sent.findIndex((sent) => sent !== "" && body.includes(sent));
		if (echoed >= 0) {
			state.sent.splice(echoed, 1);
			return [];
		}
		return [{ kind: "prompt", text: body }];
	}
	if (role === "assistant") {
		const events: MirrorEvent[] = [];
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
				state.tools.set(toolCallId, { name: text(block.name), args: block.arguments, status: "running", result: undefined });
				events.push({ kind: "tool", toolCallId });
			}
		}
		if (message.usage !== null && typeof message.usage === "object") {
			events.push({ kind: "usage", provider: text(message.provider), model: text(message.model), usage: message.usage });
		}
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
