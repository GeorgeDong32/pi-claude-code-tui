/*
This oracle owns the pure compact-grouping engine of `cc-tool-group.ts`: the
promise that consecutive read/search/list/mcp/script/bash tool calls fold into
one- or two-line group rows — failed CC-owned calls included — while questions,
subagents and third-party rows stay outside any group, that failure remains visible as a red
single row or a red breathing group dot, that the fold loses and duplicates nothing, that global expansion
always wins, that hidden-thinking placeholders are absorbed only around tool
groups, that every rendered row fits the terminal width without throwing, and
that the live `⎿` hint names the running work without flickering. It owns
`extensions/lib/cc-tool-group.ts#classifyToolForCompact`,
`#classifyBashCommand`, `#partitionCompactItems`, `#formatSingleCompactRow`,
`#formatGroupSummaryRows`, `#assistantTransparency`,
`#createGroupExpansionTracker`, `#createHintStabilizer` and `#compactHintText`.

```ts
classifyToolForCompact({ toolName: "edit", … }) // → collapsible, category "edit"
classifyToolForCompact({ toolName: "grep", … }) // → collapsible, category "search"
classifyBashCommand("cat a.txt") // → "read";  classifyBashCommand("cat a | wc") // → "bash"
partitionCompactItems([tool, hiddenThinking, tool]) // → one group; the thinking is absorbed
partitionCompactItems([tool, visibleTextAssistant, tool]) // → three passthroughs: hard boundary
formatSingleCompactRow(theme, oneTool, 80, now) // → "⏺ Read src/a.ts · 120 lines": one line with the target
formatGroupSummaryRows(theme, { items: [t1, t2] }, 80, now) // → ≤ 2 rows while active, exactly 1 when settled
formatSingleCompactRow(theme, oneSlackMcpTool, 80, now) // → "⏺ slack - search(...)": the full server - tool label
formatGroupSummaryRows(theme, { items: threeSlackMcpTools }, 80, now) // → "Queried slack 3 times": dedupe by the pure server name
createGroupExpansionTracker() // → global expanded wins over any local toggle; locals die on a global flip
createHintStabilizer(600) // → a hint younger than 600 ms keeps the previous one; settled drops it at once; prune drops inactive keys
compactHintText(bashRunning4s) // → "$ pnpm test (4s)"
```

Why may a group swallow a failed call's native card? The failure signal stays
in the compact row: a lone failed call keeps a red dot and `· failed` tail, an active
group containing one breathes red, and expanding the group restores the native error
card. The classifier answers `standalone` for questions, subagents and third-party rows, and
`partitionCompactItems` treats standalone as a hard boundary — a group only
grows through collapsible tools, with hidden-thinking placeholders and
spacers absorbed in between. A hidden thinking run is absorbed in two shapes
only: sandwiched between two collapsible tools, or as the run of transparent
nodes directly before a group whose last item is a hidden thinking placeholder
— the same assistant turn's thinking ahead of its own tool calls. Every other
transparent node (a trailing one, one ahead of a standalone-only turn) stays
visible, so nothing independent is ever dropped.

The counts on a summary row are the user's only view into a folded run, so
they must add up: each category counts its tools, categories render in a
fixed order, and flattening the segments returns the original children in
order. A group of exactly one tool never becomes a count ("Read 1 file" is
the black box this mode exists to remove) — it renders the tool's own target
and metric on one line. While the group is active the summary may add one `⎿`
hint row; the hint may not flicker — a new activity younger than 600 ms keeps
the previous hint, and once every tool settles the hint row disappears
immediately. Pruning the stabilizer drops keys no live group owns; a kept key
keeps its anti-flicker window. A bash running past two seconds shows its elapsed time.
`ctrl+o` is the authority: while the host says globally expanded every group
renders open no matter what was clicked, and local overrides do not survive
a global flip, so leaving global expansion collapses everything.

The model is tables and a per-item predicate. Classification reads the
question/subagent boundary and category tables plus a first-word table for plain read-only
bash, with the bash command always derived from the args the way
`commandArgOf` does — missing, null or non-object args mean no command.
Absorption is decided per item from the surrounding kinds alone —
sandwiched between collapsibles, inside a transparent run whose last item
is hidden thinking and whose next item opens a group, or mid-run inside
either shape — never by scanning the way production scans. Phrase text
comes from a verb/noun table with the pluralization and capitalization the
spec states, deduplicating the pure MCP server names a plan's tools carry; the full `server - tool` label is only the row label, never the dedupe key. The driver
calls the real functions on plans of tools, assistant messages and spacers,
renders the groups under a recording identity theme (rows are then plain strings,
predicted as pi-tui's truncation of the exact row, while every `fg` color call is
observed), and observes the segment structure, the rendered rows, the paint calls,
the tracker answers and the hint answers. A production throw on a well-formed plan is observed as a crash
string, never silently swallowed. The hint property carries a work bound:
the hint conditions are pure boolean work, so any extra site evaluation
beyond the model's is a mutant. Widths include 1, 2, 3 and 300; text
includes CJK, emoji, SGR sequences and the APC cursor markers pi-tui
emits.

Limits: the exact ANSI bytes are not judged (the recording identity theme makes rows
plain); line counts, row text, color-channel choices and width bounds are. Args probes are fixed
samples (missing, null, 42, an array, a non-string member, an 80-char
boundary pair, a 102-char pair), not arbitrary JSON. The host-side
detectors that decide which live component is a tool, an assistant or a
mirror entry live in `cc-chat-compact.ts` and are covered by its unit
tests, not here. A single row prints the metric it is handed; where the
metric comes from is `cc-rows.ts`'s contract. The expand hint is pinned to
pi's documented fallback "ctrl+o", the value `keyText` yields outside a
host session.
*/

import { differs, oracleProperty, pass, violation, type GeneratedHistories, type Verdict } from "@tanstack/oracles";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import fc from "fast-check";
import {
	assistantTransparency,
	classifyBashCommand,
	classifyToolForCompact,
	compactHintText,
	createGroupExpansionTracker,
	createHintStabilizer,
	formatGroupSummaryRows,
	formatSingleCompactRow,
	partitionCompactItems,
	type CompactCategory,
	type CompactInputItem,
	type CompactToolInfo,
	type CCTheme,
} from "../extensions/lib/cc-tool-group.ts";

const identityTheme: CCTheme = { fg: (_c: string, s: string): string => s, bold: (s: string): string => s };
const EXPAND_HINT = "ctrl+o";

interface PaintCall {
	color: string;
	text: string;
}

const recordingTheme = (paint: PaintCall[]): CCTheme => ({
	fg: (color: string, text: string): string => {
		paint.push({ color, text });
		return text;
	},
	bold: (text: string): string => text,
});

// Plans ---------------------------------------------------------------------------------------------

type ToolFamily =
	| "read"
	| "obs"
	| "sessionRecall"
	| "webfetch"
	| "readPage"
	| "notebookRead"
	| "grep"
	| "find"
	| "glob"
	| "websearch"
	| "toolSearch"
	| "ls"
	| "bash"
	| "powershell"
	| "codemode"
	| "executeCode"
	| "edit"
	| "write"
	| "notebookEdit"
	| "memoryConsolidate"
	| "observationPack"
	| "subagent"
	| "subagentStatus"
	| "ask"
	| "mcp"
	| "thirdparty";

type ArgsKind = "default" | "missing" | "null" | "num" | "arr" | "objval" | "pair78" | "pair100" | "notebookPathFallback";

interface ToolNode {
	isError: boolean;
	hasImage: boolean;
	taken: boolean;
	isPartial: boolean;
	command: string;
	argsKind: ArgsKind;
	server: 0 | 1 | 2;
	mcpTool: 0 | 1;
	omitServer: boolean;
	metric: string | undefined;
	runningSince: number | undefined;
}

interface AssistantNode {
	text: boolean;
	thinking: "none" | "hidden" | "visible" | "expanded";
	indicator: "none" | "length" | "aborted" | "error";
}

type Node =
	| { t: "tool"; family: ToolFamily; shape: ToolNode }
	| { t: "assistant"; shape: AssistantNode }
	| { t: "spacer" };

interface History {
	nodes: readonly Node[];
	width: number;
	now: number;
	hint: string | undefined;
}

const FAMILY_NAME: Readonly<Record<ToolFamily, string>> = {
	read: "read",
	obs: "obs_recall",
	sessionRecall: "session_recall",
	webfetch: "webfetch",
	readPage: "read_page_content",
	notebookRead: "notebook_read",
	grep: "grep",
	find: "find",
	glob: "glob",
	websearch: "web_search",
	toolSearch: "tool_search",
	ls: "ls",
	bash: "bash",
	powershell: "powershell",
	codemode: "codemode",
	executeCode: "execute_code",
	edit: "edit",
	write: "write",
	notebookEdit: "notebook_edit",
	memoryConsolidate: "memory_consolidate",
	observationPack: "observation_pack",
	subagent: "subagent",
	subagentStatus: "subagent_status",
	ask: "ask_user_question",
	mcp: "mcp__exa__web_search_exa",
	thirdparty: "custom_party_tool",
};

const FAMILY_ARGS: Readonly<Record<ToolFamily, unknown>> = {
	read: { path: "src/a.ts" },
	obs: { id: "obs_x" },
	sessionRecall: { query: "q" },
	webfetch: { url: "https://x" },
	readPage: { path: "p.html" },
	notebookRead: { path: "n.ipynb" },
	grep: { pattern: "p", path: "src" },
	find: { pattern: "*.ts", path: "src" },
	glob: { pattern: "*.ts" },
	websearch: { query: "q" },
	toolSearch: { query: "q" },
	ls: { path: "src" },
	bash: { command: "pnpm test" },
	powershell: { command: "Get-Content a" },
	codemode: { code: "1" },
	executeCode: { code: "1" },
	edit: { path: "src/a.ts" },
	write: { path: "src/a.ts" },
	notebookEdit: { notebook_path: "n.ipynb" },
	memoryConsolidate: { reason: "compact" },
	observationPack: { summary: "2 results · 1.2k tokens avoided" },
	subagent: { agent: "explore" },
	subagentStatus: { view: "fleet" },
	ask: { q: "?" },
	mcp: { q: "x" },
	thirdparty: {},
};

const MCP_SERVERS: readonly string[] = ["slack", "github", "docs"];
const MCP_TOOLS: ReadonlyArray<readonly [string, string]> = [
	["search", "read_thread"],
	["list_issues", "get_repo"],
	["fetch", "search_docs"],
];
const DEFAULT_COMMAND = "pnpm test";

// The args-shape probes: every shape a host may hand the engine, including the ones that must not throw.
const ARGS_PROBES: Readonly<Record<Exclude<ArgsKind, "default">, unknown>> = {
	missing: undefined,
	null: null,
	num: 42,
	arr: [1],
	objval: { code: 3 },
	pair78: { a: "x".repeat(78) },
	pair100: { a: "x".repeat(100) },
	notebookPathFallback: { path: "n.ipynb" },
};
const argsOf = (family: ToolFamily, shape: ToolNode): unknown =>
	shape.argsKind === "default"
		? family === "bash" || family === "powershell"
			? { command: shape.command }
			: FAMILY_ARGS[family]
		: ARGS_PROBES[shape.argsKind];
