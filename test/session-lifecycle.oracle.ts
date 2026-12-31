/*
This oracle owns how `ReplicaSession` dresses a pi TUI when it is enabled and how it reacts to
the commands and events that change that dress while it runs: the footer mode, the tool-row
decision, the thinking look, the accent and the header, and what a re-enable starts from. The
promise is owed after every session call, on the slots pi keeps (the footer slot, the footer
widgets, the header, the editor, the thinking label), on the collaborators the session starts
(the core-bus client, the bridge, the patches, the statusline source), on the notices it sends,
on the file it saves choices to, on what it answers a caller, and on the diagnostics it logs.
It owns `extensions/lib/replica-session.ts#ReplicaSession` — `setup`, `enable`, `release`,
`onSessionStart`, `applyFooterMode`, `setFooterModeFromCommand`, `resolveToolRows`,
`externalToolOwner`, `setToolRows`, `refreshToolSchemas`, `onMcpServersChange`,
`applyThinkingLook`, `readThinkingPrefExplicit`, `cacheAccentAnsi`, `setEditor`, `applyHeader`
and `setFooterLine`.

```ts
session.enable(ui); macrotask                          // → blank line, cc-footer, cc-status registered, then cc-status once more
session.setFooterModeFromCommand("on", ui)             // → footer slot released, cc-status withdrawn, cc-footer kept
session.setFooterModeFromCommand("off", ui); disable; macrotask // → nothing re-registered: the session was released meanwhile
session.enable(ui)                                     // → rows off and `CC tool rows auto-off — tools owned by <owner> …` once, when another extension owns a built-in tool
session.setToolRows("on", ui)                          // → rows on, `claude-tui.json` keeps `toolRows: true`
session.enable(ui)                                     // → hidden thinking labelled `✻ Thinking… (ctrl+t to expand)`; the ctrl+t tip once, while settings.json has no `hideThinkingBlock`
session.enable(ui)                                     // → editor accent = the opening SGR of the theme's accent paint; header `provider/id · effort effort`, the session cwd
session.disable(ui); session.enable(otherUi)           // → the header and the statusline speak of the new ui's model and cwd
```

Why does a re-enable need rules of its own? A session is released and set up again on every
session switch, and the slots it leaves behind keep rendering: a footer registered by a session
that is gone would draw a session that no longer runs, a header that still named the previous
model would lie, a status widget re-registered by a macrotask that outlived its session would
resurrect a dead widget. So each registration carries the moment it belongs to: the footer's
requeue fires only if its session is still the one that scheduled it and still wants the compact
layout; the header reads the model and the directory through getters that a release resets; the
statusline is asked for lines at setup only once a width is known, since the first ask would
otherwise be at a width pi has not reported.

The hook: a footer mode change while the replica is off does nothing to the TUI, and a requeue
that fires after `/claude-footer on` writes nothing — the macrotask is the same in both cases,
what differs is whether the session still exists and still wants the widget. The two moving parts
are the footer's registration (what the slots hold) and the session's generation (which
macrotasks are still owed).

Laws:
- footer-mode: For every footer-mode change while enabled: with the native footer on, the
  package's status widget and its blank line are withdrawn and the footer keeps only the
  package's own line; with it off, the blank line, the package's line and the status widget are
  registered, and on the next macrotask the status widget is registered once more — unless the
  session was disabled or the mode changed meanwhile. While disabled, a change touches no slot.
- tool-rows-decision: For every enable: rows are off when `CC_TUI_TOOL_ROWS=0` or the saved pref
  is off, on when the saved pref is on, else on unless one of the builtin seven is owned by a
  source that is neither `builtin` nor this package — then off, and the user is told once;
  `/claude-tools auto|on|off` sets and saves the pref; the tool schemas are the current tools'
  parameters, refreshed at session start when enabled and on MCP server changes while enabled.
- thinking-look: For every enable: the hidden-thinking label is `✻ Thinking… (<toggle hint> to
  expand)`; the tip about the toggle is shown once, and only while settings.json has no boolean
  `hideThinkingBlock` (missing file, or no such key); when the setting is explicit, or the file
  cannot be read, no tip.
- accent-cached: For every enable: the editor is built with the opening SGR of the theme's
  accent paint when the theme paints accent with a `38;` sequence, else with the accent it had
  (the package's own until a theme painted one); the prototype patches paint through the theme's
  `fg` as the slots gave it; the header reports the model label (`provider/id`, `Default model`
  without an id), the session cwd and the host's effort.
- enable-resets: For every sequence of session calls: after a release, a new enable starts from
  the new slots — the header's model label and cwd come from the new ui, the last good rows are
  forgotten, the stale ui and dock references are dropped — and a setup that throws leaves the
  TUI as before, whatever it threw. The setup takes the slots in a fixed order: the bus, the
  yield notices, the bridge, the patches, the title, the header, the editor, the footer, the
  loader row, the thinking label, the tip, the statusline.
Authority: README › Commands (`/claude-tools auto|on|off`, `/claude-footer [on|off]`), ›
Recommended Pi settings (`hideThinkingBlock`, `Ctrl+T`), › A consistent conversation and editor
(the header, the thinking label), › Compatibility (`CC_TUI_TOOL_ROWS=0`, "Print and RPC sessions
keep their stock rendering"); docs/ARCHITECTURE.md §3 (the enable order), §4.1 (takeover), §5
(the native footer), §6 (persistence), §8 (ctx staleness, the cached accent); CHANGELOG 1.2.1
(native footer toggle), the `Footer requeue macrotask is generation-guarded` entry, the
`Thinking-block label, CC style` entry, the `Tool rows auto-yield` entry; AGENTS.md › 会让 pi
崩溃或行为回退的约束 › 9; test/replica-session.test.ts, the `matrix: …` and `suspicious-yield
notice …` tests named under each law; test/takeover-rules.test.ts, `BUILTIN_SEVEN`.

The histories interleave `enable` and `start` on one of three slot sets (the harness's own, and
two whose model, cwd, branch, session id and theme vary), `disable`, `shutdown` and a footer
change reaching the session from a TUI or a non-TUI process, `/claude-tools`, an MCP server
change, a new tool list, a rewritten settings.json, a model select, a host effort change, a
frame rendered at a width, the passing of one macrotask, an editor remount, the suspicious-yield
flag, and `arm`, which makes the next setup throw once at one collaboration point — the bus,
the patches, the header, the editor factory or the statusline source — with an `Error`, a bare
string or `undefined`. The statusline is on in every history. Time passes only on a macrotask.
The driver runs each plan on a real `ReplicaSession` built by the recording fakes of
test/support/replica-session-harness.ts, on the controlled clock, points `PI_CODING_AGENT_DIR`
— or the home directory `os.homedir()` reports — at a directory of its own, and catches whatever
a step throws. After every step it
observes the session's timeline (slot writes, collaborator calls and notices in one order), the
diagnostics logged, the footer mode, the slots and their placement options, the tool-row
decision, the saved preferences, the thinking label, the editor accent, the patch theme getter,
the header (rendered from the header factory, or from the last one built once the slot is
released), the schemas, the statusline requests, and two probes: a repaint the session is asked
for, and a notification handed to it. The model is a transition table over the same steps.

Limits: the footer's requeue timer is `unref`'d, which a controlled clock cannot see. A footer
change that reaches an enabled session from a non-TUI process is judged only on the slots it
leaves alone (none of pi's processes mixes the two). The tool schemas and the tool-row decision
are judged on tools with unique names; a `/claude-tools` argument other than `auto`, `on`, `off`
or none toggles the rows in a way no document describes, and is outside the grammar (no argument
resets to auto while nothing is saved, else toggles: README's "No argument toggles"). The reader of
the thinking preference answers a caller that only negates it, so `false` and `undefined` are
one answer. A theme that paints accent without a `38;` sequence leaves the accent as it was. The
projection's cached theme is the same theme under a narrower answer: `ccTheme()` hands back the
last theme with an `fg` (its `fg`/`bold` delegates), `null` without one, and `null` again after a
release;
whether it should return to the package's own is not decided. The stock editor (no
`editorFactory` injected) is built by pi with its own TUI, so the cursor sequence derived from
the accent and the editor module's own accent default are test/claude-tui-editor.test.ts's. The
release guard `!enabled && inactive` sees only the pairs `(false, inactive)` and `(true,
enabling|active)`: the transient `disposing` state exists inside the release itself, and a
non-TUI release of a TUI-enabled session is one no pi process can reach. Guards that sit inside
a try which already answers the same are limits: the theme's `?.` in `cacheAccentAnsi` (the accent
stays), the dock tui's `?.` in `requestRender` (the redraw is skipped), a tool without
`sourceInfo` in `externalToolOwner` (no owner), an editor or header a failed setup left unset in
`release` (nothing to release), and the guards around clearing a requeue timer that is absent
(`clearTimeout` of nothing is a no-op). `applyHeader`'s own mode check repeats `enable`'s, which
returns for a non-TUI process before any setup. The requeue guard's conjunctions are judged a
limit: swapping one alone only decides whether the status widget is registered once more, and the
gap check's histories see that registration covered by the next drawing or enable (a plain Vitest
run with a swapped conjunction does fail the requeue histories above). The coalesced statusline
refresh (`onUsagePoint`) and the rows it renders belong to the rows oracle.
*/

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass, useOracleClock, violation, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import type { UiSlots } from "../extensions/lib/replica-session.ts";
import { diagLog, makeSlots, setupSession, type FaultKind, type Harness } from "./support/replica-session-harness.ts";

// `os.homedir()` reads the process environment, which a worker thread's `process.env` cannot reach: the home
// directory the session falls back to is the one this variable names, else the real one.
vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => process.env.CC_TUI_ORACLE_HOME ?? actual.homedir() };
});

// Histories -----------------------------------------------------------------------------------------

type Faults = "bus" | "patches" | "header" | "editor" | "statusline";
type FootArg = "on" | "off" | "toggle";
type ToolsArg = "auto" | "on" | "off" | "";
type Settings = "missing" | "no-key" | "explicit-true" | "explicit-false" | "non-boolean" | "unreadable-json" | "unreadable-dir";
type PrefSource = "dep-true" | "dep-false" | "file";
type Saved = "auto" | "on" | "off";
type SlotName = "A" | "B" | "C" | "rpc";
type ToolSource = "builtin" | "self" | "other" | "none";
type Params = "none" | "a" | "b";
type Effort = "low" | "high" | "none";

interface Tool {
	name: string;
	source: ToolSource;
	params: Params;
}
interface ModelSpec {
	kind: "none" | "no-id" | "full";
	name: string;
	provider: string;
	window: number;
}
interface SlotsSpec {
	model: "full" | "no-id" | "none";
	cwd: "other" | "none";
	branch: "none" | "empty" | "one" | "two";
	session: "s-2" | "none";
	theme: "identity" | "rgb" | "256" | "no-fg" | "none";
}

type Op =
	| { op: "enable"; slots: SlotName }
	| { op: "start"; slots: SlotName }
	| { op: "disable"; rpc: boolean }
	| { op: "shutdown"; rpc: boolean }
	| { op: "footer"; arg: FootArg; rpc: boolean }
	| { op: "tools"; arg: ToolsArg }
	| { op: "mcp" }
	| { op: "toolsList"; tools: ReadonlyArray<Tool | null> }
	| { op: "settings"; variant: Settings }
	| { op: "model"; model: ModelSpec }
	| { op: "host"; effort: Effort }
	| { op: "render"; width: number }
	| { op: "macrotask" }
	| { op: "remount" }
	| { op: "flag" }
	| { op: "arm"; fault: Faults | null; kind: FaultKind };

