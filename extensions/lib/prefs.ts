import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { NoticeMode } from "./cc-notices.ts";
import type { ViewMode } from "./cc-tool-group.ts";

export interface StatusLinePrefs {

	enabled: boolean;

	command: string;

	badge: boolean;

	forceScript: boolean;
}

export interface ClaudeTuiPrefs {
	toolRows?: boolean;
	statusLine?: Partial<StatusLinePrefs>;

	notices?: { mode?: NoticeMode };
	viewMode?: ViewMode;
}

export const defaultPrefsPath = (): string =>
	join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "claude-tui.json");

export function loadPrefs(path = defaultPrefsPath()): ClaudeTuiPrefs {
	try {
		if (!existsSync(path)) return {};
		// Windows editors may leave a byte-order mark in front of the document.
		const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as ClaudeTuiPrefs;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return parsed;
	} catch {
		return {};
	}
}

let saveSeq = 0;

export interface PrefsLockTiming {
	now?: () => number;
	waitMs?: (ms: number) => void;
	/** A lock older than this belongs to a holder that died; it is renamed away. */
	staleMs?: number;
	/** A save that cannot get the lock by then still writes, only without merge safety. */
	deadlineMs?: number;
}

const sleepSync = (ms: number): void => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// Several pi processes share this file. Replacing it through a temporary keeps every reader on a
// complete document, but read → merge → rename still drops a sibling's key when two processes
// interleave, so each save holds a lock file next to the target. `wx` makes the creation atomic on
// POSIX and Windows alike (EEXIST when held). A holder that crashed never releases: its lock is
// recognized by age and renamed away — only one waiter can rename a given file, so even the
// reclaim cannot race. Nothing here waits forever: past the deadline the save goes ahead unlocked.
const acquirePrefsLock = (lock: string, timing: Required<PrefsLockTiming>): boolean => {
	const deadline = timing.now() + timing.deadlineMs;
	for (let first = true; ; first = false) {
		if (!first && timing.now() >= deadline) return false;
		try {
			const fd = openSync(lock, "wx");
			try {
				writeSync(fd, `${process.pid}\n`);
			} finally {
				closeSync(fd);
			}
			return true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") return false;
		}
		let age: number;
		try {
			age = timing.now() - statSync(lock).mtimeMs;
		} catch {
			continue;
		}
		if (age > timing.staleMs) {
			const trash = `${lock}.stale.${process.pid}.${saveSeq++}`;
			try {
				renameSync(lock, trash);
				unlinkSync(trash);
			} catch {
				// another waiter reclaimed it first
			}
			continue;
		}
		timing.waitMs(5 + Math.floor(Math.random() * 20));
	}
};

/** Runs `critical` under the cross-process lock for the preferences file at `path`. */
export function withPrefsLock<T>(path: string, critical: () => T, timing: PrefsLockTiming = {}): T {
	const lock = `${path}.lock`;
	const resolved: Required<PrefsLockTiming> = {
		now: timing.now ?? Date.now,
		waitMs: timing.waitMs ?? sleepSync,
		staleMs: timing.staleMs ?? 10_000,
		deadlineMs: timing.deadlineMs ?? 2_000,
	};
	let held = false;
	try {
		mkdirSync(dirname(path), { recursive: true });
		held = acquirePrefsLock(lock, resolved);
	} catch {
		held = false;
	}
	try {
		return critical();
	} finally {
		if (held) {
			try {
				unlinkSync(lock);
			} catch {
			}
		}
	}
}

export function savePrefs(partial: ClaudeTuiPrefs, path = defaultPrefsPath()): void {
	// Each writer replaces the file through a temporary of its own, under the shared lock.
	const tmp = `${path}.${process.pid}.${saveSeq++}.tmp`;
	withPrefsLock(path, () => {
		try {
			const merged: ClaudeTuiPrefs = { ...loadPrefs(path), ...partial };
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`);
			renameSync(tmp, path);
		} catch {
			try {
				unlinkSync(tmp);
			} catch {
			}
		}
	});
}

export function resolveStatusLinePrefs(raw: Partial<StatusLinePrefs> | undefined): StatusLinePrefs {
	return {
		enabled: raw?.enabled === true,
		command: typeof raw?.command === "string" ? raw.command : "",
		badge: raw?.badge !== false,
		forceScript: raw?.forceScript === true,
	};
}

export function resolveNoticeMode(raw: NoticeMode | undefined): NoticeMode {
	return raw === "quiet" || raw === "off" ? raw : "compact";
}

export function resolveViewMode(raw: unknown): ViewMode {
	return raw === "detailed" ? "detailed" : "compact";
}
