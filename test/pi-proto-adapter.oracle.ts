/*
This oracle owns the lifecycle promise of `PrototypeMethodAdapter`, the one way this
package patches a method on a prototype that pi owns. The promise is owed on the
prototype after every `apply` and `restore`, and on every call through the patched
method. It owns `extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.apply` and
`extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.restore`.

```ts
proto.updateDisplay = piOriginal
adapterA.apply(getterA); host.updateDisplay()        // → body A runs once, painted with getterA
adapterB.apply(getterB); host.updateDisplay()        // → body A runs once, painted with getterB (the hand-off)
host.shape = "other"; host.updateDisplay()           // → piOriginal runs once, nothing is painted
adapterB.restore(); proto.updateDisplay              // → still A's wrapper (B never owned the method)
adapterA.restore(); proto.updateDisplay              // → piOriginal, and no marker is left
adapterA.restore() on a prototype without the method  // → no property left at all
```

Why does a second adapter not install? jiti loads the same module twice in one
process (`moduleCache: false`), so two adapters can exist for one prototype and
marker. The first one to `apply` installs the wrapper and becomes its installer;
the next one only hands its colour getter over the marker, so one wrapper runs,
painted with the latest getter. A `restore` by anyone else leaves the wrapper in
place. That is the reload shape: the old runtime restores, the new one applies.

The wrapper degrades rather than throws. A call on a host of the wrong shape,
or a body that throws, runs the function that was on the prototype before the
install, exactly once, with the same arguments; a body that itself calls that
function (the wrapper-style bodies) may do so freely, and the adapter adds
nothing. The colour getter is read on every call, so a later `apply` shows on the
next frame. A third party may replace the method after the install; the adapter's
`restore` then leaves the later owner's method alone.

The histories are sequences of `apply`, `restore`, `takeover` (a third party
replaces the method) and `call` over three adapters on one prototype and marker.
A call names the host's shape and what the body does with it: how many times it
calls the saved function and whether it then throws. An `apply` may hand over a
getter that paints nothing (`null`). The driver builds a class whose method
records who ran, applies the plan to real adapters, and observes after every step
which function the prototype holds and whether the marker is there, and after
every call the ordered record of who ran, the painted text, and whether anything
escaped the call. The model is a transition table over the same steps: it tracks
the installer, the function the wrapper falls back to, the latest getter and the
marker. The check compares the prototype's view under the law `prototype-state`,
the record of a call under `exactly-once`, and the painted text under
`latest-getter`, at every checkpoint.

Limits: after a later owner took the method and the installer restored, the
marker stays on the prototype, and a later `apply` then hands its getter over
instead of installing, so nothing of that adapter runs while the later owner
holds the method. The authority covers only the restore ("leave the taker in
place"); what a later `apply` should do there is an open question, so the marker
and the method are not judged after that point. The saved function never throws
(it is pi's own method). A call made while the prototype holds no wrapper runs
whichever function it holds, once; with no method there is nothing to call. Adapters number three, a body calls the saved
function at most twice, and a history has at most nine steps: an adapter 3, a
third call or a tenth step is outside the grammar, and the arbitraries cannot
produce them.
*/

