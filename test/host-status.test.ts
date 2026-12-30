/** host-status: the one render-time read of volatile host state (effort, usage, pm, bg shells, core footer). */
import test from "node:test";
import assert from "node:assert/strict";

import {
	PM_MODE_ENV,
	readHostState,
	readPmStatus,
	readEffortLevel,
	runningBgShells,
	selectDisplayUsage,
	type HostStateInput,
} from "../extensions/lib/host-status.ts";
import type { UsageSnapshot } from "../extensions/lib/status-snapshot.ts";
import { CORE_SNAPSHOT_KEY, readCoreLoop, type CoreUsageLike } from "../extensions/lib/core-bus.ts";

test("readEffortLevel: returns the level, tolerates a missing API and a throwing host", () => {
	assert.equal(readEffortLevel({ getThinkingLevel: () => "high" }), "high");
	assert.equal(readEffortLevel({}), undefined, "host without the API");
	assert.equal(readEffortLevel({ getThinkingLevel: () => undefined }), undefined, "host hides the level");
	assert.equal(
		readEffortLevel({
			getThinkingLevel() {
				throw new Error("stale host");
			},
		}),
		undefined,
		"throwing host must not propagate (render-stack safety)",
	);
});

// ---- pm channel (moved from pm-capability.test.ts) -----

const cap = (over: Record<string, unknown> = {}) => ({
	version: 1,
	active: true,
	mode: "auto",
	workingStats: "↑1.2k · ↓300",
	...over,
});

test("versioned capability wins; workingStats used verbatim", () => {
	const store: Record<string, unknown> = {
		__piPermissionModes: cap(),
		__pmWorkingStats: "(legacy)",
	};
	assert.deepEqual(readPmStatus(store), { workingStats: "↑1.2k · ↓300", mode: "auto" });
});

test("DC1: mode meta from the projection is passed through (single source)", () => {
	const meta = {
		ask: { icon: "●", label: "Ask", role: "muted" },
		bypass: { icon: "⚡", label: "Bypass", role: "error" },
	};
	const store: Record<string, unknown> = {
		__piPermissionModes: cap({ meta }),
	};
	const status = readPmStatus(store);
	assert.equal(status.meta, meta); // by reference — frozen snapshot reuse
	assert.equal(status.meta?.bypass?.icon, "⚡");
});

test("DC1: absent meta keeps the historical two-field shape", () => {
	const store: Record<string, unknown> = { __piPermissionModes: cap() };
	const status = readPmStatus(store);
	assert.deepEqual(Object.keys(status).sort(), ["mode", "workingStats"]);
});

test("a versioned source is the truth: empty stats stay empty next to a stale legacy alias", () => {
	// core writes the alias next to the versioned value and never clears it, so after a run it
	// still holds the previous run's stats while the versioned source says none.
	const capability: Record<string, unknown> = {
		__piPermissionModes: cap({ workingStats: null }),
		__pmWorkingStats: "(esc to interrupt · 3 tool uses)",
	};
	assert.deepEqual(readPmStatus(capability), { workingStats: "", mode: "auto" });
	const snapshot: Record<string, unknown> = {
		__piClaudeCodeCore: { version: 1, modes: { mode: "auto", workingStats: null } },
		__pmWorkingStats: "(esc to interrupt · 3 tool uses)",
	};
	assert.deepEqual(readPmStatus(snapshot), { workingStats: "", mode: "auto" });
});

test("unversioned capability is ignored — pure legacy path", () => {
	process.env[PM_MODE_ENV] = "plan";
	try {
		const store: Record<string, unknown> = {
			__piPermissionModes: { active: true }, // no version
			__pmWorkingStats: "(↑1)",
		};
		assert.deepEqual(readPmStatus(store), { workingStats: "↑1", mode: "plan" });
	} finally {
		delete process.env[PM_MODE_ENV];
	}
});

