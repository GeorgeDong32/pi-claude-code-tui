
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { truncateToWidth } from "@earendil-works/pi-tui";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { BUILTIN_SEVEN, type ChannelPhase } from "./takeover-rules.ts";

// pi re-runs loadExtension on every in-process session switch, so this
// class is re-instantiated; Symbol.for keeps one key across jiti module
// instances.
const PHASE_SNAPSHOT_KEY = Symbol.for("pi-cc-tui.channelPhase");
type PhaseSnapshotHolder = { [PHASE_SNAPSHOT_KEY]?: { phase: ChannelPhase } };
const readPhaseSnapshot = (): ChannelPhase | undefined =>
	(globalThis as unknown as PhaseSnapshotHolder)[PHASE_SNAPSHOT_KEY]?.phase;
const writePhaseSnapshot = (phase: ChannelPhase): void => {
	(globalThis as unknown as PhaseSnapshotHolder)[PHASE_SNAPSHOT_KEY] = { phase };
};
import { thinkingToggleHint } from "./cc-style.ts";
import { renderFooterRows as renderFooterFrame, renderStatusRow as renderStatusFrame, type StatusFrame, type StatusTheme } from "./cc-status-line.ts";
import { readHostState, type HostState, type HostStateInput, type LoopStatus } from "./host-status.ts";
import { RunStateMachine } from "./run-state.ts";
import { CodexStyleEditor, cursorOpenFromFgAnsi, setEditorAccentOpen } from "./claude-tui-editor.ts";
import { silenceNativeCompactionIndicator, type ThemeFg } from "./cc-compaction-row.ts";
import { buildStatuslineJson, StatuslineRunner, type StatuslineSource } from "./statusline.ts";
import { InProcessStatusline } from "./statusline-inprocess.ts";
import { DEFAULT_STATUSLINE_SCRIPT } from "./statusline-default-script.ts";
import { buildCompletionLine, formatModelLabel } from "./format.ts";
import { readExternalDock } from "./external-dock.ts";
import { pickCompletionVerb } from "./spinner-verbs.ts";
import { diag } from "./diag.ts";
import { PiStartupHeader, type HeaderDataGetters } from "./pi-startup-header.ts";
import { UsageTracker, type UsageObservationPoint } from "./status-snapshot.ts";
import { createCoreBusClient, createFooterChannel, createNotificationAdapter, type CoreBusClient, type CoreFooterChannel } from "./core-bus.ts";
import { noticeChip as noticeChipText, sharedNoticeCenter, type NoticeCenter, type NoticeMode } from "./cc-notices.ts";
import type { ObsAdapter } from "./obs-savings.ts";
import type { ToolParamSchema } from "./tool-summary.ts";
import { loadPrefs, resolveNoticeMode, resolveStatusLinePrefs, resolveViewMode, savePrefs, type StatusLinePrefs } from "./prefs.ts";
import type { ViewMode } from "./cc-tool-group.ts";
import type { CCTheme } from "./cc-rows.ts";
import { SPINNER_TICK_MS } from "./spinner-shimmer.ts";

export interface UiSlots {
	mode: string;
	notify(message: string, level: string): void;
	setHeader(factory: unknown): void;
	setTitle(title: string): void;
	setEditorComponent(factory: unknown): void;
	setWidget(key: string, content: unknown, options?: { placement?: string }): void;
	setFooter(factory: unknown): void;
	setWorkingVisible?(visible: boolean): void;
	setHiddenThinkingLabel?(label?: string): void;
	setWorkingIndicator(...args: unknown[]): void;
	setWorkingMessage(...args: unknown[]): void;
	theme?: { fg(color: string, s: string): string; bold(s: string): string };
	model?: { name?: string; id?: string; provider?: string; contextWindow?: number };
	cwd?: string;
	branch?(): unknown[];
	sessionId?(): string | null;
}

export type UiSlotsOf = (ctx: unknown) => UiSlots;
export type ShellPathOf = (ctx: unknown) => string | undefined;

/** The `shellPath` of pi's effective settings, read defensively: the statusline script runs in that shell, as pi's own shell tool does. */
export const shellPathOf: ShellPathOf = (ctx) => {
	const getSettings = (ctx as { getSettings?: unknown } | null)?.getSettings;
	if (typeof getSettings !== "function") return undefined;
	const settings = (getSettings as () => unknown).call(ctx) as { shellPath?: unknown } | null | undefined;
	const shellPath = settings?.shellPath;
	return typeof shellPath === "string" && shellPath !== "" ? shellPath : undefined;
};