import { differs, oracleProperty, pass, violation, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import fc from "fast-check";
import { PrototypeMethodAdapter } from "../extensions/lib/pi-proto-adapter.ts";

type AdapterId = 0 | 1 | 2;
type MethodView = "absent" | "original" | "wrapper" | "later-owner";
type Saved = "absent" | "original" | "later-owner";

interface ApplyOp {
	op: "apply";
	adapter: AdapterId;
	nullGetter: boolean;
}

interface RestoreOp {
	op: "restore";
	adapter: AdapterId;
}

interface TakeoverOp {
	op: "takeover";
}

interface CallOp {
	op: "call";
	shape: "expected" | "other";
	body: { callsSaved: number; throws: boolean };
}

type Op = ApplyOp | RestoreOp | TakeoverOp | CallOp;

interface History {
	/** Whether the prototype has the method at all: without it the wrapper has nothing to fall back to. */
	methodExists: boolean;
	ops: ReadonlyArray<Op>;
}

interface Getter {
	adapter: AdapterId;
	seq: number;
	null: boolean;
}

interface Step {
	op: Op;
	/** Which getter the step hands over, counted per adapter; an apply only. */
	getter?: Getter;
}

interface Plan {
	methodExists: boolean;
	steps: ReadonlyArray<Step>;
}

interface PrototypeView {
	method: MethodView;
	/** Whether the prototype has the property at all (a restore over no original deletes it). */
	present: boolean;
	/** `undefined` where the law leaves the marker open. */
	marker: boolean | undefined;
}

interface CallView {
	log: string[];
	painted: string | null;
	escaped: boolean;
}

interface ExpectedStep {
	proto: PrototypeView;
	call: CallView | null;
}

interface Expected {
	steps: ExpectedStep[];
	states: string[];
}

const ADAPTERS: ReadonlyArray<AdapterId> = [0, 1, 2];
const MARKER = "__ccOracleMarker";

// Histories -----------------------------------------------------------------------------------------

const adapterArb: fc.Arbitrary<AdapterId> = fc.constantFrom<AdapterId>(0, 1, 2);
const opArb: fc.Arbitrary<Op> = fc.oneof(
	fc.record({ op: fc.constant("apply" as const), adapter: adapterArb, nullGetter: fc.boolean() }),
	fc.record({ op: fc.constant("restore" as const), adapter: adapterArb }),
	fc.record({ op: fc.constant("takeover" as const) }),
	fc.record({ op: fc.constant("call" as const), shape: fc.constantFrom("expected" as const, "other" as const), body: fc.record({ callsSaved: fc.nat({ max: 2 }), throws: fc.boolean() }) }),
);
const historyArb: fc.Arbitrary<History> = fc.record({ methodExists: fc.boolean(), ops: fc.array(opArb, { maxLength: 9 }) });

const apply = (adapter: AdapterId, nullGetter = false): ApplyOp => ({ op: "apply", adapter, nullGetter });
const restore = (adapter: AdapterId): RestoreOp => ({ op: "restore", adapter });
const call = (shape: "expected" | "other", body: CallOp["body"] = { callsSaved: 0, throws: false }): CallOp => ({ op: "call", shape, body });

// A constructed history is the generated one, cut short, plus the steps that enter its
// states. The prefix keeps no takeover: after a takeover of an installed wrapper the
// marker outlives every restore, and from there no apply installs again (see the limits),
// which no appended step can undo. Where the appended steps need a prototype without a
// wrapper, every adapter restores first.
const prefix = (g: History, max: number): ReadonlyArray<Op> => g.ops.filter((op) => op.op !== "takeover").slice(0, max);
const allRestore: ReadonlyArray<Op> = [restore(0), restore(1), restore(2)];

const constructedHistories: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{
		name: "installed",
		enters: ["installed"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 6), apply(0)] }),
	},
	{
		name: "nothing to fall back to",
		enters: ["installed", "no-original"],
		build: (): History => ({ methodExists: false, ops: [restore(0), restore(1), restore(2), apply(1), call("other", { callsSaved: 1, throws: true })] }),
	},
	{
		name: "hand-off then call",
		enters: ["installed", "hand-off"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 5), apply(0), apply(1), call("expected")] }),
	},
	{
		name: "null getter",
		enters: ["installed", "null-getter"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 6), apply(2, true), call("expected")] }),
	},
	{
		name: "wrong shape",
		enters: ["installed", "mismatch-degrade"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 6), apply(0), call("other", { callsSaved: 2, throws: true })] }),
	},
	{
		name: "body throws",
		enters: ["installed", "throw-degrade"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 6), apply(1), call("expected", { callsSaved: 1, throws: true })] }),
	},
	{
		name: "later owner",
		enters: ["installed", "later-owner"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 5), apply(0), { op: "takeover" }, restore(0)] }),
	},
	{
		name: "install over a later owner",
		enters: ["wrapper-over-later-owner", "mismatch-degrade", "restored"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 1), ...allRestore, { op: "takeover" }, apply(0), call("other"), restore(0)] }),
	},
	{
		name: "restored by a non-owner then the installer",
		enters: ["installed", "hand-off", "restored"],
		build: (g: History): History => ({ methodExists: g.methodExists, ops: [...prefix(g, 1), ...allRestore, apply(0), apply(1), restore(1), restore(0), call("expected")] }),
	},
];