const serverNameOf = (family: ToolFamily, shape: ToolNode): string | undefined => (family === "mcp" ? MCP_SERVERS[shape.server] : undefined);
const mcpDisplayNameOf = (shape: ToolNode): string => `${MCP_SERVERS[shape.server]} - ${MCP_TOOLS[shape.server]![shape.mcpTool]!}`;
const toolNameOf = (family: ToolFamily, shape: ToolNode): string =>
	family === "mcp" ? `mcp__${MCP_SERVERS[shape.server]}__${MCP_TOOLS[shape.server]![shape.mcpTool]!}` : FAMILY_NAME[family]!;
const displayLabelOf = (family: ToolFamily, shape: ToolNode): string | undefined => (family === "mcp" ? mcpDisplayNameOf(shape) : undefined);

// The model's classification tables, read straight off spec §3.1.
const NEVER_FOLD = new Set(["ask_user_question"]);
const MODEL_CATEGORY: Readonly<Record<string, CompactCategory>> = {
	read: "read",
	obs_recall: "read",
	session_recall: "read",
	webfetch: "read",
	read_page_content: "read",
	notebook_read: "read",
	edit: "edit",
	notebook_edit: "edit",
	write: "write",
	observation_pack: "pack",
	grep: "search",
	find: "search",
	glob: "search",
	web_search: "search",
	tool_search: "search",
	ls: "list",
	codemode: "script",
	execute_code: "script",
	bash: "bash",
	powershell: "bash",
};

const BASH_FIRST_WORD: Readonly<Record<string, "read" | "search" | "list">> = {
	cat: "read",
	head: "read",
	tail: "read",
	bat: "read",
	wc: "read",
	stat: "read",
	file: "read",
	rg: "search",
	grep: "search",
	ag: "search",
	fd: "search",
	find: "search",
	which: "search",
	ls: "list",
	tree: "list",
	pwd: "list",
};

const CHAIN_CHARS = ["|", "&", ";", ">", "<", "$", "`"] as const;

const modelClassifyBash = (command: string): "read" | "search" | "list" | "bash" => {
	const trimmed = command.trim();
	if (trimmed === "" || trimmed.includes("\n")) return "bash";
	for (const ch of CHAIN_CHARS) if (trimmed.includes(ch)) return "bash";
	const first = trimmed.split(" ")[0] ?? "";
	return BASH_FIRST_WORD[first] ?? "bash";
};

const modelArgsCommand = (args: unknown): string =>
	args !== null && typeof args === "object" && typeof (args as { command?: unknown }).command === "string" ? (args as { command: string }).command : "";

const modelClassify = (family: ToolFamily, shape: ToolNode): { fold: boolean; category: CompactCategory | undefined } => {
	const name = toolNameOf(family, shape);
	if (!shape.taken) return { fold: false, category: undefined };
	if (NEVER_FOLD.has(name) || (name === "subagent" || name === "subagents" || name.startsWith("subagent_"))) return { fold: false, category: undefined };
	if (family === "mcp") return { fold: true, category: "mcp" };
	if (name === "bash" || name === "powershell") {
		const cat = modelClassifyBash(modelArgsCommand(argsOf(family, shape)));
		return { fold: true, category: cat === "bash" ? "bash" : cat };
	}
	return { fold: true, category: MODEL_CATEGORY[name] ?? "other" };
};

// The model's per-item absorption predicate, decided from the surrounding kinds alone.
interface KindView {
	kind: "collapsible" | "transparent" | "breaker";
	thinkingLike: boolean;
}

const modelAbsorbed = (kinds: readonly KindView[], idx: number): boolean => {
	const at = kinds[idx]!;
	if (at.kind === "collapsible") return true;
	if (at.kind !== "transparent") return false;
	let above = idx;
	while (above >= 0 && kinds[above]!.kind === "transparent") above--;
	if (above >= 0 && kinds[above]!.kind === "collapsible") {
		let below = idx;
		while (below < kinds.length && kinds[below]!.kind === "transparent") below++;
		if (below < kinds.length && kinds[below]!.kind === "collapsible") return true;
	}
	let next = idx;
	while (next < kinds.length && kinds[next]!.kind === "transparent") next++;
	return next < kinds.length && kinds[next]!.kind === "collapsible" && kinds[next - 1]!.thinkingLike === true;
};

interface ModelSegment {
	kind: "group" | "pass";
	tools: number;
	absorbed: number;
	firstToolId: string | undefined;
	memberNodes: number[];
}

const assistantKind = (shape: AssistantNode): KindView => {
	const hidden = shape.thinking === "hidden" ? [true] : shape.thinking === "none" ? [] : [false];
	const transparent = !shape.text && shape.indicator === "none" && hidden.every((h) => h);
	return { kind: transparent ? "transparent" : "breaker", thinkingLike: transparent && shape.thinking === "hidden" };
};

const modelPlan = (nodes: readonly Node[]): { kinds: KindView[]; segments: ModelSegment[]; absorbed: boolean[] } => {
	const kinds: KindView[] = nodes.map((node) => {
		if (node.t === "spacer") return { kind: "transparent", thinkingLike: false };
		if (node.t === "assistant") return assistantKind(node.shape);
		const c = modelClassify(node.family, node.shape);
		return { kind: c.fold ? "collapsible" : "breaker", thinkingLike: false };
	});
	const absorbed = kinds.map((_, idx) => modelAbsorbed(kinds, idx));
	const segments: ModelSegment[] = [];
	let i = 0;
	while (i < nodes.length) {
		const opensGroup = kinds[i]!.kind === "collapsible" || (kinds[i]!.kind === "transparent" && absorbed[i]);
		if (opensGroup) {
			let firstCollapsible = i;
			while (kinds[firstCollapsible]!.kind !== "collapsible") firstCollapsible++;
			const memberNodes: number[] = [];
			let absorbedCount = 0;
			while (i < nodes.length && absorbed[i]) {
				if (kinds[i]!.kind === "collapsible") memberNodes.push(i);
				else absorbedCount++;
				i++;
			}
			segments.push({ kind: "group", tools: memberNodes.length, absorbed: absorbedCount, firstToolId: `t${firstCollapsible}`, memberNodes });
			continue;
		}
		segments.push({ kind: "pass", tools: 0, absorbed: 0, firstToolId: undefined, memberNodes: [] });
		i++;
	}
	return { kinds, segments, absorbed };
};

