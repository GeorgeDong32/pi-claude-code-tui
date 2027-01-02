import type { MirrorEvent } from "./cc-mirror-transcript.ts";
import { createMirrorTranscript, reduceSessionEntry, type MirrorTranscriptDeps, type MirrorUsage } from "./cc-mirror-transcript.ts";
import type { TailRead } from "./cc-mirror-tail.ts";

export interface MirrorHost {
	appendEntry(event: MirrorEvent): void;
	appendUsage(record: { kind: "subagent"; provider: string; model: string; usage: unknown; note: string }): void;
	notify(message: string, type?: "info" | "warning" | "error"): void;
}

/** pi-subagents' control channel: the child's own process is the only writer of its session, so this is how the mirror talks to it. */
export interface MirrorControls {
	steer(asyncDir: string, payload: { message: string; mode: "steer" | "follow_up" | "auto"; targetIndex?: number; source: string }): string;
	stop(asyncDir: string, payload: { source: string }): string;
}

export interface MirrorStatus {
	runId: string;
	state: string;
	terminal: boolean;
	sessionFile: string;
	/** The agent's name alone: the label is the parent's free text and the pane title already shows it. */
	agent: string;
	title: string;
	/** Steer messages the child has not read yet; a child inside a long tool call reads them only when it returns. */
	steerPending: number;
	startedAt: number | undefined;
	endedAt: number | undefined;
}

export type MirrorPhase = "queued" | "running" | "idle" | "terminal" | "unavailable";

/** Everything the status row and the footer row draw, read off the run and the transcript at one moment. */
export interface MirrorDockView {
	phase: MirrorPhase;
	stateLabel: string;
	agent: string;
	model: { provider: string; id: string } | undefined;
	effort: string | undefined;
	usage: MirrorUsage;
	steerPending: number;
	canSteer: boolean;
	canStop: boolean;
	verb: string;
	/** The turn in progress so far, or the run so far while it is queued. */
	elapsedMs: number | undefined;
	/** The completion line of the last turn that took a second or more. */
	lastTurnLine: string | undefined;
	/** The whole run, once it ended. */
	runMs: number | undefined;
}

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Dict) : undefined);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

// pi-subagents' AsyncStatus.state; everything but queued and running has no live child to talk to.
const TERMINAL = new Set(["complete", "failed", "partial", "paused", "stopped", "rejected"]);

/** What the mirror needs from a run's status.json, for the run itself or for one child of it. */
export const parseMirrorStatus = (json: string, index: number | undefined): MirrorStatus | undefined => {
	let root: Dict;
	try {
		root = dict(JSON.parse(json))!;
	} catch {
		return undefined;
	}
	if (!root) return undefined;
	const steps = Array.isArray(root.steps) ? root.steps.map(dict) : [];
	const step = index === undefined ? undefined : steps[index];
	if (index !== undefined && !step) return undefined;
	// A run with several children has no transcript of its own; the root view names them, a child view follows one.
	const only = steps.length === 1 ? steps[0] : undefined;
	const viewed = step ?? only;
	const sessionFile = index === undefined ? text(root.sessionFile) || text(viewed?.sessionFile) : text(step!.sessionFile);
	const state = text(root.state) || text(viewed?.status);
	const agent = text(viewed?.agent) || "subagent";
	const named = viewed ? [agent, text(viewed.label)].filter(Boolean).join(" · ") : "";
	const title = named || (steps.length > 1 ? `${steps.length} steps` : "subagent");
	const steering = dict(root.steering);
	return {
		runId: text(root.runId),
		state,
		terminal: TERMINAL.has(state) || (step !== undefined && TERMINAL.has(text(step.status))),
		sessionFile,
		agent,
		title,
		steerPending: typeof steering?.pending === "number" ? steering.pending : 0,
		startedAt: num(root.startedAt),
		endedAt: num(root.endedAt),
	};
}

export interface MirrorSessionInput extends MirrorTranscriptDeps {
	asyncDir: string;
	index?: number;
	allowSteer: boolean;
	allowStop: boolean;
	host: MirrorHost;
	tail: { read(): TailRead };
	readStatus: () => MirrorStatus | undefined;
	controls: MirrorControls | undefined;
	now?: () => number;
	pickRunVerb?: () => string;
}

// pi's InputEventResult: "handled" means the mirror consumed the input and no agent turn starts.
const HANDLED = { action: "handled" } as const;