// The one ctx → UiSlots mapping: reads the pi context shape defensively so the
// session never touches a raw ctx itself.
export const uiSlotsOf = (ctx: unknown): UiSlots => {
	const c = ctx as ExtensionContext & {
		sessionManager?: { getSessionId?: () => string; getBranch?: () => unknown[] };
	};
	const ui = c.ui as unknown as Record<string, ((...args: unknown[]) => void) | undefined> & {
		theme?: { fg(color: string, s: string): string; bold(s: string): string };
	};
	const fn = (name: string) => ui[name] as ((...args: unknown[]) => void) | undefined;
	return {
		mode: c.mode,
		notify: (message, level) => fn("notify")?.(message, level),
		setHeader: (factory) => fn("setHeader")?.(factory),
		setTitle: (title) => fn("setTitle")?.(title),
		setEditorComponent: (factory) => fn("setEditorComponent")?.(factory),
		setWidget: (key, content, options) => fn("setWidget")?.(key, content, options),
		setFooter: (factory) => fn("setFooter")?.(factory),
		setWorkingVisible: ui.setWorkingVisible ? (visible: boolean) => fn("setWorkingVisible")?.(visible) : undefined,
		setHiddenThinkingLabel: ui.setHiddenThinkingLabel
			? (label?: string) => fn("setHiddenThinkingLabel")?.(label)
			: undefined,
		setWorkingIndicator: (...args: unknown[]) => fn("setWorkingIndicator")?.(...args),
		setWorkingMessage: (...args: unknown[]) => fn("setWorkingMessage")?.(...args),
		theme: ui.theme,
		model: c.model as UiSlots["model"],
		cwd: c.cwd,
		branch: () => c.sessionManager?.getBranch?.() ?? [],
		sessionId: () => c.sessionManager?.getSessionId?.() ?? null,
	};
};

export interface SessionPiSubset {
	getCommands(): Array<{ name: string }>;
	getAllTools(): Array<{ name: string; parameters?: unknown; sourceInfo?: { source?: string } }>;
	getThinkingLevel?(): string;
}

export interface SessionBridge {
	start(sessionId: string | null): void;
	stop(): void;
	dispose(): void;
}

export interface SessionPatches {
	applyAll(getFg: () => ThemeFg | null): void;
	restoreAll(): void;
}

export interface ReplicaSessionDeps {
	pi: SessionPiSubset;
	uiOf?: UiSlotsOf;
	shellPathOf?: ShellPathOf;
	coreBus?: CoreBusClient;
	obsAdapter: ObsAdapter;
	bridge: SessionBridge;
	patches: SessionPatches;
	prefsPath: string;
	noticeCenter?: NoticeCenter;
	noticeChip?: (theme: { fg(c: string, s: string): string; bold(s: string): string }) => string;
	statuslineFactory?: (command: string, cwd: string, shellPath: string | undefined) => StatuslineRunner;
	inProcessStatuslineFactory?: (cwd: string) => StatuslineSource;
	readHostState?: (input: HostStateInput) => HostState;
	editorFactory?: (tui: unknown, theme: unknown, keybindings: unknown, cursorOpen: string) => CodexStyleEditor;
	thinkingPrefExplicit?: () => boolean;
	silenceIndicator?: (root: unknown) => boolean;
	now?: () => number;
	setTick?: (fn: () => void, ms: number) => { unref?(): void };
	clearTick?: (handle: unknown) => void;
	pickRunVerb?: () => string;
	pickCompletionVerb?: () => string;
}

type SessionState = "inactive" | "enabling" | "active" | "disposing";

export class ReplicaSession {
	private readonly coreBus: CoreBusClient;
	private readonly footerChannel: CoreFooterChannel;
	private readonly noticeCenter: NoticeCenter;
	private toolSchemas = new Map<string, ToolParamSchema>();
	private sessionState: SessionState = "inactive";
	private enabled = false;
	private channelPhase: ChannelPhase = readPhaseSnapshot() ?? "never-active";
	private suspiciousYieldFlag = false;
	private suspiciousYieldNotified = false;
	private toolRowsPref: boolean | undefined;
	private statusLinePrefs: StatusLinePrefs;
	private viewModePref: ViewMode;
	private toolRowsEnabled = true;
	private autoYieldNotified = false;
	private thinkingTipShown = false;
	private currentModelName = "";
	private currentProviderName = "";
	private currentContextWindow = 0;
	private headerModelLabel = "Default model";
	private headerCwd = process.cwd();
	private shellPath: string | undefined;
	private activeEditor: CodexStyleEditor | null = null;
	private dockTui: { requestRender: (force?: boolean) => void } | null = null;
	private statuslineSource: StatuslineSource | null = null;
	private statuslineSuppressRefresh = false;
	private statuslineRefreshPending = false;
	private statuslineWidth = 0;
	private showNativeFooter = false;
	private accentOpenAnsi = "\x1b[38;2;138;190;183m";
	private themeFg: ((color: string, text: string) => string) | null = null;
	private cachedTheme: CCTheme | null = null;
	private ui: UiSlots | null = null;
	private sessionGeneration = 0;
	private footerRequeueTimer: ReturnType<typeof setTimeout> | null = null;
	private loopPillTimer: { clear: () => void } | null = null;
	private lastSeenLoop: LoopStatus | null = null;
	private compactionHushTimer: ReturnType<typeof setTimeout> | null = null;
	private activeHeader: PiStartupHeader | undefined;
	private lastGoodStatusRows: string[] | null = null;
	private lastGoodFooterRows: string[] | null = null;

	private readonly runState: RunStateMachine;
	private readonly usageTracker = new UsageTracker();
	private readonly deps: Required<Pick<ReplicaSessionDeps, "silenceIndicator" | "uiOf" | "shellPathOf">> & ReplicaSessionDeps;
	private lastSeenCoreUsage: HostState["usageCore"] | null = null;

