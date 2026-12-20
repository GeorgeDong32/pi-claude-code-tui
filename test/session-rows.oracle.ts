/*
This oracle owns the two rows an enabled session draws and the statusline refreshes it asks for.
It owns `extensions/lib/replica-session.ts#ReplicaSession.renderStatusRow`,
`extensions/lib/replica-session.ts#ReplicaSession.renderFooterRows`,
`extensions/lib/replica-session.ts#ReplicaSession.buildStatuslineInput`,
`extensions/lib/replica-session.ts#ReplicaSession.refreshStatusline` and
`extensions/lib/replica-session.ts#ReplicaSession.refreshStatuslineCoalesced` — with them, through
their call trees, `collectFrame`, `editorHasText`, `hostState`, `observeUsage`, `onUsagePoint`,
`onModelSelect`, `onRunSettled`, the compaction handlers, `statuslineCommand`,
`ensureStatuslineRunner` and `teardownStatusline`.

Laws:
- session-rows: For every frame an enabled session draws — through its public render methods or
  through the widgets it registered, the footer line below the editor — its status row and its
  footer rows are exactly what the package's pure renderer draws for a frame that reports the host
  as the host reports itself: the row width, the clock (the session's own when it has one, else
  the system's), the current model, the thinking effort, the usage (from the tracker the usage
  points feed from the session's branch, the core's usage when it publishes one, and the host's
  context window), the permission mode and its statistics, the background shells, the run as the
  run machine reports it, the statusline preferences and the script's lines, the notice chip (the
  unread notices while notices are quiet, else nothing), whether the editor has text and the core
  footer. Each drawing retries the core bus once and, through the tui the status row was last
  drawn with, asks for a redraw on every spinner tick and when a run ends. A published external
  dock's rows replace both, before any retry or refresh. When the host cannot be read, the session
  keeps the last good rows, cut to the row, or draws nothing — one blank footer row.
- statusline-refresh: For every trigger while the session is enabled — a model selected, a
  compaction started or ended, a run settled, a usage point other than the session's start, the
  footer drawn at a new width, a statusline setting changed, a core-bus snapshot with usage it has
  not seen — the statusline script is asked to redraw with the document of the current host state
  at the current width (100 before any width was drawn). Usage points in one tick coalesce into one
  redraw in the tick and one after it. While the session is disabled, they redraw nothing. A host
  that cannot be read redraws nothing, throws nothing, and is said so on the diagnostic log. The
  script is the saved command, the bundled default (spawned when forced, in process otherwise) when
  none is saved; a new command, or turning the statusline off, disposes the old source, and no
  source is built while a dock draws the footer.
Authority: test/replica-session.test.ts, `render wrappers: one coreBus.retry per render, dockTui
captured from the status render's tui, width change refreshes the statusline`, `SP3 D3:
message_end + agent_settled in one tick coalesce …`, `statusline prefs: on creates the in-process
source for the default command; custom commands use the spawn factory; off disposes`, `statusline:
the source and the script input follow the session cwd (ui.cwd) …`, `usage points keep the tracker
fed …`, `matrix: render with throwing deps and shrinking width — never throws, stays within width`;
README › Status line ("Refreshes happen asynchronously on session events, model changes,
compaction, terminal resizing, and configuration changes") and › Notices; docs/ARCHITECTURE.md
§3–§5; AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 1, 3.

```ts
session.onSessionStart(slots)                       // enabled: the source is created, nothing is asked yet (no width drawn)
session.renderFooterRows(120, theme, true, tui)     // the rows of the pure renderer for the host's state; the script is asked at width 120
h.setHost({ … }); session.onModelSelect({ name: "Opus" }) // one more request, its document naming Opus
session.onUsagePoint("message_end"); session.onUsagePoint("agent_end") // one request now, one after the tick
h.deps.host.throws = true; session.onUsagePoint("message_end") // nothing asked, nothing thrown, one line on the diagnostic log
```

A history is chosen by: the statusline preference the session starts with (the bundled default, a
custom command, the bundled default forced through a spawned script, or off); whether the host is
read through the package's own reader from the fakes (the thinking level, the branch's usage, the
core's usage, the model's context window) or handed over as it is; whether the session has its own
clock (running twice as fast as the system's, so the two are told apart); and whether the notice
chip comes from the package's notice center or from a dependency. Then a run of operations:
enabling the session, disabling it, starting and settling a run, starting, ending and failing a
compaction, the footer mode switching, time passing (the spinner's clock), a model selected, the
host's effort, usage, permission mode, shells and core footer changing (or, read through the
reader, the thinking level and the branch's last usage changing), text typed in the editor (or the
editor failing to say), a notice posted in compact or quiet mode, notices read, the script's lines
and persistent error, the host becoming unreadable (with an Error or a string), usage points (one
to three in a tick), a core-bus snapshot, a statusline setting, a dock published or withdrawn,
a drawing of both rows at a width (through the public methods, with or without a tui, or through
the registered widgets), and a redraw requested.

The model keeps the session's state as the laws above describe it — the run as the run machine
keeps it (a verb, a start, a spinner advanced by each 200 ms tick, a completion line when a run
of at least a second ends), the tracker as the usage points feed it, the refreshes as they
coalesce — and, for a drawing, hands its frame to the package's pure renderer, which
`test/status-frame.oracle.ts` judges on its own. The driver runs the session on the harness's
recording fakes with the oracle's clock, and after each operation lets the tick's immediates run,
so a coalesced redraw is seen in the step that asked for it.

Limits: what the footer mode, the tool rows, the thinking look, the header and the editor do is
`test/session-lifecycle.oracle.ts`'s (a model selected is seen here through the status row and the
document, not through the header's label); the compaction hush's timers and the host's stock slots
are `test/replica-session.oracle.ts`'s; the dock's own rows are `test/external-dock.oracle.ts`'s. A
row is drawn only while the session is enabled, as only then is anything registered to draw it.
The core footer's lines arrive through the core bus's channel, which the harness's fake bus never
feeds: the channel is `test/core-bus.test.ts`'s. The harness always injects the script source's
factory, so the runner the session builds without one (`new StatuslineRunner({ command, cwd,
shellPath })`) is never reached here: it takes the shellPath the factory is judged on above, and
its own behaviour is `test/statusline-protocol.oracle.ts`'s. The completion line's clock is the machine's
local time, as the user reads it.

Guards every legal history finds redundant, each because another guard already gives the same
result: while the session is disabled, a model selected, a run settled, a compaction ended or a
bus snapshot changes nothing a later step can see — the next enable reads the model off the slots
again, `halt()` has already stopped the run, the usage point's own guard returns, and the dock tui
and the source are gone; a redraw deferred to the next tick finds no source after a disable, since
the release tears it down; an editor or a statusline source is absent only while disabled, where
nothing draws or refreshes; a script with lines but no source exists only under a dock, which
returns before the frame is collected; a good row set is never empty; the catch of a failing editor
returns false, which the frame reads only as "no text".
*/