// The model's phrase: the spec's verb/noun tables, fixed category order, plural on everything but 1.
const MODEL_CATS: readonly CompactCategory[] = ["search", "read", "list", "edit", "write", "pack", "mcp", "script", "bash", "other"];
const MODEL_VERBS: Readonly<Record<CompactCategory, [active: string, settled: string]>> = {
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
const MODEL_NOUNS: Readonly<Record<CompactCategory, string>> = {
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

interface InfoLike {
	category: CompactCategory;
	isPartial: boolean;
	isError: boolean;
	toolName: string;
	serverName: string | undefined;
	displayLabel: string | undefined;
}

const modelPhrase = (items: readonly InfoLike[]): string => {
	const active = items.some((i) => i.isPartial);
	const parts: string[] = [];
	for (const cat of MODEL_CATS) {
		const set = items.filter((i) => i.category === cat);
		if (set.length === 0) continue;
		const verb = MODEL_VERBS[cat]![active ? 0 : 1];
		if (cat === "mcp") {
			const servers = [...new Set(set.map((i) => i.serverName ?? i.toolName))];
			const shown = servers.slice(0, 2).join(", ") + (servers.length > 2 ? ` +${servers.length - 2}` : "");
			const suffix = servers.length === 1 && set.length === 1 ? "" : ` ${set.length} ${set.length === 1 ? "time" : "times"}`;
			parts.push(`${verb} ${shown}${suffix}`);
			continue;
		}
		const noun = MODEL_NOUNS[cat]!;
		parts.push(`${verb} ${set.length} ${set.length === 1 ? noun : `${noun}s`}`);
	}
	const joined = parts.join(", ");
	return joined.charAt(0).toUpperCase() + joined.slice(1);
};

// The model's label and target, per the spec's single-row examples.
const MODEL_LABEL: Readonly<Record<string, string>> = { obs_recall: "Recall Observation", session_recall: "Recall Session", observation_pack: "Observation Packed" };
const modelLabel = (toolName: string, displayLabel: string | undefined): string => {
	if (displayLabel !== undefined) return displayLabel;
	const base = MODEL_LABEL[toolName] ?? toolName;
	return base.charAt(0).toUpperCase() + base.slice(1);
};

const modelSummary = (args: unknown): string => {
	if (args === null || typeof args !== "object" || Array.isArray(args)) return "";
	const pairs = Object.entries(args as Record<string, unknown>)
		.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
		.join(" ");
	return pairs.length > 80 ? `${pairs.slice(0, 77)}…` : pairs;
};

const modelTargetText = (name: string, args: unknown, command: string): { bare: boolean; text: string } => {
	const rec = (args ?? {}) as Record<string, unknown>;
	const str = (k: string): string => (typeof rec[k] === "string" ? (rec[k] as string) : "");
	if (name === "read" || name === "edit" || name === "write") return { bare: true, text: str("path") };
	if (name === "notebook_edit") return { bare: true, text: str("notebook_path") || str("path") };
	if (name === "observation_pack") return { bare: false, text: str("summary") };
	if (name === "grep" || name === "find" || name === "glob") {
		const path = str("path");
		return { bare: false, text: `"${str("pattern")}"${path ? ` in ${path}` : ""}` };
	}
	if (name === "ls") return { bare: false, text: str("path") || "." };
	if (name === "bash" || name === "powershell") {
		const first = command.split("\n")[0] ?? "";
		return { bare: false, text: command.includes("\n") ? `${first} …` : first };
	}
	if (name === "memory_consolidate") {
		const operations = rec.operations;
		if (Array.isArray(operations) && operations.length > 0) return { bare: false, text: `${operations.length} ops` };
		const reason = str("reason").replace(/\s+/g, " ").trim();
		return { bare: false, text: reason.length > 40 ? `${reason.slice(0, 39)}…` : reason };
	}
	if (name === "obs_recall") {
		const idRaw = str("id") || "obs_?";
		const id = idRaw.length <= 16 ? idRaw : idRaw.slice(0, 16);
		const offset = typeof rec.offset === "number" && rec.offset > 0 ? `+${(rec.offset / 1024).toFixed(1)}KB` : "start";
		return { bare: false, text: `${id} · ${offset}` };
	}
	if (name === "session_recall") {
		const query = str("query").replace(/\s+/g, " ").trim();
		const shortQuery = query.length > 40 ? `${query.slice(0, 39)}…` : query;
		return { bare: false, text: [shortQuery, str("since") ? `since ${str("since")}` : ""].filter(Boolean).join(" · ") };
	}
	return { bare: false, text: modelSummary(args) };
};

const blinkGlyphModel = (now: number): string => (Math.floor(now / 600) % 2 === 1 ? " " : "●");

const modelGroupRows = (plan: History, segment: ModelSegment): string[] => {
	const width = Math.max(1, plan.width);
	if (segment.tools === 1) {
		const node = plan.nodes[segment.memberNodes[0]!]!;
		const info: InfoLike =
			node.t === "tool"
				? { category: modelClassify(node.family, node.shape).category ?? "other", isPartial: node.shape.isPartial, isError: node.shape.isError, toolName: toolNameOf(node.family, node.shape), serverName: serverNameOf(node.family, node.shape), displayLabel: displayLabelOf(node.family, node.shape) }
				: { category: "other", isPartial: false, isError: false, toolName: "read", serverName: undefined, displayLabel: undefined };
		const family = node.t === "tool" ? node.family : "read";
		const shape: ToolNode = node.t === "tool" ? node.shape : { isError: false, hasImage: false, taken: true, isPartial: false, command: DEFAULT_COMMAND, argsKind: "default", server: 0, mcpTool: 0, omitServer: false, metric: undefined, runningSince: undefined };
		const args = node.t === "tool" ? argsOf(node.family, node.shape) : FAMILY_ARGS.read;
		const cmd = family === "bash" || family === "powershell" ? modelArgsCommand(args) : shape.command;
		const target = modelTargetText(toolNameOf(family, shape), args, cmd);
		const tgt = target.bare ? ` ${target.text}` : `(${target.text})`;
		const metric = shape.isError ? (shape.metric ? ` · ${shape.metric} · failed` : " · failed") : shape.metric ? ` · ${shape.metric}` : "";
		const head = info.isPartial ? `${blinkGlyphModel(plan.now)} ${modelLabel(info.toolName, info.displayLabel)}` : `⏺ ${modelLabel(info.toolName, info.displayLabel)}`;
		return [truncateToWidth(`${head}${tgt}${metric}`, width, "…")];
	}
	const infos: InfoLike[] = segment.memberNodes.flatMap((idx) => {
		const node = plan.nodes[idx]!;
		if (node.t !== "tool") return [];
		return [
			{
				category: modelClassify(node.family, node.shape).category ?? "other",
				isPartial: node.shape.isPartial,
				isError: node.shape.isError,
				toolName: toolNameOf(node.family, node.shape),
				serverName: serverNameOf(node.family, node.shape),
				displayLabel: displayLabelOf(node.family, node.shape),
			},
		];
	});
	const phrase = modelPhrase(infos);
	if (!infos.some((i) => i.isPartial)) return [truncateToWidth(`  ${phrase} (${EXPAND_HINT} to expand)`, width, "…")];
	const rows = [truncateToWidth(`${blinkGlyphModel(plan.now)} ${phrase}… (${EXPAND_HINT} to expand)`, width, "…")];
	if (plan.hint !== undefined) rows.push(truncateToWidth(`  ⎿  ${plan.hint}`, width, "…"));
	return rows;
};

const modelPaintCalls = (plan: History, segment: ModelSegment): PaintCall[] => {
	const suffix = ` (${EXPAND_HINT} to expand)`;
	if (segment.tools === 1) {
		const node = plan.nodes[segment.memberNodes[0]!]!;
		if (node.t !== "tool") return [];
		const shape = node.shape;
		const glyph = shape.isPartial ? blinkGlyphModel(plan.now) : "⏺";
		const paint: PaintCall[] = [{ color: shape.isError ? "error" : shape.isPartial ? "dim" : "success", text: glyph }];
		if (shape.isError) paint.push({ color: "error", text: shape.metric ? ` · ${shape.metric} · failed` : " · failed" });
		else if (shape.metric) paint.push({ color: "dim", text: ` · ${shape.metric}` });
		return paint;
	}
	const infos: InfoLike[] = segment.memberNodes.flatMap((idx) => {
		const node = plan.nodes[idx]!;
		if (node.t !== "tool") return [];
		return [
			{
				category: modelClassify(node.family, node.shape).category ?? "other",
				isPartial: node.shape.isPartial,
				isError: node.shape.isError,
				toolName: toolNameOf(node.family, node.shape),
				serverName: serverNameOf(node.family, node.shape),
				displayLabel: displayLabelOf(node.family, node.shape),
			},
		];
	});
	const phrase = modelPhrase(infos);
	if (!infos.some((i) => i.isPartial)) return [{ color: "dim", text: `${phrase}${suffix}` }];
	const paint: PaintCall[] = [
		{ color: infos.some((i) => i.isError) ? "error" : "dim", text: blinkGlyphModel(plan.now) },
		{ color: "dim", text: `…${suffix}` },
	];
	if (plan.hint !== undefined) paint.push({ color: "dim", text: "  ⎿  " }, { color: "toolOutput", text: plan.hint });
	return paint;
};

// Production-side mapping ---------------------------------------------------------------------------

const productionInfo = (family: ToolFamily, shape: ToolNode, id: string): CompactToolInfo => ({
	toolCallId: id,
	toolName: toolNameOf(family, shape),
	args: argsOf(family, shape),
	category: modelClassify(family, shape).category ?? "other",
	isPartial: shape.isPartial,
	isError: shape.isError,
	metric: shape.metric,
	runningSince: shape.runningSince,
	serverName: family === "mcp" && shape.omitServer ? undefined : serverNameOf(family, shape),
	displayLabel: displayLabelOf(family, shape),
});

const toInputItems = (nodes: readonly Node[]): CompactInputItem<unknown>[] =>
	nodes.map((node, i) => {
		if (node.t === "spacer") return { item: { i }, kind: "transparent" as const, thinkingLike: false };
		if (node.t === "assistant") {
			const transparent = assistantTransparency({
				hasVisibleText: node.shape.text,
				hasErrorIndicator: node.shape.indicator !== "none",
				thinkingHidden: node.shape.thinking === "hidden" ? [true] : node.shape.thinking === "none" ? [] : [false],
			});
			return {
				item: { i },
				kind: transparent ? ("transparent" as const) : ("breaker" as const),
				thinkingLike: transparent && node.shape.thinking === "hidden",
			};
		}
		const c = classifyToolForCompact({
			toolName: toolNameOf(node.family, node.shape),
			args: argsOf(node.family, node.shape),
			isPartial: node.shape.isPartial,
			isTakenOverByCc: node.shape.taken,
		});
		if (c.kind !== "collapsible") return { item: { i }, kind: "breaker" as const };
		return {
			item: { i },
			kind: "collapsible" as const,
			category: c.category,
			info: productionInfo(node.family, node.shape, `t${i}`),
		};
	});

interface SegView {
	kind: "group" | "pass";
	tools: number;
	absorbed: number;
	firstToolId: string | undefined;
}

interface PlanView {
	classify: Array<{ fold: boolean; category: CompactCategory | undefined }>;
	segments: SegView[];
	flatOk: boolean;
	kinds: Array<{ kind: string; thinkingLike: boolean }>;
	inGroup: boolean[];
	groups: Array<{ rows: string[]; error: string | null; paint: PaintCall[] }>;
	counts: Array<Partial<Record<CompactCategory, number>>>;
	partitionCrash: string | null;
}

// Rendered rows carry the CC paint (raw SGR constants), so the model's plain rows are compared stripped.
const stripRow = (row: string): string =>
	row
		.replace(/\x1b\][^\x07]*\x07/g, "")
		.replace(/\x1b\][^\x1b]*(?:\x1b\\|\x1b\])/g, "")
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_[^\x07]*\x07/g, "");

const rowMatches = (row: string, want: string, width: number): boolean => {
	const w = Math.max(1, width);
	const stripped = stripRow(row);
	if (visibleWidth(stripped) > w) return false;
	const strippedWant = stripRow(want);
	if (visibleWidth(strippedWant) <= w) return stripped === strippedWant;
	return stripped === stripRow(truncateToWidth(want, w, "…"));
};

const runPlan = (plan: History): PlanView => {
	const items = toInputItems(plan.nodes);
	const classify = plan.nodes.map((node) => {
		if (node.t !== "tool") return { fold: false, category: undefined };
		const c = classifyToolForCompact({ toolName: toolNameOf(node.family, node.shape), args: argsOf(node.family, node.shape), isPartial: node.shape.isPartial, isTakenOverByCc: node.shape.taken });
		return { fold: c.kind === "collapsible", category: c.kind === "collapsible" ? c.category : undefined };
	});
	const view: SegView[] = [];
	const flat: unknown[] = [];
	const inGroup = Array.from<boolean>({ length: plan.nodes.length }).fill(false);
	const groups: Array<{ rows: string[]; error: string | null; paint: PaintCall[] }> = [];
	const counts: Array<Partial<Record<CompactCategory, number>>> = [];
	let partitionCrash: string | null = null;
	try {
		const segments = partitionCompactItems(items);
		for (const seg of segments) {
			if (seg.kind !== "group") {
				flat.push(seg.item);
				view.push({ kind: "pass", tools: 0, absorbed: 0, firstToolId: undefined });
				continue;
			}
			let tools = 0;
			const infos: CompactToolInfo[] = [];
			const groupCount: Partial<Record<CompactCategory, number>> = {};
			for (const member of seg.members) {
				flat.push(member.item);
				inGroup[(member.item as { i: number }).i] = true;
				if (member.kind !== "collapsible") continue;
				tools++;
				infos.push(member.info);
				groupCount[member.info.category] = (groupCount[member.info.category] ?? 0) + 1;
			}
			view.push({ kind: "group", tools, absorbed: seg.members.length - tools, firstToolId: seg.groupKey });
			counts.push(groupCount);
			try {
				const paint: PaintCall[] = [];
				const theme = recordingTheme(paint);
				const rows = infos.length === 1 ? [formatSingleCompactRow(theme, infos[0]!, plan.width, plan.now)] : formatGroupSummaryRows(theme, { items: infos, hint: plan.hint }, plan.width, plan.now);
				groups.push({ rows: [...rows], error: null, paint });
			} catch (error) {
				groups.push({ rows: [], error: String((error as Error)?.message ?? error), paint: [] });
			}
		}
	} catch (error) {
		partitionCrash = String((error as Error)?.message ?? error);
	}
	const flatOk = partitionCrash === null && flat.length === items.length && flat.every((f, i) => f === items[i]?.item);
	const kinds = items.map((i) => ({ kind: i.kind, thinkingLike: i.kind === "transparent" && i.thinkingLike === true }));
	return { classify, segments: view, flatOk, kinds, inGroup, groups, counts, partitionCrash };
};

// Node histories ------------------------------------------------------------------------------------

