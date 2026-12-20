import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { NoticeMode } from "./cc-notices.ts";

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

export function savePrefs(partial: ClaudeTuiPrefs, path = defaultPrefsPath()): void {
	// Several pi processes share this file: each replaces it through a temporary of its own.
	const tmp = `${path}.${process.pid}.${saveSeq++}.tmp`;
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
