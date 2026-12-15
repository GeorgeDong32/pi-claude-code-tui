/*
This oracle owns the registration promise of `SubagentPresentationBridge`, the
handshake between this package and the pi-subagents host: the bridge asks the host
for one registration, keeps at most one, gives it back when the session stops, and
leaves nothing behind when it is disposed. The promise is owed after every bridge
call and every host event, on the bridge's status, on what the host holds, and on
what the bridge does back. It owns `SubagentPresentationBridge`'s lifecycle in
`extensions/lib/subagent-presentation.ts` (its constructor, `start`, `stop`,
`dispose`, `probe`, `register`, `subscribe`, and what they call) and
`registerSubagentPresentation`.

```ts
bridge.start("s1")                       // → status registering, one probe on the bus
host ready([fleet])                      // → one register request, status registering
host answers granted                     // → status active, the host holds one registration
host answers not-ready                   // → status registering, the host holds none
bridge.stop()                            // → status off, the host holds none
bridge.dispose(); host ready([fleet])    // → no listener left, no request, no callback
```

Why can an answer arrive after the bridge stopped? The host may take a macrotask to
answer, and the session can end, switch or reload in between; a second `ready` can
also start a second request while the first waits. So every request carries a
sequence number, and an answer that comes for a request that is no longer the
latest, or after a stop, is dropped: a registration it granted is disposed at once.
The bridge waits for the host with a bounded probe (a timer: `no-host` when nothing
answers) and each request with a bounded handshake (a timer: `not-ready`).

The bridge offers one surface, fleet, and is built with a handshake timeout of its
own or with the default. The histories interleave bridge calls (`start`, `stop`,
`dispose`), host events (`ready` with a protocol version, a session, a runtime
generation and a set of surfaces; an `answer` to the oldest unanswered request; a
`diagnostic` with a protocol version — each with its payload or an empty one — and time passing: a millisecond per step, a
`timeout` step of 100 ms and a long one of 300 ms. The host may throw from its
first registration's `dispose`. The driver runs the plan on a real bridge over a
real event bus, with a host that queues requests and answers only when the plan
says so, on the controlled clock, and catches whatever a step throws. After every
step it observes the bridge's status and session, the callbacks the bridge made
during the step, the register requests it put on the bus with what they ask for,
the probes, the registrations the host holds for it, how many listeners sit on the
ready, diagnostic and reply channels, the timers pending, and whether the step
threw. The model is a transition table over the same steps with its own clock: it
tracks the phase, whether a registration is held, whether the bridge listens, the
probe wait, and the queue of requests with the latest one marked. The check
compares the status and its callbacks under `status-trail`, what the host holds
under `one-registration`, what the bridge does back under `callbacks` (nothing
while off), the listeners on the bus after every step under
`no-listener-after-dispose`, and the absence of a throw under `no-throw`.

Limits: the host is always up and answers only when the plan says so, and a `ready`
or a `diagnostic` speaks protocol 1 or 2, with its payload or `null`. Timers are counted, never their
`unref`: on the controlled clock an unref makes no difference, and the lint rule
`timers-unrefd` is what holds that every timer is unref'd. A `ready` that
shares no surface while a request still waits for its answer is an open question:
the status and what the host holds are not judged until the next start, stop or accepted answer. An answer is
granted, not-ready, conflict or incompatible; the host names a grant "replaced"
when it already held one, which the bridge treats the same. A history has at most
ten steps, sessions come from a set of four or null, a runtime generation from 0
to 3, the handshake timeout is 50 ms or the default, and a `ready` offers no
surface, either one, or both; more steps, another session, another timeout or
another surface name are outside the grammar, and the arbitraries cannot produce
them. A registration still waiting for its answer when the bridge is disposed
keeps its reply listener until the answer or the handshake timeout comes: that is
judged as part of the listener counts, not as a leak. The bridge leans on the bus
and the clock keeping their contract — a reply to a removed listener is dropped,
a cleared timer never fires — so the histories have no reply or timer callback
that outlives its request, and a bus or a clock that breaks that is outside them.
A handle the bridge withdraws is optional, and the disposal that may throw is
swallowed: whether the call on that handle is optional or not changes nothing a
caller sees, so it is not judged. The bridge is the only caller of
`registerSubagentPresentation`, always with a timeout, and never reads the reason
of a refusal: a call without a timeout, and the text of that reason, are outside
these histories.
*/

