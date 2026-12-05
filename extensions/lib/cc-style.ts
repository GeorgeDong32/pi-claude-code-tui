import { keyText } from "@earendil-works/pi-coding-agent";

// The CC look in one place: every row renderer paints with these, never with
// its own copy. Theme-backed paint still goes through the theme passed to render.
export type ThemeFg = (color: string, text: string) => string;

export const RESET = "\x1b[39m";
export const CC_WHITE = "\x1b[38;2;255;255;255m";
export const CC_DIM = "\x1b[38;2;153;153;153m";
export const BOLD = "\x1b[1m";
export const BOLD_OFF = "\x1b[22m";
export const GUTTER = "  ⎿  ";

export const gray = (s: string): string => `${CC_DIM}${s}${RESET}`;

// keyText yields "" outside a host session; each hint names pi's default binding as its fallback.
export const expandKeyHint = (): string => keyText("app.tools.expand") || "ctrl+o";
export const thinkingToggleHint = (): string => keyText("app.thinking.toggle") || "ctrl+t";