interface History {
	envOff: boolean;
	saved: Saved;
	prefSource: PrefSource;
	/** Where pi's settings.json lives: the agent directory the driver points `PI_CODING_AGENT_DIR` at, or `.pi/agent` under the home directory it makes `os.homedir()` report. */
	settingsAt: "agent" | "home";
	settings: Settings;
	otherSource: string;
	slots: Record<"B" | "C", SlotsSpec>;
	ops: ReadonlyArray<Op>;
}

const BUILTIN_SEVEN = ["read", "bash", "grep", "find", "ls", "write", "edit"] as const;
const SELF_SOURCES = ["@georgedong32/pi-claude-code-tui", "git:github.com:GeorgeDong32/pi-claude-code-tui"] as const;
const OTHER_SOURCES = ["some-other-tui@1.0", "mcp:server"] as const;
const TOOL_NAMES = [...BUILTIN_SEVEN, "mcp_x"] as const;
const SETTINGS: ReadonlyArray<Settings> = ["missing", "no-key", "explicit-true", "explicit-false", "non-boolean", "unreadable-json", "unreadable-dir"];
const WIDTHS = [40, 77, 120] as const;

const MAX_STEPS = 10;

const toolArb: fc.Arbitrary<Tool | null> = fc.oneof(
	fc.constant(null),
	fc.record<Tool>({ name: fc.constantFrom(...TOOL_NAMES), source: fc.constantFrom<ToolSource>("builtin", "self", "other", "none"), params: fc.constantFrom<Params>("none", "a", "b") }),
);
const slotsSpecArb: fc.Arbitrary<SlotsSpec> = fc.record({
	model: fc.constantFrom<SlotsSpec["model"]>("full", "no-id", "none"),
	cwd: fc.constantFrom<SlotsSpec["cwd"]>("other", "none"),
	branch: fc.constantFrom<SlotsSpec["branch"]>("none", "empty", "one", "two"),
	session: fc.constantFrom<SlotsSpec["session"]>("s-2", "none"),
	theme: fc.constantFrom<SlotsSpec["theme"]>("identity", "rgb", "256", "no-fg", "none"),
});
const modelArb: fc.Arbitrary<ModelSpec> = fc.oneof(
	fc.record<ModelSpec>({ kind: fc.constant("none" as const), name: fc.constant(""), provider: fc.constant(""), window: fc.constant(0) }),
	fc.record<ModelSpec>({ kind: fc.constant("no-id" as const), name: fc.constantFrom("Q", "R"), provider: fc.constant(""), window: fc.constant(0) }),
	fc.record<ModelSpec>({ kind: fc.constant("full" as const), name: fc.constantFrom("Q", "R"), provider: fc.constantFrom("pq", "pr"), window: fc.constantFrom(1_000, 128_000) }),
);
const opArb: fc.Arbitrary<Op> = fc.oneof(
	fc.record<Op & { op: "enable" }>({ op: fc.constant("enable" as const), slots: fc.constantFrom<SlotName>("A", "B", "C", "rpc") }),
	fc.record<Op & { op: "start" }>({ op: fc.constant("start" as const), slots: fc.constantFrom<SlotName>("A", "B", "C", "rpc") }),
	fc.record<Op & { op: "disable" }>({ op: fc.constant("disable" as const), rpc: fc.boolean() }),
	fc.record<Op & { op: "shutdown" }>({ op: fc.constant("shutdown" as const), rpc: fc.boolean() }),
	fc.record<Op & { op: "footer" }>({ op: fc.constant("footer" as const), arg: fc.constantFrom<FootArg>("on", "off", "toggle"), rpc: fc.boolean() }),
	fc.record<Op & { op: "tools" }>({ op: fc.constant("tools" as const), arg: fc.constantFrom<ToolsArg>("auto", "on", "off", "") }),
	fc.record<Op & { op: "mcp" }>({ op: fc.constant("mcp" as const) }),
	fc.record<Op & { op: "toolsList" }>({ op: fc.constant("toolsList" as const), tools: fc.array(toolArb, { maxLength: 4 }) }),
	fc.record<Op & { op: "settings" }>({ op: fc.constant("settings" as const), variant: fc.constantFrom(...SETTINGS) }),
	fc.record<Op & { op: "model" }>({ op: fc.constant("model" as const), model: modelArb }),
	fc.record<Op & { op: "host" }>({ op: fc.constant("host" as const), effort: fc.constantFrom<Effort>("low", "high", "none") }),
	fc.record<Op & { op: "render" }>({ op: fc.constant("render" as const), width: fc.constantFrom(...WIDTHS) }),
	fc.record<Op & { op: "macrotask" }>({ op: fc.constant("macrotask" as const) }),
	fc.record<Op & { op: "remount" }>({ op: fc.constant("remount" as const) }),
	fc.record<Op & { op: "flag" }>({ op: fc.constant("flag" as const) }),
	fc.record<Op & { op: "arm" }>({ op: fc.constant("arm" as const), fault: fc.constantFrom<Faults | null>("bus", "patches", "header", "editor", "statusline", null), kind: fc.constantFrom<FaultKind>("error", "string", "undefined") }),
);
const historyArb: fc.Arbitrary<History> = fc.record({
	envOff: fc.boolean(),
	saved: fc.constantFrom<Saved>("auto", "on", "off"),
	prefSource: fc.constantFrom<PrefSource>("dep-true", "dep-false", "file"),
	settingsAt: fc.constantFrom<History["settingsAt"]>("agent", "home"),
	settings: fc.constantFrom(...SETTINGS),
	otherSource: fc.constantFrom(...OTHER_SOURCES),
	slots: fc.record({ B: slotsSpecArb, C: slotsSpecArb }),
	ops: fc.array(opArb, { maxLength: MAX_STEPS }),
});

const enable = (slots: SlotName = "A"): Op => ({ op: "enable", slots });
const start = (slots: SlotName = "A"): Op => ({ op: "start", slots });
const disable = (rpc = false): Op => ({ op: "disable", rpc });
const shutdown = (rpc = false): Op => ({ op: "shutdown", rpc });
const footer = (arg: FootArg, rpc = false): Op => ({ op: "footer", arg, rpc });
const tools = (arg: ToolsArg): Op => ({ op: "tools", arg });
const mcp: Op = { op: "mcp" };
const toolsList = (...list: ReadonlyArray<Tool | null>): Op => ({ op: "toolsList", tools: list });
const settings = (variant: Settings): Op => ({ op: "settings", variant });
const select = (spec: ModelSpec): Op => ({ op: "model", model: spec });
const host = (effort: Effort): Op => ({ op: "host", effort });
const render = (width: number): Op => ({ op: "render", width });
const macrotask: Op = { op: "macrotask" };
const remount: Op = { op: "remount" };
const flag = (): Op => ({ op: "flag" });
const arm = (fault: Faults | null, kind: FaultKind = "error"): Op => ({ op: "arm", fault, kind });
const tool = (name: string, source: ToolSource, params: Params = "none"): Tool => ({ name, source, params });

/** The constructed histories of one law: they take the base's slot sets and nothing else that could consume a once-per-session notice before their steps. */
const build = (g: History, ops: ReadonlyArray<Op>, over: Partial<History> = {}): History => ({ ...g, envOff: false, saved: "auto", prefSource: "file", settingsAt: "agent", settings: "missing", ...over, ops });


// Model ---------------------------------------------------------------------------------------------

interface Usage {
	input: number;
	output: number;
	cost: number;
}
interface ResolvedSlots {
	mode: "tui" | "rpc";
	model: { name?: string; id?: string; provider?: string; contextWindow?: number } | undefined;
	/** `null` for the process cwd: the ui named none. */
	cwd: string | null;
	branch: ReadonlyArray<Usage>;
	/** Whether the ui exposes a branch at all. */
	hasBranch: boolean;
	/** `null` when the ui exposes no session id. */
	sessionId: string | null;
	hasSessionId: boolean;
	theme: SlotsSpec["theme"];
}
interface Plan {
	h: History;
	slots: Record<SlotName, ResolvedSlots>;
}
interface Json {
	model: { display_name: string; id: string };
	provider: string;
	cwd: string;
	window: number;
	lastIn: number;
	lastOut: number;
	totalIn: number;
	totalOut: number;
	cost: number;
	effort: string;
	at: number;
}
interface HeaderView {
	model: string | null;
	effort: string | null;
	cwds: string[];
}
interface View {
	timeline: string[];
	error: string | null;
	diag: Array<{ level: string; message: string }>;
	native: boolean;
	/** What `setFooterModeFromCommand` answered. */
	nativeResult: boolean | null;
	/** What `setToolRows` answered. */
	message: string | null;
	/** Whether the editor factory handed pi an editor. */
	editorReturned: boolean | null;
	rows: { enabled: boolean; forced: boolean };
	prefs: unknown;
	label: string | null;
	widgets: string[];
	footer: "stock" | "taken";
	options: Record<string, unknown>;
	accent: string | null;
	patchFg: string;
	/** What `ccTheme().fg("accent", "x")` paints, `none` without a cached theme. */
	ccFg: string;
	/** What `ccTheme().bold("b")` paints, `none` without a cached theme. */
	ccBold: string;
	header: HeaderView | null;
	repaints: number;
	schemas: Record<string, unknown>;
	/** Whether every row the footer widget drew is blank; `null` when no footer widget is mounted. */
	blank: boolean | null;
	requests: number;
	json: Json | null;
	released: number;
}
interface Expected {
	steps: View[];
	states: string[];
}

const PROJ = "/tmp/proj";
const OTHER = "/tmp/other-project";
const PROCESS = "<process>";
const T0 = 1_700_000_000_000;
const DEFAULT_ACCENT = "\x1b[38;2;138;190;183m";
const RGB_OPEN = "\x1b[38;2;10;20;30m";
const C256_OPEN = "\x1b[38;5;99m";
const CLOSE = "\x1b[39m";
const LABEL = "✻ Thinking… (ctrl+t to expand)";
const TIP = "Tip: ctrl+t toggles collapsed thinking blocks (saved to settings.json)";
const SWITCH_NOTICE = "CC tool rows skipped during session switch — reopen the session to re-render (/claude-tools on to prevent)";
const PROBE = "cc-tui probe";
const BELOW = { placement: "belowEditor" };
const ON_MESSAGE = "CC tool rows on — every new tool call renders as CC rows (other renderers yield; execute untouched)";
const OFF_MESSAGE = "CC tool rows off — new tool calls render stock (another TUI extension, if any, takes over immediately)";

const STOCK_ROWS = ["setWorkingVisible:true", "setHiddenThinkingLabel", "setEditorComponent", "setFooter:stock", "setWidget:cc-status:off", "setWidget:cc-footer:off", "setWorkingIndicator", "setWorkingMessage"];
const NATIVE_FOOTER = ["setFooter:stock", "setWidget:cc-status:off", "setWidget:cc-footer"];
const COMPACT_FOOTER = ["setFooter", "setWidget:cc-footer", "setWidget:cc-status"];
const RELEASE_TUI = ["bridge:stop", "bus:close", "setHeader", "patches:restore"];
const RELEASE_RPC = ["bridge:stop", "bus:close", "patches:restore"];
const SITES: Record<Faults, string> = { bus: "bus activate", patches: "patches apply", header: "stale pi", editor: "editor factory", statusline: "in-process statusline factory" };
const SELF_SOURCE = SELF_SOURCES[0];

