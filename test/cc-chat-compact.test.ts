/** cc-chat-compact integration tests: the chatContainer projection over duck-typed
 *  stand-ins that mirror the real pi component shapes (tool-execution.js,
 *  assistant-message.js, custom-entry.js). Covers attach/restore across /reload,
 *  collapse/expand, mouse mapping, mirror meta, error fallback and the red lines. */
import test from "node:test";
import assert from "node:assert/strict";

import { Container } from "@earendil-works/pi-tui";

import { CC_TAKEN_OVER } from "../extensions/lib/cc-rows.ts";
import { attachMirrorMeta } from "../extensions/lib/cc-mirror-meta.ts";
import { createChatCompactPatch, type ChatCompactDeps } from "../extensions/lib/cc-chat-compact.ts";
import { type CCTheme } from "../extensions/lib/cc-tool-group.ts";

const theme: CCTheme = { fg: (_c, s) => s, bold: (s) => s };
const stripRow = (row: string): string =>
	row
		.replace(/\x1b\][^\x07]*\x07/g, "")
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_[^\x07]*\x07/g, "");

// Duck-typed stand-ins: field names and render shapes copied from the real pi components.

class FakeTool {
	isPartial = true;
	result: { content?: unknown; isError?: boolean; durationMs?: number } | undefined;
	expanded = false;
	imageComponents: unknown[] = [];
	hideComponent = false;
	lastMouse: unknown;
	toolName: string;
	toolCallId: string;
	args: unknown;
	toolDefinition: unknown;
	constructor(toolName: string, toolCallId: string, args: unknown = {}, toolDefinition: unknown = { [CC_TAKEN_OVER]: true }) {
		this.toolName = toolName;
		this.toolCallId = toolCallId;
		this.args = args;
		this.toolDefinition = toolDefinition;
	}
	setExpanded(value: boolean): void {
		this.expanded = value;
	}
	settle(content = "out", isError = false): void {
		this.result = { content: [{ type: "text", text: content }], isError };
		this.isPartial = false;
	}
	render(_width: number): string[] {
		if (this.hideComponent) return [];
		const lines = ["", `${this.isPartial ? "●" : "⏺"} ${this.toolName}(${this.toolCallId})`];
		if (this.result) lines.push("  ⎿ result");
		return lines;
	}
	handleMouse(event: unknown): { handled: true } {
		this.lastMouse = event;
		return { handled: true };
	}
}

class FakeAssistant {
	hideThinkingBlock = true;
	thinkingVisibilityOverrides = new Map<number, boolean>();
	lastMessage: { role: string; content: Array<Record<string, unknown>>; stopReason?: string };
	constructor(lastMessage: { role: string; content: Array<Record<string, unknown>>; stopReason?: string }) {
		this.lastMessage = lastMessage;
	}
	render(_width: number): string[] {
		const lines: string[] = [""];
		for (const block of this.lastMessage.content) {
			if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "") lines.push(block.text);
			else if (block.type === "thinking") {
				const override = this.thinkingVisibilityOverrides.get(0);
				const hidden = (typeof override === "boolean" ? override : this.hideThinkingBlock) === true;
				if (hidden) lines.push("✻ Thinking…");
				else lines.push(`thinking: ${String(block.thinking)}`);
			}
		}
		if (this.lastMessage.stopReason !== undefined) lines.push(`stop: ${this.lastMessage.stopReason}`);
		return lines;
	}
	handleMouse(event: unknown): { handled: true } {
		void event;
		return { handled: true };
	}
}

class FakeCustomEntry {
	customComponent: { render(width: number): string[] } | undefined;
	label: string;
	constructor(label: string) {
		this.label = label;
	}
	render(width: number): string[] {
		const inner = this.customComponent?.render(width) ?? [];
		return ["", this.label, ...inner];
	}
	handleMouse(event: unknown): { handled: true } {
		void event;
		return { handled: true };
	}
}

interface WorldOptions {
	mode: "compact" | "detailed";
	brokenTheme: boolean;
}

interface World {
	hostProto: Record<string, unknown>;
	host: { chatContainer: Container; ui: { requestRender(): void }; toolOutputExpanded: boolean; hiddenLabel?: string };
	parent: Container;
	patch: NonNullable<ReturnType<typeof createChatCompactPatch>>;
	options: WorldOptions;
	renders: () => number;
	setNow: (ms: number) => void;
	children: Container["children"];
}

let clock = 1200;

