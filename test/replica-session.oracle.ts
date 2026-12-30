/*
This oracle owns the release promise of `ReplicaSession`: whatever happens to a session,
the pi TUI it leave behind holds nothing of it unless the session is enabled. The promise
is owed after every session call, on the slots pi keeps for the session (header, editor,
footer, footer widgets), on the collaborators it starts (the presentation bridge, the
core-bus client, the prototype patches, the statusline source), on the timers it leaves
pending, and on the phase and lifecycle it reports. It owns
`extensions/lib/replica-session.ts#ReplicaSession` (its constructor, `enable`, `disable`,
`shutdown`, `setup`, `release`, `onSessionStart`, and the compaction calls).

```ts
session.enable(ui)                        // → enabled, phase active; header, editor, footer, widgets set
faults.add("statusline"); session.enable(ui) // → not enabled, phase never-active, and the TUI as before
session.compactionStart(); timers         // → 1 (the hush retry); compactionEnd() → 0
session.disable(ui)                       // → not enabled; nothing of the session left in the TUI
session.shutdown(ui)                      // → bridge disposed, statusline source disposed, bus closed
```

Why does a setup that throws matter? `enable` runs a sequence of acquisitions — the bus,
the bridge, the patches, the header, the editor, the footer and its widgets, the statusline
source — and any of them can throw (a stale ctx, a host that refuses). The session is the
only one that knows what it had taken when the throw came, so it is the one that gives it
all back; a footer left behind would keep rendering a session that is not running. A
`shutdown` is the end of the runtime: it releases the same and disposes the bridge, and
leaves the footer for the runtime that replaces it. A disable is the user's: it restores
pi's own footer and widgets. A compaction that is under way keeps two timers: its
spinner's interval and the hush retry, which silences pi's own compaction row; both end
with the compaction or with the session.

The histories interleave `enable`, `start` (`onSessionStart`), `disable`, `shutdown`,
`compactionStart`, `compactionEnd`, `compactionFailed`, a short or a long `tick` (350
ms or three seconds of clock), a `loop` step (which publishes a loop channel on the
core-bus snapshot and lets the session react), a `pillTick` (one fire of the loop
pill's 15s refresh timer), and `arm`, which makes the next reaching of one
collaboration point throw once — the bus activation, the patch application, the
editor factory, or the statusline factory — or disarms the fault waiting. Time
passes only on a tick. The compaction hush either succeeds at once or never. A
non-TUI process is a history of its own: there every call returns at once. The
driver runs each plan on a real `ReplicaSession` built by the recording fakes of
test/support/replica-session-harness.ts (statusline enabled; the header, the
editor and every slot record their state), on the controlled clock, and catches
whatever a step throws. After every step it observes whether the session is
enabled, the phase and lifecycle it reports, what the host holds (the last bridge
event, whether the bus is open, whether patches are applied, the live statusline
sources, the slots and working rows and how often each was reset, the phase
snapshot), the timers pending, the hush attempts made, the loop pill's timer and
footer pill, and the docked render requests. The model is a
transition table over the same steps with its own clock. The check compares the
session and what the host holds under `host-as-found`, the pending timers and
hush attempts under `no-timer-while-off`, the bridge and statusline disposals
under `shutdown-disposes`, and the absence of a throw under `no-throw`.

Limits: the harness builds the header but a run's spinner is never started, and a
statusline script's own timers are injected: both are outside these histories. A
fault is one at a time and one shot; a setup that throws twice, or a dep that
throws outside its slot, is outside them. A `shutdown` is judged on the bridge,
the bus, the patches, the statusline source, the header and the editor: whether it
should also restore the footer and widgets is not decided here, and the model
follows what the session does (leaves them). What the stale-refs slot clears is
judged only through the phase snapshot, since nothing renders here (the rows it
draws are test/session-rows.oracle.ts's). A history has at most ten steps; the
four fault points are the only ones the grammar can arm. Two hush guards are
limits: the retry timer's `unref` leaves no trace under the driven clock (the
lint `timers-unrefd` owns it), and clearing a hush that never armed is a no-op
with or without its guard.
*/

