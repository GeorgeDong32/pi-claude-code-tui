import { truncateToWidth } from "@earendil-works/pi-tui";

import { blinkGlyph, builtinCallArgs, callArgsFor, collapseCommand, displayToolName, mcpDisplayName, mcpServerName, type CCTheme, type CCDotStatus } from "./cc-rows.ts";

export type { CCTheme };
import { CC_WHITE, expandKeyHint, GUTTER, RESET } from "./cc-style.ts";
import { formatDuration } from "./format.ts";

export type ViewMode = "compact" | "detailed";

export type CompactCategory = "search" | "read" | "list" | "edit" | "write" | "pack" | "mcp" | "script" | "bash" | "other";

export interface ClassifyInput {
	toolName: string;
	args: unknown;
	isPartial: boolean;
	isTakenOverByCc: boolean;
}

export type ToolCompactClassification = { kind: "standalone" } | { kind: "collapsible"; category: CompactCategory };

export interface CompactToolInfo {
	toolCallId: string;
	toolName: string;
	args: unknown;
	category: CompactCategory;
	isPartial: boolean;
	isError: boolean;
	metric?: string;
	/** Epoch ms when the projection first saw this call running; the slow-bash hint derives its elapsed time from it. */
	runningSince?: number;
	serverName?: string;
	displayLabel?: string;
}

export type CompactNodeKind = "collapsible" | "transparent" | "breaker";

export type CompactInputItem<T> =
	| { readonly item: T; readonly kind: "collapsible"; readonly category: CompactCategory; readonly info: CompactToolInfo }
	| { readonly item: T; readonly kind: "transparent"; readonly thinkingLike?: boolean }
	| { readonly item: T; readonly kind: "breaker" };

export type CompactCollapsibleItem<T> = Extract<CompactInputItem<T>, { kind: "collapsible" }>;

export type CompactSegment<T> =
	| {
		readonly kind: "group";
		/** The first collapsible tool's id; stable while later tools append to the group tail. */
		readonly groupKey: string;
		readonly tools: readonly CompactCollapsibleItem<T>[];
			/** Every member in original order, absorbed transparents included. */
			readonly members: readonly CompactInputItem<T>[];
	  }
	| { readonly kind: "pass"; readonly item: T };

const STANDALONE_TOOLS: ReadonlySet<string> = new Set(["ask_user_question"]);
const SUBAGENT_RE = /^(subagents?)(_|$)/;

const BASH_READ_WORDS: ReadonlySet<string> = new Set(["cat", "head", "tail", "bat", "wc", "stat", "file"]);
const BASH_SEARCH_WORDS: ReadonlySet<string> = new Set(["rg", "grep", "ag", "fd", "find", "which"]);
const BASH_LIST_WORDS: ReadonlySet<string> = new Set(["ls", "tree", "pwd"]);
const CHAIN_CHARS: ReadonlySet<string> = new Set(["|", "&", ";", ">", "<", "$", "`"]);

export const classifyBashCommand = (command: string): "read" | "search" | "list" | "bash" => {
	const trimmed = command.trim();
	if (trimmed === "" || trimmed.includes("\n")) return "bash";
	for (const ch of trimmed) {
		if (CHAIN_CHARS.has(ch)) return "bash";
	}
	const first = trimmed.includes(" ") ? trimmed.slice(0, trimmed.indexOf(" ")) : trimmed;
	if (BASH_READ_WORDS.has(first)) return "read";
	if (BASH_SEARCH_WORDS.has(first)) return "search";
	if (BASH_LIST_WORDS.has(first)) return "list";
	return "bash";
};

const commandArgOf = (args: unknown): string => {
	const raw = (args as { command?: unknown } | null | undefined)?.command;
	return typeof raw === "string" ? raw : "";
};

