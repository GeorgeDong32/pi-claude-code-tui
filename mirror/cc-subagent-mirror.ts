import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assistantWhiteText, userMessageBar } from "../extensions/lib/cc-markdown.ts";
import { ccCall, ccResult, callArgsFor, createWidthCache, displayToolName, imageBlockOf, type CCTheme } from "../extensions/lib/cc-rows.ts";
import { attachMirrorMeta, MIRROR_ITEM_META, type MirrorItemMeta } from "../extensions/lib/cc-mirror-meta.ts";
import { createSessionTail } from "../extensions/lib/cc-mirror-tail.ts";
import { markdownThemeFrom, mirrorFooterRow, mirrorNoteRow, mirrorQueuedRow, mirrorStatusRow, mirrorThinkingRows, type MirrorModelInfo } from "../extensions/lib/cc-mirror-rows.ts";
import type { MirrorEvent, MirrorToolState, MirrorToolStatus } from "../extensions/lib/cc-mirror-transcript.ts";
import { createMirrorSession, parseMirrorStatus, type MirrorControls, type MirrorStatus } from "../extensions/lib/cc-mirror-session.ts";
import { gray } from "../extensions/lib/cc-style.ts";
import { clearExternalDock, publishExternalDock } from "../extensions/lib/external-dock.ts";
import { SPINNER_TICK_MS } from "../extensions/lib/spinner-shimmer.ts";
import { pickCompletionVerb, weightedVerbSample } from "../extensions/lib/spinner-verbs.ts";

// Launched on purpose by an Inspect plugin (`pi -ne -e <this package's entry> -e <this file>`), never auto-loaded.
const ENTRY = "cc-mirror";
const POLL_MS = 400;

type Session = ReturnType<typeof createMirrorSession>;
type Theme = CCTheme & { italic(s: string): string; underline(s: string): string; strikethrough(s: string): string };

interface MirrorState {
	session: Session | undefined;
	/** pi's own ctrl+o state, handed to every entry renderer as `expanded`. */
	expanded: boolean;
	/** The child's model as pi's registry knows it: what the status row prints and the window its context is measured against. */
	model: MirrorModelInfo | undefined;
}

// pi-tui runs render() outside any stack it can catch: one throwing row would take the whole mirror down.
const guarded = (component: Component): Component => {
	const wrapped: Component = {
		invalidate: component.invalidate?.bind(component),
		render: (width: number): readonly string[] => {
			try {
				return component.render(width);
			} catch {
				return [];
			}
		},
	};
	const meta = (component as unknown as Record<PropertyKey, unknown>)[MIRROR_ITEM_META];
	if (typeof meta === "function") Object.defineProperty(wrapped, MIRROR_ITEM_META, { value: meta, configurable: true, enumerable: false });
	return wrapped;
};

// cc-mirror-transcript.ts settles a known call by writing status and result into the same object and replaces the object otherwise, so all three are the key: pi re-renders the row on every frame, and ccCall/ccResult lay out once per width only while the same instances survive.
interface ToolRows {
	tool: MirrorToolState;
	status: MirrorToolStatus;
	result: MirrorToolState["result"];
	expanded: boolean;
	call: ReturnType<typeof ccCall>;
	rows: ReturnType<typeof ccResult> | undefined;
}

const buildToolRows = (theme: Theme, tool: MirrorToolState, expanded: boolean): ToolRows => {
	const name = displayToolName(tool.name);
	const call = ccCall(theme, name, callArgsFor(name, tool.args, undefined), tool.status);
	const rows = tool.result ? ccResult(theme, name, { content: tool.result.content, isError: tool.result.isError }, { expanded }, tool.result.isError, undefined, null) : undefined;
	return { tool, status: tool.status, result: tool.result, expanded, call, rows };
};