test("no channel at all yields empty status", () => {
	assert.deepEqual(readPmStatus({}), { workingStats: "", mode: "" });
});

// ---- bg shells (moved from bg-tasks-capability.test.ts) -----

// Same well-known key the capability reads; owned by core's bg-shell
// module — we only plant/remove it for the probe window.
const REGISTRY_KEY = Symbol.for("cc-core.bg-shell.registry");
const globals = globalThis as unknown as Record<symbol, unknown>;

const withRegistry = (holder: unknown, run: () => void): void => {
	const saved = globals[REGISTRY_KEY];
	globals[REGISTRY_KEY] = holder;
	try {
		run();
	} finally {
		if (saved === undefined) delete globals[REGISTRY_KEY];
		else globals[REGISTRY_KEY] = saved;
	}
};

test("runningBgShells hit: counts only running tasks in a live registry", () => {
	withRegistry(
		{
			tasks: new Map([
				["bg-1", { state: "running" }],
				["bg-2", { state: "running" }],
				["bg-3", { state: "exited" }],
				["bg-4", { state: "killed" }],
				["bg-5", {}], // task never set a state — not running
				["bg-6", null], // defensive: skip non-objects entirely
			]),
		},
		() => {
			assert.equal(runningBgShells(), 2);
		},
	);
});

test("runningBgShells miss: absent registry, non-object holder, non-Map tasks → 0", () => {
	assert.equal(runningBgShells(), 0, "no core loaded — the common case");
	withRegistry(undefined, () => assert.equal(runningBgShells(), 0));
	withRegistry("not-a-registry", () => assert.equal(runningBgShells(), 0, "holder must be an object"));
	withRegistry(42, () => assert.equal(runningBgShells(), 0));
	// A plain object / array is NOT the registry contract (Map identity).
	withRegistry({ tasks: { "bg-1": { state: "running" } } }, () => assert.equal(runningBgShells(), 0));
	withRegistry({ tasks: [{ state: "running" }] }, () => assert.equal(runningBgShells(), 0));
	withRegistry({}, () => assert.equal(runningBgShells(), 0, "tasks channel absent"));
});

// ---- readHostState: composition + guards -----

const baseInput = (over: Partial<HostStateInput> = {}): HostStateInput => {
	const tracker: UsageSnapshot = { used: 1_000, cost: 0.1, lastInput: 1_000, lastOutput: 10, totalInput: 2_000, totalOutput: 20 };
	return { pi: { getThinkingLevel: () => "high" }, tracker, hostContextWindow: 200_000, coreFooter: () => ["core footer row"], store: {}, ...over };
};

test("readHostState: composes every reader and keeps the core usage object by reference", () => {
	const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0, ctxPercent: 3, ctxTokens: 6_000, contextWindow: 200_000 };
	const store = { [CORE_SNAPSHOT_KEY]: { version: 2, onChange: () => () => {}, modes: { usage, mode: "plan", workingStats: "↑1k" } } };
	const state = readHostState(baseInput({ store }));
	assert.equal(state.effort, "high");
	assert.equal(state.usageCore, usage, "raw reference for identity-based change detection");
	assert.equal(state.usage.usedPercent, 3);
	assert.deepEqual({ stats: state.pm.workingStats, mode: state.pm.mode }, { stats: "↑1k", mode: "plan" });
	assert.equal(typeof state.bgShells, "number");
	assert.deepEqual(state.coreFooter, ["core footer row"]);
});

test("readHostState is a pure read: it never subscribes and never writes", () => {
	const calls: string[] = [];
	const spy = (name: string) => () => {
		calls.push(name);
		return () => {};
	};
	const store = {
		[CORE_SNAPSHOT_KEY]: { version: 2, onChange: spy("onChange"), modes: { usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } } },
	};
	const pi = { getThinkingLevel: () => "high", events: { on: spy("events.on") }, appendEntry: spy("appendEntry") };
	const input = { ...baseInput({ store }), pi };
	const before = JSON.stringify(store);
	readHostState(input);
	assert.deepEqual(calls, [], "no subscription, no write, no append");
	assert.equal(JSON.stringify(store), before, "store untouched");
});

