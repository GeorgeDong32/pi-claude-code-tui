/**
 * Entry lifecycle tests (spec 2026-10-07 P0-1, E1/E2/E3/E6).
 *
 * These load the REAL extension factory and replace only the host surfaces
 * (pi / ctx / global bus snapshot) — the wiring itself (session_start →
 * enable, shutdown → teardown) is what's under test, not a helper.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import factory from "../extensions/claude-code-tui.ts";
// Marker names live on the real pi component prototypes (spec 8.3 adapters).
import { InteractiveMode, UserMessageComponent, CompactionSummaryMessageComponent } from "@earendil-works/pi-coding-agent";
import { sharedNoticeCenter } from "../extensions/lib/cc-notices.ts";
import {
	SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
	SUBAGENT_PRESENTATION_READY_EVENT,
	SUBAGENT_PRESENTATION_REGISTER_EVENT,
} from "../extensions/lib/subagent-presentation.ts";

interface RecordedUi {
	calls: Array<{ method: string; key?: string; content?: unknown }>;
	notified: Array<{ msg: string; level: string }>;
}

const makeUi = (): { ui: Record<string, unknown>; rec: RecordedUi } => {
	const rec: RecordedUi = { calls: [], notified: [] };
	const ui = {
		notify: (msg: string, level: string) => rec.notified.push({ msg, level }),
		setHeader: (f: unknown) => rec.calls.push({ method: "setHeader", key: String(f) }),
		setTitle: () => rec.calls.push({ method: "setTitle" }),
		setWidget: (key: string, content: unknown) => rec.calls.push({ method: "setWidget", key, content }),
		setFooter: (f: unknown) => rec.calls.push({ method: "setFooter", key: String(f) }),
		setEditorComponent: (f: unknown) => rec.calls.push({ method: "setEditorComponent", key: String(f) }),
		setHiddenThinkingLabel: () => rec.calls.push({ method: "setHiddenThinkingLabel" }),
		setWorkingIndicator: () => rec.calls.push({ method: "setWorkingIndicator" }),
		setWorkingMessage: () => rec.calls.push({ method: "setWorkingMessage" }),
		theme: { fg: (_c: string, s: string) => s, bold: (s: string) => s },
	};
	return { ui, rec };
};

const makeCtx = (mode: "tui" | "rpc" = "tui", branch: unknown[] = []) => {
	const { ui, rec } = makeUi();
	return {
		ctx: {
			mode,
			hasUI: mode === "tui",
			ui,
			model: { name: "GLM 5.3", id: "glm-5.3", provider: "zai", contextWindow: 200_000 },
			cwd: "/tmp/proj",
			sessionManager: { getSessionId: () => "s-1", getBranch: () => branch },
		} as never,
		rec,
	};
};

const makePi = () => {
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const seamEvents = new Map<string, Array<(payload: unknown) => void>>();
	const seamEmitted: Array<[string, unknown]> = [];
	const entries: Array<{ type: string; data: unknown }> = [];
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const pi: Record<string, unknown> = {
		on: (event: string, fn: (event: unknown, ctx: unknown) => unknown) => {
			const list = handlers.get(event) ?? [];
			list.push(fn);
			handlers.set(event, list);
		},
		registerToolRenderer: (r: unknown) => {
			(pi as { toolRenderers?: unknown[] }).toolRenderers = (
				(pi as { toolRenderers?: unknown[] }).toolRenderers ?? []
			).concat(r);
		},
		registerEntryRenderer: () => {},
		registerMarkdownTransformer: () => {},
		registerCommand: (name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(name, def),
		getAllTools: () => [],
		getCommands: () => [],
		getThinkingLevel: () => "medium",
		getFlag: () => undefined,
		appendEntry: (type: string, data: unknown) => entries.push({ type, data }),
		events: {
			on: (channel: string, fn: (payload: unknown) => void) => {
				const list = seamEvents.get(channel) ?? [];
				list.push(fn);
				seamEvents.set(channel, list);
				return () => {
					const current = seamEvents.get(channel) ?? [];
					const idx = current.indexOf(fn);
					if (idx >= 0) current.splice(idx, 1);
				};
			},
			emit: (channel: string, data: unknown) => {
				seamEmitted.push([channel, data]);
				for (const fn of [...(seamEvents.get(channel) ?? [])]) fn(data);
			},
		},
	};
	return {
		pi,
		entries,
		seamEmitted,
		commands,
		fire: async (event: string, ctx: unknown, payload: unknown = {}) => {
			for (const fn of handlers.get(event) ?? []) await fn(payload, ctx);
		},
		fireSeam: (channel: string, data: unknown) => {
			for (const fn of [...(seamEvents.get(channel) ?? [])]) fn(data);
		},
	};
};

/** Fake v2 bus snapshot on globalThis (the real seam the consumers read). */
const useFakeBus = () => {
	const g = globalThis as Record<string, unknown>;
	const listeners = new Set<() => void>();
	const state: { queue: Array<{ id: number; level: string; msg: string }>; sites: unknown } = { queue: [], sites: undefined };
	const snapshot: Record<string, unknown> = {
		onChange: (fn: () => void): (() => void) => {
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
			};
		},
	};
	const refresh = () => {
		snapshot.version = 2;
		snapshot.notifications = state.queue;
		if (state.sites !== undefined) snapshot.observation = { sites: state.sites };
		g.__piClaudeCodeCore = snapshot;
	};
	refresh();
	return {
		listeners,
		snapshot,
		notify: (msg: string, level = "info") => {
			const id = state.queue.length > 0 ? state.queue[state.queue.length - 1]!.id + 1 : 1;
			state.queue = [...state.queue, { id, level, msg }];
			refresh();
			for (const l of listeners) l();
		},
		publishSites: (sites: unknown) => {
			state.sites = sites;
			refresh();
			for (const l of listeners) l();
		},
		setWorkingStats: (stats: string) => {
			snapshot.modes = { mode: "auto", workingStats: stats };
			refresh();
		},
		cleanup: () => {
			listeners.clear();
			delete g.__piClaudeCodeCore;
			delete g.__piCcTui;
			delete g.__pmWorkingStats;
		},
	};
};