const world = (): World => {
	clock = 1200;
	const options: WorldOptions = { mode: "compact", brokenTheme: false };
	const hostProto = {
		setHiddenThinkingLabel(this: { hiddenLabel?: string }, label?: string) {
			this.hiddenLabel = label ?? "default";
		},
		addMessageToChat() {},
		showLoadedResources() {},
		setToolsExpanded(this: { toolOutputExpanded: boolean }, expanded: boolean) {
			this.toolOutputExpanded = expanded;
		},
	};
	let renders = 0;
	const host = {
		chatContainer: new Container(),
		ui: {
			requestRender(): void {
				renders++;
			},
		},
		toolOutputExpanded: false,
	};
	const deps: ChatCompactDeps = {
		viewMode: () => options.mode,
		theme: () => (options.brokenTheme ? null : theme),
		requestRender: () => {
			renders++;
		},
		now: () => clock,
	};
	const patch = createChatCompactPatch(hostProto, deps)!;
	patch.apply();
	const parent = new Container();
	parent.addChild(host.chatContainer);
	return {
		hostProto,
		host,
		parent,
		patch,
		options,
		renders: () => renders,
		setNow: (ms: number) => {
			clock = ms;
		},
		children: host.chatContainer.children,
	};
};

const push = (container: Container, ...components: unknown[]): void => {
	for (const component of components) container.addChild(component as never);
};

const thinkingA = (): FakeAssistant => new FakeAssistant({ role: "assistant", content: [{ type: "thinking", thinking: "hmm" }] });
const textA = (text: string): FakeAssistant =>
	new FakeAssistant({ role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text }] });
const read = (id: string, over: Partial<FakeTool> = {}): FakeTool => {
	const tool = new FakeTool("read", id, { path: `${id}.ts` });
	Object.assign(tool, over);
	return tool;
};
const bash = (id: string, command: string): FakeTool => new FakeTool("bash", id, { command });

const mouseEvent = (y: number, height: number) => ({
	type: "click" as const,
	button: "left" as const,
	x: 0,
	y,
	screenX: 0,
	screenY: y,
	width: 100,
	height,
	shift: false,
	alt: false,
	ctrl: false,
});

const linesOf = (w: World, width = 100): string[] => w.parent.render(width) as string[];

// ── attach / detach ──────────────────────────────────────────────────────

test("attach: setHiddenThinkingLabel mounts the projection on the live chatContainer", () => {
	const w = world();
	assert.equal(typeof (w.host.chatContainer as unknown as Record<string, unknown>).render, "function");
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host, "✻ Thinking…");
	assert.equal(w.host.hiddenLabel, "✻ Thinking…");
	w.patch.restore();
});

test("attach: a host proto missing any of the four methods refuses the patch", () => {
	const patch = createChatCompactPatch(
		{ setHiddenThinkingLabel() {} },
		{ viewMode: () => "compact", theme: () => theme, requestRender: () => {}, now: () => 0 },
	);
	assert.equal(patch, null);
});

test("restore: removes the instance methods and prototypes; re-apply re-wraps (/reload)", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	push(w.host.chatContainer, read("a"));
	(w.children[0] as unknown as FakeTool).settle();
	assert.ok(stripRow(linesOf(w)[1] ?? "").includes("Read a.ts"));
	w.patch.restore();
	const record = w.host.chatContainer as unknown as Record<string, unknown>;
	assert.equal(Object.hasOwn(record, "render"), false);
	assert.equal(Object.hasOwn(record, "handleMouse"), false);
	const native = (w.parent.render(100) as string[]).map(stripRow);
	assert.deepEqual(native, ["", "⏺ read(a)", "  ⎿ result"]);
	const patch2 = createChatCompactPatch(w.hostProto, {
		viewMode: () => "compact",
		theme: () => theme,
		requestRender: () => {},
		now: () => 1000,
	})!;
	patch2.apply();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts · 1 lines"]);
	patch2.restore();
	assert.deepEqual((w.parent.render(100) as string[]).map(stripRow), ["", "⏺ read(a)", "  ⎿ result"]);
});

// ── grouping ─────────────────────────────────────────────────────────────

test("compact: three settled reads collapse into one summary line", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	push(w.host.chatContainer, read("a"), read("b"), read("c"));
	for (const child of w.children as unknown as FakeTool[]) child.settle();
	assert.equal(w.children.length, 3);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read 3 files (ctrl+o to expand)"]);
	assert.equal(w.children.length, 3);
});

test("compact: a single read keeps its target and metric on one line", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tool = read("a");
	tool.settle("x\ny\nz");
	push(w.host.chatContainer, tool);
	const lines = linesOf(w).map(stripRow);
	assert.equal(lines.length, 2);
	assert.ok(lines[1]!.startsWith("⏺ Read a.ts"));
	assert.ok(lines[1]!.includes("3 lines"));
});

test("compact: hidden thinking placeholders are absorbed across turns", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	push(w.host.chatContainer, thinkingA(), t1, thinkingA(), t2);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read 2 files (ctrl+o to expand)"]);
});

