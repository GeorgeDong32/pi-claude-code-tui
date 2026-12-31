import type { NoticeMode } from "./cc-notices.ts";
import { loadPrefs, resolveStatusLinePrefs } from "./prefs.ts";
import type { ViewMode } from "./cc-tool-group.ts";

export interface CcTuiMenuState {

	replicaOn: boolean;

	toolRows: "on" | "off" | "auto";

	viewMode: ViewMode;

	nativeFooter: boolean;
	statuslineOn: boolean;
	statuslineBadge: boolean;

	statuslineCommand: string;
	noticeMode: NoticeMode;
}

export type RootAction =
	| "toggle-replica"
	| "pick-tool-rows"
	| "pick-view-mode"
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
		{ label: `View mode: ${s.viewMode}`, action: "pick-view-mode" },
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

export function viewModeMenuItems(now: ViewMode): SubOption[] {
	return (["compact", "detailed"] as ViewMode[]).map((v) => ({ label: current(v, now), arg: v }));
}

// The interactive settings panel's flow. The host is the ReplicaSession
// (structurally), so the entry only forwards ctx.
export interface SettingsMenuHost {
	isEnabled(): boolean;
	footerMode(): boolean;
	noticeMode(): NoticeMode;
	viewMode(): ViewMode;
	setFooterModeFromCommand(args: string, ctx: unknown): { native: boolean };
	setToolRows(args: string, ctx: unknown): string;
	setStatusline(args: string, ctx: unknown): string | null;
	setNoticeMode(mode: NoticeMode): void;
	setViewMode(args: string, ctx: unknown): string;
	rerollVerb(): string;
	toggleFromCommand(ctx: unknown): string;
}

export interface SettingsMenuCtx {
	ui: {
		select(t: string, o: string[]): Promise<string | undefined>;
		input(t: string, p?: string): Promise<string | undefined>;
		notify(m: string, t: "info"): void;
	};
}

export function snapshotMenuState(host: SettingsMenuHost, prefsPath: string): CcTuiMenuState {
	const prefs = loadPrefs(prefsPath);
	const sl = resolveStatusLinePrefs(prefs.statusLine);
	return {
		replicaOn: host.isEnabled(),
		toolRows: prefs.toolRows === true ? "on" : prefs.toolRows === false ? "off" : "auto",
		viewMode: host.viewMode(),
		nativeFooter: host.footerMode(),
		statuslineOn: sl.enabled,
		statuslineBadge: sl.badge,
		statuslineCommand: sl.command,
		noticeMode: host.noticeMode(),
	};
}

export async function openSettingsMenu(ctx: SettingsMenuCtx, host: SettingsMenuHost, prefsPath: string): Promise<void> {
	const state = (): CcTuiMenuState => snapshotMenuState(host, prefsPath);
	for (;;) {
		const items = rootMenuItems(state());
		const choice = await ctx.ui.select("Claude Code TUI — settings (Esc to close)", items.map((i) => i.label));
		if (choice === undefined) return;
		const action = items.find((i) => i.label === choice)?.action;
		if (action === "toggle-replica") {
			ctx.ui.notify(host.toggleFromCommand(ctx), "info");
		} else if (action === "toggle-footer") {
			const { native } = host.setFooterModeFromCommand("", ctx);
			ctx.ui.notify(`Native footer ${native ? "on — CC status widget hidden" : "off — CC status widget shown"}`, "info");
		} else if (action === "pick-tool-rows") {
			const sub = toolRowsMenuItems(state().toolRows);
			const pick = await ctx.ui.select("Tool rows", sub.map((i) => i.label));
			const arg = sub.find((i) => i.label === pick)?.arg;
			if (arg) ctx.ui.notify(host.setToolRows(arg, ctx), "info");
		} else if (action === "pick-view-mode") {
			const sub = viewModeMenuItems(state().viewMode);
			const pick = await ctx.ui.select("View mode", sub.map((i) => i.label));
			const arg = sub.find((i) => i.label === pick)?.arg;
			if (arg) ctx.ui.notify(host.setViewMode(arg, ctx), "info");
		} else if (action === "pick-statusline") {
			const sub = statuslineMenuItems(state());
			const pick = await ctx.ui.select("Statusline", sub.map((i) => i.label));
			const arg = sub.find((i) => i.label === pick)?.arg;
			if (arg === "set-input") {
				const cmd = await ctx.ui.input("Statusline command (receives CC-shaped JSON on stdin)", state().statuslineCommand);
				if (cmd?.trim()) ctx.ui.notify(host.setStatusline(`set ${cmd.trim()}`, ctx) ?? "", "info");
			} else if (arg) {
				ctx.ui.notify(host.setStatusline(arg, ctx) ?? "", "info");
			}
		} else if (action === "pick-notice-mode") {
			const sub = noticeModeMenuItems(state().noticeMode);
			const pick = await ctx.ui.select("Notices mode", sub.map((i) => i.label));
			const mode = sub.find((i) => i.label === pick)?.arg;
			if (mode === "compact" || mode === "quiet" || mode === "off") {
				host.setNoticeMode(mode);
				ctx.ui.notify(`Notices mode: ${mode}`, "info");
			}
		} else if (action === "reroll-verb") {
			ctx.ui.notify(`✻ ${host.rerollVerb()}…`, "info");
		} else {
			return; // unknown/cancel-safe
		}
	}
}