export const classifyToolForCompact = (input: ClassifyInput): ToolCompactClassification => {
	if (!input.isTakenOverByCc) return { kind: "standalone" };
	const name = input.toolName;
	if (STANDALONE_TOOLS.has(name) || SUBAGENT_RE.test(name)) return { kind: "standalone" };
	if (name === "edit" || name === "notebook_edit") return { kind: "collapsible", category: "edit" };
	if (name === "write") return { kind: "collapsible", category: "write" };
	if (name === "observation_pack") return { kind: "collapsible", category: "pack" };
	if (mcpDisplayName(name, input.args) !== null) return { kind: "collapsible", category: "mcp" };
	if (name === "read" || name === "obs_recall" || name === "session_recall" || name === "webfetch" || name === "read_page_content" || name === "notebook_read") {
		return { kind: "collapsible", category: "read" };
	}
	if (name === "grep" || name === "find" || name === "glob" || name === "web_search" || name === "tool_search") {
		return { kind: "collapsible", category: "search" };
	}
	if (name === "ls") return { kind: "collapsible", category: "list" };
	if (name === "codemode" || name === "execute_code") return { kind: "collapsible", category: "script" };
	if (name === "bash" || name === "powershell") return { kind: "collapsible", category: classifyBashCommand(commandArgOf(input.args)) };
	return { kind: "collapsible", category: "other" };
};

export interface AssistantVisibility {
	hasVisibleText: boolean;
	/** Truncation, abort or error hint present — pi renders those even without visible text. */
	hasErrorIndicator: boolean;
	/** Per thinking run, whether it renders hidden. */
	thinkingHidden: readonly boolean[];
}

export const assistantTransparency = (view: AssistantVisibility): boolean =>
	!view.hasVisibleText && !view.hasErrorIndicator && view.thinkingHidden.every((hidden) => hidden === true);

export const partitionCompactItems = <T>(items: readonly CompactInputItem<T>[]): readonly CompactSegment<T>[] => {
	const out: CompactSegment<T>[] = [];
	let i = 0;
	while (i < items.length) {
		const it = items[i]!;
		if (it.kind === "collapsible") {
			const tools: CompactCollapsibleItem<T>[] = [it];
			const members: CompactInputItem<T>[] = [it];
			const groupKey = it.info.toolCallId;
			i++;
			while (i < items.length) {
				const next = items[i]!;
				if (next.kind === "collapsible") {
					tools.push(next);
					members.push(next);
					i++;
					continue;
				}
				if (next.kind === "transparent") {
					let j = i;
					while (j < items.length && items[j]!.kind === "transparent") j++;
					if (j < items.length && items[j]!.kind === "collapsible") {
						for (let k = i; k < j; k++) members.push(items[k]!);
						i = j;
						continue;
					}
				}
				break;
			}
			out.push({ kind: "group", groupKey, tools, members });
			continue;
		}
		if (it.kind === "transparent") {
			let j = i;
			while (j < items.length && items[j]!.kind === "transparent") j++;
			// A transparent run joins the group it opens only when the run ends in a hidden
			// thinking placeholder — the same turn's thinking ahead of its own tool calls.
			const next = j < items.length ? items[j] : undefined;
			const last = items[j - 1];
			if (next === undefined || next.kind !== "collapsible" || last === undefined || last.kind !== "transparent" || last.thinkingLike !== true) {
				for (let k = i; k < j; k++) out.push({ kind: "pass", item: items[k]!.item });
				i = j;
				continue;
			}
			const leading = items.slice(i, j);
			const first = next;
			const tools: CompactCollapsibleItem<T>[] = [first];
			const members: CompactInputItem<T>[] = [...leading, first];
			i = j + 1;
			while (i < items.length) {
				const next = items[i]!;
				if (next.kind === "collapsible") {
					tools.push(next);
					members.push(next);
					i++;
					continue;
				}
				if (next.kind === "transparent") {
					let k2 = i;
					while (k2 < items.length && items[k2]!.kind === "transparent") k2++;
					if (k2 < items.length && items[k2]!.kind === "collapsible") {
						for (let k = i; k < k2; k++) members.push(items[k]!);
						i = k2;
						continue;
					}
				}
				break;
			}
			out.push({ kind: "group", groupKey: first.info.toolCallId, tools, members });
			continue;
		}
		out.push({ kind: "pass", item: it.item });
		i++;
	}
	return out;
};

const capitalizeFirst = (s: string): string => (s === "" ? s : `${s.charAt(0).toUpperCase()}${s.slice(1)}`);

const COMPACT_DISPLAY_NAMES: Readonly<Record<string, string>> = { session_recall: "Recall Session", observation_pack: "Observation Packed" };