import { differs, oracleProperty, pass, useOracleClock, violation, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { setupSession, type Fault } from "./support/replica-session-harness.ts";

type Phase = "never-active" | "active" | "user-off" | "window";

interface ArmOp {
	op: "arm";
	/** `null` disarms. */
	fault: Fault | null;
}
interface TickOp {
	op: "tick";
	/** 350 ms, or three seconds when long. */
	long: boolean;
}
interface LoopOp {
	op: "loop";
	active: 0 | 1;
	paused: 0 | 1;
	eta: boolean;
}
type Op = ArmOp | TickOp | LoopOp | { op: "pillTick" } | { op: "enable" } | { op: "start" } | { op: "disable" } | { op: "shutdown" } | { op: "compactionStart" } | { op: "compactionEnd" } | { op: "compactionFailed" };

interface History {
	/** A session sees one kind of process: the TUI, or a non-TUI one (rpc, export). */
	mode: "tui" | "rpc";
	/** Whether the compaction hush succeeds on its first attempt. */
	silence: boolean;
	/** true: the 15s pill timer rides injected recording stubs; false: the real (clocked) globals. */
	depTick: boolean;
	ops: ReadonlyArray<Op>;
}

/** What the host holds, as the fakes recorded it. */
type HostView = ReturnType<ReturnType<typeof setupSession>["hostState"]>;

interface View {
	enabled: boolean;
	lifecycle: "active" | "inactive";
	phase: Phase;
	host: HostView;
	timers: number;
	/** How many times the compaction hush has tried to silence pi's row so far. */
	attempts: number;
	/** Whether the loop pill's 15s refresh timer is armed. */
	pill: boolean;
	/** Armed minus cleared pill timers: a healthy session holds exactly 0 or 1. */
	pillHandles: number;
	/** Whether the footer rows currently draw a loop pill. */
	footerPill: boolean;
	/** Docked render requests since the session started. */
	renders: number;
	error: string | null;
}

interface ExpectedStep extends View {
	reached: string[];
}

interface Expected {
	steps: ExpectedStep[];
	states: string[];
}

const MAX_STEPS = 10;

// Histories -----------------------------------------------------------------------------------------

const faultArb: fc.Arbitrary<Fault | null> = fc.constantFrom<Fault | null>("bus", "patches", "editor", "statusline", null);
const opArb: fc.Arbitrary<Op> = fc.oneof(
	fc.record({ op: fc.constant("enable" as const) }),
	fc.record({ op: fc.constant("start" as const) }),
	fc.record({ op: fc.constant("disable" as const) }),
	fc.record({ op: fc.constant("shutdown" as const) }),
	fc.record({ op: fc.constant("compactionStart" as const) }),
	fc.record({ op: fc.constant("compactionEnd" as const) }),
	fc.record({ op: fc.constant("compactionFailed" as const) }),
	fc.record<TickOp>({ op: fc.constant("tick" as const), long: fc.boolean() }),
	fc.record<ArmOp>({ op: fc.constant("arm" as const), fault: faultArb }),
	fc.record<LoopOp>({ op: fc.constant("loop" as const), active: fc.constantFrom<0 | 1>(0, 1), paused: fc.constantFrom<0 | 1>(0, 1), eta: fc.boolean() }),
	fc.record({ op: fc.constant("pillTick" as const) }),
);
const historyArb: fc.Arbitrary<History> = fc.record({ mode: fc.constantFrom("tui" as const, "rpc" as const), silence: fc.boolean(), depTick: fc.boolean(), ops: fc.array(opArb, { maxLength: MAX_STEPS }) });

const arm = (fault: Fault | null): ArmOp => ({ op: "arm", fault });
const tick = (long = true): TickOp => ({ op: "tick", long });

// A constructed history is the generated one, cut short, then a drain — a shutdown, which ends
// whatever the prefix left enabled, and a disarm — then the steps that enter its states.
const prefix = (g: History, max: number): ReadonlyArray<Op> => g.ops.slice(0, max);
const withPrefix = (g: History, max: number, ...steps: ReadonlyArray<Op>): History => ({ mode: "tui", silence: g.silence, depTick: true, ops: [...prefix(g, max), { op: "shutdown" }, arm(null), ...steps] });

const constructedHistories: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{
		name: "enabled",
		enters: ["active", "phase-active"],
		build: (g: History): History => withPrefix(g, 3, { op: "enable" }),
	},
	{
		name: "rolled back at the bus",
		enters: ["rolled-back", "rolled-back-bus"],
		build: (g: History): History => withPrefix(g, 3, arm("bus"), { op: "enable" }),
	},
	{
		name: "rolled back at the patches",
		enters: ["rolled-back", "rolled-back-patches"],
		build: (g: History): History => withPrefix(g, 3, arm("patches"), { op: "enable" }),
	},
	{
		name: "rolled back at the editor",
		enters: ["rolled-back", "rolled-back-editor"],
		build: (g: History): History => withPrefix(g, 3, arm("editor"), { op: "enable" }),
	},
	{
		name: "rolled back at the statusline",
		enters: ["rolled-back", "rolled-back-statusline"],
		build: (g: History): History => withPrefix(g, 3, arm("statusline"), { op: "enable" }),
	},
	{
		name: "disabled",
		enters: ["active", "disabled", "phase-user-off"],
		build: (g: History): History => withPrefix(g, 2, { op: "enable" }, { op: "disable" }),
	},
	{
		name: "a disable after a shutdown",
		enters: ["shut-down", "phase-window"],
		build: (g: History): History => withPrefix(g, 1, { op: "enable" }, { op: "shutdown" }, { op: "disable" }),
	},
	{
		name: "shut down while enabled",
		enters: ["active", "shut-down", "phase-window"],
		build: (g: History): History => withPrefix(g, 2, { op: "enable" }, { op: "shutdown" }),
	},
	{
		name: "a re-enable after a shutdown",
		enters: ["shut-down", "re-enabled", "active"],
		build: (g: History): History => withPrefix(g, 2, { op: "enable" }, { op: "shutdown" }, { op: "enable" }),
	},
	{
		name: "the hush ends with the compaction",
		enters: ["active", "hush-pending", "hush-cleared"],
		build: (g: History): History => ({ ...withPrefix(g, 2, { op: "enable" }, { op: "compactionStart" }, tick(false), { op: "compactionEnd" }), silence: false }),
	},
	{
		name: "the hush ends by itself",
		enters: ["active", "hush-pending", "hush-ended"],
		build: (g: History): History => ({ mode: "tui", silence: false, depTick: true, ops: [...prefix(g, 1), { op: "shutdown" }, arm(null), { op: "enable" }, { op: "compactionStart" }, tick(false), tick(false)] }),
	},
	{
		name: "the hush ends with the session",
		enters: ["active", "hush-pending", "hush-ended-by-release"],
		build: (g: History): History => ({ ...withPrefix(g, 2, { op: "enable" }, { op: "compactionStart" }, { op: "disable" }), silence: false }),
	},
	{
		name: "a second compaction inside the hush window",
		enters: ["active", "hush-pending", "double-compaction"],
		build: (): History => ({ mode: "tui", silence: false, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "compactionStart" }, { op: "compactionStart" }, tick(false), tick(false)] }),
	},
	{
		name: "the hush succeeds at once",
		enters: ["active", "hush-silenced"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "compactionStart" }, tick(true)] }),
	},
	{
		name: "a non-TUI process",
		enters: ["rpc"],
		build: (g: History): History => ({ mode: "rpc", silence: g.silence, depTick: true, ops: [...prefix(g, 2), { op: "enable" }, { op: "start" }, { op: "disable" }, { op: "shutdown" }] }),
	},
	{
		name: "the pill arms and ticks",
		enters: ["active", "phase-active", "pill-armed", "pill-footer"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 1, paused: 0, eta: true }, { op: "pillTick" }] }),
	},
	{
		name: "the pill ends with the channel",
		enters: ["active", "phase-active", "pill-armed", "pill-cleared", "pill-footer"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 1, paused: 0, eta: false }, { op: "loop", active: 0, paused: 0, eta: false }] }),
	},
	{
		name: "the pill ends with the session",
		enters: ["active", "phase-active", "pill-armed", "pill-cleared", "pill-footer"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 1, paused: 0, eta: true }, { op: "disable" }] }),
	},
	{
		name: "paused loops never arm the pill",
		enters: ["active", "phase-active", "pill-footer", "pill-armed"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 0, paused: 1, eta: false }, { op: "loop", active: 1, paused: 0, eta: true }] }),
	},
	{
		name: "the channel flips between active and paused",
		enters: ["active", "phase-active", "pill-armed", "pill-cleared", "pill-footer"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 1, paused: 0, eta: false }, { op: "loop", active: 0, paused: 1, eta: false }, { op: "loop", active: 1, paused: 0, eta: true }] }),
	},
	{
		name: "the channel walks every field",
		enters: ["active", "phase-active", "pill-armed", "pill-cleared", "pill-footer"],
		build: (): History => ({
			mode: "tui",
			silence: true,
			depTick: true,
			ops: [
				{ op: "shutdown" },
				arm(null),
				{ op: "enable" },
				{ op: "loop", active: 1, paused: 0, eta: false },
				{ op: "loop", active: 1, paused: 1, eta: false },
				{ op: "loop", active: 0, paused: 1, eta: false },
				{ op: "loop", active: 0, paused: 1, eta: true },
				{ op: "loop", active: 0, paused: 0, eta: false },
				{ op: "loop", active: 0, paused: 0, eta: true },
				{ op: "loop", active: 0, paused: 1, eta: false },
			],
		}),
	},
	{
		name: "the pill re-arms across snapshots",
		enters: ["active", "phase-active", "pill-armed", "pill-footer"],
		build: (): History => ({ mode: "tui", silence: true, depTick: true, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 1, paused: 0, eta: false }, { op: "loop", active: 1, paused: 0, eta: true }] }),
	},
	{
		name: "the pill rides the global interval",
		enters: ["active", "phase-active", "pill-armed", "pill-footer", "pill-cleared"],
		build: (): History => ({ mode: "tui", silence: true, depTick: false, ops: [{ op: "shutdown" }, arm(null), { op: "enable" }, { op: "loop", active: 1, paused: 0, eta: true }, { op: "pillTick" }, { op: "loop", active: 0, paused: 0, eta: false }] }),
	},
];