test("readHostState: an empty resolved pm mode falls back to the inherited-mode env var on every tier", () => {
	const saved = process.env[PM_MODE_ENV];
	process.env[PM_MODE_ENV] = "auto";
	try {
		const snapTier = readHostState(baseInput({ store: { [CORE_SNAPSHOT_KEY]: { version: 2, onChange: () => () => {}, modes: { usage: null, mode: "" } } } }));
		assert.equal(snapTier.pm.mode, "auto", "snapshot tier with an empty mode");
		const legacyTier = readHostState(baseInput({ store: {} }));
		assert.equal(legacyTier.pm.mode, "auto", "legacy tier (readPmStatus already applied it; no double application)");
		const explicit = readHostState(baseInput({ store: { [CORE_SNAPSHOT_KEY]: { version: 2, onChange: () => () => {}, modes: { usage: null, mode: "plan" } } } }));
		assert.equal(explicit.pm.mode, "plan", "a published mode wins over env");
	} finally {
		if (saved === undefined) delete process.env[PM_MODE_ENV];
		else process.env[PM_MODE_ENV] = saved;
	}
});

test("readHostState: a throwing footer reader and a throwing host degrade, never throw", () => {
	const state = readHostState(baseInput({ coreFooter: () => { throw new Error("boom"); }, pi: { getThinkingLevel: () => { throw new Error("boom"); } } }));
	assert.deepEqual(state.coreFooter, []);
	assert.equal(state.effort, undefined);
	assert.equal(state.usageCore, null);
});

// ---------------------------------------------------------------------------
// P1-2 step 2 (U2): the ONE display-usage selection — core-preferred per
// field, tracker fallback, true zeros kept, single clamped pct source.


const tracker = (over: Partial<UsageSnapshot> = {}): UsageSnapshot => ({
	used: 50_000, cost: 0.25, lastInput: 40_000, lastOutput: 900, totalInput: 60_000, totalOutput: 1_200, ...over,
});

const coreUsage = (over: Partial<CoreUsageLike> = {}): CoreUsageLike => ({
	input: 1_200_000, output: 30_000, cacheRead: 500_000, cacheWrite: 0, cost: 1.5, ...over,
});

test("U2: core channel wins per-field; pct clamped+rounded once; totals follow the selected source", () => {
	const d = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxTokens: 150_000, ctxPercent: 12.6, contextWindow: 1_000_000, tps: 45.4 }), hostContextWindow: 200_000 });
	assert.equal(d.cost, 1.5);
	assert.equal(d.usedPercent, 13);
	assert.equal(d.usedTokens, 150_000);
	assert.equal(d.contextWindow, 1_000_000);
	assert.deepEqual(d.totalInput, 1_200_000);
	assert.equal(d.totalOutput, 30_000);
	assert.deepEqual(d.structured, { input: 1_200_000, output: 30_000, cacheRead: 500_000, tps: 45.4 });
});

test("U2: true zeros are data, not missing — cost 0 and ctxPercent 0 stay selected", () => {
	const d = selectDisplayUsage({ tracker: tracker({ cost: 9 }), core: coreUsage({ cost: 0, ctxPercent: 0, ctxTokens: 0, contextWindow: 1_000_000 }), hostContextWindow: 200_000 });
	assert.equal(d.cost, 0, "core cost 0 beats tracker 9");
	assert.equal(d.usedPercent, 0, "0% is valid");
	assert.equal(d.usedTokens, 0);
	assert.equal(d.structured!.input, 1_200_000);
});