test("compact: a visible assistant answer is a hard boundary", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	push(w.host.chatContainer, t1, textA("Here is what I found."), t2);
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"⏺ Read a.ts · 1 lines",
		"",
		"✻ Thinking…",
		"Here is what I found.",
		"",
		"⏺ Read b.ts · 1 lines",
	]);
});

test("compact: an errored tool pops out as its own full rendering", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const ok = read("a");
	const bad = bash("b", "pnpm test");
	ok.settle();
	bad.settle("boom", true);
	const tail = read("c");
	tail.settle();
	push(w.host.chatContainer, ok, bad, tail);
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"⏺ Read a.ts · 1 lines",
		"",
		"⏺ bash(b)",
		"  ⎿ result",
		"",
		"⏺ Read c.ts · 1 lines",
	]);
});

test("compact: a third-party renderer (no CC marker) is never folded", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const yielded = {
		renderShell: "self",
		renderCall: () => ({ render: () => ["party call"] }),
		renderResult: () => ({ render: () => ["party result"] }),
	};
	const party = new FakeTool("custom_party_tool", "p", {}, yielded);
	party.settle();
	push(w.host.chatContainer, read("a"), party);
	(w.children[0] as unknown as FakeTool).settle();
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts · 1 lines", "", "⏺ custom_party_tool(p)", "  ⎿ result"]);
});

test("compact: a yielded renderer delegating to the third party (marker undefined) is never folded", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const delegating = { [CC_TAKEN_OVER]: undefined, renderCall: () => ({ render: () => ["party call"] }) };
	const party = new FakeTool("obsidian_note", "q", { path: "notes/x.md" }, delegating);
	party.settle();
	const party2 = new FakeTool("obsidian_note", "r", { path: "notes/y.md" }, delegating);
	party2.settle();
	push(w.host.chatContainer, read("a"), party, party2);
	(w.children[0] as unknown as FakeTool).settle();
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"⏺ Read a.ts · 1 lines",
		"",
		"⏺ obsidian_note(q)",
		"  ⎿ result",
		"",
		"⏺ obsidian_note(r)",
		"  ⎿ result",
	]);
});

test("compact: toolRows-off equivalent — unmarked tools all render natively", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const plain = { renderShell: undefined, renderCall: () => ({ render: () => ["orig call"] }), renderResult: () => ({ render: () => ["orig result"] }) };
	const plainTool1 = new FakeTool("read", "a", { path: "a.ts" }, plain);
	const plainTool2 = new FakeTool("grep", "b", { pattern: "p" }, plain);
	plainTool1.settle();
	plainTool2.settle();
	push(w.host.chatContainer, plainTool1, plainTool2);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ read(a)", "  ⎿ result", "", "⏺ grep(b)", "  ⎿ result"]);
});

test("compact: active group shows summary plus ⎿ hint; slow bash gains elapsed", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const settled = read("a");
	settled.settle();
	const slow = bash("b", "pnpm test");
	push(w.host.chatContainer, settled, slow);
	const early = linesOf(w).map(stripRow);
	assert.equal(early.length, 3, JSON.stringify(early));
	assert.ok(early[1]!.startsWith("●"));
	assert.equal(early[2], "  ⎿  Bash(pnpm test)");
	w.setNow(1200 + 2000 + 1);
	assert.equal(linesOf(w).map(stripRow)[2], "  ⎿  $ pnpm test (2s)");
});

// ── expansion ────────────────────────────────────────────────────────────

test("mouse: clicking the summary expands that group only; clicking the header folds it back", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	const tail = read("c");
	tail.settle();
	push(w.host.chatContainer, t1, t2, textA("done"), tail);
	const collapsed = linesOf(w).map(stripRow);
	assert.deepEqual(collapsed, [
		"",
		"⏺ Read 2 files (ctrl+o to expand)",
		"",
		"✻ Thinking…",
		"done",
		"",
		"⏺ Read c.ts · 1 lines",
	]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	assert.ok(w.renders() >= 1);
	const expanded = linesOf(w).map(stripRow);
	assert.deepEqual(expanded, [
		"",
		"▾ Read 2 files (click to collapse)",
		"",
		"⏺ read(a)",
		"  ⎿ result",
		"",
		"⏺ read(b)",
		"  ⎿ result",
		"",
		"✻ Thinking…",
		"done",
		"",
		"⏺ Read c.ts · 1 lines",
	]);
	assert.deepEqual(handleMouse(mouseEvent(1, expanded.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), collapsed);
});

test("mouse: clicks inside an expanded group reach the original child with mapped coordinates", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const single = read("a");
	single.settle();
	push(w.host.chatContainer, single);
	void linesOf(w);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	handleMouse(mouseEvent(1, 2));
	void linesOf(w);
	handleMouse(mouseEvent(2, 4));
	const child = w.children[0] as unknown as FakeTool;
	const forwarded = child.lastMouse as { y: number; height: number };
	assert.equal(forwarded.y, 2);
	assert.equal(forwarded.height, 3);
});

