/** cc-chat-compact integration tests: the chatContainer projection over duck-typed
 *  stand-ins that mirror the real pi component shapes (tool-execution.js,
 *  assistant-message.js, custom-entry.js). Covers attach/restore across /reload,
 *  collapse/expand, mouse mapping, mirror meta, error fallback and the red lines. */
import test from "node:test";
import assert from "node:assert/strict";

import { Container, Spacer } from "@earendil-works/pi-tui";

import { CC_TAKEN_OVER, createCcToolResolver } from "../extensions/lib/cc-rows.ts";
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
	result: { content?: unknown; isError?: boolean; durationMs?: number; details?: unknown } | undefined;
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
		if (this.result) lines.push(this.result.isError ? "  ⎿ ERROR" : "  ⎿ result");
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
	entry: { id?: string; customType?: string; data?: unknown } | undefined;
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
	theme: CCTheme;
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
	const options: WorldOptions = { mode: "compact", brokenTheme: false, theme };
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
		theme: () => (options.brokenTheme ? null : options.theme),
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
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 3 files (ctrl+o to expand)"]);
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
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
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

test("compact: an errored tool folds inside a settled group and expands back to its native error card", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const ok = read("a");
	const bad = bash("b", "pnpm test");
	ok.settle();
	bad.settle("boom", true);
	const tail = read("c");
	tail.settle();
	push(w.host.chatContainer, ok, bad, tail);
	const collapsed = linesOf(w).map(stripRow);
	assert.deepEqual(collapsed, ["", "  Read 2 files, ran 1 command (ctrl+o to expand)"]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	const expanded = linesOf(w).map(stripRow);
	assert.ok(expanded.includes("⏺ bash(b)"), JSON.stringify(expanded));
	assert.ok(expanded.includes("  ⎿ ERROR"), JSON.stringify(expanded));
	assert.deepEqual(handleMouse(mouseEvent(1, expanded.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), collapsed);
});

test("compact: an active group containing an errored member breathes red until it settles", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const paint: Array<{ color: string; text: string }> = [];
	w.options.theme = {
		fg: (color, text) => {
			paint.push({ color, text });
			return text;
		},
		bold: (text) => text,
	};
	const bad = read("bad");
	bad.settle("boom", true);
	const running = bash("run", "pnpm test");
	push(w.host.chatContainer, bad, running);
	const on = linesOf(w).map(stripRow);
	assert.ok(on[1]!.startsWith("●"), JSON.stringify(on));
	assert.deepEqual(paint[0], { color: "error", text: "●" });
	paint.length = 0;
	w.setNow(1800);
	const off = linesOf(w).map(stripRow);
	assert.ok(off[1]!.startsWith("  "), JSON.stringify(off));
	assert.deepEqual(paint[0], { color: "error", text: " " });
	running.settle();
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 1 file, ran 1 command (ctrl+o to expand)"]);
});

test("compact: a single errored tool is one red compact row and expands by ctrl+o or click", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const paint: Array<{ color: string; text: string }> = [];
	w.options.theme = {
		fg: (color, text) => {
			paint.push({ color, text });
			return text;
		},
		bold: (text) => text,
	};
	const bad = bash("bad", "pnpm test");
	bad.settle("boom", true);
	push(w.host.chatContainer, bad);
	const collapsed = linesOf(w).map(stripRow);
	assert.equal(collapsed.length, 2, JSON.stringify(collapsed));
	assert.equal(collapsed[1], "⏺ Bash(pnpm test) · 1 lines · failed");
	assert.deepEqual(paint[0], { color: "error", text: "⏺" });
	assert.ok(paint.some((call) => call.color === "error" && call.text.endsWith("· failed")), JSON.stringify(paint));
	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, true);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ bash(bad)", "  ⎿ ERROR"]);
	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, false);
	assert.deepEqual(linesOf(w).map(stripRow), collapsed);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), ["", "▾ Bash(pnpm test) (click to collapse)", "", "⏺ bash(bad)", "  ⎿ ERROR"]);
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


test("compact cache: streaming args invalidate a single row inside the hint window", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tool = new FakeTool("read", "stream", {});
	push(w.host.chatContainer, tool);
	void linesOf(w);
	tool.args = { path: "src/foo.ts" };
	w.setNow(1300);
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "● Read src/foo.ts");
});

