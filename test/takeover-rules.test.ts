/**
 * Takeover matrix tests: every combination of the decision inputs, pinned
 * per slot. This is the safety net for the three inline condition chains
 * that used to live inside the prototype patch (call/result/renderShell) —
 * review fixes edf4fce (MCP exception scope) and eb4dc7c (obs_recall
 * exemption) were bugs in exactly this matrix. Since the 1.0
 * registerToolRenderer migration it also pins the resolver-channel planner
 * (planResolverTakeover), including the P1-1 rule that the yield path keeps
 * its flat "self" shell.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
	BUILTIN_SEVEN,
	decideTakeover,
	keepsOwnResultInForceMode,
	isBuiltinToolName,
	planResolverTakeover,
	type ChannelPhase,
} from "../extensions/lib/takeover-rules.ts";

type Row = [boolean, boolean, boolean, boolean, boolean, boolean];

const ALL_BOOLS: Row[] = [];
for (const enabled of [false, true])
	for (const toolRows of [false, true])
		for (const forced of [false, true])
			for (const isMcp of [false, true])
				for (const isBuiltin of [false, true])
					for (const hasOrig of [false, true]) ALL_BOOLS.push([enabled, toolRows, forced, isMcp, isBuiltin, hasOrig]);

const d = (r: Row, slot: "call" | "result", toolName = "zz_third") =>
	decideTakeover({
		enabled: r[0], toolRowsEnabled: r[1], forced: r[2], isMcp: r[3], isBuiltin: r[4], hasOrig: r[5],
		toolName, slot,
	});

test("user switches gate everything — any off ⇒ orig on every slot", () => {
	for (const r of ALL_BOOLS.filter((x) => !x[0] || !x[1])) {
		assert.equal(d(r, "call"), "orig", JSON.stringify(r));
		assert.equal(d(r, "result"), "orig", JSON.stringify(r));
	}
});

const EXEMPT = ["subagent", "subagent_agents", "subagent_status", "subagent_steer", "subagent_resume", "subagent_stop", "subagent_wait", "subagent_reply", "subagent_workflow", "subagents"];
const NOT_EXEMPT = ["zz_third", "subagentize", "obs_recall", "read"];

test("exemption is the pi-subagents namespace: every `subagent…` tool keeps its own result, nothing else does", () => {
	for (const name of EXEMPT) assert.equal(keepsOwnResultInForceMode(name), true, name);
	for (const name of NOT_EXEMPT) assert.equal(keepsOwnResultInForceMode(name), false, name);
	// A name outside the namespace with a renderer of its own is still taken over in force mode.
	for (const name of NOT_EXEMPT) {
		const r: Row = [true, true, true, false, false, true];
		assert.equal(d(r, "result", name), "cc", `${name} result taken over in force mode`);
	}
});

test("call slot: MCP always ours; builtin seven ours when rows on; third-party by force or vacancy", () => {
	for (const r of ALL_BOOLS.filter((x) => x[0] && x[1])) {
		const [, , forced, isMcp, isBuiltin, hasOrig] = r;
		const got = d(r, "call");
		let want: "orig" | "cc";
		if (isMcp) want = "cc";
		else if (isBuiltin) want = "cc";
		else if (!hasOrig) want = "cc";
		else want = forced ? "cc" : "orig";
		assert.equal(got, want, JSON.stringify(r));
	}
});

test("result slot: identical to call except the pi-subagents tools keep their own renderer in force mode", () => {
	for (const r of ALL_BOOLS.filter((x) => x[0] && x[1])) {
		const call = d(r, "call");
		const result = d(r, "result", "zz_third");
		assert.equal(result, call, `non-exempt tool: result slot must track call slot — ${JSON.stringify(r)}`);
	}
	// pi-subagents draws every `subagent…` tool's result itself: force mode still yields that slot (never the call row).
	for (const name of EXEMPT) {
		const r: Row = [true, true, true, false, false, true];
		assert.equal(d(r, "result", name), "orig", `${name} result exempt in force mode`);
		assert.equal(d(r, "call", name), "cc", `${name} call row stays ours`);
		// Exemption only applies with something to yield to and in force
		// mode; auto mode yields anyway, vacancy takes over regardless.
		assert.equal(d([true, true, false, false, false, true], "result", name), "orig", "auto mode yields");
		assert.equal(d([true, true, true, false, false, false], "result", name), "cc", "vacancy takes over despite exemption");
	}
});

test("edf4fce regression: MCP exception exempts only builtin-check + auto-yield, never the user switches", () => {
	// An MCP tool with its own renderer stays ours even in AUTO mode…
	assert.equal(d([true, true, false, true, false, true], "call"), "cc");
	// …but the user turning tool rows off always wins over the MCP exception.
	assert.equal(d([true, false, true, true, false, true], "call"), "orig");
	assert.equal(d([false, true, true, true, false, true], "call"), "orig");
});

test("BUILTIN_SEVEN: exactly the seven migrated names; powershell deliberately excluded (r2 load-bearing note)", () => {
	assert.deepEqual([...BUILTIN_SEVEN].sort(), ["bash", "edit", "find", "grep", "ls", "read", "write"]);
	for (const name of BUILTIN_SEVEN) assert.equal(isBuiltinToolName(name), true, name);
	// pi's builtin renderer table has an eighth key; it must stay third-party
	// (stock under auto, CC only via force) — not a builtin-seven member.
	assert.equal(isBuiltinToolName("powershell"), false);
});

// ── planResolverTakeover (resolver channel, DEC-05/06) ──

type PlanRow = [ChannelPhase, boolean, boolean, boolean, boolean, boolean, boolean];
// [phase, toolRowsEnabled, forced, isMcp, isBuiltin, hasOrigCall, hasOrigResult] — spec 2026-11-03 DEC-S1/DEC-S4
const ALL_PLAN_BOOLS: PlanRow[] = [];
for (const phase of ["never-active", "active", "window", "user-off"] as ChannelPhase[])
	for (const toolRows of [false, true])
		for (const forced of [false, true])
			for (const isMcp of [false, true])
				for (const isBuiltin of [false, true])
					for (const hasOrigCall of [false, true])
						for (const hasOrigResult of [false, true])
							ALL_PLAN_BOOLS.push([phase, toolRows, forced, isMcp, isBuiltin, hasOrigCall, hasOrigResult]);

const p = (r: PlanRow, toolName = "zz_third") =>
	planResolverTakeover({
		phase: r[0], toolRowsEnabled: r[1], forced: r[2], isMcp: r[3], isBuiltin: r[4],
		hasOrigCall: r[5], hasOrigResult: r[6], toolName,
	});

// Pin the matrix size (acceptance P3-1): a silent dimension add/remove must
// fail here instead of quietly changing coverage.
assert.equal(ALL_PLAN_BOOLS.length, 256, "4 phases × 2^6 = 256 rows");

test("gates (DEC-S1): rows off / user-off / never-active / window-without-force ⇒ undefined (resolver returns next() verbatim)", () => {
	for (const r of ALL_PLAN_BOOLS.filter((x) => !x[1] || x[0] === "never-active" || x[0] === "user-off" || (x[0] === "window" && !x[2]))) {
		assert.equal(p(r), undefined, JSON.stringify(r));
	}
	// Regression pins (spec 2026-11-03, review r1 P1-1): forced must NOT
	// rescue user-off (keeps /claude-tui off semantics) nor never-active
	// (keeps RPC exportToHtml stock).
	assert.equal(p(["user-off", true, true, false, true, true, true]), undefined);
	assert.equal(p(["never-active", true, true, true, false, true, true]), undefined);
});

test("window phase (DEC-S1): forced immune — /resume renderBeforeBind renders CC", () => {
	// The fix's target scenario: switch teardown → replay construction with
	// forced prefs. Slots track the same matrix as active.
	for (const r of ALL_PLAN_BOOLS.filter((x) => x[0] === "window" && x[1] && x[2])) {
		const plan = p(r)!;
		const [, , forced, isMcp, isBuiltin, hasOrigCall, hasOrigResult] = r;
		const wantCall = d([true, true, forced, isMcp, isBuiltin, hasOrigCall], "call");
		const wantResult = d([true, true, forced, isMcp, isBuiltin, hasOrigResult], "result");
		assert.equal(plan.call, wantCall, JSON.stringify(r));
		assert.equal(plan.result, wantResult, JSON.stringify(r));
	}
	assert.deepEqual(p(["window", true, true, false, true, true, true]), { call: "cc", result: "cc", shell: "self" }, "builtin seven in window+forced");
	assert.deepEqual(p(["window", true, true, true, false, true, true]), { call: "cc", result: "cc", shell: "self" }, "MCP in window+forced");
	assert.deepEqual(p(["window", true, true, false, false, false, false]), { call: "cc", result: "cc", shell: "self" }, "renderer-less third-party in window+forced (Q4: same as active)");
});

test("plan call/result slots: track the matrix per slot (builtin ours, MCP ours, yield/force/vacancy per slot)", () => {
	for (const r of ALL_PLAN_BOOLS.filter((x) => x[0] === "active" && x[1])) {
		const plan = p(r)!;
		const [, , forced, isMcp, isBuiltin, hasOrigCall, hasOrigResult] = r;
		const wantCall = d([true, true, forced, isMcp, isBuiltin, hasOrigCall], "call");
		const wantResult = d([true, true, forced, isMcp, isBuiltin, hasOrigResult], "result");
		assert.equal(plan.call, wantCall, JSON.stringify(r));
		assert.equal(plan.result, wantResult, JSON.stringify(r));
	}
});

test("DEC-05 shell: call=cc ⇒ self; call=orig ⇒ self for non-builtin (P1-1 yield-path flat shell), builtin+orig unreachable", () => {
	for (const r of ALL_PLAN_BOOLS.filter((x) => x[0] === "active" && x[1])) {
		const plan = p(r)!;
		const wantShell = plan.call === "cc" || !r[4] ? "self" : "orig";
		assert.equal(plan.shell, wantShell, JSON.stringify(r));
		// P1-1 regression pin: a definition-carrying third-party tool that
		// yields call+result in auto mode still gets the flat container —
		// exactly today's prototype-patch shell behavior.
	}
	const yieldRow: PlanRow = ["active", true, false, false, false, true, true];
	assert.deepEqual(p(yieldRow), { call: "orig", result: "orig", shell: "self" }, "P1-1: yield path keeps flat shell");
	const builtinRow: PlanRow = ["active", true, false, false, true, true, true];
	assert.deepEqual(p(builtinRow), { call: "cc", result: "cc", shell: "self" }, "builtin seven taken over in auto");
	const mcpRow: PlanRow = ["active", true, false, true, false, true, true];
	assert.deepEqual(p(mcpRow), { call: "cc", result: "cc", shell: "self" }, "MCP always taken over");
	const vacantRow: PlanRow = ["active", true, false, false, false, false, false];
	assert.deepEqual(p(vacantRow), { call: "cc", result: "cc", shell: "self" }, "renderer-less third-party taken over");
});

test("plan exempt tools: forced result yields for every pi-subagents tool, call stays ours (exempt survives the window phase)", () => {
	for (const name of EXEMPT) {
		const r: PlanRow = ["active", true, true, false, false, true, true];
		assert.deepEqual(p(r, name), { call: "cc", result: "orig", shell: "self" }, name);
		// DEC-S4: the exemption must not be lost in the switch window either.
		const w: PlanRow = ["window", true, true, false, false, true, true];
		assert.deepEqual(p(w, name), { call: "cc", result: "orig", shell: "self" }, `window ${name}`);
	}
});

test("obs_recall unified into the CC result slot (user direction): force mode takes call and result", () => {
	const r: PlanRow = ["active", true, true, false, false, true, true];
	assert.deepEqual(p(r, "obs_recall"), { call: "cc", result: "cc", shell: "self" });
});

test("plan channel gates lose to nothing: rows on + active (or window+forced) always yields a plan (definition guaranteed)", () => {
	// With the channel open a plan always exists — the resolver then returns
	// a merged object, so the component always has a definition (Δ4b
	// unregistered-tool coverage rides on this).
	for (const r of ALL_PLAN_BOOLS.filter((x) => x[0] === "active" && x[1])) {
		assert.notEqual(p(r), undefined, JSON.stringify(r));
	}
});

// ---------------------------------------------------------------------------
// P1-1 R4/R5 (spec R-T5): MCP shapes in the takeover planner. The resolver
// has NO args, so the proxy shape ("mcp" + args.tool) cannot be claimed
// there — it stays a normal third-party row in auto mode; direct-named
// tools (PI_CORE_MCP_DIRECT_SERVERS) ARE recognized name-only.

import { mcpDisplayName } from "../extensions/lib/cc-rows.ts";

test("R-T5: direct-named (env-listed) is MCP for takeover; proxy stays third-party without args", () => {
	const prev = process.env.PI_CORE_MCP_DIRECT_SERVERS;
	try {
		process.env.PI_CORE_MCP_DIRECT_SERVERS = "exa";
		const direct = planResolverTakeover({
			phase: "active", toolRowsEnabled: true, forced: false,
			isMcp: mcpDisplayName("exa_search") !== null,
			isBuiltin: false, hasOrigCall: true, hasOrigResult: true, toolName: "exa_search",
		});
		assert.deepEqual(direct, { call: "cc", result: "cc", shell: "self" }, "direct-named MCP is taken over even in auto");
	} finally {
		if (prev === undefined) delete process.env.PI_CORE_MCP_DIRECT_SERVERS;
		else process.env.PI_CORE_MCP_DIRECT_SERVERS = prev;
	}
	// Proxy without args: NOT MCP for the resolver — auto yields to an
	// existing renderer (never grab a proxied tool that may own its UI).
	const proxyAuto = planResolverTakeover({
		phase: "active", toolRowsEnabled: true, forced: false,
		isMcp: mcpDisplayName("mcp") !== null,
		isBuiltin: false, hasOrigCall: true, hasOrigResult: true, toolName: "mcp",
	});
	assert.deepEqual(
		{ call: proxyAuto!.call, result: proxyAuto!.result },
		{ call: "orig", result: "orig" },
		"bare mcp without args yields its renderers in auto",
	);
	// ... but with no renderer of its own it still renders CC (no-victim rule).
	const proxyNoRenderer = planResolverTakeover({
		phase: "active", toolRowsEnabled: true, forced: false,
		isMcp: mcpDisplayName("mcp") !== null,
		isBuiltin: false, hasOrigCall: false, hasOrigResult: false, toolName: "mcp",
	});
	assert.deepEqual(proxyNoRenderer, { call: "cc", result: "cc", shell: "self" });
	// Force mode takes the proxy over like any third-party tool (the badge
	// formats from args inside renderCall).
	const proxyForced = planResolverTakeover({
		phase: "active", toolRowsEnabled: true, forced: true,
		isMcp: mcpDisplayName("mcp") !== null,
		isBuiltin: false, hasOrigCall: true, hasOrigResult: true, toolName: "mcp",
	});
	assert.deepEqual(proxyForced, { call: "cc", result: "cc", shell: "self" });
});

test("R-T5: renderCall resolves the proxy target once args are visible", () => {
	assert.equal(mcpDisplayName("mcp", { tool: "mcp_exa_search" }), "exa - search");
});