const USAGE_ONE: Usage = { input: 300, output: 40, cost: 0.3 };
const USAGE_TWO: Usage = { input: 1000, output: 200, cost: 0.25 };

const specOf = (s: SlotsSpec, tag: string, window: number): ResolvedSlots => ({
	mode: "tui",
	model: s.model === "none" ? undefined : s.model === "no-id" ? { name: `${tag} Model` } : { name: `${tag} Model`, id: `${tag.toLowerCase()}-1`, provider: `p${tag.toLowerCase()}`, contextWindow: window },
	cwd: s.cwd === "none" ? null : OTHER,
	branch: s.branch === "one" ? [USAGE_ONE] : s.branch === "two" ? [USAGE_ONE, USAGE_TWO] : [],
	hasBranch: s.branch !== "none",
	sessionId: "s-2",
	hasSessionId: s.session !== "none",
	theme: s.theme,
});

const resolve = (h: History): Plan => {
	const a: ResolvedSlots = { mode: "tui", model: { name: "GLM 5.3", id: "glm-5.3", provider: "zai", contextWindow: 200_000 }, cwd: PROJ, branch: [], hasBranch: true, sessionId: "s-1", hasSessionId: true, theme: "identity" };
	return { h, slots: { A: a, B: specOf(h.slots.B, "B", 1_000), C: specOf(h.slots.C, "C", 4_096), rpc: { ...a, mode: "rpc" } } };
};

interface ModelState {
	enabled: boolean;
	native: boolean;
	/** A footer requeue macrotask is pending. */
	requeue: boolean;
	/** A pending requeue was cancelled by a release; the macrotask it waited for shows nothing. */
	requeueKilled: boolean;
	/** The patches were applied at least once: the harness then holds the theme getter. */
	patchesApplied: boolean;
	armed: Faults | null;
	kind: FaultKind;
	rows: boolean;
	pref: boolean | undefined;
	yieldNotified: boolean;
	tipShown: boolean;
	/** A setup already found the thinking preference explicit. */
	tipDeclined: boolean;
	flag: boolean;
	flagNotified: boolean;
	schemas: Record<string, unknown>;
	/** The footer width the session last rendered at; 0 until one. */
	width: number;
	requests: number;
	json: Json | null;
	headerModel: string;
	/** `null`: the process cwd (no session directory is known). */
	headerCwd: string | null;
	ui: boolean;
	dock: boolean;
	headerFactory: boolean;
	/** A header component was built from a live factory, and the driver still holds it. */
	headerEver: boolean;
	editorFactory: boolean;
	editor: boolean;
	released: number;
	statusWidget: boolean;
	footerWidget: boolean;
	footerTaken: boolean;
	footerPlacement: boolean;
	footerHints: boolean;
	tools: ReadonlyArray<Tool | null>;
	usage: { last: Usage; total: Usage };
	label: string | null;
	themeFg: "unset" | SlotsSpec["theme"];
	/** The theme the accent cache last saw with an `fg`, or `null` (the projection's `ccTheme()` answer). */
	ccTheme: SlotsSpec["theme"] | null;
	accent: string;
	accentBuilt: string | null;
	effort: string | undefined;
	modelName: string;
	provider: string;
	window: number;
	settings: Settings;
	everReleased: boolean;
}

type Diag = View["diag"][number];

const NOTHING: Usage = { input: 0, output: 0, cost: 0 };
const initial = (h: History): ModelState => ({
	enabled: false,
	native: false,
	requeue: false,
	requeueKilled: false,
	patchesApplied: false,
	armed: null,
	kind: "error",
	// The constructor: the saved choice and the environment decide the rows before any enable.
	rows: h.saved !== "off",
	pref: h.saved === "auto" ? undefined : h.saved === "on",
	yieldNotified: false,
	tipShown: false,
	tipDeclined: false,
	flag: false,
	flagNotified: false,
	schemas: {},
	width: 0,
	requests: 0,
	json: null,
	headerModel: "Default model",
	headerCwd: null,
	ui: false,
	dock: false,
	headerFactory: false,
	headerEver: false,
	editorFactory: false,
	editor: false,
	released: 0,
	statusWidget: false,
	footerWidget: false,
	footerTaken: false,
	footerPlacement: false,
	footerHints: true,
	tools: [tool("read", "builtin")],
	usage: { last: NOTHING, total: NOTHING },
	label: null,
	themeFg: "unset",
	ccTheme: null,
	accent: DEFAULT_ACCENT,
	accentBuilt: null,
	effort: "medium",
	modelName: "",
	provider: "",
	window: 0,
	settings: h.settings,
	everReleased: false,
});

/** The source string pi reports for a tool: pi's own, this package's, another extension's, or none. */
const sourceOf = (source: ToolSource, h: History): string | undefined => (source === "builtin" ? "builtin" : source === "self" ? SELF_SOURCE : source === "other" ? h.otherSource : undefined);

/** The first of the builtin seven, in the set's order, that a source other than pi's or this package's owns. */
const ownerOf = (tools: ReadonlyArray<Tool | null>, h: History): string | undefined => {
	for (const name of BUILTIN_SEVEN) {
		if (tools.find((t) => t?.name === name)?.source === "other") return sourceOf("other", h);
	}
	return undefined;
};

const paramsOf = (t: Tool): Record<string, unknown> => ({ title: t.name, tag: t.params });
/** The schemas after a refresh: the parameters of every tool that has some; an empty seat in the list is passed over. */
const refreshed = (tools: ReadonlyArray<Tool | null>): Record<string, unknown> => {
	const out: Record<string, unknown> = {};
	for (const t of tools) {
		if (t === null || t.params === "none") continue;
		out[t.name] = paramsOf(t);
	}
	return out;
};

const labelOf = (model: { id?: string; provider?: string } | undefined): string => (model?.id ? (model.provider ? `${model.provider}/${model.id}` : model.id) : "Default model");

/** The thinking preference is explicit: an injected reader says so; else settings.json holds a boolean under `hideThinkingBlock`. An unreadable file counts as explicit: the session stays quiet rather than nag. */
const explicit = (h: History, settings: Settings): boolean => (h.prefSource === "dep-true" ? true : h.prefSource === "dep-false" ? false : settings === "explicit-true" || settings === "explicit-false" || settings === "unreadable-json" || settings === "unreadable-dir");

const prefsOf = (pref: boolean | undefined): unknown => (pref === undefined ? { statusLine: { enabled: true } } : { statusLine: { enabled: true }, toolRows: pref });

const jsonOf = (s: ModelState): Json => ({
	model: { display_name: s.modelName || "no model", id: s.provider ? `${s.provider}/${s.modelName || "model"}` : s.modelName },
	provider: s.provider,
	cwd: s.headerCwd ?? PROCESS,
	window: s.window,
	lastIn: s.usage.last.input,
	lastOut: s.usage.last.output,
	totalIn: s.usage.total.input,
	totalOut: s.usage.total.output,
	cost: s.usage.total.cost,
	effort: s.effort ?? "",
	at: s.width || 100,
});

const paint = (theme: SlotsSpec["theme"], text: string): string => (theme === "rgb" ? `${RGB_OPEN}${text}${CLOSE}` : theme === "256" ? `${C256_OPEN}${text}${CLOSE}` : text);
/** The opening SGR of the theme's accent paint, when it is a `38;` sequence. */
const accentOpen = (theme: SlotsSpec["theme"]): string | undefined => (theme === "rgb" ? RGB_OPEN : theme === "256" ? C256_OPEN : undefined);

const scan = (branch: ReadonlyArray<Usage>): ModelState["usage"] => ({
	last: branch.at(-1) ?? NOTHING,
	total: branch.reduce((acc, u) => ({ input: acc.input + u.input, output: acc.output + u.output, cost: acc.cost + u.cost }), NOTHING),
});

/** What the rollback logs about a throw: the error's message, or the thrown value's string form. */
const reasonOf = (point: Faults, kind: FaultKind): string => (point === "header" ? SITES.header : kind === "string" ? `boom: ${SITES[point]}` : kind === "undefined" ? "undefined" : `boom: ${SITES[point]}`);

/** What a release gives back and clears. Nothing taken, nothing given: the call returns at once. */
const release = (s: ModelState, ui: ResolvedSlots, out: string[], entered: string[]): ModelState => {
	if (!s.enabled) return s;
	out.push(...(ui.mode === "tui" ? RELEASE_TUI : RELEASE_RPC));
	entered.push("released");
	if (s.dock) entered.push("dock-dropped");
	if (s.requeue) entered.push("requeue-cancelled");
	return { ...s, enabled: false, requeue: false, requeueKilled: s.requeue || s.requeueKilled, dock: false, ui: false, headerFactory: ui.mode === "tui" ? false : s.headerFactory, released: s.released + (s.editor ? 1 : 0), editor: false, headerModel: "Default model", headerCwd: null, ccTheme: null, everReleased: true };
};

/** pi's own loader row, thinking label, editor, footer and widgets, in place of the session's. */
const restoreStock = (s: ModelState, out: string[]): ModelState => {
	out.push(...STOCK_ROWS);
	return { ...s, statusWidget: false, footerWidget: false, footerTaken: false, footerPlacement: false, label: null, editorFactory: false };
};

/** The footer layout the mode asks for, written to the slots. */
const applyFooterMode = (s: ModelState, out: string[], entered: string[]): ModelState => {
	entered.push(s.native ? "native-on" : "compact");
	if (s.native) {
		out.push(...NATIVE_FOOTER);
		return { ...s, statusWidget: false, footerWidget: true, footerTaken: false, footerPlacement: true, footerHints: true };
	}
	out.push(...COMPACT_FOOTER);
	return { ...s, statusWidget: true, footerWidget: true, footerTaken: true, footerPlacement: true, footerHints: true, requeue: true, requeueKilled: false };
};

