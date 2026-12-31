import { renderDiff } from "@earendil-works/pi-coding-agent";
import { CC_WHITE, expandKeyHint, GUTTER, RESET } from "./cc-style.ts";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { formatCcFileSize, formatDuration, formatPackedTokens } from "./format.ts";
import { isBuiltinToolName, planResolverTakeover, type ChannelPhase } from "./takeover-rules.ts";

// Read-only marker on the renderer object pi stores as toolDefinition: the compact
// projection folds only tools this resolver took over, never third-party renderers.
export const CC_TAKEN_OVER = Symbol.for("cc-tui.ccTakenOver");

const CC_CORE_FOLDABLE_TOOLS: ReadonlySet<string> = new Set(["obs_recall", "session_recall", "memory_consolidate"]);

// CC compact rows show durations as `1.8s` (one decimal below a minute), not the completion line's rounded `2s`.
export const compactDurationLabel = (ms: number): string => {
	const clamped = Math.max(0, ms);
	return clamped < 60_000 ? `${(clamped / 1000).toFixed(1)}s` : formatDuration(clamped);
};

const countResultLines = (result: unknown): number => {
	if (result === undefined || result === null) return 0;
	const text = textOfResult(result);
	if (!text.trim()) return 0;
	let lines = 1;
	for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines++;
	return lines;
};

// The one-line metric a compact row shows after `·`: durations for bash, concise write/edit/read facts, counts otherwise.
export const compactResultMetric = (toolName: string, result: unknown, durationMs: number | undefined, args?: unknown): string | undefined => {
	if (toolName === "bash" || toolName === "powershell") {
		if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) return compactDurationLabel(durationMs);
		const lines = countResultLines(result);
		return lines > 0 ? `${lines} lines` : "done";
	}
	if (toolName === "read" && imageBlockOf(result) !== undefined) return "image";
	if (toolName === "edit") {
		const diff = (result as { details?: { diff?: unknown } } | null | undefined)?.details?.diff;
		if (typeof diff !== "string") return "updated";
		let added = 0;
		let removed = 0;
		for (const line of diff.split("\n")) {
			if (line.startsWith("+") && !line.startsWith("+++")) added++;
			else if (line.startsWith("-") && !line.startsWith("---")) removed++;
		}
		if (added > 0 && removed > 0) return `+${added}/-${removed}`;
		if (added > 0) return `+${added}`;
		if (removed > 0) return `-${removed}`;
		return "updated";
	}
	if (toolName === "write") {
		const content = (args as { content?: unknown } | null | undefined)?.content;
		if (typeof content !== "string") return "wrote";
		const lines = countLinesBetween(content, 0, trimmedEndIndex(content));
		return lines > 0 ? `${lines} lines` : "wrote";
	}
	if (toolName === "session_recall") {
		const hits = (result as { details?: { hits?: unknown } } | null | undefined)?.details?.hits;
		if (typeof hits === "number" && Number.isFinite(hits) && hits >= 0) return `${hits} ${hits === 1 ? "hit" : "hits"}`;
	}
	if (toolName === "obs_recall") {
		const prefix = obsRecallPrefix(result);
		if (prefix !== null) {
			const structured = parseObsDetails((result as { details?: unknown } | null | undefined)?.details);
			if (structured !== null) return `${structured.lines} lines`;
			const text = textOfResult(result);
			const bodyLines = countLinesBetween(text, prefix.bodyStart, trimmedEndIndex(text));
			return bodyLines > 0 ? `${bodyLines} lines` : undefined;
		}
	}
	const lines = countResultLines(result);
	if (lines <= 0) return undefined;
	if (toolName === "grep" || toolName === "web_search" || toolName === "tool_search") return `${lines} matches`;
	if (toolName === "find" || toolName === "glob") return `${lines} files`;
	if (toolName === "ls") return `${lines} entries`;
	return `${lines} lines`;
};
import type { ToolParamSchema } from "./tool-summary.ts";
import { summarizeArgs } from "./tool-summary.ts";

import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const strArg = (v: unknown): string => (typeof v === "string" ? v : "");
export const collapseCommand = (cmd: string): string => {
	const first = (cmd.split("\n")[0] ?? "").replace(/\r$/, "");
	return cmd.includes("\n") ? `${first} …` : first;
};

export const textOfResult = (result: unknown): string => {
	const content = (result as { content?: Array<{ type?: string; text?: string }> }).content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((c) => c && c.type === "text" && typeof c.text === "string")
		.map((c) => c.text as string)
		.join("\n")
		// Windows programs end their lines with CRLF; a rendered row must not carry the carriage return.
		.replace(/\r\n/g, "\n");
};