const states: ReadonlyArray<string> = ["active", "rpc", "phase-active", "phase-user-off", "phase-window", "rolled-back", "rolled-back-bus", "rolled-back-patches", "rolled-back-editor", "rolled-back-statusline", "disabled", "shut-down", "re-enabled", "hush-pending", "hush-cleared", "hush-ended", "hush-ended-by-release", "hush-silenced", "double-compaction", "pill-armed", "pill-cleared", "pill-footer"];

// The shape of an extension whose statusline source fails to come up (the defect this oracle first found).
const fixedHistories: NonNullable<GeneratedHistories<History>["fixed"]> = [
	{
		name: "statusline source fails after the footer is on",
		history: { mode: "tui", silence: false, depTick: true, ops: [arm("statusline"), { op: "enable" }] },
	},
];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 60, fixedSeeds: [5, 6], constructed: constructedHistories, fixed: fixedHistories, states };

// Model ---------------------------------------------------------------------------------------------

// The transition table. `enabled`, `phase` and `host` are what the session reports and the host
// holds; `armed` is the fault waiting for its collaboration point; `compacting` whether a
// compaction is under way (its spinner ticks); `headerLeft` the milliseconds of header animation
// left; `requeue` whether the footer requeue is still pending; `hush` the pending retry with the
// attempts made so far.
interface ModelState {
	enabled: boolean;
	phase: Phase;
	armed: Fault | null;
	compacting: boolean;
	headerLeft: number;
	requeue: boolean;
	hush: { firesLeft: number; dueIn: number } | null;
	attempts: number;
	/** The loop channel the host patch currently holds. */
	channel: { active: 0 | 1; paused: 0 | 1; eta: boolean } | null;
	/** What the session last saw of the channel (release resets it to null). */
	seen: { active: 0 | 1; paused: 0 | 1; eta: boolean } | null;
	pill: boolean;
	renders: number;
	host: HostView;
}