/** `enable` on a TUI ui: what was taken is released, then the setup takes everything or throws at the armed collaboration point. */
const enableIn = (s0: ModelState, ui: ResolvedSlots, h: History, out: string[], diag: Diag[], entered: string[]): ModelState => {
	let s = release(s0, ui, out, entered);
	s = { ...s, ui: true };
	const armed = s.armed;
	const rollback = (point: Faults): ModelState => {
		diag.push({ level: "warn", message: `[claude-tui] enable failed and rolled back: ${reasonOf(point, s.kind)}` });
		entered.push("rolled-back", `rolled-back-${point}`, `rolled-back-${point === "header" ? "error" : s.kind}`);
		// A flag raised in the switch window is dropped with the setup that would have consumed it later.
		if (s.flag && (point === "bus" || point === "patches")) entered.push("stray-flag-dropped");
		const thrown: string[] = [];
		let r = release({ ...s, enabled: true }, ui, thrown, []);
		r = restoreStock(r, thrown);
		out.push(...thrown);
		return { ...r, armed: null, flag: false };
	};
	if (armed === "bus") return rollback("bus");
	s = { ...s, enabled: true, armed: null };
	out.push("bus:activate");
	if (ui.theme !== "no-fg" && ui.theme !== "none") s = { ...s, themeFg: ui.theme };
	// cacheAccentAnsi keeps the theme around for the projection: one with an `fg`, else none.
	s = { ...s, ccTheme: ui.theme === "no-fg" || ui.theme === "none" ? null : ui.theme };
	const open = accentOpen(ui.theme);
	if (open !== undefined) s = { ...s, accent: open };
	else entered.push("accent-kept");
	if (ui.theme === "rgb") entered.push("accent-rgb");
	if (ui.theme === "256") entered.push("accent-256");
	if (ui.theme === "none") entered.push("no-theme");
	s = { ...s, modelName: ui.model?.name || ui.model?.id || "", provider: ui.model?.provider || "", window: ui.model?.contextWindow || 0, headerModel: labelOf(ui.model), headerCwd: ui.cwd };
	entered.push(ui.model === undefined ? "header-default-model" : ui.model.id === undefined ? "header-no-id" : "header-model", ui.cwd === null ? "header-no-cwd" : "header-other-cwd");
	// The environment switch and a saved choice decide before any owner is looked for; an armed header fault keeps pi's tool list unreadable.
	const owner = !h.envOff && s.pref === undefined && armed !== "header" ? ownerOf(s.tools, h) : undefined;
	s = { ...s, rows: h.envOff || s.pref === false ? false : s.pref === true ? true : !owner };
	if (h.envOff) entered.push("env-off");
	else if (s.pref === false) entered.push("pref-off");
	else if (s.pref === true) entered.push("pref-on");
	else if (owner) {
		if (s.yieldNotified) entered.push("auto-yield-once");
		entered.push("auto-yield");
	} else entered.push("auto-keeps");
	if (owner && !s.yieldNotified) {
		s = { ...s, yieldNotified: true };
		out.push(`notify:CC tool rows auto-off — tools owned by ${owner} (run /claude-tools on to override)`);
	}
	if (s.flag) {
		if (s.flagNotified) entered.push("switch-notice-once");
		else {
			// Delivered once per process: the notice clears the flag; a later flag raises no notice.
			s = { ...s, flagNotified: true, flag: false };
			out.push(`notify:${SWITCH_NOTICE}`);
			entered.push("switch-notice");
		}
	}
	out.push(`bridge:start:${ui.hasSessionId ? ui.sessionId : "null"}`);
	if (armed === "patches") return rollback("patches");
	out.push("patches:apply", "setTitle", "setHeader");
	s = { ...s, headerFactory: true, patchesApplied: true };
	if (armed === "header") return rollback("header");
	out.push("setEditorComponent");
	s = { ...s, editorFactory: true };
	if (armed === "editor") return rollback("editor");
	s = { ...s, editor: true, released: s.released + (s.editor ? 1 : 0), accentBuilt: s.accent };
	s = applyFooterMode(s, out, entered);
	out.push("setWorkingVisible:false", "setHiddenThinkingLabel");
	s = { ...s, label: LABEL };
	if (s.tipShown || explicit(h, s.settings)) {
		if (s.tipShown) entered.push("tip-once");
		else entered.push("no-tip");
		if (explicit(h, s.settings)) s = { ...s, tipDeclined: true };
	} else {
		s = { ...s, tipShown: true };
		out.push(`notify:${TIP}`);
		entered.push(s.tipDeclined ? "tip-later" : "tip");
	}
	if (armed === "statusline") return rollback("statusline");
	if (s.width > 0) {
		s = { ...s, requests: s.requests + 1, json: jsonOf(s) };
		entered.push("refresh-at-setup");
	} else entered.push("no-refresh-before-width");
	entered.push(s.everReleased ? "re-enabled" : "enabled");
	return s;
};

interface StepResult {
	s: ModelState;
	view: View;
	entered: string[];
}

const step = (state: ModelState, op: Op, plan: Plan): StepResult => {
	const out: string[] = [];
	const diag: Diag[] = [];
	const entered: string[] = [];
	let s = state;
	let error: string | null = null;
	let nativeResult: boolean | null = null;
	let message: string | null = null;
	let editorReturned: boolean | null = null;
	let blank: boolean | null = null;
	const { h, slots } = plan;
	switch (op.op) {
		case "arm":
			s = { ...s, armed: op.fault, kind: op.kind };
			break;
		case "enable":
		case "start": {
			const ui = slots[op.slots];
			if (ui.mode !== "tui") {
				entered.push("rpc");
				break;
			}
			if (op.op === "start") {
				s = { ...s, usage: scan(ui.branch) };
				if (ui.branch.length > 0) entered.push("usage-scanned");
			}
			s = enableIn(s, ui, h, out, diag, entered);
			if (op.op === "start") {
				if (s.enabled) {
					s = { ...s, schemas: refreshed(s.tools) };
					entered.push("start-scanned");
				}
				out.push(`obs:scan:${ui.branch.length}`, "bus:retry");
			}
			break;
		}
		case "disable": {
			const ui = op.rpc ? slots.rpc : slots.A;
			s = release(s, ui, out, entered);
			if (ui.mode === "tui") s = restoreStock(s, out);
			break;
		}
		case "shutdown": {
			const ui = op.rpc ? slots.rpc : slots.A;
			s = release(s, ui, out, entered);
			out.push("bridge:dispose");
			if (ui.mode === "tui") {
				out.push("setWorkingIndicator", "setEditorComponent");
				s = { ...s, editorFactory: false };
			}
			break;
		}
		case "footer": {
			s = { ...s, native: op.arg === "on" ? true : op.arg === "off" ? false : !s.native };
			nativeResult = s.native;
			if (!s.enabled) entered.push("disabled-change");
			else if (op.rpc) entered.push("rpc-change");
			else s = applyFooterMode(s, out, entered);
			break;
		}
		case "tools": {
			// Without an argument the command resets to auto while nothing is saved, and toggles otherwise.
			if (op.arg === "auto" || (op.arg === "" && s.pref === undefined)) {
				s = { ...s, pref: undefined };
				const owner = ownerOf(s.tools, h);
				s = { ...s, rows: !owner };
				message = owner ? `CC tool rows auto-off — tools owned by ${owner} (run /claude-tools on to override)` : "CC tool rows auto-on — no other owner detected";
				entered.push(owner ? "tools-auto-yield" : "tools-auto");
			} else if (op.arg === "") {
				const next = !s.rows;
				s = { ...s, pref: next, rows: next };
				message = next ? ON_MESSAGE : OFF_MESSAGE;
				entered.push(next ? "tools-on" : "tools-off");
			} else {
				s = { ...s, pref: op.arg === "on", rows: op.arg === "on" };
				message = op.arg === "on" ? ON_MESSAGE : OFF_MESSAGE;
				entered.push(op.arg === "on" ? "tools-on" : "tools-off");
			}
			break;
		}
		case "mcp": {
			if (s.enabled) s = { ...s, schemas: refreshed(s.tools) };
			entered.push(s.enabled ? "schemas-refreshed" : "schemas-frozen");
			break;
		}
		case "toolsList":
			s = { ...s, tools: op.tools };
			break;
		case "settings":
			s = { ...s, settings: op.variant };
			break;
		case "model": {
			if (!s.enabled) break;
			const m = op.model;
			const spec = m.kind === "none" ? undefined : m.kind === "no-id" ? { name: m.name } : { name: m.name, id: `${m.name.toLowerCase()}-1`, provider: m.provider };
			s = { ...s, modelName: m.kind === "none" ? "" : m.name, provider: m.kind === "full" ? m.provider : "", window: m.kind === "full" ? m.window : 0, headerModel: labelOf(spec), requests: s.requests + 1 };
			s = { ...s, json: jsonOf(s) };
			entered.push(m.kind === "none" ? "header-default-model" : m.kind === "no-id" ? "header-no-id" : "header-model", "model-selected");
			break;
		}
		case "host":
			s = { ...s, effort: op.effort === "none" ? undefined : op.effort };
			entered.push(op.effort === "none" ? "effort-off" : "host-effort");
			break;
		case "render": {
			// The status row's render, then the footer widget's (when one is mounted): each retries the bus once; the footer's width is the one the statusline is asked at.
			out.push("bus:retry");
			s = { ...s, dock: true };
			if (s.footerWidget) {
				out.push("bus:retry");
				blank = !s.footerHints;
				// Only a width the footer has not seen yet asks the statusline again.
				if (op.width !== s.width) {
					s = { ...s, width: op.width };
					if (s.enabled) s = { ...s, requests: s.requests + 1, json: jsonOf(s) };
				}
				entered.push("footer-peeked");
			}
			entered.push("docked");
			break;
		}
		case "macrotask":
			if (s.requeue) {
				s = { ...s, requeue: false };
				if (s.enabled && !s.native && s.ui) {
					out.push("setWidget:cc-status");
					s = { ...s, statusWidget: true };
					entered.push("requeue-fires");
				} else entered.push(s.native ? "requeue-ended-by-mode" : "requeue-ended-by-release");
			} else if (s.requeueKilled) {
				s = { ...s, requeueKilled: false };
				entered.push("requeue-ended-by-release");
			}
			break;
		case "remount":
			if (s.editorFactory) {
				// A remount reaches the editor factory: an armed fault there fires, after the editor it replaces was released.
				if (s.armed === "editor") {
					error = reasonOf("editor", s.kind);
					s = { ...s, armed: null, released: s.released + (s.editor ? 1 : 0) };
					break;
				}
				s = { ...s, released: s.released + (s.editor ? 1 : 0), editor: true, accentBuilt: s.accent };
				editorReturned = true;
				entered.push("remounted");
			}
			break;
		case "flag":
			s = { ...s, flag: true };
			break;
		default:
			break;
	}
	// The probes: a repaint the session is asked for reaches the dock it captured; a notification handed to it reaches its ui.
	const repaints = s.dock ? 1 : 0;
	if (s.ui) out.push(`notify:${PROBE}`);
	if (s.headerFactory) s = { ...s, headerEver: true };
	if (s.headerEver && !s.enabled) entered.push("stale-header");
	const schemas: Record<string, unknown> = {};
	for (const t of s.tools) if (t && s.schemas[t.name] !== undefined) schemas[t.name] = s.schemas[t.name];
	const widgets = [...(s.statusWidget ? ["cc-status"] : []), ...(s.footerWidget ? ["cc-footer"] : [])].sort();
	const view: View = {
		timeline: out,
		error,
		diag,
		native: s.native,
		nativeResult,
		message,
		editorReturned,
		rows: { enabled: s.rows, forced: s.pref === true },
		prefs: prefsOf(s.pref),
		label: s.label,
		widgets,
		footer: s.footerTaken ? "taken" : "stock",
		options: { "cc-status": null, "cc-footer": s.footerPlacement ? BELOW : null },
		accent: s.accentBuilt,
		patchFg: s.patchesApplied && s.themeFg !== "unset" ? paint(s.themeFg, "x") : "none",
		ccFg: s.ccTheme === null ? "none" : paint(s.ccTheme, "x"),
		ccBold: s.ccTheme === null ? "none" : "b",
		header: s.headerEver ? { model: s.headerModel, effort: s.effort ?? "off", cwds: s.headerCwd === null ? [] : [s.headerCwd] } : null,
		repaints,
		schemas,
		blank,
		requests: s.requests,
		json: s.json,
		released: s.released,
	};
	return { s, view, entered };
};

/** Why this predicts the promises: the session is a transition table — every call either takes slots (a setup), gives them back (a release, a stock restore), or moves one setting; a setup is a fixed sequence of acquisitions with one possible throw, and what it had taken by then decides what the rollback writes; the requeue, the dock and the ui live exactly between a setup and the release that ends it. */
const model = (plan: Plan): Expected => {
	let state = initial(plan.h);
	const entered = new Set<string>();
	const steps = plan.h.ops.map((op) => {
		const next = step(state, op, plan);
		state = next.s;
		for (const name of next.entered) entered.add(name);
		return next.view;
	});
	return { steps, states: [...entered] };
};