test("U2: pct derives from ctxTokens/contextWindow when ctxPercent is absent", () => {
	const d = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxTokens: 250_000, contextWindow: 1_000_000 }), hostContextWindow: 200_000 });
	assert.equal(d.usedPercent, 25);
	// Over-100 inputs clamp.
	const clamped = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxPercent: 250 }), hostContextWindow: 200_000 });
	assert.equal(clamped.usedPercent, 100);
});

test("U2: missing/invalid channel → tracker wholesale; window falls back to host", () => {
	const missing = selectDisplayUsage({ tracker: tracker(), core: null, hostContextWindow: 200_000 });
	assert.equal(missing.cost, 0.25);
	assert.equal(missing.usedPercent, 25);
	assert.equal(missing.usedTokens, 50_000);
	assert.equal(missing.contextWindow, 200_000);
	assert.equal(missing.totalInput, 60_000);
	assert.equal(missing.structured, null, "no structured left side → old string path");
	// ctxPercent present but no tokens → pct without a paren basis.
	const noTokens = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxPercent: 40, contextWindow: 1_000_000 }), hostContextWindow: 200_000 });
	assert.equal(noTokens.usedPercent, 40);
	assert.equal(noTokens.usedTokens, null);
});

// ---- U-F1 (2026-10-08 follow-up): the ctx choice is ONE consistent result --
// pct/tokens/window must come from the SAME basis; a valid core window must
// not leak into the denominator of a tracker-based fallback group.

test("U-F1a: cumulative-only core channel (no ctx fields) → tracker pct AND host window together, core window never mixes in", () => {
	const d = selectDisplayUsage({
		tracker: tracker({ used: 50_000 }),
		core: coreUsage({ contextWindow: 1_000_000 }),
		hostContextWindow: 200_000,
	});
	assert.equal(d.usedPercent, 25, "tracker pct (50k/200k)");
	assert.equal(d.usedTokens, 50_000, "tracker tokens");
	assert.equal(d.contextWindow, 200_000, "window follows the SELECTED basis (host), not core");
	assert.equal(d.cost, 1.5, "cost stays core-preferred");
	assert.equal(d.totalInput, 1_200_000, "cumulative totals stay core");
	assert.equal(d.totalOutput, 30_000);
});

test("U-F1c: basis table — same/equal windows, percent-only, tokens-only, true zeros", () => {
	// Equal windows: either basis yields the same displayed window.
	const equal = selectDisplayUsage({ tracker: tracker({ used: 50_000 }), core: coreUsage({ contextWindow: 200_000 }), hostContextWindow: 200_000 });
	assert.equal(equal.contextWindow, 200_000);
	assert.equal(equal.usedPercent, 25);
	// Percent-only core: core pct + core tokens(null) + core window (host fallback).
	const pctOnly = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxPercent: 40 }), hostContextWindow: 200_000 });
	assert.equal(pctOnly.usedPercent, 40);
	assert.equal(pctOnly.usedTokens, null);
	assert.equal(pctOnly.contextWindow, 200_000, "no core window → host");
	const pctOnlyWin = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxPercent: 40, contextWindow: 1_000_000 }), hostContextWindow: 200_000 });
	assert.equal(pctOnlyWin.contextWindow, 1_000_000, "core window serves the core-pct basis");
	// Tokens-only core: derived pct + core window (host fallback when absent).
	const tokOnly = selectDisplayUsage({ tracker: tracker(), core: coreUsage({ ctxTokens: 250_000, contextWindow: 1_000_000 }), hostContextWindow: 200_000 });
	assert.equal(tokOnly.usedPercent, 25);
	assert.equal(tokOnly.usedTokens, 250_000);
	assert.equal(tokOnly.contextWindow, 1_000_000);
	// True zeros: ctxTokens 0 with a window is a REAL 0 basis (0%), not missing.
	const trueZero = selectDisplayUsage({ tracker: tracker({ used: 50_000 }), core: coreUsage({ ctxTokens: 0, contextWindow: 1_000_000 }), hostContextWindow: 200_000 });
	assert.equal(trueZero.usedPercent, 0, "true zero stays 0");
	assert.equal(trueZero.usedTokens, 0);
	assert.equal(trueZero.contextWindow, 1_000_000);
	// Channel cleared → wholesale tracker path (host window by definition).
	const cleared = selectDisplayUsage({ tracker: tracker({ used: 50_000 }), core: null, hostContextWindow: 200_000 });
	assert.deepEqual([cleared.usedPercent, cleared.usedTokens, cleared.contextWindow], [25, 50_000, 200_000]);
});