const states: ReadonlyArray<string> = ["installed", "no-original", "hand-off", "null-getter", "mismatch-degrade", "throw-degrade", "later-owner", "wrapper-over-later-owner", "restored"];

// The reload shape from test/pi-proto-adapter.test.ts, as one fixed history.
const fixedHistories: NonNullable<GeneratedHistories<History>["fixed"]> = [
	{
		name: "reload shape",
		history: { methodExists: true, ops: [apply(0), apply(1), call("expected"), restore(1), call("expected"), restore(0), call("expected")] },
	},
];

const histories: GeneratedHistories<History> = { arbitrary: historyArb, runs: 200, fixedSeeds: [1, 2], constructed: constructedHistories, fixed: fixedHistories, states };

// Plan and model ------------------------------------------------------------------------------------

const resolve = (h: History): Plan => {
	const seen: Record<AdapterId, number> = { 0: 0, 1: 0, 2: 0 };
	return {
		methodExists: h.methodExists,
		steps: h.ops.map((op): Step => {
			if (op.op !== "apply") return { op };
			const seq = seen[op.adapter]++;
			return { op, getter: { adapter: op.adapter, seq, null: op.nullGetter } };
		}),
	};
};

const paintOf = (getter: Getter): string => (getter.null ? "x" : `${getter.adapter}:${getter.seq}:x`);
const savedFn = (saved: Saved): string[] => (saved === "absent" ? [] : [saved === "original" ? "original" : "later-owner"]);

// The transition table. `method` is what the prototype holds, `installer` the adapter whose
// wrapper that is, `saved` the function the wrapper falls back to (the one it displaced),
// `getter` the latest handed over. `markerOpen` is the stretch after a restore while a
// later owner held the method: the authority says nothing about the marker from there on.
interface ModelState {
	method: MethodView;
	installer: AdapterId | null;
	saved: Saved;
	getter: Getter | null;
	marker: boolean;
	markerOpen: boolean;
}

const initialWith = (methodExists: boolean): ModelState => ({ method: methodExists ? "original" : "absent", installer: null, saved: "absent", getter: null, marker: false, markerOpen: false });

const view = (state: ModelState): PrototypeView => ({ method: state.method, present: state.method !== "absent", marker: state.markerOpen ? undefined : state.marker });

const step = (state: ModelState, s: Step, reached: Set<string>): { state: ModelState; expected: ExpectedStep } => {
	const op = s.op;
	if (op.op === "apply") {
		const getter = s.getter!;
		if (state.marker) {
			// The marker says a wrapper of this kind is installed: hand the getter over.
			reached.add(state.installer === getter.adapter ? "installed" : "hand-off");
			if (getter.null) reached.add("null-getter");
			const after = { ...state, getter };
			return { state: after, expected: { proto: view(after), call: null } };
		}
		// Nothing of this kind is installed: the wrapper goes over whatever the prototype holds.
		reached.add("installed");
		if (state.method === "later-owner") reached.add("wrapper-over-later-owner");
		if (state.method === "absent") reached.add("no-original");
		if (getter.null) reached.add("null-getter");
		const installed: ModelState = { method: "wrapper", installer: getter.adapter, saved: state.method as Saved, getter, marker: true, markerOpen: false };
		return { state: installed, expected: { proto: view(installed), call: null } };
	}
	if (op.op === "restore") {
		if (state.method === "wrapper" && state.installer === op.adapter) {
			// The installer takes its wrapper back; what it displaced returns.
			reached.add("restored");
			const back: ModelState = { method: state.saved, installer: null, saved: "absent", getter: null, marker: false, markerOpen: false };
			return { state: back, expected: { proto: view(back), call: null } };
		}
		const after: ModelState = state.method === "wrapper" ? state : { ...state, markerOpen: true };
		return { state: after, expected: { proto: view(after), call: null } };
	}
	if (op.op === "takeover") {
		if (state.method === "wrapper") reached.add("later-owner");
		const taken: ModelState = { ...state, method: "later-owner" };
		return { state: taken, expected: { proto: view(taken), call: null } };
	}
	if (state.method === "absent") {
		// There is nothing to call: the caller would not find a method.
		return { state, expected: { proto: view(state), call: null } };
	}
	if (state.method !== "wrapper") {
		return { state, expected: { proto: view(state), call: { log: [state.method], painted: null, escaped: false } } };
	}
	// The body runs the saved function as often as it asks; the adapter's own fallback runs it once
	// more on a wrong-shaped host or a throw — and not at all when there was none.
	const saved = savedFn(state.saved);
	const byBody = Array.from({ length: op.body.callsSaved }, () => saved).flat();
	if (op.shape === "other") {
		reached.add("mismatch-degrade");
		return { state, expected: { proto: view(state), call: { log: saved, painted: null, escaped: false } } };
	}
	if (op.body.throws) reached.add("throw-degrade");
	const log = [`body:${state.installer}`, ...byBody, ...(op.body.throws ? saved : [])];
	return { state, expected: { proto: view(state), call: { log, painted: op.body.throws ? null : paintOf(state.getter!), escaped: false } } };
};