import { differs, oracleProperty, pass, useOracleClock, violation, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import fc from "fast-check";
import { setImmediate as turn } from "node:timers/promises";
import { vi } from "vitest";
import {
	SubagentPresentationBridge,
	SUBAGENT_PRESENTATION_DIAGNOSTIC_EVENT,
	SUBAGENT_PRESENTATION_PROBE_EVENT,
	SUBAGENT_PRESENTATION_READY_EVENT,
	SUBAGENT_PRESENTATION_REGISTER_EVENT,
	SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
	type SubagentPresentationEventBus,
	type SubagentPresentationRegistrationHandle,
} from "../extensions/lib/subagent-presentation.ts";

type Surface = "fleet" | "async";
type Answer = "granted" | "not-ready" | "conflict" | "incompatible";
type Session = "s1" | "s2" | "s3" | "s4" | null;
type Phase = "off" | "registering" | "active" | "unsupported" | "no-host";

interface StartOp {
	op: "start";
	session: Session;
}
interface StopOp {
	op: "stop";
}
interface DisposeOp {
	op: "dispose";
}
interface ReadyOp {
	op: "ready";
	surfaces: Surfaces;
	protocol: 1 | 2;
	session: Session;
	generation: number;
	/** `false` emits an empty payload, as a host of a broken bus might. */
	payload: boolean;
}
interface AnswerOp {
	op: "answer";
	answer: Answer;
}
interface TimeoutOp {
	op: "timeout";
	/** 100 ms, or 300 ms when long. */
	long: boolean;
}
interface DiagnosticOp {
	op: "diagnostic";
	protocol: 1 | 2;
	payload: boolean;
}
type Op = StartOp | StopOp | DisposeOp | ReadyOp | AnswerOp | TimeoutOp | DiagnosticOp;

type Surfaces = "none" | "fleet" | "async" | "both";

interface History {
	/** The handshake timeout the bridge is built with: 50 ms, or `null` for its default. */
	handshakeMs: 50 | null;
	/** How many of the host's registration disposals throw: none, or the first one. */
	disposeThrows: 0 | 1;
	ops: ReadonlyArray<Op>;
}

/** What a register request asks the host for. */
interface RequestView {
	identity: string;
	session: Session;
	runtimeGeneration: number;
	surfaces: Surface[];
}

interface View {
	status: Phase;
	session: Session;
	callbacks: string[];
	diagnostics: number;
	requests: RequestView[];
	probes: number;
	held: number;
	listeners: { ready: number; diagnostic: number; reply: number };
	timers: number;
	error: string | null;
}

interface ExpectedStep extends View {
	/** Status, session, callbacks and held are not judged from a step marked open. */
	open: boolean;
}

interface Expected {
	steps: ExpectedStep[];
	states: string[];
}

const DEFAULT_HANDSHAKE_MS = 250;
const MAX_STEPS = 10;

// Histories -----------------------------------------------------------------------------------------

const sessionArb: fc.Arbitrary<Session> = fc.constantFrom<Session>("s1", "s2", "s3", "s4", null);
const surfacesArb: fc.Arbitrary<Surfaces> = fc.constantFrom<Surfaces>("none", "fleet", "async", "both");
const opArb: fc.Arbitrary<Op> = fc.oneof(
	fc.record({ op: fc.constant("start" as const), session: sessionArb }),
	fc.record({ op: fc.constant("stop" as const) }),
	fc.record({ op: fc.constant("dispose" as const) }),
	fc.record({ op: fc.constant("ready" as const), surfaces: surfacesArb, protocol: fc.constantFrom<1 | 2>(1, 2), session: sessionArb, generation: fc.nat({ max: 3 }), payload: fc.boolean() }),
	fc.record({ op: fc.constant("answer" as const), answer: fc.constantFrom<Answer>("granted", "not-ready", "conflict", "incompatible") }),
	fc.record({ op: fc.constant("timeout" as const), long: fc.boolean() }),
	fc.record({ op: fc.constant("diagnostic" as const), protocol: fc.constantFrom<1 | 2>(1, 2), payload: fc.boolean() }),
);
const historyArb: fc.Arbitrary<History> = fc.record({ handshakeMs: fc.constantFrom<50 | null>(50, null), disposeThrows: fc.constantFrom<0 | 1>(0, 1), ops: fc.array(opArb, { maxLength: MAX_STEPS }) });

const start = (session: Session = "s1"): StartOp => ({ op: "start", session });
const stop: StopOp = { op: "stop" };
const dispose: DisposeOp = { op: "dispose" };
const ready = (over: Partial<ReadyOp> = {}): ReadyOp => ({ op: "ready", surfaces: "fleet", protocol: 1, session: "s1", generation: 0, payload: true, ...over });
const answer = (kind: Answer): AnswerOp => ({ op: "answer", answer: kind });
const timeout = (long = false): TimeoutOp => ({ op: "timeout", long });
const diagnostic = (over: Partial<DiagnosticOp> = {}): DiagnosticOp => ({ op: "diagnostic", protocol: 1, payload: true, ...over });

// A constructed history is the generated one, cut short, then a drain that ends everything the
// prefix left open: a stop, the clock past every pending timer, and two answers for requests
// the host still has queued (the bridge ignores those that already timed out). Then the steps
// that enter its states.
const prefix = (g: History, max: number): ReadonlyArray<Op> => g.ops.slice(0, max);
const drain: ReadonlyArray<Op> = [stop, timeout(true), answer("not-ready"), answer("not-ready")];
const withPrefix = (g: History, max: number, ...steps: ReadonlyArray<Op>): History => ({ handshakeMs: g.handshakeMs, disposeThrows: g.disposeThrows, ops: [...prefix(g, max), ...drain, ...steps] });

const constructedHistories: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{
		name: "host answers after the probe",
		enters: ["registering", "active", "reply-released-by-answer"],
		build: (g: History): History => withPrefix(g, 2, start(), ready(), answer("granted")),
	},
	{
		name: "no host",
		enters: ["registering", "no-host"],
		build: (g: History): History => withPrefix(g, 2, start(), timeout(true)),
	},
	{
		name: "stopped mid-handshake",
		enters: ["late-grant-released"],
		build: (g: History): History => withPrefix(g, 1, start(), ready(), stop, answer("granted")),
	},
	{
		name: "superseded request",
		enters: ["superseded", "active"],
		build: (g: History): History => withPrefix(g, 1, start(), ready(), ready(), answer("granted"), answer("granted")),
	},
	{
		name: "own registration replaced",
		enters: ["active", "replaced-own"],
		build: (g: History): History => withPrefix(g, 1, start(), ready(), answer("granted"), ready(), answer("granted")),
	},
	{
		name: "active, then not ready",
		enters: ["active", "dropped-by-not-ready"],
		build: (g: History): History => withPrefix(g, 1, start(), ready(), answer("granted"), ready(), answer("not-ready")),
	},
	{
		name: "refusals",
		enters: ["unsupported"],
		build: (g: History): History => ({ handshakeMs: g.handshakeMs, disposeThrows: g.disposeThrows, ops: [...prefix(g, 3), start(), ready(), answer("conflict"), ready(), answer("incompatible"), ready({ surfaces: "none" })] }),
	},
	{
		name: "handshake times out",
		enters: ["registering", "handshake-timeout", "reply-released-by-timeout"],
		build: (g: History): History => withPrefix(g, 2, start(), ready(), timeout(true)),
	},
	{
		name: "active, then the handshake times out",
		enters: ["active", "handshake-timeout"],
		build: (g: History): History => withPrefix(g, 0, start(), ready(), answer("granted"), ready(), timeout(true)),
	},
	{
		name: "empty payloads",
		enters: ["unsupported", "off-is-silent"],
		build: (g: History): History => withPrefix(g, 0, start(), ready({ payload: false }), diagnostic({ payload: false }), timeout(true), stop, ready({ payload: false })),
	},
	{
		name: "late ready after a stop",
		enters: ["off-is-silent"],
		build: (g: History): History => withPrefix(g, 1, start(), stop, ready(), diagnostic(), answer("granted")),
	},
	{
		name: "disposed while a request waits",
		enters: ["disposed", "disposed-inflight"],
		build: (g: History): History => withPrefix(g, 0, start(), ready(), dispose, timeout(true)),
	},
	{
		name: "started again after a dispose",
		enters: ["disposed", "active"],
		build: (g: History): History => withPrefix(g, 1, start(), dispose, start("s2"), ready(), answer("granted")),
	},
	{
		name: "two starts before the host is ready",
		enters: ["registering", "double-start"],
		build: (g: History): History => withPrefix(g, 1, start(), start(), ready(), answer("not-ready"), timeout(true)),
	},
	{
		name: "the host speaks another protocol",
		enters: ["foreign-protocol"],
		build: (g: History): History => withPrefix(g, 2, start(), ready({ protocol: 2 }), diagnostic({ protocol: 2 }), timeout(true)),
	},
	{
		name: "the host's dispose throws",
		enters: ["host-dispose-throws"],
		build: (g: History): History => ({ ...g, disposeThrows: 1, ops: [...prefix(g, 1), ...drain, start(), ready(), answer("granted"), stop] }),
	},
];