import { differs, oracleProperty, pass, useOracleClock, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import { truncateToWidth } from "@earendil-works/pi-tui";
import fc from "fast-check";
import { vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderFooterRows as renderFooterFrame, renderStatusRow as renderStatusFrame, type StatusFrame, type StatusTheme } from "../extensions/lib/cc-status-line.ts";
import type { DisplayUsage, PmStatus } from "../extensions/lib/host-status.ts";
import { clearExternalDock, publishExternalDock } from "../extensions/lib/external-dock.ts";
import { DEFAULT_STATUSLINE_SCRIPT } from "../extensions/lib/statusline-default-script.ts";
import { diagLog, setupSession, type HostPatch } from "./support/replica-session-harness.ts";

type Point = "message_end" | "agent_settled" | "session_start" | "session_tree" | "session_compact";
type Prefs = "default" | "custom" | "forced" | "off";
type Setting = "on" | "off" | "badge on" | "badge off" | "set echo x" | "" | "bogus";
type HostRead = "patched" | "real" | "bare";

type Op =
	| { op: "start" }
	| { op: "enable" }
	| { op: "disable" }
	| { op: "pointThenDisable"; point: Point; times: number }
	| { op: "pointDisableEnable" }
	| { op: "startDisable" }
	| { op: "startNative" }
	| { op: "runStart" }
	| { op: "runSettled" }
	| { op: "compactionStart" }
	| { op: "compactionEnd" }
	| { op: "compactionFailed" }
	| { op: "advance"; ms: number }
	| { op: "model"; name: number; withProvider: boolean; window: number | "none" }
	| { op: "effort"; level: number }
	| { op: "usage"; shape: number }
	| { op: "pm"; mode: number; stats: number; shells: number }
	| { op: "core"; lines: number }
	| { op: "editor"; chars: number; blank: boolean; throws: boolean }
	| { op: "chip"; chars: number }
	| { op: "notice"; level: "error" | "warning"; quiet: boolean }
	| { op: "markRead" }
	| { op: "script"; lines: number; error: boolean }
	| { op: "host"; throws: boolean; thrown: "error" | "string" }
	| { op: "usagePoint"; point: Point; times: number }
	| { op: "bus"; usage: number }
	| { op: "statusline"; setting: Setting }
	| { op: "footerMode"; native: boolean }
	| { op: "dock"; on: boolean }
	| { op: "requestRender" }
	| { op: "render"; width: number; bare: boolean }
	| { op: "draw"; width: number };

interface History {
	prefs: Prefs;
	shellPath: "none" | "configured";
	hostRead: HostRead;
	clock: "date" | "dep";
	chip: "dep" | "default";
	ops: Op[];
}

interface Document {
	model: { display_name: string; id: string };
	workspace: { current_dir: string; project_dir: string };
	context_window: { context_window_size: number; current_usage: { input_tokens: number; output_tokens: number }; total_input_tokens: number; total_output_tokens: number; used_percentage: number; remaining_percentage: number };
	pi: { cost_usd: number; effort: string; provider: string };
}

interface Sources {
	created: string[];
	/** The shellPath each spawned runner was built with, as the session read it off the settings. */
	shellPaths: Array<string | undefined>;
	inProcess: number;
	disposed: number;
}

interface Step {
	status: string[] | null;
	footer: string[] | null;
	placement: "belowEditor" | null;
	blank: string[] | null;
	requests: number;
	lastRequest: { document: Document | { notJson: string }; width: number } | null;
	busRetries: number;
	sources: Sources;
	silence: number;
	diag: string[];
	redraws: Record<"a" | "b", number>;
	renderTarget: "a" | "b" | null;
	setting: { result: string | null; prefs: { enabled: boolean; command: string; badge: boolean; forceScript: boolean } | null } | null;
	footerRegistrations: number;
	error: string | null;
	states: string[];
}

interface Expected {
	steps: Step[];
}

// The observation's encoding: every theme colour is its own SGR code, so a row carries its text and its colours.
const CODES: Record<string, number> = { accent: 31, dim: 2, muted: 90, borderAccent: 94, error: 91, warning: 93 };
const theme: StatusTheme = { fg: (c, s) => `\x1b[${CODES[c] ?? 97}m${s}\x1b[39m`, bold: (s) => `\x1b[1m${s}\x1b[22m` };

const T0 = Date.UTC(2026, 0, 15, 10, 8, 0);
const TICK_MS = 200;
const CWD = "/tmp/proj";
const MODEL = { name: "GLM 5.3", provider: "zai" };
const NAMES = ["", "Opus", "GPT-5", "Nova"];
const WINDOWS = [0, 1000, 200_000];
const EFFORTS = [undefined, "low", "high"] as const;
const MODES = ["", "ask", "plan", "custom"] as const;
const STATS = ["", "$0.04 · 23% ctx · ↑1k"] as const;
const SCRIPT_LINES = [["a"], ["a", "b"], ["a", "b", "c"]] as const;
const SETTINGS: ReadonlyArray<Setting> = ["on", "off", "badge on", "badge off", "set echo x", "", "bogus"];
const POINTS: ReadonlyArray<Point> = ["message_end", "agent_settled", "session_start", "session_tree", "session_compact"];
const PREFS_JSON: Record<Prefs, string> = {
	default: JSON.stringify({ statusLine: { enabled: true } }),
	custom: JSON.stringify({ statusLine: { enabled: true, command: "echo hi" } }),
	forced: JSON.stringify({ statusLine: { enabled: true, forceScript: true } }),
	off: "{}",
};

interface Tracker {
	used: number;
	cost: number;
	lastInput: number;
	lastOutput: number;
	totalInput: number;
	totalOutput: number;
}

const ZERO: Tracker = { used: 0, cost: 0, lastInput: 0, lastOutput: 0, totalInput: 0, totalOutput: 0 };
// What one assistant message at the end of the branch carries; shape 0 is a branch without usage.
const MESSAGE_USAGE = [null, { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, cost: 0.042 }, { input: 1500, output: 300, cacheRead: 200, cacheWrite: 50, cost: 0.02 }, { input: 7, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.004 }] as const;
const trackerOf = (shape: number): Tracker => {
	const u = MESSAGE_USAGE[shape];
	if (!u) return { ...ZERO };
	return { used: u.input + u.output + u.cacheRead + u.cacheWrite, cost: u.cost, lastInput: u.input, lastOutput: u.output, totalInput: u.input, totalOutput: u.output };
};
// What the core publishes on its bus: none, without ctx fields, with a ctx percentage.
const CORE = [null, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 }, { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.5, ctxPercent: 40, ctxTokens: 700 }] as const;
const clamp = (v: number): number => Math.min(100, Math.max(0, Math.round(v)));
// The package's own reading of the usage, as its reader states it: the core's numbers when it publishes them, else the tracker's.
interface CoreUsage {
	input: number;
	output: number;
	cacheRead: number;
	cost: number;
	ctxPercent?: number;
	ctxTokens?: number;
}
const usageOf = (tracker: Tracker, core: CoreUsage | null, hostWindow: number): DisplayUsage => {
	if (core) {
		let usedPercent: number | null;
		let usedTokens: number | null;
		let ctxWindow: number;
		if (typeof core.ctxPercent === "number") {
			usedPercent = clamp(core.ctxPercent);
			usedTokens = typeof core.ctxTokens === "number" ? core.ctxTokens : null;
			ctxWindow = hostWindow;
		} else if (typeof core.ctxTokens === "number") {
			ctxWindow = hostWindow;
			usedPercent = ctxWindow > 0 ? clamp((core.ctxTokens / ctxWindow) * 100) : null;
			usedTokens = typeof core.ctxTokens === "number" ? core.ctxTokens : null;
		} else {
			usedPercent = hostWindow > 0 && tracker.used > 0 ? clamp((tracker.used / hostWindow) * 100) : null;
			usedTokens = tracker.used > 0 ? tracker.used : null;
			ctxWindow = hostWindow;
		}
		return { cost: core.cost, usedPercent, usedTokens, contextWindow: ctxWindow, totalInput: core.input, totalOutput: core.output, structured: { input: core.input, output: core.output, cacheRead: core.cacheRead, tps: 0 } };
	}
	const basis = hostWindow > 0 && tracker.used > 0 ? (tracker.used / hostWindow) * 100 : null;
	return { cost: tracker.cost, usedPercent: basis !== null ? clamp(basis) : null, usedTokens: tracker.used > 0 ? tracker.used : null, contextWindow: hostWindow, totalInput: tracker.totalInput, totalOutput: tracker.totalOutput, structured: null };
};
const usages: DisplayUsage[] = [
	{ cost: 0, usedPercent: null, usedTokens: null, contextWindow: 0, totalInput: 0, totalOutput: 0, structured: null },
	{ cost: 0.042, usedPercent: 23, usedTokens: 46_000, contextWindow: 200_000, totalInput: 9000, totalOutput: 2100, structured: null },
	{ cost: 0.02, usedPercent: null, usedTokens: 1000, contextWindow: 1000, totalInput: 5000, totalOutput: 500, structured: { input: 1500, output: 300, cacheRead: 200, tps: 40.2 } },
	{ cost: 0.004, usedPercent: 130, usedTokens: 999_999, contextWindow: 1_000_000, totalInput: 1, totalOutput: 2, structured: null },
];
const DOCK_ROWS = { status: ["dock status"], footer: ["dock footer"] };

const opArb: fc.Arbitrary<Op> = fc.oneof(
	fc.record({ op: fc.constant("start" as const) }),
	fc.record({ op: fc.constant("enable" as const) }),
	fc.record({ op: fc.constant("disable" as const) }),
	fc.record({ op: fc.constant("pointThenDisable" as const), point: fc.constantFrom(...POINTS), times: fc.integer({ min: 1, max: 3 }) }),
	fc.record({ op: fc.constant("pointDisableEnable" as const) }),
	fc.record({ op: fc.constant("startDisable" as const) }),
	fc.record({ op: fc.constant("startNative" as const) }),
	fc.record({ op: fc.constant("runStart" as const) }),
	fc.record({ op: fc.constant("runSettled" as const) }),
	fc.record({ op: fc.constant("compactionStart" as const) }),
	fc.record({ op: fc.constant("compactionEnd" as const) }),
	fc.record({ op: fc.constant("compactionFailed" as const) }),
	fc.record({ op: fc.constant("advance" as const), ms: fc.constantFrom(0, 150, 200, 450, 1000, 2600) }),
	fc.record({ op: fc.constant("model" as const), name: fc.nat({ max: 4 }), withProvider: fc.boolean(), window: fc.oneof(fc.nat({ max: 2 }), fc.constant("none" as const)) }),
	fc.record({ op: fc.constant("effort" as const), level: fc.nat({ max: 2 }) }),
	fc.record({ op: fc.constant("usage" as const), shape: fc.nat({ max: 3 }) }),
	fc.record({ op: fc.constant("pm" as const), mode: fc.nat({ max: 3 }), stats: fc.nat({ max: 1 }), shells: fc.nat({ max: 2 }) }),
	fc.record({ op: fc.constant("core" as const), lines: fc.nat({ max: 2 }) }),
	fc.record({ op: fc.constant("editor" as const), chars: fc.nat({ max: 4 }), blank: fc.boolean(), throws: fc.boolean() }),
	fc.record({ op: fc.constant("chip" as const), chars: fc.nat({ max: 6 }) }),
	fc.record({ op: fc.constant("notice" as const), level: fc.constantFrom("error" as const, "warning" as const), quiet: fc.boolean() }),
	fc.record({ op: fc.constant("markRead" as const) }),
	fc.record({ op: fc.constant("script" as const), lines: fc.nat({ max: 2 }), error: fc.boolean() }),
	fc.record({ op: fc.constant("host" as const), throws: fc.boolean(), thrown: fc.constantFrom("error" as const, "string" as const) }),
	fc.record({ op: fc.constant("usagePoint" as const), point: fc.constantFrom(...POINTS), times: fc.integer({ min: 1, max: 3 }) }),
	fc.record({ op: fc.constant("bus" as const), usage: fc.nat({ max: 2 }) }),
	fc.record({ op: fc.constant("statusline" as const), setting: fc.constantFrom(...SETTINGS) }),
	fc.record({ op: fc.constant("footerMode" as const), native: fc.boolean() }),
	fc.record({ op: fc.constant("dock" as const), on: fc.boolean() }),
	fc.record({ op: fc.constant("requestRender" as const) }),
	fc.record({ op: fc.constant("render" as const), width: fc.constantFrom(8, 40, 120, 240), bare: fc.boolean() }),
	fc.record({ op: fc.constant("draw" as const), width: fc.constantFrom(8, 40, 120, 240) }),
);

