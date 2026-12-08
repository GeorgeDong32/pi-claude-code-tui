import { writeSync } from "node:fs";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { gutterWrapRows, type CCTheme } from "./cc-rows.ts";
import { PrototypeMethodAdapter } from "./pi-proto-adapter.ts";
import { BOLD, BOLD_OFF, GUTTER, RESET, CC_WHITE as WHITE } from "./cc-style.ts";

export type NoticeLevel = "error" | "warning";
export type NoticeMode = "compact" | "quiet" | "off";

export interface NoticeRecord {
	readonly level: NoticeLevel;
	readonly message: string;
	readonly at: number;
	readonly count: number;
	readonly altered: boolean;
	readonly viewed: boolean;
}

export interface NoticeUnread {
	errors: number;
	warnings: number;
}

export interface NoticeCenter {

	intercept(level: NoticeLevel, message: string, padX?: number): string | null;
	unread(): NoticeUnread;
	snapshot(): readonly NoticeRecord[];
	markRead(): void;
	clear(): void;
	mode(): NoticeMode;
	setMode(mode: NoticeMode): void;
}

export interface NoticeCenterDeps {
	now(): number;
	columns(): number;
	capacity?: number;
}

// pi's MCP warning ends with "Run /mcp to fix."; a command embedded in the message outranks the generic /notice pointer.
export function extractActionPointer(message: string): string | null {
	let found: string | null = null;
	for (const m of message.matchAll(/\b(?:run|use)\s+(\/[a-zA-Z][\w:-]*)/gi)) {
		if (m[1]!.toLowerCase() !== "/notice") found = m[1]!;
	}
	return found;
}

const BUDGET_FLOOR = 40;

export const SNAPSHOT_MESSAGE_LIMIT = 16_000;

const levelPrefix = (level: NoticeLevel): string => (level === "error" ? "Error: " : "Warning: ");

export function compactNotice(message: string, budget: number, pointer: string = "/notice"): string | null {
	const b = Math.max(BUDGET_FLOOR, budget);
	const ptr = ` · ${pointer}`;
	if (!message.includes("\n") && visibleWidth(message) <= b) return null;
	const firstLine =
		message
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l.length > 0) ?? "";
	if (firstLine === "") return null;
	const collapsed = firstLine.replace(/\s+/g, " ");
	return `${truncateToWidth(collapsed, Math.max(1, b - visibleWidth(ptr)), "…")}${ptr}`;
}

const DEFAULT_CAPACITY = 50;

interface MutableNoticeRecord {
	level: NoticeLevel;
	message: string;
	at: number;
	count: number;
	altered: boolean;
	viewed: boolean;
}

