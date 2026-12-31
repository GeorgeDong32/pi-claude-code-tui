/** cc-tool-group unit tests: classification boundaries, single/multi row text,
 *  CJK/ANSI/APC width conservation, hint anti-flicker, expansion tracker;
 *  plus the cc-rows compact-metric helper the projection feeds the engine. */
import test from "node:test";
import assert from "node:assert/strict";

import { visibleWidth } from "@earendil-works/pi-tui";

import {
	assistantTransparency,
	classifyBashCommand,
	classifyToolForCompact,
	compactGroupPhrase,
	compactHintText,
	createGroupExpansionTracker,
	createHintStabilizer,
	formatGroupSummaryRows,
	formatSingleCompactRow,
	partitionCompactItems,
	MIN_HINT_DISPLAY_MS,
	SLOW_BASH_MS,
	type CompactInputItem,
	type CompactToolInfo,
	type CCTheme,
} from "../extensions/lib/cc-tool-group.ts";
import { CC_TAKEN_OVER, compactResultMetric } from "../extensions/lib/cc-rows.ts";

const plain: CCTheme = { fg: (_c, s) => s, bold: (s) => s };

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

const info = (over: Partial<CompactToolInfo> = {}): CompactToolInfo => ({
	toolCallId: "call-1",
	toolName: "read",
	args: { path: "src/a.ts" },
	category: "read",
	isPartial: false,
	isError: false,
	...over,
});

const fold = (over: Partial<Parameters<typeof classifyToolForCompact>[0]> = {}): ReturnType<typeof classifyToolForCompact> =>
	classifyToolForCompact({
		toolName: "read",
		args: { path: "a.ts" },
		isPartial: false,
		isTakenOverByCc: true,
		...over,
	});

// ── classification ───────────────────────────────────────────────────────

test("classify: read-family tools fold into read", () => {
	for (const name of ["read", "obs_recall", "session_recall", "webfetch", "read_page_content", "notebook_read"]) {
		assert.deepEqual(fold({ toolName: name }), { kind: "collapsible", category: "read" }, name);
	}
});

test("classify: search/list/mcp/script families", () => {
	assert.deepEqual(fold({ toolName: "grep" }), { kind: "collapsible", category: "search" });
	assert.deepEqual(fold({ toolName: "find" }), { kind: "collapsible", category: "search" });
	assert.deepEqual(fold({ toolName: "glob" }), { kind: "collapsible", category: "search" });
	assert.deepEqual(fold({ toolName: "web_search" }), { kind: "collapsible", category: "search" });
	assert.deepEqual(fold({ toolName: "tool_search" }), { kind: "collapsible", category: "search" });
	assert.deepEqual(fold({ toolName: "ls" }), { kind: "collapsible", category: "list" });
	assert.deepEqual(fold({ toolName: "mcp__exa__search" }), { kind: "collapsible", category: "mcp" });
	assert.deepEqual(fold({ toolName: "codemode" }), { kind: "collapsible", category: "script" });
	assert.deepEqual(fold({ toolName: "execute_code" }), { kind: "collapsible", category: "script" });
});

test("classify: edit, write, notebook edit and observation pack fold into their own categories", () => {
	assert.deepEqual(fold({ toolName: "edit" }), { kind: "collapsible", category: "edit" });
	assert.deepEqual(fold({ toolName: "notebook_edit" }), { kind: "collapsible", category: "edit" });
	assert.deepEqual(fold({ toolName: "write" }), { kind: "collapsible", category: "write" });
	assert.deepEqual(fold({ toolName: "observation_pack" }), { kind: "collapsible", category: "pack" });
});

test("classify: never-fold hard boundaries", () => {
	for (const name of ["ask_user_question", "subagent", "subagents", "subagent_status", "subagent_steer"]) {
		assert.deepEqual(fold({ toolName: name }), { kind: "standalone" }, name);
	}
});