const states: ReadonlyArray<string> = ["registering", "active", "unsupported", "no-host", "late-grant-released", "superseded", "replaced-own", "dropped-by-not-ready", "handshake-timeout", "reply-released-by-answer", "reply-released-by-timeout", "off-is-silent", "disposed", "disposed-inflight", "double-start", "foreign-protocol", "host-dispose-throws"];

// The shape of a session switch before the host came up (the defect this oracle first found).
const fixedHistories: NonNullable<GeneratedHistories<History>["fixed"]> = [
	{
		name: "session switch before the host is ready",
		history: { handshakeMs: null, disposeThrows: 0, ops: [start("s1"), start("s2"), ready(), answer("not-ready"), timeout(true)] },
	},
	{
		name: "a second start while a request waits for the host",
		history: { handshakeMs: 50, disposeThrows: 0, ops: [start(), ready(), start(), timeout()] },
	},
];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 60, fixedSeeds: [3, 4], constructed: constructedHistories, fixed: fixedHistories, states };

// Model ---------------------------------------------------------------------------------------------

// The transition table. `phase` is the bridge's status, `held` whether it holds a registration,
// `listening` whether its ready and diagnostic listeners are on the bus, `probeWaits` the pending
// probe timers, and `queue` the host's unanswered requests, oldest first, each with whether it
// already settled, whether it is still the latest request, and what it asked for. Every pending
// timer has `dueIn` milliseconds left.
interface ModelState {
	phase: Phase;
	held: boolean;
	listening: boolean;
	probeWaits: { dueIn: number }[];
	queue: { settled: boolean; latest: boolean; dueIn: number; request: RequestView }[];
	disposalsThrown: number;
	/** Set when a ready without a shared surface met a waiting request (an open question), until the next start, stop or accepted answer. */
	divergent: boolean;
}