const patchedMarkers = (): string[] => {
	const found: string[] = [];
	const collect = (proto: object, prefix: string) => {
		for (const key of Object.keys(proto)) {
			if (key.startsWith("__cc")) found.push(`${prefix}.${key}`);
		}
	};
	collect((CompactionSummaryMessageComponent as { prototype: object }).prototype, "Compaction");
	collect(UserMessageComponent.prototype, "UserMessage");
	collect(InteractiveMode.prototype, "InteractiveMode");
	// (skill-row patches pi's SkillMessageComponent, which pi does not export
	// at top level — its marker is covered by cc-skill-row.test.ts instead)
	return found;
};

interface Harness {
	pi: ReturnType<typeof makePi>;
	bus: ReturnType<typeof useFakeBus>;
	rec: RecordedUi;
	ctx: never;
	agentDir: string;
	dispose: () => void;
}

const setup = (mode: "tui" | "rpc" = "tui", branch: unknown[] = []): Harness => {
	const agentDir = mkdtempSync(join(tmpdir(), "cc-tui-lifecycle-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.CC_TUI_TOOL_ROWS;
	const pi = makePi();
	const bus = useFakeBus();
	factory(pi.pi as never);
	const { ctx, rec } = makeCtx(mode, branch);
	return {
		pi,
		bus,
		rec,
		ctx,
		agentDir,
		dispose: () => {
			// Leave nothing behind for the next test in this process: the
			// prototype patches and presence keys are process-global even
			// though each harness builds a fresh factory closure.
			void pi.fire("session_shutdown", ctx).catch(() => {});
			delete (globalThis as Record<symbol, unknown>)[Symbol.for("pi-cc-tui.channelPhase")];
			bus.cleanup();
			rmSync(agentDir, { recursive: true, force: true });
		},
	};
};

const countCalls = (rec: RecordedUi, method: string, key?: string): number =>
	rec.calls.filter((c) => c.method === method && (key === undefined || c.key === key)).length;

// ---------------------------------------------------------------------------
// E-N — notice taps are wired by the session's collaborators, not the entry

test("E-N: after enable, InteractiveMode.showError/showWarning reach the notice center", async () => {
	const h = setup();
	const center = sharedNoticeCenter();
	const prevMode = center.mode();
	center.clear();
	center.setMode("quiet"); // quiet path: the original host method never runs
	try {
		await h.pi.fire("session_start", h.ctx);
		const host = { ui: { requestRender: () => {} } };
		InteractiveMode.prototype.showError.call(host, "boom from E-N");
		InteractiveMode.prototype.showWarning.call(host, "warn from E-N");
		assert.equal(center.unread().errors, 1, "showError captured while enabled");
		assert.equal(center.unread().warnings, 1, "showWarning captured while enabled");
		assert.ok(center.snapshot().some((r) => r.message.includes("boom from E-N")), "message recorded");
	} finally {
		center.clear();
		center.setMode(prevMode);
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// E1 — non-TUI guard (TUI-03)

test("E1: rpc session_start keeps everything stock — no presence, no patches, no entries, no notify", async () => {
	const h = setup("rpc");
	try {
		await h.pi.fire("session_start", h.ctx);
		const g = globalThis as Record<string, unknown>;
		assert.equal(g.__piCcTui, undefined, "presence must not be declared in rpc mode");
		assert.deepEqual(h.pi.entries, [], "no display entries in rpc mode");
		assert.deepEqual(patchedMarkers(), [], "no prototype patches in rpc mode");
		assert.deepEqual(h.rec.notified, [], "no notifications in rpc mode");
		assert.deepEqual(h.rec.calls, [], "no UI slot writes in rpc mode");
		// A later bus publish still reaches nobody: the consumers never started.
		h.bus.notify("late", "warning");
		h.bus.publishSites([{ tool: "read", id: "obs_1", avoidedTokens: 10 }]);
		assert.deepEqual(h.pi.entries, []);
	} finally {
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// E2 — shutdown teardown (TUI-04)

test("E2: tui session_start → session_shutdown withdraws presence, stops consumers, restores patches and header", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		await sleep(5); // let the footer requeue macrotask settle (normal path)
		const g = globalThis as Record<string, unknown>;
		assert.notEqual(g.__piCcTui, undefined, "presence declared while enabled");
		assert.equal(g.__ccTuiActive, undefined, "the pre-versioned alias is never written: core has read this key's active since it first read either");
		assert.ok(h.bus.listeners.size >= 1, "bus consumers attached");
		assert.notDeepEqual(patchedMarkers(), [], "patches installed while enabled");
		assert.ok(countCalls(h.rec, "setHeader") >= 1, "header installed");
		const notifiedBefore = h.rec.notified.length;

		await h.pi.fire("session_shutdown", h.ctx);
		assert.equal(g.__piCcTui, undefined, "presence withdrawn at shutdown");
		assert.equal(h.bus.listeners.size, 0, "bus consumers unsubscribed at shutdown");
		assert.deepEqual(patchedMarkers(), [], "patches restored at shutdown");
		assert.ok(
			h.rec.calls.some((c) => c.method === "setHeader" && c.key === "undefined"),
			"setHeader(undefined) released the slot",
		);
		// Late bus traffic reaches nobody.
		const entriesBefore = h.pi.entries.length;
		h.bus.notify("post-shutdown", "warning");
		h.bus.publishSites([{ tool: "read", id: "obs_2", avoidedTokens: 5 }]);
		assert.equal(h.pi.entries.length, entriesBefore);
		assert.equal(h.rec.notified.length, notifiedBefore);
	} finally {
		h.dispose();
	}
});

test("E2b: bridge stop is observable — after shutdown a READY event no longer registers", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		h.pi.seamEmitted.length = 0;
		h.pi.fireSeam(SUBAGENT_PRESENTATION_READY_EVENT, {
			protocol: SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
			surfaces: ["fleet", "async"],
		});
		await sleep(5);
		assert.ok(
			h.pi.seamEmitted.some(([channel]) => channel === SUBAGENT_PRESENTATION_REGISTER_EVENT),
			"live bridge registers on READY",
		);
		await h.pi.fire("session_shutdown", h.ctx);
		h.pi.seamEmitted.length = 0;
		h.pi.fireSeam(SUBAGENT_PRESENTATION_READY_EVENT, {
			protocol: SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
			surfaces: ["fleet", "async"],
		});
		await sleep(5);
		assert.ok(
			!h.pi.seamEmitted.some(([channel]) => channel === SUBAGENT_PRESENTATION_REGISTER_EVENT),
			"stopped bridge ignores READY (stop() reached it)",
		);
	} finally {
		h.dispose();
	}
});

test("E2c: real /reload (two factories) restores every patched prototype method to native and never swallows addMessageToChat", async () => {
	const interactiveProto = InteractiveMode.prototype as unknown as Record<string, unknown>;
	const userProto = UserMessageComponent.prototype as unknown as Record<string, unknown>;
	const compactionProto = (CompactionSummaryMessageComponent as { prototype: object }).prototype as Record<string, unknown>;

	const tracked: Array<{ label: string; proto: Record<string, unknown>; method: string; native: unknown }> = [
		{ label: "InteractiveMode.addMessageToChat", proto: interactiveProto, method: "addMessageToChat", native: interactiveProto.addMessageToChat },
		{ label: "InteractiveMode.setHiddenThinkingLabel", proto: interactiveProto, method: "setHiddenThinkingLabel", native: interactiveProto.setHiddenThinkingLabel },
		{ label: "InteractiveMode.showLoadedResources", proto: interactiveProto, method: "showLoadedResources", native: interactiveProto.showLoadedResources },
		{ label: "InteractiveMode.setToolsExpanded", proto: interactiveProto, method: "setToolsExpanded", native: interactiveProto.setToolsExpanded },
		{ label: "InteractiveMode.showError", proto: interactiveProto, method: "showError", native: interactiveProto.showError },
		{ label: "InteractiveMode.showWarning", proto: interactiveProto, method: "showWarning", native: interactiveProto.showWarning },
		{ label: "UserMessage.rebuild", proto: userProto, method: "rebuild", native: userProto.rebuild },
		{ label: "Compaction.updateDisplay", proto: compactionProto, method: "updateDisplay", native: compactionProto.updateDisplay },
	];

	const assertAllNative = (stage: string) => {
		assert.deepEqual(patchedMarkers(), [], `${stage}: zero __cc* prototype markers may remain`);
		for (const item of tracked) {
			assert.equal(item.proto[item.method], item.native, `${stage}: ${item.label} must equal native`);
		}
	};

	const h1 = setup();
	try {
		await h1.pi.fire("session_start", h1.ctx);
		await sleep(5);
		assert.notDeepEqual(patchedMarkers(), [], "session 1 installed prototype patches");
		await h1.pi.fire("session_shutdown", h1.ctx);
		assertAllNative("after first shutdown");
	} finally {
		h1.dispose();
	}

	// Simulate /reload: fresh extension factory on the same process prototypes.
	// Spy on addMessageToChat by temporarily substituting a recorder as "native".
	const origAdd = interactiveProto.addMessageToChat;
	const seen: unknown[] = [];
	const spyAdd = function (this: { chatContainer: { children: unknown[] } }, msg: unknown) {
		seen.push(msg);
		this.chatContainer.children.push(msg);
	};
	interactiveProto.addMessageToChat = spyAdd;
	const h2 = setup();
	try {
		await h2.pi.fire("session_start", h2.ctx);
		await sleep(5);
		const fakeHost = {
			chatContainer: { children: [] as unknown[], addChild() {}, render: () => [] },
		};
		(interactiveProto.addMessageToChat as (this: unknown, msg: unknown) => void).call(fakeHost, { role: "user", text: "测试" });
		assert.equal(seen.length, 1, "addMessageToChat after /reload must reach the underlying method");
		assert.deepEqual(seen[0], { role: "user", text: "测试" });
		await h2.pi.fire("session_shutdown", h2.ctx);
		assert.equal(interactiveProto.addMessageToChat, spyAdd, "second shutdown must restore addMessageToChat to spyAdd");
		assert.deepEqual(patchedMarkers(), [], "second shutdown must leave zero __cc* prototype markers");
	} finally {
		h2.dispose();
		interactiveProto.addMessageToChat = origAdd;
	}
	assertAllNative("after full /reload test");
});

// ---------------------------------------------------------------------------
// E3 — shutdown → session_start re-enables (same module instance, /new shape)

test("E3: shutdown then a fresh session_start re-declares presence, re-subscribes, re-patches", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		await sleep(5);
		await h.pi.fire("session_shutdown", h.ctx);

		await h.pi.fire("session_start", h.ctx);
		await sleep(5);
		const g = globalThis as Record<string, unknown>;
		assert.notEqual(g.__piCcTui, undefined, "presence re-declared");
		assert.ok(h.bus.listeners.size >= 1, "subscriptions re-established");
		assert.notDeepEqual(patchedMarkers(), [], "patches re-installed");
		// Thinking tip fires once per factory (module state), not per session.
		assert.equal(h.rec.notified.filter((n) => n.msg.includes("toggles collapsed thinking")).length, 1);
	} finally {
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// E6 — footer requeue cancellation + teardown resilience

test("E6: teardown cancels the pending footer requeue — no stale widget reinstall, no old-ctx access", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		assert.ok(countCalls(h.rec, "setWidget", "cc-status") >= 1);
		// Teardown BEFORE the macrotask fires.
		await h.pi.fire("session_shutdown", h.ctx);
		const callsAtTeardown = h.rec.calls.length;
		await sleep(10); // the cancelled requeue's slot
		assert.equal(h.rec.calls.length, callsAtTeardown, "cancelled requeue must not touch the UI later");
	} finally {
		h.dispose();
	}
});

test("command surface: exactly claude-statusline, claude-tui and notice are registered", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		assert.deepEqual([...h.pi.commands.keys()].sort(), ["claude-statusline", "claude-tui", "notice"]);
	} finally {
		h.dispose();
	}
});

test("E6b: a requeue firing after the panel turns the native footer on does not reinstall cc-status", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		// Toggle native footer while the enable-time requeue macrotask is
		// still pending: the callback's !showNativeFooter check must keep it
		// silent when it eventually fires.
		const answers: Array<string | undefined> = ["Native footer: off", undefined];
		(h.ctx as unknown as { ui: Record<string, unknown> }).ui.select = async () => answers.shift();
		await h.pi.commands.get("claude-tui")!.handler("", h.ctx);
		const widgetCalls = countCalls(h.rec, "setWidget", "cc-status");
		await sleep(10); // requeue macrotask fires here
		assert.equal(countCalls(h.rec, "setWidget", "cc-status"), widgetCalls, "stale requeue stayed silent");
	} finally {
		h.dispose();
	}
});

