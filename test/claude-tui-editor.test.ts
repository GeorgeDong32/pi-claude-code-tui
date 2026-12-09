/**
 * Editor blink-timer lifecycle tests (spec §8.1).
 *
 * The blink interval must be owned by the editor instance: released
 * idempotently before replacement and on disable/shutdown, unref'd so it
 * never holds the event loop, silent while unfocused, and permanently
 * parked after release. These tests patch the timer globals to observe
 * handle counts directly.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { CodexStyleEditor } from "../extensions/lib/claude-tui-editor.ts";

interface TrackedHandle {
	id: ReturnType<typeof setInterval>;
	unrefed: boolean;
}

const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;

function withTrackedTimers(run: (liveCount: () => number, handles: () => TrackedHandle[]) => void): void {
	const handles: TrackedHandle[] = [];
	globalThis.setInterval = ((handler: () => void, ms?: number, ...rest: unknown[]) => {
		const handle = originalSetInterval(handler, ms, ...(rest as [])) as ReturnType<typeof setInterval>;
		const tracked: TrackedHandle = { id: handle, unrefed: false };
		const realUnref = (handle as unknown as { unref?: () => void }).unref?.bind(handle);
		(handle as unknown as { unref?: () => void }).unref = () => {
			tracked.unrefed = true;
			realUnref?.();
		};
		handles.push(tracked);
		return handle;
	}) as typeof setInterval;
	globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
		const index = handles.findIndex((candidate) => candidate.id === id);
		if (index >= 0) handles.splice(index, 1);
		return originalClearInterval(id);
	}) as typeof clearInterval;
	try {
		run(() => handles.length, () => [...handles]);
	} finally {
		globalThis.setInterval = originalSetInterval;
		globalThis.clearInterval = originalClearInterval;
	}
}

function makeEditor(renderCount: { count: number }): CodexStyleEditor {
	const tui = {
		requestRender: () => { renderCount.count += 1; },
		terminal: { rows: 40, columns: 100 },
	};
	const theme = { borderColor: (border: string) => border, selectList: {} } as never;
	const keybindings = {} as never;
	return new CodexStyleEditor(tui as never, theme, keybindings, () => "\u001b[38;2;215;215;215m");
}

test("editor blink timer: at most one live timer, unref'd, released to zero", () => {
	withTrackedTimers((liveCount, handles) => {
		const renderCount = { count: 0 };
		const editor = makeEditor(renderCount);
		editor.focused = true;
		editor.render(80);
		editor.render(80);
		editor.render(80);
		assert.equal(liveCount(), 1, "repeated renders must not stack blink timers");
		assert.ok(handles()[0]?.unrefed, "the blink timer must be unref'd");

		editor.release();
		assert.equal(liveCount(), 0, "release clears the timer");

		// Renders after release must not resurrect the timer (a stale
		// instance can never touch an old TUI again).
		editor.render(80);
		assert.equal(liveCount(), 0);
	});
});

test("editor blink timer: 20 replace cycles leak nothing", () => {
	withTrackedTimers((liveCount) => {
		for (let cycle = 0; cycle < 20; cycle++) {
			const renderCount = { count: 0 };
			const editor = makeEditor(renderCount);
			editor.focused = true;
			editor.render(80);
			assert.equal(liveCount(), 1, `cycle ${cycle}: exactly one timer while live`);
			editor.release(); // what the entry does before replacing
		}
		assert.equal(liveCount(), 0, "20 enable/disable/reload cycles must end at zero timers");
	});
});

test("editor blink timer: release is idempotent", () => {
	withTrackedTimers((liveCount) => {
		const renderCount = { count: 0 };
		const editor = makeEditor(renderCount);
		editor.focused = true;
		editor.render(80);
		editor.release();
		editor.release();
		editor.release();
		assert.equal(liveCount(), 0);
	});
});

test("editor blink timer: follows focus — none while unfocused, one while focused, none after a blur", () => {
	withTrackedTimers((liveCount, handles) => {
		const editor = makeEditor({ count: 0 });
		editor.render(80);
		assert.equal(liveCount(), 0, "an unfocused editor holds no blink timer: nothing wakes for it");
		editor.focused = true;
		editor.render(80);
		editor.render(80);
		assert.equal(liveCount(), 1, "focus starts exactly one timer");
		assert.ok(handles()[0]?.unrefed);
		editor.focused = false;
		editor.render(80);
		assert.equal(liveCount(), 0, "the first frame after a blur stops it");
		editor.focused = true;
		editor.render(80);
		assert.equal(liveCount(), 1, "the first frame after a refocus restarts it");
		editor.release();
		assert.equal(liveCount(), 0);
	});
});

// ── restyleEditorCursor: dual wire forms (pi-tui 1.1 reverse / 1.2 fake) ──

import { CURSOR_MARKER } from "@earendil-works/pi-tui";
import { restyleEditorCursor } from "../extensions/lib/claude-tui-editor.ts";

const FAKE_START = "\x1b_pi:fc\x07";
const FAKE_END = "\x1b_pi:/fc\x07";
const BAR = "\x1b[48;2;1;2;3m▏\x1b[39m\x1b[49m"; // stand-in accent bar
const REVERSED = (ch: string) => `\x1b[7m${ch}\x1b[0m`;

test("cursor restyle 1.2: focused fake-cursor pair → accent bar; blink-off → plain char", () => {
	const line = `prompt ${CURSOR_MARKER}${FAKE_START}x${FAKE_END} tail`;
	assert.equal(restyleEditorCursor(line, BAR, true), `prompt ${CURSOR_MARKER}${BAR} tail`);
	assert.equal(restyleEditorCursor(line, BAR, false), `prompt ${CURSOR_MARKER}x tail`);
});

test("cursor restyle 1.2: END lost to truncation → cell runs to EOL (pi's own resolver pattern)", () => {
	const line = `prompt ${CURSOR_MARKER}${FAKE_START}x`;
	assert.equal(restyleEditorCursor(line, BAR, true), `prompt ${CURSOR_MARKER}${BAR}`);
	assert.equal(restyleEditorCursor(line, BAR, false), `prompt ${CURSOR_MARKER}x`);
});

test("cursor restyle 1.2: unfocused fake pair (no marker) is still restyled", () => {
	const line = `out ${FAKE_START}y${FAKE_END}`;
	assert.equal(restyleEditorCursor(line, BAR, true), `out ${BAR}`);
});

test("cursor restyle 1.1: reverse span after marker / unfocused first span (behavior unchanged)", () => {
	const focused = `prompt ${CURSOR_MARKER}${REVERSED("x")} tail`;
	assert.equal(restyleEditorCursor(focused, BAR, true), `prompt ${CURSOR_MARKER}${BAR} tail`);
	assert.equal(restyleEditorCursor(focused, BAR, false), `prompt ${CURSOR_MARKER}x tail`);
	assert.equal(restyleEditorCursor(`pre ${REVERSED("y")} tail`, BAR, true), `pre ${BAR} tail`);
});

test("cursor restyle: unfocused line without marker keeps the first-reverse-span semantics (1.1)", () => {
	// Documented pre-existing behavior: an unfocused editor's first short
	// reverse span IS the cursor and gets the bar.
	assert.equal(restyleEditorCursor(`text ${REVERSED("y")} more`, BAR, true), `text ${BAR} more`);
});

test("cursor restyle 1.2 adversarial: fake inner bearing ESC is preserved verbatim on blink-off", () => {
	const inner = "\x1b[1mx\x1b[0m";
	const line = `${CURSOR_MARKER}${FAKE_START}${inner}${FAKE_END} tail`;
	assert.equal(restyleEditorCursor(line, BAR, false), `${CURSOR_MARKER}${inner} tail`);
	// showCursor replaces the WHOLE cell (inner included) with the bar.
	assert.equal(restyleEditorCursor(line, BAR, true), `${CURSOR_MARKER}${BAR} tail`);
});

test("cursor restyle 1.2 adversarial: only the FIRST fake pair is the cursor; later pairs untouched", () => {
	const second = `${FAKE_START}z${FAKE_END}`;
	const line = `${CURSOR_MARKER}${FAKE_START}x${FAKE_END} mid ${second}`;
	assert.equal(restyleEditorCursor(line, BAR, true), `${CURSOR_MARKER}${BAR} mid ${second}`);
	assert.equal(restyleEditorCursor(line, BAR, false), `${CURSOR_MARKER}x mid ${second}`);
});

test("cursor restyle 1.2: unfocused blink-off phase restores the plain character", () => {
	assert.equal(restyleEditorCursor(`out ${FAKE_START}y${FAKE_END}`, BAR, false), "out y");
});

// ── Wire-format canary: the REAL pi-tui editor emits what the sniffer expects ──
// The tests above hand-build the APC pair, so they stay green even if pi-tui
// changes its cursor wire format and the restyle silently stops engaging.
// These drive the real package: (1) the official renderFakeCursor builder
// output must match our locally mirrored marker bytes, (2) a real focused
// Editor must actually emit CURSOR_MARKER + the fake-cursor pair, and (3)
// the full CodexStyleEditor stack must land the accent bar on that real
// output with no APC bytes leaking through.
import { Editor, renderFakeCursor } from "@earendil-works/pi-tui";
// CURSOR_MARKER / restyleEditorCursor / CodexStyleEditor are imported above.

const fakeCellOf = (ch: string): { start: string; end: string } => {
	const wire = renderFakeCursor(ch);
	const split = wire.indexOf(ch);
	return { start: wire.slice(0, split), end: wire.slice(split + ch.length) };
};

test("wire canary: renderFakeCursor (public builder) matches the mirrored APC bytes", () => {
	const { start, end } = fakeCellOf("x");
	assert.equal(start, FAKE_START, "pi-tui's official fake-cursor open marker");
	assert.equal(end, FAKE_END, "pi-tui's official fake-cursor close marker");
});

test("wire canary: a real focused Editor emits CURSOR_MARKER + the APC pair", () => {
	const tui = { requestRender: () => {}, terminal: { rows: 40, columns: 100 } } as never;
	const editor = new Editor(tui, { borderColor: (b: string) => b, selectList: {} as never }, {} as never);
	editor.handleInput("abc");
	editor.focused = true;
	const lines = editor.render(80);
	const hit = lines.find((l) => l.includes(FAKE_START));
	assert.ok(hit, "focused editor output must carry the fake-cursor APC pair");
	assert.ok(hit!.includes(`${CURSOR_MARKER}${FAKE_START}`), "the pair sits right after the cursor marker");
	// Our sniffer, applied to this REAL line, engages both blink phases.
	const before = hit!.slice(0, hit!.indexOf(FAKE_START));
	assert.ok(restyleEditorCursor(hit!, BAR, true).startsWith(before + BAR), "show: the bar takes the cursor cell");
	assert.ok(!restyleEditorCursor(hit!, BAR, false).includes(FAKE_START), "blink-off resolves the cell");
});

test("wire canary: end-to-end CodexStyleEditor restyles the real focused cursor into the bar", () => {
	const tui = { requestRender: () => {}, terminal: { rows: 40, columns: 100 } } as never;
	const keybindings = { matches: () => false } as never; // CustomEditor paste binding check
	const editor = new CodexStyleEditor(tui, { borderColor: (b: string) => b, selectList: {} } as never, keybindings, () => BAR);
	editor.handleInput("hello");
	editor.focused = true;
	try {
		const lines = editor.render(80);
		assert.ok(lines.some((l) => l.includes(BAR)), "accent bar engaged on real pi-tui output");
		assert.ok(!lines.some((l) => l.includes(FAKE_START)), "no APC bytes leak into the terminal");
	} finally {
		editor.release();
	}
});

// ── Right edge: pi copies its own editor padding (0 by default) onto a custom editor when it
// mounts it, applies settings, or changes /settings (InteractiveMode.setCustomEditorComponent,
// applyRuntimeSettings). With that padding the frame lost the last cell of every full row. ──

import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { findBottomBorderIndex, stripAnsi } from "../extensions/lib/claude-tui-editor.ts";

const identity = (text: string) => text;
const editorTheme = {
	borderColor: identity,
	selectList: { selectedPrefix: identity, selectedText: identity, description: identity, scrollInfo: identity, noMatch: identity },
} as never;

function makeTextEditor(): CodexStyleEditor {
	const tui = { requestRender: () => {}, terminal: { rows: 40, columns: 100 } };
	return new CodexStyleEditor(tui as never, editorTheme, { matches: () => false } as never, () => BAR);
}

// What the user typed, read back off a frame without a menu: borders dropped, gutter and ANSI
// stripped, rows joined. The cursor sits at the end of the text here and shows as the bar.
function textOfFrame(lines: string[]): string {
	return lines
		.slice(1, findBottomBorderIndex(lines))
		.map((row) => stripAnsi(row).replace(/^(❯ |  )/, "").trimEnd().replace(/▏$/, ""))
		.join("");
}

function click(x: number, y: number, width: number, height: number): TuiMouseEvent {
	return { type: "click", button: "left", x, y, screenX: x, screenY: y, width, height, shift: false, alt: false, ctrl: false } as TuiMouseEvent;
}

test("right edge: no character is lost when pi resets the padding to its own 0", () => {
	const input = "0123456789".repeat(12);
	for (const width of [40, 80]) {
		const editor = makeTextEditor();
		editor.focused = false;
		editor.setPaddingX(0);
		editor.setText(input);
		const lines = editor.render(width);
		assert.equal(textOfFrame(lines), input, `width ${width}: every character survives the wrap`);
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `width ${width}: no row is wider than the frame`);
		editor.release();
	}
});

test("right edge: double-width characters are not lost at odd or even widths", () => {
	const input = "测试字符宽度换行".repeat(10);
	for (const width of [39, 40]) {
		const editor = makeTextEditor();
		editor.focused = false;
		editor.setPaddingX(0);
		editor.setText(input);
		const lines = editor.render(width);
		assert.equal(textOfFrame(lines), input, `width ${width}: every character survives the wrap`);
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `width ${width}: no row is wider than the frame`);
		editor.release();
	}
});

test("right edge: leading spaces the user typed are kept", () => {
	const editor = makeTextEditor();
	editor.focused = false;
	editor.setPaddingX(0);
	editor.setText("   indented");
	assert.ok(stripAnsi(editor.render(40)[1]!).startsWith("❯    indented"), "the gutter, then all three spaces");
	editor.release();
});

test("right edge: a full row keeps its last character and the cursor at its end", () => {
	const width = 40;
	for (const synced of [false, true]) {
		for (const length of [width - 3, width - 2, width - 1]) {
			const editor = makeTextEditor();
			if (synced) editor.setPaddingX(0);
			editor.setText("a".repeat(length));
			editor.focused = true;
			const lines = editor.render(width);
			assert.equal(textOfFrame(lines).length, length, `${length} chars, padding synced ${synced}: all on the frame`);
			assert.ok(lines.some((row) => row.includes(BAR)), `${length} chars, padding synced ${synced}: the cursor bar is on the frame`);
			for (const line of lines) assert.ok(visibleWidth(line) <= width);
			editor.release();
		}
	}
});

test("right edge: borders span the full width, scrolled or not", () => {
	const width = 40;
	for (const cursorAt of ["first", "last"]) {
		const editor = makeTextEditor();
		editor.focused = false;
		editor.setPaddingX(0);
		editor.setText(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"));
		for (let i = 0; i < 29; i++) editor.handleInput(cursorAt === "last" ? "\x1b[B" : "\x1b[A");
		const lines = editor.render(width);
		const bottom = findBottomBorderIndex(lines);
		assert.equal(visibleWidth(lines[0]!), width, "top border");
		assert.equal(visibleWidth(lines[bottom]!), width, "bottom border");
		const indicator = cursorAt === "last" ? "↑ 18 more" : "↓ 18 more";
		assert.ok(lines.some((line) => stripAnsi(line).includes(indicator)), `${indicator} is on the frame (${cursorAt}): ${lines.map((l) => stripAnsi(l).trimEnd()).join(" | ")}`);
		editor.release();
	}
});

test("right edge: a border too narrow for its count never reports another one", () => {
	for (const width of [12, 13]) {
		const editor = makeTextEditor();
		editor.focused = false;
		editor.setPaddingX(0);
		editor.setText(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"));
		for (let i = 0; i < 29; i++) editor.handleInput("\x1b[B");
		const lines = editor.render(width);
		const top = stripAnsi(lines[0]!);
		assert.equal(visibleWidth(lines[0]!), width);
		assert.ok(!top.includes("↑ 1 more"), `width ${width}: a count cut by the narrow layout is not passed off as whole (${JSON.stringify(top)})`);
		editor.release();
	}
});

test("right edge: whatever padding pi copies over, nothing is lost", () => {
	const input = "0123456789".repeat(12);
	for (const padding of [0, 1, 3]) {
		const editor = makeTextEditor();
		editor.focused = false;
		editor.setPaddingX(padding);
		editor.setText(input);
		const lines = editor.render(40);
		assert.equal(textOfFrame(lines), input, `padding ${padding}`);
		assert.equal(editor.getPaddingX(), 0, `padding ${padding}: the gutter is the only indentation`);
		editor.release();
	}
});

test("mouse: a click k columns past the gutter lands on column k", () => {
	const editor = makeTextEditor();
	editor.focused = false;
	editor.setPaddingX(0);
	editor.setText("hello world");
	const lines = editor.render(40);
	editor.handleMouse(click(2 + 6, 1, 40, lines.length));
	assert.deepEqual(editor.getCursor(), { line: 0, col: 6 });
	editor.release();
});

test("mouse: with the menu open above the box, a click on the text is a click on the text", async () => {
	const editor = makeTextEditor();
	editor.setPaddingX(0);
	editor.setAutocompleteProvider({
		triggerCharacters: ["/"],
		getSuggestions: async () => ({ items: [{ value: "/alpha", label: "alpha" }, { value: "/beta", label: "beta" }, { value: "/gamma", label: "gamma" }], prefix: "/a" }),
		applyCompletion: (_lines, _cursorLine, _cursorCol, item) => ({ lines: [item.value], cursorLine: 0, cursorCol: item.value.length }),
	});
	editor.focused = false;
	editor.handleInput("/a");
	await new Promise((resolve) => setTimeout(resolve, 400));
	const lines = editor.render(40);
	const textRow = lines.findIndex((line) => stripAnsi(line).includes("❯ /a"));
	assert.ok(textRow > 0, "the menu sits above the box");
	editor.handleMouse(click(3, textRow, 40, lines.length));
	assert.equal(editor.getText(), "/a", "no completion is applied by a click on the text row");
	assert.deepEqual(editor.getCursor(), { line: 0, col: 1 });

	const itemRow = lines.findIndex((line) => stripAnsi(line).includes("beta"));
	assert.ok(itemRow >= 0 && itemRow < textRow, "the beta item is a menu row");
	editor.handleMouse(click(4, itemRow, 40, lines.length));
	assert.equal(editor.getText(), "/beta", "a click on a menu row applies that item");
	editor.release();
});