interface StepView extends View {
	reached: string[];
}

const initial: ModelState = { phase: "off", held: false, listening: false, probeWaits: [], queue: [], disposalsThrown: 0, divergent: false };

/** How long a step takes: a millisecond, or the timeout step's clock run. */
const elapsedOf = (op: Op): number => (op.op === "timeout" ? (op.long ? 300 : 100) : 1);

const step = (state: ModelState, op: Op, plan: History, current: Session): { state: ModelState; view: StepView } => {
	const handshake = plan.handshakeMs ?? DEFAULT_HANDSHAKE_MS;
	const view: StepView = { status: state.phase, session: null, callbacks: [], diagnostics: 0, requests: [], probes: 0, held: state.held ? 1 : 0, listeners: { ready: 0, diagnostic: 0, reply: 0 }, timers: 0, error: null, reached: [] };
	const notes = view.reached;
	let s: ModelState = { ...state, probeWaits: state.probeWaits.map((p) => ({ ...p })), queue: state.queue.map((q) => ({ ...q, request: { ...q.request, surfaces: [...q.request.surfaces] } })) };
	let session: Session = view.session;
	const setPhase = (phase: Phase): void => {
		if (s.phase === phase) return;
		s = { ...s, phase };
		view.callbacks.push(phase);
	};
	const withdraw = (): void => {
		if (!s.held) return;
		s = { ...s, held: false };
		// The host may throw from its first disposal; the bridge swallows that.
		if (plan.disposeThrows > s.disposalsThrown) s = { ...s, disposalsThrown: s.disposalsThrown + 1 };
	};

	if (op.op === "start") {
		// A start listens again if a dispose took the listeners, reports, and probes once: one
		// probe wait at a time, so a host that already answered is never reported missing.
		const again = s.probeWaits.length > 0;
		s = { ...s, listening: true, probeWaits: [{ dueIn: handshake }], divergent: false };
		session = op.session;
		setPhase("registering");
		view.probes += 1;
		notes.push("registering");
		if (again) notes.push("double-start");
	} else if (op.op === "stop" || op.op === "dispose") {
		// Everything in flight is no longer the latest; a held registration goes back.
		s = { ...s, queue: s.queue.map((q) => ({ ...q, latest: false })), probeWaits: [], divergent: false };
		if (s.held && plan.disposeThrows > s.disposalsThrown) notes.push("host-dispose-throws");
		withdraw();
		setPhase("off");
		if (op.op === "dispose") {
			s = { ...s, listening: false };
			notes.push("disposed");
		}
	} else if (op.op === "ready") {
		if (s.phase !== "off") {
			if (!op.payload || op.protocol !== 1) {
				// A host of another protocol version, or of no payload at all, gets no request.
				setPhase("unsupported");
				notes.push("unsupported", "foreign-protocol");
			} else {
				// The host answered the probe: no probe wait is left, and a request goes out for
				// the surfaces both offer. The bridge offers fleet only; a ready without it reports
				// unsupported, and whether a request still waiting keeps its claim is not decided.
				s = { ...s, probeWaits: [] };
				if (op.surfaces !== "fleet" && op.surfaces !== "both") {
					// The bridge lets the waiting request count for nothing more; whether it should is an
					// open question, so status and held are not judged until the next start, stop or
					// accepted answer.
					const waiting = s.queue.some((q) => !q.settled);
					s = { ...s, divergent: s.divergent || waiting, queue: s.queue.map((q) => (q.settled ? q : { ...q, latest: false })) };
					setPhase("unsupported");
					notes.push("unsupported");
				} else {
					// The request names the ready's session, or else the bridge's own.
					const request: RequestView = { identity: "cc-tui", session: op.session ?? current, runtimeGeneration: op.generation, surfaces: ["fleet"] };
					s = { ...s, queue: [...s.queue.map((q) => ({ ...q, latest: false })), { settled: false, latest: true, dueIn: handshake, request }] };
					view.requests.push(request);
					if (s.queue.length > 1) notes.push("superseded");
				}
			}
		} else {
			notes.push("off-is-silent");
		}
	} else if (op.op === "answer") {
		// The host answers its oldest unanswered request; one that already timed out is answered
		// too, and the bridge ignores it.
		const request = s.queue[0];
		if (request !== undefined) {
			s = { ...s, queue: s.queue.slice(1) };
			const granted = op.answer === "granted";
			if (!request.settled) {
				// The answer settles the request: its reply listener leaves the bus.
				notes.push("reply-released-by-answer");
				const accept = (): void => {
					if (granted) {
						if (s.held) notes.push("replaced-own");
						withdraw();
						s = { ...s, held: true, divergent: false };
						setPhase("active");
						notes.push("active");
					} else if (op.answer === "not-ready") {
						if (s.held) notes.push("dropped-by-not-ready");
						withdraw();
						s = { ...s, divergent: false };
						setPhase("registering");
					} else {
						s = { ...s, divergent: false };
						setPhase("unsupported");
						notes.push("unsupported");
					}
				};
				const release = (): void => {
					// A granted registration that is dropped is disposed at once, whatever the host does.
					if (!granted) return;
					if (plan.disposeThrows > s.disposalsThrown) s = { ...s, disposalsThrown: s.disposalsThrown + 1 };
					notes.push(s.phase === "off" ? "late-grant-released" : "superseded");
				};
				if (s.phase === "off" || !request.latest) release();
				else accept();
			}
		}
	} else if (op.op === "diagnostic") {
		if (s.phase === "off") notes.push("off-is-silent");
		else if (op.payload && op.protocol === 1) view.diagnostics += 1;
	}
	// Time passes on every step, a millisecond or a timeout's clock run: each timer whose time came
	// fires, the earliest first — a request's handshake resolves not-ready, a probe reports no-host
	// to a bridge still registering.
	const passTime = (ms: number): void => {
		let remaining = ms;
		for (;;) {
			const next = [...s.probeWaits.map((p) => ({ kind: "probe" as const, dueIn: p.dueIn })), ...s.queue.filter((q) => !q.settled).map((q) => ({ kind: "request" as const, dueIn: q.dueIn }))].sort((a, b) => a.dueIn - b.dueIn)[0];
			if (next === undefined || next.dueIn > remaining) break;
			remaining -= next.dueIn;
			const passed = next.dueIn;
			s = { ...s, probeWaits: s.probeWaits.map((p) => ({ dueIn: p.dueIn - passed })).filter((p) => p.dueIn > 0), queue: s.queue.map((q) => (q.settled ? q : { ...q, dueIn: q.dueIn - passed })) };
			if (next.kind === "probe") {
				if (s.phase === "registering") setPhase("no-host");
			} else {
				const request = s.queue.find((q) => !q.settled && q.dueIn <= 0);
				if (request === undefined) throw new Error("model: a request timer fired with no request due");
				s = { ...s, queue: s.queue.map((q) => (q === request ? { ...q, settled: true } : q)) };
				notes.push("reply-released-by-timeout");
				if (s.phase !== "off" && request.latest) {
					notes.push("handshake-timeout");
					withdraw();
					setPhase("registering");
				} else if (s.phase === "off" && !s.listening) {
					notes.push("disposed-inflight");
				}
			}
		}
		s = { ...s, probeWaits: s.probeWaits.map((p) => ({ dueIn: p.dueIn - remaining })), queue: s.queue.map((q) => (q.settled ? q : { ...q, dueIn: q.dueIn - remaining })) };
	};
	passTime(elapsedOf(op));
	if (s.phase === "no-host" && op.op === "timeout") notes.push("no-host");

	const { reached: names, ...rest } = view;
	return {
		state: s,
		view: { ...rest, status: s.phase, session, held: s.held ? 1 : 0, listeners: { ready: s.listening ? 1 : 0, diagnostic: s.listening ? 1 : 0, reply: s.queue.filter((q) => !q.settled).length }, timers: s.probeWaits.length + s.queue.filter((q) => !q.settled).length, reached: names },
	};
};