export const compactLabel = (info: CompactToolInfo): string =>
	info.displayLabel ?? mcpDisplayName(info.toolName, info.args) ?? info.serverName ?? capitalizeFirst(COMPACT_DISPLAY_NAMES[info.toolName] ?? displayToolName(info.toolName));

const argsSummary = (args: unknown): string => {
	if (args === null || typeof args !== "object" || Array.isArray(args)) return "";
	const pairs = Object.entries(args as Record<string, unknown>)
		.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
		.join(" ");
	return pairs.length > 80 ? `${pairs.slice(0, 77)}…` : pairs;
};

export const compactTarget = (info: CompactToolInfo): { bare: boolean; text: string } => {
	const name = info.toolName;
	const rec = (info.args !== null && typeof info.args === "object" && !Array.isArray(info.args) ? info.args : {}) as Record<string, unknown>;
	const str = (k: string): string => (typeof rec[k] === "string" ? (rec[k] as string) : "");
	if (name === "read" || name === "edit" || name === "write") return { bare: true, text: str("path") };
	if (name === "notebook_edit") return { bare: true, text: str("notebook_path") || str("path") };
	if (name === "observation_pack") return { bare: false, text: str("summary") };
	if (name === "grep" || name === "find" || name === "glob") {
		const path = str("path");
		return { bare: false, text: `"${str("pattern")}"${path ? ` in ${path}` : ""}` };
	}
	if (name === "ls") return { bare: false, text: str("path") || "." };
	if (name === "bash" || name === "powershell") return { bare: false, text: collapseCommand(str("command")) };
	if (builtinCallArgs[name] !== undefined) return { bare: false, text: callArgsFor(name, rec) };
	return { bare: false, text: argsSummary(info.args) };
};

export const SLOW_BASH_MS = 2000;

export const compactHintText = (item: CompactToolInfo, now: number): string => {
	const target = compactTarget(item);
	if (item.toolName === "bash" && item.isPartial && item.runningSince !== undefined && now - item.runningSince > SLOW_BASH_MS) {
		return `$ ${target.text} (${formatDuration(now - item.runningSince)})`;
	}
	const label = compactLabel(item);
	return `${label}${target.bare ? ` ${target.text}` : `(${target.text})`}`;
};

const CATEGORY_ORDER: readonly CompactCategory[] = ["search", "read", "list", "edit", "write", "pack", "mcp", "script", "bash", "other"];
const CATEGORY_VERB: Readonly<Record<CompactCategory, [active: string, settled: string]>> = {
	search: ["searching", "searched"],
	read: ["reading", "read"],
	list: ["listing", "listed"],
	edit: ["editing", "edited"],
	write: ["writing", "wrote"],
	pack: ["packing", "packed"],
	mcp: ["querying", "queried"],
	script: ["running", "ran"],
	bash: ["running", "ran"],
	other: ["running", "ran"],
};
const CATEGORY_NOUN: Readonly<Record<CompactCategory, string>> = {
	search: "pattern",
	read: "file",
	list: "dir",
	edit: "file",
	write: "file",
	pack: "output",
	mcp: "time",
	script: "script",
	bash: "command",
	other: "tool",
};

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

export const compactGroupPhrase = (items: readonly CompactToolInfo[]): string => {
	const active = items.some((i) => i.isPartial);
	const parts: string[] = [];
	for (const cat of CATEGORY_ORDER) {
		const set = items.filter((i) => i.category === cat);
		if (set.length === 0) continue;
		const verb = active ? CATEGORY_VERB[cat]![0] : CATEGORY_VERB[cat]![1];
		if (cat === "mcp") {
			const servers: string[] = [];
			for (const item of set) {
				const server = item.serverName ?? mcpServerName(item.toolName, item.args) ?? item.toolName;
				if (!servers.includes(server)) servers.push(server);
			}
			const shown = servers.slice(0, 2).join(", ") + (servers.length > 2 ? ` +${servers.length - 2}` : "");
			parts.push(`${verb} ${shown}${servers.length === 1 && set.length === 1 ? "" : ` ${plural(set.length, "time")}`}`);
			continue;
		}
		parts.push(`${verb} ${plural(set.length, CATEGORY_NOUN[cat]!)}`);
	}
	return capitalizeFirst(parts.join(", "));
};