// Driver ---------------------------------------------------------------------------------------------

type Component = { render(width: number): string[]; dispose?(): void };
const IDENTITY = { fg: (_c: string, s: string): string => s, bold: (s: string): string => s };
const FOOT_ARGS: Record<FootArg, string> = { on: "on", off: "off", toggle: "" };

const themeOf = (spec: SlotsSpec["theme"]): unknown => {
	switch (spec) {
		case "rgb":
			return { fg: (c: string, s: string): string => (c === "accent" ? `${RGB_OPEN}${s}${CLOSE}` : s), bold: (s: string): string => s };
		case "256":
			return { fg: (c: string, s: string): string => (c === "accent" ? `${C256_OPEN}${s}${CLOSE}` : s), bold: (s: string): string => s };
		case "no-fg":
			return { bold: (s: string): string => s };
		case "none":
			return undefined;
		default:
			return IDENTITY;
	}
};

const modelOf = (m: ModelSpec): Parameters<Harness["session"]["onModelSelect"]>[0] => (m.kind === "none" ? null : m.kind === "no-id" ? { name: m.name } : { name: m.name, id: `${m.name.toLowerCase()}-1`, provider: m.provider, contextWindow: m.window });

const writeSettings = (dir: string, variant: Settings): void => {
	const file = join(dir, "settings.json");
	rmSync(file, { recursive: true, force: true });
	const choose = (hideThinkingBlock: unknown): void => void writeFileSync(file, JSON.stringify({ hideThinkingBlock }));
	switch (variant) {
		case "missing":
			return;
		case "no-key":
			return void writeFileSync(file, JSON.stringify({ theme: "claude-code" }));
		case "explicit-true":
			return choose(true);
		case "explicit-false":
			return choose(false);
		case "non-boolean":
			return choose("yes");
		case "unreadable-json":
			return void writeFileSync(file, "{ not json");
		case "unreadable-dir":
			return void mkdirSync(file);
	}
};

/** The header's two text rows: `model · effort effort` and the directory, read off the box. */
const headerViewOf = (rows: string[]): HeaderView => {
	const row = rows.find((r) => r.includes(" effort"));
	const text = row?.replaceAll("│", "").trim() ?? "";
	const m = /^(.+?) · (\S+) effort\b/.exec(text);
	return { model: m ? m[1]! : null, effort: m ? m[2]! : null, cwds: [PROJ, OTHER].filter((c) => rows.some((r) => r.includes(c))) };
};

const driver = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const clock = useOracleClock({ maxTimers: 200 });
	vi.setSystemTime(T0);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const h = setupSession({ prefs: plan.h.saved === "auto" ? JSON.stringify({ statusLine: { enabled: true } }) : JSON.stringify({ statusLine: { enabled: true }, toolRows: plan.h.saved === "on" }), noThinkingPrefDep: plan.h.prefSource === "file", thinkingPref: plan.h.prefSource === "dep-false" ? false : undefined });
	const agentDir = mkdtempSync(join(tmpdir(), "cc-tui-oracle-agent-"));
	const homeDir = mkdtempSync(join(tmpdir(), "cc-tui-oracle-home-"));
	const saved = { home: process.env.CC_TUI_ORACLE_HOME, agent: process.env.PI_CODING_AGENT_DIR, rows: process.env.CC_TUI_TOOL_ROWS };
	try {
		if (plan.h.settingsAt === "agent") {
			process.env.PI_CODING_AGENT_DIR = agentDir;
			delete process.env.CC_TUI_ORACLE_HOME;
		} else {
			delete process.env.PI_CODING_AGENT_DIR;
			process.env.CC_TUI_ORACLE_HOME = homeDir;
		}
		// pi looks for settings.json in its agent directory: `PI_CODING_AGENT_DIR`, else `.pi/agent` under the home directory.
		const settingsDir = plan.h.settingsAt === "agent" ? agentDir : join(homeDir, ".pi", "agent");
		mkdirSync(settingsDir, { recursive: true });
		writeSettings(settingsDir, plan.h.settings);
		const slots: Record<"B" | "C", UiSlots> = { B: makeSlots("tui", h.rec), C: makeSlots("tui", h.rec) };
		for (const name of ["B", "C"] as const) {
			const spec = plan.slots[name];
			const ui = slots[name];
			if (spec.model === undefined) delete ui.model;
			else ui.model = spec.model;
			if (spec.cwd === null) delete ui.cwd;
			else ui.cwd = spec.cwd;
			if (spec.theme === "none") delete ui.theme;
			else ui.theme = themeOf(spec.theme) as UiSlots["theme"];
			if (spec.hasBranch) ui.branch = () => spec.branch.map((u) => ({ type: "message", message: { role: "assistant", usage: { input: u.input, output: u.output, cost: { total: u.cost } } } }));
			else delete ui.branch;
			if (spec.hasSessionId) ui.sessionId = () => spec.sessionId;
			else delete ui.sessionId;
		}
		const ctxOf = (name: SlotName): UiSlots => (name === "A" ? h.slots : name === "rpc" ? h.rpc : slots[name]);
		const setTools = (list: ReadonlyArray<Tool | null>): void => {
			h.deps.tools.length = 0;
			for (const t of list) {
				if (t === null) h.deps.tools.push(null as never);
				else h.deps.tools.push({ name: t.name, parameters: t.params === "none" ? undefined : paramsOf(t), ...(t.source === "none" ? {} : { sourceInfo: { source: sourceOf(t.source, plan.h) } }) } as never);
			}
		};
		let armed: Faults | null = null;
		let repaints = 0;
		const tui = { requestRender: () => void repaints++ };
		let headerRef: Component | null = null;
		let headerFactorySeen: unknown = undefined;
		for (const op of plan.h.ops) {
			const mark = h.timeline.length;
			const diagMark = diagLog.length;
			let error: string | null = null;
			let nativeResult: boolean | null = null;
			let message: string | null = null;
			let editorReturned: boolean | null = null;
			let blank: boolean | null = null;
			let header: HeaderView | null = null;
			let repaintDelta = 0;
			try {
				switch (op.op) {
					case "arm":
						h.deps.faults.clear();
						armed = op.fault;
						if (op.fault !== null && op.fault !== "header") h.deps.faults.add(op.fault);
						h.deps.faultKind = op.kind;
						break;
					case "enable":
					case "start": {
						// The environment switch and the header fault hold only while the call runs.
						const ctx = ctxOf(op.slots);
						const tui = ctx.mode === "tui";
						// A non-TUI process never reaches the collaboration points: the fault stays armed.
						if (plan.h.envOff) process.env.CC_TUI_TOOL_ROWS = "0";
						h.deps.poisonPi = tui && armed === "header";
						try {
							if (op.op === "enable") h.session.enable(ctx);
							else h.session.onSessionStart(ctx);
						} finally {
							if (plan.h.envOff) delete process.env.CC_TUI_TOOL_ROWS;
							h.deps.poisonPi = false;
						}
						if (tui) {
							armed = null;
							h.deps.faults.clear();
						}
						break;
					}
					case "disable":
						h.session.disable(op.rpc ? h.rpc : h.slots);
						break;
					case "shutdown":
						h.session.shutdown(op.rpc ? h.rpc : h.slots);
						break;
					case "footer":
						nativeResult = h.session.setFooterModeFromCommand(FOOT_ARGS[op.arg], op.rpc ? h.rpc : h.slots).native;
						break;
					case "tools":
						message = h.session.setToolRows(op.arg, h.slots);
						break;
					case "mcp":
						h.session.onMcpServersChange();
						break;
					case "toolsList":
						setTools(op.tools);
						break;
					case "settings":
						writeSettings(settingsDir, op.variant);
						break;
					case "model":
						h.session.onModelSelect(modelOf(op.model));
						break;
					case "host":
						h.setHost(op.effort === "none" ? { effort: undefined } : { effort: op.effort });
						break;
					case "render": {
						h.session.renderStatusRow(op.width, IDENTITY, tui);
						const widget = h.rec.widgetContent.get("cc-footer");
						if (typeof widget === "function") {
							const rows = (widget(tui, IDENTITY) as Component).render(op.width);
							blank = rows.length > 0 && rows.every((r) => r.trim() === "");
						}
						break;
					}
					case "macrotask":
						await vi.advanceTimersByTimeAsync(0);
						break;
					case "remount": {
						const factory = h.rec.editorFactory;
						if (typeof factory === "function") {
							const editor = (factory as (t: unknown, theme: unknown, keybindings: unknown) => unknown)(tui, IDENTITY, {});
							editorReturned = editor !== undefined && editor !== null;
							if (armed === "editor") {
								armed = null;
								h.deps.faults.clear();
							}
						}
						break;
					}
					case "flag":
						h.session.flagSuspiciousYield();
						break;
					default:
						break;
				}
			} catch (thrown) {
				error = String((thrown as Error)?.message ?? thrown);
			}
			// The probes: a repaint the session is asked for, and a notification handed to it; then the header,
			// built from the live factory, or the last one built once the slot is released.
			try {
				const before = repaints;
				h.session.requestRender();
				h.session.displayNotification(PROBE, "info");
				repaintDelta = repaints - before;
				const factory = h.rec.headerFactory;
				if (typeof factory === "function" && factory !== headerFactorySeen) {
					headerRef?.dispose?.();
					headerFactorySeen = factory;
					headerRef = factory(tui, IDENTITY) as Component;
				}
				if (headerRef) header = headerViewOf(headerRef.render(160));
			} catch (thrown) {
				error = `${error ?? ""}${error ? "; " : ""}${String((thrown as Error)?.message ?? thrown)}`;
			}
			const getter = h.rec.patchThemeGetter;
			const fg = getter ? getter() : null;
			let patchFg = "none";
			if (fg !== null) {
				try {
					patchFg = fg("accent", "x");
				} catch (thrown) {
					patchFg = `throws: ${String((thrown as Error)?.message ?? thrown)}`;
				}
			}
			let ccFg = "none";
			let ccBold = "none";
			const cct = h.session.ccTheme();
			if (cct !== null) {
				try {
					ccFg = cct.fg("accent", "x") ?? "∅";
					ccBold = cct.bold("b") ?? "∅";
				} catch (thrown) {
					ccFg = `throws: ${String((thrown as Error)?.message ?? thrown)}`;
				}
			}
			const last = h.deps.statusline.requests.at(-1);
			let json: Json | null = null;
			if (last) {
				const doc = JSON.parse(last[0]) as { model: { display_name: string; id: string }; pi: { provider: string; cost_usd: number; effort: string }; workspace: { current_dir: string }; context_window: { context_window_size: number; current_usage: { input_tokens: number; output_tokens: number }; total_input_tokens: number; total_output_tokens: number } };
				json = { model: doc.model, provider: doc.pi.provider, cwd: doc.workspace.current_dir === process.cwd() ? PROCESS : doc.workspace.current_dir, window: doc.context_window.context_window_size, lastIn: doc.context_window.current_usage.input_tokens, lastOut: doc.context_window.current_usage.output_tokens, totalIn: doc.context_window.total_input_tokens, totalOut: doc.context_window.total_output_tokens, cost: doc.pi.cost_usd, effort: doc.pi.effort, at: last[1] };
			}
			const schemas: Record<string, unknown> = {};
			for (const t of h.deps.tools) {
				if (!t) continue;
				const schema = h.session.schemaFor(t.name);
				if (schema !== undefined) schemas[t.name] = schema;
			}
			observe("step", {
				timeline: h.timeline.slice(mark),
				error,
				diag: diagLog.slice(diagMark),
				native: h.session.footerMode(),
				nativeResult,
				message,
				editorReturned,
				rows: { enabled: h.session.toolRowsDecisionInput().toolRowsEnabled, forced: h.session.toolRowsDecisionInput().forced },
				prefs: existsSync(h.prefsPath) ? JSON.parse(readFileSync(h.prefsPath, "utf8")) : null,
				label: h.rec.thinkingLabelText,
				widgets: [...h.rec.widgetContent].filter(([, v]) => v !== undefined).map(([k]) => k).sort(),
				footer: h.rec.footerSlot.at(-1) === undefined ? "stock" : "taken",
				options: { "cc-status": h.rec.widgetOptions.get("cc-status") ?? null, "cc-footer": h.rec.widgetOptions.get("cc-footer") ?? null },
				accent: h.rec.editorAccent,
				patchFg,
				ccFg,
				ccBold,
				header,
				repaints: repaintDelta,
				schemas,
				blank,
				requests: h.deps.statusline.requests.length,
				json,
				released: h.rec.editorReleased,
			} satisfies View);
		}
		headerRef?.dispose?.();
	} finally {
		if (saved.rows === undefined) delete process.env.CC_TUI_TOOL_ROWS;
		else process.env.CC_TUI_TOOL_ROWS = saved.rows;
		if (saved.home === undefined) delete process.env.CC_TUI_ORACLE_HOME;
		else process.env.CC_TUI_ORACLE_HOME = saved.home;
		if (saved.agent === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = saved.agent;
		rmSync(agentDir, { recursive: true, force: true });
		rmSync(homeDir, { recursive: true, force: true });
		h.dispose();
		warn.mockRestore();
		clock.release();
	}
};