const HEADER_ANIMATION_MS = 1200;
const HUSH_RETRY_MS = 100;
const HUSH_RETRIES = 4;

const STOCK = { bridgeLast: null, busOpen: false, patchesApplied: false, statuslinesLive: 0, statuslinesDisposed: 0, header: false, headerBuilt: 0, headerDisposed: 0, titles: 0, editor: false, editorReleased: 0, footer: false, statusWidget: false, footerWidget: false, workingVisible: null as boolean | null, thinkingLabel: false, workingIndicatorResets: 0, workingMessageResets: 0, snapshot: null as string | null };
const nothing: HostView = { ...STOCK };
const initial: ModelState = { enabled: false, phase: "never-active", armed: null, compacting: false, headerLeft: 0, requeue: false, hush: null, attempts: 0, channel: null, seen: null, pill: false, renders: 0, host: nothing };

// What a setup had taken when its collaboration point threw, in setup order.
const acquiredAt: Record<Fault, { bridge: boolean; patches: boolean; header: boolean; editor: boolean; footer: boolean }> = {
	bus: { bridge: false, patches: false, header: false, editor: false, footer: false },
	patches: { bridge: true, patches: false, header: false, editor: false, footer: false },
	editor: { bridge: true, patches: true, header: true, editor: false, footer: false },
	statusline: { bridge: true, patches: true, header: true, editor: true, footer: true },
};

// What `release` gives back: the bridge (stopped, or disposed by a shutdown), the bus, the
// patches, the statusline source, the header and the editor. The footer, the widgets and the
// working rows are not touched here. `had` says what was taken.
const released = (host: HostView, bridgeLast: "stop" | "dispose", had: { header: boolean; editor: boolean }): HostView => {
	const out: HostView = { ...host };
	out.bridgeLast = bridgeLast;
	out.busOpen = false;
	out.patchesApplied = false;
	out.statuslinesDisposed = host.statuslinesDisposed + host.statuslinesLive;
	out.statuslinesLive = 0;
	out.header = false;
	out.headerDisposed = host.headerDisposed + (had.header ? 1 : 0);
	out.editor = false;
	out.editorReleased = host.editorReleased + (had.editor ? 1 : 0);
	return out;
};

// What a disable, a rollback and a shutdown's trailing slot restore: a shutdown resets pi's
// working indicator only; a disable and a rollback also pi's working message, loader row,
// thinking label, footer and widgets.
const stockRows = (host: HostView, how: "disable" | "rollback" | "shutdown"): HostView => {
	const all = how !== "shutdown";
	const out: HostView = { ...host };
	out.workingIndicatorResets = host.workingIndicatorResets + 1;
	out.workingMessageResets = host.workingMessageResets + (all ? 1 : 0);
	if (all) {
		out.workingVisible = true;
		out.thinkingLabel = false;
		out.footer = false;
		out.statusWidget = false;
		out.footerWidget = false;
	}
	return out;
};

const taken = (s: ModelState): { header: boolean; editor: boolean } => ({ header: s.host.header, editor: s.host.editor });

/** Time passes: the header animation and the footer requeue end, and each hush retry fires in turn. */
const letTimePass = (s: ModelState, ms: number, notes: string[]): ModelState => {
	let state = s;
	let remaining = ms;
	for (;;) {
		const dueIn = state.hush?.dueIn ?? Number.POSITIVE_INFINITY;
		if (dueIn > remaining) break;
		remaining -= dueIn;
		state = { ...state, headerLeft: Math.max(0, state.headerLeft - dueIn), requeue: false };
		// A retry that did not silence the row schedules the next one, until the retries run out.
		const hush = state.hush!;
		state = { ...state, attempts: state.attempts + 1 };
		if (hush.firesLeft > 1) state = { ...state, hush: { firesLeft: hush.firesLeft - 1, dueIn: HUSH_RETRY_MS } };
		else {
			state = { ...state, hush: null };
			notes.push("hush-ended");
		}
	}
	return { ...state, headerLeft: Math.max(0, state.headerLeft - remaining), requeue: remaining > 0 ? false : state.requeue };
};

