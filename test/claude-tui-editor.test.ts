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