test("classify: errors fold; only third-party yields stay standalone regardless of name", () => {
	assert.deepEqual(fold({ isTakenOverByCc: false }), { kind: "standalone" });
	assert.deepEqual(fold({ toolName: "grep", isTakenOverByCc: false }), { kind: "standalone" });
	assert.deepEqual(fold({ toolName: "edit", isTakenOverByCc: false }), { kind: "standalone" });
});

test("classify: unknown taken-over tool folds as other", () => {
	assert.deepEqual(fold({ toolName: "some_custom_tool" }), { kind: "collapsible", category: "other" });
});

test("classifyBashCommand: pure read-only first words fold by category", () => {
	assert.equal(classifyBashCommand("cat a.txt"), "read");
	assert.equal(classifyBashCommand("head -5 a"), "read");
	assert.equal(classifyBashCommand("tail a"), "read");
	assert.equal(classifyBashCommand("bat a"), "read");
	assert.equal(classifyBashCommand("wc -l a"), "read");
	assert.equal(classifyBashCommand("stat a"), "read");
	assert.equal(classifyBashCommand("file a"), "read");
	assert.equal(classifyBashCommand("rg needle"), "search");
	assert.equal(classifyBashCommand("grep -rn x"), "search");
	assert.equal(classifyBashCommand("ag x"), "search");
	assert.equal(classifyBashCommand("fd x"), "search");
	assert.equal(classifyBashCommand("find . -name x"), "search");
	assert.equal(classifyBashCommand("which node"), "search");
	assert.equal(classifyBashCommand("ls src"), "list");
	assert.equal(classifyBashCommand("tree"), "list");
	assert.equal(classifyBashCommand("pwd"), "list");
});

test("classifyBashCommand: pipes, redirects, chaining and multiline stay bash", () => {
	for (const command of ["cat a | wc", "a && b", "a || b", "a; b", "a > b", "a < b", "a $(b)", "a `b`", "cat a\nwc -l", "", "   "]) {
		assert.equal(classifyBashCommand(command), "bash", command);
	}
});

test("classifyBashCommand: non-read verbs stay bash (git/pnpm/echo)", () => {
	for (const command of ["git status", "pnpm test", "git commit -m x", "echo hi"]) {
		assert.equal(classifyBashCommand(command), "bash", command);
	}
});

// ── partition ────────────────────────────────────────────────────────────

const item = (kind: CompactInputItem<unknown>["kind"], id: string, thinkingLike = false): CompactInputItem<unknown> => {
	if (kind === "collapsible") return { item: id, kind, category: "read", info: { toolCallId: id, toolName: "read", args: {}, category: "read", isPartial: false, isError: false } };
	if (kind === "transparent") return { item: id, kind, thinkingLike };
	return { item: id, kind };
};

test("partition: consecutive collapsibles merge into one group keyed by the first id", () => {
	const segments = partitionCompactItems([item("collapsible", "a"), item("collapsible", "b"), item("collapsible", "c")]);
	assert.equal(segments.length, 1);
	const group = segments[0]!;
	assert.equal(group.kind, "group");
	assert.equal(group.kind === "group" ? group.groupKey : "", "a");
	assert.equal(group.kind === "group" ? group.tools.length : 0, 3);
});

test("partition: standalone breaks groups; sandwiched transparents absorb", () => {
	const segments = partitionCompactItems([
		item("collapsible", "a"),
		item("transparent", "t1", true),
		item("collapsible", "b"),
		item("breaker", "x"),
		item("collapsible", "c"),
	]);
	assert.equal(segments.length, 3);
	const first = segments[0]!;
	assert.equal(first.kind, "group");
	assert.equal(first.kind === "group" ? first.members.length : 0, 3);
	assert.deepEqual(first.kind === "group" ? first.members.map((m) => m.item) : [], ["a", "t1", "b"]);
	assert.deepEqual(segments[1], { kind: "pass", item: "x" });
	const last = segments[2]!;
	assert.equal(last.kind, "group");
	assert.equal(last.kind === "group" ? last.groupKey : "", "c");
});

