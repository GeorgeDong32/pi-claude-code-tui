/*
This oracle owns the external dock of `ReplicaSession`: the promise that another extension — the
subagent mirror — may draw the status row and the footer rows in this session's place, and that
nothing else changes. It owns `extensions/lib/external-dock.ts#readExternalDock`,
`#publishExternalDock` and `#clearExternalDock`, and in `extensions/lib/replica-session.ts`
`ReplicaSession.dockedRows` and `ReplicaSession.ensureStatuslineRunner`.

Law: For every render of the status or footer rows, when a version-1 external dock is published
the session renders exactly what the dock returns and starts no statusline runner; when the dock
is absent, has another version, or throws, the session renders exactly what it would have rendered
had no dock ever existed.
Authority: the maintainer's decision to let the subagent mirror own these rows, written in
docs/ARCHITECTURE.md §7.

The histories choose the statusline preferences (a script, the default in-process source, off),
whether recording fakes or nothing stand in for the statusline sources (with nothing, the session
builds the real classes the way it does under pi, here through a recording stand-in), a dock
published before the session is enabled (none, or one of eight shapes: draws the status row, the
footer rows, both, throws on the status row, throws on the footer rows, has another version, has
no instance object, draws nothing), and then a sequence of: render (build both widgets the way pi
does and render them), publish (one of the eight shapes), clear (the published instance withdraws
itself), clear-stale (an instance that never published tries to), reenable (disable, then
enable), statusline (the `/claude-statusline` command with on, off or a new command), fire (the statusline source reports an update) and ask (the dock asks the TUI it was
handed at its last render for another frame, as an extension with a timer does). The driver runs
each plan on a real ReplicaSession
built by test/support/replica-session-harness.ts on the controlled clock, after first building a
reference session with the same preferences that never sees a dock and rendering its two rows.
After every step it observes what a render returned for each row, what the session diagnosed,
whether the step threw, the statusline sources created (commands, working directories, in-process
count, disposed, live), and how often the session asked its TUI for a render. The model is a
table over the same steps: a shape is a dock or is not, draws a row or does not; the runner is
created when enabled preferences ask for it and no dock with a footer renderer is published; a
dock that throws costs one diagnosis per row per render. The check holds rows to the dock's words
under `docked`, the reference session's rows and the diagnosis under `as-if-no-dock`, and the
statusline sources to the table under `no-runner`. A dock that draws a row asks for a render
right away; a later ask reaches the TUI only while a render since the last setup handed one over.

Limits: the two call sites that consult the dock (`renderStatusRow`, `renderFooterRows`) are not
on `owns`: their own rows belong to the status-line oracle, so they are exercised here (every
history renders through them) but not mutated. A dock published after the setup leaves the runner
it started alive; whether it should be stopped is not decided. The reference session is this code
without the feature: the oracle judges the delegation, not the rows the session draws itself.
*/

import { differs, oracleProperty, pass, useOracleClock, violation, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vitest";
import { clearExternalDock, publishExternalDock, type ExternalDock } from "../extensions/lib/external-dock.ts";
import { diagLog, setupSession } from "./support/replica-session-harness.ts";

/** The real statusline classes, replaced by stand-ins that record what the session asked them to be: with no factory injected, the session constructs them itself. */
const real = vi.hoisted(() => ({
	constructed: [] as Array<{ kind: "runner" | "in-process"; command?: string; cwd?: string }>,
	disposed: 0,
	/** The callback the session handed the last source it built: firing it is the source reporting an update. */
	onUpdate: null as (() => void) | null,
}));
vi.mock("../extensions/lib/statusline.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../extensions/lib/statusline.ts")>()),
	StatuslineRunner: class {
		command: string;
		cwd: string | undefined;
		constructor(options: { command: string; cwd?: string }) {
			this.command = options.command;
			this.cwd = options.cwd;
			real.constructed.push({ kind: "runner", command: options.command, cwd: options.cwd });
		}
		setOnUpdate(callback: () => void): void {
			real.onUpdate = callback;
		}
		request(): void {}
		getRenderLines(): string[] {
			return [];
		}
		hasPersistentError(): boolean {
			return false;
		}
		dispose(): void {
			real.disposed++;
			real.onUpdate = null;
		}
	},
}));
vi.mock("../extensions/lib/statusline-inprocess.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../extensions/lib/statusline-inprocess.ts")>()),
	InProcessStatusline: class {
		cwd: string | undefined;
		constructor(options: { cwd?: string }) {
			this.cwd = options.cwd;
			real.constructed.push({ kind: "in-process", cwd: options.cwd });
		}
		setOnUpdate(callback: () => void): void {
			real.onUpdate = callback;
		}
		request(): void {}
		getRenderLines(): string[] {
			return [];
		}
		hasPersistentError(): boolean {
			return false;
		}
		dispose(): void {
			real.disposed++;
			real.onUpdate = null;
		}
	},
}));