test("compact cache: a settling result's newer metric invalidates immediately", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tool = read("metric");
	tool.settle("one");
	push(w.host.chatContainer, tool);
	assert.ok(stripRow(linesOf(w)[1] ?? "").includes("1 lines"));
	tool.result = { content: [{ type: "text", text: "one\ntwo" }], isError: false };
	assert.ok(stripRow(linesOf(w)[1] ?? "").includes("2 lines"), JSON.stringify(linesOf(w)));
});

test("compact cache: replacing the theme instance invalidates painted rows", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tool = read("painted");
	tool.settle();
	push(w.host.chatContainer, tool);
	void linesOf(w);
	w.options.theme = { fg: (_c, s) => s, bold: (s) => `<b>${s}</b>` };
	assert.ok((linesOf(w)[1] ?? "").includes("<b>Read</b>"), JSON.stringify(linesOf(w)));
});

test("compact cache: streaming bash classification refreshes the group summary", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const settled = read("a");
	settled.settle();
	const streaming = bash("b", "");
	push(w.host.chatContainer, settled, streaming);
	assert.ok(stripRow(linesOf(w)[1] ?? "").includes("running 1 command"));
	streaming.args = { command: "rg pattern" };
	w.setNow(1300);
	const summary = stripRow(linesOf(w)[1] ?? "");
	assert.ok(summary.startsWith("● Searching 1 pattern, reading 1 file"), summary);
	assert.ok(!summary.includes("running 1 command"), summary);
});

test("compact: a renderResult-only third-party customization stays standalone", () => {
	type Renderer = { renderResult?: () => { render(width: number): string[] } };
	const resolver = createCcToolResolver<Renderer>({
		decision: () => ({ phase: "active", toolRowsEnabled: true, forced: false }),
		schemaFor: () => undefined,
		onSuspiciousYield: () => {},
	});
	const definition = resolver("custom_party_tool", () => ({ renderResult: () => ({ render: () => ["custom result"] }) }));
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const custom = new FakeTool("custom_party_tool", "party", {}, definition);
	custom.settle();
	const nativeRead = read("a");
	nativeRead.settle();
	push(w.host.chatContainer, custom, nativeRead);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ custom_party_tool(party)", "  ⎿ result", "", "⏺ Read a.ts · 1 lines"]);
});

test("compact: image reads fold with the image metric", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const image = read("img");
	image.isPartial = false;
	image.imageComponents = [];
	image.result = { content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }], isError: false };
	push(w.host.chatContainer, image);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read img.ts · image"]);
});

test("compact: edit, write and image reads fold into one group and expand back to full components", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const edit = new FakeTool("edit", "e", { path: "x.ts" });
	edit.isPartial = false;
	edit.result = { content: [{ type: "text", text: "Updated x.ts" }], isError: false, details: { diff: "--- a/x.ts\n+++ b/x.ts\n-old\n+new\n+next" } };
	const write = new FakeTool("write", "w", { path: "y.ts", content: "one\ntwo\n" });
	write.settle("Successfully wrote to y.ts");
	const image = read("img");
	image.isPartial = false;
	image.result = { content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }], isError: false };
	push(w.host.chatContainer, edit, write, image);
	const collapsed = linesOf(w).map(stripRow);
	assert.deepEqual(collapsed, ["", "  Read 1 file, edited 1 file, wrote 1 file (ctrl+o to expand)"]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"▾ Read 1 file, edited 1 file, wrote 1 file (click to collapse)",
		"",
		"⏺ edit(e)",
		"  ⎿ result",
		"",
		"⏺ write(w)",
		"  ⎿ result",
		"",
		"⏺ read(img)",
		"  ⎿ result",
	]);
	assert.deepEqual(handleMouse(mouseEvent(1, 11)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), collapsed);
});

test("compact: single edit and write rows use diff/content metrics", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const edit = new FakeTool("edit", "e", { path: "x.ts" });
	edit.isPartial = false;
	edit.result = { content: [{ type: "text", text: "Updated x.ts" }], isError: false, details: { diff: "--- a/x.ts\n+++ b/x.ts\n-old\n+new\n+next" } };
	push(w.host.chatContainer, edit);
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Edit x.ts · +2/-1");
	w.children.splice(0, w.children.length);
	const write = new FakeTool("write", "w", { path: "y.ts", content: "one\ntwo\n" });
	write.settle("Successfully wrote to y.ts");
	push(w.host.chatContainer, write);
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Write y.ts · 2 lines");
});

