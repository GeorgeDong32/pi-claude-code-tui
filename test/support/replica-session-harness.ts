/**
 * Recording fakes for ReplicaSession lifecycle tests and oracles: UiSlots, bridge,
 * patches, core-bus client, statusline factory, silence probe — pure lifecycle, no pi
 * runtime. The read model is the one seam tests cross: ONE fake reader is installed at
 * construction; steer it through `setHost` / `setUsage`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ReplicaSession, type ReplicaSessionDeps, type UiSlots } from "../../extensions/lib/replica-session.ts";
import type { StatuslineRunner } from "../../extensions/lib/statusline.ts";
import { createNoticeCenter } from "../../extensions/lib/cc-notices.ts";
import { readHostState, type HostState } from "../../extensions/lib/host-status.ts";
import { CORE_SNAPSHOT_KEY } from "../../extensions/lib/core-bus.ts";
import { setDiagSinkForTest, type DiagLevel } from "../../extensions/lib/diag.ts";

/** What the session diagnosed through `diag` since the fakes were imported: the test sink keeps every test off the real log. */
export const diagLog: Array<{ level: DiagLevel; message: string }> = [];
setDiagSinkForTest((level, message) => {
	diagLog.push({ level, message });
});

// The read model is the one seam tests cross: the harness installs ONE fake
// reader at construction; tests steer it through h.setHost / h.setUsage.
export const UNSET = Symbol.for("test.host-usage.unset");
export type HostPatch = Partial<HostState>;
export type HostFake = { patch: HostPatch | null; usage: unknown; throws: boolean; /** What an unreadable host throws; an Error when unset. */ thrown: unknown; thinking: (() => string) | null };

/** A collaboration point of `setup` that a test can make throw once (a one-shot fault). */
export type Fault = "bus" | "patches" | "editor" | "statusline";

/** What the host is left holding: derived from what the fakes recorded, last event per collaborator. */
export interface HostView {
	bridgeLast: "start" | "stop" | "dispose" | null;
	busOpen: boolean;
	patchesApplied: boolean;
	statuslinesLive: number;
	statuslinesDisposed: number;
	header: boolean;
	headerBuilt: number;
	headerDisposed: number;
	titles: number;
	editor: boolean;
	editorReleased: number;
	footer: boolean;
	statusWidget: boolean;
	footerWidget: boolean;
	/** `null` until the session set it. */
	workingVisible: boolean | null;
	/** Whether the session's own thinking label is on. */
	thinkingLabel: boolean;
	workingIndicatorResets: number;
	workingMessageResets: number;
	/** The phase the session wrote for its successor, if any. */
	snapshot: string | null;
}

export interface Recording {
	events: string[];
	widgetContent: Map<string, unknown>;
	/** The placement each live widget was registered with; null for the default. */
	widgetPlacement: Map<string, unknown>;
	headerFactory: ((tui: unknown, theme: unknown) => unknown) | null;
	headerBuilt: number;
	headerDisposed: number;
	titles: number;
	editorFactory: unknown;
	editorReleased: number;
	notified: Array<{ msg: string; level: string }>;
	footerSlot: unknown[];
	workingVisible: boolean | null;
	thinkingLabel: boolean;
	thinkingLabelText: string | null;
	editorAccent: string | null;
	patchThemeGetter: (() => ((c: string, s: string) => string) | null) | null;
	workingIndicatorResets: number;
	workingMessageResets: number;
}

export const PHASE_KEY = Symbol.for("pi-cc-tui.channelPhase");
export type Holder = { [PHASE_KEY]?: { phase: string } };


type ThemeLike = { fg(c: string, s: string): string; bold(s: string): string };

export interface SlotInputs {
	/** The session's branch, as pi would hand it to a usage point. */
	branch: unknown[];
}