// Why this predicts the promise: one registration is held at a time because each accepted grant
// first gives the previous one back, and a dropped grant is disposed; a stopped or disposed
// bridge answers nothing because its listeners return at once and its state is off; the
// listeners exist exactly between a start and a dispose; the
// host hears exactly one probe per start and one request per ready that shares a surface.
const model = (plan: History): Expected => {
	let state = initial;
	let session: Session = null;
	const reached = new Set<string>();
	const steps = plan.ops.map((op): ExpectedStep => {
		const next = step(state, op, plan, session);
		state = next.state;
		if (op.op === "start") session = op.session;
		if (op.op === "stop" || op.op === "dispose") session = null;
		for (const name of next.view.reached) reached.add(name);
		const { reached: _names, ...view } = next.view;
		return { ...view, session, open: state.divergent };
	});
	return { steps, states: [...reached] };
};

// Driver ---------------------------------------------------------------------------------------------

class Bus implements SubagentPresentationEventBus {
	private handlers = new Map<string, Array<(data: unknown) => void>>();
	on(channel: string, handler: (data: unknown) => void): () => void {
		const list = this.handlers.get(channel) ?? [];
		list.push(handler);
		this.handlers.set(channel, list);
		return () => this.handlers.set(channel, (this.handlers.get(channel) ?? []).filter((candidate) => candidate !== handler));
	}
	emit(channel: string, data: unknown): void {
		for (const handler of [...(this.handlers.get(channel) ?? [])]) handler(data);
	}
	count(channel: string): number {
		return (this.handlers.get(channel) ?? []).length;
	}
}