test("U2/re-review: channel present but BOTH ctx fields absent → tracker pct basis, never 0-from-missing", () => {
	// core P2-4 §4.1: a present usage object with absent ctxPercent must not
	// read as 0% — the tracker fills the field.
	const d = selectDisplayUsage({
		tracker: tracker({ used: 50_000 }),
		core: coreUsage(), // cumulative only, no ctx fields (host usage absent)
		hostContextWindow: 200_000,
	});
	assert.equal(d.usedPercent, 25, "tracker pct fills the missing field");
	assert.equal(d.usedTokens, 50_000, "tracker tokens fill too");
	assert.equal(d.cost, 1.5, "cost still core-preferred");
	// ctxTokens present + channel window absent → host window is the basis.
	const hostBasis = selectDisplayUsage({
		tracker: tracker(),
		core: coreUsage({ ctxTokens: 100_000 }),
		hostContextWindow: 400_000,
	});
	assert.equal(hostBasis.usedPercent, 25);
});

// ---- loop channel: readCoreLoop + readHostState.loop (LOOP-BUS-01 mirror) -----

test("readCoreLoop: valid channel passes through; malformed and absent read as null (old cores)", () => {
	const key = CORE_SNAPSHOT_KEY;
	assert.equal(readCoreLoop({}), null, "absent snapshot");
	assert.equal(readCoreLoop({ [key]: { version: 2 } }), null, "snapshot without loop");
	const good = { activeCount: 2, pausedCount: 1, nextFireAt: 123 };
	assert.deepEqual(readCoreLoop({ [key]: { version: 2, loop: good } }), good);
	assert.equal(readCoreLoop({ [key]: { version: 2, loop: { activeCount: "3", pausedCount: 0, nextFireAt: null } } }), null, "non-numeric count");
	assert.equal(readCoreLoop({ [key]: { version: 2, loop: { activeCount: -1, pausedCount: 0, nextFireAt: null } } }), null, "negative count");
	assert.equal(readCoreLoop({ [key]: { version: 2, loop: { activeCount: 1, pausedCount: 0, nextFireAt: "soon" } } }), null, "non-numeric nextFireAt");
	assert.deepEqual(readCoreLoop({ [key]: { version: 2, loop: { activeCount: 0, pausedCount: 0, nextFireAt: null } } }), { activeCount: 0, pausedCount: 0, nextFireAt: null }, "the true empty shape is valid data");
	assert.deepEqual(readCoreLoop({ [key]: { version: 2, loop: { activeCount: 1, pausedCount: 0, nextFireAt: Number.POSITIVE_INFINITY } } }), { activeCount: 1, pausedCount: 0, nextFireAt: null }, "non-finite eta degrades to null, never throws");
	assert.equal(readCoreLoop({ [key]: { version: 2, loop: "busy" } }), null, "non-object loop");
});

test("readHostState: loop flows from the core channel into the host state", () => {
	const store = { [CORE_SNAPSHOT_KEY]: { version: 2, onChange: () => () => {}, modes: { mode: "plan", workingStats: "" }, loop: { activeCount: 1, pausedCount: 0, nextFireAt: 9 } } };
	const state = readHostState(baseInput({ store }));
	assert.deepEqual(state.loop, { activeCount: 1, pausedCount: 0, nextFireAt: 9 });
	assert.deepEqual(readHostState(baseInput({ store: {} })).loop, null, "no channel → null");
});