// pi re-renders every entry on a frame that follows a change, so each row reads the session state at render time.
export const renderMirror = (state: MirrorState, event: MirrorEvent, theme: Theme): Component => {
	switch (event.kind) {
		case "prompt":
		case "steer": {
			const cache = new Map<number, string[]>();
			const queued = event.kind === "steer" ? mirrorQueuedRow(theme, event.mode) : [];
			const component: Component = {
				invalidate: () => cache.clear(),
				render: (width: number): string[] => {
					let rows = cache.get(width);
					if (!rows) {
						rows = [...new Markdown(userMessageBar(event.text, width, gray), 0, 0, markdownThemeFrom(theme)).render(width), ...queued];
						cache.set(width, rows);
					}
					return rows;
				},
			};
			return component;
		}
		case "text": {
			const markdown = new Markdown(assistantWhiteText(event.text), 0, 0, markdownThemeFrom(theme));
			return { invalidate: () => markdown.invalidate(), render: (width: number) => markdown.render(width) };
		}
		case "thinking": {
			const byExpanded = [createWidthCache(), createWidthCache()];
			const component: Component = {
				invalidate: () => {
					for (const cache of byExpanded) cache.clear();
				},
				render: (width: number): string[] => {
					if (!state.session) return [];
					const expanded = state.session.thinkingExpanded;
					return byExpanded[expanded ? 1 : 0].serve(width, (w) => mirrorThinkingRows(theme, event.text, expanded, w));
				},
			};
			return attachMirrorMeta(component, (): MirrorItemMeta => ({ kind: "thinking", expanded: state.session?.thinkingExpanded === true }));
		}
		case "tool": {
			let built: ToolRows | undefined;
			const component: Component = {
				invalidate: () => {
					built = undefined;
				},
				render: (width: number): string[] => {
					const tool = state.session?.transcript.tools.get(event.toolCallId);
					if (!tool) return [];
					if (!built || built.tool !== tool || built.status !== tool.status || built.result !== tool.result || built.expanded !== state.expanded) built = buildToolRows(theme, tool, state.expanded);
					const rows = built.call.render(width);
					return built.rows ? [...rows, ...built.rows.render(width)] : rows;
				},
			};
			return attachMirrorMeta(component, (): MirrorItemMeta | undefined => {
				const tool = state.session?.transcript.tools.get(event.toolCallId);
				if (!tool) return undefined;
				return {
					kind: "tool",
					toolCallId: event.toolCallId,
					toolName: tool.name,
					args: tool.args,
					isPartial: tool.status === "running",
					isError: tool.result?.isError === true,
					result: tool.result,
					hasImage: imageBlockOf(tool.result) !== undefined,
					expanded: state.expanded,
				};
			});
		}
		case "turn-done":
		case "note":
			return { invalidate() {}, render: (width: number) => [truncateToWidth(event.kind === "note" ? mirrorNoteRow(theme, event.text) : theme.fg("dim", event.line), width, "…")] };
		default:
			return { invalidate() {}, render: () => [] };
	}
};

/** pi-subagents' steer and stop writers, by their module path inside the installed package. */
const loadControls = async (forkDir: string | undefined): Promise<MirrorControls | undefined> => {
	if (!forkDir) return undefined;
	try {
		const module = (await import(pathToFileURL(join(forkDir, "src/runs/background/control-channel.ts")).href)) as {
			requestAsyncSteer?: MirrorControls["steer"];
			requestAsyncStop?: MirrorControls["stop"];
		};
		if (typeof module.requestAsyncSteer !== "function" || typeof module.requestAsyncStop !== "function") return undefined;
		return { steer: (asyncDir, payload) => module.requestAsyncSteer!(asyncDir, payload), stop: (asyncDir, payload) => module.requestAsyncStop!(asyncDir, payload) };
	} catch {
		return undefined;
	}
};