const packedEntry = (label: string, sites: unknown, id = "entry-1"): FakeCustomEntry => {
	const entry = new FakeCustomEntry(label);
	entry.entry = { id, customType: "cc-tui/observation-packed", data: { sites } };
	return entry;
};

test("compact: an observation-packed entry folds as a single row and expands back to the entry", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const packed = packedEntry("packed-full", [{ tool: "bash", id: "obs_a", avoidedTokens: 100 }]);
	push(w.host.chatContainer, packed);
	const collapsed = linesOf(w).map(stripRow);
	assert.deepEqual(collapsed, ["", "⏺ Observation Packed(bash · 100 tokens avoided)"]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), ["", "▾ Observation Packed(bash · 100 tokens avoided) (click to collapse)", "", "packed-full"]);
});

test("compact: observation-packed entries join a tool group; empty sites stay transparent", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const first = read("a");
	first.settle();
	const packed = packedEntry("packed-full", [
		{ tool: "bash", id: "obs_a", avoidedTokens: 1000 },
		{ tool: "read", id: "obs_b", avoidedTokens: 200 },
	]);
	push(w.host.chatContainer, first, packed);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 1 file, packed 1 output (ctrl+o to expand)"]);
	w.children.splice(0, w.children.length);
	const empty = packedEntry("packed-empty", [], "entry-empty");
	push(w.host.chatContainer, empty);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "packed-empty"]);
});

test("compact: obs_recall and session_recall fold through the resolver even when core keeps its detailed renderers", () => {
	type Renderer = { renderShell?: unknown; renderCall?: unknown; renderResult?: unknown; [CC_TAKEN_OVER]?: unknown };
	const resolver = createCcToolResolver<Renderer>({
		decision: () => ({ phase: "active", toolRowsEnabled: true, forced: false }),
		schemaFor: () => undefined,
		onSuspiciousYield: () => {},
	});
	const coreRenderer = (): Renderer => ({ renderCall: () => ({ render: () => ["core call"] }), renderResult: () => ({ render: () => ["core result"] }) });
	const obsDefinition = resolver("obs_recall", coreRenderer);
	const sessionDefinition = resolver("session_recall", coreRenderer);
	assert.equal(obsDefinition?.[CC_TAKEN_OVER], true);
	assert.equal(sessionDefinition?.[CC_TAKEN_OVER], true);
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const obs = new FakeTool("obs_recall", "obs", { id: "obs_abc123", offset: 0 }, obsDefinition);
	obs.settle("body");
	const session = new FakeTool("session_recall", "sess", { query: "compact mode" }, sessionDefinition);
	session.isPartial = false;
	session.result = { content: [{ type: "text", text: "done" }], isError: false, details: { hits: 2 } };
	push(w.host.chatContainer, obs, session);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
});

const mcp = (id: string, toolName: string): FakeTool => new FakeTool(toolName, id, { q: "x" });

test("compact: MCP tools from one server dedupe to the pure server name", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tools = [mcp("m1", "mcp__slack__search"), mcp("m2", "mcp__slack__read_thread"), mcp("m3", "mcp__slack__list_channels")];
	for (const tool of tools) tool.settle();
	push(w.host.chatContainer, ...tools);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Queried slack 3 times (ctrl+o to expand)"]);
});

test("compact: a single MCP row keeps the full server - tool label", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tool = mcp("m1", "mcp__slack__search");
	tool.settle();
	push(w.host.chatContainer, tool);
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ slack - search(q=x) · 1 lines");
});

test("compact: a spacer sandwiched between tools is transparent to grouping", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const first = read("a");
	const second = read("b");
	first.settle();
	second.settle();
	push(w.host.chatContainer, first, new Spacer(1), second);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
});

test("compact: a spacer beside a breaker still renders in order", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const note = new FakeCustomEntry("user");
	const ask = new FakeTool("ask_user_question", "e", { question: "continue?" });
	ask.settle();
	push(w.host.chatContainer, note, new Spacer(1), ask);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "user", "", "", "⏺ ask_user_question(e)", "  ⎿ result"]);
});