test("partition: trailing transparents stay visible; leading ones pass unless thinking-attached", () => {
	const trailing = partitionCompactItems([item("collapsible", "a"), item("transparent", "t1")]);
	assert.deepEqual(trailing.map((s) => (s.kind === "group" ? `group:${s.groupKey}` : `pass:${s.item}`)), ["group:a", "pass:t1"]);

	const leadingSpacer = partitionCompactItems([item("transparent", "s1"), item("collapsible", "a")]);
	assert.deepEqual(leadingSpacer.map((s) => (s.kind === "group" ? `group:${s.groupKey}` : `pass:${s.item}`)), ["pass:s1", "group:a"]);

	const attached = partitionCompactItems([item("transparent", "t1", true), item("collapsible", "a")]);
	assert.equal(attached.length, 1);
	const group = attached[0]!;
	assert.equal(group.kind, "group");
	assert.deepEqual(group.kind === "group" ? group.members.map((m) => m.item) : [], ["t1", "a"]);
});

test("partition: hidden thinking before a standalone-only turn is not absorbed", () => {
	const segments = partitionCompactItems([item("transparent", "t1", true), item("breaker", "edit")]);
	assert.deepEqual(segments.map((s) => (s.kind === "group" ? "group" : `pass:${s.item}`)), ["pass:t1", "pass:edit"]);
});

test("partition: empty input and empty render", () => {
	assert.deepEqual(partitionCompactItems([]), []);
});

test("assistantTransparency: visible text, error indicator or any visible run breaks", () => {
	assert.equal(assistantTransparency({ hasVisibleText: false, hasErrorIndicator: false, thinkingHidden: [true, true] }), true);
	assert.equal(assistantTransparency({ hasVisibleText: false, hasErrorIndicator: false, thinkingHidden: [] }), true);
	assert.equal(assistantTransparency({ hasVisibleText: true, hasErrorIndicator: false, thinkingHidden: [true] }), false);
	assert.equal(assistantTransparency({ hasVisibleText: false, hasErrorIndicator: true, thinkingHidden: [true] }), false);
	assert.equal(assistantTransparency({ hasVisibleText: false, hasErrorIndicator: false, thinkingHidden: [true, false] }), false);
});

// ── single row ───────────────────────────────────────────────────────────

// Rows carry pi's line-end RESET plus the CC white prefix as raw bytes; text assertions strip.
const stripRow = (row: string): string =>
	row
		.replace(/\x1b\][^\x07]*\x07/g, "")
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b_[^\x07]*\x07/g, "");

test("single row: settled read shows target and metric", () => {
	const row = formatSingleCompactRow(plain, info({ metric: "120 lines" }), 120, 0);
	assert.equal(stripRow(row), "⏺ Read src/a.ts · 120 lines");
	assert.ok(!row.includes("1 file"));
});

test("single row: paint bytes match the CC call-row look (white name, reset, dim metric)", () => {
	const row = formatSingleCompactRow(plain, info({ metric: "120 lines" }), 120, 0);
	assert.equal(row, "⏺ \x1b[38;2;255;255;255mRead src/a.ts\x1b[39m · 120 lines");
	assert.equal(formatSingleCompactRow(plain, info(), 120, 0), "⏺ \x1b[38;2;255;255;255mRead src/a.ts\x1b[39m");
});

test("single row: running read blinks the dot", () => {
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ isPartial: true }), 120, 0)), "● Read src/a.ts");
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ isPartial: true }), 120, 600)), "  Read src/a.ts");
});

test("single row: a settled error uses a red dot and red failed tail", () => {
	const paint: PaintCall[] = [];
	const row = formatSingleCompactRow(recordingTheme(paint), info({ isError: true, metric: "1 lines" }), 120, 0);
	assert.equal(stripRow(row), "⏺ Read src/a.ts · 1 lines · failed");
	assert.deepEqual(paint, [
		{ color: "error", text: "⏺" },
		{ color: "error", text: " · 1 lines · failed" },
	]);
});