const COMMANDS: readonly string[] = [
	DEFAULT_COMMAND,
	"cat a.txt",
	"head -5 a.txt",
	"tail a.txt",
	"bat a.txt",
	"wc -l a.txt",
	"stat a.txt",
	"file a.txt",
	"rg needle",
	"grep -rn x",
	"ag x",
	"fd x",
	"find . -name x",
	"which node",
	"ls src",
	"tree src",
	"pwd",
	"git status",
	"cat a | wc",
	"a && b",
	"a; b",
	"a > b",
	"a < b",
	"a $(b)",
	"a `b`",
	"cat a\nwc",
];
const commandArb: fc.Arbitrary<string> = fc.constantFrom(...COMMANDS);
const toolShapeArb: fc.Arbitrary<ToolNode> = fc.record({
	isError: fc.boolean(),
	hasImage: fc.boolean(),
	taken: fc.boolean(),
	isPartial: fc.boolean(),
	command: commandArb,
	argsKind: fc.constantFrom<ArgsKind>("default", "missing", "null", "num", "arr", "objval", "pair78", "pair100", "notebookPathFallback"),
	server: fc.constantFrom<0 | 1 | 2>(0, 1, 2),
	mcpTool: fc.constantFrom<0 | 1>(0, 1),
	omitServer: fc.boolean(),
	metric: fc.option(fc.constantFrom("120 lines", "12 matches", "1.8s"), { nil: undefined }),
	runningSince: fc.option(fc.constantFrom(0, 1000), { nil: undefined }),
});
const assistantShapeArb: fc.Arbitrary<AssistantNode> = fc.record({
	text: fc.boolean(),
	thinking: fc.constantFrom<AssistantNode["thinking"]>("none", "hidden", "visible", "expanded"),
	indicator: fc.constantFrom<AssistantNode["indicator"]>("none", "length", "aborted", "error"),
});
const nodeArb: fc.Arbitrary<Node> = fc.oneof(
	{ arbitrary: fc.record({ t: fc.constant("tool" as const), family: fc.constantFrom(...(Object.keys(FAMILY_NAME) as ToolFamily[])), shape: toolShapeArb }), weight: 6 },
	{ arbitrary: fc.record({ t: fc.constant("assistant" as const), shape: assistantShapeArb }), weight: 2 },
	{ arbitrary: fc.record({ t: fc.constant("spacer" as const) }), weight: 1 },
	{ arbitrary: fc.record({ t: fc.constant("tool" as const), family: fc.constant("read" as ToolFamily), shape: toolShapeArb }), weight: 3 },
);
const nodeHistoryArb: fc.Arbitrary<History> = fc.record({
	nodes: fc.array(nodeArb, { maxLength: 12 }),
	width: fc.constantFrom(1, 2, 3, 40, 80, 200, 300),
	now: fc.constantFrom(0, 600, 900, 1200, 5000),
	hint: fc.option(fc.constantFrom("Read src/a.ts", "Grep(\"p\")", "$ make (3s)"), { nil: undefined }),
});

const nodeHistory = (width: number, now: number, hint: string | undefined, ...nodes: Node[]): History => ({ nodes, width, now, hint });
const defaultCommandOf = (family: ToolFamily): string => {
	const command = (FAMILY_ARGS[family] as { command?: unknown })?.command;
	return typeof command === "string" ? command : DEFAULT_COMMAND;
};
const tool = (family: ToolFamily, shape: Partial<ToolNode> = {}): Node => ({
	t: "tool",
	family,
	shape: { isError: false, hasImage: false, taken: true, isPartial: false, command: defaultCommandOf(family), argsKind: "default", server: 0, mcpTool: 0, omitServer: false, metric: undefined, runningSince: undefined, ...shape },
});
const assistant = (thinking: AssistantNode["thinking"] = "hidden", text = false, indicator: AssistantNode["indicator"] = "none"): Node => ({
	t: "assistant",
	shape: { text, thinking, indicator },
});
const spacer: Node = { t: "spacer" };

const nodeConstructed: NonNullable<GeneratedHistories<History>["constructed"]> = [
	{ name: "one settled read alone", enters: ["single-tool group", "single row without metric"], build: (): History => nodeHistory(80, 0, undefined, tool("read")) },
	{ name: "reads greps and bash in a run", enters: ["multi-tool group", "active group", "all settled group"], build: (): History => nodeHistory(200, 0, undefined, tool("read"), tool("read"), tool("read", { isPartial: true }), tool("grep"), tool("grep"), tool("bash"), tool("bash")) },
	{ name: "thinking sandwiched", enters: ["sandwiched thinking absorbed"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), assistant(), tool("grep")) },
	{ name: "thinking ahead of its tools", enters: ["leading thinking attached"], build: (): History => nodeHistory(80, 0, undefined, assistant(), tool("read"), tool("grep")) },
	{ name: "thinking ahead of a question", enters: ["trailing thinking kept", "standalone splits"], build: (): History => nodeHistory(80, 0, undefined, assistant(), tool("ask")) },
	{ name: "a standalone after an attached group", enters: ["leading thinking attached", "standalone splits"], build: (): History => nodeHistory(80, 0, undefined, assistant(), tool("read"), tool("ask")) },
	{ name: "thinking after the last tool", enters: ["trailing thinking kept"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), assistant()) },
	{ name: "a failed call folds", enters: ["error folds"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), tool("bash", { isError: true }), tool("grep")) },
	{ name: "a single failed read", enters: ["error folds", "single error row"], build: (): History => nodeHistory(200, 0, undefined, tool("read", { isError: true, metric: "120 lines" })) },
	{ name: "an active group with a failure", enters: ["error folds", "active error group"], build: (): History => nodeHistory(200, 0, undefined, tool("read", { isError: true }), tool("bash", { isPartial: true })) },
	{ name: "an active error group in the off blink phase", enters: ["error folds", "active error group", "blink off phase"], build: (): History => nodeHistory(200, 600, undefined, tool("read", { isError: true }), tool("bash", { isPartial: true })) },
	{ name: "an image read folds", enters: ["image read folds"], build: (): History => nodeHistory(80, 0, undefined, tool("read"), tool("read", { hasImage: true })) },
	{ name: "a third-party tool pops", enters: ["third-party pops"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), tool("thirdparty", { taken: false })) },
	{ name: "every never-fold name stays out", enters: ["standalone splits"], build: (): History => nodeHistory(80, 0, undefined, tool("subagent"), tool("subagentStatus"), tool("ask")) },
	{ name: "edit write notebook and pack in a run", enters: ["edit write pack fold"], build: (): History => nodeHistory(200, 0, undefined, tool("grep"), tool("read"), tool("edit"), tool("write"), tool("notebookEdit"), tool("observationPack"), tool("bash")) },
	{ name: "a notebook edit with only a path arg", enters: ["edit write pack fold"], build: (): History => nodeHistory(200, 0, undefined, tool("notebookEdit", { argsKind: "notebookPathFallback" })) },
	{ name: "an mcp pair", enters: ["mcp group"], build: (): History => nodeHistory(200, 0, undefined, tool("mcp"), tool("mcp")) },
	{ name: "three tools on one mcp server", enters: ["mcp group", "mcp same server"], build: (): History => nodeHistory(200, 0, undefined, tool("mcp", { server: 0, mcpTool: 0, omitServer: true }), tool("mcp", { server: 0, mcpTool: 1, omitServer: true }), tool("mcp", { server: 0, mcpTool: 0 })) },
	{ name: "bash shapes", enters: ["bash group", "bash pure read", "bash pure search", "bash pure list", "bash chained"], build: (): History => nodeHistory(200, 0, undefined, tool("bash", { command: "pnpm test" }), tool("bash", { command: "cat a.txt" }), tool("bash", { command: "rg needle" }), tool("bash", { command: "ls src" }), tool("bash", { command: "cat a | wc" })) },
	{ name: "an empty assistant between tools", enters: ["empty assistant absorbed"], build: (): History => nodeHistory(80, 0, undefined, tool("read"), assistant("none"), tool("read")) },
	{ name: "a visible answer splits", enters: ["visible text splits"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), assistant("hidden", true), tool("grep")) },
	{ name: "an expanded thinking splits", enters: ["expanded thinking splits"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), assistant("expanded"), tool("grep")) },
	{ name: "visible thinking splits", enters: ["visible thinking splits"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), assistant("visible"), tool("grep")) },
	{ name: "an error indicator splits", enters: ["error indicator splits"], build: (): History => nodeHistory(80, 0, undefined, tool("grep"), assistant("hidden", false, "error"), tool("grep")) },
	{ name: "spacers around a run", enters: ["spacer sandwiched absorbed", "leading spacer kept"], build: (): History => nodeHistory(80, 0, undefined, spacer, tool("read"), spacer, tool("grep"), spacer) },
	{ name: "one active read at width 3", enters: ["narrow width holds"], build: (): History => nodeHistory(3, 0, undefined, tool("read", { isPartial: true })) },
	{ name: "running bash in the off blink phase", enters: ["blink off phase"], build: (): History => nodeHistory(200, 600, undefined, tool("bash", { isPartial: true })) },
	{ name: "a single read with a metric", enters: ["single row with metric"], build: (): History => nodeHistory(200, 0, undefined, tool("read", { metric: "120 lines" })) },
	{ name: "a single settled bash with a duration metric", enters: ["single bash metric"], build: (): History => nodeHistory(200, 0, undefined, tool("bash", { metric: "1.8s" })) },
	{ name: "an active pair with a hint", enters: ["hint row shown"], build: (): History => nodeHistory(200, 0, "Read src/a.ts", tool("read", { isPartial: true }), tool("grep")) },
	{ name: "a slow running bash alone", enters: ["slow bash hint"], build: (): History => nodeHistory(200, 5000, undefined, tool("bash", { isPartial: true, command: "pnpm test", runningSince: 1000 })) },
	{ name: "a thinking run before the next tool of an attached group", enters: ["leading thinking attached", "mid-run thinking absorbed"], build: (): History => nodeHistory(80, 0, undefined, assistant(), tool("read"), assistant(), assistant(), tool("grep")) },
	{ name: "a trailing thinking run after an attached group", enters: ["leading thinking attached", "trailing thinking kept"], build: (): History => nodeHistory(80, 0, undefined, assistant(), tool("read"), assistant(), assistant()) },
	{ name: "a bash without args", enters: ["bash without args", "non-object args"], build: (): History => nodeHistory(80, 0, undefined, tool("bash", { argsKind: "missing" })) },
	{ name: "a bash with null args", enters: ["bash without args", "non-object args"], build: (): History => nodeHistory(80, 0, undefined, tool("bash", { argsKind: "null" })) },
	{ name: "an other tool with null args", enters: ["non-object args"], build: (): History => nodeHistory(80, 0, undefined, tool("thirdparty", { argsKind: "null" })) },
	{ name: "an other tool with array args", enters: ["non-object args"], build: (): History => nodeHistory(80, 0, undefined, tool("thirdparty", { argsKind: "arr" })) },
	{ name: "an args summary at the truncation boundary", enters: ["args boundary 80"], build: (): History => nodeHistory(200, 0, undefined, tool("thirdparty", { argsKind: "pair78" })) },
	{ name: "long args truncated", enters: ["long args truncated"], build: (): History => nodeHistory(200, 0, undefined, tool("thirdparty", { argsKind: "pair100" })) },
	{ name: "a script with a non-string value", enters: ["non-string arg value"], build: (): History => nodeHistory(80, 0, undefined, tool("codemode", { argsKind: "objval" })) },
	{ name: "mcp calls across two servers", enters: ["mcp group", "mcp two servers"], build: (): History => nodeHistory(200, 0, undefined, tool("mcp", { server: 0 }), tool("mcp", { server: 1 })) },
	{ name: "mcp calls across three servers", enters: ["mcp group", "mcp three servers"], build: (): History => nodeHistory(200, 0, undefined, tool("mcp", { server: 0 }), tool("mcp", { server: 1 }), tool("mcp", { server: 2 }), tool("mcp", { server: 0 })) },
];

const NODE_STATES: readonly string[] = [
	"single-tool group",
	"single row with metric",
	"single bash metric",
	"single row without metric",
	"multi-tool group",
	"active group",
	"all settled group",
	"sandwiched thinking absorbed",
	"leading thinking attached",
	"trailing thinking kept",
	"standalone splits",
	"error folds",
	"single error row",
	"active error group",
	"image read folds",
	"third-party pops",
	"edit write pack fold",
	"mcp group",
	"mcp same server",
	"bash group",
	"bash pure read",
	"bash pure search",
	"bash pure list",
	"bash chained",
	"empty assistant absorbed",
	"visible text splits",
	"expanded thinking splits",
	"visible thinking splits",
	"error indicator splits",
	"spacer sandwiched absorbed",
	"leading spacer kept",
	"narrow width holds",
	"blink off phase",
	"hint row shown",
	"slow bash hint",
	"mid-run thinking absorbed",
	"bash without args",
	"non-object args",
	"args boundary 80",
	"long args truncated",
	"non-string arg value",
	"mcp two servers",
	"mcp three servers",
];