// Length plus a 53-bit string hash: the whole message decides whether two notices are the same one.
const mergeKey = (message: string): string => {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < message.length; i++) {
		const ch = message.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return `${message.length}:${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
};

export function createNoticeCenter(deps: NoticeCenterDeps): NoticeCenter {
	const capacity = Math.max(1, deps.capacity ?? DEFAULT_CAPACITY);
	const records: MutableNoticeRecord[] = [];
	// Merge identity of each record: two messages that differ only past the cap are still two messages.
	const mergeKeys: string[] = [];
	let currentMode: NoticeMode = "compact";

	const budgetFor = (level: NoticeLevel, padX: number, pointer: string): number =>
		Math.max(
			BUDGET_FLOOR,
			deps.columns() - 2 * padX - visibleWidth(levelPrefix(level)) - visibleWidth(` · ${pointer}`),
		);

	const toRecord = (r: MutableNoticeRecord): NoticeRecord => ({ ...r });

	return {
		intercept(level, message, padX = 1) {
			try {
				const now = deps.now();
				// The ring keeps up to `capacity` messages for the snapshot, which caps each one anyway.
				const kept = message.length > SNAPSHOT_MESSAGE_LIMIT ? `${message.slice(0, SNAPSHOT_MESSAGE_LIMIT)}…(truncated)` : message;
				const last = records.length > 0 ? records[records.length - 1] : undefined;
				const merged = last !== undefined && last.level === level && mergeKeys[mergeKeys.length - 1] === mergeKey(message);
				if (!merged) {
					records.push({ level, message: kept, at: now, count: 0, altered: false, viewed: true });
					mergeKeys.push(mergeKey(message));
					if (records.length > capacity) {
						records.shift();
						mergeKeys.shift();
					}
				}
				const rec = records[records.length - 1]!;
				rec.count += 1;
				rec.at = now;

				let occurrenceAltered = false;
				let display: string | null = message;
				if (currentMode === "quiet") {
					occurrenceAltered = true;
					display = null;
				} else if (currentMode === "compact") {
					const ptr = extractActionPointer(message) ?? "/notice";
					const one = compactNotice(message, budgetFor(level, padX, ptr), ptr);
					if (one !== null) {
						occurrenceAltered = true;
						display = one;
					}
				}
				if (occurrenceAltered) {

					rec.altered = true;
					rec.viewed = false;
				}
				return display;
			} catch {
				return message;
			}
		},
		unread() {
			const out: NoticeUnread = { errors: 0, warnings: 0 };
			for (const r of records) {
				if (!r.altered || r.viewed) continue;
				if (r.level === "error") out.errors += 1;
				else out.warnings += 1;
			}
			return out;
		},
		snapshot() {
			return records.map(toRecord);
		},
		markRead() {
			for (const r of records) r.viewed = true;
		},
		clear() {
			records.length = 0;
			mergeKeys.length = 0;
		},
		mode() {
			return currentMode;
		},
		setMode(mode: NoticeMode) {
			currentMode = mode;
		},
	};
}

const NOTICE_SLOT = Symbol.for("pi-claude-code-tui/notices");
const EXIT_DUMP_SLOT = Symbol.for("pi-claude-code-tui/notices-exit-dump");

type NoticeSlot = { v: 1; center: NoticeCenter };

// Lives on globalThis: jiti's moduleCache:false hands /reload a second module instance whose bodies must see the same buffer.
export function sharedNoticeCenter(): NoticeCenter {
	const g = globalThis as Record<symbol, unknown>;
	const slot = g[NOTICE_SLOT] as NoticeSlot | undefined;
	if (slot && typeof slot === "object" && slot.v === 1 && typeof slot.center?.intercept === "function") {
		return slot.center;
	}
	const center = createNoticeCenter({
		now: () => Date.now(),
		columns: () => process.stdout.columns ?? 100,
	});
	g[NOTICE_SLOT] = { v: 1, center };
	return center;
}

export interface NoticeSnapshotItem {
	level: NoticeLevel;
	message: string;
	at: number;
	count: number;
}
export interface NoticeSnapshot {
	v: 1;
	takenAt: number;
	notices: NoticeSnapshotItem[];
}

export function buildNoticeSnapshot(center: NoticeCenter, takenAt: number): NoticeSnapshot {
	const notices: NoticeSnapshotItem[] = center.snapshot().map((r) => ({
		level: r.level,
		message:
			r.message.length > SNAPSHOT_MESSAGE_LIMIT
				? `${r.message.slice(0, SNAPSHOT_MESSAGE_LIMIT)}…(truncated)`
				: r.message,
		at: r.at,
		count: r.count,
	}));
	return { v: 1, takenAt, notices };
}


const defaultFmtTime = (at: number): string =>
	new Date(at).toLocaleTimeString("en-GB", { hour12: false });

const firstNonEmptyLine = (message: string): string => {
	for (const line of message.split("\n")) {
		const t = line.trim();
		if (t.length > 0) return t.replace(/\s+/g, " ");
	}
	return "";
};

const isSnapshotItem = (v: unknown): v is NoticeSnapshotItem =>
	typeof v === "object" && v !== null
	&& ((v as NoticeSnapshotItem).level === "error" || (v as NoticeSnapshotItem).level === "warning")
	&& typeof (v as NoticeSnapshotItem).message === "string"
	&& typeof (v as NoticeSnapshotItem).at === "number"
	&& typeof (v as NoticeSnapshotItem).count === "number";

export function noticeEntryRows(
	theme: CCTheme,
	data: unknown,
	width: number,
	expanded: boolean,
	fmtTime: (at: number) => string = defaultFmtTime,
): string[] {
	try {
		if (typeof data !== "object" || data === null) return [];
		const snap = data as NoticeSnapshot;
		if (snap.v !== 1 || !Array.isArray(snap.notices) || snap.notices.length === 0) return [];
		if (!snap.notices.every(isSnapshotItem)) return [];
		const notices = snap.notices;
		const errors = notices.filter((n) => n.level === "error").length;
		const warnings = notices.length - errors;
		const dot = theme.fg(errors > 0 ? "error" : "warning", "⏺");
		const head = `${dot} ${WHITE}${BOLD}Notices${BOLD_OFF}(${notices.length} · ${errors} error${errors === 1 ? "" : "s"} · ${warnings} warning${warnings === 1 ? "" : "s"})${RESET}`;

		if (!expanded) {
			const latest = firstNonEmptyLine(notices[notices.length - 1]!.message);
			const hint = ` ${theme.fg("dim", "(ctrl+o to expand)")}`;
			const fixed = visibleWidth(head) + visibleWidth(hint) + 3;
			const budget = Math.max(1, width - fixed);
			const summary = theme.fg("dim", truncateToWidth(latest, budget, "…"));
			return [truncateToWidth(`${head} · ${summary}${hint}`, width, "")];
		}

		const rows = [truncateToWidth(head, width, "")];
		for (const n of notices) {
			const color = n.level === "error" ? "error" : "warning";
			const lead = `${theme.fg("dim", `[${fmtTime(n.at)}]`)} ${theme.fg(color, n.level)}${n.count > 1 ? ` ${theme.fg("dim", `×${n.count}`)}` : ""}`;
			const logical = [lead, ...n.message.split("\n").map((l) => theme.fg(color, l))];
			rows.push(...gutterWrapRows(logical, width, theme.fg("dim", GUTTER)));
		}
		return rows;
	} catch {
		return [];
	}
}

export function noticeChip(theme: CCTheme, unread: NoticeUnread): string {
	const total = unread.errors + unread.warnings;
	if (total <= 0) return "";
	return theme.fg(
		unread.errors > 0 ? "error" : "warning",
		`⚠ ${total} notice${total === 1 ? "" : "s"} · /notice`,
	);
}

export interface NoticeExpansionTracker {

	effective(entry: object, atGlobal: boolean): boolean;

	toggle(entry: object, atGlobal: boolean): boolean;
}

export function createNoticeExpansionTracker(): NoticeExpansionTracker {
	const overrides = new WeakMap<object, { value: boolean; atGlobal: boolean }>();
	const effective = (entry: object, atGlobal: boolean): boolean => {
		const local = overrides.get(entry);
		return local !== undefined && local.atGlobal === atGlobal ? local.value : atGlobal;
	};
	return {
		effective,
		toggle(entry, atGlobal) {
			const next = !effective(entry, atGlobal);
			overrides.set(entry, { value: next, atGlobal });
			return next;
		},
	};
}

export interface NoticeTapDeps {
	center: () => NoticeCenter;
	repaint: () => void;
}

const requestHostRender = (host: Record<string, unknown>): boolean => {
	try {
		const ui = host.ui as { requestRender?: unknown } | undefined;
		if (ui && typeof ui.requestRender === "function") {
			ui.requestRender();
			return true;
		}
	} catch {
		// fall through to the injected repaint
	}
	return false;
};

export function createNoticeTaps(
	proto: object,
	deps: NoticeTapDeps,
): { apply(): void; restore(): void } {
	const mk = (level: NoticeLevel, method: string, marker: string) =>
		new PrototypeMethodAdapter({
			proto,
			method,
			marker,
			hostMatches: (host) => host !== null && typeof host === "object",
			body: (host, _fg, original, args) => {
				const raw = args[0];
				if (typeof raw !== "string") {
					original?.apply(host, [...args]);
					return;
				}
				const padX =
					level === "error" && typeof (host as { outputPad?: unknown }).outputPad === "number"
						? (host as { outputPad: number }).outputPad
						: 1;
				const display = deps.center().intercept(level, raw, padX);
				if (display === null) {

					if (!requestHostRender(host)) {
						try {
							deps.repaint();
						} catch {
							// a missed repaint only delays the chip
						}
					}
					return;
				}
				original?.apply(host, display === raw ? [...args] : [display, ...args.slice(1)]);
			},
		});
	const errorTap = mk("error", "showError", "__ccNoticesError");
	const warningTap = mk("warning", "showWarning", "__ccNoticesWarning");
	const noFg = () => null;
	return {
		apply() {
			errorTap.apply(noFg);
			warningTap.apply(noFg);
		},
		restore() {
			errorTap.restore();
			warningTap.restore();
		},
	};
}

const stripForDump = (s: string): string =>
	s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b_[^\x07]*\x07/g, "");

export function installFatalExitDump(
	center: () => NoticeCenter,
	write: (s: string) => void = (s) => {
		try {
			writeSync(2, s);
		} catch {
			// never throw out of an exit callback
		}
	},
	on: (fn: (code: number) => void) => void = (fn) => process.once("exit", fn),
): void {
	const g = globalThis as Record<symbol, unknown>;
	if (g[EXIT_DUMP_SLOT] === true) return;
	g[EXIT_DUMP_SLOT] = true;
	on((code) => {
		try {
			if (code === 0) return;
			const un = center().unread();
			const total = un.errors + un.warnings;
			if (total === 0) return;
			const lines: string[] = [`[claude-tui] ${total} notice(s) not shown in full:`];
			for (const rec of center().snapshot()) {
				if (!rec.altered || rec.viewed) continue;
				lines.push(
					`- ${new Date(rec.at).toISOString()} [${rec.level}]${rec.count > 1 ? ` ×${rec.count}` : ""} ${stripForDump(rec.message)}`,
				);
			}
			write(`${lines.join("\n")}\n`);
		} catch {
			// best-effort only
		}
	});
}