// Histories: the constructed ones --------------------------------------------------------------------

type Constructed = NonNullable<GeneratedHistories<History>["constructed"]>;
const full = (name: string, provider: string, window: number): ModelSpec => ({ kind: "full", name, provider, window });
const noId = (name: string): ModelSpec => ({ kind: "no-id", name, provider: "", window: 0 });
const none: ModelSpec = { kind: "none", name: "", provider: "", window: 0 };
const withSlots = (g: History, patch: Partial<Record<"B" | "C", Partial<SlotsSpec>>>): History["slots"] => ({ B: { ...g.slots.B, ...patch.B }, C: { ...g.slots.C, ...patch.C } });

const footerConstructed: Constructed = [
	{ name: "native on, then compact again", enters: ["enabled", "native-on", "compact", "requeue-fires"], build: (g): History => build(g, [enable("A"), macrotask, footer("on"), footer("off"), macrotask]) },
	{ name: "the requeue ends by the native footer", enters: ["compact", "native-on", "requeue-ended-by-mode"], build: (g): History => build(g, [enable("B"), footer("off"), footer("on"), macrotask]) },
	{ name: "the requeue ends by a disable", enters: ["released", "requeue-ended-by-release"], build: (g): History => build(g, [enable(), footer("off"), disable(), macrotask]) },
	{ name: "a requeue replaced by a newer one fires once", enters: ["requeue-fires"], build: (g): History => build(g, [enable(), footer("off"), footer("off"), macrotask]) },
	{ name: "a change while disabled touches no slot", enters: ["disabled-change", "native-on"], build: (g): History => build(g, [footer("toggle"), footer("on"), enable()]) },
	{ name: "a change from a non-TUI process touches no slot", enters: ["rpc-change", "native-on", "compact"], build: (g): History => build(g, [enable(), footer("on", true), footer("off", true), footer("on")]) },
	{ name: "the package's line with and without the native footer", enters: ["footer-peeked", "native-on", "compact"], build: (g): History => build(g, [enable(), render(77), footer("on"), render(77)]) },
	{ name: "a toggle flips the footer", enters: ["native-on", "compact"], build: (g): History => build(g, [enable("C"), footer("toggle"), footer("toggle")]) },
];

const toolsConstructed: Constructed = [
	{ name: "the environment switches the rows off, whatever the saved choice", enters: ["env-off"], build: (g): History => build(g, [enable()], { envOff: true, saved: g.saved === "off" ? "on" : g.saved }) },
	{ name: "the saved choice wins over an owner", enters: ["enabled", "pref-off", "pref-on", "re-enabled"], build: (g): History => build(g, [toolsList(tool("read", "other")), enable(), tools("on"), enable()], { saved: "off" }) },
	{ name: "auto keeps the rows for pi's, this package's and unnamed sources", enters: ["auto-keeps"], build: (g): History => build(g, [toolsList(tool("read", "none"), tool("grep", "self"), tool("mcp_x", "other"), tool("edit", "builtin")), enable()]) },
	{ name: "auto yields to the first of the seven another extension owns", enters: ["auto-yield"], build: (g): History => build(g, [toolsList(tool("read", "none"), tool("bash", "other"), tool("edit", "other")), enable()]) },
	{ name: "auto yields to another owner once", enters: ["auto-yield", "auto-yield-once", "tools-auto-yield", "re-enabled"], build: (g): History => build(g, [toolsList(tool("edit", "other")), enable(), disable(), enable(), tools("auto")]) },
	{ name: "the commands on, off and auto save the choice", enters: ["tools-on", "tools-off", "tools-auto"], build: (g): History => build(g, [enable(), tools("on"), tools("off"), tools("auto")]) },
	{ name: "the command without an argument resets, then toggles", enters: ["tools-auto", "tools-on", "tools-off"], build: (g): History => build(g, [enable(), tools(""), tools(""), tools("on"), tools(""), tools("")]) },
	{ name: "a self-owned mcp tool ahead of a foreign builtin", enters: ["auto-yield"], build: (g): History => build(g, [toolsList(tool("mcp_x", "self"), tool("read", "other")), enable()]) },
	{ name: "the schemas follow the tools at session start and on MCP changes", enters: ["start-scanned", "schemas-refreshed", "schemas-frozen"], build: (g): History => build(g, [toolsList(tool("read", "builtin", "a"), tool("bash", "builtin"), tool("mcp_x", "other", "b")), start(), toolsList(tool("read", "builtin", "b"), null), mcp, disable(), toolsList(tool("grep", "builtin", "a")), mcp]) },
	{ name: "a session start in a non-TUI process refreshes nothing", enters: ["rpc", "schemas-frozen"], build: (g): History => build(g, [mcp, start("rpc")]) },
];

const thinkingConstructed: Constructed = [
	{ name: "no settings file", enters: ["enabled", "tip"], build: (g): History => build(g, [enable()], { settings: "missing" }) },
	{ name: "a settings file without the key", enters: ["tip"], build: (g): History => build(g, [enable("B")], { settings: "no-key" }) },
	{ name: "a value that is not a boolean", enters: ["tip"], build: (g): History => build(g, [enable()], { settings: "non-boolean" }) },
	{ name: "an explicit true", enters: ["no-tip"], build: (g): History => build(g, [enable()], { settings: "explicit-true" }) },
	{ name: "an explicit false", enters: ["no-tip"], build: (g): History => build(g, [enable()], { settings: "explicit-false" }) },
	{ name: "a file that is not JSON", enters: ["no-tip"], build: (g): History => build(g, [enable()], { settings: "unreadable-json" }) },
	{ name: "a directory in place of the file", enters: ["no-tip"], build: (g): History => build(g, [enable()], { settings: "unreadable-dir" }) },
	{ name: "the tip is shown once across enables", enters: ["tip", "tip-once", "re-enabled"], build: (g): History => build(g, [enable(), disable(), enable()]) },
	{ name: "the tip waits for a settings file without a choice", enters: ["no-tip", "tip-later", "re-enabled"], build: (g): History => build(g, [enable(), settings("missing"), disable(), enable()], { settings: "explicit-true" }) },
	{ name: "settings.json in the home directory", enters: ["tip"], build: (g): History => build(g, [enable()], { settingsAt: "home", settings: "no-key" }) },
	{ name: "settings.json explicit in the home directory", enters: ["no-tip"], build: (g): History => build(g, [enable()], { settingsAt: "home", settings: "explicit-false" }) },
	{ name: "an injected reader says the preference is explicit", enters: ["no-tip"], build: (g): History => build(g, [enable()], { prefSource: "dep-true", settings: "missing" }) },
	{ name: "an injected reader says it is not", enters: ["tip"], build: (g): History => build(g, [enable()], { prefSource: "dep-false", settings: "explicit-true" }) },
];

const accentConstructed: Constructed = [
	{ name: "a true-colour accent", enters: ["enabled", "accent-rgb"], build: (g): History => build(g, [enable("B")], { slots: withSlots(g, { B: { theme: "rgb" } }) }) },
	{ name: "a 256-colour accent", enters: ["accent-256"], build: (g): History => build(g, [enable("B")], { slots: withSlots(g, { B: { theme: "256" } }) }) },
	{ name: "a theme without a 38; accent keeps the accent", enters: ["accent-rgb", "accent-kept", "re-enabled"], build: (g): History => build(g, [enable("B"), disable(), enable("C")], { slots: withSlots(g, { B: { theme: "rgb" }, C: { theme: g.slots.C.theme === "identity" ? "identity" : "no-fg" } }) }) },
	{ name: "no theme at all", enters: ["accent-256", "no-theme", "accent-kept"], build: (g): History => build(g, [enable("B"), disable(), enable("C")], { slots: withSlots(g, { B: { theme: "256" }, C: { theme: "none" } }) }) },
	{ name: "the header names the model", enters: ["header-model", "header-no-id", "header-default-model", "model-selected"], build: (g): History => build(g, [enable(), select(full(g.slots.B.theme === "none" ? "R" : "Q", "pq", 128_000)), select(noId("Q")), select(none)]) },
	{ name: "the header follows the host's effort", enters: ["host-effort", "effort-off"], build: (g): History => build(g, [enable(), host("low"), host("none"), host("high")]) },
	{ name: "the header shows the session's directory", enters: ["header-other-cwd", "re-enabled", "stale-header"], build: (g): History => build(g, [enable(), disable(), enable("B")], { slots: withSlots(g, { B: { cwd: "other", model: g.slots.B.model === "none" ? "full" : g.slots.B.model } }) }) },
	{ name: "the header with no session directory", enters: ["header-no-cwd"], build: (g): History => build(g, [enable("B")], { slots: withSlots(g, { B: { cwd: "none" } }) }) },
	{ name: "a remount rebuilds the editor", enters: ["remounted"], build: (g): History => build(g, [enable("B"), remount]) },
];