export const createMirrorSession = (input: MirrorSessionInput) => {
	const now = input.now ?? ((): number => Date.now());
	const pickRunVerb = input.pickRunVerb ?? ((): string => "Working");
	const transcript = createMirrorTranscript(input);
	// pi re-renders every docked row on a frame and the spinner tick requests a frame while the child is on a turn, so the rows never touch the disk: status.json is read when the session mounts and on every pump(), the mirror's 400ms poll. A change pi-subagents writes between two polls shows at the next one, 400ms later at most.
	let cachedStatus = input.readStatus();
	let thinkingExpanded = false;
	const mountedAt = now();
	let lastTurnLine: string | undefined;
	let runVerb = "";
	let verbFor: unknown = null;
	let runMs: number | undefined;

	/** New session lines become mirror entries; a tool result re-renders the row it belongs to instead of adding one. */
	const pump = (): { appended: number; settledTools: string[] } => {
		cachedStatus = input.readStatus();
		const read = input.tail.read();
		if (read.missing) return { appended: 0, settledTools: [] };
		let appended = 0;
		const settledTools: string[] = [];
		if (read.rewritten) {
			input.host.appendEntry({ kind: "note", text: "session file rewritten; showing what follows" });
			appended++;
		}
		for (const entry of read.entries) {
			for (const event of reduceSessionEntry(entry, transcript, input)) {
				if (event.kind === "tool-settled") {
					settledTools.push(event.toolCallId);
					continue;
				}
				if (event.kind === "usage") {
					input.host.appendUsage({ kind: "subagent", provider: event.provider, model: event.model, usage: event.usage, note: cachedStatus?.title ?? "" });
					continue;
				}
				if (event.kind === "turn-done") lastTurnLine = event.line;
				input.host.appendEntry(event);
				appended++;
			}
		}
		return { appended, settledTools };
	};

	/**
	 * pi runs its own slash commands before any input handler sees them, so the mirror has to refuse them at the key level:
	 * true when the editor's text must not be submitted.
	 */
	const guardSubmit = (editorText: string): boolean => {
		const body = editorText.trim();
		if (!body.startsWith("/") || body === "/stop") return false;
		input.host.notify(`mirror: only /stop is available here (${body.split(/\s+/)[0]} was not run).`);
		return true;
	};

	/** Everything typed here is answered here: pi-subagents carries it to the child, or the mirror says why it cannot. */
	const submit = (text: string, streamingBehavior?: "steer" | "followUp"): { action: "handled" } => {
		const status = input.readStatus();
		const body = text.trim();
		if (body === "/stop") {
			if (!input.allowStop) input.host.notify("Stopping is not allowed for this run (authority policy).");
			else if (!input.controls) input.host.notify("Stop is unavailable: pi-subagents' control channel was not found.");
			else if (!status || status.terminal) input.host.notify("The run is complete; there is nothing to stop.");
			else {
				input.controls.stop(input.asyncDir, { source: "cc-mirror" });
				input.host.notify("Stop requested.", "info");
			}
			return HANDLED;
		}
		if (body.startsWith("/")) {
			input.host.notify(`mirror: only /stop is available here (${body.split(/\s+/)[0]} was not run).`);
			return HANDLED;
		}
		if (!body) return HANDLED;
		if (!input.allowSteer) input.host.notify("This mirror is read-only: steering is not allowed for this run (authority policy).");
		else if (!input.controls) input.host.notify("Steering is unavailable: pi-subagents' control channel was not found.");
		else if (!status || status.terminal) input.host.notify(`The run is ${status?.state ?? "unavailable"}; nothing to steer.`);
		else {
			const mode = streamingBehavior === "followUp" ? "follow_up" : "steer";
			input.controls.steer(input.asyncDir, { message: body, mode, ...(input.index !== undefined ? { targetIndex: input.index } : {}), source: "cc-mirror" });
			transcript.sent.push(body);
			input.host.appendEntry({ kind: "steer", text: body, mode });
		}
		return HANDLED;
	};

	/** What the two docked rows draw, at `at` (the clock now, or the one a test fixed). */
	const dock = (at: number = now()): MirrorDockView => {
		const status = cachedStatus;
		const live = status !== undefined && !status.terminal && input.controls !== undefined;
		const phase: MirrorPhase = status === undefined ? "unavailable" : status.terminal ? "terminal" : status.state === "queued" ? "queued" : transcript.turn !== undefined ? "running" : "idle";
		let elapsedMs: number | undefined;
		if (phase === "running") {
			if (transcript.turn !== verbFor) {
				verbFor = transcript.turn;
				runVerb = pickRunVerb();
			}
			elapsedMs = Math.max(0, at - (transcript.turn?.startTs ?? status?.startedAt ?? transcript.startedTs ?? mountedAt));
		} else if (phase === "queued") {
			elapsedMs = Math.max(0, at - (status?.startedAt ?? transcript.startedTs ?? mountedAt));
		} else if (phase === "terminal") {
			// The run's length is read once: after it ended, status.json only keeps the last number.
			runMs ??= Math.max(0, (status?.endedAt ?? transcript.lastTs ?? at) - (status?.startedAt ?? transcript.startedTs ?? mountedAt));
		}
		return {
			phase,
			stateLabel: status?.state ?? "unknown",
			agent: status?.agent ?? "subagent",
			model: transcript.model,
			effort: transcript.effort,
			usage: transcript.usage,
			steerPending: status?.steerPending ?? 0,
			canSteer: live && input.allowSteer,
			canStop: live && input.allowStop,
			verb: runVerb,
			elapsedMs,
			lastTurnLine,
			runMs,
		};
	};

	return {
		transcript,
		pump,
		submit,
		guardSubmit,
		dock,
		// The running dot blinks only while frames keep coming.
		animating: (): boolean => transcript.turn !== undefined || cachedStatus?.state === "queued",
		get thinkingExpanded(): boolean {
			return thinkingExpanded;
		},
		toggleThinking: (): boolean => (thinkingExpanded = !thinkingExpanded),
	};
};