const reachOf = (plan: History): string[] => {
	const reached = new Set<string>();
	const items = toInputItems(plan.nodes);
	const kinds = items.map((i) => i.kind);
	const model = modelPlan(plan.nodes);
	for (const seg of model.segments) {
		if (seg.kind !== "group") continue;
		const tools = seg.memberNodes.flatMap((idx) => {
			const node = plan.nodes[idx]!;
			return node.t === "tool" ? [node] : [];
		});
		if (seg.tools === 1) {
			reached.add("single-tool group");
			const node = plan.nodes[seg.memberNodes[0]!]!;
			if (node.t === "tool" && node.shape.metric !== undefined) reached.add(node.family === "bash" || node.family === "powershell" ? "single bash metric" : "single row with metric");
			if (node.t === "tool" && node.shape.metric === undefined) reached.add("single row without metric");
			if (node.t === "tool" && node.shape.isError && !node.shape.isPartial) reached.add("single error row");
		}
		if (seg.tools >= 2) reached.add("multi-tool group");
		if (tools.some((node) => node.shape.isError) && tools.some((node) => node.shape.isPartial)) reached.add("active error group");
	}
	const anyPartial = plan.nodes.some((n) => n.t === "tool" && n.shape.isPartial);
	if (anyPartial) reached.add("active group");
	if (plan.nodes.some((n) => n.t === "tool" && !n.shape.isPartial)) reached.add("all settled group");
	if (plan.hint !== undefined && anyPartial) reached.add("hint row shown");
	if (Math.floor(plan.now / 600) % 2 === 1) reached.add("blink off phase");
	plan.nodes.forEach((node, i) => {
		if (node.t === "tool" && plan.width <= 3) reached.add("narrow width holds");
		if (node.t === "spacer") {
			reached.add(modelAbsorbed(model.kinds, i) ? "spacer sandwiched absorbed" : "leading spacer kept");
			return;
		}
		if (node.t === "assistant") {
			if (kinds[i] === "transparent") {
				if (node.shape.thinking === "hidden") {
					if (modelAbsorbed(model.kinds, i)) {
						let p = i;
						while (p >= 0 && model.kinds[p]!.kind === "transparent") p--;
						if (i > p + 1) reached.add("mid-run thinking absorbed");
						else reached.add(p >= 0 && model.kinds[p]!.kind === "collapsible" ? "sandwiched thinking absorbed" : "leading thinking attached");
					} else reached.add("trailing thinking kept");
				} else reached.add("empty assistant absorbed");
			} else if (node.shape.text) reached.add("visible text splits");
			else if (node.shape.thinking === "expanded") reached.add("expanded thinking splits");
			else if (node.shape.thinking === "visible") reached.add("visible thinking splits");
			else reached.add("error indicator splits");
			return;
		}
		const c = modelClassify(node.family, node.shape);
		if (node.shape.isError) reached.add("error folds");
		if (!c.fold) {
			reached.add("standalone splits");
			if (!node.shape.taken) reached.add("third-party pops");
			return;
		}
		if (node.family === "read" && node.shape.hasImage) reached.add("image read folds");
		if (node.family === "edit" || node.family === "write" || node.family === "notebookEdit" || node.family === "observationPack") reached.add("edit write pack fold");
		if (node.family === "mcp") reached.add("mcp group");
		if (node.family === "bash" || node.family === "powershell") {
			reached.add("bash group");
			const cat = modelClassifyBash(modelArgsCommand(argsOf(node.family, node.shape)));
			if (cat === "read") reached.add("bash pure read");
			else if (cat === "search") reached.add("bash pure search");
			else if (cat === "list") reached.add("bash pure list");
			else reached.add("bash chained");
			if (node.shape.argsKind !== "default") reached.add("bash without args");
		}
		if (node.shape.argsKind !== "default") {
			const args = ARGS_PROBES[node.shape.argsKind];
			if (args === null || typeof args !== "object" || Array.isArray(args)) reached.add("non-object args");
			else {
				const pairs = Object.entries(args as Record<string, unknown>)
					.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
					.join(" ");
				if (pairs.length > 80) reached.add("long args truncated");
				if (pairs.length === 80) reached.add("args boundary 80");
				if (Object.values(args as Record<string, unknown>).some((v) => typeof v !== "string")) reached.add("non-string arg value");
			}
		}
		if (node.shape.isPartial && node.shape.runningSince !== undefined && plan.now - node.shape.runningSince > 2000) reached.add("slow bash hint");
	});
	const mcpServers = new Set<string>();
	plan.nodes.forEach((node) => {
		if (node.t === "tool" && node.family === "mcp") {
			const server = serverNameOf(node.family, node.shape);
			if (server !== undefined) mcpServers.add(server);
		}
	});
	if (mcpServers.size === 2) reached.add("mcp two servers");
	if (mcpServers.size >= 3) reached.add("mcp three servers");
	for (const seg of model.segments) {
		if (seg.kind !== "group") continue;
		const groupServers = new Set<string>();
		let mcpCount = 0;
		for (const idx of seg.memberNodes) {
			const node = plan.nodes[idx]!;
			if (node.t === "tool" && node.family === "mcp") {
				mcpCount++;
				const server = serverNameOf(node.family, node.shape);
				if (server !== undefined) groupServers.add(server);
			}
		}
		if (mcpCount >= 2 && groupServers.size === 1) reached.add("mcp same server");
	}
	return [...reached];
};

const modelCounts = (plan: History): Array<Partial<Record<CompactCategory, number>>> =>
	modelPlan(plan.nodes).segments
		.filter((s) => s.kind === "group")
		.map((seg) => {
			const counts: Partial<Record<CompactCategory, number>> = {};
			for (const idx of seg.memberNodes) {
				const node = plan.nodes[idx]!;
				if (node.t !== "tool") continue;
				const cat = modelClassify(node.family, node.shape).category ?? "other";
				counts[cat] = (counts[cat] ?? 0) + 1;
			}
			return counts;
		});

// CG-01: never fold ---------------------------------------------------------------------------------

oracleProperty<History, { classify: PlanView["classify"]; bashClass: Array<"read" | "search" | "list" | "bash"> }>({
	id: "cg-01-never-fold",
	law: {
		statement:
			"For every tool and status transition, a CC-owned errored tool folds in its normal category; only no CC takeover or a never-fold name (subagent*, ask_user_question) is classified standalone; edit, write, notebook_edit, observation_pack and image reads are collapsible in their categories, and no standalone item ever appears inside a CompactGroup.",
		authority: "Compact-mode error-folding user direction, superseding Spec §6 LAW-CG-01 and §3.1 in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Classification is judged over the plan's 24 tool-name families with fixed sample args; bash folding varies the command string.",
	},
	histories: { arbitrary: nodeHistoryArb, runs: 100, fixedSeeds: [3, 9], constructed: nodeConstructed, states: NODE_STATES },
	reached: reachOf,
	model: (plan: History) => ({
		classify: plan.nodes.map((node) => {
			if (node.t !== "tool") return { fold: false, category: undefined };
			const c = modelClassify(node.family, node.shape);
			return { fold: c.fold, category: c.category };
		}),
		bashClass: plan.nodes.filter((n) => n.t === "tool" && (n.family === "bash" || n.family === "powershell")).map((n) => (n.t === "tool" ? modelClassifyBash(n.shape.command) : "bash")),
	}),
	driver: (plan: History, observe) => {
		const view = runPlan(plan);
		observe("classify", view.classify);
		observe(
			"bashClass",
			plan.nodes.filter((n) => n.t === "tool" && (n.family === "bash" || n.family === "powershell")).map((n) => (n.t === "tool" ? classifyBashCommand(n.shape.command) : "bash")),
		);
		observe("inGroup", view.inGroup);
	},
	check: (plan, obs, expected) => {
		const actual = obs.find((o) => o.checkpoint === "classify")?.value as PlanView["classify"] | undefined;
		const bashClass = obs.find((o) => o.checkpoint === "bashClass")?.value as Array<"read" | "search" | "list" | "bash"> | undefined;
		const verdict =
			differs("classify", "cg-01", actual, expected.classify, "classification disagrees with the never-fold and category tables")
			?? differs("bashClass", "cg-01", bashClass, expected.bashClass, "bash command classification disagrees with the first-word table");
		if (verdict) return verdict;
		const inGroup = obs.find((o) => o.checkpoint === "inGroup")?.value as boolean[] | undefined;
		const kinds = modelPlan(plan.nodes).kinds;
		for (let i = 0; i < plan.nodes.length; i++) {
			if (plan.nodes[i]!.t !== "tool") continue;
			if (kinds[i]!.kind !== "collapsible" && inGroup?.[i]) return violation("cg-01", `standalone item ${i} folded into a group`);
		}
		return pass;
	},
	owns: ["extensions/lib/cc-tool-group.ts#classifyToolForCompact", "extensions/lib/cc-tool-group.ts#classifyBashCommand"],
	calibrations: [
		{
			name: "a failed call is classified standalone",
			law: "cg-01",
			history: { constructed: "a failed call folds" },
			corrupt: (trace) =>
				trace.map((o) =>
					o.checkpoint === "classify"
						? { checkpoint: "classify", value: (o.value as PlanView["classify"]).map((v, i) => (i === 1 ? { fold: false, category: undefined } : v)) }
						: o,
				),
			driver: (plan, observe) => {
				const view = runPlan(plan);
				observe("classify", view.classify);
				observe("bashClass", plan.nodes.filter((n) => n.t === "tool" && (n.family === "bash" || n.family === "powershell")).map((n) => (n.t === "tool" ? classifyBashCommand(n.shape.command) : "bash")));
				observe("inGroup", view.inGroup);
			},
		},
	],
});

// CG-02: count conservation -------------------------------------------------------------------------