test("compact cache: clearing children prunes runningSince before an id is reused", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	w.setNow(1000);
	push(w.host.chatContainer, bash("same", "pnpm test"));
	void linesOf(w);
	w.children.splice(0, w.children.length);
	w.setNow(1500);
	void linesOf(w);
	const settled = read("companion");
	settled.settle();
	push(w.host.chatContainer, settled, bash("same", "pnpm test"));
	w.setNow(2500);
	void linesOf(w);
	w.setNow(3501);
	assert.equal(stripRow(linesOf(w)[2] ?? ""), "  ⎿  Bash(pnpm test)");
});

test("compact cache: clearing children prunes a stabilized group hint", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	w.setNow(1000);
	push(w.host.chatContainer, read("a"), read("b"));
	void linesOf(w);
	w.children.splice(0, w.children.length);
	w.setNow(1100);
	void linesOf(w);
	push(w.host.chatContainer, read("a"), new FakeTool("grep", "g", { pattern: "foo" }));
	w.setNow(1200);
	assert.equal(stripRow(linesOf(w)[2] ?? ""), `  ⎿  Grep("foo")`);
});

test("compact cache: same-count child replacement still prunes a stale runningSince entry", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const x = read("x");
	push(w.host.chatContainer, x, bash("a", "make"));
	linesOf(w);
	w.host.chatContainer.children.splice(1, 1, read("b") as never);
	w.setNow(2000);
	linesOf(w);
	w.host.chatContainer.children.splice(1, 1, bash("a", "make") as never);
	w.setNow(3000);
	linesOf(w);
	w.setNow(4000);
	assert.equal(linesOf(w).map(stripRow)[2], "  ⎿  Bash(make)");
});

test("hint stabilizer: a single active row does not pre-lock the multi-row hint", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	w.setNow(1000);
	push(w.host.chatContainer, read("a"));
	void linesOf(w);
	push(w.host.chatContainer, new FakeTool("grep", "g", { pattern: "foo" }));
	w.setNow(1200);
	assert.equal(stripRow(linesOf(w)[2] ?? ""), `  ⎿  Grep("foo")`);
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
		"  Read 2 files (ctrl+o to expand)",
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

test("mouse: a single collapsed row expands with a clickable collapse header and folds back", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const single = read("a");
	single.settle();
	push(w.host.chatContainer, single);
	const collapsed = linesOf(w).map(stripRow);
	assert.deepEqual(collapsed, ["", "⏺ Read a.ts · 1 lines"]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), ["", "▾ Read a.ts (click to collapse)", "", "⏺ read(a)", "  ⎿ result"]);
	assert.deepEqual(handleMouse(mouseEvent(1, 5)), { handled: true });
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
	const expanded = linesOf(w);
	assert.equal(stripRow(expanded[1] ?? ""), "▾ Read a.ts (click to collapse)");
	handleMouse(mouseEvent(3, expanded.length));
	const child = w.children[0] as unknown as FakeTool;
	const forwarded = child.lastMouse as { y: number; height: number };
	assert.equal(forwarded.y, 1);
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
	assert.deepEqual(open, ["", "⏺ read(a)", "  ⎿ result", "", "⏺ read(b)", "  ⎿ result"]);
	assert.ok(!open.some((line) => line.includes("(click to collapse)")));
	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, false);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
});

// ── mirror entries ───────────────────────────────────────────────────────

const metaTool = (label: string, meta: () => unknown): FakeCustomEntry => {
	const entry = new FakeCustomEntry(label);
	entry.customComponent = { render: () => [label] };
	attachMirrorMeta(entry.customComponent!, meta as never);
	return entry;
};

test("mirror: a single meta tool expands through its collapse header and folds back", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const entry = metaTool("native-read", () => ({
		kind: "tool",
		toolCallId: "ma",
		toolName: "read",
		args: { path: "a.ts" },
		isPartial: false,
		isError: false,
		result: undefined,
		hasImage: false,
		expanded: false,
	}));
	push(w.host.chatContainer, entry);
	const collapsed = linesOf(w).map(stripRow);
	assert.deepEqual(collapsed, ["", "⏺ Read a.ts"]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.deepEqual(handleMouse(mouseEvent(1, collapsed.length)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), ["", "▾ Read a.ts (click to collapse)", "", "native-read", "native-read"]);
	assert.deepEqual(handleMouse(mouseEvent(1, 5)), { handled: true });
	assert.deepEqual(linesOf(w).map(stripRow), collapsed);
});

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
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Searched 1 pattern, read 1 file (ctrl+o to expand)"]);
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
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
});