const historyArb: fc.Arbitrary<History> = fc.record({
	prefs: fc.constantFrom<Prefs>("default", "custom", "forced", "off"),
	shellPath: fc.constantFrom<History["shellPath"]>("none", "configured"),
	hostRead: fc.constantFrom<History["hostRead"]>("patched", "real", "bare"),
	clock: fc.constantFrom<History["clock"]>("date", "dep"),
	chip: fc.constantFrom<History["chip"]>("dep", "default"),
	ops: fc.array(opArb, { minLength: 1, maxLength: 9 }),
});

// Model ---------------------------------------------------------------------------------------------

interface State {
	h: History;
	enabled: boolean;
	native: boolean;
	fakeNow: number;
	now: number;
	modelName: string;
	provider: string;
	ctxWindow: number;
	level: string | undefined;
	tracker: Tracker;
	branchShape: number;
	core: (typeof CORE)[number];
	effort: string | undefined;
	usage: DisplayUsage;
	pm: PmStatus;
	shells: number;
	coreLines: string[];
	chipDep: string;
	quiet: boolean;
	unread: { errors: number; warnings: number };
	editorText: string;
	editorThrows: boolean;
	scriptLines: string[];
	scriptError: boolean;
	hostThrows: boolean;
	thrown: "error" | "string";
	dock: boolean;
	run: { running: boolean; compacting: boolean; spinnerIdx: number; runStart: number; verb: string; lastWorkedLine: string; ticking: boolean; tickStart: number };
	prefs: { enabled: boolean; badge: boolean; command: string; forceScript: boolean };
	source: "none" | "in-process" | "spawned";
	statuslineWidth: number;
	requests: { document: Document | { notJson: string }; width: number }[];
	busRetries: number;
	sources: Sources;
	lastSeenCore: unknown;
	lastGoodStatus: string[] | null;
	lastGoodFooter: string[] | null;
	silence: number;
	diag: string[];
	redraws: Record<"a" | "b", number>;
	dockTui: "a" | "b" | null;
	footerRegistrations: number;
	setting: { result: string | null; prefs: { enabled: boolean; command: string; badge: boolean; forceScript: boolean } | null } | null;
	/** What the preferences file holds under statusLine: what the session was started with, or the last setting saved. */
	saved: { enabled: boolean; command: string; badge: boolean; forceScript: boolean } | null;
}

const initialState = (h: History): State => ({
	h,
	enabled: false,
	native: false,
	fakeNow: T0,
	now: T0,
	modelName: MODEL.name,
	provider: MODEL.provider,
	ctxWindow: WINDOWS[2]!,
	level: "medium",
	tracker: { ...ZERO },
	branchShape: 0,
	core: null,
	effort: undefined,
	usage: usages[0]!,
	pm: { workingStats: "", mode: "" },
	shells: 0,
	coreLines: [],
	chipDep: "",
	quiet: false,
	unread: { errors: 0, warnings: 0 },
	editorText: "",
	editorThrows: false,
	scriptLines: [],
	scriptError: false,
	hostThrows: false,
	thrown: "error",
	dock: false,
	run: { running: false, compacting: false, spinnerIdx: 0, runStart: 0, verb: "Baking", lastWorkedLine: "", ticking: false, tickStart: 0 },
	prefs: { enabled: h.prefs !== "off", badge: true, command: h.prefs === "custom" ? "echo hi" : "", forceScript: h.prefs === "forced" },
	source: "none",
	statuslineWidth: 0,
	requests: [],
	busRetries: 0,
	sources: { created: [], shellPaths: [], inProcess: 0, disposed: 0 },
	lastSeenCore: null,
	lastGoodStatus: null,
	lastGoodFooter: null,
	silence: 0,
	diag: [],
	redraws: { a: 0, b: 0 },
	dockTui: null,
	footerRegistrations: 0,
	setting: null,
	saved: (JSON.parse(PREFS_JSON[h.prefs]) as { statusLine?: { enabled: boolean; command: string; badge: boolean; forceScript: boolean } }).statusLine ?? null,
});

const observe = (s: State): void => {
	s.tracker = trackerOf(s.branchShape);
};
// Read through the package's reader: from the tracker, the core's usage and the thinking level (the level the harness fixes when nothing steers it).
const readerUsed = (s: State): boolean => s.h.hostRead !== "patched";
const hostUsage = (s: State): DisplayUsage => (readerUsed(s) ? usageOf(s.tracker, s.h.hostRead === "real" ? (s.core as CoreUsage | null) : null, s.ctxWindow) : s.usage);
const hostEffort = (s: State): string | undefined => (s.h.hostRead === "real" ? s.level : s.h.hostRead === "bare" ? "medium" : s.effort);
// The reader falls back to the inherited-mode env var when nothing publishes a mode (AGENTS constraint 9 names the switch).
const ENV_MODE = process.env.PERMISSION_MODES_INHERITED_MODE?.trim() ?? "";
const hostPm = (s: State): PmStatus => (readerUsed(s) ? { workingStats: "", mode: ENV_MODE } : s.pm);
const hostShells = (s: State): number => (readerUsed(s) ? 0 : s.shells);
const hostCore = (s: State): string[] => (readerUsed(s) ? [] : s.coreLines);
const chipOf = (s: State): string => {
	if (s.h.chip === "dep") return s.chipDep;
	const total = s.unread.errors + s.unread.warnings;
	if (!s.quiet || total <= 0) return "";
	return theme.fg(s.unread.errors > 0 ? "error" : "warning", `⚠ ${total} notice${total === 1 ? "" : "s"} · /notice`);
};

const frameOf = (s: State, width: number): StatusFrame => ({
	width,
	now: s.now,
	modelName: s.modelName,
	effort: hostEffort(s),
	usage: hostUsage(s),
	pm: hostPm(s),
	bgShells: hostShells(s),
	run: { running: s.run.running, compacting: s.run.compacting, spinnerIdx: s.run.spinnerIdx, runStart: s.run.runStart, verb: s.run.verb, lastWorkedLine: s.run.lastWorkedLine },
	statusline: { on: s.prefs.enabled, badge: s.prefs.badge, lines: hasSource(s) ? s.scriptLines : [], hasOutput: s.prefs.enabled && !s.scriptError && s.scriptLines.length > 0 },
	noticeChip: chipOf(s),
	editorHasText: s.enabled && !s.editorThrows && s.editorText.trim().length > 0,
	coreFooter: hostCore(s),
});

const documentOf = (s: State): Document => {
	const u = hostUsage(s);
	const used = u.usedTokens ?? 0;
	const usedPct = u.usedPercent ?? (u.contextWindow > 0 ? Math.min(100, Math.round((used / u.contextWindow) * 100)) : 0);
	return {
		model: { display_name: s.modelName || "no model", id: s.provider ? `${s.provider}/${s.modelName || "model"}` : s.modelName },
		workspace: { current_dir: CWD, project_dir: CWD },
		context_window: { context_window_size: u.contextWindow, current_usage: { input_tokens: s.tracker.lastInput, output_tokens: s.tracker.lastOutput }, total_input_tokens: u.totalInput, total_output_tokens: u.totalOutput, used_percentage: usedPct, remaining_percentage: 100 - usedPct },
		pi: { cost_usd: u.cost, effort: hostEffort(s) ?? "", provider: s.provider },
	};
};