const driver = async (plan: History, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const clock = useOracleClock({ maxTimers: 100 });
	try {
		const bus = new Bus();
		const record = { callbacks: [] as string[], diagnostics: 0, requests: [] as RequestView[], probes: 0 };
		const host = { held: 0, waiting: [] as string[], issued: [] as string[], disposalsThrown: plan.disposeThrows };
		bus.on(SUBAGENT_PRESENTATION_REGISTER_EVENT, (raw) => {
			const envelope = raw as { protocol: number; replyChannel: string; request: { identity: string; session: Session; runtimeGeneration?: number; surfaces: Record<string, unknown> } };
			if (envelope.protocol !== SUBAGENT_PRESENTATION_PROTOCOL_VERSION) return;
			record.requests.push({ identity: envelope.request.identity, session: envelope.request.session ?? null, runtimeGeneration: envelope.request.runtimeGeneration ?? 0, surfaces: Object.keys(envelope.request.surfaces).sort() as Surface[] });
			host.waiting.push(envelope.replyChannel);
			host.issued.push(envelope.replyChannel);
		});
		bus.on(SUBAGENT_PRESENTATION_PROBE_EVENT, (raw) => {
			if ((raw as { protocol?: number })?.protocol === SUBAGENT_PRESENTATION_PROTOCOL_VERSION) record.probes += 1;
		});
		const bridge = new SubagentPresentationBridge({
			events: bus,
			surfaces: { fleet: (): { lines: string[]; layout: never[] } => ({ lines: ["cc"], layout: [] }) },
			onStatusChange: (status) => record.callbacks.push(status),
			onDiagnostic: () => {
				record.diagnostics += 1;
			},
			...(plan.handshakeMs === null ? {} : { handshakeTimeoutMs: plan.handshakeMs }),
		});
		// The steps do not pass enough time for a timer to come due on their own; a timeout step runs the clock.
		const tick = async (ms: number): Promise<void> => {
			await vi.advanceTimersByTimeAsync(ms);
		};
		const settle = async (): Promise<void> => {
			await turn();
			await turn();
		};
		const grant = (): SubagentPresentationRegistrationHandle => {
			host.held += 1;
			return {
				token: `tok:${host.held}`,
				identity: "cc-tui",
				generation: 0,
				surfaces: ["fleet"],
				dispose: () => {
					host.held -= 1;
					if (host.disposalsThrown > 0) {
						host.disposalsThrown -= 1;
						throw new Error("host: dispose failed");
					}
				},
			};
		};
		try {
			for (const op of plan.ops) {
				record.callbacks = [];
				record.diagnostics = 0;
				record.requests = [];
				record.probes = 0;
				let error: string | null = null;
				try {
					if (op.op === "start") {
						bridge.start(op.session);
					} else if (op.op === "stop") {
						bridge.stop();
					} else if (op.op === "dispose") {
						bridge.dispose();
					} else if (op.op === "ready") {
						bus.emit(SUBAGENT_PRESENTATION_READY_EVENT, op.payload ? {
							protocol: op.protocol,
							surfaces: surfacesOf(op.surfaces),
							session: op.session,
							runtimeGeneration: op.generation,
							events: { ready: SUBAGENT_PRESENTATION_READY_EVENT, register: SUBAGENT_PRESENTATION_REGISTER_EVENT, withdraw: "pi-subagents:presentation:v1:withdraw", diagnostic: SUBAGENT_PRESENTATION_DIAGNOSTIC_EVENT },
						} : null);
					} else if (op.op === "answer") {
						// The host answers its oldest unanswered request; with none waiting it does nothing.
						const channel = host.waiting.shift();
						if (channel !== undefined) {
							bus.emit(channel, op.answer === "granted" ? { status: host.held > 0 ? "replaced" : "activated", handle: grant(), surfaces: ["fleet"] } : { status: op.answer, reason: "plan" });
						}
					} else if (op.op === "diagnostic") {
						bus.emit(SUBAGENT_PRESENTATION_DIAGNOSTIC_EVENT, op.payload ? { protocol: op.protocol, identity: "cc-tui", surface: "fleet", reason: "plan", occurrence: 1 } : null);
					} else {
						await tick(op.long ? 300 : 100);
					}
				} catch (thrown) {
					error = String((thrown as Error)?.message ?? thrown);
				}
				if (op.op !== "timeout") await tick(1);
				await settle();
				observe("bridge", {
					status: bridge.status(),
					session: bridge.currentSession() as Session,
					callbacks: record.callbacks,
					diagnostics: record.diagnostics,
					requests: record.requests,
					probes: record.probes,
					held: host.held,
					listeners: { ready: bus.count(SUBAGENT_PRESENTATION_READY_EVENT), diagnostic: bus.count(SUBAGENT_PRESENTATION_DIAGNOSTIC_EVENT), reply: host.issued.reduce((n, channel) => n + bus.count(channel), 0) },
					timers: vi.getTimerCount(),
					error,
				} satisfies View);
			}
		} finally {
			try {
				bridge.dispose();
			} catch {
				// recorded above when a step threw it
			}
		}
	} finally {
		clock.release();
	}
};

const surfacesOf = (surfaces: Surfaces): Surface[] => (surfaces === "none" ? [] : surfaces === "both" ? ["fleet", "async"] : [surfaces]);

// Check ---------------------------------------------------------------------------------------------

type Law = "status-trail" | "one-registration" | "callbacks" | "no-listener-after-dispose" | "no-throw";

const views = (obs: ReadonlyArray<Observation>): View[] => obs.filter((o) => o.checkpoint === "bridge").map((o) => o.value as View);