// Why this predicts the promise: the wrapper exists only between an install and the
// installer's restore; while it exists exactly one body answers a matching host and the
// adapter's own fallback runs the displaced function once, on a mismatch or a throw; the
// paint comes from the last getter handed over, read at call time.
const model = (plan: Plan): Expected => {
	let state = initialWith(plan.methodExists);
	const reached = new Set<string>();
	const steps = plan.steps.map((s) => {
		const next = step(state, s, reached);
		state = next.state;
		return next.expected;
	});
	return { steps, states: [...reached] };
};

// Driver --------------------------------------------------------------------------------------------

const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void): void => {
	class HostClass {
		log: string[] = [];
		painted: string | null = null;
		shape: "expected" | "other" = "expected";
		body: CallOp["body"] = { callsSaved: 0, throws: false };
	}
	const proto = HostClass.prototype as unknown as Record<string, unknown>;
	if (plan.methodExists) {
		proto.updateDisplay = function (this: HostClass, ..._args: unknown[]): void {
			this.log.push("original");
		};
	}
	const originalMethod = proto.updateDisplay;
	const laterOwner = function (this: HostClass): void {
		this.log.push("later-owner");
	};
	const viewOf = (): PrototypeView => {
		const method = proto.updateDisplay;
		return { method: method === undefined ? "absent" : method === originalMethod ? "original" : method === laterOwner ? "later-owner" : "wrapper", present: "updateDisplay" in proto, marker: typeof proto[MARKER] === "function" };
	};
	const adapters = ADAPTERS.map(
		(id) =>
			new PrototypeMethodAdapter({
				proto: HostClass.prototype,
				method: "updateDisplay",
				marker: MARKER,
				hostMatches: (host) => (host as { shape?: unknown }).shape === "expected",
				body: (host, fg, saved, args) => {
					const h = host as unknown as HostClass;
					h.log.push(`body:${id}`);
					const fn = saved as ((this: HostClass, ...a: unknown[]) => void) | undefined;
					for (let i = 0; i < h.body.callsSaved; i++) fn?.apply(h, [...args]);
					if (h.body.throws) throw new Error("body threw");
					h.painted = fg("accent", "x");
				},
			}),
	);
	try {
		for (const s of plan.steps) {
			const op = s.op;
			if (op.op === "apply") {
				const g = s.getter!;
				adapters[op.adapter]!.apply(() => (g.null ? null : (_color, text) => `${g.adapter}:${g.seq}:${text}`));
			} else if (op.op === "restore") {
				adapters[op.adapter]!.restore();
			} else if (op.op === "takeover") {
				proto.updateDisplay = laterOwner;
			} else {
				// With no method on the prototype there is nothing a caller could call.
				if (typeof proto.updateDisplay === "function") {
					const host = new HostClass();
					host.shape = op.shape;
					host.body = op.body;
					let escaped = false;
					try {
						(proto.updateDisplay as (this: HostClass, ...args: unknown[]) => void).call(host, "arg");
					} catch {
						escaped = true;
					}
					observe("call", { log: host.log, painted: host.painted, escaped } satisfies CallView);
				}
			}
			observe("proto", viewOf());
		}
	} finally {
		for (const adapter of adapters) adapter.restore();
	}
};