const hasSource = (s: State): boolean => s.source !== "none";
// Only the harness's reader can be made unreadable; the package's own reader reads what the fakes hold.
const unreadable = (s: State): boolean => s.hostThrows && s.h.hostRead !== "bare";
// A refresh with an unreadable host asks for nothing, throws nothing, and is said so on the diagnostic log.
const refresh = (s: State): void => {
	if (!hasSource(s)) return;
	if (unreadable(s)) {
		s.diag.push(`[claude-tui] statusline refresh skipped: ${s.thrown === "error" ? "stale bus" : "stale string"}`);
		return;
	}
	s.requests.push({ document: documentOf(s), width: s.statuslineWidth || 100 });
};
const ensureSource = (s: State): void => {
	if (s.dock || !s.enabled || !s.prefs.enabled || hasSource(s)) return;
	if (s.prefs.command === "" && !s.prefs.forceScript) {
		s.source = "in-process";
		s.sources.inProcess++;
	} else {
		s.source = "spawned";
		s.sources.created.push(s.prefs.command === "" ? DEFAULT_STATUSLINE_SCRIPT : s.prefs.command);
		s.sources.shellPaths.push(s.h.shellPath === "configured" ? CONFIGURED_SHELL : undefined);
	}
};
const teardown = (s: State): void => {
	if (!hasSource(s)) return;
	s.sources.disposed++;
	s.source = "none";
};
const release = (s: State): void => {
	if (!s.enabled) return;
	s.enabled = false;
	s.run.running = false;
	s.run.ticking = false;
	teardown(s);
	s.lastGoodStatus = null;
	s.lastGoodFooter = null;
	s.dockTui = null;
};
const startTick = (s: State): void => {
	s.run.ticking = true;
	s.run.tickStart = s.fakeNow;
};
const stopTick = (s: State): void => {
	s.run.ticking = false;
};
const redraw = (s: State): void => {
	if (s.dockTui) s.redraws[s.dockTui]++;
};
const clock = (ms: number): string => {
	const sec = Math.round(ms / 1000);
	return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
};
// The redraw after the tick is asked for only while the session stays enabled: a release withdraws it.
const usagePoint = (s: State, point: Point, times: number, deferred = true): void => {
	if (!s.enabled) return;
	observe(s);
	if (point === "session_start") return;
	refresh(s);
	if (times >= 2 && deferred) refresh(s);
};
// Stopping a compaction asks for a redraw whether or not one was under way.
const compactionEnd = (s: State, failed: boolean): void => {
	s.run.compacting = false;
	if (!s.run.running) stopTick(s);
	redraw(s);
	if (!failed && s.enabled) usagePoint(s, "session_compact", 1);
};
const advance = (s: State, ms: number): void => {
	if (s.run.ticking) {
		const before = Math.floor((s.fakeNow - s.run.tickStart) / TICK_MS);
		const after = Math.floor((s.fakeNow + ms - s.run.tickStart) / TICK_MS);
		const ticks = Math.max(0, after - before);
		s.run.spinnerIdx += ticks;
		for (let i = 0; i < ticks; i++) redraw(s);
	}
	s.fakeNow += ms;
	s.now = s.h.clock === "dep" ? s.now + 2 * ms : s.fakeNow;
};
const widgets = (s: State): { status: boolean; footer: boolean } => ({ status: s.enabled && !s.native, footer: s.enabled });
// Every enable reads the model, its provider and its context window off the slots it was enabled with.
const readModelOffSlots = (s: State): void => {
	s.modelName = MODEL.name;
	s.provider = MODEL.provider;
	s.ctxWindow = WINDOWS[2]!;
};
const startSession = (s: State): void => {
	if (s.enabled) release(s);
	s.enabled = true;
	readModelOffSlots(s);
	observe(s);
	ensureSource(s);
	if (s.statuslineWidth > 0) refresh(s);
	s.busRetries += 1;
	s.footerRegistrations += 1;
};
const enableDirectly = (s: State): void => {
	if (s.enabled) release(s);
	s.enabled = true;
	readModelOffSlots(s);
	ensureSource(s);
	if (s.statuslineWidth > 0) refresh(s);
	s.footerRegistrations += 1;
};