const compare = (obs: ReadonlyArray<Observation>, expected: Expected, law: Law): ReturnType<typeof differs> => {
	const actual = views(obs);
	for (const [i, step] of expected.steps.entries()) {
		const a = actual[i];
		const at = `step[${i}]`;
		if (law === "status-trail" && !step.open) {
			const verdict = differs(at, law, { status: a?.status, session: a?.session, callbacks: a?.callbacks }, { status: step.status, session: step.session, callbacks: step.callbacks }, `the status trail after step ${i}`);
			if (verdict) return verdict;
		}
		if (law === "one-registration" && !step.open) {
			const verdict = differs(at, law, a?.held, step.held, `registrations the host holds after step ${i}`);
			if (verdict) return verdict;
		}
		if (law === "callbacks" && !step.open) {
			const verdict = differs(at, law, { diagnostics: a?.diagnostics, requests: a?.requests, probes: a?.probes, timers: a?.timers }, { diagnostics: step.diagnostics, requests: step.requests, probes: step.probes, timers: step.timers }, `what the bridge did and left pending during step ${i}`);
			if (verdict) return verdict;
		}
		if (law === "no-listener-after-dispose") {
			const verdict = differs(at, law, a?.listeners, step.listeners, `listeners on the bus after step ${i}`);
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
	const index = trace.findLastIndex((o) => o.checkpoint === "bridge");
	if (index < 0) return undefined;
	return trace.map((o, i) => (i === index ? { checkpoint: "bridge", value: patch(o.value as View) } : o));
};
const shared = {
	histories,
	model,
	driver,
	reached: (_plan: History, _trace: ReadonlyArray<Observation>, expected: Expected): Iterable<string> => expected.states,
} as const;

oracleProperty<History, Expected>({
	id: "status-trail",
	law: {
		statement:
			"For every interleaving of bridge calls, host events and passing time: after each step the bridge's status and session, and the status callbacks it made during the step in order, are those of a bridge that waits for the host after a start, becomes active on the first grant it accepts, goes back to registering on a not-ready answer or a handshake that times out, reports unsupported when no surface is shared or the host refuses or speaks another protocol, reports no-host when its probe times out with the host not heard from, is off after a stop or a dispose, and drops every answer that is not for its latest request or that comes after a stop.",
		authority:
			"test/subagent-presentation.test.ts: 'registers on start when the host is already ready (load order A)', 'registers when the host becomes ready later (load order B)', 'one registration per start when the host answers asynchronously', 'stop() during the handshake releases the handle that arrives after it', 'foreign protocol versions report unsupported and never register'; CHANGELOG 1.11.5 (pi-subagents 展示桥：host 异步应答时每次启动只注册一次；握手途中停用，晚到的 host 句柄会被释放); docs/ARCHITECTURE.md › pi-subagents presentation bridge.",
		limits:
			"Judged after each step, with the bridge's own continuations run to completion; the order of callbacks inside the host's answer path that the bridge cannot observe is not judged. Not judged from a ready without a shared surface that meets a waiting request until the next start, stop or accepted answer: whether that request's answer still counts is an open question.",
	},
	...shared,
	owns: ["extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.constructor", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.start", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.stop", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.dispose", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.probe", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.register", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.subscribe", "extensions/lib/subagent-presentation.ts#registerSubagentPresentation"],
	check: (plan, obs, expected) => compare(obs, expected, "status-trail") ?? (views(obs).length === plan.ops.length ? pass : violation("bridge", "the driver did not report the bridge after every step", "status-trail")),
	calibrations: [
		{
			name: "a stop that leaves the status active",
			law: "status-trail",
			history: { constructed: "host answers after the probe" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, status: "active", callbacks: [...v.callbacks, "active"] })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "one-registration",
	law: {
		statement:
			"For every interleaving: at any step the host holds at most one registration from the bridge, it holds one exactly when the bridge's latest accepted answer was a grant that no stop, dispose, later not-ready answer or handshake timeout has ended, a grant that arrives after a stop or for a request that is no longer the latest is never held, and a second accepted grant gives the first one back before it is held — also when the host throws from that disposal.",
		authority:
			"test/subagent-presentation.test.ts: 'one registration per start when the host answers asynchronously', 'stop() during the handshake releases the handle that arrives after it', 'bridge: registers both surfaces when the host offers fleet and async (§5.1 full capability)'; CHANGELOG 1.11.5 (握手途中停用，晚到的 host 句柄会被释放而不是漏在宿主里).",
		limits: "The host never disposes a registration on its own; what the upstream host does on 'replaced' is outside these histories. Not judged while a request that met a ready without a shared surface still waits (an open question).",
	},
	...shared,
	owns: ["extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.constructor", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.start", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.stop", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.dispose", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.probe", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.register", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.subscribe", "extensions/lib/subagent-presentation.ts#registerSubagentPresentation"],
	check: (_plan, obs, expected) => compare(obs, expected, "one-registration") ?? pass,
	calibrations: [
		{
			name: "a late grant stays in the host",
			law: "one-registration",
			history: { constructed: "stopped mid-handshake" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, held: 1 })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "callbacks",
	law: {
		statement:
			"For every interleaving: a start puts exactly one probe on the bus; a ready of protocol 1, with a payload, that shares a surface puts exactly one register request on the bus, asking for this package's identity, the session the ready names or else the bridge's own, the ready's runtime generation and the shared surface; a diagnostic of protocol 1, with a payload, reaches the bridge's diagnostic callback exactly once while the bridge is not off; and while the bridge is off a host event makes it do nothing — no diagnostic callback, no register request, no probe. One timer is pending per probe wait and per request still waiting for its answer or its handshake timeout, and no other timer ever is.",
		authority:
			"test/subagent-presentation.test.ts: 'bridge: forwards upstream draw-failure diagnostics', 'bridge: stop before activation is a no-op; double stop stays clean', 'foreign protocol versions report unsupported and never register'; docs/ARCHITECTURE.md › pi-subagents presentation bridge (the register envelope); CHANGELOG Unreleased (已停止的桥不再转发上游诊断).",
		limits: "Not judged while a request that met a ready without a shared surface still waits (an open question). Timers are counted, not their unref. A request's reply channel name and a probe's payload are not judged.",
	},
	...shared,
	owns: ["extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.constructor", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.start", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.stop", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.dispose", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.probe", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.register", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.subscribe", "extensions/lib/subagent-presentation.ts#registerSubagentPresentation"],
	check: (_plan, obs, expected) => compare(obs, expected, "callbacks") ?? pass,
	calibrations: [
		{
			name: "a stopped bridge asks the host again",
			law: "callbacks",
			history: { constructed: "late ready after a stop" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, requests: [{ identity: "cc-tui", session: "s1", runtimeGeneration: 0, surfaces: ["fleet"] }] })),
			driver,
		},
		{
			name: "a request asks for another session",
			law: "callbacks",
			history: { constructed: "host answers after the probe" },
			corrupt: (trace) => {
				const index = trace.findLastIndex((o) => o.checkpoint === "bridge" && (o.value as View).requests.length > 0);
				return index < 0 ? undefined : trace.map((o, i) => (i === index ? { checkpoint: "bridge", value: { ...(o.value as View), requests: (o.value as View).requests.map((r) => ({ ...r, session: "s9" as Session })) } } : o));
			},
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "no-listener-after-dispose",
	law: {
		statement:
			"For every interleaving: the bridge's listeners on the ready and diagnostic channels exist exactly from a start to a dispose — a stopped bridge keeps them, an off bridge that never started has none — and a request's reply listener stays on its channel exactly until the request settles, by its answer or by its handshake timeout.",
		authority:
			"CHANGELOG Unreleased (`session_shutdown` 时销毁 pi-subagents 展示桥的事件监听；同一 runtime 内的 disable/enable 仍只 stop); test/subagent-presentation.test.ts: 'bridge: forwards upstream draw-failure diagnostics' (a disposed bridge has no listener left).",
		limits: "Listeners are counted per channel for the bus the bridge was built on; a bus shared with other subscribers is outside these histories.",
	},
	...shared,
	owns: ["extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.constructor", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.start", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.stop", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.dispose", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.probe", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.register", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.subscribe", "extensions/lib/subagent-presentation.ts#registerSubagentPresentation"],
	check: (_plan, obs, expected) => compare(obs, expected, "no-listener-after-dispose") ?? pass,
	calibrations: [
		{
			name: "a ready listener survives the dispose",
			law: "no-listener-after-dispose",
			history: { constructed: "started again after a dispose" },
			// The history ends start, dispose, start, ready, answer: the dispose is the fourth step from the end.
			corrupt: (trace) => {
				const steps = trace.filter((o) => o.checkpoint === "bridge");
				const index = steps.length - 4;
				return index < 0 ? undefined : trace.map((o, i) => (o.checkpoint === "bridge" && trace.slice(0, i).filter((x) => x.checkpoint === "bridge").length === index ? { checkpoint: "bridge", value: { ...(o.value as View), listeners: { ...(o.value as View).listeners, ready: 1 } } } : o));
			},
			driver,
		},
		{
			name: "a reply listener survives its answer",
			law: "no-listener-after-dispose",
			history: { constructed: "superseded request" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, listeners: { ...v.listeners, reply: 1 } })),
			driver,
		},
	],
});

oracleProperty<History, Expected>({
	id: "no-throw",
	law: {
		statement: "For every interleaving: no bridge call and no host event makes the bridge throw into its caller, whatever the host does from a registration's disposal.",
		authority: "test/subagent-presentation.test.ts: 'bridge: stop before activation is a no-op; double stop stays clean', 'bridge: session race settles back to registering and recovers on the next ready'; AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 1.",
		limits: "Judged on the calls the histories make; a throw from the event bus itself is outside them.",
	},
	...shared,
	owns: ["extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.constructor", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.start", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.stop", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.dispose", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.probe", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.register", "extensions/lib/subagent-presentation.ts#SubagentPresentationBridge.subscribe", "extensions/lib/subagent-presentation.ts#registerSubagentPresentation"],
	check: (_plan, obs, expected) => compare(obs, expected, "no-throw") ?? pass,
	calibrations: [
		{
			name: "a throw reaches the caller",
			law: "no-throw",
			history: { constructed: "the host's dispose throws" },
			corrupt: (trace) => last(trace, (v) => ({ ...v, error: "host: dispose failed" })),
			driver,
		},
	],
});