oracleProperty<History, { segments: SegView[]; counts: Array<Partial<Record<CompactCategory, number>>> }>({
	id: "cg-02-counts",
	// The kind checks in the group-continuation scan are pure dispatch: any extra site evaluation is a mutant.
	work: { ratio: 1 },
	law: {
		statement:
			"For every sequence, each CompactGroup's per-category counts sum to the group's tool count, the groups and passthroughs in order cover every item exactly once, and no item is lost or duplicated.",
		authority: "Spec §6 LAW-CG-02, approved in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Category naming itself is LAW-CG-01's checkpoint; this law judges the partition's bookkeeping.",
	},
	histories: { arbitrary: nodeHistoryArb, runs: 100, fixedSeeds: [4, 8], constructed: nodeConstructed, states: NODE_STATES },
	reached: reachOf,
	model: (plan: History) => ({
		segments: modelPlan(plan.nodes).segments.map((s) => ({ kind: s.kind, tools: s.tools, absorbed: s.absorbed, firstToolId: s.firstToolId })),
		counts: modelCounts(plan),
	}),
	driver: (plan: History, observe) => {
		const view = runPlan(plan);
		observe("partitionCrash", view.partitionCrash);
		observe("segments", view.segments);
		observe("counts", view.counts);
		observe("flatOk", view.flatOk);
	},
	check: (_plan, obs, expected) => {
		const partitionCrash = obs.find((o) => o.checkpoint === "partitionCrash")?.value as string | null | undefined;
		const segments = obs.find((o) => o.checkpoint === "segments")?.value as SegView[] | undefined;
		const counts = obs.find((o) => o.checkpoint === "counts")?.value as PlanView["counts"] | undefined;
		const flatOk = obs.find((o) => o.checkpoint === "flatOk")?.value as boolean | undefined;
		return (
			differs("crash", "cg-02", partitionCrash, null, "partitionCompactItems threw on a well-formed plan")
			?? differs("flat", "cg-02", flatOk, true, "flattening the segments did not return every original item exactly once")
			?? differs("segments", "cg-02", segments, expected.segments, "segment structure disagrees with the model")
			?? differs("counts", "cg-02", counts, expected.counts, "per-group category counts disagree with the model")
			?? pass
		);
	},
	owns: ["extensions/lib/cc-tool-group.ts#partitionCompactItems"],
	calibrations: [
		{
			name: "the last tool of a group is dropped",
			law: "cg-02",
			history: { constructed: "reads greps and bash in a run" },
			corrupt: (trace) =>
				trace.map((o) => {
					if (o.checkpoint !== "segments") return o;
					const segments = (o.value as SegView[]).map((s) => ({ ...s }));
					const last = segments[segments.length - 1]!;
					if (last.kind === "group" && last.tools > 0) segments[segments.length - 1] = { ...last, tools: last.tools - 1 };
					return { checkpoint: "segments", value: segments };
				}),
			driver: (plan, observe) => {
				const view = runPlan(plan);
				observe("partitionCrash", view.partitionCrash);
				observe("segments", view.segments);
				observe("counts", view.counts);
				observe("flatOk", true);
			},
		},
	],
});

// CG-03: single vs multi shape ----------------------------------------------------------------------

oracleProperty<History, { groups: Array<{ rows: string[]; error: string | null; paint: PaintCall[] }> }>({
	id: "cg-03-shape",
	law: {
		statement:
			"A group of exactly one tool renders one line carrying the tool's target (never a singular count such as '1 file'); a settled errored single row paints its dot and failed tail with error, and a group of two or more renders at most two lines while active (summary plus optional ⎿ hint) with a breathing dot painted error when any member errored and dim otherwise, then exactly one two-space-indented dim line without a dot when settled.",
		authority: "Compact-mode error-folding user direction, superseding Spec §6 LAW-CG-03, §3.3 and decision D3 in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Rows are compared under a recording identity theme at the plan width; exact ANSI bytes and the hint's provenance are judged elsewhere (CG-05, CG-07).",
	},
	histories: { arbitrary: nodeHistoryArb, runs: 100, fixedSeeds: [5, 7], constructed: nodeConstructed, states: NODE_STATES },
	reached: reachOf,
	model: (plan: History) => ({
		groups: modelPlan(plan.nodes).segments
			.filter((s) => s.kind === "group")
			.map((s) => ({ rows: modelGroupRows(plan, s), error: null, paint: modelPaintCalls(plan, s) })),
	}),
	driver: (plan: History, observe) => {
		observe("groups", runPlan(plan).groups);
	},
	check: (plan, obs, expected) => {
		const groups = obs.find((o) => o.checkpoint === "groups")?.value as PlanView["groups"] | undefined;
		if (groups === undefined) return differs("groups", "cg-03", undefined, expected.groups.length, "no group renders observed") ?? pass;
		const widthProblems: string[] = [];
		for (let g = 0; g < expected.groups.length; g++) {
			const a = groups[g];
			const e = expected.groups[g]!;
			const verdict = differs(`group[${g}]`, "cg-05", a?.error, null, "a group render threw");
			if (verdict) return verdict;
			const rowCount = differs(`group[${g}]`, "cg-03", a?.rows.length, e.rows.length, "row count disagrees with the shape law");
			if (rowCount) return rowCount;
			for (let r = 0; r < e.rows.length; r++) {
				const row = a?.rows[r] ?? "";
				if (!rowMatches(row, e.rows[r]!, plan.width)) widthProblems.push(`group[${g}] row[${r}]: ${JSON.stringify(row)} vs ${JSON.stringify(e.rows[r])}`);
			}
			const paintVerdict = differs(`group[${g}] paint`, "cg-03", a?.paint, e.paint, "paint colors disagree with the error/breathing-dot model");
			if (paintVerdict) return paintVerdict;
		}
		if (widthProblems.length > 0) return violation("cg-03", `row text disagrees with the model: ${widthProblems[0]}`);
		return pass;
	},
	owns: ["extensions/lib/cc-tool-group.ts#formatSingleCompactRow", "extensions/lib/cc-tool-group.ts#formatGroupSummaryRows"],
	calibrations: [
		{
			name: "a lone read becomes a count",
			law: "cg-03",
			history: { constructed: "one settled read alone" },
			corrupt: (trace) =>
				trace.map((o) => {
					if (o.checkpoint !== "groups") return o;
					const groups = o.value as PlanView["groups"];
					return { checkpoint: "groups", value: [{ ...groups[0]!, rows: ["⏺ Read 1 file (ctrl+o to expand)"] }] };
				}),
			driver: (plan, observe) => {
				observe("groups", runPlan(plan).groups);
			},
		},
	],
});

// CG-04: global expansion authority -----------------------------------------------------------------

interface TrackerOp {
	op: "toggle" | "global";
	key: number;
	value: boolean;
}
interface TrackerHistory {
	ops: readonly TrackerOp[];
}
const trackerStates = ["local override under global off", "global on wins", "a global flip drops locals"];

oracleProperty<TrackerHistory, { answers: Array<{ global: boolean; g0: boolean; g1: boolean }> }>({
	id: "cg-04-global",
	law: {
		statement:
			"When global expansion is on every group answers expanded whatever was clicked locally; a local override only answers while the global flag it was made under still holds, so flipping global off collapses every group.",
		authority: "Spec §6 LAW-CG-04 and §3.4, approved in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Two group keys are exercised; the answer is the tracker's boolean, not the rendered rows.",
	},
	histories: {
		arbitrary: fc.record({ ops: fc.array(fc.oneof(fc.record({ op: fc.constant("toggle" as const), key: fc.constantFrom(0, 1), value: fc.constant(true) }), fc.record({ op: fc.constant("global" as const), key: fc.constant(0), value: fc.boolean() })), { maxLength: 8 }) }),
		runs: 100,
		fixedSeeds: [2, 6],
		constructed: [
			{ name: "click then global on then off", enters: ["local override under global off", "global on wins", "a global flip drops locals"], build: (): TrackerHistory => ({ ops: [{ op: "toggle", key: 0, value: true }, { op: "global", key: 0, value: true }, { op: "global", key: 0, value: false }] }) },
			{ name: "click under global on", enters: ["global on wins"], build: (): TrackerHistory => ({ ops: [{ op: "global", key: 0, value: true }, { op: "toggle", key: 1, value: true }] }) },
			{ name: "two locals under global off", enters: ["local override under global off"], build: (): TrackerHistory => ({ ops: [{ op: "toggle", key: 0, value: true }, { op: "toggle", key: 1, value: true }] }) },
		],
		states: trackerStates,
	},
	reached: (plan: TrackerHistory): string[] => {
		const reached = new Set<string>();
		let global = false;
		for (const op of plan.ops) {
			if (op.op === "global") {
				if (global && !op.value) reached.add("a global flip drops locals");
				global = op.value;
				if (global) reached.add("global on wins");
			} else {
				reached.add(global ? "global on wins" : "local override under global off");
			}
		}
		return [...reached];
	},
	model: (plan: TrackerHistory) => {
		const answers: Array<{ global: boolean; g0: boolean; g1: boolean }> = [];
		const overrides = new Map<number, { value: boolean; atGlobal: boolean }>();
		let global = false;
		let seen: boolean | undefined = undefined;
		const effective = (key: number): boolean => {
			if (global) return true;
			const o = overrides.get(key);
			return o !== undefined && o.atGlobal === global ? o.value : false;
		};
		for (const op of plan.ops) {
			if (op.op === "global") {
				if (seen !== undefined && op.value !== seen) overrides.clear();
				seen = op.value;
				global = op.value;
			} else {
				const next = !effective(op.key);
				overrides.set(op.key, { value: next, atGlobal: global });
			}
			answers.push({ global, g0: effective(0), g1: effective(1) });
		}
		return { answers };
	},
	driver: (plan: TrackerHistory, observe) => {
		const tracker = createGroupExpansionTracker();
		let global = false;
		let seen: boolean | undefined = undefined;
		const answers: Array<{ global: boolean; g0: boolean; g1: boolean }> = [];
		for (const op of plan.ops) {
			if (op.op === "global") {
				if (seen !== undefined && op.value !== seen) tracker.clearAll();
				seen = op.value;
				global = op.value;
			} else void tracker.toggle(`g${op.key}`, global);
			answers.push({ global, g0: tracker.effective("g0", global), g1: tracker.effective("g1", global) });
		}
		observe("answers", answers);
	},
	check: (_plan, obs, expected) => differs("answers", "cg-04", obs.find((o) => o.checkpoint === "answers")?.value, expected.answers, "expansion answers disagree with the authority model") ?? pass,
	owns: ["extensions/lib/cc-tool-group.ts#createGroupExpansionTracker"],
	calibrations: [
		{
			name: "a local override survives a global flip",
			law: "cg-04",
			history: { constructed: "click then global on then off" },
			corrupt: (trace) => {
				const answers = trace.find((o) => o.checkpoint === "answers")?.value as Array<{ global: boolean; g0: boolean; g1: boolean }> | undefined;
				if (!answers || answers.length === 0) return undefined;
				const patched = answers.map((a, i) => (i === answers.length - 1 ? { ...a, g0: true } : a));
				return trace.map((o) => (o.checkpoint === "answers" ? { checkpoint: "answers", value: patched } : o));
			},
			driver: (plan, observe) => {
				const tracker = createGroupExpansionTracker();
				let global = false;
				let seen: boolean | undefined = undefined;
				const answers: Array<{ global: boolean; g0: boolean; g1: boolean }> = [];
				for (const op of plan.ops) {
					if (op.op === "global") {
						if (seen !== undefined && op.value !== seen) tracker.clearAll();
						seen = op.value;
						global = op.value;
					} else void tracker.toggle(`g${op.key}`, global);
					answers.push({ global, g0: tracker.effective("g0", global), g1: tracker.effective("g1", global) });
				}
				observe("answers", answers);
			},
		},
	],
});

// CG-05: width and zero-throw -----------------------------------------------------------------------

const NASTY_CHARS: readonly string[] = ["漢", "語", "👍", "a", "9", " ", "…", "\x1b[31m", "\x1b[0m", "\x1b_pi:fc\x07", "\x1b]8;;x\x07"];
const nastyChar = fc.constantFrom(...NASTY_CHARS);
const nastyArb: fc.Arbitrary<readonly string[]> = fc.array(nastyChar, { maxLength: 24 });
const joinChars = (parts: readonly string[]): string => parts.join("");
interface WidthHistory {
	width: number;
	textParts: readonly string[];
	toolName: "read" | "grep" | "bash";
	isPartial: boolean;
	metricParts: readonly string[] | undefined;
	hintParts: readonly string[];
	searchCount: number;
	readCount: number;
	bashCount: number;
	now: number;
}
const widthHistoryArb: fc.Arbitrary<WidthHistory> = fc.record({
	width: fc.integer({ min: 1, max: 300 }),
	textParts: nastyArb,
	toolName: fc.constantFrom<"read" | "grep" | "bash">("read", "grep", "bash"),
	isPartial: fc.boolean(),
	metricParts: fc.option(nastyArb, { nil: undefined }),
	hintParts: nastyArb,
	searchCount: fc.integer({ min: 0, max: 3 }),
	readCount: fc.integer({ min: 0, max: 3 }),
	bashCount: fc.integer({ min: 0, max: 3 }),
	now: fc.integer({ min: 0, max: 1200 }),
});

