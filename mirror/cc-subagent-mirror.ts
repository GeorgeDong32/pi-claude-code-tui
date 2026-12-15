import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assistantWhiteText, userMessageBar } from "../extensions/lib/cc-markdown.ts";
import { ccCall, ccResult, callArgsFor, displayToolName, type CCTheme } from "../extensions/lib/cc-rows.ts";
import { gray } from "../extensions/lib/cc-style.ts";
import { createSessionTail } from "../extensions/lib/cc-mirror-tail.ts";
import { markdownThemeFrom, mirrorHintRow, mirrorNoteRow, mirrorQueuedRow, mirrorThinkingRows } from "../extensions/lib/cc-mirror-rows.ts";
import type { MirrorEvent } from "../extensions/lib/cc-mirror-transcript.ts";
import { createMirrorSession, parseMirrorStatus, type MirrorControls, type MirrorStatus } from "../extensions/lib/cc-mirror-session.ts";

// Launched on purpose by an Inspect plugin (`pi -ne -e <this package's entry> -e <this file>`), never auto-loaded.
const ENTRY = "cc-mirror";
const POLL_MS = 400;

type Session = ReturnType<typeof createMirrorSession>;
type Theme = CCTheme & { italic(s: string): string; underline(s: string): string; strikethrough(s: string): string };

interface MirrorState {
	session: Session | undefined;
	/** pi's own ctrl+o state, handed to every entry renderer as `expanded`. */
	expanded: boolean;
}

// pi-tui runs render() outside any stack it can catch: one throwing row would take the whole mirror down.
const guarded = (component: Component): Component => ({
	invalidate: component.invalidate?.bind(component),
	render: (width: number): readonly string[] => {
		try {
			return component.render(width);
		} catch {
			return [];
		}
	},
});

const renderTool = (state: MirrorState, theme: Theme, toolCallId: string, width: number): string[] => {
	const tool = state.session?.transcript.tools.get(toolCallId);
	if (!tool) return [];
	const name = displayToolName(tool.name);
	const rows = ccCall(theme, name, callArgsFor(name, tool.args, undefined), tool.status).render(width);
	if (!tool.result) return rows;
	const result = ccResult(theme, name, { content: tool.result.content, isError: tool.result.isError }, { expanded: state.expanded }, tool.result.isError, undefined, null).render(width);
	return [...rows, ...result];
};

// pi re-renders every entry on a frame that follows a change, so each row reads the session state at render time.
const renderMirror = (state: MirrorState, event: MirrorEvent, theme: Theme): Component => {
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
			return { invalidate() {}, render: (width: number) => state.session ? mirrorThinkingRows(theme, event.text, state.session.thinkingExpanded, width) : [] };
		}
		case "tool": {
			return { invalidate() {}, render: (width: number) => renderTool(state, theme, event.toolCallId, width) };
		}
		case "note":
			return { invalidate() {}, render: (width: number) => [truncateToWidth(mirrorNoteRow(theme, event.text), width, "…")] };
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
	const state: MirrorState = { session: undefined, expanded: false };
	let requestRender: () => void = () => {};

	pi.registerEntryRenderer<MirrorEvent>(ENTRY, (entry, options, theme) => {
		if (!entry.data) return undefined;
		state.expanded = options.expanded === true;
		return guarded(renderMirror(state, entry.data, theme as unknown as Theme));
	});
	pi.on("input", (event) => (state.session ? state.session.submit(event.text, event.streamingBehavior) : ({ action: "handled" } as const)));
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
		});
		state.session = session;
		ctx.ui.setWidget("cc-mirror-hint", (tui, theme) => {
			requestRender = () => tui.requestRender();
			return { invalidate() {}, render: (width: number) => [mirrorHintRow(theme as unknown as Theme, session.hint(), width)] };
		});
		ctx.ui.onTerminalInput((data) => {
			if (/\r$/.test(data) && session.guardSubmit(ctx.ui.getEditorText())) return { consume: true };
			if (data === "\x14") {
				session.toggleThinking();
				requestRender();
				return { consume: true };
			}
			return undefined;
		});
		const follow = (): void => {
			const { appended, settledTools } = session.pump();
			if (appended > 0 || settledTools.length > 0 || session.animating()) requestRender();
		};
		follow();
		const timer = setInterval(follow, POLL_MS);
		timer.unref?.();
	});
}