const step = (s: State, op: Op): string[] => {
	const states: string[] = [];
	switch (op.op) {
		case "start":
			startSession(s);
			states.push("enabled");
			if (s.source === "spawned") states.push(s.h.shellPath === "configured" ? "shell-path" : "shell-default");
			break;
		case "enable":
			// enable() alone feeds no tracker and retries no bus: what the session kept while disabled shows.
			enableDirectly(s);
			states.push("enabled-directly");
			if (s.source === "spawned") states.push(s.h.shellPath === "configured" ? "shell-path" : "shell-default");
			break;
		case "pointDisableEnable":
			// All in one tick: the deferred redraw is withdrawn by the release, the enable builds a new source.
			usagePoint(s, "message_end", 2, false);
			release(s);
			enableDirectly(s);
			states.push("point-disable-enable");
			break;
		case "startDisable":
			startSession(s);
			release(s);
			states.push("start-disable");
			break;
		case "startNative":
			// The native footer switched on in the enable's own tick: the status widget's requeue must then leave it withdrawn.
			startSession(s);
			s.native = true;
			s.footerRegistrations += 1;
			states.push("start-native");
			break;
		case "disable":
			release(s);
			states.push("disabled");
			break;
		case "pointThenDisable":
			usagePoint(s, op.point, op.times, false);
			release(s);
			states.push("point-then-disabled");
			break;
		case "runStart":
			if (!s.enabled) break;
			s.run.lastWorkedLine = "";
			s.run.running = true;
			s.run.runStart = s.now;
			stopTick(s);
			startTick(s);
			states.push("running");
			break;
		case "runSettled":
			if (!s.enabled) break;
			stopTick(s);
			s.run.running = false;
			if (s.run.runStart !== 0) {
				const elapsed = s.now - s.run.runStart;
				s.run.runStart = 0;
				if (elapsed >= 1000) {
					const end = new Date(s.now);
					s.run.lastWorkedLine = `✻ Baked for ${clock(elapsed)} · ${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
					redraw(s);
					states.push("completion-line");
				}
			}
			usagePoint(s, "agent_settled", 1);
			break;
		case "compactionStart":
			if (!s.enabled) break;
			refresh(s);
			s.run.compacting = true;
			if (!s.run.ticking) startTick(s);
			if (!s.native) s.silence += 1;
			states.push("compacting");
			break;
		case "compactionEnd":
		case "compactionFailed":
			compactionEnd(s, op.op === "compactionFailed");
			states.push(s.enabled ? "compaction-ended" : "compaction-ended-disabled");
			break;
		case "advance":
			advance(s, op.ms);
			break;
		case "model":
			if (!s.enabled) break;
			// Name 4 is no model at all.
			s.modelName = op.name === 4 ? "" : (NAMES[op.name]! || "id-1");
			s.provider = op.name === 4 ? "" : op.withProvider ? "prov" : "";
			s.ctxWindow = op.name === 4 || op.window === "none" ? 0 : WINDOWS[op.window]!;
			refresh(s);
			states.push(op.name === 4 ? "model-cleared" : op.window === "none" ? "model-no-window" : "model-selected");
			break;
		case "effort":
			if (s.h.hostRead === "real") s.level = EFFORTS[op.level];
			else if (s.h.hostRead === "patched") s.effort = EFFORTS[op.level];
			states.push("effort");
			break;
		case "usage":
			if (readerUsed(s as State)) s.branchShape = op.shape;
			else s.usage = usages[op.shape]!;
			states.push(op.shape === 2 ? "structured-usage" : op.shape === 1 ? "usage" : op.shape === 3 ? "tiny-usage" : "zero-usage");
			break;
		case "pm":
			s.pm = { workingStats: STATS[op.stats]!, mode: MODES[op.mode]!, ...(op.mode === 2 ? { meta: { plan: { icon: "⏸", label: "Plan" } } } : {}) } as PmStatus;
			s.shells = op.shells;
			if (op.mode !== 0) states.push("mode");
			if (op.shells > 0) states.push("shells");
			break;
		case "core":
			s.coreLines = op.lines === 0 ? [] : op.lines === 1 ? ["core: goal"] : ["core: goal", "core: 2"];
			if (op.lines > 0) states.push("core-footer");
			break;
		case "editor":
			s.editorText = op.blank ? "   " : "x".repeat(op.chars);
			s.editorThrows = op.throws;
			states.push(op.throws ? "editor-fails" : op.chars > 0 && !op.blank ? "typed-text" : "empty-editor");
			break;
		case "chip":
			s.chipDep = "c".repeat(op.chars);
			if (op.chars > 0) states.push("chip");
			break;
		case "notice":
			s.quiet = op.quiet;
			if (op.quiet) s.unread[op.level === "error" ? "errors" : "warnings"] += 1;
			states.push(op.quiet ? "quiet-notice" : "compact-notice");
			break;
		case "markRead":
			s.unread = { errors: 0, warnings: 0 };
			states.push("notices-read");
			break;
		case "script":
			s.scriptLines = [...SCRIPT_LINES[op.lines]!];
			s.scriptError = op.error;
			if (op.lines > 0) states.push(op.error ? "script-error" : "script-lines");
			break;
		case "host":
			s.hostThrows = op.throws;
			s.thrown = op.thrown;
			states.push(op.throws ? (op.thrown === "string" ? "host-unreadable-string" : "host-unreadable") : "host-readable");
			break;
		case "usagePoint":
			usagePoint(s, op.point, op.times);
			states.push(!s.enabled ? "point-while-disabled" : op.point === "session_start" ? "session-start-point" : op.times >= 2 ? "coalesced-points" : "usage-point");
			break;
		case "bus": {
			// The bare reader sees no core: nothing publishes on the store it reads.
			const core = s.h.hostRead === "bare" ? null : CORE[op.usage];
			s.core = core;
			if (core === s.lastSeenCore || unreadable(s)) break;
			s.lastSeenCore = core;
			if (s.enabled) {
				refresh(s);
				redraw(s);
				states.push("bus-snapshot");
			}
			break;
		}
		case "statusline": {
			// An argument the command does not know changes nothing and says so with null.
			if (op.setting === "bogus") {
				s.setting = { result: null, prefs: s.saved ? { ...s.saved } : null };
				states.push("statusline-rejected");
				break;
			}
			const p = s.prefs;
			const before = p.enabled;
			if (op.setting === "on" || op.setting === "off" || op.setting === "") {
				p.enabled = op.setting === "" ? !p.enabled : op.setting === "on";
				if (!p.enabled) teardown(s);
			} else if (op.setting === "badge on") p.badge = true;
			else if (op.setting === "badge off") p.badge = false;
			else {
				p.command = "echo x";
				p.enabled = true;
				teardown(s);
			}
			void before;
			if (s.enabled) {
				const had = hasSource(s);
				ensureSource(s);
				if (!had && s.source === "spawned") states.push(s.h.shellPath === "configured" ? "shell-path" : "shell-default");
				refresh(s);
				s.footerRegistrations += 1;
			}
			s.saved = { ...p };
			s.setting = { result: `Statusline ${p.enabled ? "on" : "off"}${op.setting.startsWith("badge") ? ` — badge ${p.badge ? "on" : "off"}` : ""}${op.setting.startsWith("set ") ? ` — command: ${p.command}` : ""}`, prefs: { ...p } };
			states.push(op.setting === "" ? "statusline-toggled" : "statusline-setting");
			break;
		}
		case "footerMode":
			s.native = op.native;
			if (s.enabled) s.footerRegistrations += 1;
			states.push("footer-mode");
			break;
		case "dock":
			s.dock = op.on;
			states.push(op.on ? "docked" : "undocked");
			break;
		case "requestRender":
			redraw(s);
			states.push("redraw-requested");
			break;
		case "render":
		case "draw": {
			const w = op.op === "draw" ? widgets(s) : { status: s.enabled, footer: s.enabled };
			if (!w.status || !w.footer) {
				states.push(op.op === "draw" ? "draw-without-widgets" : "render-while-disabled");
				break;
			}
			if (op.op === "draw") states.push("draw");
			else states.push("render");
			s.dockTui = "a";
			if (op.op === "render" && !op.bare) s.dockTui = "b";
			if (!s.dock) {
				s.busRetries += 2;
				if (op.width !== s.statuslineWidth) {
					s.statuslineWidth = op.width;
					refresh(s);
					states.push("new-width");
				}
				if (unreadable(s)) states.push("unreadable-draw");
				else {
					states.push("drawn");
					if (s.run.compacting) states.push("compacting-draw");
					if (s.scriptLines.length > 0 && s.prefs.enabled && !s.scriptError && hasSource(s)) states.push("script-owns-footer");
				}
			} else states.push("docked-draw");
			break;
		}
	}
	return states;
};

// The blank line the compact layout registers in pi's footer slot; pi's own footer (null) under the native mode.
const blankOf = (s: State): string[] | null => (s.enabled && !s.native ? [] : null);
const drawn = (s: State, op: Extract<Op, { op: "render" | "draw" }>): Pick<Step, "status" | "footer" | "placement" | "blank"> => {
	const blank = op.op === "draw" ? blankOf(s) : null;
	const none = { status: null, footer: null, placement: null, blank };
	const w = op.op === "draw" ? widgets(s) : { status: s.enabled, footer: s.enabled };
	if (!w.status || !w.footer) return none;
	const placement = op.op === "draw" ? "belowEditor" : null;
	if (s.dock) return { ...DOCK_ROWS, placement, blank };
	if (unreadable(s)) {
		const cut = (rows: string[] | null, fallback: string[]): string[] => (rows && rows.length > 0 ? rows.map((line) => truncateToWidth(line, op.width, "")) : fallback);
		return { status: cut(s.lastGoodStatus, []), footer: cut(s.lastGoodFooter, [""]), placement, blank };
	}
	const frame = frameOf(s, op.width);
	const status = renderStatusFrame(frame, theme);
	const footer = renderFooterFrame(frame, theme, true);
	s.lastGoodStatus = status;
	s.lastGoodFooter = footer;
	return { status, footer, placement, blank };
};

const observeStep = (s: State, before: { requests: number; busRetries: number; silence: number; diag: number; redraws: Record<"a" | "b", number>; footerRegistrations: number }, rows: Pick<Step, "status" | "footer" | "placement" | "blank">, target: "a" | "b" | null, states: string[]): Step => ({
	...rows,
	requests: s.requests.length - before.requests,
	lastRequest: s.requests.at(-1) ?? null,
	busRetries: s.busRetries - before.busRetries,
	sources: { created: [...s.sources.created], shellPaths: [...s.sources.shellPaths], inProcess: s.sources.inProcess, disposed: s.sources.disposed },
	silence: s.silence - before.silence,
	diag: s.diag.slice(before.diag),
	redraws: { a: s.redraws.a - before.redraws.a, b: s.redraws.b - before.redraws.b },
	renderTarget: target,
	setting: s.setting,
	footerRegistrations: s.footerRegistrations - before.footerRegistrations,
	error: null,
	states,
});

const model = (plan: History): Expected => {
	const s = initialState(plan);
	const steps = plan.ops.map((op) => {
		const before = { requests: s.requests.length, busRetries: s.busRetries, silence: s.silence, diag: s.diag.length, redraws: { ...s.redraws }, footerRegistrations: s.footerRegistrations };
		s.setting = null;
		const states = step(s, op);
		const rows = op.op === "render" || op.op === "draw" ? drawn(s, op) : { status: null, footer: null, placement: null, blank: null };
		return observeStep(s, before, rows, op.op === "requestRender" ? s.dockTui : null, states);
	});
	return { steps };
};

// Driver ---------------------------------------------------------------------------------------------

const patchOf = (s: { effort: string | undefined; usage: DisplayUsage; pm: PmStatus; shells: number; coreLines: string[] }): HostPatch => ({ effort: s.effort, usage: s.usage, pm: s.pm, bgShells: s.shells, coreFooter: s.coreLines });
// The driver's own mirror of the host-side operations, so `setHost` hands the session what the model holds.
const hostAfter = (host: HostPatch, op: Op): HostPatch => {
	switch (op.op) {
		case "effort":
			return { ...host, effort: EFFORTS[op.level] };
		case "usage":
			return { ...host, usage: usages[op.shape]! };
		case "pm":
			return { ...host, pm: { workingStats: STATS[op.stats]!, mode: MODES[op.mode]!, ...(op.mode === 2 ? { meta: { plan: { icon: "⏸", label: "Plan" } } } : {}) } as PmStatus, bgShells: op.shells };
		case "core":
			return { ...host, coreFooter: op.lines === 0 ? [] : op.lines === 1 ? ["core: goal"] : ["core: goal", "core: 2"] };
		default:
			return host;
	}
};
const messageOf = (shape: number): unknown[] => {
	const u = MESSAGE_USAGE[shape];
	return u ? [{ type: "message", message: { role: "assistant", usage: { ...u, cost: { total: u.cost } } } }] : [];
};

const flush = async (): Promise<void> => {
	await new Promise<void>((resolve) => setImmediate(resolve));
	await vi.advanceTimersByTimeAsync(0);
};

const driver = async (plan: History, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const clock_ = useOracleClock({ maxTimers: 400 });
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const chip = { text: "" };
	const nowBox = { value: T0 };
	const redraws: Record<"a" | "b", number> = { a: 0, b: 0 };
	const tuiA = { requestRender: () => void redraws.a++ };
	const tuiB = { requestRender: () => void redraws.b++ };
	const dockInstance = {};
	const savedDir = process.env.PI_CODING_AGENT_DIR;
	try {
		vi.setSystemTime(T0);
		const h = setupSession({ prefs: PREFS_JSON[plan.prefs], ...(plan.shellPath === "configured" ? { shellPath: CONFIGURED_SHELL } : {}), ...(plan.chip === "dep" ? { noticeChip: () => chip.text } : {}), ...(plan.clock === "dep" ? { now: () => nowBox.value } : {}), ...(plan.hostRead === "bare" ? { bareHostRead: true } : {}) });
		const slots = h.slots;
		const session = h.session;
		let host: HostPatch = patchOf(initialState(plan));
		if (plan.hostRead === "patched") h.setHost(host);
		const count = () => ({ requests: h.deps.statusline.requests.length, busRetries: h.deps.events.filter((e) => e === "bus:retry").length, silence: h.deps.silence, diag: diagLog.length, redraws: { ...redraws }, footerRegistrations: h.rec.events.filter((e) => e === "setWidget:cc-footer").length });
		let before = count();
		try {
			for (const op of plan.ops) {
				let rows: { status: string[] | null; footer: string[] | null; placement: "belowEditor" | null; blank: string[] | null } = { status: null, footer: null, placement: null, blank: null };
				let target: "a" | "b" | null = null;
				let setting: { result: string | null; prefs: { enabled: boolean; command: string; badge: boolean; forceScript: boolean } | null } | null = null;
				let error: string | null = null;
				try {
					switch (op.op) {
						case "start":
							session.onSessionStart(slots);
							break;
						case "enable":
							session.enable(slots);
							break;
						case "pointThenDisable":
							for (let i = 0; i < op.times; i++) session.onUsagePoint(op.point, slots);
							session.disable(slots);
							break;
						case "pointDisableEnable":
							for (let i = 0; i < 2; i++) session.onUsagePoint("message_end", slots);
							session.disable(slots);
							session.enable(slots);
							break;
						case "startDisable":
							session.onSessionStart(slots);
							session.disable(slots);
							break;
						case "startNative":
							session.onSessionStart(slots);
							session.setFooterModeFromCommand("on", slots);
							break;
						case "disable":
							session.disable(slots);
							break;
						case "runStart":
							session.onRunStart(slots);
							break;
						case "runSettled":
							session.onRunSettled(slots);
							break;
						case "compactionStart":
							session.onCompactionStart(slots);
							break;
						case "compactionEnd":
							session.onCompactionEnd(slots);
							break;
						case "compactionFailed":
							session.onCompactionFailed();
							break;
						case "advance":
							await vi.advanceTimersByTimeAsync(op.ms);
							nowBox.value += 2 * op.ms;
							break;
						case "model":
							session.onModelSelect(op.name === 4 ? null : { name: NAMES[op.name]!, id: "id-1", ...(op.window === "none" ? {} : { contextWindow: WINDOWS[op.window]! }), ...(op.withProvider ? { provider: "prov" } : {}) });
							break;
						case "effort":
						case "usage":
						case "pm":
						case "core":
							if (plan.hostRead === "patched") {
								host = hostAfter(host, op);
								h.setHost(host);
							} else if (op.op === "effort") h.deps.host.thinking = (() => EFFORTS[op.level]) as unknown as () => string;
							else if (op.op === "usage") h.setBranch(messageOf(op.shape));
							break;
						case "editor":
							h.deps.editorText = op.blank ? "   " : "x".repeat(op.chars);
							h.deps.editorThrows = op.throws;
							break;
						case "chip":
							chip.text = "c".repeat(op.chars);
							break;
						case "notice":
							session.setNoticeMode(op.quiet ? "quiet" : "compact");
							session.notices.intercept(op.level, `notice ${op.level}`);
							break;
						case "markRead":
							session.notices.markRead();
							break;
						case "script":
							h.deps.statusline.lines = [...SCRIPT_LINES[op.lines]!];
							h.deps.statusline.persistentError = op.error;
							break;
						case "host":
							h.deps.host.throws = op.throws;
							h.deps.host.thrown = op.thrown === "string" ? "stale string" : undefined;
							break;
						case "usagePoint":
							for (let i = 0; i < op.times; i++) session.onUsagePoint(op.point, slots);
							break;
						case "bus":
							h.setUsage(CORE[op.usage] as unknown);
							session.onBusSnapshot();
							break;
						case "statusline": {
							const result = session.setStatusline(op.setting, slots);
							let prefs: unknown = null;
							try {
								prefs = (JSON.parse(readFileSync(h.prefsPath, "utf8")) as { statusLine?: unknown }).statusLine ?? null;
							} catch {
								prefs = null;
							}
							setting = { result, prefs: prefs as { enabled: boolean; command: string; badge: boolean; forceScript: boolean } | null };
							break;
						}
						case "footerMode":
							session.setFooterModeFromCommand(op.native ? "on" : "off", slots);
							break;
						case "dock":
							if (op.on) publishExternalDock({ version: 1, instance: dockInstance, renderStatus: () => [...DOCK_ROWS.status], renderFooter: () => [...DOCK_ROWS.footer] });
							else clearExternalDock(dockInstance);
							break;
						case "requestRender":
							session.requestRender();
							break;
						case "render":
							if (session.isEnabled()) {
								rows = {
									status: session.renderStatusRow(op.width, theme, tuiA),
									footer: session.renderFooterRows(op.width, theme, true, op.bare ? undefined : tuiB),
									placement: null,
									blank: null,
								};
							}
							break;
						case "draw": {
							const last = h.rec.footerSlot.at(-1) as ((...args: unknown[]) => { render(width: number): string[] }) | undefined;
							rows = { status: null, footer: null, placement: null, blank: typeof last === "function" ? last().render(op.width) : null };
							const status = h.rec.widgetContent.get("cc-status") as ((tui: unknown, theme: unknown) => { render(width: number): string[] }) | undefined;
							const footer = h.rec.widgetContent.get("cc-footer") as ((tui: unknown, theme: unknown) => { render(width: number): string[] }) | undefined;
							if (status && footer) rows = { ...rows, status: status(tuiA, theme).render(op.width), footer: footer(tuiA, theme).render(op.width), placement: (h.rec.widgetPlacement.get("cc-footer") as "belowEditor" | undefined) ?? null };
							break;
						}
					}
				} catch (thrown) {
					error = String((thrown as Error)?.message ?? thrown);
				}
				await flush();
				if (op.op === "requestRender") target = redraws.a > before.redraws.a ? "a" : redraws.b > before.redraws.b ? "b" : null;
				const now = count();
				const last = h.deps.statusline.requests.at(-1);
				observe("step", {
					...rows,
					requests: now.requests - before.requests,
					lastRequest: last ? { document: typeof last[0] === "string" ? (JSON.parse(last[0]) as Document) : { notJson: String(last[0]) }, width: last[1] } : null,
					busRetries: now.busRetries - before.busRetries,
					sources: { created: [...h.deps.statusline.created], shellPaths: [...h.deps.statusline.createdShellPaths], inProcess: h.deps.statusline.createdInProcess, disposed: h.deps.statusline.disposed },
					silence: now.silence - before.silence,
					diag: diagLog.slice(before.diag).map((d) => d.message),
					redraws: { a: now.redraws.a - before.redraws.a, b: now.redraws.b - before.redraws.b },
					renderTarget: target,
					setting,
					footerRegistrations: now.footerRegistrations - before.footerRegistrations,
					error,
				} satisfies Omit<Step, "states">);
				before = now;
			}
		} finally {
			h.dispose();
			clearExternalDock(dockInstance);
		}
	} finally {
		warn.mockRestore();
		if (savedDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedDir;
		clock_.release();
	}
};

// Check ---------------------------------------------------------------------------------------------

const stepsOf = (obs: ReadonlyArray<Observation>): Step[] => obs.filter((o) => o.checkpoint === "step").map((o) => o.value as Step);

const check = (obs: ReadonlyArray<Observation>, expected: Expected, law: "session-rows" | "statusline-refresh"): ReturnType<typeof differs> => {
	const actual = stepsOf(obs);
	for (const [i, step] of expected.steps.entries()) {
		const a = actual[i];
		const at = `step[${i}]`;
		const verdict =
			law === "session-rows"
				? differs(at, law, { status: a?.status, footer: a?.footer, placement: a?.placement, blank: a?.blank, busRetries: a?.busRetries, redraws: a?.redraws, renderTarget: a?.renderTarget }, { status: step.status, footer: step.footer, placement: step.placement, blank: step.blank, busRetries: step.busRetries, redraws: step.redraws, renderTarget: step.renderTarget }, `the rows drawn at step ${i}`)
				: differs(at, law, { requests: a?.requests, lastRequest: a?.lastRequest, sources: a?.sources, silence: a?.silence, diag: a?.diag, setting: a?.setting, footerRegistrations: a?.footerRegistrations, error: a?.error }, { requests: step.requests, lastRequest: step.lastRequest, sources: step.sources, silence: step.silence, diag: step.diag, setting: step.setting, footerRegistrations: step.footerRegistrations, error: step.error }, `the statusline refreshes at step ${i}`);
		if (verdict) return verdict;
	}
	return undefined;
};

const statesOf = (plan: History): string[] => [...new Set(model(plan).steps.flatMap((s) => s.states))];

const history = (over: Partial<Omit<History, "ops">>, ops: Op[]): History => ({ prefs: "default", shellPath: "none", hostRead: "patched", clock: "date", chip: "dep", ...over, ops });
// The shellPath of a settings file, as the session reads it off the ctx at enable and at a statusline command.
const CONFIGURED_SHELL = "/users/me/.pi/agent/win-git-bash/bin/bash.exe";

const constructed: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{ name: "enabled and drawn", enters: ["enabled", "render", "drawn"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: false }]) },
	{ name: "drawn at a new width", enters: ["enabled", "render", "drawn", "new-width"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: false }, { op: "render", width: 40, bare: false }]) },
	{ name: "drawn through the widgets", enters: ["draw", "typed-text"], build: (): History => history({}, [{ op: "start" }, { op: "editor", chars: 3, blank: false, throws: false }, { op: "draw", width: 240 }]) },
	{ name: "drawn through the widgets without them", enters: ["draw-without-widgets"], build: (): History => history({}, [{ op: "start" }, { op: "footerMode", native: true }, { op: "draw", width: 240 }, { op: "disable" }, { op: "draw", width: 240 }]) },
	{ name: "rendered while disabled", enters: ["render-while-disabled"], build: (): History => history({}, [{ op: "render", width: 120, bare: false }]) },
	{ name: "the script runner built with the settings' shellPath, at enable and at a statusline command", enters: ["shell-path"], build: (): History => history({ prefs: "custom", shellPath: "configured" }, [{ op: "enable" }, { op: "statusline", setting: "off" }, { op: "statusline", setting: "on" }]) },
	{ name: "drawn while running and compacting", enters: ["running", "compacting", "compacting-draw"], build: (): History => history({}, [{ op: "start" }, { op: "runStart" }, { op: "advance", ms: 450 }, { op: "compactionStart" }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn after a run", enters: ["completion-line", "usage"], build: (): History => history({}, [{ op: "start" }, { op: "runStart" }, { op: "advance", ms: 2600 }, { op: "usage", shape: 1 }, { op: "runSettled" }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn with structured usage, a mode, shells, typed text and a chip", enters: ["structured-usage", "mode", "shells", "typed-text", "chip", "effort", "core-footer"], build: (): History => history({}, [{ op: "start" }, { op: "effort", level: 2 }, { op: "usage", shape: 2 }, { op: "pm", mode: 2, stats: 1, shells: 2 }, { op: "core", lines: 1 }, { op: "editor", chars: 3, blank: false, throws: false }, { op: "chip", chars: 4 }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn with the script's lines", enters: ["script-lines", "script-owns-footer"], build: (): History => history({}, [{ op: "start" }, { op: "script", lines: 2, error: false }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn with the script failing", enters: ["script-error"], build: (): History => history({}, [{ op: "start" }, { op: "script", lines: 1, error: true }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn with an unreadable host", enters: ["host-unreadable", "unreadable-draw"], build: (): History => history({}, [{ op: "start" }, { op: "host", throws: true, thrown: "error" }, { op: "render", width: 120, bare: false }]) },
	{ name: "the host heals", enters: ["host-readable", "unreadable-draw", "drawn"], build: (): History => history({}, [{ op: "start" }, { op: "host", throws: true, thrown: "error" }, { op: "render", width: 120, bare: false }, { op: "host", throws: false, thrown: "error" }, { op: "render", width: 120, bare: false }]) },
	{ name: "the editor fails to say", enters: ["editor-fails", "empty-editor"], build: (): History => history({}, [{ op: "start" }, { op: "editor", chars: 2, blank: false, throws: true }, { op: "render", width: 240, bare: false }, { op: "editor", chars: 0, blank: true, throws: false }, { op: "render", width: 240, bare: false }]) },
	{ name: "disabled, then enabled again", enters: ["enabled", "disabled"], build: (): History => history({}, [{ op: "start" }, { op: "disable" }, { op: "start" }]) },
	{ name: "a model selected without a context window: the statusline is told a window of zero", enters: ["model-no-window"], build: (): History => history({}, [{ op: "start" }, { op: "model", name: 1, withProvider: false, window: "none" }, { op: "usage", shape: 1 }]) },
	{ name: "a model selected", enters: ["model-selected"], build: (): History => history({}, [{ op: "start" }, { op: "model", name: 1, withProvider: true, window: 1 }]) },
	{ name: "usage points coalesced", enters: ["coalesced-points", "usage-point"], build: (): History => history({}, [{ op: "start" }, { op: "usagePoint", point: "message_end", times: 3 }, { op: "usagePoint", point: "agent_settled", times: 1 }]) },
	{ name: "the session's start point, and points while disabled", enters: ["session-start-point", "point-while-disabled"], build: (): History => history({}, [{ op: "start" }, { op: "usagePoint", point: "session_start", times: 1 }, { op: "disable" }, { op: "usagePoint", point: "message_end", times: 2 }]) },
	{ name: "a bus snapshot", enters: ["bus-snapshot"], build: (): History => history({}, [{ op: "start" }, { op: "bus", usage: 1 }, { op: "bus", usage: 2 }, { op: "bus", usage: 2 }]) },
	{ name: "statusline settings while enabled", enters: ["statusline-setting"], build: (): History => history({}, [{ op: "start" }, { op: "statusline", setting: "badge off" }, { op: "statusline", setting: "set echo x" }, { op: "statusline", setting: "off" }, { op: "statusline", setting: "on" }]) },
	{ name: "drawn with no usage and an empty editor", enters: ["zero-usage", "empty-editor"], build: (): History => history({}, [{ op: "start" }, { op: "usage", shape: 0 }, { op: "editor", chars: 2, blank: true, throws: false }, { op: "render", width: 8, bare: false }]) },
	{ name: "an unreadable host at a usage point", enters: ["host-unreadable", "coalesced-points"], build: (): History => history({}, [{ op: "start" }, { op: "host", throws: true, thrown: "error" }, { op: "usagePoint", point: "message_end", times: 2 }, { op: "model", name: 1, withProvider: false, window: 2 }, { op: "compactionStart" }, { op: "bus", usage: 1 }, { op: "host", throws: false, thrown: "error" }, { op: "usagePoint", point: "agent_settled", times: 1 }]) },
	{ name: "an unreadable host that throws a string", enters: ["host-unreadable-string"], build: (): History => history({}, [{ op: "start" }, { op: "host", throws: true, thrown: "string" }, { op: "usagePoint", point: "message_end", times: 1 }]) },
	{ name: "read through the package's reader", enters: ["tiny-usage", "effort"], build: (): History => history({ hostRead: "real" }, [{ op: "start" }, { op: "usage", shape: 3 }, { op: "usagePoint", point: "agent_settled", times: 1 }, { op: "effort", level: 1 }, { op: "render", width: 240, bare: false }]) },
	{ name: "read through the package's reader with the core's usage", enters: ["bus-snapshot"], build: (): History => history({ hostRead: "real" }, [{ op: "start" }, { op: "bus", usage: 2 }, { op: "bus", usage: 1 }, { op: "render", width: 240, bare: false }]) },
	{ name: "the session's own clock", enters: ["running", "drawn"], build: (): History => history({ clock: "dep" }, [{ op: "start" }, { op: "runStart" }, { op: "advance", ms: 450 }, { op: "render", width: 240, bare: false }]) },
	{ name: "the notice center's chip", enters: ["quiet-notice", "compact-notice", "notices-read"], build: (): History => history({ chip: "default" }, [{ op: "start" }, { op: "notice", level: "warning", quiet: false }, { op: "render", width: 240, bare: false }, { op: "notice", level: "error", quiet: true }, { op: "notice", level: "warning", quiet: true }, { op: "render", width: 240, bare: false }, { op: "markRead" }, { op: "render", width: 240, bare: false }]) },
	{ name: "a dock, then none", enters: ["docked", "docked-draw", "undocked"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: false }, { op: "dock", on: true }, { op: "render", width: 40, bare: false }, { op: "disable" }, { op: "start" }, { op: "dock", on: false }, { op: "start" }]) },
	{ name: "a redraw requested, and a bare footer", enters: ["redraw-requested"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: true }, { op: "requestRender" }, { op: "render", width: 120, bare: false }, { op: "requestRender" }]) },
	{ name: "a compaction ended while disabled, and one under the native footer", enters: ["compaction-ended-disabled", "compaction-ended", "footer-mode"], build: (): History => history({}, [{ op: "start" }, { op: "compactionStart" }, { op: "disable" }, { op: "compactionEnd" }, { op: "start" }, { op: "footerMode", native: true }, { op: "compactionStart" }, { op: "compactionEnd" }]) },
	{ name: "the bundled default, forced through a script", enters: ["enabled", "shell-default"], build: (): History => history({ prefs: "forced" }, [{ op: "start" }]) },
	{ name: "a statusline setting on an off statusline, and a rejected one", enters: ["statusline-setting", "statusline-rejected"], build: (): History => history({ prefs: "off" }, [{ op: "start" }, { op: "statusline", setting: "set echo x" }, { op: "statusline", setting: "bogus" }, { op: "usagePoint", point: "message_end", times: 1 }]) },
	{ name: "the statusline toggled, switched on twice, and its badge", enters: ["statusline-toggled", "statusline-setting", "script-owns-footer"], build: (): History => history({}, [{ op: "start" }, { op: "statusline", setting: "on" }, { op: "statusline", setting: "" }, { op: "statusline", setting: "" }, { op: "effort", level: 1 }, { op: "script", lines: 1, error: false }, { op: "statusline", setting: "badge off" }, { op: "render", width: 240, bare: false }]) },
	{ name: "no model selected, another one, and one while disabled", enters: ["model-cleared", "model-selected"], build: (): History => history({}, [{ op: "start" }, { op: "model", name: 4, withProvider: false, window: 0 }, { op: "model", name: 1, withProvider: true, window: 1 }, { op: "disable" }, { op: "model", name: 2, withProvider: true, window: 1 }]) },
	{ name: "a snapshot after a drawing", enters: ["bus-snapshot"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: false }, { op: "bus", usage: 1 }, { op: "bus", usage: 2 }, { op: "bus", usage: 2 }]) },
	{ name: "read by the package's own reader alone", enters: ["structured-usage", "effort"], build: (): History => history({ hostRead: "bare" }, [{ op: "start" }, { op: "usage", shape: 2 }, { op: "usagePoint", point: "agent_settled", times: 1 }, { op: "effort", level: 0 }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn while running", enters: ["running", "drawn"], build: (): History => history({ clock: "date" }, [{ op: "start" }, { op: "runStart" }, { op: "advance", ms: 450 }, { op: "render", width: 240, bare: false }]) },
	{ name: "drawn with shells and no typed text", enters: ["shells", "mode", "drawn"], build: (): History => history({}, [{ op: "start" }, { op: "pm", mode: 1, stats: 0, shells: 1 }, { op: "render", width: 240, bare: false }, { op: "pm", mode: 3, stats: 0, shells: 2 }, { op: "draw", width: 240 }]) },
	{ name: "the script's lines with and without the badge", enters: ["script-lines", "script-owns-footer", "statusline-setting"], build: (): History => history({}, [{ op: "start" }, { op: "effort", level: 2 }, { op: "script", lines: 2, error: false }, { op: "render", width: 240, bare: false }, { op: "statusline", setting: "badge off" }, { op: "render", width: 240, bare: false }]) },
	{ name: "a good frame, then an unreadable host", enters: ["drawn", "unreadable-draw"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: false }, { op: "host", throws: true, thrown: "error" }, { op: "render", width: 40, bare: false }, { op: "host", throws: false, thrown: "error" }, { op: "render", width: 40, bare: false }]) },
	{ name: "points while disabled, then enabled directly", enters: ["point-while-disabled", "enabled-directly", "usage"], build: (): History => history({ hostRead: "real" }, [{ op: "start" }, { op: "disable" }, { op: "usage", shape: 1 }, { op: "usagePoint", point: "message_end", times: 1 }, { op: "enable" }, { op: "render", width: 240, bare: false }]) },
	{ name: "a point, a disable and an enable in one tick", enters: ["point-disable-enable"], build: (): History => history({}, [{ op: "start" }, { op: "render", width: 120, bare: false }, { op: "pointDisableEnable" }, { op: "usagePoint", point: "agent_settled", times: 1 }]) },
	{ name: "enabled and switched to the native footer in one tick", enters: ["start-native", "draw-without-widgets"], build: (): History => history({}, [{ op: "startNative" }, { op: "draw", width: 240 }, { op: "footerMode", native: false }, { op: "draw", width: 240 }]) },
	{ name: "enabled and disabled in one tick", enters: ["start-disable"], build: (): History => history({}, [{ op: "startDisable" }, { op: "start" }, { op: "startDisable" }]) },
	{ name: "a point, then disabled in the same tick", enters: ["point-then-disabled", "coalesced-points"], build: (): History => history({}, [{ op: "start" }, { op: "pointThenDisable", point: "message_end", times: 2 }, { op: "start" }, { op: "usagePoint", point: "message_end", times: 2 }]) },
];

const states: ReadonlyArray<string> = ["enabled", "shell-path", "shell-default", "model-no-window", "disabled", "running", "completion-line", "compacting", "compacting-draw", "compaction-ended", "compaction-ended-disabled", "footer-mode", "render", "draw", "drawn", "draw-without-widgets", "render-while-disabled", "enabled-directly", "point-then-disabled", "point-disable-enable", "start-disable", "start-native", "model-cleared", "statusline-rejected", "statusline-toggled", "new-width", "unreadable-draw", "model-selected", "effort", "usage", "structured-usage", "tiny-usage", "zero-usage", "mode", "shells", "core-footer", "typed-text", "editor-fails", "empty-editor", "chip", "quiet-notice", "compact-notice", "notices-read", "script-lines", "script-error", "script-owns-footer", "usage-point", "coalesced-points", "session-start-point", "point-while-disabled", "bus-snapshot", "statusline-setting", "host-unreadable", "host-unreadable-string", "host-readable", "docked", "docked-draw", "undocked", "redraw-requested"];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 60, fixedSeeds: [9], constructed, states };

const lastStep = (trace: ReadonlyArray<Observation>, f: (s: Step) => Step): ReadonlyArray<Observation> | undefined => {
	const index = trace.findLastIndex((o) => o.checkpoint === "step");
	return index < 0 ? undefined : trace.map((o, i) => (i === index ? { checkpoint: "step", value: f(o.value as Step) } : o));
};

oracleProperty<History, Expected>({
	id: "session-rows",
	law: {
		statement:
			"For every frame an enabled session draws — through its public render methods or through the widgets it registered, the footer line below the editor — its status row and its footer rows are exactly what the package's pure renderer draws for a frame that reports the host as the host reports itself: the row width, the clock (the session's own when it has one, else the system's), the current model, the thinking effort, the usage (from the tracker the usage points feed from the session's branch, the core's usage when it publishes one, and the host's context window), the permission mode and its statistics, the background shells, the run as the run machine reports it, the statusline preferences and the script's lines, the notice chip (the unread notices while notices are quiet, else nothing), whether the editor has text and the core footer. Each drawing retries the core bus once and, through the tui the status row was last drawn with, asks for a redraw on every spinner tick and when a run ends. A published external dock's rows replace both, before any retry or refresh. When the host cannot be read, the session keeps the last good rows, cut to the row, or draws nothing — one blank footer row.",
		authority:
			"test/replica-session.test.ts, `render wrappers: one coreBus.retry per render, dockTui captured from the status render's tui, width change refreshes the statusline`, `usage points keep the tracker fed (P1-2 holder matrix uses the numbers)` and `matrix: render with throwing deps and shrinking width — never throws, stays within width`; test/status-frame.oracle.ts for what the pure renderer draws; README › Notices; docs/ARCHITECTURE.md §4.",
		limits: "The pure renderer is a given here, judged by test/status-frame.oracle.ts; the package's own reading of the usage and the effort is its reader's (test/host-status.test.ts). A row is drawn only while the session is enabled.",
	},
	histories,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.renderStatusRow",
		"extensions/lib/replica-session.ts#ReplicaSession.renderFooterRows",
		"extensions/lib/replica-session.ts#ReplicaSession.setStatusWidget",
		"extensions/lib/replica-session.ts#ReplicaSession.setFooterLine",
		"extensions/lib/replica-session.ts#ReplicaSession.setFooterBlankLine",
	],
	model,
	driver,
	reached: (plan: History): Iterable<string> => statesOf(plan),
	check: (_plan, obs, expected) => check(obs, expected, "session-rows") ?? pass,
	calibrations: [
		{
			name: "a footer drawn without its chip is rejected",
			law: "session-rows",
			history: { constructed: "drawn with structured usage, a mode, shells, typed text and a chip" },
			corrupt: (trace) => lastStep(trace, (s) => ({ ...s, footer: (s.footer ?? []).map((row) => row.replace(/c{4}$/, "")) })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "statusline-refresh",
	law: {
		statement:
			"For every trigger while the session is enabled — a model selected, a compaction started or ended, a run settled, a usage point other than the session's start, the footer drawn at a new width, a statusline setting changed, a core-bus snapshot with usage it has not seen — the statusline script is asked to redraw with the document of the current host state at the current width (100 before any width was drawn). Usage points in one tick coalesce into one redraw in the tick and one after it. While the session is disabled, they redraw nothing. A host that cannot be read redraws nothing, throws nothing, and is said so on the diagnostic log. The script is the saved command, the bundled default (spawned when forced, in process otherwise) when none is saved; a new command, or turning the statusline off, disposes the old source, and no source is built while a dock draws the footer.",
		authority:
			"test/replica-session.test.ts, `SP3 D3: message_end + agent_settled in one tick coalesce …`, `statusline prefs: on creates the in-process source for the default command; custom commands use the spawn factory; off disposes`, `statusline: the source and the script input follow the session cwd (ui.cwd) …`; README › Status line (\"Refreshes happen asynchronously on session events, model changes, compaction, terminal resizing, and configuration changes\"); docs/ARCHITECTURE.md §5; AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 1, 3.",
		limits: "The footer mode the settings also apply is test/session-lifecycle.oracle.ts's.",
	},
	histories,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.buildStatuslineInput",
		"extensions/lib/replica-session.ts#ReplicaSession.refreshStatusline",
		"extensions/lib/replica-session.ts#ReplicaSession.refreshStatuslineCoalesced",
		"extensions/lib/replica-session.ts#ReplicaSession.onUsagePoint",
		"extensions/lib/replica-session.ts#ReplicaSession.observeUsage",
		"extensions/lib/replica-session.ts#ReplicaSession.onModelSelect",
		"extensions/lib/replica-session.ts#ReplicaSession.onRunSettled",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionStart",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionEnd",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionFailed",
		"extensions/lib/replica-session.ts#ReplicaSession.onBusSnapshot",
		"extensions/lib/replica-session.ts#ReplicaSession.setStatusline",
		"extensions/lib/replica-session.ts#ReplicaSession.ensureStatuslineRunner",
		"extensions/lib/replica-session.ts#ReplicaSession.teardownStatusline",
		"extensions/lib/replica-session.ts#ReplicaSession.statuslineCommand",
		"extensions/lib/replica-session.ts#ReplicaSession.release",
		"extensions/lib/replica-session.ts#ReplicaSession.enable",
	],
	model,
	driver,
	reached: (plan: History): Iterable<string> => statesOf(plan),
	check: (_plan, obs, expected) => check(obs, expected, "statusline-refresh") ?? pass,
	calibrations: [
		{
			name: "a coalesced point that redrew twice in the tick is rejected",
			law: "statusline-refresh",
			history: { constructed: "usage points coalesced" },
			corrupt: (trace) => lastStep(trace, (s) => ({ ...s, requests: s.requests + 1 })),
			driver,
		},
	],
});