test("single row: an error without a metric still says failed; error wins over running paint", () => {
	const paint: PaintCall[] = [];
	const row = formatSingleCompactRow(recordingTheme(paint), info({ isError: true, isPartial: true }), 120, 0);
	assert.equal(stripRow(row), "● Read src/a.ts · failed");
	assert.deepEqual(paint, [
		{ color: "error", text: "●" },
		{ color: "error", text: " · failed" },
	]);
});

test("single row: grep pattern is quoted, path appended", () => {
	const row = formatSingleCompactRow(plain, info({ toolName: "grep", args: { pattern: "p", path: "src" }, category: "search" }), 120, 0);
	assert.equal(stripRow(row), `⏺ Grep("p" in src)`);
});

test("single row: bash shows the command and duration metric", () => {
	const row = formatSingleCompactRow(plain, info({ toolName: "bash", args: { command: "pnpm test" }, category: "bash", metric: "1.8s" }), 120, 0);
	assert.equal(stripRow(row), "⏺ Bash(pnpm test) · 1.8s");
});

test("single row: mcp uses the server - tool name and k=v summary", () => {
	const row = formatSingleCompactRow(plain, info({ toolName: "mcp__exa__search", serverName: "exa", args: { q: "x" }, category: "mcp" }), 120, 0);
	assert.equal(stripRow(row), "⏺ exa - search(q=x)");
});

test("single row: recall tools reuse the CC call-row summaries and readable names", () => {
	const obs = formatSingleCompactRow(
		plain,
		info({ toolName: "obs_recall", args: { id: "obs_abc123", offset: 0 }, category: "read" }),
		120,
		0,
	);
	assert.equal(stripRow(obs), "⏺ Recall Observation(obs_abc123 · start)");
	const session = formatSingleCompactRow(
		plain,
		info({ toolName: "session_recall", args: { query: "foo", since: "2d" }, category: "read" }),
		120,
		0,
	);
	assert.equal(stripRow(session), "⏺ Recall Session(foo · since 2d)");
});

test("single row: edit, write, notebook edit and observation pack targets", () => {
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ toolName: "edit", args: { path: "src/e.ts" }, category: "edit", metric: "+2/-1" }), 120, 0)), "⏺ Edit src/e.ts · +2/-1");
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ toolName: "write", args: { path: "src/w.ts" }, category: "write", metric: "3 lines" }), 120, 0)), "⏺ Write src/w.ts · 3 lines");
	assert.equal(
		stripRow(formatSingleCompactRow(plain, info({ toolName: "notebook_edit", args: { notebook_path: "nb.ipynb" }, category: "edit", metric: "updated" }), 120, 0)),
		"⏺ Notebook_edit nb.ipynb · updated",
	);
	assert.equal(
		stripRow(formatSingleCompactRow(plain, info({ toolName: "observation_pack", args: { summary: "2 results · 1.2K tokens avoided" }, category: "pack" }), 120, 0)),
		"⏺ Observation Packed(2 results · 1.2K tokens avoided)",
	);
});

test("single row: ls and find metrics", () => {
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ toolName: "ls", args: { path: "extensions" }, category: "list", metric: "15 entries" }), 120, 0)), "⏺ Ls(extensions) · 15 entries");
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ toolName: "find", args: { pattern: "*.ts" }, category: "search", metric: "8 files" }), 120, 0)), `⏺ Find("*.ts") · 8 files`);
});

test("single row: no metric renders without the separator", () => {
	assert.equal(stripRow(formatSingleCompactRow(plain, info({ metric: undefined }), 120, 0)), "⏺ Read src/a.ts");
});

// ── group phrase & summary rows ──────────────────────────────────────────