test("E6c: a throwing teardown step does not block the remaining releases", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		await sleep(5);
		assert.notDeepEqual(patchedMarkers(), []);
		// Make the header step throw (e.g. a stale host slot write).
		const ui = (h.ctx as unknown as { ui: Record<string, unknown> }).ui;
		const original = ui.setHeader as () => void;
		ui.setHeader = () => {
			throw new Error("stale host");
		};
		await h.pi.fire("session_shutdown", h.ctx);
		ui.setHeader = original;
		const g = globalThis as Record<string, unknown>;
		assert.equal(g.__piCcTui, undefined, "earlier step (presence) completed");
		assert.deepEqual(patchedMarkers(), [], "later steps (patches) completed despite the throw");
		assert.equal(h.bus.listeners.size, 0, "consumers unsubscribed despite the throw");
	} finally {
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// P1-2 step 1 (U1): cost / ctx% appear exactly once on the cc-status row.

const USAGE_BRANCH = [
	{
		type: "message",
		message: {
			role: "assistant",
			usage: { input: 26_000, output: 400, cacheRead: 3_000, cacheWrite: 0, cost: { total: 0.5 } },
		},
	},
] as never[];

const renderCcStatus = (h: Harness, width = 160): string => {
	const call = [...h.rec.calls].reverse().find((c) => c.method === "setWidget" && c.key === "cc-status" && typeof c.content === "function");
	assert.ok(call, "cc-status widget registered");
	const factory = call!.content as (tui: unknown, theme: unknown) => { render(w: number): string[] };
	const component = factory({ requestRender: () => {} }, { fg: (_c: string, s: string) => s, bold: (s: string) => s });
	return component.render(width).join("\n");
};

test("U-T2: right group present → pmStats drops its $/ctx segments (no double display)", async () => {
	const h = setup("tui", USAGE_BRANCH);
	try {
		h.bus.setWorkingStats("↑1.2k · ↓300 · R3k · $0.012 · 3% ctx");
		await h.pi.fire("session_start", h.ctx);
		await h.pi.fire("agent_start", h.ctx); // pmStats only paints while a run is live
		const line = renderCcStatus(h);
		assert.ok(line.includes("↑1.2k"), "token segment kept");
		assert.ok(line.includes("↓300"), "output segment kept");
		assert.ok(line.includes("R3k"), "cache segment kept");
		assert.ok(!line.includes("$0.012"), "core cost segment stripped");
		assert.ok(!line.includes("3% ctx"), "core ctx segment stripped");
		assert.ok(line.includes("Ctx"), "right group owns the ctx number");
		assert.ok(line.includes("$0.50"), "right group owns the cost number");
	} finally {
		h.dispose();
	}
});

test("U-T5: no usage replacement on screen → pmStats keeps its numbers", async () => {
	const h = setup();
	try {
		h.bus.setWorkingStats("↑1.2k · ↓300 · $0.012 · 3% ctx");
		await h.pi.fire("session_start", h.ctx); // empty branch → usage 0
		await h.pi.fire("agent_start", h.ctx);
		const line = renderCcStatus(h);
		assert.ok(line.includes("$0.012"), "no replacement holder → keep the number");
		assert.ok(line.includes("3% ctx"), "no replacement holder → keep ctx%");
	} finally {
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// P0-2 (spec C11): slot ownership across /claude-tui off→on and core footer
// rows through the real cc-footer widget.

test("C11: /claude-tui off restores stock slots; on re-owns them; no core re-install claims", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		const tui = h.pi.commands.get("claude-tui");
		assert.ok(tui);
		await tui.handler("", h.ctx); // toggle OFF
		const g = globalThis as Record<string, unknown>;
		assert.equal(g.__piCcTui, undefined, "presence withdrawn at off");
		// Actual slot restoration (not just presence): footer slot released
		// (setFooter(undefined)), both widgets removed.
		const footerCalls = h.rec.calls.filter((c) => c.method === "setFooter");
		assert.ok(footerCalls.some((c) => c.key === "undefined"), "footer slot released to stock");
		assert.ok(countCalls(h.rec, "setWidget", "cc-status") >= 1 && h.rec.calls.some((c) => c.method === "setWidget" && c.key === "cc-status" && c.content === undefined), "cc-status widget removed");
		assert.ok(h.rec.calls.some((c) => c.method === "setWidget" && c.key === "cc-footer" && c.content === undefined), "cc-footer widget removed");
		await tui.handler("", h.ctx); // toggle ON
		assert.notEqual(g.__piCcTui, undefined, "presence re-declared");
		assert.ok(h.rec.calls.filter((c) => c.method === "setWidget" && c.key === "cc-status" && c.content !== undefined).length >= 2, "cc-status re-installed");
	} finally {
		h.dispose();
	}
});

test("C11c: bare /claude-tui opens the settings menu when a picker exists; menu picks route to session setters", async () => {
	const h = setup();
	try {
		await h.pi.fire("session_start", h.ctx);
		const tui = h.pi.commands.get("claude-tui");
		assert.ok(tui);
		// Queue two answers: pick "CC replica: on" (toggles OFF), then Esc.
		const answers: Array<string | undefined> = ["CC replica: on", undefined];
		const titles: string[] = [];
		const ctxUi = (h.ctx as unknown as { ui: Record<string, unknown> }).ui;
		ctxUi.select = async (title: string, options: string[]) => {
			titles.push(title);
			assert.ok(!options.includes("Reroll spinner verb"), "root menu no longer offers the verb reroll");
			return answers.shift();
		};
		await tui.handler("", h.ctx);
		const g = globalThis as Record<string, unknown>;
		assert.equal(g.__piCcTui, undefined, "menu pick toggled the replica off");
		assert.equal(titles.length, 2, "menu re-rendered after the pick, then exited on Esc");
		assert.ok(h.rec.notified.some((n) => n.msg.includes("disabled")), "toggle notify fired");
	} finally {
		h.dispose();
	}
});

test("C11b: core display.footer rows render in the cc-footer widget (dim, before hints)", async () => {
	const h = setup();
	try {
		h.bus.snapshot.display = { footer: ["[core] observation-pack degraded (compat)"] };
		await h.pi.fire("session_start", h.ctx);
		const call = [...h.rec.calls].reverse().find((c) => c.method === "setWidget" && c.key === "cc-footer" && typeof c.content === "function");
		assert.ok(call, "cc-footer registered");
		const factory = call!.content as (tui: unknown, theme: unknown) => { render(w: number): string[] };
		const component = factory({ requestRender: () => {} }, { fg: (_c: string, s: string) => `<${s}>`, bold: (s: string) => s });
		const rows = component.render(100);
		const text = rows.join("\n");
		assert.ok(text.includes("observation-pack degraded"), "core footer row rendered");
		// Dim paint from the theme rides the line; hints stay after it.
		const coreIdx = rows.findIndex((r) => r.includes("observation-pack degraded"));
		const hintsIdx = rows.findIndex((r) => r.includes("bash mode"));
		assert.ok(coreIdx >= 0 && hintsIdx > coreIdx, "core row above the hints line");
	} finally {
		h.dispose();
	}
});

// ---------------------------------------------------------------------------
// Resolver wiring (spec 2026-11-03 DEC-S3, acceptance P2-3): the entry's
// registerToolRenderer callback flags a window-phase auto yield so the next
// session_start delivers the one-shot notice; other phases must NOT flag.

test("resolver wiring: window-phase auto yield flags the notice; user-off/never-active never do", async () => {
	const h = setup("tui");
	try {
		await h.pi.fire("session_start", h.ctx); // phase: active
		const renderers = (h.pi.pi as unknown as { toolRenderers?: Array<(name: string, next: () => unknown) => unknown> }).toolRenderers ?? [];
		const resolver = renderers.find((r) => typeof r === "function") as ((name: string, next: () => unknown) => unknown) | undefined;
		assert.ok(resolver, "resolver registered");
		const origDef = { renderCall: () => ({}), renderResult: () => ({}) };
		const next = () => origDef;

		// Active phase, auto prefs: plan exists (auto-yield depends on owner
		// detection; either way no flag is owed — a plan means CC, a
		// detection-based yield means toolRowsEnabled=false, not a window).
		await h.pi.fire("session_shutdown", h.ctx); // phase: window
		const out = resolver("bash", next);
		assert.equal(out, origDef, "window-phase auto yield returns next() verbatim");
		// The flag was raised: the next session_start must deliver exactly one
		// notice and never a second one on a later window cycle.
		await h.pi.fire("session_start", h.ctx);
		const notes = h.rec.notified.filter((n) => n.msg.includes("skipped during session switch"));
		assert.equal(notes.length, 1, "notice delivered once at setup");
		assert.equal(notes[0]!.level, "info");
		await h.pi.fire("session_shutdown", h.ctx);
		void resolver("bash", next);
		await h.pi.fire("session_start", h.ctx);
		assert.equal(h.rec.notified.filter((n) => n.msg.includes("skipped during session switch")).length, 1, "per-process-once");

		// user-off: the yield path must NOT flag (disable keeps slots clean).
		await h.pi.fire("session_shutdown", h.ctx);
		const commands = (h.pi.pi as unknown as { __c?: unknown }).__c;
		void commands;
		h.rec.notified.length = 0;
		// Drive disable via the registered /claude-tui command (off).
		const claudeTui = h.pi.commands.get("claude-tui");
		assert.ok(claudeTui, "/claude-tui registered");
		await claudeTui.handler("off", h.ctx);
		void resolver("bash", next); // user-off yield — must not flag
		await h.pi.fire("session_start", h.ctx); // re-enable
		assert.equal(h.rec.notified.filter((n) => n.msg.includes("skipped during session switch")).length, 0, "user-off yield never flags");
	} finally {
		h.dispose();
	}
});