type DockShape = "status" | "footer" | "both" | "status-throws" | "footer-throws" | "wrong-version" | "no-instance" | "no-rows";
type Row = "status" | "footer";
interface PublishOp {
	op: "publish";
	shape: DockShape;
}
interface StatuslineOp {
	op: "statusline";
	args: "on" | "off" | "set cat notes.txt";
}
/** The dock asks the TUI it was last handed for a render, the way an extension with a timer does. */
interface AskOp {
	op: "ask";
}
type Op = { op: "render" } | PublishOp | { op: "clear" } | { op: "clear-stale" } | { op: "reenable" } | StatuslineOp | { op: "fire" } | AskOp;

interface History {
	prefs: "script" | "default" | "off";
	/** Recording fakes stand in for the statusline sources, or nothing does and the session builds the real classes. */
	factories: "injected" | "bare";
	setupDock: DockShape | "none";
	ops: ReadonlyArray<Op>;
}

const SHAPES: ReadonlyArray<DockShape> = ["status", "footer", "both", "status-throws", "footer-throws", "wrong-version", "no-instance", "no-rows"];
const ROWS: Record<Row, string[]> = { status: ["✻ drawn by the dock: the status row"], footer: ["drawn by the dock: a footer row", "drawn by the dock: another"] };
const WIDTH = 100;
const SESSION_CWD = "/tmp/proj";
const MAX_STEPS = 10;

/** What the driver saw after one step. */
interface StepView {
	kind: Op["op"];
	rows: Record<Row, string[] | null>;
	/** What the session diagnosed during the step. */
	warnings: string[];
	/** Every statusline source the real classes were constructed as so far. */
	constructed: Array<{ kind: "runner" | "in-process"; command?: string; cwd?: string }>;
	error: string | null;
	live: number;
	created: string[];
	inProcess: number;
	cwds: string[];
	requests: number;
}

interface Reference {
	rows: Record<Row, string[] | null>;
}

interface ExpectedStep {
	kind: Op["op"];
	rows: Record<Row, "dock" | "own" | "none">;
	warnings: string[];
	constructed: Array<{ kind: "runner" | "in-process"; command?: string; cwd?: string }>;
	live: number;
	created: string[];
	inProcess: number;
	cwds: string[];
	requests: number;
	reached: string[];
}

interface Expected {
	steps: ExpectedStep[];
	states: string[];
}

// Histories -----------------------------------------------------------------------------------------

const prefsArb: fc.Arbitrary<History["prefs"]> = fc.constantFrom<History["prefs"]>("script", "default", "off");
const shapeArb: fc.Arbitrary<DockShape> = fc.constantFrom(...SHAPES);
const opArb: fc.Arbitrary<Op> = fc.oneof(
	fc.record<{ op: "render" }>({ op: fc.constant("render" as const) }),
	fc.record<PublishOp>({ op: fc.constant("publish" as const), shape: shapeArb }),
	fc.record({ op: fc.constant("clear" as const) }),
	fc.record({ op: fc.constant("clear-stale" as const) }),
	fc.record({ op: fc.constant("reenable" as const) }),
	fc.record<StatuslineOp>({ op: fc.constant("statusline" as const), args: fc.constantFrom<StatuslineOp["args"]>("on", "off", "set cat notes.txt") }),
	fc.record({ op: fc.constant("fire" as const) }),
	fc.record<AskOp>({ op: fc.constant("ask" as const) }),
);
const historyArb: fc.Arbitrary<History> = fc.record({
	prefs: prefsArb,
	factories: fc.constantFrom<History["factories"]>("injected", "bare"),
	setupDock: fc.oneof(shapeArb, fc.constant("none" as const)),
	ops: fc.array(opArb, { maxLength: MAX_STEPS }),
});