test("phrase: fixed category order, pluralization, capitalization", () => {
	const phrase = compactGroupPhrase([
		info({ category: "bash" }),
		info({ category: "bash" }),
		info({ category: "read" }),
		info({ category: "read" }),
		info({ category: "read" }),
		info({ category: "read" }),
		info({ toolName: "grep", category: "search" }),
		info({ toolName: "grep", category: "search" }),
		info({ toolName: "edit", category: "edit" }),
		info({ toolName: "write", category: "write" }),
		info({ toolName: "observation_pack", category: "pack" }),
	]);
	assert.equal(phrase, "Searched 2 patterns, read 4 files, edited 1 file, wrote 1 file, packed 1 output, ran 2 commands");
});

test("phrase: singular counts drop the plural s", () => {
	const phrase = compactGroupPhrase([info({ category: "read" }), info({ toolName: "bash", category: "bash" })]);
	assert.equal(phrase, "Read 1 file, ran 1 command");
});

test("phrase: active verbs while any tool is partial", () => {
	const phrase = compactGroupPhrase([info({ category: "read", isPartial: true }), info({ toolName: "bash", category: "bash" })]);
	assert.equal(phrase, "Reading 1 file, running 1 command");
});

test("phrase: pure mcp server names dedupe in order, cap at two with +K, omit 1 time", () => {
	const one = compactGroupPhrase([info({ toolName: "mcp__exa__s", serverName: "exa", category: "mcp" })]);
	assert.equal(one, "Queried exa");
	const twice = compactGroupPhrase([
		info({ toolName: "mcp__exa__s", serverName: "exa", category: "mcp" }),
		info({ toolName: "mcp__exa__s", serverName: "exa", category: "mcp" }),
	]);
	assert.equal(twice, "Queried exa 2 times");
	const multi = compactGroupPhrase([
		info({ toolName: "mcp__a__s", serverName: "a", category: "mcp" }),
		info({ toolName: "mcp__b__s", serverName: "b", category: "mcp" }),
		info({ toolName: "mcp__c__s", serverName: "c", category: "mcp" }),
	]);
	assert.equal(multi, "Queried a, b +1 3 times");
});

test("phrase: three different tools on one mcp server count as one server", () => {
	const phrase = compactGroupPhrase([
		info({ toolName: "mcp__slack__search", serverName: "slack", category: "mcp" }),
		info({ toolName: "mcp__slack__read_thread", serverName: "slack", category: "mcp" }),
		info({ toolName: "mcp__slack__list_channels", serverName: "slack", category: "mcp" }),
	]);
	assert.equal(phrase, "Queried slack 3 times");
});

test("summary rows: settled group is one dim line with the expand hint", () => {
	const rows = formatGroupSummaryRows(plain, { items: [info(), info({ toolCallId: "2" })] }, 120, 0);
	assert.deepEqual(rows.map(stripRow), ["  Read 2 files (ctrl+o to expand)"]);
});

test("summary rows: active group is the summary plus a ⎿ hint row", () => {
	const rows = formatGroupSummaryRows(plain, { items: [info({ isPartial: true }), info({ toolCallId: "2" })], hint: "Read src/b.ts" }, 120, 0);
	assert.deepEqual(rows.map(stripRow), ["● Reading 2 files… (ctrl+o to expand)", "  ⎿  Read src/b.ts"]);
	assert.equal(rows.length, 2);
});

test("summary rows: no hint while active renders one line", () => {
	const rows = formatGroupSummaryRows(plain, { items: [info({ isPartial: true }), info({ toolCallId: "2" })] }, 120, 0);
	assert.deepEqual(rows.map(stripRow), ["● Reading 2 files… (ctrl+o to expand)"]);
});

test("summary rows: blink phase drives the running dot", () => {
	const on = formatGroupSummaryRows(plain, { items: [info({ isPartial: true }), info({ toolCallId: "2" })] }, 120, 0);
	const off = formatGroupSummaryRows(plain, { items: [info({ isPartial: true }), info({ toolCallId: "2" })] }, 120, 600);
	assert.ok(on[0]!.startsWith("●"));
	assert.ok(off[0]!.startsWith(" "));
});