test("detailed: mirror entries also fall back to their native rows", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const first = metaTool("mirror-a", () => ({ kind: "tool", toolCallId: "ma", toolName: "read", args: { path: "a.ts" }, isPartial: false, isError: false, result: undefined, hasImage: false, expanded: false }));
	const second = metaTool("mirror-b", () => ({ kind: "tool", toolCallId: "mb", toolName: "read", args: { path: "b.ts" }, isPartial: false, isError: false, result: undefined, hasImage: false, expanded: false }));
	push(w.host.chatContainer, first, second);
	w.options.mode = "detailed";
	assert.deepEqual(linesOf(w).map(stripRow), ["", "mirror-a", "mirror-a", "", "mirror-b", "mirror-b"]);
	w.options.mode = "compact";
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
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

// ── Layer 1 & Layer 2 cache invalidation & steady-state complexity ──────

test("cache invalidation: ToolExecutionLike in-place mutations refresh output", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const tool = new FakeTool("read", "t1", { path: "a.ts" });
	push(w.host.chatContainer, tool);
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "● Read a.ts");

	tool.args = { path: "b.ts" };
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "● Read b.ts");

	const content = [{ type: "text", text: "line1" }];
	tool.result = { content, isError: false };
	tool.isPartial = false;
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Read b.ts · 1 lines");

	content.push({ type: "text", text: "line2\nline3" });
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Read b.ts · 3 lines");

	tool.result.isError = true;
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Read b.ts · 3 lines · failed");

	tool.hideComponent = true;
	assert.deepEqual(linesOf(w).map(stripRow), []);

	tool.hideComponent = false;
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Read b.ts · 3 lines · failed");
});

test("cache invalidation: AssistantLike hideThinkingBlock toggle via setHiddenThinkingLabel invalidates frozen prefix", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	t1.settle();
	const think = thinkingA();
	think.lastMessage.stopReason = "toolUse";
	const t2 = read("b");
	t2.settle();
	const done = textA("final answer");
	done.lastMessage.stopReason = "stop";
	push(w.host.chatContainer, t1, think, t2, done);
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"  Read 2 files (ctrl+o to expand)",
		"",
		"✻ Thinking…",
		"final answer",
		"stop: stop",
	]);

	think.hideThinkingBlock = false;
	done.hideThinkingBlock = false;
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host, "shown");
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"⏺ Read a.ts · 1 lines",
		"",
		"thinking: hmm",
		"stop: toolUse",
		"",
		"⏺ Read b.ts · 1 lines",
		"",
		"thinking: hmm",
		"final answer",
		"stop: stop",
	]);
});

test("cache invalidation: clicking a historical assistant to toggle thinkingVisibilityOverrides invalidates frozen prefix", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	t1.settle();
	const visible = textA("middle");
	visible.lastMessage.stopReason = "stop";
	visible.handleMouse = () => {
		visible.thinkingVisibilityOverrides.set(0, false);
		return { handled: true };
	};
	const done = textA("end");
	done.lastMessage.stopReason = "stop";
	push(w.host.chatContainer, t1, visible, done);
	const before = linesOf(w).map(stripRow);
	assert.deepEqual(before, [
		"",
		"⏺ Read a.ts · 1 lines",
		"",
		"✻ Thinking…",
		"middle",
		"stop: stop",
		"",
		"✻ Thinking…",
		"end",
		"stop: stop",
	]);
	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.equal((handleMouse(mouseEvent(3, before.length)) as { handled: boolean }).handled, true);
	const after = linesOf(w).map(stripRow);
	assert.equal(after[3], "thinking: hmm");
});

test("cache invalidation: streaming text appended and mutated in place on AssistantLike", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	t1.settle();
	const stream = new FakeAssistant({ role: "assistant", content: [{ type: "thinking", thinking: "plan" }] });
	push(w.host.chatContainer, t1, stream);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts · 1 lines", "", "✻ Thinking…"]);

	stream.lastMessage.content.push({ type: "text", text: "Hel" });
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts · 1 lines", "", "✻ Thinking…", "Hel"]);

	stream.lastMessage.content[1]!.text = "Hello world";
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts · 1 lines", "", "✻ Thinking…", "Hello world"]);
});