const blinkDot = (now: number): "●" | " " => (blinkGlyph("running" as CCDotStatus, now) === " " ? " " : "●");

export const formatSingleCompactRow = (theme: CCTheme, item: CompactToolInfo, width: number, now: number): string => {
	const w = Math.max(1, width);
	const label = compactLabel(item);
	const target = compactTarget(item);
	const glyph = item.isPartial ? blinkDot(now) : "⏺";
	const dotColor = item.isError ? "error" : item.isPartial ? "dim" : "success";
	const dot = theme.fg(dotColor, glyph);
	const head = `${dot} ${CC_WHITE}${theme.bold(label)}`;
	const body = target.bare ? ` ${target.text}` : `(${target.text})`;
	const tail = item.isError
		? `${RESET}${theme.fg("error", item.metric ? ` · ${item.metric} · failed` : " · failed")}`
		: item.metric
			? `${RESET}${theme.fg("dim", ` · ${item.metric}`)}`
			: RESET;
	return truncateToWidth(`${head}${body}${tail}`, w, "…");
};

export interface CompactGroupView {
	readonly items: readonly CompactToolInfo[];
	readonly hint?: string;
}

export const formatGroupSummaryRows = (theme: CCTheme, group: CompactGroupView, width: number, now: number): string[] => {
	const w = Math.max(1, width);
	const phrase = compactGroupPhrase(group.items);
	const suffix = ` (${expandKeyHint()} to expand)`;
	if (!group.items.some((i) => i.isPartial)) {
		return [truncateToWidth(`  ${theme.fg("dim", `${phrase}${suffix}`)}${RESET}`, w, "…")];
	}
	const anyError = group.items.some((i) => i.isError);
	const dot = theme.fg(anyError ? "error" : "dim", blinkDot(now));
	const rows = [truncateToWidth(`${dot} ${CC_WHITE}${phrase}${theme.fg("dim", `…${suffix}`)}${RESET}`, w, "…")];
	if (group.hint !== undefined) rows.push(truncateToWidth(`${theme.fg("dim", GUTTER)}${theme.fg("toolOutput", group.hint)}${RESET}`, w, "…"));
	return rows;
};

export const MIN_HINT_DISPLAY_MS = 600;

export interface HintStabilizer {
	hint(groupKey: string, candidate: string | undefined, settled: boolean, now: number): string | undefined;
	prune(activeKeys: ReadonlySet<string>): void;
}

export const createHintStabilizer = (minDisplayMs: number = MIN_HINT_DISPLAY_MS): HintStabilizer => {
	const state = new Map<string, { hint: string; shownAt: number }>();
	return {
		hint(groupKey, candidate, settled, now) {
			if (settled || candidate === undefined) {
				state.delete(groupKey);
				return undefined;
			}
			const cur = state.get(groupKey);
			if (cur === undefined) {
				state.set(groupKey, { hint: candidate, shownAt: now });
				return candidate;
			}
			if (cur.hint === candidate || now - cur.shownAt < minDisplayMs) return cur.hint;
			state.set(groupKey, { hint: candidate, shownAt: now });
			return candidate;
		},
		prune(activeKeys) {
			for (const key of state.keys()) if (!activeKeys.has(key)) state.delete(key);
		},
	};
};

export interface GroupExpansionTracker {
	effective(groupKey: string, globalExpanded: boolean): boolean;
	toggle(groupKey: string, globalExpanded: boolean): boolean;
	/** Local overrides never survive a global flip: the projection calls this when the host flag changes. */
	clearAll(): void;
}

export const createGroupExpansionTracker = (): GroupExpansionTracker => {
	const overrides = new Map<string, { value: boolean; atGlobal: boolean }>();
	const effective = (groupKey: string, globalExpanded: boolean): boolean => {
		if (globalExpanded) return true;
		const local = overrides.get(groupKey);
		return local !== undefined && local.atGlobal === globalExpanded ? local.value : false;
	};
	return {
		effective,
		toggle(groupKey, globalExpanded) {
			const next = !effective(groupKey, globalExpanded);
			overrides.set(groupKey, { value: next, atGlobal: globalExpanded });
			return next;
		},
		clearAll() {
			overrides.clear();
		},
	};
};