const resetConstructed: Constructed = [
	{ name: "rolled back at the bus", enters: ["rolled-back", "rolled-back-bus", "rolled-back-error"], build: (g): History => build(g, [arm("bus"), enable()]) },
	{ name: "rolled back at the patches", enters: ["rolled-back", "rolled-back-patches", "rolled-back-error"], build: (g): History => build(g, [arm("patches"), enable("B")]) },
	{ name: "rolled back at the header", enters: ["rolled-back", "rolled-back-header", "rolled-back-error"], build: (g): History => build(g, [enable(), disable(), arm("header"), enable()]) },
	{ name: "rolled back at the editor", enters: ["rolled-back", "rolled-back-editor", "rolled-back-error"], build: (g): History => build(g, [arm("editor"), enable()]) },
	{ name: "rolled back at the statusline", enters: ["rolled-back", "rolled-back-statusline", "rolled-back-error"], build: (g): History => build(g, [arm("statusline"), enable()]) },
	{ name: "a setup that throws a bare string", enters: ["rolled-back", "rolled-back-editor", "rolled-back-string"], build: (g): History => build(g, [arm("editor", "string"), enable()]) },
	{ name: "a setup that throws undefined", enters: ["rolled-back", "rolled-back-statusline", "rolled-back-undefined"], build: (g): History => build(g, [arm("statusline", "undefined"), enable()]) },
	{ name: "a stray flag is dropped by a rollback", enters: ["stray-flag-dropped", "rolled-back-bus", "rolled-back-patches", "re-enabled"], build: (g): History => build(g, [flag(), arm("bus"), enable(), flag(), arm("patches"), enable(), enable()]) },
	{ name: "the switch notice, once", enters: ["switch-notice", "switch-notice-once", "re-enabled"], build: (g): History => build(g, [enable(), shutdown(), flag(), enable(), shutdown(), flag(), enable()]) },
	{ name: "a disable, then an enable from new slots", enters: ["re-enabled", "stale-header", "header-model", "released"], build: (g): History => build(g, [enable(), disable(), enable("B")]) },
	{ name: "the dock and the ui are dropped", enters: ["docked", "dock-dropped", "re-enabled"], build: (g): History => build(g, [enable(), render(77), disable(), enable()]) },
	{ name: "the statusline is asked at setup once a width is known", enters: ["no-refresh-before-width", "refresh-at-setup", "re-enabled"], build: (g): History => build(g, [enable(), disable(), enable(), render(77), disable(), enable()]) },
	{ name: "the branch's usage at session start", enters: ["usage-scanned", "start-scanned", "refresh-at-setup", "re-enabled"], build: (g): History => build(g, [enable(), render(77), disable(), start("B")], { slots: withSlots(g, { B: { branch: g.slots.B.branch === "two" ? "two" : "one" } }) }) },
	{ name: "a session start in a non-TUI process", enters: ["rpc", "enabled"], build: (g): History => build(g, [enable(), start("rpc"), shutdown(true)]) },
];

// Check ----------------------------------------------------------------------------------------------

const FOOTER_STATES = ["enabled", "released", "native-on", "compact", "requeue-fires", "requeue-ended-by-mode", "requeue-ended-by-release", "disabled-change", "rpc-change", "footer-peeked"];
const TOOLS_STATES = ["enabled", "re-enabled", "env-off", "pref-off", "pref-on", "auto-yield", "auto-yield-once", "auto-keeps", "tools-on", "tools-off", "tools-auto", "tools-auto-yield", "start-scanned", "schemas-refreshed", "schemas-frozen", "rpc"];
const THINKING_STATES = ["enabled", "re-enabled", "tip", "no-tip", "tip-once", "tip-later"];
const ACCENT_STATES = ["enabled", "re-enabled", "stale-header", "accent-rgb", "accent-256", "accent-kept", "no-theme", "header-model", "header-no-id", "header-default-model", "header-other-cwd", "header-no-cwd", "model-selected", "host-effort", "effort-off", "remounted"];
const RESET_STATES = ["enabled", "re-enabled", "header-model", "released", "rolled-back", "rolled-back-bus", "rolled-back-patches", "rolled-back-header", "rolled-back-editor", "rolled-back-statusline", "rolled-back-error", "rolled-back-string", "rolled-back-undefined", "stray-flag-dropped", "switch-notice", "switch-notice-once", "stale-header", "docked", "dock-dropped", "refresh-at-setup", "no-refresh-before-width", "usage-scanned", "start-scanned", "rpc"];

type Projection = (v: View) => unknown;
const FOOTER_SLOTS = new Set(["setFooter", "setFooter:stock", "setWidget:cc-footer", "setWidget:cc-footer:off", "setWidget:cc-status", "setWidget:cc-status:off"]);
const noticesStarting = (prefix: string) => (timeline: string[]): string[] => timeline.filter((e) => e.startsWith(`notify:${prefix}`));

const footerOf: Projection = (v) => ({ slots: v.timeline.filter((e) => FOOTER_SLOTS.has(e)), widgets: v.widgets, footer: v.footer, options: v.options, native: v.native, nativeResult: v.nativeResult, blank: v.blank });
const toolsOf: Projection = (v) => ({ rows: v.rows, prefs: v.prefs, message: v.message, schemas: v.schemas, yields: noticesStarting("CC tool rows auto-off")(v.timeline), scans: v.timeline.filter((e) => e.startsWith("obs:scan:")) });
const thinkingOf: Projection = (v) => ({ label: v.label, tips: noticesStarting("Tip:")(v.timeline) });
const accentOf: Projection = (v) => ({ accent: v.accent, patchFg: v.patchFg, ccFg: v.ccFg, ccBold: v.ccBold, header: v.header, editorReturned: v.editorReturned, released: v.released });
const resetOf: Projection = (v) => ({ timeline: v.timeline, error: v.error, diag: v.diag, repaints: v.repaints, requests: v.requests, json: v.json, header: v.header });

const stepsOf = (obs: ReadonlyArray<Observation>): View[] => obs.filter((o) => o.checkpoint === "step").map((o) => o.value as View);

/** Every step's projection against the model's: the first difference is the violation. */
const compare = (obs: ReadonlyArray<Observation>, expected: Expected, plan: Plan, project: Projection, law: string): ReturnType<typeof differs> => {
	const actual = stepsOf(obs);
	if (actual.length !== plan.h.ops.length) return violation("step", `the driver reported ${actual.length} steps for ${plan.h.ops.length} operations`, law);
	for (const [i, step] of expected.steps.entries()) {
		const verdict = differs(`step[${i}]`, law, project(actual[i]!), project(step), `the ${law} view after step ${i}`);
		if (verdict) return verdict;
	}
	return undefined;
};

const patchStep = (trace: ReadonlyArray<Observation>, index: number, patch: (v: View) => View): ReadonlyArray<Observation> => {
	let n = -1;
	return trace.map((o) => {
		if (o.checkpoint !== "step") return o;
		n += 1;
		return n === index ? { checkpoint: "step", value: patch(o.value as View) } : o;
	});
};
const reachedIn = (states: ReadonlyArray<string>) => (_plan: Plan, _trace: ReadonlyArray<Observation>, expected: Expected): Iterable<string> => expected.states.filter((s) => states.includes(s));

const shared = { arbitrary: historyArb, resolve, model, driver, bases: 5 } as const;