// pi sniffs magic bytes (not the extension) and attaches the image block beside a one-line note.
export const imageBlockOf = (result: unknown): { type: "image" } | undefined => {
	const content = (result as { content?: unknown } | null | undefined)?.content;
	if (!Array.isArray(content)) return undefined;
	return content.find((c) => c != null && typeof c === "object" && (c as { type?: unknown }).type === "image") as
		| { type: "image" }
		| undefined;
};

// Slice of pi's ToolRenderContext (not exported from the package root); older pi has no `state`.
export interface ToolRenderContextLike {
	readonly args?: unknown;
	readonly cwd?: string;
	readonly state?: Record<string, unknown>;
}

const IMAGE_BYTES_KEY = "ccReadImageBytes";

// pi's details carry no original size (CC has output.file.originalSize) and the image block is resized base64, hence the stat; a failed stat memoizes as null.
export const readImageBytes = (ctx: ToolRenderContextLike | undefined): number | undefined => {
	const state = ctx?.state;
	if (!state) return undefined;
	if (IMAGE_BYTES_KEY in state) {
		const cached = state[IMAGE_BYTES_KEY];
		return typeof cached === "number" ? cached : undefined;
	}
	const raw = (ctx.args as { path?: unknown } | null | undefined)?.path;
	let bytes: number | null = null;
	if (typeof raw === "string" && raw !== "") {
		const expanded = raw === "~" || raw.startsWith("~/") || raw.startsWith("~\\") ? `${homedir()}${raw.slice(1)}` : raw;
		try {
			bytes = statSync(resolve(ctx.cwd ?? process.cwd(), expanded)).size;
		} catch {
			bytes = null;
		}
	}
	state[IMAGE_BYTES_KEY] = bytes;
	return bytes ?? undefined;
};

export interface CCTheme {
	fg(color: string, s: string): string;
	bold(s: string): string;
}

// CC call-row clamp (BashTool/UI.tsx): one visual line — 160 chars, ellipsis, whole tail cut.
export const CLAMP_CALL_ARGS_CHARS = 160;
export const clampCallSummary = (text: string): string =>
	text.length > CLAMP_CALL_ARGS_CHARS ? `${text.slice(0, CLAMP_CALL_ARGS_CHARS - 1)}…` : text;

export const builtinCallArgs: Record<string, (a: Record<string, unknown>) => string> = (() => {
	const shortText = (v: unknown, max = 60): string => {
		const t = strArg(v).replace(/\s+/g, " ").trim();
		return t.length > max ? `${t.slice(0, max - 1)}…` : t;
	};
	const builtins: Record<string, (a: Record<string, unknown>) => string> = {
	read: (a) => strArg(a.path),
	bash: (a) => clampCallSummary(collapseCommand(strArg(a.command))),
	grep: (a) => {
		const p = strArg(a.pattern);
		const path = strArg(a.path);
		return path ? `${p} in ${path}` : p;
	},
	find: (a) => {
		const p = strArg(a.pattern);
		const path = strArg(a.path);
		return path ? `${p} in ${path}` : p;
	},
	ls: (a) => strArg(a.path) || ".",
	write: (a) => strArg(a.path),
	edit: (a) => strArg(a.path),
	session_recall: (a) => [shortText(a.query, 40), a.since ? `since ${strArg(a.since)}` : ""].filter(Boolean).join(" · "),
	memory_consolidate: (a) => {
		const ops = a.operations as unknown[] | undefined;
		return ops?.length ? `${ops.length} ops` : shortText(a.reason, 40);
	},
	obs_recall: (a) => {
		const id = typeof a.id === "string" && a.id ? (a.id.length <= 16 ? a.id : a.id.slice(0, 16)) : "obs_?";
		const off = typeof a.offset === "number" && a.offset > 0 ? `+${(a.offset / 1024).toFixed(1)}KB` : "start";
		return `${id} · ${off}`;
	},
	};
	return builtins;
})();

const DISPLAY_TOOL_NAMES: Record<string, string> = {
	obs_recall: "Recall Observation",
};

export const displayToolName = (name: string): string => DISPLAY_TOOL_NAMES[name] ?? name;

const OBS_HEADER_LINE = /^\[obs_recall id=(obs_[0-9a-f]+) offset=(-?\d+) next_offset=(-?\d+) eof=(true|false)\]$/;
const OBS_CHUNK_LINE = /^\[chunk_bytes=(\d+) chunk_lines=(\d+); use next_offset to continue\]$/;

