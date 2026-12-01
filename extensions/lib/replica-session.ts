
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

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
import { thinkingToggleHint } from "./cc-rows.ts";
import { buildStatusRightGroup, permissionModeLabel, pinnedRightLayout, statusRowLayout, stripDuplicateStats } from "./cc-status-line.ts";
import type { PmStatus } from "./pm-capability.ts";
import { readEffortLevel } from "./host-status.ts";
import { RunStateMachine } from "./run-state.ts";
import { CodexStyleEditor, cursorOpenFromFgAnsi, setEditorAccentOpen } from "./claude-tui-editor.ts";
import { silenceNativeCompactionIndicator, type ThemeFg } from "./cc-compaction-row.ts";
import { buildStatuslineJson, composeFooterLines, StatuslineRunner, type StatuslineSource } from "./statusline.ts";
import { InProcessStatusline } from "./statusline-inprocess.ts";
import { DEFAULT_STATUSLINE_SCRIPT } from "./statusline-default-script.ts";
import { buildCompletionLine, effortBadgeSymbol, formatDuration, formatModelLabel, formatTokens } from "./format.ts";
import { PiStartupHeader, type HeaderDataGetters } from "./pi-startup-header.ts";
import { UsageTracker, selectDisplayUsage, type DisplayUsage, type UsageObservationPoint } from "./status-snapshot.ts";
import { createCoreBusClient, createFooterChannel, type CoreBusClient, type CoreFooterChannel, type CoreUsageLike } from "./core-bus.ts";
import { createNotificationAdapter } from "./pm-capability.ts";
import { noticeChip as noticeChipText, sharedNoticeCenter, type NoticeCenter, type NoticeMode } from "./cc-notices.ts";
import type { ObsAdapter } from "./obs-savings.ts";
import type { ToolParamSchema } from "./tool-summary.ts";
import { loadPrefs, resolveNoticeMode, resolveStatusLinePrefs, savePrefs, type StatusLinePrefs } from "./prefs.ts";
import { SPINNER_TICK_MS, glimmerIndexAt, shimmerSegments } from "./spinner-shimmer.ts";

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

export interface SessionPiSubset {
	getCommands(): Array<{ name: string }>;
	getAllTools(): Array<{ name: string; parameters?: unknown; sourceInfo?: { source?: string } }>;
	getThinkingLevel?(): string;
}

export interface SessionBridge {
	start(sessionId: string | null): void;
	stop(): void;
}

export interface SessionPatches {
	applyAll(getFg: () => ThemeFg | null): void;
	restoreAll(): void;
}

export interface ReplicaSessionDeps {
	pi: SessionPiSubset;
	uiOf: UiSlotsOf;
	coreBus?: CoreBusClient;
	obsAdapter: ObsAdapter;
	bridge: SessionBridge;
	patches: SessionPatches;
	prefsPath: string;
	noticeCenter?: NoticeCenter;
	noticeChip?: (theme: { fg(c: string, s: string): string; bold(s: string): string }) => string;
	statuslineFactory?: (command: string) => StatuslineRunner;
	inProcessStatuslineFactory?: () => StatuslineSource;
	readPmStatus?: () => PmStatus;
	readBgShells?: () => number;
	readCoreUsage?: () => CoreUsageLike | null;
	thinkingPrefExplicit?: () => boolean;
	silenceIndicator?: (root: unknown) => boolean;
	now?: () => number;
	setTick?: (fn: () => void, ms: number) => { unref?(): void };
	clearTick?: (handle: unknown) => void;
	pickRunVerb?: () => string;
	pickCompletionVerb?: () => string;
}

type SessionState = "inactive" | "enabling" | "active" | "disposing";

const CLAUDE_DIM = "\x1b[38;2;153;153;153m";
const CLAUDE_WARNING = "\x1b[38;2;255;204;0m";
const CLAUDE_PLAN = "\x1b[38;2;102;153;153m";
const RESET = "\x1b[39m";

const gray = (s: string) => `${CLAUDE_DIM}${s}${RESET}`;
const yellow = (s: string) => `${CLAUDE_WARNING}${s}${RESET}`;
const teal = (s: string) => `${CLAUDE_PLAN}${s}${RESET}`;