export const makeSlots = (mode: "tui" | "rpc" = "tui", rec: Recording, theme: ThemeLike = { fg: (_c, s) => s, bold: (s) => s }, inputs: SlotInputs = { branch: [] }): UiSlots => ({
	mode,
	notify: (msg, level) => rec.notified.push({ msg, level }),
	setHeader: (factory) => {
		rec.events.push("setHeader");
		rec.headerFactory = factory as never;
		// pi builds the header eagerly; so does the harness, so the session's active header
		// is a real component whose dispose the harness counts.
		if (typeof factory === "function") {
			const component = factory({ requestRender: () => {} }, { fg: (_c: string, t: string) => t, bold: (t: string) => t }) as { dispose?: () => void };
			rec.headerBuilt++;
			const dispose = component.dispose?.bind(component);
			component.dispose = () => {
				rec.headerDisposed++;
				dispose?.();
			};
		}
	},
	setTitle: () => {
		rec.titles++;
		rec.events.push("setTitle");
	},
	setEditorComponent: (factory) => {
		rec.events.push("setEditorComponent");
		rec.editorFactory = factory;
		// pi builds the editor eagerly; so does the harness, so the session's
		// active editor is the injected fake.
		if (typeof factory === "function") factory({ requestRender: () => {} }, { fg: (_c: string, t: string) => t, bold: (t: string) => t }, {});
	},
	setWidget: (key, content, options) => {
		rec.events.push(`setWidget:${key}${content === undefined ? ":off" : ""}`);
		rec.widgetContent.set(key, content);
		if (content === undefined) rec.widgetPlacement.delete(key);
		else rec.widgetPlacement.set(key, options?.placement ?? null);
	},
	setFooter: (factory) => {
		rec.events.push(`setFooter${factory === undefined ? ":stock" : ""}`);
		rec.footerSlot.push(factory);
	},
	setWorkingVisible: (visible) => {
		rec.events.push(`setWorkingVisible:${visible}`);
		rec.workingVisible = visible;
	},
	setHiddenThinkingLabel: (label) => {
		rec.events.push("setHiddenThinkingLabel");
		rec.thinkingLabel = label !== undefined && label !== null;
		rec.thinkingLabelText = label ?? null;
	},
	setWorkingIndicator: () => {
		rec.events.push("setWorkingIndicator");
		rec.workingIndicatorResets++;
	},
	setWorkingMessage: () => {
		rec.events.push("setWorkingMessage");
		rec.workingMessageResets++;
	},
	theme,
	model: { name: "GLM 5.3", id: "glm-5.3", provider: "zai", contextWindow: 200_000 },
	cwd: "/tmp/proj",
	branch: () => inputs.branch,
	sessionId: () => "s-1",
});

export interface Harness {
	session: ReplicaSession;
	rec: Recording;
	slots: UiSlots;
	/** The same recording slots in rpc mode: what a non-TUI process hands the session. */
	rpc: UiSlots;
	deps: {
		events: string[];
		tools: Array<{ name: string; sourceInfo?: { source?: string } }>;
		statusline: { created: string[]; createdInProcess: number; createdCwds: string[]; disposed: number; requests: Array<[string, number]>; onUpdate: (() => void) | null; lines: string[]; persistentError: boolean };
		silence: number;
		boomBus?: boolean;
		boomPatches?: boolean;
		host: HostFake;
		editorText: string;
		/** The fake editor's getText throws while true. */
		editorThrows: boolean;
		poisonPi: boolean;
		faults: Set<Fault>;
	};
	agentDir: string;
	prefsPath: string;
	dispose: () => void;
	hostState(): HostView;
	setHost(patch: HostPatch): void;
	setUsage(usage: unknown): void;
	setBranch(entries: unknown[]): void;
}