const step = (state: ModelState, op: Op, plan: History): { state: ModelState; view: ExpectedStep } => {
	const reached: string[] = [];
	let s = state;
	const idle = (): ModelState => ({ ...s, hush: null, compacting: false, headerLeft: 0, requeue: false, pill: false, seen: null });
	// While enabled: the header's animation and the footer requeue until time passes, the
	// compaction spinner while a compaction is under way, and one hush retry while one is pending.
	const view = (): ExpectedStep => ({ enabled: s.enabled, lifecycle: s.enabled ? "active" : "inactive", phase: s.phase, host: { ...s.host }, timers: Number(s.enabled && s.headerLeft > 0) + Number(s.enabled && s.requeue) + Number(s.compacting) + Number(s.hush !== null) + Number(s.pill), attempts: s.attempts, pill: s.pill, pillHandles: Number(s.pill), footerPill: s.channel !== null && (s.channel.active > 0 || s.channel.paused > 0), renders: s.renders, error: null, reached });

	if (op.op === "arm") {
		s = { ...s, armed: op.fault };
	} else if (op.op === "enable" || op.op === "start") {
		// An enabled session is released first; then setup either takes everything or throws
		// at the armed fault's collaboration point.
		const before = released(s.host, "stop", taken(s));
		s = { ...s, host: before };
		if (s.armed !== null) {
			const got = acquiredAt[s.armed];
			reached.push("rolled-back", `rolled-back-${s.armed}`);
			const thrown: HostView = {
				...before,
				bridgeLast: "stop" as const,
				busOpen: false,
				patchesApplied: false,
				statuslinesLive: 0,
				header: false,
				headerBuilt: before.headerBuilt + Number(got.header),
				headerDisposed: before.headerDisposed + Number(got.header),
				titles: before.titles + Number(got.header),
				editor: false,
				editorReleased: before.editorReleased + Number(got.editor),
			};
			s = { ...idle(), enabled: false, phase: "never-active", armed: null, host: { ...stockRows(thrown, "rollback"), snapshot: "never-active" } };
		} else {
			reached.push("active", "phase-active");
			if (state.host.bridgeLast === "dispose" || state.phase === "window") reached.push("re-enabled");
			s = {
				...idle(),
				enabled: true,
				phase: "active",
				armed: null,
				headerLeft: HEADER_ANIMATION_MS,
				requeue: true,
				host: { ...before, bridgeLast: "start", busOpen: true, patchesApplied: true, statuslinesLive: 1, header: true, headerBuilt: before.headerBuilt + 1, titles: before.titles + 1, editor: true, footer: true, statusWidget: true, footerWidget: true, workingVisible: false, thinkingLabel: true, snapshot: "active" },
			};
		}
	} else if (op.op === "disable") {
		if (s.enabled) reached.push("disabled");
		if (s.hush) reached.push("hush-ended-by-release");
		if (s.pill) reached.push("pill-cleared");
		reached.push("phase-user-off");
		const host = stockRows(s.enabled ? released(s.host, "stop", taken(s)) : s.host, "disable");
		s = { ...idle(), enabled: false, phase: "user-off", host: { ...host, snapshot: "user-off" } };
	} else if (op.op === "shutdown") {
		if (s.enabled) reached.push("shut-down");
		if (s.hush) reached.push("hush-ended-by-release");
		if (s.pill) reached.push("pill-cleared");
		const phase: Phase = s.phase === "active" || s.phase === "window" ? "window" : s.phase;
		if (phase === "window") reached.push("phase-window");
		const idleHost: HostView = { ...s.host, bridgeLast: "dispose" };
		const host = s.enabled ? released(s.host, "dispose", taken(s)) : idleHost;
		s = { ...idle(), enabled: false, phase, host: { ...stockRows(host, "shutdown"), snapshot: phase === "window" ? "window" : host.snapshot } };
	} else if (op.op === "compactionStart") {
		if (s.enabled) {
			reached.push("hush-pending");
			// The first attempt is made at once; it succeeds, or schedules the retries.
			// A second start inside the hush window ends the retry chain that waits and begins a new one.
			if (s.hush) reached.push("double-compaction");
			s = { ...s, compacting: true, attempts: s.attempts + 1, hush: plan.silence ? null : { firesLeft: HUSH_RETRIES, dueIn: HUSH_RETRY_MS } };
			if (plan.silence) reached.push("hush-silenced");
		}
	} else if (op.op === "compactionEnd" || op.op === "compactionFailed") {
		if (s.enabled && s.hush) reached.push("hush-cleared");
		s = { ...s, hush: null, compacting: false };
	} else if (op.op === "loop") {
		const channel: ModelState["channel"] = op.active + op.paused > 0 ? { active: op.active, paused: op.paused, eta: op.eta } : null;
		const seen = s.seen;
		const changed = (channel === null) !== (seen === null)
			|| (channel !== null && seen !== null && (channel.active !== seen.active || channel.paused !== seen.paused || channel.eta !== seen.eta));
		const needed = s.enabled && channel !== null && channel.active > 0;
		if (needed && !s.pill) {
			s = { ...s, pill: true };
			reached.push("pill-armed");
		} else if (!needed && s.pill) {
			s = { ...s, pill: false };
			reached.push("pill-cleared");
		}
		if (channel !== null) reached.push("pill-footer");
		if (s.enabled && changed) s = { ...s, renders: s.renders + 1 };
		s = { ...s, channel, seen: channel };
	} else if (op.op === "pillTick") {
		// The injected stub's callback runs without clock time; the real 15s interval rides an
		// advance that lets every other pending timer move too.
		if (!plan.depTick) s = letTimePass(s, 15_000, reached);
		if (s.pill) s = { ...s, renders: s.renders + 1 };
	} else {
		s = letTimePass(s, op.long ? 3000 : 350, reached);
	}
	return { state: s, view: view() };
};

// Why this predicts the promise: a setup takes everything in one go or throws at one of its
// collaboration points, and what it had taken by then is known; when it throws the session runs
// its release and restores pi's rows; a shutdown is a release whose bridge step disposes; the
// timers exist exactly between a setup and the passing of time, and between a compaction start
// and its end or the session's end; the hush retries four times, a second apart, then gives up.
const model = (plan: History): Expected => {
	// A non-TUI process hands the session slots that make every lifecycle call return at once:
	// nothing is ever taken, so every step shows the session as it started — except that a
	// shutdown still disposes the bridge, which listens from its construction.
	if (plan.mode === "rpc") {
		let host: HostView = { ...nothing };
		let channel: ModelState["channel"] = null;
		const steps = plan.ops.map((op): ExpectedStep => {
			if (op.op === "shutdown") host = { ...host, bridgeLast: "dispose" };
			if (op.op === "loop") channel = op.active + op.paused > 0 ? { active: op.active, paused: op.paused, eta: op.eta } : null;
			return { enabled: false, lifecycle: "inactive", phase: "never-active", host: { ...host }, timers: 0, attempts: 0, pill: false, pillHandles: 0, footerPill: channel !== null && (channel.active > 0 || channel.paused > 0), renders: 0, error: null, reached: ["rpc"] };
		});
		return { steps, states: ["rpc"] };
	}
	let state = initial;
	const reached = new Set<string>();
	const steps = plan.ops.map((op) => {
		const next = step(state, op, plan);
		state = next.state;
		for (const name of next.view.reached) reached.add(name);
		return next.view;
	});
	return { steps, states: [...reached] };
};