test("summary rows: an active group containing an error breathes red in both blink phases", () => {
	const items = [info({ isError: true }), info({ toolCallId: "2", isPartial: true })];
	const paint: PaintCall[] = [];
	const theme = recordingTheme(paint);
	formatGroupSummaryRows(theme, { items }, 120, 0);
	assert.deepEqual(paint[0], { color: "error", text: "●" });
	paint.length = 0;
	formatGroupSummaryRows(theme, { items }, 120, 600);
	assert.deepEqual(paint[0], { color: "error", text: " " });
	paint.length = 0;
	formatGroupSummaryRows(theme, { items: [info(), info({ toolCallId: "2", isPartial: true })] }, 120, 0);
	assert.deepEqual(paint[0], { color: "dim", text: "●" });
});

// ── width conservation ───────────────────────────────────────────────────

test("width: every row fits any width >= 1, CJK included", () => {
	const group = [
		info({ toolName: "grep", args: { pattern: "漢語補完計畫" }, category: "search", metric: "12 matches" }),
		info({ args: { path: "extensions/loop/调度器.ts" }, metric: "120 lines" }),
		info({ toolName: "bash", args: { command: "pnpm test" }, category: "bash", metric: "1.8s" }),
	];
	for (const width of [1, 2, 3, 7, 20, 40, 80, 300]) {
		for (const single of group) {
			const row = formatSingleCompactRow(plain, single, width, 0);
			assert.ok(visibleWidth(row) <= width, `single width ${width}: ${JSON.stringify(row)}`);
		}
		const rows = formatGroupSummaryRows(plain, { items: group, hint: "Read extensions/loop/调度器.ts" }, width, 0);
		for (const row of rows) assert.ok(visibleWidth(row) <= width, `group width ${width}: ${JSON.stringify(row)}`);
	}
});

test("width: ANSI and APC sequences keep the row within width", () => {
	const painted: CCTheme = { fg: (c, s) => `\x1b[38;5;${c.length}m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[22m` };
	const single = info({ args: { path: "\x1b_pi:fc\x07some/path\x1b]8;;x\x07" }, metric: "\x1b[31m120 lines\x1b[0m" });
	for (const width of [1, 5, 30]) {
		const row = formatSingleCompactRow(painted, single, width, 0);
		assert.ok(visibleWidth(row) <= width, `width ${width}`);
	}
});

// ── hint text ────────────────────────────────────────────────────────────

test("hint text: running bash past two seconds shows elapsed time", () => {
	const running = info({ toolName: "bash", args: { command: "pnpm test" }, category: "bash", isPartial: true, runningSince: 1000 });
	assert.equal(compactHintText(running, 1000 + SLOW_BASH_MS + 1), "$ pnpm test (2s)");
	assert.equal(compactHintText(running, 1000 + SLOW_BASH_MS), "Bash(pnpm test)");
});

test("hint text: non-bash and fast bash show the plain target", () => {
	assert.equal(compactHintText(info({ isPartial: true }), 0), "Read src/a.ts");
	assert.equal(compactHintText(info({ toolName: "grep", args: { pattern: "p" }, category: "search", isPartial: true }), 0), `Grep("p")`);
});

// ── hint stabilizer ──────────────────────────────────────────────────────

test("stabilizer: a new hint younger than the minimum keeps the old one", () => {
	const stab = createHintStabilizer(MIN_HINT_DISPLAY_MS);
	assert.equal(stab.hint("g", "a", false, 0), "a");
	assert.equal(stab.hint("g", "b", false, MIN_HINT_DISPLAY_MS - 1), "a");
	assert.equal(stab.hint("g", "b", false, MIN_HINT_DISPLAY_MS), "b");
});