const history = (prefs: History["prefs"], setupDock: History["setupDock"], ...ops: Op[]): History => ({ prefs, factories: "injected", setupDock, ops });
const bare = (h: History): History => ({ ...h, factories: "bare" });
const render: Op = { op: "render" };
const publish = (shape: DockShape): Op => ({ op: "publish", shape });
const fire: Op = { op: "fire" };

const constructedHistories: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{ name: "no dock, a script", enters: ["own status with no dock", "own footer with no dock", "script runner created"], build: (): History => history("script", "none", render, fire) },
	{ name: "the default source", enters: ["in-process source created"], build: (): History => history("default", "none", render, fire) },
	{ name: "preferences off", enters: ["no runner, preferences off", "no source, no render"], build: (): History => history("off", "none", render, fire) },
	{ name: "a dock draws both rows", enters: ["dock draws the status row", "dock draws the footer rows", "an update still asks the session for a render"], build: (): History => history("script", "none", render, publish("both"), render, fire) },
	{ name: "a dock draws the status row only", enters: ["dock draws the status row", "own footer beside a dock"], build: (): History => history("script", "none", render, publish("status"), render) },
	{ name: "a dock draws the footer rows only", enters: ["own status beside a dock", "dock draws the footer rows", "script runner created"], build: (): History => history("script", "none", render, publish("footer"), render, { op: "statusline", args: "on" }) },
	{ name: "a dock is there before the setup", enters: ["no runner under a footer dock at setup"], build: (): History => history("script", "both", render, { op: "statusline", args: "on" }) },
	{ name: "a status-only dock is there before the setup", enters: ["script runner created", "dock draws the status row"], build: (): History => history("script", "status", render) },
	{ name: "the status row throws", enters: ["own status after a throwing dock", "dock draws the footer rows", "a throwing dock is diagnosed"], build: (): History => history("script", "none", render, publish("status-throws"), render) },
	{ name: "the footer rows throw", enters: ["dock draws the status row", "own footer after a throwing dock", "no runner under a footer dock at setup", "a throwing dock is diagnosed"], build: (): History => history("script", "footer-throws", render, { op: "reenable" }, render) },
	{ name: "another version", enters: ["own rows under a foreign version"], build: (): History => history("script", "none", render, publish("wrong-version"), render) },
	{ name: "no instance", enters: ["dock draws the status row", "dock draws the footer rows"], build: (): History => history("script", "none", render, publish("no-instance"), render) },
	{ name: "nothing to draw", enters: ["own rows under a shapeless dock"], build: (): History => history("script", "none", render, publish("no-rows"), render) },
	{ name: "the dock leaves", enters: ["own status with no dock", "runner recreated with a new command"], build: (): History => history("script", "both", render, { op: "clear" }, { op: "statusline", args: "set cat notes.txt" }, render) },
	{ name: "a stale clear", enters: ["a stale clear keeps the dock", "dock draws the status row"], build: (): History => history("script", "none", render, publish("both"), { op: "clear-stale" }, render) },
	{ name: "reenabled under a footer dock", enters: ["no runner under a footer dock at setup"], build: (): History => history("script", "none", render, publish("footer"), { op: "reenable" }, render) },
	{ name: "turned off and on under a dock", enters: ["runner torn down", "runner kept under a dock"], build: (): History => history("script", "both", render, { op: "statusline", args: "off" }, { op: "statusline", args: "on" }) },
	{ name: "delegated before anything was ever drawn", enters: ["dock draws the status row", "script runner created", "an update still asks the session for a render"], build: (): History => history("script", "status", render, fire) },
	{ name: "restored after the dock left", enters: ["runner restored after the dock left"], build: (): History => history("script", "footer", render, { op: "clear" }, { op: "statusline", args: "on" }, fire) },
	{ name: "a dock asks later", enters: ["a dock asks for a render", "no TUI behind the dock yet"], build: (): History => history("script", "none", render, publish("both"), render, { op: "ask" }, { op: "reenable" }, { op: "ask" }) },
	{ name: "the real runner", enters: ["the real runner is constructed", "runner recreated with a new command"], build: (): History => bare(history("script", "none", render, { op: "statusline", args: "set cat notes.txt" })) },
	{ name: "the real in-process source", enters: ["the in-process source is constructed", "the real runner is constructed"], build: (): History => bare(history("default", "none", render, { op: "statusline", args: "on" }, { op: "statusline", args: "set cat notes.txt" })) },
];

