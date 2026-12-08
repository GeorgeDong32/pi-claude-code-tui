// Adapted from the MIT-licensed pi-claude-code-tui package
// (https://github.com/Phoobobo/pi-claude-code-tui).
import { CustomEditor, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, truncateToWidth, visibleWidth, type EditorTheme, type TUI } from "@earendil-works/pi-tui";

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
		super(tui, theme, keybindings, { paddingX: 1 });
		this.cursorOpen = cursorOpen;
	}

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
		const prompt = `${editorAccentOpen}❯\x1b[39m`;
		const lines = this.layout(width).map((line) => restyleEditorCursor(line, open, this.blinkOn));

		const bottomIdx = findBottomBorderIndex(lines);

		const autocompleteRows = lines
			.slice(bottomIdx + 1)
			.map((l) =>
				l
					.replace(/\x1b\[38;2;215;119;87m/g, "\x1b[38;2;138;190;183m")
			);
		const core = lines.slice(0, bottomIdx + 1);

		const strip1 = (l: string) => (l.startsWith(" ") ? l.slice(1) : l);
		let seenFirst = false;
		for (let i = 0; i < core.length; i++) {
			if (isEditorBorderLine(stripAnsi(core[i]!))) continue;
			if (!seenFirst) {
				seenFirst = true;
				core[i] = truncateToWidth(`${prompt} ${strip1(core[i]!)}`, width, "");
			} else {
				core[i] = truncateToWidth(`  ${strip1(core[i]!)}`, width, "");
			}
		}
		return [...autocompleteRows, ...core];
	}
}