// Check ---------------------------------------------------------------------------------------------

type Law = "prototype-state" | "exactly-once" | "latest-getter";

const viewAt = (obs: ReadonlyArray<Observation>, kind: "proto" | "call"): unknown[] => obs.filter((o) => o.checkpoint === kind).map((o) => o.value);

// The last observation of a kind, replaced: a wrong answer bound to one history.
const withLast = (trace: ReadonlyArray<Observation>, kind: "proto" | "call", replace: (value: unknown) => unknown): ReadonlyArray<Observation> | undefined => {
	let last = -1;
	for (const [i, o] of trace.entries()) if (o.checkpoint === kind) last = i;
	if (last < 0) return undefined;
	return trace.map((o, i) => (i === last ? { checkpoint: kind, value: replace(o.value) } : o));
};

// Where the law leaves the marker open, both sides drop it before the comparison.
const judged = (view: unknown, open: boolean): unknown => {
	const v = view as PrototypeView | undefined;
	if (v === undefined || typeof v !== "object") return view;
	return open ? { method: v.method, present: v.present, marker: undefined } : { method: v.method, present: v.present, marker: v.marker };
};

const compare = (obs: ReadonlyArray<Observation>, expected: Expected, law: Law): ReturnType<typeof differs> => {
	const protos = viewAt(obs, "proto");
	const calls = viewAt(obs, "call");
	let callIndex = 0;
	for (const [i, step] of expected.steps.entries()) {
		if (law === "prototype-state") {
			const open = step.proto.marker === undefined;
			const verdict = differs(`proto[${i}]`, law, judged(protos[i], open), judged(step.proto, open), `the prototype after step ${i}`);
			if (verdict) return verdict;
		}
		if (step.call === null) continue;
		const actual = calls[callIndex] as CallView | undefined;
		const at = callIndex++;
		if (law === "exactly-once") {
			const verdict = differs(`call[${at}]`, law, { log: actual?.log, escaped: actual?.escaped }, { log: step.call.log, escaped: step.call.escaped }, `who ran on call ${at}`);
			if (verdict) return verdict;
		}
		if (law === "latest-getter") {
			const verdict = differs(`call[${at}]`, law, actual?.painted, step.call.painted, `the paint on call ${at}`);
			if (verdict) return verdict;
		}
	}
	return undefined;
};

const shared = {
	histories,
	resolve,
	model,
	driver,
	reached: (_plan: Plan, _trace: ReadonlyArray<Observation>, expected: Expected): Iterable<string> => expected.states,
} as const;