	constructor(deps: ReplicaSessionDeps) {
		this.deps = {
			silenceIndicator: silenceNativeCompactionIndicator,
			uiOf: uiSlotsOf,
			shellPathOf,
			...deps,
		};
		this.footerChannel = createFooterChannel(() => this.requestRender());
		this.noticeCenter = deps.noticeCenter ?? sharedNoticeCenter();
		const initial = loadPrefs(deps.prefsPath);
		if (deps.noticeCenter === undefined) this.noticeCenter.setMode(resolveNoticeMode(initial.notices?.mode));
		this.coreBus =
			deps.coreBus ??
			createCoreBusClient({
				adapters: [
					createNotificationAdapter((msg: string, level: string) => this.displayNotification(msg, level)),
					this.deps.obsAdapter.adapter,
					this.footerChannel.adapter,
					{ onAttach: () => this.onBusSnapshot(), onSnapshot: () => this.onBusSnapshot() },
				],
			});
		this.toolRowsPref = initial.toolRows === true || initial.toolRows === false ? initial.toolRows : undefined;
		this.statusLinePrefs = resolveStatusLinePrefs(initial.statusLine);
		this.viewModePref = resolveViewMode(initial.viewMode);
		this.toolRowsEnabled = this.toolRowsPref !== false && process.env.CC_TUI_TOOL_ROWS !== "0";
		this.runState = new RunStateMachine({
			now: () => (deps.now ? deps.now() : Date.now()),
			setTick:
				deps.setTick ??
				((fn: () => void, ms: number) => {
					const h = setInterval(fn, ms);
					h.unref?.();
					return h as never;
				}),
			clearTick: deps.clearTick ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>)),
			tickMs: SPINNER_TICK_MS,
			requestRender: () => this.dockTui?.requestRender(),
			isEnabled: () => this.enabled,
			pickRunVerb: deps.pickRunVerb ?? ((): string => "Working"),
			pickCompletionVerb: deps.pickCompletionVerb ?? pickCompletionVerb,
			completionLine: buildCompletionLine,
		});
	}

	toolRowsDecisionInput(): { phase: ChannelPhase; toolRowsEnabled: boolean; forced: boolean } {
		return { phase: this.channelPhase, toolRowsEnabled: this.toolRowsEnabled, forced: this.toolRowsPref === true };
	}

	flagSuspiciousYield(): void {
		this.suspiciousYieldFlag = true;
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	footerMode(): boolean {
		return this.showNativeFooter;
	}

	rerollVerb(): string {
		return this.runState.rerollVerb();
	}

	lifecycleState(): SessionState {
		return this.sessionState;
	}

	requestRender(): void {
		try {
			this.dockTui?.requestRender();
		} catch {
		}
	}

	get notices(): NoticeCenter {
		return this.noticeCenter;
	}

	noticeMode(): NoticeMode {
		return this.noticeCenter.mode();
	}

	viewMode(): ViewMode {
		return this.viewModePref;
	}

	effectiveViewMode(): ViewMode {
		return this.toolRowsEnabled ? this.viewModePref : "detailed";
	}

	setViewMode(args: string, _ctx: unknown): string {
		const a = args.trim().toLowerCase();
		if (a !== "compact" && a !== "detailed") {
			return `View mode: ${this.viewModePref} — usage: /claude-view compact|detailed`;
		}
		this.viewModePref = a;
		savePrefs({ viewMode: a }, this.deps.prefsPath);
		this.requestRender();
		return `View mode: ${a}`;
	}

	// The compact projection renders between frames, outside pi's widget factories, so it
	// re-reads the theme cached at every enable() (AGENTS trap 3: ctx dies with the session).
	ccTheme(): CCTheme | null {
		return this.cachedTheme;
	}

	setNoticeMode(mode: NoticeMode): void {
		savePrefs({ notices: { mode } }, this.deps.prefsPath);
		this.noticeCenter.setMode(mode);
	}

	schemaFor(name: string): ToolParamSchema | undefined {
		return this.toolSchemas.get(name);
	}

	refreshToolSchemas(): void {
		try {
			const next = new Map<string, ToolParamSchema>();
			for (const tool of this.deps.pi.getAllTools()) {
				if (tool?.name && tool.parameters) next.set(tool.name, tool.parameters as ToolParamSchema);
			}
			this.toolSchemas = next;
		} catch {
		}
	}

	onMcpServersChange(): void {
		if (this.enabled) this.refreshToolSchemas();
	}

	enable(ctx: unknown): void {
		const ui = this.deps.uiOf(ctx);
		if (ui.mode !== "tui") return;
		this.release(ui);
		this.ui = ui;
		this.shellPath = this.deps.shellPathOf(ctx);
		try {
			this.setup(ui);
		} catch (error) {
			const reason = (error as Error | null | undefined)?.message ?? String(error);
			diag.warn(`[claude-tui] enable failed and rolled back: ${reason}`);
			this.channelPhase = "never-active";
			writePhaseSnapshot("never-active");
			this.suspiciousYieldFlag = false;
			try {
				this.release(ui);
			} catch {
			}
			// A setup that threw may have come after the footer went on: the TUI must be as before the enable.
			this.restoreStockUi(ui);
		}
	}

	disable(ctx: unknown): void {
		const ui = this.deps.uiOf(ctx);
		this.release(ui);
		if (ui.mode !== "tui") return;
		this.channelPhase = "user-off";
		writePhaseSnapshot("user-off");
		this.restoreStockUi(ui);
	}

	// pi's own footer, editor and working indicator, in place of this session's.
	private restoreStockUi(ui: UiSlots): void {
		this.slot(ui, "working-visible", (s) => s.setWorkingVisible?.(true));
		this.slot(ui, "thinking-label", (s) => s.setHiddenThinkingLabel?.());
		this.slot(ui, "editor-component", (s) => s.setEditorComponent(undefined));
		this.slot(ui, "footer-slot", (s) => s.setFooter(undefined));
		this.slot(ui, "cc-status-widget", (s) => s.setWidget("cc-status", undefined));
		this.slot(ui, "cc-footer-widget", (s) => s.setWidget("cc-footer", undefined));
		this.slot(ui, "working-indicator", (s) => s.setWorkingIndicator());
		this.slot(ui, "working-message", (s) => s.setWorkingMessage());
	}

	shutdown(ctx: unknown): void {
		const ui = this.deps.uiOf(ctx);
		this.release(ui);
		// The runtime is going away: drop the bridge's event listeners too. pi unsubscribes
		// them on its own when it invalidates the runtime; a start() on this bridge re-subscribes.
		this.slot(ui, "subagent-bridge", () => this.deps.bridge.dispose());
		if (ui.mode !== "tui") return;
		// session_shutdown reaches non-TUI processes too; the phase must be
		// set only after the mode check.
		if (this.channelPhase === "active" || this.channelPhase === "window") {
			this.channelPhase = "window";
			writePhaseSnapshot("window");
		}
		this.slot(ui, "working-indicator", (s) => s.setWorkingIndicator());
		this.slot(ui, "editor-component", (s) => s.setEditorComponent(undefined));
	}

	private setup(ui: UiSlots): void {
		this.enabled = true;
		this.sessionState = "enabling";
		this.coreBus.activate();
		this.cacheAccentAnsi(ui);
		const model = ui.model;
		this.currentModelName = model?.name || model?.id || "";
		this.currentProviderName = model?.provider || "";
		this.currentContextWindow = model?.contextWindow || 0;
		this.headerModelLabel = formatModelLabel(model as never);
		this.headerCwd = ui.cwd ?? process.cwd();
		this.resolveToolRows(ui);
		this.channelPhase = "active";
		writePhaseSnapshot("active");
		if (this.suspiciousYieldFlag && !this.suspiciousYieldNotified) {
			this.suspiciousYieldNotified = true;
			this.suspiciousYieldFlag = false;
			ui.notify(
				"CC tool rows skipped during session switch — reopen the session to re-render (/claude-tools on to prevent)",
				"info",
			);
		}
		this.slot(ui, "subagent-bridge", () => this.deps.bridge.start(ui.sessionId?.() ?? null));
		this.deps.patches.applyAll(() => this.themeFg);
		this.applyHeader(ui);
		this.setEditor(ui);
		this.applyFooterMode(ui);
		this.applyWorking(ui);
		this.applyThinkingLook(ui);
		this.ensureStatuslineRunner(this.shellPath);
		if (this.statuslineWidth > 0) this.refreshStatusline();
		this.sessionState = "active";
	}

	private release(ui: UiSlots): void {
		// Nothing was taken: an inactive session holds no timer either (release is what clears them).
		if (!this.enabled && this.sessionState === "inactive") return;
		this.enabled = false;
		this.sessionState = "disposing";
		this.sessionGeneration++;
		this.statuslineRefreshPending = false;
		if (this.footerRequeueTimer) {
			clearTimeout(this.footerRequeueTimer);
			this.footerRequeueTimer = null;
		}
		this.loopPillTimer?.clear();
		this.loopPillTimer = null;
		this.lastSeenLoop = null;
		this.clearCompactionHush();
		this.slot(ui, "subagent-bridge", () => this.deps.bridge.stop());
		this.slot(ui, "core-bus-client", () => this.coreBus.close());
		this.slot(ui, "statusline", () => this.teardownStatusline());
		this.slot(ui, "run-state", () => this.runState.halt());
		this.slot(ui, "editor", () => {
			this.activeEditor?.release();
			this.activeEditor = null;
		});
		this.slot(ui, "header", () => {
			this.activeHeader?.dispose();
			this.activeHeader = undefined;
			if (ui.mode === "tui") ui.setHeader(undefined);
		});
		this.slot(ui, "patches", () => this.deps.patches.restoreAll());
		this.slot(ui, "stale-refs", () => {
			this.ui = null;
			this.dockTui = null;
			this.lastGoodStatusRows = null;
			this.lastGoodFooterRows = null;
			this.cachedTheme = null;
			this.headerModelLabel = "Default model";
			this.headerCwd = process.cwd();
		});
		this.sessionState = "inactive";
	}

	private slot(ui: UiSlots, label: string, fn: (slots: UiSlots) => void): void {
		try {
			fn(ui);
		} catch {
			void label;
		}
	}

	onSessionStart(ctx: unknown): void {
		const ui = this.deps.uiOf(ctx);
		if (ui.mode !== "tui") return;
		this.observeUsage(ui);
		this.enable(ctx);
		if (this.enabled) this.refreshToolSchemas();
		this.slot(ui, "obs-branch-scan", () => this.deps.obsAdapter.resetSeenFromBranch(ui.branch?.() ?? []));
		this.slot(ui, "core-bus-retry", () => void this.coreBus.retry());
	}

	onUsagePoint(point: UsageObservationPoint, ctx: unknown): void {
		if (!this.enabled) return;
		this.observeUsage(this.deps.uiOf(ctx));
		if (point !== "session_start") this.refreshStatuslineCoalesced();
	}

	// pi appends the final assistant message after its message_end handlers ran, and settles
	// the agent in the same tick: the refresh that tick suppresses is the accurate one.
	private refreshStatuslineCoalesced(): void {
		if (this.statuslineSuppressRefresh) {
			this.statuslineRefreshPending = true;
			return;
		}
		this.statuslineSuppressRefresh = true;
		setImmediate(() => {
			this.statuslineSuppressRefresh = false;
			if (!this.statuslineRefreshPending) return;
			this.statuslineRefreshPending = false;
			if (this.enabled) this.refreshStatusline();
		});
		this.refreshStatusline();
	}

	onModelSelect(model: { name?: string; id?: string; provider?: string; contextWindow?: number } | null | undefined): void {
		if (!this.enabled) return;
		this.currentModelName = model?.name || model?.id || "";
		this.currentProviderName = model?.provider || "";
		this.currentContextWindow = model?.contextWindow || 0;
		this.headerModelLabel = formatModelLabel(model as never);
		this.refreshStatusline();
	}

	onRunStart(ctx: unknown): void {
		if (!this.enabled) return;
		void ctx;
		this.runState.startRun();
	}

	onRunSettled(ctx: unknown): void {
		if (!this.enabled) return;
		this.runState.endRun();
		this.onUsagePoint("agent_settled", ctx);
	}

	onCompactionStart(_ctx: unknown): void {
		if (!this.enabled) return;
		this.refreshStatusline();
		this.runState.startCompaction();
		// pi shows its native indicator row before this event fires; mute it
		// so compaction lives only on the cc-status spinner line.
		if (this.showNativeFooter) return;
		// pi can report a compaction start again while the previous hush is still retrying: one chain at a time.
		this.clearCompactionHush();
		const hush = (retries: number): void => {
			this.compactionHushTimer = null;
			if (this.deps.silenceIndicator(this.dockTui)) return;
			if (retries <= 0) return;
			const t = setTimeout(() => hush(retries - 1), 100);
			t.unref?.();
			this.compactionHushTimer = t;
		};
		hush(4);
	}

	private clearCompactionHush(): void {
		if (this.compactionHushTimer) {
			clearTimeout(this.compactionHushTimer);
			this.compactionHushTimer = null;
		}
	}

	onCompactionEnd(ctx: unknown): void {
		this.runState.stopCompaction();
		this.clearCompactionHush();
		if (!this.enabled) return;
		this.onUsagePoint("session_compact", ctx);
	}

	onCompactionFailed(): void {
		this.runState.stopCompaction();
		this.clearCompactionHush();
	}

	displayNotification = (msg: string, level: string): void => {
		try {
			this.ui?.notify(msg, level as "info" | "warning" | "error");
		} catch {
		}
	};

	toggle(ctx: unknown): boolean {
		if (this.enabled) {
			this.disable(ctx);
			return false;
		}
		this.enable(ctx);
		return this.isEnabled();
	}

	toggleFromCommand(ctx: unknown): string {
		const enabled = this.toggle(ctx);
		let unreadHint = "";
		if (!enabled) {
			const un = this.noticeCenter.unread();
			const n = un.errors + un.warnings;
			if (n > 0) unreadHint = ` — ${n} unread notices: /notice`;
		}
		return `Claude Code TUI replica ${enabled ? "enabled" : "disabled"}${unreadHint}`;
	}

	setToolRows(args: string, ctx: unknown): string {
		void ctx;
		const a = args.trim().toLowerCase();
		if (a === "auto" || (a !== "on" && a !== "off" && this.toolRowsPref === undefined)) {
			this.toolRowsPref = undefined;
			savePrefs({ toolRows: undefined }, this.deps.prefsPath);
			const owner = this.externalToolOwner();
			this.toolRowsEnabled = !owner;
			this.requestRender();
			if (owner) return `CC tool rows auto-off — tools owned by ${owner} (run /claude-tools on to override)`;
			return "CC tool rows auto-on — no other owner detected";
		}
		const next = a === "on" ? true : a === "off" ? false : !this.toolRowsEnabled;
		this.toolRowsPref = next;
		this.toolRowsEnabled = next;
		savePrefs({ toolRows: next }, this.deps.prefsPath);
		this.requestRender();
		return next
			? "CC tool rows on — every new tool call renders as CC rows (other renderers yield; execute untouched)"
			: "CC tool rows off — new tool calls render stock (another TUI extension, if any, takes over immediately)";
	}

	setFooterModeFromCommand(args: string, ctx: unknown): { native: boolean } {
		const a = args.trim().toLowerCase();
		if (a === "on" || a === "off") this.showNativeFooter = a === "on";
		else this.showNativeFooter = !this.showNativeFooter;
		if (this.enabled) this.applyFooterMode(this.deps.uiOf(ctx));
		return { native: this.showNativeFooter };
	}

	setStatusline(args: string, ctx: unknown): string | null {
		const a = args.trim();
		const badgeMatch = a.match(/^badge\s+(on|off)$/i);
		const setMatch = a.match(/^set\s+(.+)$/i);
		if (badgeMatch) {
			this.statusLinePrefs = { ...this.statusLinePrefs, badge: badgeMatch[1]!.toLowerCase() === "on" };
		} else if (setMatch) {
			this.statusLinePrefs = { ...this.statusLinePrefs, command: setMatch[1]!.trim(), enabled: true };
			this.teardownStatusline();
		} else if (a === "" || a === "on" || a === "off") {
			this.statusLinePrefs = {
				...this.statusLinePrefs,
				enabled: a === "" ? !this.statusLinePrefs.enabled : a === "on",
			};
			if (!this.statusLinePrefs.enabled) this.teardownStatusline();
		} else {
			return null;
		}
		savePrefs({ statusLine: this.statusLinePrefs }, this.deps.prefsPath);
		if (this.enabled) {
			this.ensureStatuslineRunner(this.deps.shellPathOf(ctx));
			this.refreshStatusline();
			this.applyFooterMode(this.deps.uiOf(ctx));
		}
		return `Statusline ${this.statusLinePrefs.enabled ? "on" : "off"}${badgeMatch ? ` — badge ${this.statusLinePrefs.badge ? "on" : "off"}` : ""}${setMatch ? ` — command: ${this.statusLinePrefs.command}` : ""}`;
	}

	private applyHeader(ui: UiSlots): void {
		if (ui.mode !== "tui") return;
		ui.setTitle("Pi");
		const getters: HeaderDataGetters = {
			modelLabel: () => this.headerModelLabel,
			cwd: () => this.headerCwd,
			effort: () => this.hostState().effort,
			commands: () => this.deps.pi.getCommands(),
		};
		ui.setHeader((tui: unknown, theme: unknown) => {
			const header = new PiStartupHeader(tui as never, theme as never, getters);
			this.activeHeader = header;
			return header;
		});
	}

	private setEditor(ui: UiSlots): void {
		ui.setEditorComponent((tui: unknown, theme: unknown, keybindings: unknown) => {
			this.activeEditor?.release();
			const cursorOpen = () => cursorOpenFromFgAnsi(this.accentOpenAnsi);
			this.activeEditor = this.deps.editorFactory
				? this.deps.editorFactory(tui, theme, keybindings, this.accentOpenAnsi)
				: new CodexStyleEditor(tui as never, theme as never, keybindings as never, cursorOpen);
			return this.activeEditor;
		});
	}

	private applyFooterMode(ui: UiSlots): void {
		if (ui.mode !== "tui") return;
		if (this.showNativeFooter) {
			ui.setFooter(undefined);
			ui.setWidget("cc-status", undefined);
			this.setFooterLine(ui, true);
		} else {
			this.setFooterBlankLine(ui);
			this.setFooterLine(ui, true);
			this.setStatusWidget(ui);
			// aboveEditor widgets render in registration order, and this
			// enable() runs in cctui's session_start — before later-loaded
			// extensions (e.g. core's goal block) mount theirs. Re-register
			// on the next macrotask: same-key setWidget re-inserts at the map
			// tail, so cc-status (spinner) stays closest to the editor. A
			// microtask is NOT enough — the extension runner's per-handler
			// awaits flush the microtask queue before the next extension's
			// session_start runs.
			const requeueGeneration = this.sessionGeneration;
			if (this.footerRequeueTimer) clearTimeout(this.footerRequeueTimer);
			const requeue = setTimeout(() => {
				this.footerRequeueTimer = null;
				if (this.enabled && this.sessionGeneration === requeueGeneration && !this.showNativeFooter && this.ui) {
					this.setStatusWidget(this.ui);
				}
			}, 0);
			requeue.unref?.();
			this.footerRequeueTimer = requeue;
		}
	}

	private applyWorking(ui: UiSlots): void {
		// pi 0.85+ exposes setWorkingVisible to hide its built-in loader row.
		try {
			ui.setWorkingVisible?.(false);
		} catch {
		}
	}

	private applyThinkingLook(ui: UiSlots): void {
		try {
			ui.setHiddenThinkingLabel?.(`✻ Thinking… (${thinkingToggleHint()} to expand)`);
		} catch {
		}
		if (!this.thinkingTipShown && !(this.deps.thinkingPrefExplicit ? this.deps.thinkingPrefExplicit() : this.readThinkingPrefExplicit())) {
			this.thinkingTipShown = true;
			ui.notify(`Tip: ${thinkingToggleHint()} toggles collapsed thinking blocks (saved to settings.json)`, "info");
		}
	}

	private setStatusWidget(ui: UiSlots): void {
		ui.setWidget("cc-status", (tui: unknown, theme: unknown) => ({
			invalidate() {},
			render: (width: number): string[] => this.renderStatusRow(width, theme as never, tui as never),
		}));
	}

	renderStatusRow(
		width: number,
		theme: { fg(c: string, s: string): string; bold(s: string): string },
		tui: unknown,
	): string[] {
		try {
			this.dockTui = tui as { requestRender: (force?: boolean) => void } | null;
			const docked = this.dockedRows("status", width, theme as StatusTheme);
			if (docked) return docked;
			this.coreBus.retry();
			const rows = renderStatusFrame(this.collectFrame(width, theme as StatusTheme), theme as StatusTheme);
			this.lastGoodStatusRows = rows;
			return rows;
		} catch {
			if (this.lastGoodStatusRows && this.lastGoodStatusRows.length > 0) {
				return this.lastGoodStatusRows.map((line) => truncateToWidth(line, width, ""));
			}
			return [];
		}
	}

	private setFooterLine(ui: UiSlots, includeHints: boolean): void {
		ui.setWidget(
			"cc-footer",
			(tui: unknown, theme: unknown) => ({
				invalidate() {},
				render: (width: number): string[] => this.renderFooterRows(width, theme as never, includeHints, tui),
			}),
			{ placement: "belowEditor" },
		);
	}

	renderFooterRows(
		width: number,
		theme: { fg(c: string, s: string): string; bold(s: string): string },
		includeHints: boolean,
		tui?: unknown,
	): string[] {
		try {
			if (tui !== undefined) this.dockTui = tui as { requestRender: (force?: boolean) => void } | null;
			const docked = this.dockedRows("footer", width, theme as StatusTheme);
			if (docked) return docked;
			this.coreBus.retry();
			if (width !== this.statuslineWidth) {
				this.statuslineWidth = width;
				this.refreshStatusline();
			}
			const rows = renderFooterFrame(this.collectFrame(width, theme as StatusTheme), theme as StatusTheme, includeHints);
			this.lastGoodFooterRows = rows;
			return rows;
		} catch {
			if (this.lastGoodFooterRows && this.lastGoodFooterRows.length > 0) {
				return this.lastGoodFooterRows.map((line) => truncateToWidth(line, width, ""));
			}
			return [""];
		}
	}

	private setFooterBlankLine(ui: UiSlots): void {
		ui.setFooter(() => ({
			invalidate() {},
			render(_width: number): string[] {
				return [];
			},
		}));
	}

	/** The rows a published external dock draws in place of `kind`; undefined when there is none, or when it threw and the session draws its own. */
	private dockedRows(kind: "status" | "footer", width: number, theme: StatusTheme): string[] | undefined {
		const dock = readExternalDock();
		const render = kind === "status" ? dock?.renderStatus : dock?.renderFooter;
		if (!render) return undefined;
		try {
			return render(width, theme, { requestRender: () => this.dockTui?.requestRender() });
		} catch (error) {
			diag.warn(`[claude-tui] the external dock failed to draw the ${kind} row: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}

	// Side-effect free: the wrappers above own dockTui, coreBus.retry() and the
	// width-triggered statusline refresh; this only reads.
	private collectFrame(width: number, theme: StatusTheme): StatusFrame {
		const host = this.hostState();
		const source = this.statuslineSource;
		const lines = source ? source.getRenderLines() : [];
		const prefs = this.statusLinePrefs;
		const noticeChip = this.deps.noticeChip
			? this.deps.noticeChip(theme as never)
			: noticeChipText(
					theme as never,
					this.noticeCenter.mode() === "quiet" ? this.noticeCenter.unread() : { errors: 0, warnings: 0 },
				);
		return {
			width,
			now: this.deps.now?.() ?? Date.now(),
			modelName: this.currentModelName,
			effort: host.effort,
			usage: host.usage,
			pm: host.pm,
			bgShells: host.bgShells,
			loop: host.loop,
			run: this.runState.view(),
			statusline: {
				on: prefs.enabled,
				badge: prefs.badge,
				lines,
				hasOutput: prefs.enabled && !(source?.hasPersistentError() ?? false) && lines.length > 0,
			},
			noticeChip,
			editorHasText: this.editorHasText(),
			coreFooter: host.coreFooter,
		};
	}

	private editorHasText(): boolean {
		try {
			return (this.activeEditor?.getText() ?? "").trim().length > 0;
		} catch {
			return false;
		}
	}

	private statuslineCommand(): string {
		if (this.statusLinePrefs.command) return this.statusLinePrefs.command;
		// Bundled default: the script SOURCE goes straight to `bash -c` — no
		// filesystem anchor exists (jiti evaluates extensions from data:
		// URLs). See lib/statusline-default-script.ts.
		return DEFAULT_STATUSLINE_SCRIPT;
	}

	private statuslineOn(): boolean {
		return this.enabled && this.statusLinePrefs.enabled;
	}

	private ensureStatuslineRunner(shellPath: string | undefined): void {
		if (readExternalDock()?.renderFooter) return;
		if (!this.statuslineOn() || this.statuslineSource) return;
		const command = this.statuslineCommand();
		// pi never chdir()s: the session cwd (ui.cwd) and the process cwd are different directories.
		const cwd = this.headerCwd;
		this.statuslineSource =
			this.statusLinePrefs.command === "" && !this.statusLinePrefs.forceScript
				? this.deps.inProcessStatuslineFactory
					? this.deps.inProcessStatuslineFactory(cwd)
					: new InProcessStatusline({ cwd })
				: this.deps.statuslineFactory
				? this.deps.statuslineFactory(command, cwd, shellPath)
				: new StatuslineRunner({ command, cwd, shellPath });
		this.statuslineSource.setOnUpdate(() => this.dockTui?.requestRender());
	}

	private teardownStatusline(): void {
		this.statuslineSource?.dispose();
		this.statuslineSource = null;
	}

	private refreshStatusline(): void {
		if (!this.statuslineSource) return;
		try {
			this.statuslineSource.request(this.buildStatuslineInput(), this.statuslineWidth || 100);
		} catch (error) {
			// The host is unreadable across a session switch or /reload (AGENTS trap 3), and this runs
			// from pi's handlers and from a setImmediate, where nothing catches a throw.
			diag.warn(`[claude-tui] statusline refresh skipped: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private buildStatuslineInput(): string {
		const host = this.hostState();
		const effort = host.effort;
		const display = host.usage;
		const tracker = this.usageTracker.get();
		return buildStatuslineJson(
			{
				...tracker,
				cost: display.cost,
				used: display.usedTokens ?? 0,
				totalInput: display.totalInput,
				totalOutput: display.totalOutput,
			},
			{
				displayName: this.currentModelName || "no model",
				id: this.currentProviderName ? `${this.currentProviderName}/${this.currentModelName || "model"}` : this.currentModelName,
				provider: this.currentProviderName,
			},
			display.contextWindow,
			{ cwd: this.headerCwd, effort, usedPercent: display.usedPercent ?? undefined },
		);
	}

	private hostState(): HostState {
		const input: HostStateInput = {
			pi: this.deps.pi,
			tracker: this.usageTracker.get(),
			hostContextWindow: this.currentContextWindow,
			coreFooter: () => this.footerChannel.lines(),
		};
		return this.deps.readHostState ? this.deps.readHostState(input) : readHostState(input);
	}

	onBusSnapshot(): void {
		let host: HostState;
		try {
			host = this.hostState();
		} catch {
			// Unreadable host as in refreshStatusline; this runs inside the core bus's own notification.
			return;
		}
		// The production reader allocates a fresh loop object per read, so this is a value
		// comparison, never an identity shortcut.
		const loopChanged = (host.loop === null) !== (this.lastSeenLoop === null)
			|| (host.loop !== null && this.lastSeenLoop !== null
				&& (host.loop.activeCount !== this.lastSeenLoop.activeCount
					|| host.loop.pausedCount !== this.lastSeenLoop.pausedCount
					|| host.loop.nextFireAt !== this.lastSeenLoop.nextFireAt));
		this.lastSeenLoop = host.loop;
		this.syncLoopPillTimer(host.loop);
		if (host.usageCore === this.lastSeenCoreUsage && !loopChanged) return;
		this.lastSeenCoreUsage = host.usageCore;
		if (this.enabled) {
			this.refreshStatusline();
			this.requestRender();
		}
	}

	// While loops are active and the agent is idle nothing else redraws the footer,
	// so a 15s timer keeps the pill's minute countdown moving; cleared when the
	// channel empties or the session releases.
	private syncLoopPillTimer(loop: LoopStatus | null): void {
		const needed = this.enabled && loop !== null && loop.activeCount > 0;
		if (needed && this.loopPillTimer === null) {
			const handle = this.deps.setTick
				? this.deps.setTick(() => this.requestRender(), 15_000)
				: (() => {
					const h = setInterval(() => this.requestRender(), 15_000);
					h.unref?.();
					return h as never;
				})();
			this.loopPillTimer = {
				clear: () => {
					try {
						(this.deps.clearTick ?? ((x: unknown) => clearInterval(x as ReturnType<typeof setInterval>)))(handle);
					} catch {
					}
				},
			};
		} else if (!needed && this.loopPillTimer !== null) {
			this.loopPillTimer.clear();
			this.loopPillTimer = null;
		}
	}

	private observeUsage(ui: UiSlots): void {
		try {
			this.usageTracker.observe((ui.branch?.() ?? []) as never);
		} catch {
		}
	}

	private externalToolOwner(): string | undefined {
		try {
			const tools = this.deps.pi.getAllTools();
			for (const name of BUILTIN_SEVEN) {
				const source = tools.find((tool) => tool?.name === name)?.sourceInfo?.source;
				if (typeof source === "string" && source !== "builtin" && !source.includes("claude-code-tui")) return source;
			}
		} catch {
			// getAllTools unavailable before the extension runtime is bound.
		}
		return undefined;
	}

	private resolveToolRows(ui: UiSlots): void {
		if (process.env.CC_TUI_TOOL_ROWS === "0" || this.toolRowsPref === false) {
			this.toolRowsEnabled = false;
		} else if (this.toolRowsPref === true) {
			this.toolRowsEnabled = true;
		} else {
			const owner = this.externalToolOwner();
			this.toolRowsEnabled = !owner;
			if (owner && !this.autoYieldNotified) {
				this.autoYieldNotified = true;
				ui.notify(`CC tool rows auto-off — tools owned by ${owner} (run /claude-tools on to override)`, "info");
			}
		}
	}


	private cacheAccentAnsi(ui: UiSlots): void {
		try {
			const t = ui.theme;
			if (t !== undefined && t.fg) {
				this.themeFg = (c, s) => t.fg(c, s);
				this.cachedTheme = { fg: (c, s) => t.fg(c, s), bold: (s) => t.bold(s) };
			} else this.cachedTheme = null;
			const seq = t?.fg?.("accent", "");
			if (typeof seq === "string" && seq.includes("38;")) {
				this.accentOpenAnsi = seq.slice(0, seq.indexOf("m") + 1);
				setEditorAccentOpen(this.accentOpenAnsi);
			}
		} catch {
			this.cachedTheme = null;
		}
	}

	private readThinkingPrefExplicit(): boolean {
		const settingsPath = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "settings.json");
		try {
			if (!existsSync(settingsPath)) return false;
			const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { hideThinkingBlock?: unknown };
			return typeof settings.hideThinkingBlock === "boolean";
		} catch {
			return true; // unreadable settings: stay quiet rather than nag
		}
	}
}