export default function (pi: ExtensionAPI): void {
	const asyncDir = process.env.CC_MIRROR_ASYNC_DIR?.trim();
	if (!asyncDir) return;
	const indexRaw = process.env.CC_MIRROR_INDEX?.trim();
	const index = indexRaw ? Number(indexRaw) : undefined;
	const allowSteer = process.env.CC_MIRROR_ALLOW_STEER === "true";
	const allowStop = process.env.CC_MIRROR_ALLOW_STOP === "true";
	const readStatus = (): MirrorStatus | undefined => {
		try {
			return parseMirrorStatus(readFileSync(join(asyncDir, "status.json"), "utf8"), index);
		} catch {
			return undefined;
		}
	};
	const state: MirrorState = { session: undefined, expanded: false, model: undefined };
	let requestRender: () => void = () => {};
	const models = new Map<string, MirrorModelInfo>();
	const rememberModel = (ctx: ExtensionContext, model: { provider: string; id: string } | undefined): void => {
		if (!model) return;
		const key = `${model.provider}/${model.id}`;
		let info = models.get(key);
		if (!info) {
			info = { label: model.id, contextWindow: 0 };
			try {
				const found = ctx.modelRegistry.find(model.provider, model.id);
				if (found) info = { label: found.name || model.id, contextWindow: found.contextWindow || 0 };
			} catch {
				// A registry that cannot answer leaves the id and no window.
			}
			models.set(key, info);
		}
		state.model = info;
	};

	// Published before any session starts, so the package's setup sees it: the dock draws the status and footer rows and no statusline script runs.
	const instance = {};
	publishExternalDock({
		version: 1,
		instance,
		renderStatus: (width, theme, host): string[] => {
			requestRender = host.requestRender;
			return state.session ? mirrorStatusRow(theme as unknown as Theme, state.session.dock(), state.model, width, Date.now()) : [];
		},
		renderFooter: (width, theme, host): string[] => {
			requestRender = host.requestRender;
			return state.session ? [mirrorFooterRow(theme as unknown as Theme, state.session.dock(), width)] : [];
		},
	});

	pi.registerEntryRenderer<MirrorEvent>(ENTRY, (entry, options, theme) => {
		if (!entry.data) return undefined;
		state.expanded = options.expanded === true;
		return guarded(renderMirror(state, entry.data, theme as unknown as Theme));
	});
	pi.on("input", (event) => (state.session ? state.session.submit(event.text, event.streamingBehavior) : ({ action: "handled" } as const)));
	const timers: Array<ReturnType<typeof setInterval>> = [];
	pi.on("session_shutdown", () => {
		clearExternalDock(instance);
		for (const timer of timers) clearInterval(timer);
		timers.length = 0;
		state.session = undefined;
	});
	pi.on("session_start", async (_event, ctx: ExtensionContext) => {
		const status = readStatus();
		if (!status?.sessionFile) {
			ctx.ui.notify(`mirror: run ${status?.runId ?? asyncDir} has no session file to follow`);
			return;
		}
		const session = createMirrorSession({
			asyncDir,
			...(index === undefined || Number.isNaN(index) ? {} : { index }),
			allowSteer,
			allowStop,
			host: {
				appendEntry: (event) => pi.appendEntry(ENTRY, event),
				appendUsage: (record) => pi.appendUsage(record as Parameters<ExtensionAPI["appendUsage"]>[0]),
				notify: (message, type) => ctx.ui.notify(message, type),
			},
			tail: createSessionTail(status.sessionFile),
			readStatus,
			controls: await loadControls(process.env.CC_MIRROR_FORK_DIR?.trim()),
			pickRunVerb: weightedVerbSample,
			pickCompletionVerb,
		});
		state.session = session;
		let seenModel: string | undefined;
		const follow = (): void => {
			const { appended, settledTools } = session.pump();
			const model = session.transcript.model;
			const key = model ? `${model.provider}/${model.id}` : undefined;
			if (key !== seenModel) {
				seenModel = key;
				rememberModel(ctx, model);
			}
			if (appended > 0 || settledTools.length > 0) requestRender();
		};
		ctx.ui.onTerminalInput((data) => {
			if (data.endsWith("\r") && session.guardSubmit(ctx.ui.getEditorText())) return { consume: true };
			if (data === "\x14") {
				session.toggleThinking();
				requestRender();
				return { consume: true };
			}
			return undefined;
		});
		follow();
		timers.push(setInterval(follow, POLL_MS));
		// The spinner and the shimmer move only while frames keep coming, and only while the child is on a turn.
		timers.push(
			setInterval(() => {
				if (state.session?.animating()) requestRender();
			}, SPINNER_TICK_MS),
		);
		for (const timer of timers) timer.unref?.();
	});
}
