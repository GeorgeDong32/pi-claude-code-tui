/**
 * Settings-menu model for the bare `/claude-tui` picker (effort-style config
 * window). Pure: takes a snapshot of current session/prefs state and returns
 * the option labels shown via `ctx.ui.select`, plus the action key each label
 * maps back to. All side effects stay in the entry layer — this file only
 * decides WHAT the menu shows.
 */
import type { NoticeMode } from "./cc-notices.ts";

export interface CcTuiMenuState {
	/** ReplicaSession.isEnabled() — the whole CC replica on/off. */
	replicaOn: boolean;
	/** Persisted toolRows pref resolved to a word: true→"on", false→"off", unset→"auto". */
	toolRows: "on" | "off" | "auto";
	/** ReplicaSession.footerMode() — pi's native footer shown (CC widget hidden). */
	nativeFooter: boolean;
	statuslineOn: boolean;
	statuslineBadge: boolean;
	/** Persisted statusline command; "" = bundled default script. */
	statuslineCommand: string;
	noticeMode: NoticeMode;
}

/** Root-level action keys — the entry switch dispatches on these. */
export type RootAction =
	| "toggle-replica"
	| "pick-tool-rows"
	| "toggle-footer"
	| "pick-statusline"
	| "pick-notice-mode"
	| "reroll-verb";

export interface MenuOption {
	/** Display string handed to ctx.ui.select (must be unique within the list). */
	label: string;
	action: RootAction;
}

export function rootMenuItems(s: CcTuiMenuState): MenuOption[] {
	return [
		{ label: `CC replica: ${s.replicaOn ? "on" : "off"}`, action: "toggle-replica" },
		{ label: `Tool rows: ${s.toolRows}`, action: "pick-tool-rows" },
		{ label: `Native footer: ${s.nativeFooter ? "on" : "off"}`, action: "toggle-footer" },
		{
			label: `Statusline: ${s.statuslineOn ? "on" : "off"} · badge ${s.statuslineBadge ? "on" : "off"}`,
			action: "pick-statusline",
		},
		{ label: `Notices mode: ${s.noticeMode}`, action: "pick-notice-mode" },
		{ label: "Reroll spinner verb", action: "reroll-verb" },
	];
}

export interface SubOption {
	label: string;
	/** Argument synthesized for the session setter, or "set-input" to open a text dialog. */
	arg: string;
}

const current = (v: string, now: string): string => (v === now ? `${v} (current)` : v);

/** /claude-tools equivalents: on | off | auto. */
export function toolRowsMenuItems(now: CcTuiMenuState["toolRows"]): SubOption[] {
	return (["on", "off", "auto"] as const).map((v) => ({ label: current(v, now), arg: v }));
}

/** /claude-statusline equivalents: toggle, badge toggle, set <command>. */
export function statuslineMenuItems(
	s: Pick<CcTuiMenuState, "statuslineOn" | "statuslineBadge" | "statuslineCommand">,
): SubOption[] {
	return [
		{
			label: s.statuslineOn ? "Statusline: on → off" : "Statusline: off → on",
			arg: s.statuslineOn ? "off" : "on",
		},
		{
			label: s.statuslineBadge ? "Badge: on → off" : "Badge: off → on",
			arg: s.statuslineBadge ? "badge off" : "badge on",
		},
		{ label: `Set statusline command…${s.statuslineCommand ? "" : " (bundled default now)"}`, arg: "set-input" },
	];
}

/** /notice mode equivalents: compact | quiet | off. */
export function noticeModeMenuItems(now: NoticeMode): SubOption[] {
	return (["compact", "quiet", "off"] as NoticeMode[]).map((v) => ({ label: current(v, now), arg: v }));
}