test("stabilizer: same hint is sticky across renders", () => {
	const stab = createHintStabilizer(MIN_HINT_DISPLAY_MS);
	assert.equal(stab.hint("g", "a", false, 0), "a");
	assert.equal(stab.hint("g", "a", false, 10_000), "a");
});

test("stabilizer: settled drops immediately, per group key", () => {
	const stab = createHintStabilizer(MIN_HINT_DISPLAY_MS);
	assert.equal(stab.hint("g", "a", false, 0), "a");
	assert.equal(stab.hint("g", undefined, true, 5), undefined);
	assert.equal(stab.hint("g", "b", false, 10), "b");
	assert.equal(stab.hint("h", "c", false, 0), "c");
	assert.equal(stab.hint("g", "d", false, 10 + MIN_HINT_DISPLAY_MS), "d");
});

test("stabilizer: prune drops inactive keys so a reused group starts fresh", () => {
	const stab = createHintStabilizer(MIN_HINT_DISPLAY_MS);
	assert.equal(stab.hint("g", "old", false, 0), "old");
	stab.prune(new Set(["live"]));
	assert.equal(stab.hint("g", "new", false, 100), "new");
	assert.equal(stab.hint("live", "kept", false, 0), "kept");
	stab.prune(new Set(["live"]));
	assert.equal(stab.hint("live", "kept", false, 100), "kept");
});

// ── expansion tracker ────────────────────────────────────────────────────

test("tracker: global expanded wins; locals die on the flip", () => {
	const tracker = createGroupExpansionTracker();
	assert.equal(tracker.effective("a", false), false);
	assert.equal(tracker.toggle("a", false), true);
	assert.equal(tracker.effective("a", false), true);
	assert.equal(tracker.effective("a", true), true);
	tracker.clearAll();
	assert.equal(tracker.effective("a", false), false);
});

test("tracker: per-key overrides are independent", () => {
	const tracker = createGroupExpansionTracker();
	void tracker.toggle("a", false);
	assert.equal(tracker.effective("a", false), true);
	assert.equal(tracker.effective("b", false), false);
});

// ── cc-rows compact helpers ──────────────────────────────────────────────

const resultOf = (text: string): unknown => ({ content: [{ type: "text", text }] });

test("compactResultMetric: durations for bash, counts from the result text otherwise", () => {
	assert.equal(compactResultMetric("bash", resultOf("a\nb"), 1800), "1.8s");
	assert.equal(compactResultMetric("bash", resultOf("a\nb\nc"), undefined), "3 lines");
	assert.equal(compactResultMetric("bash", resultOf(""), undefined), "done");
	assert.equal(compactResultMetric("read", resultOf("a\nb"), undefined), "2 lines");
	assert.equal(compactResultMetric("grep", resultOf("a\nb\nc"), undefined), "3 matches");
	assert.equal(compactResultMetric("find", resultOf("a"), undefined), "1 files");
	assert.equal(compactResultMetric("ls", resultOf("a"), undefined), "1 entries");
	assert.equal(compactResultMetric("codemode", resultOf("x"), undefined), "1 lines");
});

test("compactResultMetric: obs_recall counts real chunk lines without protocol headers", () => {
	const page = [
		"[obs_recall id=obs_abc123 offset=0 next_offset=12 eof=true]",
		"[chunk_bytes=12 chunk_lines=3; use next_offset to continue]",
		"one",
		"two",
		"three",
	].join("\n");
	assert.equal(compactResultMetric("obs_recall", resultOf(page), undefined), "3 lines");
});

test("compactResultMetric: empty and absent results yield no metric", () => {
	assert.equal(compactResultMetric("read", resultOf(""), undefined), undefined);
	assert.equal(compactResultMetric("read", undefined, undefined), undefined);
	assert.equal(compactResultMetric("read", { content: [] }, undefined), undefined);
});

test("CC_TAKEN_OVER: marker is the stable cross-instance symbol", () => {
	assert.equal(CC_TAKEN_OVER, Symbol.for("cc-tui.ccTakenOver"));
});