// Driver ---------------------------------------------------------------------------------------------

const LOOP_ETA = 1_700_060_000_000;

const driver = async (plan: History, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const clock = useOracleClock({ maxTimers: 200 });
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const pillBox: { cb: (() => void) | null } = { cb: null };
	const pillLive = new Set<unknown>();
	let renders = 0;
	const dockTui = { terminal: { columns: 120 }, requestRender: () => {
		renders += 1;
	} };
	try {
		const h = setupSession({
			prefs: JSON.stringify({ statusLine: { enabled: true, command: "echo hi" } }),
			silenceResult: plan.silence,
			...(plan.depTick
				? {
						// Delegating stubs: the run-state spinner and the pill timer share
						// deps.setTick, so the injection must still ride the clocked globals
						// (and stay counted); only the 15s pill timer is tracked here.
						setTick: (fn: () => void, ms: number) => {
							const handle = setInterval(fn, ms);
							if (ms === 15_000) {
								pillLive.add(handle);
								pillBox.cb = fn;
							}
							return handle as never;
						},
						clearTick: (handle: unknown) => {
							if (pillLive.delete(handle)) pillBox.cb = null;
							clearInterval(handle as ReturnType<typeof setInterval>);
						},
					}
				: {}),
		});
		const slots = plan.mode === "rpc" ? h.rpc : h.slots;
		try {
			const session = h.session;
			for (const op of plan.ops) {
				let error: string | null = null;
				try {
					switch (op.op) {
						case "arm":
							h.deps.faults.clear();
							if (op.fault !== null) h.deps.faults.add(op.fault);
							break;
						case "enable":
							session.enable(slots);
							break;
						case "start":
							session.onSessionStart(slots);
							break;
						case "disable":
							session.disable(slots);
							break;
						case "shutdown":
							session.shutdown(slots);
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
						case "loop": {
							const channel = op.active + op.paused > 0 ? { activeCount: op.active, pausedCount: op.paused, nextFireAt: op.eta ? LOOP_ETA : null } : null;
							h.setHost({ loop: channel } as never);
							session.onBusSnapshot();
							break;
						}
						case "pillTick":
							if (plan.depTick) {
								const cb = pillBox.cb;
								if (cb !== null) cb();
							} else {
								await vi.advanceTimersByTimeAsync(15_000);
							}
							break;
						default:
							// Time passes only here: 350 ms, or three seconds.
							await vi.advanceTimersByTimeAsync(op.long ? 3000 : 350);
					}
				} catch (thrown) {
					error = String((thrown as Error)?.message ?? thrown);
				}
				await Promise.resolve();
				const footer = session.renderFooterRows(200, { fg: (_c: string, s: string) => s, bold: (s: string) => s } as never, true, dockTui as never).join("\n");
				observe("session", {
					enabled: session.isEnabled(),
					lifecycle: session.lifecycleState() as "active" | "inactive",
					phase: session.toolRowsDecisionInput().phase,
					host: h.hostState(),
					timers: vi.getTimerCount(),
					attempts: h.deps.silence,
					pill: pillLive.size > 0,
					pillHandles: pillLive.size,
					footerPill: footer.includes("⟳") || footer.includes("◐"),
					renders,
					error,
				} satisfies View);
			}
		} finally {
			h.dispose();
		}
	} finally {
		warn.mockRestore();
		clock.release();
	}
};

// Check ---------------------------------------------------------------------------------------------

type Law = "host-as-found" | "no-timer-while-off" | "shutdown-disposes" | "no-throw";

const views = (obs: ReadonlyArray<Observation>): View[] => obs.filter((o) => o.checkpoint === "session").map((o) => o.value as View);

const compare = (obs: ReadonlyArray<Observation>, expected: Expected, law: Law): ReturnType<typeof differs> => {
	const actual = views(obs);
	for (const [i, step] of expected.steps.entries()) {
		const a = actual[i];
		const at = `step[${i}]`;
		if (law === "host-as-found") {
			const verdict = differs(at, law, { enabled: a?.enabled, lifecycle: a?.lifecycle, phase: a?.phase, host: a?.host }, { enabled: step.enabled, lifecycle: step.lifecycle, phase: step.phase, host: step.host }, `the session and the host after step ${i}`);
			if (verdict) return verdict;
		}
		if (law === "no-timer-while-off") {
			const verdict = differs(at, law, { timers: a?.timers, attempts: a?.attempts }, { timers: step.timers, attempts: step.attempts }, `timers pending and hush attempts after step ${i}`);
			if (verdict) return verdict;
		}
		if (law === "shutdown-disposes" && step.host.bridgeLast === "dispose") {
			const verdict = differs(at, law, { bridgeLast: a?.host.bridgeLast, statuslinesLive: a?.host.statuslinesLive, statuslinesDisposed: a?.host.statuslinesDisposed }, { bridgeLast: "dispose", statuslinesLive: 0, statuslinesDisposed: step.host.statuslinesDisposed }, `the disposals after step ${i}`);
			if (verdict) return verdict;
		}
		if (law === "no-throw" && step.error === null) {
			const verdict = differs(at, law, a?.error, null, `a step threw into its caller`);
			if (verdict) return verdict;
		}
	}
	return undefined;
};