test("ctrl+o: host setToolsExpanded(true) opens everything; false collapses and clears locals", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	push(w.host.chatContainer, t1, t2);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	handleMouse(mouseEvent(1, 2));
	assert.ok(linesOf(w).length > 2);
	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, true);
	const open = linesOf(w).map(stripRow);
	assert.deepEqual(open, ["", "▾ Read 2 files (click to collapse)", "", "⏺ read(a)", "  ⎿ result", "", "⏺ read(b)", "  ⎿ result"]);
	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, false);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read 2 files (ctrl+o to expand)"]);
});

// ── mirror entries ───────────────────────────────────────────────────────

const metaTool = (label: string, meta: () => unknown): FakeCustomEntry => {
	const entry = new FakeCustomEntry(label);
	entry.customComponent = { render: () => [label] };
	attachMirrorMeta(entry.customComponent!, meta as never);
	return entry;
};

test("mirror: meta-annotated custom entries group like native tools", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const first = metaTool("⏺ read", () => ({
		kind: "tool",
		toolCallId: "ma",
		toolName: "read",
		args: { path: "a.ts" },
		isPartial: false,
		isError: false,
		result: { content: "x", isError: false },
		hasImage: false,
		expanded: false,
	}));
	const thinking = metaTool("✻ Thinking…", () => ({ kind: "thinking", expanded: false }));
	const second = metaTool("⏺ grep", () => ({
		kind: "tool",
		toolCallId: "mb",
		toolName: "grep",
		args: { pattern: "p" },
		isPartial: false,
		isError: false,
		result: { content: "y", isError: false },
		hasImage: false,
		expanded: false,
	}));
	push(w.host.chatContainer, first, thinking, second);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Searched 1 pattern, read 1 file (ctrl+o to expand)"]);
});

test("mirror: a note entry without meta is a breaker; expanded thinking meta splits", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const note = new FakeCustomEntry("· note");
	const first1 = metaTool("⏺ read-a", () => ({ kind: "tool", toolCallId: "ma", toolName: "read", args: { path: "a.ts" }, isPartial: false, isError: false, result: undefined, hasImage: false, expanded: false }));
	const first2 = metaTool("⏺ read-b", () => ({ kind: "tool", toolCallId: "mb", toolName: "read", args: { path: "b.ts" }, isPartial: false, isError: false, result: undefined, hasImage: false, expanded: false }));
	const openThinking = metaTool("✻ Thinking (open)", () => ({ kind: "thinking", expanded: true }));
	push(w.host.chatContainer, first1, note, first2, openThinking);
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"⏺ Read a.ts",
		"",
		"· note",
		"",
		"⏺ Read b.ts",
		"",
		"✻ Thinking (open)",
		"✻ Thinking (open)",
	]);
});

// ── degrade & modes ──────────────────────────────────────────────────────

test("degrade: a throwing child render cannot take the projection down", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const bomber = read("boom");
	bomber.render = () => {
		throw new Error("render exploded");
	};
	const ok = read("fine");
	ok.settle();
	push(w.host.chatContainer, bomber, ok);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "● Reading 2 files… (ctrl+o to expand)", "  ⎿  Read boom.ts"]);
});

test("degrade: a detector that throws classifies the child as a breaker", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const hostile: Record<string, unknown> = {};
	Object.defineProperty(hostile, "toolName", {
		get() {
			throw new Error("getter exploded");
		},
	});
	hostile.toolCallId = "h";
	hostile.setExpanded = () => {};
	const ok = read("a");
	ok.settle();
	push(w.host.chatContainer, hostile, ok);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts · 1 lines"]);
});

test("detailed: viewMode detailed renders natively; compact restores the grouping", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	push(w.host.chatContainer, t1, t2);
	w.options.mode = "detailed";
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ read(a)", "  ⎿ result", "", "⏺ read(b)", "  ⎿ result"]);
	w.options.mode = "compact";
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read 2 files (ctrl+o to expand)"]);
});

test("theme: no theme available falls back to native rendering", () => {
	const w = world();
	w.options.brokenTheme = true;
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	push(w.host.chatContainer, t1, t2);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ read(a)", "  ⎿ result", "", "⏺ read(b)", "  ⎿ result"]);
});

test("hint stabilizer: a fast tool switch inside 600ms keeps the previous hint", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	push(w.host.chatContainer, read("a"), bash("b", "make"));
	assert.equal(linesOf(w).map(stripRow)[2], "  ⎿  Bash(make)");
	push(w.host.chatContainer, new FakeTool("grep", "c", { pattern: "p" }));
	w.setNow(1700);
	assert.equal(linesOf(w).map(stripRow)[2], "  ⎿  Bash(make)");
});
