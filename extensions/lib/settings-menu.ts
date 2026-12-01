import type { NoticeMode } from "./cc-notices.ts";

export interface CcTuiMenuState {

	replicaOn: boolean;

	toolRows: "on" | "off" | "auto";

	nativeFooter: boolean;
	statuslineOn: boolean;
	statuslineBadge: boolean;

	statuslineCommand: string;
	noticeMode: NoticeMode;
}

export type RootAction =
	| "toggle-replica"
	| "pick-tool-rows"
	| "toggle-footer"
	| "pick-statusline"
	| "pick-notice-mode"
	| "reroll-verb";

export interface MenuOption {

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

	arg: string;
}

const current = (v: string, now: string): string => (v === now ? `${v} (current)` : v);

export function toolRowsMenuItems(now: CcTuiMenuState["toolRows"]): SubOption[] {
	return (["on", "off", "auto"] as const).map((v) => ({ label: current(v, now), arg: v }));
}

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

export function noticeModeMenuItems(now: NoticeMode): SubOption[] {
	return (["compact", "quiet", "off"] as NoticeMode[]).map((v) => ({ label: current(v, now), arg: v }));
}