function humanBytesDisplay(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0B";
	const units = ["B", "KB", "MB", "GB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${unit === 0 ? Math.round(value) : value.toFixed(1)}${units[unit]}`;
}

function recallOffsetLabel(offset: number): string {
	return offset > 0 ? `+${humanBytesDisplay(offset)}` : "start";
}

function humanRecallHeader(v: { bytes: number; lines: number; offset: number; nextOffset: number; eof: boolean }): string {
	return v.eof
		? `${humanBytesDisplay(v.bytes)} · ${v.lines} lines · ${recallOffsetLabel(v.offset)}→${recallOffsetLabel(v.nextOffset)} · end ✓`
		: `${humanBytesDisplay(v.bytes)} · ${v.lines} lines · ${recallOffsetLabel(v.offset)}→+${humanBytesDisplay(v.nextOffset)} · more ▸`;
}

function parseObsDetails(details: unknown): { bytes: number; lines: number; offset: number; nextOffset: number; eof: boolean } | null {
	if (details == null || typeof details !== "object") return null;
	const d = details as Record<string, unknown>;
	if (typeof d.id !== "string" || d.id.length === 0) return null;
	const finiteNonNegative = (v: unknown): number | null =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
	const bytes = finiteNonNegative(d.bytes);
	const lines = finiteNonNegative(d.lines);
	const offset = finiteNonNegative(d.offset);
	const nextOffset = finiteNonNegative(d.nextOffset);
	if (bytes === null || lines === null || offset === null || nextOffset === null) return null;
	if (typeof d.eof !== "boolean") return null;
	return { bytes, lines, offset, nextOffset, eof: d.eof };
}

export interface ObsRecallDisplayView {
	header: string | null;
	text: string;
}

/** The human header and where the body starts inside the result's own text: slices of that text, never a copy of it. */
export interface ObsRecallPrefix {
	readonly header: string;
	/** The first text line when it survives although the second one is dropped. */
	readonly lead: string | null;
	readonly bodyStart: number;
}

export const obsRecallDisplayView = (result: unknown): ObsRecallDisplayView => {
	const raw = textOfResult(result);
	const prefix = obsRecallPrefix(result);
	if (!prefix) return { header: null, text: raw };
	return { header: prefix.header, text: `${prefix.header}\n${prefix.lead === null ? "" : `${prefix.lead}\n`}${raw.slice(prefix.bodyStart)}` };
};

export const obsRecallPrefix = (result: unknown): ObsRecallPrefix | null => {
	const raw = textOfResult(result);
	const structured = parseObsDetails((result as { details?: unknown } | null | undefined)?.details);
	if (structured !== null) {
		return { header: humanRecallHeader(structured), ...obsRecallBody(raw, (_index, line) => OBS_HEADER_LINE.test(line) || OBS_CHUNK_LINE.test(line)) };
	}
	const firstBreak = raw.indexOf("\n");
	if (firstBreak < 0) return null;
	const secondBreak = raw.indexOf("\n", firstBreak + 1);
	const headerMatch = OBS_HEADER_LINE.exec(raw.slice(0, firstBreak));
	const chunkMatch = OBS_CHUNK_LINE.exec(raw.slice(firstBreak + 1, secondBreak < 0 ? undefined : secondBreak));
	if (!headerMatch || !chunkMatch) return null;
	const [, , offsetRaw, nextOffsetRaw, eofRaw] = headerMatch;
	const [, bytesRaw, chunkLinesRaw] = chunkMatch;
	return {
		header: humanRecallHeader({
			bytes: Number(bytesRaw),
			lines: Number(chunkLinesRaw),
			offset: Number(offsetRaw),
			nextOffset: Number(nextOffsetRaw),
			eof: eofRaw === "true",
		}),
		...obsRecallBody(raw, () => true),
	};
};

// Which of the first two lines go, as offsets into the text: the body is what remains after them,
// minus one leading newline.
function obsRecallBody(raw: string, drop: (index: number, line: string) => boolean): { lead: string | null; bodyStart: number } {
	const firstBreak = raw.indexOf("\n");
	const first = firstBreak < 0 ? raw : raw.slice(0, firstBreak);
	const secondBreak = firstBreak < 0 ? -1 : raw.indexOf("\n", firstBreak + 1);
	const second = firstBreak < 0 ? "" : secondBreak < 0 ? raw.slice(firstBreak + 1) : raw.slice(firstBreak + 1, secondBreak);
	const pastNewline = (at: number): number => (raw.charCodeAt(at) === 10 ? at + 1 : at);
	const afterSecond = secondBreak < 0 ? raw.length : pastNewline(secondBreak + 1);
	if (drop(0, first)) {
		if (firstBreak < 0) return { lead: null, bodyStart: raw.length };
		return { lead: null, bodyStart: drop(1, second) ? afterSecond : pastNewline(firstBreak + 1) };
	}
	if (firstBreak < 0 || !drop(1, second)) return { lead: null, bodyStart: first === "" ? 1 : 0 };
	if (first === "") return { lead: null, bodyStart: afterSecond };
	return { lead: first, bodyStart: secondBreak < 0 ? raw.length : secondBreak + 1 };
}

export interface PackedEventSite {
	readonly tool: string;
	readonly id: string;
	readonly avoidedTokens: number;
}

export const packedEventSummary = (sites: readonly PackedEventSite[]): string => {
	const tokens = sites.reduce((sum, site) => sum + Math.max(0, Math.round(site.avoidedTokens)), 0);
	return sites.length > 1 ? `${sites.length} results · ${formatPackedTokens(tokens)} tokens avoided` : `${sites[0]!.tool} · ${formatPackedTokens(tokens)} tokens avoided`;
};

export const packedEventRows = (theme: CCTheme, sites: readonly PackedEventSite[], width: number): string[] => {
	if (sites.length === 0) return [];
	const call = ccCall(theme, "Observation Packed", packedEventSummary(sites), "success").render(width)[0] ?? "";
	const latest = sites[sites.length - 1]!;
	const idTag = latest.id.length > 16 ? `${latest.id.slice(0, 16)}…` : latest.id;
	const detail = `${theme.fg("dim", GUTTER)}${theme.fg("toolOutput", `${idTag} · recall via obs_recall`)}`;
	return [truncateToWidth(call, width, "…"), truncateToWidth(detail, width, "…")];
};

export const callArgsFor = (
	name: string,
	args: unknown,
	schemaFor?: (name: string) => import("./tool-summary.ts").ToolParamSchema | undefined,
): string => {
	if (name === "subagent") return subagentCallSummary((args ?? {}) as Record<string, unknown>);
	const subagentTool = subagentToolCallArgs[name];
	if (subagentTool) return subagentTool((args ?? {}) as Record<string, unknown>);
	const summarize = builtinCallArgs[name];
	if (summarize) return summarize((args ?? {}) as Record<string, unknown>);
	const generic = summarizeArgs(args, schemaFor?.(name));
	if (generic !== "") return clampCallSummary(generic);
	return clampCallSummary(JSON.stringify(args ?? {}));
};

// CC AgentTool/UI.tsx:411 — headline = agent type + human description; mode words stay out.
const shortLane = (key: string): string => key.split(".").pop() || key;

const excerptLine = (text: string, max: number): string => {
	let clean = text.replace(/\s+/g, " ").trim();
	clean = clean.replace(/(?:[\\/][\w@.-]+){3,}/g, (m) => `…/${m.split(/[\\/]/).filter(Boolean).pop()}`);
	clean = clean.replace(/~\/[\w@.-]+/g, (m) => `…/${m.slice(2)}`);
	clean = clean.replace(/^(READ[- ]?ONLY|只读)\s*[:：]?\s*/i, "");
	if (!clean) return "";
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const lanesOfWorkflow = (script: string): Array<{ key: string; agent: string; task: string }> => {
	const lanes: Array<{ key: string; agent: string; task: string }> = [];
	const flat = script.replace(/\$\{[^{}]*\}/g, " ");
	for (const m of flat.matchAll(/\{([^{}]*)\}/g)) {
		const body = m[1]!;
		const field = (name: string): string =>
			body.match(new RegExp(`\\b${name}\\s*:\\s*(["'])([^"\\n]+?)\\1`))?.[2] ?? "";
		const key = field("key");
		const agent = field("agent");
		const task = field("task");
		if (key || agent || task) lanes.push({ key, agent, task });
	}
	return lanes;
};

// pi-subagents >= 0.90 lets the model nest the fields in one `args` container and lifts them before executing; the row summarizes the lifted shape.
export const liftSubagentArgs = (args: Record<string, unknown>): Record<string, unknown> => {
	const inner = args.args;
	const plain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
	if (!plain(inner)) return args;
	const workflow = args.workflow;
	const workflowCall = workflow !== undefined && workflow !== "null" && workflow !== false && workflow !== "false";
	if (workflowCall || (plain(args.options) && args.options.script !== undefined)) return args;
	const { args: _args, ...rest } = args;
	const blank = (v: unknown): boolean => v === true || v === "true" || v === null || v === "null" || (plain(v) && Object.keys(v).length === 0);
	const kept = Object.fromEntries(Object.entries(rest).filter(([key, value]) => !(Object.hasOwn(inner, key) && blank(value))));
	return { ...inner, ...kept };
};

const agentHeadline = (agent: string, task: string, fallback: string): string => {
	const who = agent ? shortLane(agent) : shortLane(fallback);
	const what = excerptLine(task, 20);
	return !what || what === who ? who : `${who} · ${what}`;
};

// Several lanes at once read as who × how many, then the first tasks; the rest folds into a count.
const lanesHeadline = (lanes: Array<{ key: string; agent: string; task: string }>): string => {
	if (lanes.length === 0) return "workflow";
	if (lanes.length === 1) return agentHeadline(lanes[0]!.agent, lanes[0]!.task, lanes[0]!.key);
	const agents = [...new Set(lanes.map((lane) => lane.agent).filter(Boolean))];
	const head = agents.length === 1
		? `${lanes.length}×${shortLane(agents[0]!)}`
		: agents.length > 1 ? agents.map((a) => shortLane(a)).join("+") : `${lanes.length} agents`;
	const body = lanes
		.slice(0, 2)
		.map((lane) => excerptLine(lane.task, 20) || shortLane(lane.key))
		.join(" · ");
	const rest = lanes.length > 2 ? ` · +${lanes.length - 2}` : "";
	return `${head} · ${body}${rest}`;
};

// pi-subagents (post-v0.90.0) launches a parallel batch as `tasks: [{ agent, task, label? }]` on the `subagent` tool.
const launchTasks = (value: unknown): Array<{ key: string; agent: string; task: string }> | undefined => {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	return value.map((item) => {
		const entry = (item ?? {}) as Record<string, unknown>;
		const str = (v: unknown): string => (typeof v === "string" ? v : "");
		return { key: str(entry.label), agent: str(entry.agent), task: str(entry.task) };
	});
};

export const subagentCallSummary = (rawArgs: Record<string, unknown>): string => {
	const args = liftSubagentArgs(rawArgs);
	const str = (v: unknown): string => (typeof v === "string" ? v : "");
	if (str(args.action)) {
		const target = str(args.agent) || str(args.id) || str(args.runId);
		return target ? `${str(args.action)} ${shortLane(target)}` : str(args.action);
	}
	const tasks = launchTasks(args.tasks);
	if (tasks) return lanesHeadline(tasks);
	const description = str(args.label);
	if (description) return excerptLine(description, 20);
	const agent = str(args.agent);
	if (agent) return agentHeadline(agent, str(args.task), agent);
	const inlineScript = str(args.workflowScript);
	if (inlineScript) return lanesHeadline(lanesOfWorkflow(inlineScript));
	const scriptPath = str(args.workflowScriptPath);
	if (scriptPath) return `workflow ${scriptPath.split(/[\\/]/).pop() || scriptPath}`;
	return JSON.stringify(args);
};

const shortId = (value: unknown): string => (typeof value === "string" ? value.slice(0, 8) : "");
const shortIds = (value: unknown): string => (Array.isArray(value) ? value.map(shortId).filter(Boolean).join(", ") : "");
const waitDuration = (ms: unknown): string => {
	if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.round((ms % 60_000) / 1000);
	return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
};
const withNote = (target: string, text: string): string => (target && text ? `${target} · ${text}` : target || text);

// The typed tools pi-subagents split out of `subagent` (post-v0.90.0). The tool name is already the verb, so the
// row shows what tells calls apart: the run — as short as the host's own row prints it — then the message.
export const subagentToolCallArgs: Record<string, (rawArgs: Record<string, unknown>) => string> = {
	subagent_steer: (a) => withNote(shortId(a.id), excerptLine(strArg(a.message), 40)),
	subagent_resume: (a) => withNote(shortId(a.id), excerptLine(strArg(a.message), 40)),
	subagent_reply: (a) => withNote(shortId(a.replyTo), excerptLine(strArg(a.message), 40)),
	subagent_stop: (a) => [a.interrupt === true ? "interrupt" : "", shortIds(a.ids)].filter(Boolean).join(" "),
	subagent_wait: (a) => withNote(shortId(a.id) || (a.all === true ? "all" : ""), waitDuration(a.timeoutMs)),
	subagent_status: (a) => [strArg(a.view), shortId(a.id)].filter(Boolean).join(" "),
	subagent_agents: (a) => (strArg(a.agent) ? shortLane(strArg(a.agent)) : strArg(a.search) ? `search ${excerptLine(strArg(a.search), 40)}` : "list"),
	subagent_workflow: (a) => {
		const file = strArg(a.file);
		const name = strArg(a.name);
		const head = file
			? file.split(/[\\/]/).pop() || file
			: name || (strArg(a.script) ? lanesHeadline(lanesOfWorkflow(strArg(a.script))) : "(script)");
		return a.validate === true ? `${head} · validate` : head;
	},
};

// CC ToolUseLoader.tsx: the running dot is dim and blinks; resolved dots take the success/error tokens.
export type CCDotStatus = "running" | "success" | "error";
const DOT_COLOR: Record<CCDotStatus, string> = {
	running: "dim",
	success: "success",
	error: "error",
};
export const dotStatus = (rctx?: { isError?: boolean; isPartial?: boolean }): CCDotStatus => {
	if (rctx?.isError) return "error";
	if (rctx?.isPartial === false) return "success";
	return "running";
};

export const blinkGlyph = (status: CCDotStatus, now: number): string =>
	status === "running" && Math.floor(now / 600) % 2 === 1 ? " " : "⏺";

// The badge renders dim between name and args, as CC's MCP userFacingName suffix (`server - tool (MCP)`).
// pi-tui renders every row of the transcript on every frame. A settled row depends on the width alone, so it is
// laid out once per width; a running row blinks with the clock and is laid out per frame.
export const ccCall = (theme: CCTheme, name: string, args: string, status: CCDotStatus, now?: number, badge?: string) => {
	const settled = createWidthCache();
	const row = (width: number): string[] => {
		const white = CC_WHITE;
		const badgeText = badge ? ` ${theme.fg("dim", badge)}` : "";
		const head = `${theme.fg(DOT_COLOR[status], blinkGlyph(status, now ?? Date.now()))} ${white}${theme.bold(name)}${badgeText}(`;
		const avail = Math.max(1, width - visibleWidth(head) - 1);
		const shown = truncateToWidth(args, avail, "…");
		// pi-tui's main screen throws on a row wider than the terminal; a long MCP name alone can outrun a narrow pane.
		return [truncateToWidth(`${head}${shown})${RESET}`, width, "…")];
	};
	return {
		invalidate() {
			settled.clear();
		},
		render(width: number): string[] {
			return status === "running" ? row(width) : settled.serve(width, row);
		},
	};
};

export const ccThenRunCall = (theme: CCTheme, call: ReturnType<typeof ccCall>, command: unknown): ReturnType<typeof ccCall> => {
	if (typeof command !== "string" || command.trim() === "") return call;
	const settled = createWidthCache();
	const tail = (width: number): string[] => {
		const badge = truncateToWidth(command, Math.max(1, width - 4), "…");

		// Theme.fg reads instance state; keep its receiver attached.
		return [truncateToWidth(`  ${theme.fg("dim", `↳ then_run: ${badge}`)}`, width, "…")];
	};
	return {
		invalidate() {
			call.invalidate();
			settled.clear();
		},
		render(width: number): string[] {
			return [...call.render(width), ...settled.serve(width, tail)];
		},
	};
};

export const MAX_RESULT_ROWS = 3;

// Display mirror of core's `canonicalizeMcpShape` (lib/mcp-shape.ts), kept in sync by the shared-sample test:
// native1/native2/proxy/direct/bare shapes → `server - tool`, non-MCP → null; the dim `(MCP)` badge is added by the call row.
const MCP_NAME = /^(?:mcp__|mcp_)([A-Za-z0-9_-]+)__(.+)$/;
const MCP_NAME_FALLBACK = /^(?:mcp__|mcp_)([A-Za-z0-9_-]+)_(.+)$/;
const DIRECT_NAME = /^([a-z][a-z0-9]*)_[a-z][a-z0-9_]*$/i;

const EMPTY_SERVERS: ReadonlySet<string> = new Set();
let directServersCache: { raw: string; set: ReadonlySet<string> } | null = null;
const directKnownServers = (): ReadonlySet<string> => {
	const raw = process.env.PI_CORE_MCP_DIRECT_SERVERS;
	if (!raw) return EMPTY_SERVERS;
	if (directServersCache?.raw === raw) return directServersCache.set;
	const set = new Set(
		raw
			.split(",")
			.map((s) => s.trim().toLowerCase())
			.filter(Boolean),
	);
	directServersCache = { raw, set };
	return set;
};

export const mcpDisplayName = (name: string, args?: unknown): string | null => {
	const proxyTarget =
		name === "mcp" && args != null && typeof args === "object" && !Array.isArray(args)
			? (args as Record<string, unknown>).tool
			: "";
	const raw = name === "mcp" && typeof proxyTarget === "string" && proxyTarget !== "" ? proxyTarget : name;
	const m = MCP_NAME.exec(raw) ?? MCP_NAME_FALLBACK.exec(raw);
	if (m) return `${m[1]} - ${m[2]}`;
	const direct = DIRECT_NAME.exec(raw);
	if (direct && directKnownServers().has(direct[1]!.toLowerCase())) {
		return `${direct[1]} - ${raw.slice(direct[1]!.length + 1)}`;
	}
	return null;
};

export const mcpServerName = (name: string, args?: unknown): string | null => {
	const display = mcpDisplayName(name, args);
	if (display === null) return null;
	const separator = display.indexOf(" - ");
	return separator < 0 ? null : display.slice(0, separator);
};

export const mcpArgsSummary = (args: unknown): string => {
	if (args == null || typeof args !== "object" || Array.isArray(args)) return "";
	const pairs = Object.entries(args as Record<string, unknown>)
		.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
		.join(" ");
	return pairs.length > 80 ? `${pairs.slice(0, 77)}…` : pairs;
};

// pi's render() reuses the tree updateDisplay built, and every updateDisplay constructs a fresh result envelope, so a reference-keyed memo never hits; the width cache absorbs resize rewraps.
export const GUTTER_CONT = "     ";

export const gutterWrapRows = (logicalLines: readonly string[], width: number, gutter: string): string[] => {
	const wrapW = Math.max(10, width - GUTTER_CONT.length);
	const physical: string[] = [];
	for (const line of logicalLines) physical.push(...wrapTextWithAnsi(line, wrapW));
	// Below the gutter plus the minimum wrap the row is cut to the terminal: pi-tui's main screen stops on a wider row.
	return physical.map((l, i) => truncateToWidth(`${i === 0 ? gutter : GUTTER_CONT}${l}`, width, ""));
};

export const createWidthCache = (): {
	clear(): void;
	serve(width: number, compute: (width: number) => string[]): string[];
} => {
	let cache: { width: number; rows: string[] } | null = null;
	return {
		clear() {
			cache = null;
		},
		serve(width, compute) {
			if (cache && cache.width === width) return cache.rows;
			const rows = compute(width);
			cache = { width, rows };
			return rows;
		},
	};
};

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

const trimmedEndIndex = (text: string): number => {
	let end = text.length;
	while (end > 0 && text.charCodeAt(end - 1) === 10) end--;
	return end;
};

const countLinesBetween = (text: string, start: number, end: number): number => {
	if (start >= end) return 0;
	let lines = 1;
	for (let i = text.indexOf("\n", start); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) lines++;
	return lines;
};

function* linesBetween(text: string, start: number, end: number): Generator<string> {
	let from = start;
	while (from < end) {
		const lineEnd = text.indexOf("\n", from);
		if (lineEnd < 0 || lineEnd >= end) {
			yield text.slice(from, end);
			return;
		}
		yield text.slice(from, lineEnd);
		from = lineEnd + 1;
	}
}

export const ccResult = (
	theme: CCTheme,
	name: string,
	result: unknown,
	options: { expanded?: boolean },
	isError: boolean,
	imageBytes?: () => number | undefined,
	prefix?: ObsRecallPrefix | null,
	) => {
	const wrapCache = createWidthCache();
	return {
		invalidate() {
			wrapCache.clear();
		},
		render(width: number): string[] {
			return wrapCache.serve(width, (w) => renderRows(w).map((row) => truncateToWidth(row, w, "…")));
		},
	};

	// pi keeps every renderer of a transcript alive, and the result text is pi's own: nothing derived from it is
	// held between renders, only the rows of the current width.
	function renderRows(width: number): string[] {
		const gutter = theme.fg("dim", GUTTER);
		const cont = GUTTER_CONT;
		const wrapW = Math.max(10, width - GUTTER_CONT.length);
		const paint = (s: string) => (isError ? theme.fg("error", s) : theme.fg("toolOutput", s));
		const withGutter = (rows: readonly string[]): string[] => rows.map((l, i) => `${i === 0 ? gutter : cont}${l}`);

		// Wraps the lines that will be shown and counts the rest. A count is taken on the painted line:
		// the colour escapes change how wrapTextWithAnsi breaks it. A raw printable-ASCII line that fits is
		// one row only when the paint adds no visible width.
		const emit = (lines: Iterable<string>, paintLine: (line: string) => string): string[] => {
			const paintIsWidthNeutral = visibleWidth(paintLine("x")) === 1;
			const rows: string[] = [];
			let hidden = 0;
			for (const raw of lines) {
				const line = paintLine(raw);
				if (!options.expanded && rows.length > MAX_RESULT_ROWS) {
					hidden += paintIsWidthNeutral && PRINTABLE_ASCII.test(raw) && raw.length <= wrapW ? 1 : wrapTextWithAnsi(line, wrapW).length;
					continue;
				}
				rows.push(...wrapTextWithAnsi(line, wrapW));
			}
			if (options.expanded || rows.length + hidden <= MAX_RESULT_ROWS) return withGutter(rows);
			const shown = withGutter(rows.slice(0, MAX_RESULT_ROWS - 1));
			return [...shown, `${cont}${theme.fg("dim", `... +${rows.length + hidden - shown.length} lines`)} ${theme.fg("dim", `(${expandKeyHint()} to expand)`)}`];
		};

		const text = textOfResult(result);
		const start = prefix ? prefix.bodyStart : 0;
		const end = trimmedEndIndex(text);
		const logicalLines = function* (): Generator<string> {
			if (prefix) {
				yield prefix.header;
				if (prefix.lead !== null) yield prefix.lead;
			}
			yield* linesBetween(text, start, end);
		};
		const hasLines = Boolean(prefix) || end > start;

		if (isError) {
			return emit(hasLines ? logicalLines() : ["Error"], (l) => theme.fg("error", l));
		}

		if (name === "edit") {
			const diff = (result as { details?: { diff?: string } }).details?.diff;
			const firstBreak = text.indexOf("\n", start);
			return emit([text.slice(start, firstBreak < 0 || firstBreak >= end ? end : firstBreak) || "Updated file", ...(diff ? renderDiff(diff).split("\n") : [])], (l) => l);
		}

		if (name === "read" && !options.expanded) {

			// CC FileReadTool/UI.tsx:80-88 — an image read is one `Read image (2.3MB)` row with no expand hint.
			if (imageBlockOf(result)) {
				const bytes = imageBytes?.();
				const label = bytes === undefined ? "Read image" : `Read image (${formatCcFileSize(bytes)})`;
				return [`${gutter}${theme.fg("toolOutput", label)}`];
			}
			return [
				`${gutter}${theme.fg("toolOutput", `Read ${countLinesBetween(text, start, end)} lines`)} ${theme.fg("dim", `(${expandKeyHint()} to expand)`)}`,
			];
		}

		if (!hasLines) {
			return [`${gutter}${theme.fg("toolOutput", "(no content)")}`];
		}

		return emit(logicalLines(), paint);
	}
};

export interface CcToolResolverDeps {
	decision(): { phase: ChannelPhase; toolRowsEnabled: boolean; forced: boolean };
	schemaFor(name: string): ToolParamSchema | undefined;
	onSuspiciousYield(): void;
}

type ResolverRenderer = { renderShell?: unknown; renderCall?: unknown; renderResult?: unknown };

// The one resolver pi consults per ToolExecutionComponent construction (pi >= 1.0.1);
// next() chains the remaining resolvers, the registered tool, then pi's builtin table.
export function createCcToolResolver<R extends ResolverRenderer>(
	deps: CcToolResolverDeps,
): (toolName: string, next: () => R | undefined) => R | undefined {
	return (toolName, next) => {
		const orig = next();
		const decision = deps.decision();
		const plan = planResolverTakeover({
			phase: decision.phase,
			toolRowsEnabled: decision.toolRowsEnabled,
			forced: decision.forced,
			isMcp: mcpDisplayName(toolName) !== null,
			isBuiltin: isBuiltinToolName(toolName),
			hasOrigCall: Boolean(orig?.renderCall),
			hasOrigResult: Boolean(orig?.renderResult),
			toolName,
		});
		if (!plan) {
			if (decision.phase === "window" && decision.toolRowsEnabled && !decision.forced) {
				deps.onSuspiciousYield();
			}
			return orig;
		}
		// The resolver never sees args — the proxy shape resolves only
		// once args are visible here.
		const callFactory = (args: unknown, theme: unknown, rctx?: { isError?: boolean; isPartial?: boolean }) => {
			const mcpName = mcpDisplayName(toolName, args);
			const call = ccCall(
				theme as CCTheme,
				mcpName ?? displayToolName(toolName),
				mcpName ? mcpArgsSummary(args) : callArgsFor(toolName, args, deps.schemaFor),
				dotStatus(rctx),
				undefined,
				// CC's userFacingName suffix (`server - tool (MCP)`).
				mcpName ? "(MCP)" : undefined,
			);
			const cmd = (args as { then_run?: { command?: string } } | null | undefined)?.then_run?.command;
			return ccThenRunCall(theme as CCTheme, call, cmd);
		};
		// renderResult has no args parameter of its own — proxy MCP result
		// titles fall back to the bare tool name, never a module-level
		// "last args" guess. The 4th argument is pi's full
		// ToolRenderContext (args/cwd/state ride on it).
		const resultFactory = (
			result: unknown,
			options: { expanded?: boolean },
			theme: unknown,
			rctx: ToolRenderContextLike & { isError?: boolean },
		) => {
			return ccResult(
				theme as CCTheme,
				mcpDisplayName(toolName) ?? displayToolName(toolName),
				result,
				options,
				Boolean(rctx?.isError),
				() => readImageBytes(rctx),
				toolName === "obs_recall" ? obsRecallPrefix(result) : null,
			);
		};
		return {
			// Folding replaces the whole tool card: both the call and result rows must be CC-owned.
			// A third-party renderResult-only customization otherwise disappears inside the compact row.
			[CC_TAKEN_OVER]: (plan.call === "cc" && plan.result === "cc") || CC_CORE_FOLDABLE_TOOLS.has(toolName) ? (true as const) : undefined,
			renderShell: plan.shell === "self" ? ("self" as const) : orig?.renderShell,
			renderCall: plan.call === "cc" ? callFactory : orig?.renderCall,
			renderResult: plan.result === "cc" ? resultFactory : orig?.renderResult,
		} as unknown as R;
	};
}