oracleProperty<History, Expected, Plan>({
	id: "prototype-state",
	law: {
		statement:
			"For every sequence of applies, restores, takeovers and calls on one prototype and marker by up to three adapters: while the wrapper is installed the prototype holds it and the marker; after the installer restores it the prototype holds the function the install displaced (pi's own method, or a later owner's) and no marker; a restore by any other adapter, and a restore while a later owner holds the method, leave the method exactly as it is.",
		authority:
			"test/pi-proto-adapter.test.ts: 'apply replaces the method; restore withdraws it', 'a second instance (reload shape) refreshes the first instance's getter via the marker' (the second instance does not own the method: its restore is a no-op), 'restore after another extension took over leaves the taker in place'; AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 4「prototype patch 必须幂等（jiti moduleCache: false 下同一个类可能有多个模块实例）」.",
		limits:
			"After a later owner took the method and the installer restored, the marker stays and a later apply hands its getter over instead of installing; the authority does not say what should happen then, so the marker is not judged from that point on, nor is the method of an adapter applied after it. The marker is judged only as present or absent.",
	},
	...shared,
	owns: ["extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.apply", "extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.restore"],
	check: (_plan, obs, expected) =>
		compare(obs, expected, "prototype-state")
		?? (viewAt(obs, "proto").length === expected.steps.length ? pass : violation("proto", "the driver did not report the prototype after every step", "prototype-state")),
	calibrations: [
		{
			name: "the wrapper outlives the installer's restore",
			law: "prototype-state",
			history: { constructed: "restored by a non-owner then the installer" },
			corrupt: (trace) => withLast(trace, "proto", () => ({ method: "wrapper", marker: true })),
			driver,
		},
		{
			name: "a restore strips the later owner's method",
			law: "prototype-state",
			history: { constructed: "later owner" },
			corrupt: (trace) => withLast(trace, "proto", () => ({ method: "original", marker: false })),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "exactly-once",
	law: {
		statement:
			"For every call on a host while an adapter's wrapper is the prototype's method: when the host has the shape the adapter matches, the body runs exactly once and the adapter adds no call of the displaced function of its own (that function runs exactly as many times as the body runs it); when the host has another shape, or the body throws, the displaced function runs exactly once more than the body ran it, and nothing escapes the call.",
		authority:
			"test/pi-proto-adapter.test.ts: 'host shape mismatch degrades to the saved original', 'body exceptions never escape — the original renders instead', 'wrapper-style bodies run the saved original first', 'body throw degrades with the ORIGINAL arguments replayed (DEC-N4)'; AGENTS.md › 会让 pi 崩溃或行为回退的约束 › 1「render() / updateDisplay() 里绝不抛异常」.",
		limits: "The displaced function is pi's own method and never throws here; what escapes when it throws is not judged.",
	},
	...shared,
	owns: ["extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.apply", "extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.restore"],
	check: (_plan, obs, expected) => compare(obs, expected, "exactly-once") ?? pass,
	calibrations: [
		{
			name: "a second fallback run on a wrong-shaped host",
			law: "exactly-once",
			history: { constructed: "wrong shape" },
			corrupt: (trace) => withLast(trace, "call", (c) => { const view = c as CallView; return { ...view, log: [...view.log, view.log.at(-1)!] }; }),
			driver,
		},
		{
			name: "a body throw escapes the call",
			law: "exactly-once",
			history: { constructed: "body throws" },
			corrupt: (trace) => withLast(trace, "call", (c) => ({ ...(c as CallView), escaped: true })),
			driver,
		},
	],
});

oracleProperty<History, Expected, Plan>({
	id: "latest-getter",
	law: {
		statement:
			"For every call on a host of the matched shape while an adapter's wrapper is the prototype's method and the body does not throw, the text the body paints with is painted by the getter of the latest apply on that prototype and marker, whichever adapter made it; a getter that paints nothing leaves the text unpainted.",
		authority:
			"test/pi-proto-adapter.test.ts: 'repeated apply refreshes the live getter — marker never freezes a closure', 'a second instance (reload shape) refreshes the first instance's getter via the marker', 'null getter renders unstyled text, never throws'.",
		limits: "Judged on one painted string per call; the getter's colour name is not judged.",
	},
	...shared,
	owns: ["extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.apply", "extensions/lib/pi-proto-adapter.ts#PrototypeMethodAdapter.restore"],
	check: (_plan, obs, expected) => compare(obs, expected, "latest-getter") ?? pass,
	calibrations: [
		{
			name: "the first adapter's getter survives a hand-off",
			law: "latest-getter",
			history: { constructed: "hand-off then call" },
			corrupt: (trace) => withLast(trace, "call", (c) => ({ ...(c as CallView), painted: "0:0:x" })),
			driver,
		},
		{
			name: "a null getter paints",
			law: "latest-getter",
			history: { constructed: "null getter" },
			corrupt: (trace) => withLast(trace, "call", (c) => ({ ...(c as CallView), painted: "2:0:x" })),
			driver,
		},
	],
});