oracleProperty<History, Expected, Plan>({
	id: "footer-mode",
	law: {
		statement:
			"For every footer-mode change while the replica is enabled: with the native footer on, the package's status widget and its blank line are withdrawn and the footer keeps only the package's own line; with it off, the blank line, the package's line and the status widget are registered, and on the next macrotask the status widget is registered once more — unless the session was disabled or the mode changed meanwhile. While disabled, a change touches no slot. The package's line sits below the editor; the status widget is registered without a placement. The command answers the mode it set.",
		authority:
			"README › Commands: `/claude-footer [on|off]` — `on` restores Pi's native footer and hides the default CC status widget; `off` uses the compact layout. No argument toggles; docs/ARCHITECTURE.md §5 (`/claude-footer on` 时整个 CC 状态组件隐藏、pi 原生 footer 回归) and §3 (footer 模式 in the enable order); CHANGELOG 1.2.1 (Native footer toggle: `on` restores pi's built-in footer so other extensions' footers survive while the CC status widget above the prompt hides itself) and the Unreleased entry `Footer requeue macrotask is generation-guarded and cancelled at teardown; a firing after /claude-footer on or a session switch can no longer reinstall a dead widget`; the comment in `applyFooterMode` on pi's aboveEditor registration order; test/replica-session.test.ts: 'matrix: footer native ↔ blank — slot/widget sequences', 'N-T9 footer: native-footer mode keeps the chip (cc-footer stays mounted)', 'matrix: late footer-requeue after teardown writes nothing'.",
		limits:
			"The requeue timer's `unref` is invisible on a controlled clock. A footer change that reaches an enabled session from a non-TUI process is judged on the slots alone: no pi process mixes the two. What the package's line says is the status-frame oracle's; here it is judged blank or not. The requeue is judged on one macrotask after the change; later ones are the same.",
	},
	...shared,
	histories: { arbitrary: historyArb, runs: 20, fixedSeeds: [11, 12], constructed: footerConstructed, states: FOOTER_STATES },
	reached: reachedIn(FOOTER_STATES),
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.applyFooterMode",
		"extensions/lib/replica-session.ts#ReplicaSession.setFooterModeFromCommand",
		"extensions/lib/replica-session.ts#ReplicaSession.setFooterLine",
	],
	check: (plan, obs, expected) => compare(obs, expected, plan, footerOf, "footer-mode") ?? pass,
	calibrations: [
		{
			name: "the status widget stays registered under the native footer",
			law: "footer-mode",
			history: { constructed: "native on, then compact again" },
			corrupt: (trace) => patchStep(trace, 2, (v) => ({ ...v, timeline: [...v.timeline, "setWidget:cc-status"] })),
			driver,
		},
		{
			name: "a change while disabled writes the slots",
			law: "footer-mode",
			history: { constructed: "a change while disabled touches no slot" },
			corrupt: (trace) => patchStep(trace, 0, (v) => ({ ...v, timeline: ["setFooter:stock", "setWidget:cc-status:off", "setWidget:cc-footer"] })),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "tool-rows-decision",
	law: {
		statement:
			"For every enable: rows are off when `CC_TUI_TOOL_ROWS=0` or the saved pref is off, on when the saved pref is on, else on unless one of the builtin seven (read, bash, grep, find, ls, write, edit) is owned by a source that is neither `builtin` nor this package — then off, and the user is told once per session, naming the owner; a tool outside the seven, a tool of pi's, of this package's or without a source is no owner. `/claude-tools on` and `off` set the rows and save the choice to `claude-tui.json`; `auto` saves nothing and returns to the detection; each answers what it did. The tool schemas are the current tools' parameters — a tool without parameters has none — refreshed at session start when the enable succeeded and on MCP server changes while enabled; a list pi cannot hand over leaves them as they were. A session start also hands the observation adapter the session's branch and retries the core bus; a non-TUI process does none of it.",
		authority:
			"README › Commands (`/claude-tools auto` — Use automatic tool-row ownership detection; yield when another extension owns the built-in rows. Default; `on` — Force Claude Code-style call/result rendering; `off` — Disable this package's tool-row overrides) and › Compatibility (In the default `auto` mode, this package checks tool ownership at session start and yields to detected overrides of the built-in tools; Set `CC_TUI_TOOL_ROWS=0` before launching Pi to disable tool rows through the environment; Print and RPC sessions keep their stock rendering); docs/ARCHITECTURE.md §4.1 (工具所有权探测在 `session_start` 用 `pi.getAllTools()` 的源元数据), §6 (`undefined` 值删除键（`/claude-tools auto` 回到自动模式用）; `CC_TUI_TOOL_ROWS=0` 是环境级强制关), §3 (重试点：core-bus 的 attach / retry 在 session_start); CHANGELOG (Tool rows auto-yield to other TUI suites … one-time notice; Tool-rows choice persists); AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 9; test/replica-session.test.ts: 'matrix: tool rows auto with an external owner — yields once with one notification', 'oracle: externalToolOwner identification — our own renderer source never counts as an external owner', 'matrix: rpc enable — zero UiSlots writes, no presence, no patches'; test/takeover-rules.test.ts: 'BUILTIN_SEVEN: exactly the seven migrated names'.",
		limits:
			"A `/claude-tools` argument other than `auto`, `on` or `off` (case, spacing, another word) toggles the rows in a way no document describes, and is outside the grammar. Tools are judged on unique names and on parameters present or absent; their content is opaque here. The rows this decision lets render are the rows oracle's.",
	},
	...shared,
	histories: { arbitrary: historyArb, runs: 20, fixedSeeds: [11, 12], constructed: toolsConstructed, states: TOOLS_STATES },
	reached: reachedIn(TOOLS_STATES),
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.resolveToolRows",
		"extensions/lib/replica-session.ts#ReplicaSession.externalToolOwner",
		"extensions/lib/replica-session.ts#ReplicaSession.refreshToolSchemas",
		"extensions/lib/replica-session.ts#ReplicaSession.onSessionStart",
		"extensions/lib/replica-session.ts#ReplicaSession.onMcpServersChange",
		"extensions/lib/replica-session.ts#ReplicaSession.setToolRows",
	],
	check: (plan, obs, expected) => compare(obs, expected, plan, toolsOf, "tool-rows-decision") ?? pass,
	calibrations: [
		{
			name: "auto keeps the rows for another extension's tool",
			law: "tool-rows-decision",
			history: { constructed: "auto yields to another owner once" },
			corrupt: (trace) => patchStep(trace, 1, (v) => ({ ...v, rows: { ...v.rows, enabled: true } })),
			driver,
		},
		{
			name: "the schemas stay stale after an MCP change",
			law: "tool-rows-decision",
			history: { constructed: "the schemas follow the tools at session start and on MCP changes" },
			corrupt: (trace) => patchStep(trace, 3, (v) => ({ ...v, schemas: {} })),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "thinking-look",
	law: {
		statement:
			"For every enable: the hidden-thinking label is `✻ Thinking… (ctrl+t to expand)`; the tip `Tip: ctrl+t toggles collapsed thinking blocks (saved to settings.json)` is shown once per session, at the first enable whose settings.json holds no boolean `hideThinkingBlock` (a missing file, or no such key, or a value that is not a boolean); when the setting is explicit, or the file cannot be read, no tip. A reader injected for the preference decides in the file's place.",
		authority:
			"README › A consistent conversation and editor (Thinking: a compact `✻ Thinking… (ctrl+t to expand)` label when Pi's thinking blocks are hidden. Pi owns the collapse preference) and › Recommended Pi settings (`hideThinkingBlock: true` — Collapse thinking into a single line; `Ctrl+T` toggles it in-session); CHANGELOG (Thinking-block label, CC style: When the CC replica is enabled the hidden label becomes `✻ Thinking… (ctrl+t to expand)` … One-time `ctrl+t` tip on enable while the user has never set `hideThinkingBlock` explicitly); the comment in `readThinkingPrefExplicit` (unreadable settings: stay quiet rather than nag); test/replica-session.test.ts: 'matrix: enable → disable → enable — idempotent, single tip, patches reinstalled'.",
		limits:
			"The toggle hint is pi's binding as this process sees it: `ctrl+t` outside a host session. The reader's answer is only negated by its caller, so `false` and `undefined` are one answer. The file is read from `PI_CODING_AGENT_DIR` or, without it, from `.pi/agent` under the home directory; no other place is looked at.",
	},
	...shared,
	histories: { arbitrary: historyArb, runs: 20, fixedSeeds: [11, 12], constructed: thinkingConstructed, states: THINKING_STATES },
	reached: reachedIn(THINKING_STATES),
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.applyThinkingLook",
		"extensions/lib/replica-session.ts#ReplicaSession.readThinkingPrefExplicit",
	],
	check: (plan, obs, expected) => compare(obs, expected, plan, thinkingOf, "thinking-look") ?? pass,
	calibrations: [
		{
			name: "pi's plain label stays",
			law: "thinking-look",
			history: { constructed: "no settings file" },
			corrupt: (trace) => patchStep(trace, 0, (v) => ({ ...v, label: "Thinking..." })),
			driver,
		},
		{
			name: "a tip for a user who chose",
			law: "thinking-look",
			history: { constructed: "an explicit true" },
			corrupt: (trace) => patchStep(trace, 0, (v) => ({ ...v, timeline: [...v.timeline, `notify:${TIP}`] })),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "accent-cached",
	law: {
		statement:
			"For every enable: the editor is built with the opening SGR of the theme's accent paint when the theme paints accent with a `38;` sequence, else with the accent it had (the package's own, `#8ABEB7`, until a theme painted one); the prototype patches paint through the theme's `fg` as the slots gave it, or through nothing when the theme has none; the header reports the model label (`provider/id`, the id alone without a provider, `Default model` without an id), the session cwd (the process cwd when the ui names none) and the host's effort (`off` when the host has none), and follows a model select and a host change. A remount hands pi a new editor and releases the one it replaces.",
		authority:
			"docs/ARCHITECTURE.md §9 (accent = `#8ABEB7` sage; 编辑器光标与补全面板从 theme accent 派生 ANSI 序列（fg→bg 换算），保证换主题时光标跟随 accent), §8 (ctx 时效性：theme 一律惰性 / 每帧读取，accent ANSI 序列在 enable 时缓存一份字符串), §2 (the prototype patches take the theme's `fg`); README › A consistent conversation and editor (Pi startup header: animated pixel logo, model and effort level, working directory; Editor: an accent-colored `❯` prompt); test/replica-session.test.ts: 'matrix: model switch — status row and header use the new model'; extensions/lib/format.ts `formatModelLabel` (prefers provider/id); AGENTS.md › 代码约定 › 4 (头图、编辑器是单占位槽，后写者胜).",
		limits:
			"A theme that paints accent without a `38;` sequence leaves the accent as it was; whether it should return to the package's own is not decided. The stock editor (no `editorFactory` injected) is built by pi with its own TUI: the cursor sequence derived from the accent and the editor module's own accent default are test/claude-tui-editor.test.ts's. The header's tips column is drawn at random and is not judged; the header is read as text under an identity theme.",
	},
	...shared,
	histories: { arbitrary: historyArb, runs: 20, fixedSeeds: [11, 12], constructed: accentConstructed, states: ACCENT_STATES },
	reached: reachedIn(ACCENT_STATES),
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.cacheAccentAnsi",
		"extensions/lib/replica-session.ts#ReplicaSession.ccTheme",
		"extensions/lib/replica-session.ts#ReplicaSession.setEditor",
		"extensions/lib/replica-session.ts#ReplicaSession.applyHeader",
	],
	check: (plan, obs, expected) => compare(obs, expected, plan, accentOf, "accent-cached") ?? pass,
	calibrations: [
		{
			name: "the editor keeps the package's accent under a theme that paints one",
			law: "accent-cached",
			history: { constructed: "a true-colour accent" },
			corrupt: (trace) => patchStep(trace, 0, (v) => ({ ...v, accent: DEFAULT_ACCENT })),
			driver,
		},
		{
			name: "a remount leaks the editor it replaces",
			law: "accent-cached",
			history: { constructed: "a remount rebuilds the editor" },
			corrupt: (trace) => patchStep(trace, 1, (v) => ({ ...v, released: v.released - 1 })),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "enable-resets",
	law: {
		statement:
			"For every sequence of session calls: after a release, a new enable starts from the new slots — the header's model label and cwd come from the new ui, the statusline is told the new model and directory, the last good rows are forgotten, the stale ui and dock references are dropped (a repaint or a notification handed to the session reaches nothing), and a header still held shows the default model and no session directory. A setup that throws leaves the TUI as before — the session not enabled, the stock rows restored — whatever it threw, and logs `[claude-tui] enable failed and rolled back: <reason>` once, the reason being the error's message or the value's string form; a stray switch-window flag goes with it. A setup takes the slots in a fixed order: the bus, the switch-window notice (once per process) and the auto-yield notice, the bridge (named by the session id), the patches, the title, the header, the editor, the footer layout, the loader row, the thinking label, the tip, the statusline — which is asked for lines only once a footer width is known. A release gives back the bridge, the bus, the header slot and the patches; a disable also restores pi's rows; a shutdown disposes the bridge and resets the loader row and the editor.",
		authority:
			"docs/ARCHITECTURE.md §3 (enable 顺序由 `ReplicaSession` 的 setup 决定：core-bus 在场声明 → 模型信息 → 工具行判定 → bridge → 补丁 → header → editor → footer 模式 → working → thinking tip → statusline; release / disable / shutdown 对称卸载), §8 (ctx 时效性; the stale ctx refs); test/replica-session.test.ts: 'matrix: tui enable → shutdown — full release sequence', 'matrix: enable → disable → enable — idempotent, single tip, patches reinstalled', 'matrix: enable mid-throw rolls back; double enable/disable/shutdown are safe', 'matrix: a setup that throws after the footer is on gives the TUI back as it found it' (the exact diagnostic), 'suspicious-yield notice: flagged in window, delivered once at next setup, not on user-off', 'enable rollback (T5b): a stray flag pending before the consumer is dropped', 'render wrappers: … width change refreshes the statusline', 'usage points keep the tracker fed'; CHANGELOG (`session_shutdown` now releases everything (… stale ctx refs); the DEC-S3 entry on the switch-window notice); the reliability roadmap spec §4.1: 任意 setup 抛错后必完整回滚到 inactive.",
		limits:
			"The release guard `!enabled && inactive` sees only `(false, inactive)` and `(true, enabling|active)`: the transient `disposing` state exists inside the release itself. A non-TUI release of a TUI-enabled session (the header slot's mode check) is a path no pi process reaches; the phase a release writes is the release oracle's (test/replica-session.oracle.ts). The coalesced statusline refresh (`onUsagePoint`) and the rows themselves belong to the rows oracle: the last good rows are judged through the header, the dock and the ui the stale-refs slot clears. The order of the statusline source's creation among the slot writes is not on the timeline; only its requests are.",
	},
	...shared,
	histories: { arbitrary: historyArb, runs: 20, fixedSeeds: [11, 12], constructed: resetConstructed, states: RESET_STATES },
	reached: reachedIn(RESET_STATES),
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.enable",
		"extensions/lib/replica-session.ts#ReplicaSession.release",
		"extensions/lib/replica-session.ts#ReplicaSession.setup",
		"extensions/lib/replica-session.ts#ReplicaSession.onSessionStart",
	],
	check: (plan, obs, expected) => compare(obs, expected, plan, resetOf, "enable-resets") ?? pass,
	calibrations: [
		{
			name: "a stale header keeps the previous model",
			law: "enable-resets",
			history: { constructed: "a disable, then an enable from new slots" },
			corrupt: (trace) => patchStep(trace, 1, (v) => ({ ...v, header: v.header ? { ...v.header, model: "zai/glm-5.3" } : null })),
			driver,
		},
		{
			name: "a throw reaches the caller of a setup that failed",
			law: "enable-resets",
			history: { constructed: "rolled back at the patches" },
			corrupt: (trace) => patchStep(trace, 1, (v) => ({ ...v, error: "boom: patches apply" })),
			driver,
		},
	],
});