const PM_MODE_PAINT: Record<string, (s: string) => string> = {
	ask: gray,
	plan: teal,
	auto: yellow,
	bypass: (s) => `\x1b[38;2;255;102;102m${s}${RESET}`,
};

const BLOSSOM = ["·", "✢", "✱", "✶", "✻", "✽"];
const SPINNER_FRAMES = [...BLOSSOM, ...[...BLOSSOM].reverse()];

const TURN_COMPLETION_VERBS = [
	"Baked", "Brewed", "Churned", "Cogitated", "Cooked", "Crunched", "Sautéed", "Worked",
];

const randomOf = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;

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
	private toolRowsEnabled = true;
	private autoYieldNotified = false;
	private thinkingTipShown = false;
	private currentModelName = "";
	private currentProviderName = "";
	private currentContextWindow = 0;
	private headerModelLabel = "Default model";
	private headerCwd = process.cwd();
	private activeEditor: CodexStyleEditor | null = null;
	private dockTui: { requestRender: (force?: boolean) => void } | null = null;
	private spinnerPaint: (s: string) => string = (s) => s;
	private statuslineSource: StatuslineSource | null = null;
	private statuslineSuppressRefresh = false;
	private statuslineWidth = 0;
	private showNativeFooter = false;
	private accentOpenAnsi = "\x1b[38;2;138;190;183m";
	private themeFg: ((color: string, text: string) => string) | null = null;
	private ui: UiSlots | null = null;
	private sessionGeneration = 0;
	private footerRequeueTimer: ReturnType<typeof setTimeout> | null = null;
	private activeHeader: PiStartupHeader | undefined;
	private lastGoodStatusRows: string[] | null = null;
	private lastGoodFooterRows: string[] | null = null;

	private readonly runState: RunStateMachine;
	private readonly usageTracker = new UsageTracker();
	private readonly deps: Required<Pick<ReplicaSessionDeps, "readPmStatus" | "readBgShells" | "silenceIndicator" | "readCoreUsage">> & ReplicaSessionDeps;
	private lastSeenCoreUsage: CoreUsageLike | null = null;

	constructor(deps: ReplicaSessionDeps) {
		this.deps = {
			readPmStatus: () => ({ workingStats: "", mode: "" }),
			readBgShells: () => 0,
			silenceIndicator: silenceNativeCompactionIndicator,
			readCoreUsage: () => null,
			...deps,
		};
		this.footerChannel = createFooterChannel(() => this.requestRender());
		this.noticeCenter = deps.noticeCenter ?? sharedNoticeCenter();
		if (deps.noticeCenter === undefined) this.noticeCenter.setMode(resolveNoticeMode(loadPrefs(deps.prefsPath).notices?.mode));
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
		const initial = loadPrefs(deps.prefsPath);
		this.toolRowsPref = initial.toolRows === true || initial.toolRows === false ? initial.toolRows : undefined;
		this.statusLinePrefs = resolveStatusLinePrefs(initial.statusLine);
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
			pickCompletionVerb: deps.pickCompletionVerb ?? (() => randomOf(TURN_COMPLETION_VERBS)),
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
		if (this.enabled) this.release(ui);
		this.ui = ui;
		try {
			this.setup(ui);
		} catch (error) {
			const reason = (error as Error | null | undefined)?.message ?? String(error);
			console.warn(`[claude-tui] enable failed and rolled back: ${reason}`);
			this.channelPhase = "never-active";
			writePhaseSnapshot("never-active");
			this.suspiciousYieldFlag = false;
			try {
				this.release(ui);
			} catch {
			}
		}
	}

	disable(ctx: unknown): void {
		const ui = this.deps.uiOf(ctx);
		this.release(ui);
		if (ui.mode !== "tui") return;
		this.channelPhase = "user-off";
		writePhaseSnapshot("user-off");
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
		this.ensureStatuslineRunner();
		if (this.statuslineWidth > 0) this.refreshStatusline();
		this.sessionState = "active";
	}

	private release(ui: UiSlots): void {
		if (!this.enabled && this.sessionState === "inactive" && !this.footerRequeueTimer) return;
		this.enabled = false;
		this.sessionState = "disposing";
		this.sessionGeneration++;
		if (this.footerRequeueTimer) {
			clearTimeout(this.footerRequeueTimer);
			this.footerRequeueTimer = null;
		}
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

	private refreshStatuslineCoalesced(): void {
		if (this.statuslineSuppressRefresh) return;
		this.statuslineSuppressRefresh = true;
		setImmediate(() => {
			this.statuslineSuppressRefresh = false;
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
		const ui = this.deps.uiOf(ctx);
		this.spinnerPaint = this.accentFg(ui);
		this.runState.startRun();
	}

	onRunSettled(ctx: unknown): void {
		if (!this.enabled) return;
		this.runState.endRun();
		this.onUsagePoint("agent_settled", ctx);
	}

	onCompactionStart(ctx: unknown): void {
		if (!this.enabled) return;
		const ui = this.deps.uiOf(ctx);
		this.refreshStatusline();
		this.spinnerPaint = this.accentFg(ui);
		this.runState.startCompaction();
		// pi shows its native indicator row before this event fires; mute it
		// so compaction lives only on the cc-status spinner line.
		if (this.showNativeFooter) return;
		const hush = (retries: number): void => {
			if (this.deps.silenceIndicator(this.dockTui)) return;
			if (retries <= 0) return;
			const t = setTimeout(() => hush(retries - 1), 100);
			t.unref?.();
		};
		hush(4);
	}

	onCompactionEnd(ctx: unknown): void {
		this.runState.stopCompaction();
		if (!this.enabled) return;
		this.onUsagePoint("session_compact", ctx);
	}

	onCompactionFailed(): void {
		this.runState.stopCompaction();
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

	setToolRows(args: string, ctx: unknown): string {
		void ctx;
		const a = args.trim().toLowerCase();
		if (a === "auto" || (a !== "on" && a !== "off" && this.toolRowsPref === undefined)) {
			this.toolRowsPref = undefined;
			savePrefs({ toolRows: undefined }, this.deps.prefsPath);
			const owner = this.externalToolOwner();
			this.toolRowsEnabled = !owner;
			if (owner) return `CC tool rows auto-off — tools owned by ${owner} (run /claude-tools on to override)`;
			return "CC tool rows auto-on — no other owner detected";
		}
		const next = a === "on" ? true : a === "off" ? false : !this.toolRowsEnabled;
		this.toolRowsPref = next;
		this.toolRowsEnabled = next;
		savePrefs({ toolRows: next }, this.deps.prefsPath);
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
			this.ensureStatuslineRunner();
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
		};
		ui.setHeader((tui: unknown, theme: unknown) => {
			const header = new PiStartupHeader(this.deps.pi as never, tui as never, theme as never, getters);
			this.activeHeader = header;
			return header;
		});
	}

	private setEditor(ui: UiSlots): void {
		ui.setEditorComponent((tui: unknown, theme: unknown, keybindings: unknown) => {
			this.activeEditor?.release();
			this.activeEditor = new CodexStyleEditor(tui as never, theme as never, keybindings as never, () =>
				cursorOpenFromFgAnsi(this.accentOpenAnsi),
			);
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
		this.spinnerPaint = this.accentFg(ui);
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
			const rows = this.statusRows(width, theme, tui);
			this.lastGoodStatusRows = rows;
			return rows;
		} catch {
			if (this.lastGoodStatusRows && this.lastGoodStatusRows.length > 0) {
				return this.lastGoodStatusRows.map((line) => truncateToWidth(line, width, ""));
			}
			return [];
		}
	}

	private statusRows(width: number, theme: { fg(c: string, s: string): string; bold(s: string): string }, tui: unknown): string[] {
		this.dockTui = tui as { requestRender: (force?: boolean) => void } | null;
		this.coreBus.retry();
		const modelName = this.currentModelName || "no model";
		const sep = theme.fg("dim", "│");

		const muted = (s: string) => theme.fg("muted", s);

		const display = this.displayUsage();
		const runnerLines = this.statuslineSource ? this.statuslineSource.getRenderLines() : [];
		const scriptHasOutput =
			this.statusLinePrefs.enabled && !(this.statuslineSource?.hasPersistentError() ?? false) && runnerLines.length > 0;
		const rightOwnsNumbers = !scriptHasOutput;
		const rightShowsNumbers = display.cost > 0 || display.usedPercent !== null;
		let pmStats: string;
		if (display.structured) {
			const parts = [`↑${formatTokens(display.structured.input)}`, `↓${formatTokens(display.structured.output)}`];
			if (display.structured.cacheRead > 0) parts.push(`R${formatTokens(display.structured.cacheRead)}`);
			if (display.structured.tps > 0) parts.push(`⚡${Math.round(display.structured.tps)} tok/s`);
			pmStats = parts.join(" · ");
		} else {
			const pmStatsRaw = this.deps.readPmStatus().workingStats;
			pmStats = scriptHasOutput || rightShowsNumbers ? stripDuplicateStats(pmStatsRaw) : pmStatsRaw;
		}
		const now = this.deps.now?.() ?? Date.now();
		const rv = this.runState.view();
		const verbText = `${rv.verb}…`;
		const seg = shimmerSegments(verbText, glimmerIndexAt(now - rv.runStart, visibleWidth(verbText)));
		const verbPainted =
			(seg.before ? this.spinnerPaint(seg.before) : "") +
			(seg.shimmer ? theme.fg("borderAccent", seg.shimmer) : "") +
			(seg.after ? this.spinnerPaint(seg.after) : "");
		const left = rv.compacting
			? `${this.spinnerPaint(SPINNER_FRAMES[rv.spinnerIdx % SPINNER_FRAMES.length]!)} ${this.spinnerPaint("Compacting context…")} ${theme.fg("dim", "(esc to cancel)")}`
			: rv.running
				? `${this.spinnerPaint(SPINNER_FRAMES[rv.spinnerIdx % SPINNER_FRAMES.length]!)} ${verbPainted} ${theme.fg("dim", `(${formatDuration(now - rv.runStart)} · esc to interrupt)`)}${pmStats ? ` ${theme.fg("dim", pmStats)}` : ""}`
				: rv.lastWorkedLine
					? theme.fg("dim", rv.lastWorkedLine)
					: "";
		const right = !rightOwnsNumbers
			? ""
			: buildStatusRightGroup({
					model: modelName,
					effort: readEffortLevel(this.deps.pi as never),
					used: display.usedTokens ?? 0,
					contextWindow: display.contextWindow,
					cost: display.cost,
					pct: display.usedPercent,
					muted,
					dim: (t) => theme.fg("dim", t),
					sep,
				});
		return statusRowLayout(left, right, width);
	}

	private setFooterLine(ui: UiSlots, includeHints: boolean): void {
		ui.setWidget(
			"cc-footer",
			(_tui: unknown, theme: unknown) => ({
				invalidate() {},
				render: (width: number): string[] => this.renderFooterRows(width, theme as never, includeHints),
			}),
			{ placement: "belowEditor" },
		);
	}

	renderFooterRows(
		width: number,
		theme: { fg(c: string, s: string): string; bold(s: string): string },
		includeHints: boolean,
	): string[] {
		try {
			const rows = this.footerRows(width, theme, includeHints);
			this.lastGoodFooterRows = rows;
			return rows;
		} catch {
			if (this.lastGoodFooterRows && this.lastGoodFooterRows.length > 0) {
				return this.lastGoodFooterRows.map((line) => truncateToWidth(line, width, ""));
			}
			return [""];
		}
	}

	private footerRows(width: number, theme: { fg(c: string, s: string): string; bold(s: string): string }, includeHints: boolean): string[] {
		this.coreBus.retry();
		if (width !== this.statuslineWidth) {
			this.statuslineWidth = width;
			this.refreshStatusline();
		}
		const coreFooter = this.footerChannel.lines().map((line) => theme.fg("dim", line));
		return composeFooterLines({
			statuslineOn: this.statusLinePrefs.enabled,
			badgeOn: this.statusLinePrefs.badge,
			lines: this.statuslineSource ? this.statuslineSource.getRenderLines() : [],
			coreFooter,
			badgeText: (() => {
				if (!this.statusLinePrefs.badge) return "";
				const effort = readEffortLevel(this.deps.pi as never);
				return effort && effort !== "off" ? `${effortBadgeSymbol(effort)} ${effort} · /effort` : "";
			})(),
			badgePaint: (s) => theme.fg("muted", s),
			hints: includeHints ? this.footerLineText(theme as never, width) : "",
			width,
		});
	}

	private setFooterBlankLine(ui: UiSlots): void {
		ui.setFooter(() => ({
			invalidate() {},
			render(_width: number): string[] {
				return [];
			},
		}));
	}

	private footerLineText(theme: { fg(c: string, s: string): string }, width: number): string {
		const chip =
			this.deps.noticeChip
				? this.deps.noticeChip(theme as never)
				: noticeChipText(
						theme as never,
						this.noticeCenter.mode() === "quiet" ? this.noticeCenter.unread() : { errors: 0, warnings: 0 },
					);
		// pi-permission-modes publishes its live mode into this env var on
		// every setMode, so reading it at render time always reflects the
		// current mode.
		const status = this.deps.readPmStatus();
		const label = permissionModeLabel(
			status.mode || process.env.PERMISSION_MODES_INHERITED_MODE?.trim(),
			status.meta,
			(mode) => PM_MODE_PAINT[mode] ?? gray,
			gray,
		);
		const bgCount = this.deps.readBgShells();
		const bgPill =
			bgCount > 0
				? ` ${theme.fg("accent", `· ${bgCount === 1 ? "1 shell" : `${bgCount} shells`}`)}`
				: "";
		if (chip === "") {
			if (this.editorHasText()) return truncateToWidth(label, width, "");
			const hints = theme.fg("dim", "· ! for bash mode · ctrl+p model · ctrl+o tools");
			return truncateToWidth(`${label}${bgPill} ${hints}`, width);
		}
		const left = this.editorHasText()
			? label
			: `${label}${bgPill} ${theme.fg("dim", "· ! for bash mode · ctrl+p model · ctrl+o tools")}`;
		return pinnedRightLayout(left, chip, width);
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

	private ensureStatuslineRunner(): void {
		if (!this.statuslineOn() || this.statuslineSource) return;
		const command = this.statuslineCommand();
		this.statuslineSource =
			this.statusLinePrefs.command === "" && !this.statusLinePrefs.forceScript
				? this.deps.inProcessStatuslineFactory
					? this.deps.inProcessStatuslineFactory()
					: new InProcessStatusline({ cwd: process.cwd() })
				: this.deps.statuslineFactory
				? this.deps.statuslineFactory(command)
				: new StatuslineRunner({ command });
		this.statuslineSource.setOnUpdate(() => this.dockTui?.requestRender());
	}

	private teardownStatusline(): void {
		this.statuslineSource?.dispose();
		this.statuslineSource = null;
	}

	private refreshStatusline(): void {
		if (!this.statuslineSource) return;
		this.statuslineSource.request(this.buildStatuslineInput(), this.statuslineWidth || 100);
	}

	private buildStatuslineInput(): string {
		const effort = readEffortLevel(this.deps.pi as never);
		const display = this.displayUsage();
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
			{ cwd: process.cwd(), effort, usedPercent: display.usedPercent ?? undefined },
		);
	}

	private displayUsage(): DisplayUsage {
		return selectDisplayUsage({
			tracker: this.usageTracker.get(),
			core: this.deps.readCoreUsage(),
			hostContextWindow: this.currentContextWindow,
		});
	}

	onBusSnapshot(): void {
		const usage = this.deps.readCoreUsage();
		if (usage === this.lastSeenCoreUsage) return;
		this.lastSeenCoreUsage = usage;
		if (this.enabled) {
			this.refreshStatusline();
			this.requestRender();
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

	private accentFg(ui: UiSlots | null): (s: string) => string {
		try {
			const theme = ui?.theme;
			if (theme?.fg) return (s) => theme.fg("accent", s);
		} catch {
		}
		return (s) => s;
	}

	private cacheAccentAnsi(ui: UiSlots): void {
		try {
			const t = ui.theme;
			if (t?.fg) this.themeFg = (c, s) => t.fg(c, s);
			const seq = t?.fg?.("accent", "");
			if (typeof seq === "string" && seq.includes("38;")) {
				this.accentOpenAnsi = seq.slice(0, seq.indexOf("m") + 1);
				setEditorAccentOpen(this.accentOpenAnsi);
			}
		} catch {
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
