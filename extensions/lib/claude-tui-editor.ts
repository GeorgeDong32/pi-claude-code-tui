// Adapted from the MIT-licensed pi-claude-code-tui package
// (https://github.com/Phoobobo/pi-claude-code-tui).
import { CustomEditor, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, truncateToWidth, visibleWidth, type EditorTheme, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";

export function stripAnsi(text: string): string {
	return text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b_[^\x07]*\x07/g, "");
}

export function isEditorBorderLine(line: string): boolean {
	const plain = stripAnsi(line);
	if (/^─+$/.test(plain)) return true;
	if (/^─*\s*[↑↓]\s+\d+\s+more\s*─*$/.test(plain)) return true;
	return false;
}

// pi appends autocomplete rows after the bottom border; the CC menu pops up, so those rows lift above the box.
export function findBottomBorderIndex(lines: string[]): number {
	for (let i = lines.length - 1; i >= 1; i--) {
		if (isEditorBorderLine(lines[i]!)) return i;
	}
	return Math.max(0, lines.length - 1);
}

// `❯ ` before the first text row, two spaces before every other one.
const GUTTER_WIDTH = 2;

// How many rows a border reports hidden behind it, when it reports the whole count.
function hiddenRowsOf(border: string): number | null {
	const count = stripAnsi(border).match(/[↑↓]\s+(\d+)\s+more/);
	return count ? Number(count[1]) : null;
}

export function padRight(line: string, width: number): string {
	const visible = visibleWidth(line);
	return visible >= width ? line : line + " ".repeat(width - visible);
}

export function roundedBorderLine(
	sourceLine: string,
	width: number,
	kind: "top" | "bottom",
	color: (text: string) => string,
): string {
	if (width < 2) return color(truncateToWidth(kind === "top" ? "╭╮" : "╰╯", width, ""));

	const corners = kind === "top" ? (["╭", "╮"] as const) : (["╰", "╯"] as const);
	const plain = stripAnsi(sourceLine);
	const scrollMatch = plain.match(/([↑↓]\s+\d+\s+more)/);

	if (scrollMatch) {
		const label = `─── ${scrollMatch[1]} `;
		const fill = Math.max(0, width - 2 - visibleWidth(label));
		return color(`${corners[0]}${label}${"─".repeat(fill)}${corners[1]}`);
	}

	return color(`${corners[0]}${"─".repeat(Math.max(0, width - 2))}${corners[1]}`);
}

// pi-tui >= 1.2 marks the cursor with this APC pair (1.1.0 does not export it); pi-tui 1.1 used a reverse-video span instead.
const FAKE_CURSOR_START = "\x1b_pi:fc\x07";
const FAKE_CURSOR_END = "\x1b_pi:/fc\x07";

// A missing END (line truncated at the cursor cell) means the cell runs to EOL, as in pi-tui's own resolver.
function splitFakeCursorCell(line: string): { before: string; inner: string; after: string } | null {
	const start = line.indexOf(FAKE_CURSOR_START);
	if (start === -1) return null;
	const bodyStart = start + FAKE_CURSOR_START.length;
	const end = line.indexOf(FAKE_CURSOR_END, bodyStart);
	if (end === -1) {
		return { before: line.slice(0, start), inner: line.slice(bodyStart), after: "" };
	}
	return {
		before: line.slice(0, start),
		inner: line.slice(bodyStart, end),
		after: line.slice(end + FAKE_CURSOR_END.length),
	};
}

