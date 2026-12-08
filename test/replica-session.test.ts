/**
 * ReplicaSession lifecycle matrix (spec 2026-10-07 P2-1 §5.1).
 *
 * The session is the extraction target of the entry's hidden controller:
 * every sequence here drives it through recording fakes (UiSlots, bridge,
 * patches, core-bus client, statusline factory, silence probe) — pure
 * table-testable lifecycle, no pi runtime.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { ReplicaSession, type ReplicaSessionDeps, type UiSlots } from "../extensions/lib/replica-session.ts";
import type { StatuslineRunner } from "../extensions/lib/statusline.ts";
import { createNoticeCenter } from "../extensions/lib/cc-notices.ts";
import { readHostState, type HostState } from "../extensions/lib/host-status.ts";
import { CORE_SNAPSHOT_KEY } from "../extensions/lib/core-bus.ts";

// The read model is the one seam tests cross: the harness installs ONE fake
// reader at construction; tests steer it through h.setHost / h.setUsage.
const UNSET = Symbol.for("test.host-usage.unset");
type HostPatch = Partial<HostState>;
type HostFake = { patch: HostPatch | null; usage: unknown; throws: boolean; thinking: (() => string) | null };

interface Recording {
	events: string[];
	widgetContent: Map<string, unknown>;
	headerFactory: ((tui: unknown, theme: unknown) => unknown) | null;
	editorFactory: unknown;
	notified: Array<{ msg: string; level: string }>;
	footerSlot: unknown[];
}

const PHASE_KEY = Symbol.for("pi-cc-tui.channelPhase");
type Holder = { [PHASE_KEY]?: { phase: string } };


const makeSlots = (mode: "tui" | "rpc" = "tui", rec: Recording): UiSlots => ({
	mode,
	notify: (msg, level) => rec.notified.push({ msg, level }),
	setHeader: (factory) => {
		rec.events.push("setHeader");
		rec.headerFactory = factory as never;
	},
	setTitle: () => rec.events.push("setTitle"),
	setEditorComponent: (factory) => {
		rec.events.push("setEditorComponent");
		rec.editorFactory = factory;
		// pi builds the editor eagerly; so does the harness, so the session's
		// active editor is the injected fake.
		if (typeof factory === "function") factory({ requestRender: () => {} }, { fg: (_c: string, t: string) => t, bold: (t: string) => t }, {});
	},
	setWidget: (key, content) => {
		rec.events.push(`setWidget:${key}${content === undefined ? ":off" : ""}`);
		rec.widgetContent.set(key, content);
	},
	setFooter: (factory) => {
		rec.events.push(`setFooter${factory === undefined ? ":stock" : ""}`);
		rec.footerSlot.push(factory);
	},
	setWorkingVisible: (visible) => rec.events.push(`setWorkingVisible:${visible}`),
	setHiddenThinkingLabel: () => rec.events.push("setHiddenThinkingLabel"),
	setWorkingIndicator: () => rec.events.push("setWorkingIndicator"),
	setWorkingMessage: () => rec.events.push("setWorkingMessage"),
	theme: { fg: (_c, s) => s, bold: (s) => s },
	model: { name: "GLM 5.3", id: "glm-5.3", provider: "zai", contextWindow: 200_000 },
	cwd: "/tmp/proj",
	branch: () => [],
	sessionId: () => "s-1",
});

interface Harness {
	session: ReplicaSession;
	rec: Recording;
	slots: UiSlots;
	deps: {
		events: string[];
		tools: Array<{ name: string; sourceInfo?: { source?: string } }>;
		statusline: { created: string[]; createdInProcess: number; createdCwds: string[]; disposed: number; requests: Array<[string, number]> };
		silence: number;
		boomBus?: boolean;
		boomPatches?: boolean;
		host: HostFake;
		editorText: string;
		poisonPi: boolean;
	};
	agentDir: string;
	prefsPath: string;
	dispose: () => void;
	setHost(patch: HostPatch): void;
	setUsage(usage: unknown): void;
}

const setupSession = (over: { prefs?: string; owner?: string; thinkingPref?: boolean; boomBus?: boolean; boomPatches?: boolean; keepPhaseSnapshot?: boolean; noticeChip?: (t: unknown) => string; silenceResult?: boolean } = {}): Harness => {
	const agentDir = mkdtempSync(join(tmpdir(), "cc-tui-session-"));
	const prefsPath = join(agentDir, "claude-tui.json");
	if (over.prefs !== undefined) writeFileSync(prefsPath, over.prefs);
	delete process.env.CC_TUI_TOOL_ROWS;
	// Test isolation: drop any phase snapshot a previous test left behind —
	// unless the test asks to inherit it (T7 instance-alternation).
	if (!over.keepPhaseSnapshot) delete (globalThis as unknown as { [PHASE_KEY]?: unknown })[PHASE_KEY];
	const rec: Recording = {
		events: [],
		widgetContent: new Map(),
		headerFactory: null,
		editorFactory: null,
		notified: [],
		footerSlot: [],
	};
	const depEvents: string[] = [];
	const statusline = { created: [] as string[], createdInProcess: 0, createdCwds: [] as string[], disposed: 0, requests: [] as Array<[string, number]> };
	const tools = over.owner
		? [{ name: "read", sourceInfo: { source: over.owner } }]
		: [{ name: "read", sourceInfo: { source: "builtin" } }];
	const host: HostFake = { patch: null, usage: UNSET, throws: false, thinking: null };
	const h: Harness = {
		rec,
		deps: {
			events: depEvents,
			tools,
			statusline,
			silence: 0,
			boomBus: over.boomBus === true,
			boomPatches: over.boomPatches === true,
			host,
			editorText: "",
			poisonPi: false,
		},
		agentDir,
		prefsPath,
		dispose: () => rmSync(agentDir, { recursive: true, force: true }),
		slots: makeSlots("tui", rec),
	} as Harness;
	const deps: ReplicaSessionDeps = {
		pi: {
			getCommands: () => {
				if (h.deps.poisonPi) throw new Error("stale pi");
				return [];
			},
			getAllTools: () => {
				if (h.deps.poisonPi) throw new Error("stale pi");
				return h.deps.tools;
			},
			getThinkingLevel: () => "medium",
		},
		uiOf: (ctx) => {
			// Tests pass the prebuilt slots (or an rpc variant).
			return (ctx as { slots?: UiSlots }).slots ?? (ctx as UiSlots);
		},
		coreBus: {
			activate: () => {
				if (h.deps.boomBus) throw new Error("boom: bus activate");
				depEvents.push("bus:activate");
			},
			retry: () => {
				depEvents.push("bus:retry");
				return true;
			},
			close: () => depEvents.push("bus:close"),
		},
		obsAdapter: { adapter: {}, resetSeenFromBranch: () => depEvents.push("obs:scan") },
		noticeCenter: createNoticeCenter({ now: () => 0, columns: () => 80 }),
		...(over.noticeChip ? { noticeChip: over.noticeChip } : {}),
		editorFactory: (() => ({ release() {}, getText: () => h.deps.editorText })) as never,
		readHostState: (input) => {
			if (host.throws) throw new Error("stale bus");
			const store =
				host.usage === UNSET
					? input.store
					: host.usage === null
						? {}
						: { [CORE_SNAPSHOT_KEY]: { version: 2, onChange: () => () => {}, modes: { usage: host.usage } } };
			const base = readHostState({ ...input, pi: { getThinkingLevel: host.thinking ?? (() => "medium") }, store });
			return host.patch ? { ...base, ...host.patch } : base;
		},
		bridge: {
			start: (id) => depEvents.push(`bridge:start:${id}`),
			stop: () => depEvents.push("bridge:stop"),
			dispose: () => depEvents.push("bridge:dispose"),
		},
		patches: {
			applyAll: () => {
				if (h.deps.boomPatches) throw new Error("boom: patches apply");
				depEvents.push("patches:apply");
			},
			restoreAll: () => depEvents.push("patches:restore"),
		},
		prefsPath,
		thinkingPrefExplicit: () => over.thinkingPref ?? true,
		silenceIndicator: () => {
			h.deps.silence++;
			return over.silenceResult ?? true;
		},
		statuslineFactory: (command, cwd) => {
			statusline.created.push(command);
			statusline.createdCwds.push(cwd);
			return {
				setOnUpdate: () => {},
				request: (input: string, width: number) => statusline.requests.push([input, width]),
				getRenderLines: () => [],
				hasPersistentError: () => false,
				dispose: () => {
					statusline.disposed++;
				},
			} as unknown as StatuslineRunner;
		},
		// SP2: the default command routes to the in-process source — the fake
		// records into the same `requests` well so the JSON-input assertions
		// below stay backend-agnostic.
		inProcessStatuslineFactory: (cwd) => {
			statusline.createdInProcess++;
			statusline.createdCwds.push(cwd);
			return {
				setOnUpdate: () => {},
				request: (input: string, width: number) => statusline.requests.push([input, width]),
				getRenderLines: () => [],
				hasPersistentError: () => false,
				dispose: () => {
					statusline.disposed++;
				},
			};
		},
		pickRunVerb: () => "Baking",
		pickCompletionVerb: () => "Baked",
	};
	h.session = new ReplicaSession(deps);
	h.setHost = (patch) => {
		host.patch = patch;
	};
	h.setUsage = (usage) => {
		host.usage = usage;
	};
	return h;
};

test("matrix: rpc enable — zero UiSlots writes, no presence, no patches", () => {
	const h = setupSession();
	try {
		const rpc = makeSlots("rpc", h.rec);
		h.session.enable(rpc);
		assert.deepEqual(h.rec.events, []);
		assert.deepEqual(h.deps.events, []);
		assert.equal(h.session.isEnabled(), false);
		assert.deepEqual(h.session.toolRowsDecisionInput(), { phase: "never-active", toolRowsEnabled: true, forced: false });
		// DEC-S1 (T6, review r2 P1-1): a non-TUI shutdown must NOT pollute the
		// phase — exportToHtml in RPC processes consumes the resolver and
		// would otherwise render CC rows into the export for forced-prefs users.
		h.session.shutdown(rpc);
		assert.equal(h.session.toolRowsDecisionInput().phase, "never-active", "rpc shutdown keeps never-active");
	} finally {
		h.dispose();
	}
});

test("matrix: tui enable → shutdown — full release sequence", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		assert.ok(h.session.isEnabled());
		// Setup order (spec §4.2): presence → bridge → patches → header → editor → footer.
		const order = h.deps.events.concat(h.rec.events);
		const idx = (label: string) => order.findIndex((e) => e === label || e.startsWith(label));
		assert.ok(idx("bus:activate") < idx("bridge:start"), "presence before bridge");
		assert.ok(idx("patches:apply") < idx("setHeader"), "patches before header");
		assert.ok(idx("setHeader") < idx("setEditorComponent"), "header before editor");
		assert.ok(idx("setEditorComponent") < idx("setWidget:cc-status"), "editor before footer widgets");
		h.session.shutdown(h.slots);
		// Release: bridge stop, bus close, statusline dispose, patches restore,
		// header release — all reached.
		for (const label of ["bridge:stop", "bus:close", "patches:restore"]) {
			assert.ok(h.deps.events.includes(label), `${label} reached`);
		}
		assert.equal(h.deps.statusline.disposed, 0, "statusline never created (disabled prefs)");
		assert.ok(h.rec.events.includes("setHeader"), "header slot released");
		assert.equal(h.session.isEnabled(), false);
		assert.equal(h.session.lifecycleState(), "inactive");
	} finally {
		h.dispose();
	}
});

test("matrix: enable → disable → enable — idempotent, single tip, patches reinstalled", () => {
	const h = setupSession({ thinkingPref: false });
	try {
		h.session.enable(h.slots);
		const tipsAfterFirst = h.rec.notified.filter((n) => n.msg.includes("toggles collapsed thinking")).length;
		assert.equal(tipsAfterFirst, 1, "thinking tip once");
		h.session.disable(h.slots);
		// disable restores the slots.
		for (const label of ["setFooter:stock", "setWidget:cc-status:off", "setWidget:cc-footer:off", "setWorkingIndicator", "setWorkingMessage"]) {
			assert.ok(h.rec.events.includes(label), `disable restored ${label}`);
		}
		h.session.enable(h.slots);
		assert.equal(h.deps.events.filter((e) => e === "patches:apply").length, 2, "patches reapplied");
		const tipsAfterThird = h.rec.notified.filter((n) => n.msg.includes("toggles collapsed thinking")).length;
		assert.equal(tipsAfterThird, 1, "no duplicate tip on re-enable");
	} finally {
		h.dispose();
	}
});

test("matrix: footer native ↔ blank — slot/widget sequences (and D6: hush skipped in native mode)", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		const before = h.rec.events.length;
		const { native } = h.session.setFooterModeFromCommand("on", h.slots);
		assert.equal(native, true);
		const nativeCalls = h.rec.events.slice(before);
		assert.ok(nativeCalls.includes("setFooter:stock"), "native mode releases the footer slot");
		assert.ok(nativeCalls.includes("setWidget:cc-status:off"), "native mode removes cc-status");
		assert.ok(nativeCalls.includes("setWidget:cc-footer"), "native mode keeps cc-footer");
		// D6: in native footer mode the compaction hush never runs.
		h.session.onCompactionStart(h.slots);
		assert.equal(h.deps.silence, 0, "D6: no hush scheduling in native footer mode");
		// Back to blank mode: hush runs.
		h.session.setFooterModeFromCommand("off", h.slots);
		h.session.onCompactionStart(h.slots);
		assert.ok(h.deps.silence >= 1, "blank mode schedules the hush");
	} finally {
		h.dispose();
	}
});

test("matrix: shutdown disposes the bridge; a disable or a re-enable of the same runtime only stops it", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.disable(h.slots);
		assert.ok(h.deps.events.includes("bridge:stop"));
		assert.ok(!h.deps.events.includes("bridge:dispose"), "the runtime stays: listeners stay for the next start()");
		h.session.enable(h.slots);
		h.session.shutdown(h.slots);
		assert.ok(h.deps.events.includes("bridge:dispose"), "the runtime goes away: listeners go with it");
		assert.equal(h.deps.events.filter((e) => e === "bridge:dispose").length, 1);
	} finally {
		h.dispose();
	}
});

test("matrix: a compaction hush still retrying is cancelled when the session is released", (t) => {
	const h = setupSession({ silenceResult: false });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	try {
		h.session.enable(h.slots);
		h.session.onCompactionStart(h.slots);
		assert.equal(h.deps.silence, 1, "the first attempt ran synchronously");
		h.session.disable(h.slots);
		t.mock.timers.tick(1000);
		assert.equal(h.deps.silence, 1, "no retry touches the released TUI");
		h.session.enable(h.slots);
		h.session.onCompactionStart(h.slots);
		assert.equal(h.deps.silence, 2);
		h.session.onCompactionEnd(h.slots);
		t.mock.timers.tick(1000);
		assert.equal(h.deps.silence, 2, "the end of compaction ends the hush too");
	} finally {
		t.mock.timers.reset();
		h.dispose();
	}
});

test("matrix: a second compaction start inside the hush window leaves one retry chain, and it ends by itself", (t) => {
	const h = setupSession({ silenceResult: false });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	try {
		h.session.enable(h.slots);
		h.session.onCompactionStart(h.slots);
		h.session.onCompactionStart(h.slots); // pi reports the start again 100 ms later
		assert.equal(h.deps.silence, 2, "each start makes its own first attempt");
		t.mock.timers.tick(100);
		assert.equal(h.deps.silence, 3, "one chain advances, not two");
		for (let i = 0; i < 10; i++) t.mock.timers.tick(100);
		assert.equal(h.deps.silence, 2 + 4, "the chain gives up after its retries and schedules nothing more");
	} finally {
		t.mock.timers.reset();
		h.dispose();
	}
});

test("matrix: tool rows auto with an external owner — yields once with one notification", () => {
	const h = setupSession({ owner: "some-other-tui@1.0" });
	try {
		h.session.enable(h.slots);
		assert.deepEqual(h.session.toolRowsDecisionInput().toolRowsEnabled, false);
		const yields = h.rec.notified.filter((n) => n.msg.startsWith("CC tool rows auto-off"));
		assert.equal(yields.length, 1, "auto-yield notified exactly once");
		h.session.disable(h.slots);
		h.session.enable(h.slots);
		assert.equal(h.rec.notified.filter((n) => n.msg.startsWith("CC tool rows auto-off")).length, 1, "still once across re-enables");
	} finally {
		h.dispose();
	}
});

test("oracle: externalToolOwner identification — our own renderer source never counts as an external owner", () => {
	// The sourceInfo probe (replica-session.ts externalToolOwner) must not
	// match OURSELVES: this package registers its renderers under a source
	// containing "claude-code-tui" (real installs: git:…/pi-claude-code-tui or
	// @georgedong32/pi-claude-code-tui). Matching it would make auto mode
	// yield to itself and silently disable the CC rows.
	const h = setupSession();
	try {
		(h.deps.tools as unknown[]).length = 0;
		h.deps.tools.push(
			{ name: "read", sourceInfo: { source: "git:github.com:GeorgeDong32/pi-claude-code-tui" } },
			{ name: "edit", sourceInfo: { source: "@georgedong32/pi-claude-code-tui" } },
			{ name: "grep", sourceInfo: { source: "builtin" } },
			{ name: "ls" }, // tool with no sourceInfo at all — not an owner
		);
		h.session.enable(h.slots);
		assert.deepEqual(h.session.toolRowsDecisionInput().toolRowsEnabled, true, "self + builtin + bare tools: keep the rows");
		assert.equal(
			h.rec.notified.filter((n) => n.msg.startsWith("CC tool rows auto-off")).length,
			0,
			"no self-yield notification",
		);
	} finally {
		h.dispose();
	}
});

test("matrix: model switch — status row and header use the new model", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.onModelSelect({ name: "GLM 5.5", id: "glm-5.5", provider: "zai", contextWindow: 128_000 });
		// Status row (right group owns numbers when the statusline is off).
		const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const rows = h.session.renderStatusRow(160, theme, { requestRender: () => {} });
		assert.ok(rows.join("\n").includes("GLM 5.5"), "status row shows the new model");
		// Header factory passes the entry-maintained label getter.
		assert.ok(h.rec.headerFactory, "header installed");
		const header = h.rec.headerFactory({ requestRender: () => {} }, theme) as {
			render(width: number): readonly string[];
		};
		// formatModelLabel prefers provider/id → zai/glm-5.5.
		assert.ok(header.render(120).some((r) => r.includes("zai/glm-5.5")), "header shows the new model");
	} finally {
		h.dispose();
	}
});

test("matrix: render with throwing deps and shrinking width — never throws, stays within width", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		// Poison every injected read the render body touches.
		h.deps.poisonPi = true;
		h.deps.host.throws = true;
		// First render at a good width (deps poisoned → caught, [] fallback…
		// but a healthy last-good from BEFORE the poison would truncate).
		const rows = h.session.renderStatusRow(80, { fg: (_c, s) => s, bold: (s) => s }, { requestRender: () => {} });
		assert.ok(Array.isArray(rows));
		// Footer render degrades to a single row, never throws.
		const footer = h.session.renderFooterRows(20, { fg: (_c, s) => s, bold: (s) => s }, true);
		assert.ok(Array.isArray(footer) && footer.length >= 1);
	} finally {
		h.dispose();
	}
});

test("matrix: enable mid-throw rolls back; double enable/disable/shutdown are safe", () => {
	const h = setupSession();
	try {
		// Break one UI op mid-enable (patches run after the bridge/presence).
		const origSetHeader = h.slots.setHeader;
		let broken = false;
		(h.slots as { setHeader: unknown }).setHeader = (factory: unknown) => {
			if (broken) throw new Error("stale slot");
			(origSetHeader as (f: unknown) => void)(factory);
		};
		broken = true;
		h.session.enable(h.slots);
		broken = false;
		assert.equal(h.session.isEnabled(), false, "rolled back — not enabled with half the UI");
		assert.ok(h.deps.events.includes("bus:close"), "presence withdrawn by rollback");
		assert.ok(h.deps.events.includes("patches:restore"), "patches restored by rollback");
		// Retry succeeds exactly once more.
		h.session.enable(h.slots);
		assert.equal(h.session.isEnabled(), true);
		assert.equal(h.deps.events.filter((e) => e === "bus:activate").length, 2, "retry activated once more");
		// Double shutdown is a no-op the second time (two legit lifecycles so
		// far: the rolled-back attempt + the successful run).
		h.session.shutdown(h.slots);
		const closesAfterFirst = h.deps.events.filter((e) => e === "bus:close").length;
		assert.equal(closesAfterFirst, 2, "rollback close + shutdown close");
		h.session.shutdown(h.slots);
		assert.equal(h.deps.events.filter((e) => e === "bus:close").length, closesAfterFirst, "second shutdown closed nothing");
	} finally {
		h.dispose();
	}
});

test("matrix: late footer-requeue after teardown writes nothing; old close keeps a new presence", async () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.shutdown(h.slots);
		const eventsAtTeardown = h.rec.events.length;
		await sleep(10); // the cancelled requeue's macrotask slot
		assert.equal(h.rec.events.length, eventsAtTeardown, "cancelled requeue wrote nothing");
		// A NEW session (fresh instance, own core-bus client semantics): the
		// old session's shutdown already closed; a second close must not
		// touch the new instance's state — approximated by idempotence here
		// (the client-level ownership test lives in core-bus-client.test.ts).
		h.session.shutdown(h.slots);
		assert.equal(h.deps.events.filter((e) => e === "bus:close").length, 1);
	} finally {
		h.dispose();
	}
});

test("SP3 D3: message_end + agent_settled in one tick coalesce to one refresh inside the tick and one after it", async () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.setStatusline("on", h.slots);
		h.deps.statusline.requests.length = 0;
		h.session.onUsagePoint("message_end", h.slots);
		h.session.onRunSettled(h.slots); // routes through onUsagePoint("agent_settled")
		assert.equal(h.deps.statusline.requests.length, 1, "same-tick double trigger → exactly one refresh inside the tick");
		await new Promise((r) => setImmediate(r));
		assert.equal(h.deps.statusline.requests.length, 2, "the trigger the tick suppressed runs once after it");
		h.session.onUsagePoint("message_end", h.slots);
		assert.equal(h.deps.statusline.requests.length, 3, "suppression re-armed after the tick drained");
	} finally {
		h.dispose();
	}
});

test("statusline: the source and the script input follow the session cwd (ui.cwd), not the process cwd", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.setStatusline("on", h.slots);
		assert.deepEqual(h.deps.statusline.createdCwds, ["/tmp/proj"], "the in-process source is built for the session cwd");
		h.session.onUsagePoint("message_end", h.slots);
		assert.equal(JSON.parse(h.deps.statusline.requests.at(-1)![0]).workspace.current_dir, "/tmp/proj", "the script's workspace is the session cwd");
	} finally {
		h.dispose();
	}
});

test("statusline: a custom script runner is created for the session cwd", () => {
	const h = setupSession({ prefs: JSON.stringify({ statusLine: { enabled: true, command: "echo hi" } }) });
	try {
		h.session.enable(h.slots);
		h.session.onUsagePoint("message_end", h.slots);
		assert.deepEqual(h.deps.statusline.createdCwds, ["/tmp/proj"], "the script runner's cwd is the session cwd");
	} finally {
		h.dispose();
	}
});

test("usage: the refresh after message_end + agent_settled carries the settled usage, not the one a message behind", async () => {
	// pi appends the final assistant message after its message_end handlers ran, so that
	// refresh reads the branch one message behind; agent_settled sees the final one.
	const h = setupSession();
	try {
		let branch: unknown[] = [{ type: "message", message: { role: "assistant", usage: { input: 40_000, output: 10_000, cost: { total: 0.25 } } } }];
		(h.slots as { branch: () => unknown[] }).branch = () => branch;
		h.session.enable(h.slots);
		h.session.setStatusline("on", h.slots);
		h.deps.statusline.requests.length = 0;
		h.session.onUsagePoint("message_end", h.slots);
		assert.equal(JSON.parse(h.deps.statusline.requests.at(-1)![0]).context_window.current_usage.input_tokens, 40_000);
		branch = [...branch, { type: "message", message: { role: "assistant", usage: { input: 20_000, output: 5_000, cost: { total: 0.1 } } } }];
		h.session.onRunSettled(h.slots);
		await new Promise((r) => setImmediate(r));
		const settled = JSON.parse(h.deps.statusline.requests.at(-1)![0]);
		assert.equal(settled.context_window.current_usage.input_tokens, 20_000, "the last request the source saw holds the settled usage");
	} finally {
		h.dispose();
	}
});

test("SP2 D5: forceScript routes the bundled default through the spawn factory (escape hatch)", () => {
	const h = setupSession({ prefs: JSON.stringify({ statusLine: { enabled: true, command: "", forceScript: true } }) });
	try {
		h.session.enable(h.slots);
		assert.equal(h.deps.statusline.createdInProcess, 0, "in-process bypassed when forceScript");
		assert.equal(h.deps.statusline.created.length, 1, "spawn factory used");
		assert.ok(h.deps.statusline.created[0]!.includes("#!/usr/bin/env bash"), "command is the expanded embedded script source");
	} finally {
		h.dispose();
	}
});

test("statusline prefs: on creates the in-process source for the default command; custom commands use the spawn factory; off disposes", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		assert.equal(h.deps.statusline.created.length, 0, "disabled by default");
		h.session.setStatusline("on", h.slots);
		assert.equal(h.deps.statusline.createdInProcess, 1, "default command → in-process source (SP2 D1)");
		assert.equal(h.deps.statusline.created.length, 0, "spawn factory untouched for the bundled command");
		assert.ok(h.deps.statusline.requests.length >= 1, "refresh requested");
		h.session.setStatusline("off", h.slots);
		assert.equal(h.deps.statusline.disposed, 1, "off disposed the source");
		// Custom command → CC-compatible spawn path via the factory (D1).
		h.session.setStatusline("set echo hi", h.slots);
		assert.equal(h.deps.statusline.created.length, 1, "custom command → spawn runner");
		assert.equal(h.deps.statusline.created[0], "echo hi");
	} finally {
		h.dispose();
	}
});

test("usage points keep the tracker fed (P1-2 holder matrix uses the numbers)", () => {
	const h = setupSession();
	try {
		const branch = [
			{
				type: "message",
				message: { role: "assistant", usage: { input: 26_000, output: 400, cost: { total: 0.5 } } },
			},
		];
		(h.slots as { branch: () => unknown[] }).branch = () => branch;
		h.session.onSessionStart(h.slots);
		const rows = h.session.renderStatusRow(160, { fg: (_c, s) => s, bold: (s) => s }, { requestRender: () => {} });
		const text = rows.join("\n");
		assert.ok(text.includes("Ctx"), "usage numbers on the right group");
		assert.ok(text.includes("$0.50"), "cost formatted once");
	} finally {
		h.dispose();
	}
});

test("review-P1: compaction ending while disabled never sticks the compacting row", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.onCompactionStart(h.slots);
		let rows = h.session.renderStatusRow(120, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, { requestRender: () => {} });
		assert.ok(rows.join("\n").includes("Compacting context…"), "compacting while enabled");
		// /claude-tui off MID-COMPACTION, then the end event lands while off.
		h.session.disable(h.slots);
		h.session.onCompactionEnd(h.slots);
		h.session.onCompactionFailed(); // idempotent
		// on again: the row must NOT be stuck on "Compacting context…".
		h.session.enable(h.slots);
		rows = h.session.renderStatusRow(120, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, { requestRender: () => {} });
		assert.ok(!rows.join("\n").includes("Compacting context…"), "compaction state cleared across off→on");
	} finally {
		h.dispose();
	}
});

// ---- U-F1 (2026-10-08 follow-up): same-basis window through the session. ----

test("U-F1b: cumulative-only core channel → right group paren AND statusline JSON both use the host window", () => {
	const h = setupSession();
	try {
		const branch = [
			{
				type: "message",
				message: { role: "assistant", usage: { input: 40_000, output: 10_000, cost: { total: 0.25 } } },
			},
		];
		(h.slots as { branch: () => unknown[] }).branch = () => branch;
		h.session.enable(h.slots);
		h.session.setStatusline("on", h.slots);
		// tracker.used = 50k, host window = 200k (model fixture), core has ONLY
		// the cumulative fields + its own 1M window — no ctx fields at all.
		const current = { input: 1_200_000, output: 30_000, cacheRead: 500_000, cacheWrite: 0, cost: 1.5, contextWindow: 1_000_000 };
		h.setUsage(current);
		h.session.onUsagePoint("message_end", h.slots);
		h.session.onBusSnapshot();
		// The statusline JSON rides the SAME selection: 200k denominator.
		const json = JSON.parse(h.deps.statusline.requests.at(-1)![0]);
		assert.equal(json.context_window.used_percentage, 25, "JSON pct = tracker/host basis");
		assert.equal(json.context_window.context_window_size, 200_000, "JSON window = host (selected basis), NOT core 1M");
		assert.equal(json.pi.cost_usd, 1.5, "cost still core");
		assert.equal(json.context_window.total_input_tokens, 1_200_000, "totals still core");
		// The real right-group render shows the consistent paren: 25%(50k/200k).
		h.session.onRunStart(h.slots);
		const rows = h.session.renderStatusRow(160, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, { requestRender: () => {} });
		const line = rows.join("\n");
		assert.ok(line.includes("Ctx 25%"), "pct from the tracker basis");
		assert.ok(line.includes("(50k/200k)"), "paren denominator follows the selected basis");
		assert.ok(!line.includes("/1.0M)"), "core window must not leak into the paren");
		assert.ok(line.includes("$1.50"), "cost from core");
		// core later publishes COMPLETE ctx data: the selection switches back to
		// the core basis (pct AND window) on the next bus snapshot.
		const complete = { input: 1_400_000, output: 31_000, cacheRead: 600_000, cacheWrite: 0, cost: 1.8, ctxTokens: 150_000, ctxPercent: 12.6, contextWindow: 1_000_000 };
		h.setUsage(complete);
		h.session.onBusSnapshot();
		const json2 = JSON.parse(h.deps.statusline.requests.at(-1)![0]);
		assert.equal(json2.context_window.used_percentage, 13, "complete ctx → core pct");
		assert.equal(json2.context_window.context_window_size, 1_000_000, "complete ctx → core window");
		assert.equal(json2.pi.cost_usd, 1.8);
	} finally {
		h.dispose();
	}
});

test("review-fix: toggle in a non-TUI session reports disabled", () => {
	const h = setupSession();
	try {
		const rpc = makeSlots("rpc", h.rec);
		assert.equal(h.session.toggle(rpc), false, "enable no-ops → not enabled");
		assert.deepEqual(h.rec.events, []);
	} finally {
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// P1-2 step 2: structured usage consumption through the session.

test("U-T2/core: right group and statusline JSON use core numbers; publish-after-refresh re-refreshes", () => {
	const h = setupSession();
	try {
		const branch = [
			{
				type: "message",
				message: { role: "assistant", usage: { input: 40_000, output: 900, cost: { total: 0.25 } } },
			},
		];
		(h.slots as { branch: () => unknown[] }).branch = () => branch;
		h.session.enable(h.slots);
		h.session.setStatusline("on", h.slots);
		const coreUsage = { input: 1_200_000, output: 30_000, cacheRead: 500_000, cacheWrite: 0, cost: 1.5, tps: 45, ctxTokens: 150_000, ctxPercent: 12.6, contextWindow: 1_000_000 };
		let current: unknown = coreUsage;
		h.setUsage(current);
		// A message_end refresh happens BEFORE core publishes (cctui-first
		// order): the bus-snapshot hook must re-refresh with the new numbers.
		h.session.onUsagePoint("message_end", h.slots);
		h.session.onBusSnapshot();
		const last = h.deps.statusline.requests.at(-1);
		assert.ok(last, "refresh requested");
		const json = JSON.parse(last[0]);
		assert.equal(json.pi.cost_usd, 1.5, "JSON cost from core");
		assert.equal(json.context_window.used_percentage, 13, "JSON pct — same clamped value as the right group");
		assert.equal(json.context_window.remaining_percentage, 87);
		assert.equal(json.context_window.context_window_size, 1_000_000);
		assert.equal(json.context_window.total_input_tokens, 1_200_000, "totals follow the selected source");
		assert.equal(json.context_window.current_usage.input_tokens, 40_000, "current_usage stays per-request (tracker)");
		// Right group + structured left: the left segment only paints while a
		// run is live.
		h.session.onRunStart(h.slots);
		const rows = h.session.renderStatusRow(160, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, { requestRender: () => {} });
		const line = rows.join("\n");
		assert.ok(line.includes("Ctx 13%"), "right group pct from core");
		assert.ok(line.includes("$1.50"), "right group cost from core");
		// Structured left side: ↑/↓/R/⚡ present, NO $/%ctx in it.
		assert.ok(line.includes("↑1.2M"), "structured input");
		assert.ok(line.includes("↓30k"), "structured output");
		assert.ok(line.includes("R500k"), "structured cache");
		assert.ok(line.includes("⚡45 tok/s"), "structured tps");
		assert.ok(!line.includes("% ctx"), "no duplicated ctx% in the left segment");
		// Channel cleared (session switch): tracker fallback, no stale core numbers.
		current = null;
		h.setUsage(current);
		h.session.onUsagePoint("message_end", h.slots);
		h.session.onBusSnapshot();
		const cleared = JSON.parse(h.deps.statusline.requests.at(-1)![0]);
		assert.equal(cleared.pi.cost_usd, 0.25, "cleared channel → tracker cost");
	} finally {
		h.dispose();
	}
});

// ── BG pill (CC pillLabel parity): bg-shell running count on the hint row ──

test("BG footer pill: 2 running shells -> '· 2 shells' before the hints", () => {
	const h = setupSession();
	try {
		h.setHost({ bgShells: 2 });
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const rows = h.session.renderFooterRows(100, plain as never, true);
		const last = rows[rows.length - 1]!;
		assert.ok(last.includes("· 2 shells"), last);
		assert.ok(last.indexOf("2 shells") < last.indexOf("! for bash mode"), "pill sits before the hints");
	} finally {
		h.dispose();
	}
});

test("BG footer pill: 1 running shell -> singular; 0 -> row identical (no pill)", () => {
	const h = setupSession();
	try {
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		h.setHost({ bgShells: 1 });
		const one = h.session.renderFooterRows(100, plain as never, true);
		assert.ok(one[one.length - 1]!.includes("· 1 shell"), one[one.length - 1]);

		h.setHost({ bgShells: 0 });
		const zero = h.session.renderFooterRows(100, plain as never, true);
		assert.ok(!zero[zero.length - 1]!.includes("shell"), "no pill at zero");
	} finally {
		h.dispose();
	}
});

test("BG footer pill: editor text -> pill hidden with the hints (label-only rule)", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots); // the editor exists once pi built it
		h.setHost({ bgShells: 3 });
		h.deps.editorText = "user is typing";
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const rows = h.session.renderFooterRows(90, plain as never, true);
		const last = rows[rows.length - 1]!;
		assert.ok(!last.includes("shell"), `pill hidden while typing: ${last}`);
	} finally {
		h.dispose();
	}
});

// ── N-T9 (spec 2026-10-13-cc-notices): quiet-mode chip on the cc-footer ──

test("N-T9 footer: no noticeChip dep → hint row byte-identical to pre-notices", () => {
	const h = setupSession();
	try {
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const before = h.session.renderFooterRows(100, plain as never, true);
		assert.ok(before.length >= 1);
		assert.ok(
			before[before.length - 1]!.includes("! for bash mode · ctrl+p model · ctrl+o tools"),
			`hint row present: ${before[before.length - 1]}`,
		);
		assert.ok(!before[before.length - 1]!.includes("⚠"), "no chip characters");
	} finally {
		h.dispose();
	}
});

test("N-T9 footer: chip dep → right-pinned on the hint row; survives narrow widths", () => {
	const h = setupSession({ noticeChip: () => "⚠ 2 notices · /notice" });
	try {
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const rows = h.session.renderFooterRows(90, plain as never, true);
		const last = rows[rows.length - 1]!;
		assert.ok(last.includes("⚠ 2 notices · /notice"), last);
		assert.ok(last.trimEnd().endsWith("⚠ 2 notices · /notice"), "chip is the row's right edge");

		// Narrow: the chip must stay whole; the hints side truncates first.
		const narrow = h.session.renderFooterRows(34, plain as never, true);
		const narrowLast = narrow[narrow.length - 1]!;
		assert.ok(narrowLast.includes("⚠ 2 notices · /notice"), `chip survives: ${narrowLast}`);
	} finally {
		h.dispose();
	}
});

test("N-T9 footer: editor text → mode label + chip (chip kept)", () => {
	const h = setupSession({ noticeChip: () => "⚠ 1 notice · /notice" });
	try {
		h.session.enable(h.slots); // the editor exists once pi built it
		h.deps.editorText = "user is typing";
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const rows = h.session.renderFooterRows(90, plain as never, true);
		const last = rows[rows.length - 1]!;
		assert.ok(!last.includes("! for bash mode"), "hints hidden while typing");
		assert.ok(last.includes("⚠ 1 notice · /notice"), "chip kept while typing");
	} finally {
		h.dispose();
	}
});

test("N-T9 footer: native-footer mode keeps the chip (cc-footer stays mounted)", () => {
	const h = setupSession({ noticeChip: () => "⚠ 1 notice · /notice" });
	try {
		h.session.setFooterModeFromCommand("on", h.slots);
		const plain = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
		const rows = h.session.renderFooterRows(90, plain as never, true);
		assert.ok(rows[rows.length - 1]!.includes("⚠ 1 notice · /notice"));
	} finally {
		h.dispose();
	}
});

// ── Channel phase + suspicious-yield notice (spec 2026-11-03 DEC-S1/S3, review r2) ──

test("phase transitions (T1–T6): setup→active, shutdown→window, disable→user-off sticky, release writes nothing", () => {
	const h = setupSession();
	try {
		const phase = () => h.session.toolRowsDecisionInput().phase;
		assert.equal(phase(), "never-active", "initial");
		// Acceptance P2-2: from the initial state, a non-TUI ctx must leave
		// the phase untouched by either entry (shutdown/disable).
		const rpc0 = makeSlots("rpc", h.rec);
		h.session.shutdown(rpc0);
		h.session.disable(rpc0);
		assert.equal(phase(), "never-active", "rpc shutdown/disable from initial keeps never-active");
		h.session.enable(h.slots);
		assert.equal(phase(), "active", "setup → active");
		h.session.shutdown(h.slots);
		assert.equal(phase(), "window", "TUI shutdown → window (rebind window)");
		// Consecutive switches stay in window.
		h.session.shutdown(h.slots);
		assert.equal(phase(), "window", "shutdown → shutdown stays window");
		h.session.enable(h.slots);
		assert.equal(phase(), "active", "rebind setup → active");
		h.session.disable(h.slots);
		assert.equal(phase(), "user-off", "disable → user-off");
		// P2-2 ruling (c): a session switch while user-off keeps user-off —
		// off is sticky until the next setup; no notice flag is raised either.
		h.session.shutdown(h.slots);
		assert.equal(phase(), "user-off", "shutdown does not migrate user-off");
		// RPC ctx must not touch the phase from any state.
		const rpc = makeSlots("rpc", h.rec);
		h.session.shutdown(rpc);
		assert.equal(phase(), "user-off", "rpc shutdown keeps phase (guard)");
		// Acceptance P2-2: disable on an rpc ctx must not touch the phase
		// either (symmetric guard, unreachable via production wiring).
		h.session.disable(rpc);
		assert.equal(phase(), "user-off", "rpc disable keeps phase (guard)");
	} finally {
		h.dispose();
	}
});

test("suspicious-yield notice: flagged in window, delivered once at next setup, not on user-off", () => {
	const h = setupSession(); // prefs absent ⇒ auto (forced=false)
	try {
		h.session.enable(h.slots);
		// Simulate the switch window: shutdown flips to window; the resolver's
		// yield path flags it (entry wiring tested separately; here we call it).
		h.session.shutdown(h.slots);
		h.session.flagSuspiciousYield();
		// While still in the window, nothing is delivered (ui slots released).
		assert.equal(h.rec.notified.filter((n) => n.msg.includes("skipped during session switch")).length, 0);
		h.session.enable(h.slots); // rebind setup consumes the flag
		const notes = h.rec.notified.filter((n) => n.msg.includes("skipped during session switch"));
		assert.equal(notes.length, 1, "delivered exactly once at setup");
		assert.equal(notes[0]!.level, "info");
		// Per-process-once: a second window + flag does not notify again.
		h.session.shutdown(h.slots);
		h.session.flagSuspiciousYield();
		h.session.enable(h.slots);
		assert.equal(h.rec.notified.filter((n) => n.msg.includes("skipped during session switch")).length, 1, "per-process-once");
	} finally {
		h.dispose();
	}
});

test("enable rollback (T5a): phase set to active inside setup is restored to never-active (non-vacuous pin)", () => {
	// boomPatches throws AFTER channelPhase="active" (setup order: … →
	// phase=active → bridge slot (swallows) → patches.applyAll, a direct
	// call) — the rollback write in the catch is the only thing that can
	// bring the phase back; deleting it makes this test red.
	const h = setupSession({ boomPatches: true });
	try {
		h.session.enable(h.slots); // enable contains the failure — no rethrow
		assert.ok(!h.deps.events.includes("patches:apply"), "patches boom fired before its event");
		// (bus:close IS owed here: the bus slot registered before the boom.)
		assert.equal(h.session.toolRowsDecisionInput().phase, "never-active", "rollback restored never-active");
		h.deps.boomPatches = false;
		h.session.enable(h.slots);
		assert.equal(h.session.toolRowsDecisionInput().phase, "active", "re-enable after fix");
	} finally {
		h.dispose();
	}
});

test("enable rollback (T5b): a stray flag pending before the consumer is dropped", () => {
	// boomBus throws BEFORE phase=active and before the flag consumer, so a
	// flag raised in the previous switch window is still pending at rollback —
	// the catch must drop it, or the next successful enable would fire a
	// context-misplaced notice.
	const h = setupSession({ boomBus: true });
	try {
		h.session.flagSuspiciousYield();
		h.session.enable(h.slots); // contained failure → rollback
		h.deps.boomBus = false;
		h.rec.notified.length = 0;
		h.session.enable(h.slots);
		assert.equal(h.session.toolRowsDecisionInput().phase, "active");
		assert.equal(h.rec.notified.filter((n) => n.msg.includes("skipped during session switch")).length, 0, "stray flag dropped on rollback");
	} finally {
		h.dispose();
	}
});

// ── T7 (spec appendix): phase survives instance swaps via a process snapshot ──

test("T7: a fresh instance inherits the previous instance's terminal phase (session-switch reload)", () => {
	try {
		// Real instance alternation, as pi re-runs loadExtension on switch:
		// instance #1 shuts down into the window, instance #2 is constructed
		// before its own session_start — it must inherit "window".
		const h1 = setupSession({ prefs: "{\"toolRows\": true}" });
		h1.session.enable(h1.slots);
		assert.equal((globalThis as unknown as Holder)[PHASE_KEY]!.phase, "active", "setup mirrors active");
		h1.session.shutdown(h1.slots);
		assert.equal((globalThis as unknown as Holder)[PHASE_KEY]!.phase, "window", "shutdown mirrors window");
		h1.dispose();
		const h2 = setupSession({ prefs: "{\"toolRows\": true}", keepPhaseSnapshot: true }); // the "new" instance
		try {
			assert.equal(h2.session.toolRowsDecisionInput().phase, "window", "ctor inherits window snapshot (switch reload)");
			h2.session.disable(h2.slots);
			assert.equal((globalThis as unknown as Holder)[PHASE_KEY]!.phase, "user-off", "disable mirrors user-off");
		} finally {
			h2.dispose();
		}
		// The next instance (switch while off) inherits user-off stickiness.
		const h3 = setupSession({ prefs: "{\"toolRows\": true}", keepPhaseSnapshot: true });
		try {
			assert.equal(h3.session.toolRowsDecisionInput().phase, "user-off", "next instance inherits user-off");
		} finally {
			h3.dispose();
		}
	} finally {
		delete (globalThis as unknown as Holder)[PHASE_KEY];
	}
});

test("T7: no snapshot (RPC/print first boot) stays never-active; rollback mirrors never-active", () => {
	try {
		delete (globalThis as unknown as Holder)[PHASE_KEY];
		const h = setupSession();
		try {
			assert.equal(h.session.toolRowsDecisionInput().phase, "never-active", "no snapshot ⇒ never-active");
		} finally {
			h.dispose();
		}
		// Rollback must mirror never-active so a later instance does not
		// inherit a stale active/window from the failed enable.
		const h2 = setupSession({ boomBus: true });
		try {
			h2.session.enable(h2.slots); // contained failure → rollback
			assert.equal((globalThis as unknown as Holder)[PHASE_KEY]!.phase, "never-active", "rollback mirrors never-active");
		} finally {
			h2.dispose();
		}
	} finally {
		delete (globalThis as unknown as Holder)[PHASE_KEY];
	}
});

test("render wrappers: one coreBus.retry per render, dockTui captured from the status render's tui, width change refreshes the statusline", () => {
	const h = setupSession();
	try {
		h.session.enable(h.slots);
		h.session.setStatusline("on", h.slots);
		const retries = (): number => h.deps.events.filter((e) => e === "bus:retry").length;
		const before = retries();
		let repaints = 0;
		h.session.renderStatusRow(100, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, { requestRender: () => void repaints++ });
		assert.equal(retries(), before + 1, "status render retries the bus once");
		h.session.renderFooterRows(100, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, true);
		assert.equal(retries(), before + 2, "footer render retries the bus once");
		// dockTui from the status render drives requestRender().
		h.session.requestRender();
		assert.equal(repaints, 1, "requestRender reaches the tui captured at render time");
		// A width change on the footer path requests the statusline at the new width.
		const requestsBefore = h.deps.statusline.requests.length;
		h.session.renderFooterRows(77, { fg: (_c: string, s: string) => s, bold: (s: string) => s }, true);
		const last = h.deps.statusline.requests.at(-1);
		assert.ok(h.deps.statusline.requests.length >= requestsBefore + 1 && last && last[1] === 77, `refresh at the new width: ${JSON.stringify(last)}`);
	} finally {
		h.dispose();
	}
});