test("cache invalidation: mirror metadata updates (expanded, isPartial, isError)", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	let toolMeta = {
		kind: "tool" as const,
		toolCallId: "m1",
		toolName: "read",
		args: { path: "m.ts" },
		isPartial: true,
		isError: false,
		result: undefined as { content: unknown; isError: boolean } | undefined,
		hasImage: false,
		expanded: false,
	};
	let thinkExpanded = false;
	const t = metaTool("mirror-read", () => toolMeta);
	const th = metaTool("mirror-think", () => ({ kind: "thinking", expanded: thinkExpanded }));
	const t2 = metaTool("mirror-read-2", () => ({
		kind: "tool",
		toolCallId: "m2",
		toolName: "read",
		args: { path: "n.ts" },
		isPartial: false,
		isError: false,
		result: { content: "ok", isError: false },
		hasImage: false,
		expanded: false,
	}));
	push(w.host.chatContainer, t, th, t2);
	assert.ok(stripRow(linesOf(w)[1] ?? "").startsWith("● Reading 2 files…"));

	toolMeta = { ...toolMeta, isPartial: false, result: { content: "ok", isError: false } };
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);

	thinkExpanded = true;
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"⏺ Read m.ts",
		"",
		"mirror-think",
		"mirror-think",
		"",
		"⏺ Read n.ts",
	]);

	toolMeta = { ...toolMeta, isError: true };
	assert.equal(stripRow(linesOf(w)[1] ?? ""), "⏺ Read m.ts · failed");

	thinkExpanded = false;
	assert.deepEqual(linesOf(w).map(stripRow), ["", "  Read 2 files (ctrl+o to expand)"]);
});

test("cache invalidation: width, theme, ctrl+o, prefix group click, replacement and truncation", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	const t1 = read("a");
	const t2 = read("b");
	t1.settle();
	t2.settle();
	const done = textA("summary");
	done.lastMessage.stopReason = "stop";
	const tail = read("c");
	tail.settle();
	push(w.host.chatContainer, t1, t2, done, tail);
	const wide = linesOf(w, 100).map(stripRow);
	assert.equal(wide[1], "  Read 2 files (ctrl+o to expand)");

	const narrow = linesOf(w, 18).map(stripRow);
	assert.ok(narrow[1]!.includes("…"), JSON.stringify(narrow));

	w.options.theme = { fg: (_c, s) => s, bold: (s) => `<b>${s}</b>` };
	const themed = linesOf(w, 100);
	assert.ok((themed[7] ?? "").includes("<b>Read</b>"), JSON.stringify(themed));

	const handleMouse = (w.host.chatContainer as unknown as { handleMouse(e: unknown): unknown }).handleMouse.bind(w.host.chatContainer);
	assert.equal((handleMouse(mouseEvent(1, themed.length)) as { handled: boolean }).handled, true);
	assert.ok(linesOf(w, 100).map(stripRow).includes("▾ Read 2 files (click to collapse)"));

	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, true);
	assert.ok(!linesOf(w, 100).map(stripRow).some((l) => l.includes("click to collapse")));
	(w.hostProto.setToolsExpanded as (expanded: boolean) => void).call(w.host, false);
	assert.equal(linesOf(w, 100).map(stripRow)[1], "  Read 2 files (ctrl+o to expand)");

	const replacement = [read("x"), done, tail];
	(replacement[0] as FakeTool).settle();
	w.children.splice(0, w.children.length, ...(replacement as never[]));
	assert.equal(stripRow(linesOf(w, 100)[1] ?? ""), "⏺ <b>Read</b> x.ts · 1 lines");

	const alt = [read("y"), done, tail];
	(alt[0] as FakeTool).settle();
	(w.host.chatContainer as { children: unknown[] }).children = alt;
	assert.equal(stripRow(linesOf(w, 100)[1] ?? ""), "⏺ <b>Read</b> y.ts · 1 lines");

	w.host.chatContainer.clear();
	assert.deepEqual(linesOf(w, 100), []);
});