export function restyleEditorCursor(line: string, openStyle: string, showCursor = true): string {

	const replacement = showCursor ? openStyle : "$1";
	const markerIdx = line.indexOf(CURSOR_MARKER);
	if (markerIdx !== -1) {
		const afterMarker = markerIdx + CURSOR_MARKER.length;
		const tail = line.slice(afterMarker);

		const fake = splitFakeCursorCell(tail);
		if (fake) {
			return line.slice(0, afterMarker) + fake.before + (showCursor ? openStyle : fake.inner) + fake.after;
		}

		return line.slice(0, afterMarker) + tail.replace(/\x1b\[7m([^\x1b]*)\x1b\[0m/, replacement);
	}

	const fake = splitFakeCursorCell(line);
	if (fake) {
		return fake.before + (showCursor ? openStyle : fake.inner) + fake.after;
	}
	return line.replace(/\x1b\[7m([^\x1b]*)\x1b\[0m/, replacement);
}

export function applyRoundedEditorBorders(
	lines: string[],
	width: number,
	color: (text: string) => string,
): string[] {
	if (lines.length === 0 || width < 4) return lines;

	const result = lines.slice();
	const bottomIdx = findBottomBorderIndex(result);

	result[0] = roundedBorderLine(result[0]!, width, "top", color);
	result[bottomIdx] = roundedBorderLine(result[bottomIdx]!, width, "bottom", color);

	return result.map((line) => padRight(truncateToWidth(line, width, ""), width));
}

let editorAccentOpen = "\x1b[38;2;138;190;183m";

export function setEditorAccentOpen(seq: string): void {
	if (typeof seq === "string" && seq.includes("38;")) editorAccentOpen = seq;
}

export function cursorOpenFromFgAnsi(fgOpen: string): string {
	const bgOpen = fgOpen.replace("\x1b[38;", "\x1b[48;");
	if (bgOpen === fgOpen) return `\x1b[7m▏\x1b[0m`;
	return `${bgOpen}\x1b[38;2;0;0;0m▏\x1b[39m\x1b[49m`;
}

export class CodexStyleEditor extends CustomEditor {
	private readonly cursorOpen: () => string;

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		cursorOpen: () => string,
	) {
		super(tui, theme, keybindings, { paddingX: 0 });
		this.cursorOpen = cursorOpen;
	}

	// pi copies its own editor's padding onto a custom editor when it mounts it, applies its
	// settings, or changes the padding in /settings (InteractiveMode.setCustomEditorComponent,
	// applyRuntimeSettings). The gutter is this class's own, not pi's padding: laid out with
	// padding on top of it, every full row grew past the frame and lost its last cell.
	setPaddingX(_padding: number): void {}

	// Set by render(): the menu rows lifted above the box, and the text rows between the borders.
	private menuRows = 0;
	private textRows = 0;

	private blinkOn = true;
	private blinkTimer: ReturnType<typeof setInterval> | undefined;
	private released = false;

	private ensureBlink(): void {
		if (this.blinkTimer || this.released) return;
		this.blinkTimer = setInterval(() => {

			if (!this.focused) {
				this.blinkOn = true;
				return;
			}
			this.blinkOn = !this.blinkOn;

			this.tui.requestRender();
		}, 530);

		this.blinkTimer.unref?.();
	}

	release(): void {
		if (this.released) return;
		this.released = true;
		this.stopBlink();
	}

	// pi-tui writes `focused` as an own field of the instance, so a focus change is
	// only visible to the editor on its next render.
	private stopBlink(): void {
		if (this.blinkTimer === undefined) return;
		clearInterval(this.blinkTimer);
		this.blinkTimer = undefined;
		this.blinkOn = true;
	}

	// Intercepted before pi's keybinding pipeline can route Shift+Tab to the thinking-cycle.
	onShiftTab?: () => void;

	handleInput(data: string): void {
		if (data === "\x1b[Z") {
			this.onShiftTab?.();
			return;
		}
		super.handleInput(data);
	}

	// pi's editor cannot lay a grapheme that is wider than the row (a joined emoji on a terminal of one or two
	// columns): it wraps the unwrappable until the stack overflows. Such a row is laid out wider and cut instead.
	private layout(width: number): string[] {
		try {
			return super.render(width);
		} catch {
			try {
				return super.render(Math.max(width, 10)).map((line) => truncateToWidth(line, width, ""));
			} catch {
				return [truncateToWidth(`${editorAccentOpen}❯\x1b[39m`, width, "")];
			}
		}
	}

	render(width: number): string[] {
		if (this.focused) this.ensureBlink();
		else this.stopBlink();
		const open = this.cursorOpen();
		if (width <= GUTTER_WIDTH) {
			return this.layout(width).map((line) => truncateToWidth(restyleEditorCursor(line, open, this.blinkOn), width, ""));
		}
		// pi-tui lays each row out for the width it is given and pads it to that width, with no
		// padding reserving one column for the cursor: the gutter is taken out of the width first.
		// Its frame is the top border, the text rows, the bottom border, then the menu rows; the
		// menu goes above the box here, which leaves the bottom border last unless a menu is open.
		const lines = this.layout(width - GUTTER_WIDTH).map((line) => restyleEditorCursor(line, open, this.blinkOn));
		const menuOpen = this.isShowingAutocomplete();
		const bottomIdx = menuOpen ? findBottomBorderIndex(lines) : lines.length - 1;
		const autocompleteRows = lines
			.slice(bottomIdx + 1)
			.map((row) => truncateToWidth(`  ${row.replace(/\x1b\[38;2;215;119;87m/g, "\x1b[38;2;138;190;183m")}`, width, ""));
		const core = lines.slice(0, bottomIdx + 1);
		const prompt = `${editorAccentOpen}❯\x1b[39m `;
		for (let index = 1; index < bottomIdx; index++) {
			core[index] = truncateToWidth(`${index === 1 ? prompt : "  "}${core[index]!}`, width, "");
		}
		if (core.length > 1) core[0] = this.borderAt(core[0]!, width, (w, hidden) => this.renderTopBorder(w, hidden));
		if (core.length > 1 && (bottomIdx === lines.length - 1 || isEditorBorderLine(core[bottomIdx]!))) {
			core[bottomIdx] = this.borderAt(core[bottomIdx]!, width, (w, hidden) => this.renderBottomBorder(w, hidden));
		}
		this.menuRows = autocompleteRows.length;
		this.textRows = bottomIdx - 1;
		return [...autocompleteRows, ...core];
	}

	// The border at the full width when pi-tui's whole count fits there; pi-tui wrote the rest into
	// the narrower width it was given, so a count it had to cut stays cut rather than guess.
	private borderAt(row: string, width: number, render: (width: number, hidden: number) => string): string {
		const hidden = hiddenRowsOf(row);
		if (hidden !== null) return render(width, hidden);
		const plain = stripAnsi(row);
		if (!/[↑↓]/.test(plain)) return render(width, 0);
		const fill = width - visibleWidth(plain);
		return fill > 0 ? row + this.borderColor("─".repeat(fill)) : row;
	}

	// pi-tui's hit-testing counts a click's column from the start of its row and expects the menu
	// below the box; here the gutter offsets the columns and the menu sits above the box.
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const y = this.menuRows > 0 ? (event.y < this.menuRows ? event.y + this.textRows + 2 : event.y - this.menuRows) : event.y;
		return super.handleMouse(event.width > GUTTER_WIDTH ? { ...event, x: Math.max(0, event.x - GUTTER_WIDTH), y, width: event.width - GUTTER_WIDTH } : { ...event, y });
	}
}