const widthInfo = (h: WidthHistory): CompactToolInfo => {
	const text = joinChars(h.textParts);
	return {
		toolCallId: "t0",
		toolName: h.toolName,
		args: h.toolName === "read" ? { path: text } : h.toolName === "grep" ? { pattern: text } : { command: text },
		category: h.toolName === "read" ? "read" : h.toolName === "grep" ? "search" : "bash",
		isPartial: h.isPartial,
		isError: false,
		metric: h.metricParts === undefined ? undefined : joinChars(h.metricParts),
	};
};

const widthGroupItems = (h: WidthHistory): CompactToolInfo[] => {
	const items: CompactToolInfo[] = [];
	const make = (toolName: string, category: CompactCategory, partial: boolean): CompactToolInfo => ({
		toolCallId: `g${items.length}`,
		toolName,
		args: toolName === "grep" ? { pattern: "p" } : toolName === "read" ? { path: "p" } : { command: "c" },
		category,
		isPartial: partial,
		isError: false,
	});
	for (let i = 0; i < h.searchCount; i++) items.push(make("grep", "search", h.isPartial && i === 0));
	for (let i = 0; i < h.readCount; i++) items.push(make("read", "read", false));
	for (let i = 0; i < h.bashCount; i++) items.push(make("bash", "bash", false));
	return items;
};

oracleProperty<WidthHistory, { width: number }>({
	id: "cg-05-width",
	law: {
		statement:
			"For every input combination and every terminal width from 1 to 300, rendering a single row or a group summary neither throws and every returned line's visible width fits the width.",
		authority: "Spec §6 LAW-CG-05, approved in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Lines are measured with pi-tui's visibleWidth, the same measure pi-tui's main screen enforces; content equality is CG-03's checkpoint.",
	},
	histories: {
		arbitrary: widthHistoryArb,
		runs: 100,
		fixedSeeds: [1, 11],
		constructed: [
			{ name: "everything at width 1", enters: ["width one holds"], build: (base: WidthHistory): WidthHistory => ({ ...base, width: 1, textParts: ["漢", "漢", "\x1b[31m", "a", "9", " ", "\x1b[0m"], hintParts: ["👍", "👍", "👍"], searchCount: 2, readCount: 2, bashCount: 2 }) },
			{ name: "a metric of pure escape codes", enters: ["escape metric"], build: (base: WidthHistory): WidthHistory => ({ ...base, metricParts: ["\x1b_pi:fc\x07", "\x1b[31m", "\x1b[0m"] }) },
		],
		states: ["width one holds", "escape metric"],
	},
	reached: (plan: WidthHistory): string[] => {
		const reached: string[] = [];
		if (plan.width === 1) reached.push("width one holds");
		if (plan.metricParts !== undefined && visibleWidth(joinChars(plan.metricParts)) === 0) reached.push("escape metric");
		return reached;
	},
	model: (plan: WidthHistory) => ({ width: Math.max(1, plan.width) }),
	driver: (plan: WidthHistory, observe) => {
		const out: Array<{ kind: string; rows: string[]; error: string | null }> = [];
		const run = (kind: string, fn: () => string | string[]): void => {
			try {
				const rows = fn();
				out.push({ kind, rows: Array.isArray(rows) ? [...rows] : [rows], error: null });
			} catch (error) {
				out.push({ kind, rows: [], error: String((error as Error)?.message ?? error) });
			}
		};
		run("single", () => formatSingleCompactRow(identityTheme, widthInfo(plan), plan.width, plan.now));
		const items = widthGroupItems(plan);
		const hint = joinChars(plan.hintParts);
		if (items.length > 0) run("group", () => formatGroupSummaryRows(identityTheme, { items, hint: hint === "" ? undefined : hint }, plan.width, plan.now));
		observe("render", out);
	},
	check: (plan, obs): Verdict => {
		const renders = obs.find((o) => o.checkpoint === "render")?.value as Array<{ kind: string; rows: string[]; error: string | null }> | undefined;
		if (renders === undefined) return violation("cg-05", "no render observed");
		for (const render of renders) {
			if (render.error !== null) return violation("cg-05", `a render threw: ${render.error}`);
			for (const row of render.rows) {
				if (visibleWidth(row) > Math.max(1, plan.width)) return violation("cg-05", `row of width ${visibleWidth(row)} overflows ${plan.width}: ${JSON.stringify(row)}`);
			}
		}
		return pass;
	},
	owns: ["extensions/lib/cc-tool-group.ts#formatSingleCompactRow", "extensions/lib/cc-tool-group.ts#formatGroupSummaryRows"],
	calibrations: [
		{
			name: "a driver that skips truncation",
			law: "cg-05",
			history: { constructed: "everything at width 1" },
			corrupt: (trace) =>
				trace.map((o) => {
					if (o.checkpoint !== "render") return o;
					const renders = (o.value as Array<{ kind: string; rows: string[]; error: string | null }>).map((r) => ({ ...r, rows: r.rows.map((row) => `${row}${"x".repeat(40)}`) }));
					return { checkpoint: "render", value: renders };
				}),
			driver: (plan, observe) => {
				const rows = [formatSingleCompactRow(identityTheme, widthInfo(plan), plan.width, plan.now)];
				observe("render", [{ kind: "single", rows: [...rows], error: null }]);
			},
		},
	],
});

// CG-06: transparent boundaries ---------------------------------------------------------------------

oracleProperty<History, { kinds: Array<{ kind: string; thinkingLike: boolean }>; inGroup: boolean[] }>({
	id: "cg-06-boundary",
	law: {
		statement:
			"An assistant message with visible text, an error/truncation indicator, or any visible thinking run is a hard boundary between groups; a hidden-thinking placeholder or spacer is absorbed only sandwiched between two collapsible tools or as a transparent run directly before a group whose last item is hidden thinking, and a hidden thinking placeholder ahead of a standalone-only turn stays visible.",
		authority: "Spec §6 LAW-CG-06, §3.2 merge rules and decision D1/AC-07, approved in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Spacers carry no thinking flavor; an empty assistant message counts as transparent (it renders nothing).",
	},
	histories: { arbitrary: nodeHistoryArb, runs: 100, fixedSeeds: [3, 10], constructed: nodeConstructed, states: NODE_STATES },
	reached: reachOf,
	model: (plan: History) => {
		const model = modelPlan(plan.nodes);
		return { kinds: model.kinds.map((k) => ({ kind: k.kind, thinkingLike: k.thinkingLike })), inGroup: model.absorbed };
	},
	driver: (plan: History, observe) => {
		const view = runPlan(plan);
		observe("kinds", view.kinds);
		observe("inGroup", view.inGroup);
		observe("transparent", plan.nodes.map((node) => (node.t === "assistant" ? assistantTransparency({ hasVisibleText: node.shape.text, hasErrorIndicator: node.shape.indicator !== "none", thinkingHidden: node.shape.thinking === "hidden" ? [true] : node.shape.thinking === "none" ? [] : [false] }) : undefined)));
	},
	check: (plan, obs, expected) => {
		const kinds = obs.find((o) => o.checkpoint === "kinds")?.value as PlanView["kinds"] | undefined;
		const inGroup = obs.find((o) => o.checkpoint === "inGroup")?.value as boolean[] | undefined;
		const transparent = obs.find((o) => o.checkpoint === "transparent")?.value as Array<boolean | undefined> | undefined;
		const modelAssistant = plan.nodes.map((node) => (node.t === "assistant" ? !node.shape.text && node.shape.indicator === "none" && (node.shape.thinking === "hidden" ? [true] : node.shape.thinking === "none" ? [] : [false]).every((h) => h) : undefined));
		return (
			differs("transparent", "cg-06", transparent, modelAssistant, "assistant transparency disagrees with the visibility rule")
			?? differs("kinds", "cg-06", kinds, expected.kinds, "node kinds disagree with the model")
			?? differs("inGroup", "cg-06", inGroup, expected.inGroup, "absorption disagrees with the model")
			?? pass
		);
	},
	owns: ["extensions/lib/cc-tool-group.ts#assistantTransparency", "extensions/lib/cc-tool-group.ts#partitionCompactItems"],
	calibrations: [
		{
			name: "visible text stops being a boundary",
			law: "cg-06",
			history: { constructed: "a visible answer splits" },
			corrupt: (trace) => {
				const inGroup = trace.find((o) => o.checkpoint === "inGroup")?.value as boolean[];
				if (!inGroup) return undefined;
				const patched = inGroup.map((v, i) => (i === 1 ? true : v));
				return trace.map((o) => (o.checkpoint === "inGroup" ? { checkpoint: "inGroup", value: patched } : o));
			},
			driver: (plan, observe) => {
				const view = runPlan(plan);
				observe("kinds", view.kinds);
				observe("inGroup", view.inGroup);
				observe("transparent", plan.nodes.map((node) => (node.t === "assistant" ? assistantTransparency({ hasVisibleText: node.shape.text, hasErrorIndicator: node.shape.indicator !== "none", thinkingHidden: node.shape.thinking === "hidden" ? [true] : node.shape.thinking === "none" ? [] : [false] }) : undefined)));
			},
		},
	],
});

// CG-07: hint behavior ------------------------------------------------------------------------------

type HintOp =
	| { kind: "hint"; key: 0 | 1; candidate: string | undefined; settled: boolean; dt: number }
	| { kind: "prune"; active: readonly (0 | 1)[]; probeKey: 0 | 1; probeCandidate: string; dt: number };
interface HintHistory {
	minMs: number;
	ops: readonly HintOp[];
	bashCommand: string;
	elapsed: number;
	readPath: string;
	settledElapsed: number;
}
const hintHistoryArb: fc.Arbitrary<HintHistory> = fc.record({
	minMs: fc.constant(600),
	ops: fc.array(
		fc.oneof(
			{
				arbitrary: fc.record({
					kind: fc.constant("hint" as const),
					key: fc.constantFrom<0 | 1>(0, 1),
					candidate: fc.option(fc.constantFrom("Read a.ts", "Grep(\"p\")", "$ make (3s)"), { nil: undefined }),
					settled: fc.boolean(),
					dt: fc.constantFrom(0, 50, 100, 300, 600, 700, 900),
				}),
				weight: 8,
			},
			{
				arbitrary: fc.record({
					kind: fc.constant("prune" as const),
					active: fc.array(fc.constantFrom<0 | 1>(0, 1), { maxLength: 2 }),
					probeKey: fc.constantFrom<0 | 1>(0, 1),
					probeCandidate: fc.constantFrom("After prune", "Next hint"),
					dt: fc.constantFrom(0, 50, 100, 300, 600, 700, 900),
				}),
				weight: 1,
			},
		),
		{ maxLength: 8 },
	),
	bashCommand: fc.constantFrom("pnpm test", "make all", "cat a | wc"),
	elapsed: fc.integer({ min: 0, max: 30_000 }),
	readPath: fc.constantFrom("src/a.ts", "docs/x.md"),
	settledElapsed: fc.integer({ min: 0, max: 30_000 }),
});