const states: ReadonlyArray<string> = [
	"own status with no dock",
	"own footer with no dock",
	"own status beside a dock",
	"own footer beside a dock",
	"own status after a throwing dock",
	"own footer after a throwing dock",
	"own rows under a foreign version",
	"own rows under a shapeless dock",
	"dock draws the status row",
	"dock draws the footer rows",
	"script runner created",
	"in-process source created",
	"no runner, preferences off",
	"no runner under a footer dock at setup",
	"runner kept under a dock",
	"runner torn down",
	"runner recreated with a new command",
	"runner restored after the dock left",
	"an update still asks the session for a render",
	"no source, no render",
	"a stale clear keeps the dock",
	"the real runner is constructed",
	"the in-process source is constructed",
	"a throwing dock is diagnosed",
	"a dock asks for a render",
	"no TUI behind the dock yet",
];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 60, fixedSeeds: [5, 6], constructed: constructedHistories, states };

// Model ---------------------------------------------------------------------------------------------

/** A shape's promise, read off its declaration: whether it is a dock, which renderers it has, and which rows it hands back without throwing. */
interface ShapeView {
	dock: boolean;
	has: Record<Row, boolean>;
	draws: Record<Row, boolean>;
}

const shapeView = (shape: DockShape): ShapeView => {
	// The session checks a dock's version and nothing else; the instance object only matters to the one that withdraws the dock.
	const shapeless = shape === "wrong-version" || shape === "no-rows";
	const draws = { status: shape === "status" || shape === "both" || shape === "footer-throws" || shape === "no-instance", footer: shape === "footer" || shape === "both" || shape === "status-throws" || shape === "no-instance" };
	return {
		dock: !shapeless,
		has: { status: draws.status || shape === "status-throws", footer: draws.footer || shape === "footer-throws" },
		draws,
	};
};

const prefsOf = (prefs: History["prefs"]): { on: boolean; command: string } =>
	prefs === "script" ? { on: true, command: "echo hi" } : prefs === "default" ? { on: true, command: "" } : { on: false, command: "" };

const prefsJson = (prefs: History["prefs"]): string => JSON.stringify({ statusLine: prefs === "script" ? { enabled: true, command: "echo hi" } : prefs === "default" ? { enabled: true } : { enabled: false } });

type Source = "script" | "in-process" | "command";