const last = (trace: ReadonlyArray<Observation>, patch: (view: View) => View): ReadonlyArray<Observation> | undefined => {
	const index = trace.findLastIndex((o) => o.checkpoint === "session");
	return index < 0 ? undefined : trace.map((o, i) => (i === index ? { checkpoint: "session", value: patch(o.value as View) } : o));
};

const shared = {
	histories,
	model,
	driver,
	reached: (_plan: History, _trace: ReadonlyArray<Observation>, expected: Expected): Iterable<string> => expected.states,
} as const;

oracleProperty<History, Expected>({
	id: "host-as-found",
	law: {
		statement:
			"For every sequence of session calls with a fault armed at the bus, the patches, the editor factory or the statusline factory: a setup that throws leaves the session not enabled, in phase never-active, and the host holding nothing of the session: no header, editor, footer or footer widget set, no patch applied, the bus closed, the bridge stopped, no statusline source alive. A disable leaves the same. A shutdown releases the bridge (disposed), the bus, the patches, the statusline source, the header and the editor, and leaves the footer and widgets as they were. An enabled session holds all of it: the bridge started, the bus open, the patches applied, one statusline source, and the five slots set.",
		authority:
			"test/replica-session.test.ts: 'matrix: tui enable → shutdown — full release sequence', 'matrix: enable → disable → enable — idempotent, single tip, patches reinstalled', the boom-bus / boom-patches rollback tests, 'matrix: a setup that throws after the footer is on gives the TUI back as it found it'; DEC-S1 (T6): a failed enable lands in never-active; the reliability roadmap spec §4.1 (decision by GeorgeDong32, 2026-12-08): 任意 setup 抛错后必完整回滚到 inactive（无 presence、无补丁、无 footer）.",
		limits:
			"The footer and widgets after a shutdown follow what the session does (it leaves them); the authority does not say whether a shutdown should restore them. Only one fault is armed at a time and each is one shot. The message a rolled-back enable logs is not judged.",
	},
	...shared,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.enable",
		"extensions/lib/replica-session.ts#ReplicaSession.disable",
		"extensions/lib/replica-session.ts#ReplicaSession.shutdown",
		"extensions/lib/replica-session.ts#ReplicaSession.release",
		"extensions/lib/replica-session.ts#ReplicaSession.restoreStockUi",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionStart",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionEnd",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionFailed",
	],
	check: (plan, obs, expected) => compare(obs, expected, "host-as-found") ?? (views(obs).length === plan.ops.length ? pass : violation("session", "the driver did not report the session after every step", "host-as-found")),
	calibrations: [
		{
			name: "a footer survives a rolled-back setup",
			law: "host-as-found",
			history: { constructed: "rolled back at the editor" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, host: { ...v.host, footer: true } })),
			driver,
		},
		{
			name: "a rolled-back setup stays enabled",
			law: "host-as-found",
			history: { constructed: "rolled back at the bus" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, enabled: true, lifecycle: "active" })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "no-timer-while-off",
	law: {
		statement:
			"For every sequence of session calls: whenever the session is not enabled no timer is pending; a second compaction start inside the hush window ends the waiting retry and begins a new one; while it is enabled the only timers are the header's animation and the footer's requeue, which end when time passes, the compaction spinner's interval, which exists from a compaction start to the compaction's end or failure or the session's release, the compaction hush retry, which exists from a compaction start whose first attempt failed to the compaction's end or failure, the session's release, or its own last retry — four retries, one attempt every 100 ms — and the loop pill's 15s refresh, which exists exactly while an active loop is on the channel (judged in detail by loop-pill-timer).",
		authority:
			"CHANGELOG Unreleased (会话释放时仍在重试的压缩静默定时器被取消，不再去碰已释放的 TUI；压缩结束/失败也结束它); test/replica-session.test.ts: 'matrix: a compaction hush still retrying is cancelled when the session is released', 'matrix: a second compaction start inside the hush window leaves one retry chain, and it ends by itself' (2 + 4 attempts); AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 2.",
		limits: "A timer that a statusline script would own is injected and outside these histories. The run-state spinner arms through deps.setTick, the same seam the pill timer rides. The header's animation is 1.2 s long as built; a tick passes 350 ms or three seconds.",
	},
	...shared,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.enable",
		"extensions/lib/replica-session.ts#ReplicaSession.disable",
		"extensions/lib/replica-session.ts#ReplicaSession.shutdown",
		"extensions/lib/replica-session.ts#ReplicaSession.release",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionStart",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionEnd",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionFailed",
	],
	check: (_plan, obs, expected) => compare(obs, expected, "no-timer-while-off") ?? pass,
	calibrations: [
		{
			name: "a hush retry outlives the session",
			law: "no-timer-while-off",
			history: { constructed: "the hush ends with the session" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, timers: 1 })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "shutdown-disposes",
	law: {
		statement:
			"For every sequence of session calls: after a shutdown the bridge's last event is a dispose and every statusline source the session had created is disposed.",
		authority:
			"CHANGELOG Unreleased (`session_shutdown` 时销毁 pi-subagents 展示桥的事件监听); test/replica-session.test.ts: 'matrix: shutdown disposes the bridge; a disable or a re-enable of the same runtime only stops it', 'statusline prefs: on creates the in-process source for the default command; custom commands use the spawn factory; off disposes'.",
		limits: "Judged after a shutdown step; what the bridge does with late answers after that is owned by the subagent-presentation oracle.",
	},
	...shared,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.shutdown",
		"extensions/lib/replica-session.ts#ReplicaSession.release",
	],
	check: (_plan, obs, expected) => compare(obs, expected, "shutdown-disposes") ?? pass,
	calibrations: [
		{
			name: "a shutdown only stops the bridge",
			law: "shutdown-disposes",
			history: { constructed: "shut down while enabled" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, host: { ...v.host, bridgeLast: "stop" } })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "no-throw",
	law: {
		statement: "For every sequence of session calls: no call throws into its caller — a setup that throws is rolled back inside, and a release that meets a broken slot swallows it.",
		authority:
			"test/replica-session.test.ts: 'matrix: tui enable — setup fault at the bus is rolled back, never thrown' and the boom-patches twin (the fakes throw, enable returns); AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 1 (the session's callbacks run where pi cannot catch).",
		limits: "Judged on the calls the histories make; what a slot or a dep does after swallowing is outside them.",
	},
	...shared,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.enable",
		"extensions/lib/replica-session.ts#ReplicaSession.disable",
		"extensions/lib/replica-session.ts#ReplicaSession.shutdown",
		"extensions/lib/replica-session.ts#ReplicaSession.onSessionStart",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionStart",
		"extensions/lib/replica-session.ts#ReplicaSession.onCompactionEnd",
	],
	check: (_plan, obs, expected) => compare(obs, expected, "no-throw") ?? pass,
	calibrations: [
		{
			name: "a throw reaches the caller",
			law: "no-throw",
			history: { constructed: "rolled back at the patches" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, error: "boom: patches apply" })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "loop-pill-timer",
	law: {
		statement:
			"For every sequence of session calls with a loop channel published on the core bus: the footer rows draw the loop pill exactly while the channel holds a loop (active or paused), whatever the process kind; the 15s refresh timer exists exactly while the session is enabled and the channel holds an active loop — armed by the bus snapshot that first sees one, released when the channel empties or the session is released, and never duplicated by a further snapshot; its tick re-renders the docked footer, as does a loop-channel change while enabled; paused-only loops never arm it, a disabled session ignores the channel entirely, and a non-TUI process never arms it.",
		authority:
			"LOOP-UI-01 (pi-claude-code-core test/contracts/README.md): the status slot loop and the footer pill; test/replica-session.test.ts 'loop pill:' series (the channel rides into the footer rows; the 15s refresh timer exists exactly while active loops are present; the change check is by value); spec 2026-12-31-session-loop §3.8 C (footer loop pill, 15s idle refresh).",
		limits:
			"The docked render count is judged only on histories whose steps cannot arm the compaction spinner (no ticks, no compaction calls). With depTick=false the pill timer rides the clocked globals directly, so its arming is judged through the total timer count under no-timer-while-off; a handle's unref stays outside these histories.",
	},
	...shared,
	owns: [
		"extensions/lib/replica-session.ts#ReplicaSession.onBusSnapshot",
		"extensions/lib/replica-session.ts#ReplicaSession.syncLoopPillTimer",
		"extensions/lib/replica-session.ts#ReplicaSession.renderFooterRows",
		"extensions/lib/replica-session.ts#ReplicaSession.collectFrame",
		"extensions/lib/replica-session.ts#ReplicaSession.release",
	],
	check: (plan, obs, expected) => {
		const actual = views(obs);
		const rendersExact = plan.ops.every((op) => ["enable", "disable", "shutdown", "arm", "loop", "pillTick"].includes(op.op));
		for (const [i, step] of expected.steps.entries()) {
			const a = actual[i];
			const at = `step[${i}]`;
			if (plan.depTick) {
				const pill = differs(at, "loop-pill-timer", { pill: a?.pill, pillHandles: a?.pillHandles }, { pill: step.pill, pillHandles: step.pillHandles }, `the pill timer after step ${i}`);
				if (pill) return pill;
			}
			const footer = differs(at, "loop-pill-timer", { footerPill: a?.footerPill }, { footerPill: step.footerPill }, `the footer pill after step ${i}`);
			if (footer) return footer;
			if (rendersExact) {
				const renders = differs(at, "loop-pill-timer", { renders: a?.renders }, { renders: step.renders }, `the render count after step ${i}`);
				if (renders) return renders;
			}
		}
		return pass;
	},
	calibrations: [
		{
			name: "the pill timer leaks past an empty channel",
			law: "loop-pill-timer",
			history: { constructed: "the pill ends with the channel" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, pill: true, pillHandles: 1 })),
			driver,
		},
		{
			name: "the footer pill disappears while loops run",
			law: "loop-pill-timer",
			history: { constructed: "the pill arms and ticks" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, footerPill: false })),
			driver,
		},
		{
			name: "paused loops arm the pill",
			law: "loop-pill-timer",
			history: { constructed: "paused loops never arm the pill" },
			corrupt: (trace) => {
				const at = trace.map((o, i) => (o.checkpoint === "session" ? i : -1)).filter((i) => i >= 0)[3];
				if (at === undefined) return undefined;
				const copy = [...trace];
				copy[at] = { checkpoint: "session", value: { ...(copy[at]!.value as View), pill: true, pillHandles: 1 } };
				return copy;
			},
			driver,
		},
	],
});