test("parity: cached projection matches uncached reference projection line-for-line across mutations", () => {
	const cached = world();
	const ref = world();
	(cached.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(cached.host);
	(ref.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(ref.host);

	const check = (label: string, width = 100) => {
		ref.setNow(clock);
		ref.options.theme = cached.options.theme;
		ref.host.toolOutputExpanded = cached.host.toolOutputExpanded;
		(ref.host.chatContainer as { children: unknown[] }).children = [...cached.host.chatContainer.children];
		(ref.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(ref.host);
		assert.deepEqual(linesOf(cached, width), linesOf(ref, width), label);
	};

	const altTheme: CCTheme = { fg: (c, s) => `<${c}>${s}</>`, bold: (s) => `*${s}*` };
	let seed = 42;
	const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

	const activeTools: FakeTool[] = [];
	const assistants: FakeAssistant[] = [];
	for (let step = 0; step < 60; step++) {
		const r = rnd();
		if (r < 0.35) {
			const kind = step % 4;
			const tool =
				kind === 0
					? read(`r${step}`)
					: kind === 1
						? bash(`b${step}`, step % 8 === 0 ? "rg foo" : "pnpm test")
						: kind === 2
							? new FakeTool("mcp__slack__search", `m${step}`, { q: `q${step}` })
							: new FakeTool("edit", `e${step}`, { path: `f${step}.ts` });
			push(cached.host.chatContainer, tool);
			activeTools.push(tool);
		} else if (r < 0.5 && activeTools.length > 0) {
			const tool = activeTools.shift()!;
			if (tool.toolName === "edit") {
				tool.isPartial = false;
				tool.result = { content: [{ type: "text", text: "ok" }], details: { diff: "-a\n+b\n+c" }, isError: step % 5 === 0 };
			} else {
				tool.settle("line1\nline2", step % 7 === 0);
			}
		} else if (r < 0.65) {
			const a = step % 2 === 0 ? thinkingA() : textA(`msg ${step}`);
			a.lastMessage.stopReason = step % 2 === 0 ? "toolUse" : "stop";
			assistants.push(a);
			push(cached.host.chatContainer, a);
		} else if (r < 0.75) {
			push(cached.host.chatContainer, new Spacer(1));
		} else if (r < 0.82) {
			push(cached.host.chatContainer, packedEntry(`pack-${step}`, [{ tool: "bash", id: `obs_${step}`, avoidedTokens: 50 + step }], `pe-${step}`));
		} else if (r < 0.88 && assistants.length > 0) {
			const a = assistants[Math.floor(rnd() * assistants.length)]!;
			a.hideThinkingBlock = !a.hideThinkingBlock;
			(cached.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(cached.host, `t${step}`);
		} else if (r < 0.94 && activeTools.length > 0) {
			const t = activeTools[0]!;
			t.args = t.toolName === "bash" ? { command: `cat file${step}.ts` } : { path: `updated${step}.ts` };
		} else if (r < 0.97) {
			cached.options.theme = cached.options.theme === theme ? altTheme : theme;
		} else {
			cached.setNow(clock + 600);
		}
		const width = step % 5 === 0 ? 48 : 100;
		check(`step ${step}`, width);
	}

	(cached.hostProto.setToolsExpanded as (expanded: boolean) => void).call(cached.host, true);
	check("ctrl+o true");
	(cached.hostProto.setToolsExpanded as (expanded: boolean) => void).call(cached.host, false);
	check("ctrl+o false");
	cached.host.chatContainer.children.splice(0, 10);
	check("truncate leading 10");
});

test("complexity: 2000 settled tools + 1 active streaming tool never recompute prefix children", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	let metricReads = 0;
	let assistantReads = 0;
	let prefixRenders = 0;
	let prefixToolNameReads = 0;

	const makeInstrumentedTool = (id: string): FakeTool => {
		const tool = new FakeTool("read", id, { path: `${id}.ts` });
		let name = "read";
		const content = [{ type: "text", text: "line1\nline2" }];
		const resultObj = { isError: false, durationMs: 5 } as { content?: unknown; isError?: boolean; durationMs?: number };
		Object.defineProperty(resultObj, "content", {
			enumerable: true,
			get() {
				metricReads++;
				return content;
			},
		});
		Object.defineProperty(tool, "toolName", {
			enumerable: true,
			get() {
				prefixToolNameReads++;
				return name;
			},
			set(v: string) {
				name = v;
			},
		});
		tool.result = resultObj;
		tool.isPartial = false;
		tool.render = () => {
			prefixRenders++;
			return ["", `⏺ read(${id})`];
		};
		return tool;
	};

	const makeInstrumentedAssistant = (text: string): FakeAssistant => {
		const a = textA(text);
		a.lastMessage.stopReason = "stop";
		const blocks = a.lastMessage.content;
		Object.defineProperty(a.lastMessage, "content", {
			enumerable: true,
			get() {
				assistantReads++;
				return blocks;
			},
		});
		a.render = () => {
			prefixRenders++;
			return ["", text];
		};
		return a;
	};

	for (let i = 0; i < 2000; i++) {
		push(w.host.chatContainer, makeInstrumentedTool(`p${i}`));
		if (i % 10 === 9) push(w.host.chatContainer, makeInstrumentedAssistant(`turn-${i}`));
	}
	const streaming = bash("live", "pnpm test");
	push(w.host.chatContainer, streaming);

	void linesOf(w);
	metricReads = 0;
	assistantReads = 0;
	prefixRenders = 0;
	prefixToolNameReads = 0;

	for (let tick = 1; tick <= 10; tick++) {
		w.setNow(1200 + tick * 300);
		streaming.args = { command: `pnpm test --shard=${tick}` };
		void linesOf(w);
	}

	assert.equal(metricReads, 0, "settled prefix tool result.content must not be scanned during streaming");
	assert.equal(assistantReads, 0, "settled prefix assistant content must not be scanned during streaming");
	assert.equal(prefixRenders, 0, "settled prefix children must not re-render during streaming");
	assert.equal(prefixToolNameReads, 0, "frozen prefix tools must not even be visited during streaming");
});

test("complexity: single group of 2000 settled tools + 1 active streaming tool never rescans settled metrics", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	let metricTextReads = 0;
	let prefixRenders = 0;

	for (let i = 0; i < 2000; i++) {
		const tool = new FakeTool("read", `g${i}`, { path: `g${i}.ts` });
		const block: { type: string; text?: string } = { type: "text" };
		Object.defineProperty(block, "text", {
			enumerable: true,
			get() {
				metricTextReads++;
				return "alpha\nbeta";
			},
		});
		tool.result = { content: [block], isError: false, durationMs: 1 };
		tool.isPartial = false;
		tool.render = () => {
			prefixRenders++;
			return [""];
		};
		push(w.host.chatContainer, tool);
	}
	const streaming = bash("live-single", "make");
	push(w.host.chatContainer, streaming);

	void linesOf(w);
	assert.ok(metricTextReads >= 2000, "sanity check: initial pass scans settled tool metric text");
	metricTextReads = 0;
	prefixRenders = 0;

	for (let tick = 1; tick <= 5; tick++) {
		w.setNow(1200 + tick * 600);
		streaming.args = { command: `make target-${tick}` };
		void linesOf(w);
	}

	assert.equal(metricTextReads, 0, "settled tool metric text must not be re-scanned on cache hit");
	assert.equal(prefixRenders, 0, "collapsed settled tools must not render");
});

test("cache invalidation: mirror thinking toggle without setHiddenThinkingLabel invalidates frozen prefix", () => {
	const w = world();
	(w.hostProto.setHiddenThinkingLabel as (label?: string) => void).call(w.host);
	let thinkingExpanded = false;
	const think = metaTool("mirror-think-body", () => ({ kind: "thinking", expanded: thinkingExpanded }));
	const tool = metaTool("mirror-read", () => ({
		kind: "tool",
		toolCallId: "mt1",
		toolName: "read",
		args: { path: "a.ts" },
		isPartial: false,
		isError: false,
		result: undefined,
		hasImage: false,
		expanded: false,
	}));
	const done = new FakeCustomEntry("turn-done");
	push(w.host.chatContainer, think, tool, done);

	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts", "", "turn-done"]);
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts", "", "turn-done"]);

	thinkingExpanded = true;
	assert.deepEqual(linesOf(w).map(stripRow), [
		"",
		"mirror-think-body",
		"mirror-think-body",
		"",
		"⏺ Read a.ts",
		"",
		"turn-done",
	]);

	thinkingExpanded = false;
	assert.deepEqual(linesOf(w).map(stripRow), ["", "⏺ Read a.ts", "", "turn-done"]);
});