/** The table: what the session holds and draws after each step, from the preferences and the dock alone. */
const model = (plan: History): Expected => {
	const prefs = prefsOf(plan.prefs);
	const s = {
		bare: plan.factories === "bare",
		constructed: [] as Array<{ kind: "runner" | "in-process"; command?: string; cwd?: string }>,
		enabled: false,
		on: prefs.on,
		command: prefs.command,
		source: null as Source | null,
		created: [] as string[],
		inProcess: 0,
		cwds: [] as string[],
		live: 0,
		requests: 0,
		/** A render since the last setup handed the TUI over: the status row is drawn first and does it, docked or not. */
		statusRendered: false,
		/** The dock drew a row at least once, so it holds a TUI handle. */
		hostSeen: false,
		widgets: false,
		dock: null as DockShape | null,
	};
	const steps: ExpectedStep[] = [];
	const reached = new Set<string>();
	const note = (name: string): void => {
		reached.add(name);
	};
	const footerDock = (): boolean => s.dock !== null && shapeView(s.dock).dock && shapeView(s.dock).has.footer;
	/** The session creates its statusline source when it is enabled, the preferences ask for it, it has none, and no dock draws the footer. */
	const ensure = (): Source | null => {
		if (!s.enabled || !s.on || s.source || footerDock()) return null;
		s.source = s.command === "" ? "in-process" : s.command === "echo hi" ? "script" : "command";
		s.live++;
		if (s.bare) {
			// The real classes are seen through the recording stand-in; the fakes' own records stay empty.
			s.constructed.push(s.source === "in-process" ? { kind: "in-process", cwd: SESSION_CWD } : { kind: "runner", command: s.command, cwd: SESSION_CWD });
			note(s.source === "in-process" ? "the in-process source is constructed" : "the real runner is constructed");
		} else {
			if (s.source === "in-process") s.inProcess++;
			else s.created.push(s.command);
			s.cwds.push(SESSION_CWD);
		}
		return s.source;
	};
	const teardown = (): void => {
		if (s.source) s.live--;
		s.source = null;
	};
	const account = (): Pick<ExpectedStep, "live" | "created" | "inProcess" | "cwds" | "requests" | "constructed"> => ({
		live: s.live,
		created: [...s.created],
		inProcess: s.inProcess,
		cwds: [...s.cwds],
		requests: s.requests,
		constructed: s.constructed.map((c) => ({ ...c })),
	});
	const noWarnings = (): string[] => [];
	const noteSetup = (): void => {
		const made = ensure();
		if (made) note(made === "in-process" ? "in-process source created" : "script runner created");
		else note(s.on ? "no runner under a footer dock at setup" : "no runner, preferences off");
	};
	const ownRow = (row: Row): void => {
		if (s.dock === null) note(`own ${row} with no dock`);
		else if (!shapeView(s.dock).dock) note(s.dock === "wrong-version" ? "own rows under a foreign version" : "own rows under a shapeless dock");
		else if (shapeView(s.dock).has[row]) note(`own ${row} after a throwing dock`);
		else note(`own ${row} beside a dock`);
	};
	const none = (): Record<Row, "none"> => ({ status: "none", footer: "none" });

	s.dock = plan.setupDock === "none" ? null : plan.setupDock;
	s.enabled = true;
	s.widgets = true;
	noteSetup();
	for (const op of plan.ops) {
		switch (op.op) {
			case "render": {
				const dock = s.dock === null ? null : shapeView(s.dock);
				const rows: Record<Row, "dock" | "own" | "none"> = none();
				const warnings: string[] = [];
				if (s.widgets) {
					for (const row of ["status", "footer"] as const) {
						if (dock?.dock && dock.has[row] && !dock.draws[row]) {
							warnings.push(`[claude-tui] the external dock failed to draw the ${row} row: the dock broke`);
							note("a throwing dock is diagnosed");
						}
						if (dock?.dock && dock.draws[row]) {
							rows[row] = "dock";
							s.hostSeen = true;
							s.requests++;
							note(`dock draws the ${row === "status" ? "status row" : "footer rows"}`);
						} else {
							rows[row] = "own";
							ownRow(row);
						}
					}
					s.statusRendered = true;
				}
				steps.push({ kind: "render", rows, warnings, ...account(), reached: [] });
				break;
			}
			case "publish":
				s.dock = op.shape;
				steps.push({ kind: "publish", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
				break;
			case "clear":
				s.dock = null;
				steps.push({ kind: "clear", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
				break;
			case "clear-stale":
				if (s.dock !== null) note("a stale clear keeps the dock");
				steps.push({ kind: "clear-stale", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
				break;
			case "reenable":
				teardown();
				s.widgets = false;
				s.enabled = false;
				s.statusRendered = false;
				s.enabled = true;
				s.widgets = true;
				noteSetup();
				steps.push({ kind: "reenable", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
				break;
			case "statusline":
				if (op.args === "off") {
					s.on = false;
					teardown();
					note("runner torn down");
				} else {
					const viaSet = op.args === "set cat notes.txt";
					if (viaSet) {
						s.command = "cat notes.txt";
						teardown();
					}
					s.on = true;
					const made = ensure();
					if (made) note(viaSet ? "runner recreated with a new command" : s.dock === null ? "runner restored after the dock left" : made === "in-process" ? "in-process source created" : "script runner created");
					else if (footerDock()) note("runner kept under a dock");
					else note("no runner, preferences off");
				}
				steps.push({ kind: "statusline", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
				break;
			case "ask":
				if (s.hostSeen && s.statusRendered) {
					s.requests++;
					note("a dock asks for a render");
				} else note("no TUI behind the dock yet");
				steps.push({ kind: "ask", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
				break;
			default:
				// A source update reaches the TUI only through the handle a render handed over since the last setup.
				if (s.source !== null && s.statusRendered) {
					s.requests++;
					note("an update still asks the session for a render");
				} else note("no source, no render");
				steps.push({ kind: "fire", rows: none(), warnings: noWarnings(), ...account(), reached: [] });
		}
	}
	let seen = 0;
	for (const step of steps) {
		const all = [...reached];
		step.reached = all.slice(seen);
		seen = all.length;
	}
	return { steps, states: [...reached] };
};

// Driver ---------------------------------------------------------------------------------------------

const identityTheme = { fg: (_c: string, t: string): string => t, bold: (t: string): string => t };

/** The TUI the dock was handed at its last render. */
let lastHost: { requestRender(): void } | null = null;
const forgetHost = (): void => {
	lastHost = null;
};

/** The shapes as an extension would publish them: one that draws asks for a render right away. */
const dockOf = (shape: DockShape): object => {
	const instance = {};
	const draws = (rows: string[]) => (_width: number, _theme: unknown, host: { requestRender(): void }): string[] => {
		host.requestRender();
		lastHost = host;
		return rows;
	};
	const renderStatus = draws(ROWS.status);
	const renderFooter = draws(ROWS.footer);
	const throws = (): string[] => {
		throw new Error("the dock broke");
	};
	// A dock may throw anything: an Error carries a message, anything else shows as it prints.
	const throwsText = (): string[] => {
		throw "the dock broke";
	};
	const base = { version: 1, instance };
	switch (shape) {
		case "status":
			return { ...base, renderStatus };
		case "footer":
			return { ...base, renderFooter };
		case "both":
			return { ...base, renderStatus, renderFooter };
		case "status-throws":
			return { ...base, renderStatus: throws, renderFooter };
		case "footer-throws":
			return { ...base, renderStatus, renderFooter: throwsText };
		case "wrong-version":
			return { version: 2, instance, renderStatus, renderFooter };
		case "no-instance":
			return { version: 1, renderStatus, renderFooter };
		default:
			return base;
	}
};

/** Publishes a shape the way an extension would; the instance it answers for, which a shapeless publisher leaves undefined. */
const publishDock = (shape: DockShape): object | undefined => {
	const dock = dockOf(shape);
	if (shape === "no-instance") {
		publishExternalDock(dock as ExternalDock);
		return undefined;
	}
	const instance = {};
	publishExternalDock({ ...dock, instance } as ExternalDock);
	return instance;
};

const driver = async (plan: History, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const clock = useOracleClock({ maxTimers: 200 });
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	/** null while nothing is published; an instance, or an extension that published none. */
	let published: { instance: object | undefined } | null = null;
	real.constructed.length = 0;
	real.disposed = 0;
	real.onUpdate = null;
	let diagnosed = diagLog.length;
	try {
		const reference = setupSession({ prefs: prefsJson(plan.prefs), bareStatusline: plan.factories === "bare" });
		try {
			reference.session.enable(reference.slots);
			observe("reference", { rows: renderRows(reference, { requestRender: () => undefined }) } satisfies Reference);
		} finally {
			reference.dispose();
		}
		real.constructed.length = 0;
		real.disposed = 0;
		real.onUpdate = null;
		forgetHost();
		diagnosed = diagLog.length;
		const h = setupSession({ prefs: prefsJson(plan.prefs), bareStatusline: plan.factories === "bare" });
		try {
			const session = h.session;
			let requests = 0;
			const tui = { requestRender: (): void => {
				requests++;
			} };
			if (plan.setupDock !== "none") published = { instance: publishDock(plan.setupDock) };
			let enabled = false;
			let setupError: string | null = null;
			try {
				session.enable(h.slots);
				enabled = true;
			} catch (thrown) {
				setupError = String((thrown as Error)?.message ?? thrown);
			}
			for (const op of plan.ops) {
				let error: string | null = setupError;
				setupError = null;
				let rows: Record<Row, string[] | null> = { status: null, footer: null };
				try {
					switch (op.op) {
						case "render": {
							if (!enabled) break;
							rows = renderRows(h, tui);
							break;
						}
						case "publish":
							published = { instance: publishDock(op.shape) };
							break;
						case "clear":
							clearExternalDock(published?.instance);
							published = null;
							break;
						case "clear-stale":
							clearExternalDock({});
							break;
						case "reenable":
							session.disable(h.slots);
							enabled = false;
							session.enable(h.slots);
							enabled = true;
							break;
						case "statusline":
							session.setStatusline(op.args, h.slots);
							break;
						case "ask":
							lastHost?.requestRender();
							break;
						default:
							(h.deps.statusline.onUpdate ?? real.onUpdate)?.();
					}
				} catch (thrown) {
					error = String((thrown as Error)?.message ?? thrown);
				}
				await Promise.resolve();
				const st = h.deps.statusline;
				const warnings = diagLog.slice(diagnosed).map((d) => d.message);
				diagnosed = diagLog.length;
				observe("step", {
					kind: op.op,
					rows,
					warnings,
					constructed: real.constructed.map((c) => ({ ...c })),
					error,
					live: st.created.length + st.createdInProcess - st.disposed + real.constructed.length - real.disposed,
					created: [...st.created],
					inProcess: st.createdInProcess,
					cwds: [...st.createdCwds],
					requests,
				} satisfies StepView);
			}
		} finally {
			if (published !== null) clearExternalDock(published.instance);
			h.dispose();
		}
	} finally {
		warn.mockRestore();
		clock.release();
	}
};

function renderRows(h: ReturnType<typeof setupSession>, tui: { requestRender(): void }): Record<Row, string[] | null> {
	const rows: Record<Row, string[] | null> = { status: null, footer: null };
	for (const row of ["status", "footer"] as const) {
		const factory = h.rec.widgetContent.get(`cc-${row}`) as ((t: unknown, theme: unknown) => { render(width: number): string[] }) | undefined;
		if (!factory) continue;
		rows[row] = factory(tui, identityTheme).render(WIDTH);
	}
	return rows;
}

// Check ---------------------------------------------------------------------------------------------

const stepViews = (obs: ReadonlyArray<Observation>): StepView[] => obs.filter((o) => o.checkpoint === "step").map((o) => o.value as StepView);
const referenceOf = (obs: ReadonlyArray<Observation>): Reference | undefined => obs.find((o) => o.checkpoint === "reference")?.value as Reference | undefined;

const sources = (v: Pick<StepView, "live" | "created" | "inProcess" | "cwds" | "requests" | "constructed">) => ({ live: v.live, created: v.created, inProcess: v.inProcess, cwds: v.cwds, requests: v.requests, constructed: v.constructed });

const compare = (obs: ReadonlyArray<Observation>, expected: Expected): ReturnType<typeof differs> => {
	const actual = stepViews(obs);
	const reference = referenceOf(obs);
	for (const [i, step] of expected.steps.entries()) {
		const a = actual[i];
		const at = `step[${i}] ${step.kind}`;
		let verdict = differs(at, "as-if-no-dock", a?.error, null, `a step threw into its caller`);
		if (verdict) return verdict;
		verdict = differs(at, "no-runner", sources(a ?? { live: -1, created: [], inProcess: -1, cwds: [], requests: -1, constructed: [] }), sources(step), `statusline sources and render requests after step ${i}`);
		if (verdict) return verdict;
		verdict = differs(at, "as-if-no-dock", a?.warnings, step.warnings, `what the session diagnosed during step ${i}`);
		if (verdict) return verdict;
		if (step.kind !== "render") continue;
		for (const row of ["status", "footer"] as const) {
			if (step.rows[row] === "dock") verdict = differs(at, "docked", a?.rows[row], ROWS[row], `the ${row} row is not what the dock drew`);
			else verdict = differs(at, "as-if-no-dock", a?.rows[row], step.rows[row] === "own" ? reference?.rows[row] : null, `the ${row} row is not what a session without any dock draws`);
			if (verdict) return verdict;
		}
	}
	return undefined;
};

/** Replaces the step the predicate picks; `undefined` when there is none. */
const patchStep = (trace: ReadonlyArray<Observation>, pick: (v: StepView) => boolean, patch: (v: StepView) => StepView): ReadonlyArray<Observation> | undefined => {
	const index = trace.findIndex((o) => o.checkpoint === "step" && pick(o.value as StepView));
	return index < 0 ? undefined : trace.map((o, i) => (i === index ? { checkpoint: "step", value: patch(o.value as StepView) } : o));
};

const step = (trace: ReadonlyArray<Observation>, at: number): StepView | undefined => stepViews(trace)[at];

oracleProperty<History, Expected>({
	id: "external-dock",
	law: {
		statement:
			"For every render of the status or footer rows, when a version-1 external dock is published the session renders exactly what the dock returns and starts no statusline runner; when the dock is absent, has another version, or throws, the session renders exactly what it would have rendered had no dock ever existed.",
		authority: "The maintainer's decision to let the subagent mirror own these rows; docs/ARCHITECTURE.md §7 names the contract.",
		limits:
			"The call sites in renderStatusRow and renderFooterRows are exercised but not owned. A dock published after the setup leaves the runner it started alive. The reference session is this code without the feature, so the rows the session draws itself are not judged here, only the delegation.",
	},
	histories,
	model,
	driver,
	reached: (_plan: History, _trace: ReadonlyArray<Observation>, expected: Expected): Iterable<string> => expected.states,
	owns: [
		"extensions/lib/external-dock.ts#readExternalDock",
		"extensions/lib/external-dock.ts#publishExternalDock",
		"extensions/lib/external-dock.ts#clearExternalDock",
		"extensions/lib/replica-session.ts#ReplicaSession.dockedRows",
		"extensions/lib/replica-session.ts#ReplicaSession.ensureStatuslineRunner",
	],
	check: (plan, obs, expected) => compare(obs, expected) ?? (stepViews(obs).length === plan.ops.length ? pass : violation("step", "the driver did not report every step")),
	calibrations: [
		{
			name: "a throwing dock blanks the status row",
			law: "as-if-no-dock",
			history: { constructed: "the status row throws" },
			corrupt: (trace) => patchStep(trace, (v) => v.kind === "render" && v.rows.status !== null, (v) => ({ ...v, rows: { ...v.rows, status: [] } })),
			driver,
		},
		{
			name: "the dock is ignored",
			law: "docked",
			history: { constructed: "a dock draws both rows" },
			corrupt: (trace) => patchStep(trace, (v) => v.kind === "render" && v.rows.status?.[0] === ROWS.status[0], (v) => ({ ...v, rows: { status: ["the session's own row"], footer: v.rows.footer } })),
			driver,
		},
		{
			name: "a dock of another version is obeyed",
			law: "as-if-no-dock",
			history: { constructed: "another version" },
			corrupt: (trace) => patchStep(trace, (v) => v.kind === "render" && v.rows.status !== null, (v) => ({ ...v, rows: { ...v.rows, footer: ROWS.footer } })),
			driver,
		},
		{
			name: "the runner starts under a footer dock",
			law: "no-runner",
			history: { constructed: "a dock is there before the setup" },
			corrupt: (trace) => patchStep(trace, (v) => v.live === 0, (v) => ({ ...v, live: 1, created: ["echo hi"], cwds: [SESSION_CWD] })),
			driver,
		},
		{
			name: "a stale clear removes the dock",
			law: "docked",
			history: { constructed: "a stale clear" },
			corrupt: (trace) => {
				const last = step(trace, 3);
				return last ? patchStep(trace, (v) => v === last, (v) => ({ ...v, rows: { status: ["the session's own row"], footer: ["the session's own footer"] } })) : undefined;
			},
			driver,
		},
		{
			name: "a throwing dock passes silently",
			law: "as-if-no-dock",
			history: { constructed: "the status row throws" },
			corrupt: (trace) => patchStep(trace, (v) => v.warnings.length === 1, (v) => ({ ...v, warnings: [] })),
			driver,
		},
		{
			name: "a dock's ask is dropped",
			law: "no-runner",
			history: { constructed: "a dock asks later" },
			corrupt: (trace) => patchStep(trace, (v) => v.kind === "ask" && v.requests === 3, (v) => ({ ...v, requests: 2 })),
			driver,
		},
		{
			name: "the real runner is built in the wrong directory",
			law: "no-runner",
			history: { constructed: "the real runner" },
			corrupt: (trace) => patchStep(trace, (v) => v.constructed.at(-1)?.cwd === SESSION_CWD, (v) => ({ ...v, constructed: v.constructed.map((c, i) => (i === v.constructed.length - 1 ? { ...c, cwd: "/elsewhere" } : c)) })),
			driver,
		},
		{
			name: "the update line is not wired",
			law: "no-runner",
			history: { constructed: "no dock, a script" },
			corrupt: (trace) => patchStep(trace, (v) => v.kind === "fire" && v.requests === 1, (v) => ({ ...v, requests: 0 })),
			driver,
		},
	],
});