export const setupSession = (over: { bareStatusline?: boolean; prefs?: string; owner?: string; thinkingPref?: boolean; noThinkingPrefDep?: boolean; boomBus?: boolean; boomPatches?: boolean; keepPhaseSnapshot?: boolean; noticeChip?: (t: unknown) => string; silenceResult?: boolean; theme?: ThemeLike; now?: () => number; bareHostRead?: boolean } = {}): Harness => {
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
		widgetPlacement: new Map(),
		headerFactory: null,
		headerBuilt: 0,
		headerDisposed: 0,
		titles: 0,
		editorFactory: null,
		editorReleased: 0,
		notified: [],
		footerSlot: [],
		workingVisible: null,
		thinkingLabel: false,
		thinkingLabelText: null,
		editorAccent: null,
		patchThemeGetter: null,
		workingIndicatorResets: 0,
		workingMessageResets: 0,
	};
	const depEvents: string[] = [];
	const statusline = { created: [] as string[], createdInProcess: 0, createdCwds: [] as string[], disposed: 0, requests: [] as Array<[string, number]>, onUpdate: null as (() => void) | null, lines: [] as string[], persistentError: false };
	const inputs: SlotInputs = { branch: [] };
	const tools = over.owner
		? [{ name: "read", sourceInfo: { source: over.owner } }]
		: [{ name: "read", sourceInfo: { source: "builtin" } }];
	const host: HostFake = { patch: null, usage: UNSET, throws: false, thrown: undefined, thinking: null };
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
			editorThrows: false,
			poisonPi: false,
			faults: new Set(),
		},
		agentDir,
		prefsPath,
		dispose: () => rmSync(agentDir, { recursive: true, force: true }),
		slots: makeSlots("tui", rec, over.theme, inputs),
		rpc: makeSlots("rpc", rec, over.theme, inputs),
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
				if (h.deps.boomBus || h.deps.faults.delete("bus")) throw new Error("boom: bus activate");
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
		editorFactory: ((_tui: unknown, _theme: unknown, _keybindings: unknown, accentOpenAnsi?: string) => {
			if (h.deps.faults.delete("editor")) throw new Error("boom: editor factory");
			rec.editorAccent = accentOpenAnsi ?? null;
			return {
				release: () => void (rec.editorReleased++),
				getText: () => {
					if (h.deps.editorThrows) throw new Error("boom: editor getText");
					return h.deps.editorText;
				},
			};
		}) as never,
		readHostState: (input) => {
			if (host.throws) throw host.thrown ?? new Error("stale bus");
			const store =
				host.usage === UNSET
					? input.store
					: host.usage === null
						? {}
						: { [CORE_SNAPSHOT_KEY]: { version: 2, onChange: () => () => {}, modes: { usage: host.usage } } };
			// The session's own pi flows through unless a test steers the thinking level itself.
			const base = readHostState({ ...input, pi: host.thinking ? { getThinkingLevel: host.thinking } : input.pi, store });
			return host.patch ? { ...base, ...host.patch } : base;
		},
		bridge: {
			start: (id) => depEvents.push(`bridge:start:${id}`),
			stop: () => depEvents.push("bridge:stop"),
			dispose: () => depEvents.push("bridge:dispose"),
		},
		patches: {
			applyAll: (fg) => {
				if (h.deps.boomPatches || h.deps.faults.delete("patches")) throw new Error("boom: patches apply");
				rec.patchThemeGetter = fg as () => ((c: string, s: string) => string) | null;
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
			if (h.deps.faults.delete("statusline")) throw new Error("boom: statusline factory");
			statusline.created.push(command);
			statusline.createdCwds.push(cwd);
			return {
				setOnUpdate: (cb: () => void) => {
					statusline.onUpdate = cb;
				},
				request: (input: string, width: number) => statusline.requests.push([input, width]),
				getRenderLines: () => statusline.lines,
				hasPersistentError: () => statusline.persistentError,
				dispose: () => {
					statusline.disposed++;
					statusline.onUpdate = null;
				},
			} as unknown as StatuslineRunner;
		},
		// SP2: the default command routes to the in-process source — the fake
		// records into the same `requests` well so the JSON-input assertions
		// below stay backend-agnostic.
		inProcessStatuslineFactory: (cwd) => {
			if (h.deps.faults.delete("statusline")) throw new Error("boom: in-process statusline factory");
			statusline.createdInProcess++;
			statusline.createdCwds.push(cwd);
			return {
				setOnUpdate: (cb: () => void) => {
					statusline.onUpdate = cb;
				},
				request: (input: string, width: number) => statusline.requests.push([input, width]),
				getRenderLines: () => statusline.lines,
				hasPersistentError: () => statusline.persistentError,
				dispose: () => {
					statusline.disposed++;
					statusline.onUpdate = null;
				},
			};
		},
		pickRunVerb: () => "Baking",
		pickCompletionVerb: () => "Baked",
		...(over.now ? { now: over.now } : {}),
	};
	// Without factories the session constructs the real StatuslineRunner / InProcessStatusline classes, the way it does under pi.
	if (over.bareStatusline === true) {
		delete deps.statuslineFactory;
		delete deps.inProcessStatuslineFactory;
	}
	if (over.noThinkingPrefDep === true) delete deps.thinkingPrefExplicit;
	if (over.bareHostRead === true) delete deps.readHostState;
	h.session = new ReplicaSession(deps);
	h.hostState = () => {
		const lastOf = (...labels: string[]): string | null => depEvents.filter((e) => labels.some((l) => e === l || e.startsWith(l))).at(-1) ?? null;
		return {
			bridgeLast: (lastOf("bridge:start", "bridge:stop", "bridge:dispose")?.split(":")[1] ?? null) as HostView["bridgeLast"],
			busOpen: lastOf("bus:activate", "bus:close") === "bus:activate",
			patchesApplied: lastOf("patches:apply", "patches:restore") === "patches:apply",
			statuslinesLive: statusline.created.length + statusline.createdInProcess - statusline.disposed,
			statuslinesDisposed: statusline.disposed,
			header: rec.headerFactory !== null && rec.headerFactory !== undefined,
			headerBuilt: rec.headerBuilt,
			headerDisposed: rec.headerDisposed,
			titles: rec.titles,
			editor: rec.editorFactory !== null && rec.editorFactory !== undefined,
			editorReleased: rec.editorReleased,
			footer: rec.footerSlot.at(-1) !== undefined,
			statusWidget: rec.widgetContent.get("cc-status") !== undefined,
			footerWidget: rec.widgetContent.get("cc-footer") !== undefined,
			workingVisible: rec.workingVisible,
			thinkingLabel: rec.thinkingLabel,
			workingIndicatorResets: rec.workingIndicatorResets,
			workingMessageResets: rec.workingMessageResets,
			snapshot: ((globalThis as unknown as Holder)[PHASE_KEY]?.phase as string | undefined) ?? null,
		};
	};
	h.setHost = (patch) => {
		host.patch = patch;
	};
	h.setUsage = (usage) => {
		host.usage = usage;
	};
	h.setBranch = (entries) => {
		inputs.branch = entries;
	};
	return h;
};