const modelHintText = (info: CompactToolInfo, now: number): string => {
	const label = modelLabel(info.toolName, info.displayLabel);
	const command = typeof (info.args as { command?: unknown })?.command === "string" ? (info.args as { command: string }).command : "";
	const target = modelTargetText(info.toolName, info.args, command);
	const tgt = target.bare ? ` ${target.text}` : `(${target.text})`;
	if (info.toolName === "bash" && info.isPartial && info.runningSince !== undefined && now - info.runningSince > 2000) {
		const elapsed = now - info.runningSince!;
		const s = Math.round(elapsed / 1000);
		const shown = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
		return `$ ${target.text} (${shown})`;
	}
	return `${label}${tgt}`;
};

oracleProperty<HintHistory, { hints: Array<string | undefined>; pruneErrors: Array<string | null>; bashText: string; readText: string; settledText: string }>({
	id: "cg-07-hint",
	// The hint conditions are pure boolean work: any extra site evaluation beyond the model's is a mutant, not a slower path.
	work: { ratio: 1 },
	law: {
		statement:
			"The ⎿ hint names the current activity — a bash running past two seconds shows its elapsed time — and the stabilizer keeps the previous hint while a new one is younger than the minimum display time, adopts it once the time is up, and drops the hint row as soon as every tool in the group has settled; pruning drops inactive group keys while active keys keep their windows.",
		authority: "Spec §3.3 anti-flicker rule (MIN_HINT_DISPLAY_MS = 600, slow bash at 2000 ms) and AC-08, approved in specs/2026-12-31-cctui-compact-mode.md.",
		limits: "Which candidate the projection picks (newest running, else newest settled) is the caller's rule; the stabilizer judges the candidate it is handed.",
	},
	histories: {
		arbitrary: hintHistoryArb,
		runs: 100,
		fixedSeeds: [7, 13],
			constructed: [
				{ name: "switch inside the window", enters: ["young candidate keeps old hint"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [{ kind: "hint", key: 0, candidate: "Read a.ts", settled: false, dt: 0 }, { kind: "hint", key: 0, candidate: "Grep(\"p\")", settled: false, dt: 100 }] }) },
				{ name: "switch after the window", enters: ["aged candidate adopts"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [{ kind: "hint", key: 0, candidate: "Read a.ts", settled: false, dt: 0 }, { kind: "hint", key: 0, candidate: "Grep(\"p\")", settled: false, dt: 700 }] }) },
				{ name: "settle drops at once", enters: ["settled drops immediately"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [{ kind: "hint", key: 0, candidate: "Read a.ts", settled: false, dt: 0 }, { kind: "hint", key: 0, candidate: "Read a.ts", settled: true, dt: 50 }] }) },
				{ name: "prune drops an inactive hint", enters: ["prune drops inactive key"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [{ kind: "hint", key: 0, candidate: "Read a.ts", settled: false, dt: 0 }, { kind: "prune", active: [1], probeKey: 0, probeCandidate: "After prune", dt: 100 }] }) },
				{ name: "prune keeps an active hint", enters: ["prune keeps active key"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [{ kind: "hint", key: 0, candidate: "Read a.ts", settled: false, dt: 0 }, { kind: "prune", active: [0], probeKey: 0, probeCandidate: "After prune", dt: 100 }] }) },
				{ name: "a slow bash", enters: ["slow bash shows elapsed"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [], elapsed: 4000 }) },
				{ name: "a bash at exactly two seconds", enters: ["fast bash hides elapsed"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [], elapsed: 2000 }) },
				{ name: "a settled bash with a stale runningSince", enters: ["stale runningSince settled bash"], build: (base: HintHistory): HintHistory => ({ ...base, ops: [], settledElapsed: 4000 }) },
			],
			states: ["young candidate keeps old hint", "aged candidate adopts", "settled drops immediately", "slow bash shows elapsed", "fast bash hides elapsed", "stale runningSince settled bash", "prune drops inactive key", "prune keeps active key"],
		},
	reached: (plan: HintHistory): string[] => {
		const reached = new Set<string>();
		let clock = 0;
		let current: string | undefined = undefined;
		let shownAt = 0;
		const noteCandidate = (candidate: string): void => {
			if (current === undefined) {
				current = candidate;
				shownAt = clock;
				return;
			}
			if (current !== candidate) {
				if (clock - shownAt < plan.minMs) reached.add("young candidate keeps old hint");
				else reached.add("aged candidate adopts");
				current = clock - shownAt < plan.minMs ? current : candidate;
				shownAt = clock - shownAt < plan.minMs ? shownAt : clock;
			}
		};
		for (const op of plan.ops) {
			clock += op.dt;
			if (op.kind === "prune") {
				reached.add(op.active.includes(op.probeKey) ? "prune keeps active key" : "prune drops inactive key");
				noteCandidate(op.probeCandidate);
				continue;
			}
			if (op.settled || op.candidate === undefined) {
				reached.add("settled drops immediately");
				current = undefined;
				continue;
			}
			noteCandidate(op.candidate);
		}
		if (plan.elapsed > 2000) reached.add("slow bash shows elapsed");
		else reached.add("fast bash hides elapsed");
		if (plan.settledElapsed > 2000) reached.add("stale runningSince settled bash");
		return [...reached];
	},
	model: (plan: HintHistory) => {
		const hints: Array<string | undefined> = [];
		const state = new Map<0 | 1, { hint: string; shownAt: number }>();
		let clock = 0;
		const offer = (key: 0 | 1, candidate: string | undefined, settled: boolean): void => {
			if (settled || candidate === undefined) {
				state.delete(key);
				hints.push(undefined);
				return;
			}
			const cur = state.get(key);
			if (cur === undefined) {
				state.set(key, { hint: candidate, shownAt: clock });
				hints.push(candidate);
				return;
			}
			if (cur.hint === candidate || clock - cur.shownAt < plan.minMs) {
				hints.push(cur.hint);
				return;
			}
			state.set(key, { hint: candidate, shownAt: clock });
			hints.push(candidate);
		};
		for (const op of plan.ops) {
			clock += op.dt;
			if (op.kind === "prune") {
				for (const key of Array.from(state.keys())) if (!op.active.includes(key)) state.delete(key);
				offer(op.probeKey, op.probeCandidate, false);
				continue;
			}
			offer(op.key, op.candidate, op.settled);
		}
		const now = 5000;
		const bashText = modelHintText({ toolCallId: "b", toolName: "bash", args: { command: plan.bashCommand }, category: "bash", isPartial: true, isError: false, runningSince: now - plan.elapsed }, now);
		const readText = modelHintText({ toolCallId: "r", toolName: "read", args: { path: plan.readPath }, category: "read", isPartial: true, isError: false }, now);
		const settledText = modelHintText({ toolCallId: "sb", toolName: "bash", args: { command: plan.bashCommand }, category: "bash", isPartial: false, isError: false, runningSince: now - plan.settledElapsed }, now);
		return { hints, pruneErrors: plan.ops.filter((op) => op.kind === "prune").map(() => null), bashText, readText, settledText };
	},
	driver: (plan: HintHistory, observe) => {
		const stab = createHintStabilizer(plan.minMs);
		let clock = 0;
		const hints: Array<string | undefined> = [];
		const pruneErrors: Array<string | null> = [];
		const safe = (fn: () => string | undefined): string | undefined => {
			try {
				return fn();
			} catch (error) {
				return `⟨crash⟩ ${String((error as Error)?.message ?? error)}`;
			}
		};
		for (const op of plan.ops) {
			clock += op.dt;
			if (op.kind === "prune") {
				try {
					const prunable = stab as unknown as { prune?: (activeKeys: ReadonlySet<string>) => void };
					if (typeof prunable.prune !== "function") throw new Error("prune missing");
					prunable.prune(new Set(op.active.map((key) => `g${key}`)));
					pruneErrors.push(null);
				} catch (error) {
					pruneErrors.push(String((error as Error)?.message ?? error));
				}
				hints.push(safe(() => stab.hint(`g${op.probeKey}`, op.probeCandidate, false, clock)));
				continue;
			}
			hints.push(safe(() => stab.hint(`g${op.key}`, op.candidate, op.settled, clock)));
		}
		const now = 5000;
		const bashText = safe(() => compactHintText({ toolCallId: "b", toolName: "bash", args: { command: plan.bashCommand }, category: "bash", isPartial: true, isError: false, runningSince: now - plan.elapsed }, now));
		const readText = safe(() => compactHintText({ toolCallId: "r", toolName: "read", args: { path: plan.readPath }, category: "read", isPartial: true, isError: false }, now));
		const settledText = safe(() => compactHintText({ toolCallId: "sb", toolName: "bash", args: { command: plan.bashCommand }, category: "bash", isPartial: false, isError: false, runningSince: now - plan.settledElapsed }, now));
		observe("hints", hints);
		observe("pruneErrors", pruneErrors);
		observe("texts", { bashText, readText, settledText });
	},
	check: (plan, obs, expected) => {
		const hints = obs.find((o) => o.checkpoint === "hints")?.value as Array<string | undefined> | undefined;
		const texts = obs.find((o) => o.checkpoint === "texts")?.value as { bashText: string; readText: string; settledText: string } | undefined;
		const pruneErrors = obs.find((o) => o.checkpoint === "pruneErrors")?.value as Array<string | null> | undefined;
		return (
			differs("hints", "cg-07", hints, expected.hints, "stabilized hints disagree with the anti-flicker model")
			?? differs("pruneErrors", "cg-07", pruneErrors, expected.pruneErrors, "prune reported an error or dropped the wrong keys")
			?? differs("texts", "cg-07", texts?.bashText, expected.bashText, "slow-bash hint text disagrees with the model")
			?? differs("texts", "cg-07", texts?.readText, expected.readText, "read hint text disagrees with the model")
			?? differs("texts", "cg-07", texts?.settledText, expected.settledText, "settled-bash hint text disagrees with the model")
			?? pass
		);
	},
	owns: ["extensions/lib/cc-tool-group.ts#createHintStabilizer", "extensions/lib/cc-tool-group.ts#compactHintText"],
	calibrations: [
		{
			name: "the stabilizer always follows the newest candidate",
			law: "cg-07",
			history: { constructed: "switch inside the window" },
			corrupt: (trace) => {
				const hints = trace.find((o) => o.checkpoint === "hints")?.value as Array<string | undefined>;
				if (!hints || hints.length < 2) return undefined;
				const patched = [...hints];
				patched[1] = "Grep(\"p\")";
				return trace.map((o) => (o.checkpoint === "hints" ? { checkpoint: "hints", value: patched } : o));
			},
			driver: (plan, observe) => {
				const stab = createHintStabilizer(plan.minMs);
				let clock = 0;
				const hints: Array<string | undefined> = [];
				for (const op of plan.ops) {
					clock += op.dt;
					if (op.kind !== "hint") continue;
					hints.push(stab.hint(`g${op.key}`, op.candidate, op.settled, clock));
				}
				observe("hints", hints);
				observe("pruneErrors", []);
			},
		},
	],
});
