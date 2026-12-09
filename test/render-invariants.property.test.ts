/**
 * Rendering red lines of every CC row, as one property (the reliability roadmap spec, §4.2):
 * a render never throws (pi-tui calls it on a stack it cannot catch), and on a
 * terminal at least one column wide no returned row is wider than the terminal
 * (pi-tui's main screen stops the TUI on such a row). The widths, the texts
 * and the themes are generated: fast-check shrinks any violation to the
 * smallest input that still breaks the rule. The seed is fixed, so a failure
 * is reproducible.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { initTheme, SkillInvocationMessageComponent } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { CodexStyleEditor, findBottomBorderIndex, stripAnsi } from "../extensions/lib/claude-tui-editor.ts";
import { ccTerminalRows } from "../extensions/lib/cc-api-error-row.ts";
import { noticeEntryRows } from "../extensions/lib/cc-notices.ts";
import { renderFooterRows, renderStatusRow, type StatusFrame } from "../extensions/lib/cc-status-line.ts";
import { ccCall, ccResult, ccThenRunCall, packedEventRows, type CCTheme } from "../extensions/lib/cc-rows.ts";
import { drawCcAsyncFrame, drawCcFleetFrame } from "../extensions/lib/cc-subagent-rows.ts";
import {
	SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
	type SubagentPresentationAsyncFrame,
	type SubagentPresentationFleetFrame,
	type SubagentPresentationFleetRow,
	type SubagentPresentationTheme,
} from "../extensions/lib/subagent-presentation.ts";
import { bgTaskRows } from "../extensions/lib/bg-task-row.ts";
import { patchSkillRow, restoreSkillRow } from "../extensions/lib/cc-skill-row.ts";
import { PiStartupHeader } from "../extensions/lib/pi-startup-header.ts";

initTheme(undefined);

const RUNS = { numRuns: 400, seed: 20261208 };

// Pieces a tool, a model name, a path or a notice can be made of: wide, combining, joined
// emoji, bare and truncated escapes, hyperlinks and APC sequences, control characters.
const fragment = fc.constantFrom(
	"bash", "Read", "mcp__github__create_pull_request_review_comment", "漢字テスト中文", "👍🏽", "👨‍👩‍👧‍👦", "🇯🇵", "e\u0301", "x\u0301\u0301",
	"\x1b[31m", "\x1b[0m", "\x1b[38;2;1;2;3m", "\x1b[1m", "\x1b[22m", "\x1b[2m", "\x1b[39m", "\x1b[", "\x1b", "\x1b]",
	"\x1b]8;;https://example.com/x\x1b\\link\x1b]8;;\x1b\\", "\x1b]1337;CurrentDir=x\x1b\\", "\x1b_ignored\x1b\\", "\x07",
	"\r", "\r\n", "\n", "\n\n", "\t", " ", "  ", "\u0000", "\u001f", "", "​",
	"x".repeat(160), "＿".repeat(40), "ß", "ﬃ", "…", "⏺", "⎿", "↳", "●", "○", "├─", "│", "·",
	"/Users/someone/Coding/a rather long project name/src/lib/deeply/nested/file.ts", "{\"command\":", "exit 1", "…(truncated)",
);
const text = fc.array(fragment, { maxLength: 24 }).map((parts) => parts.join(""));
const lineText = fc.array(fragment, { maxLength: 12 }).map((parts) => parts.join("").replace(/[\r\n]/g, " "));
const width = fc.nat({ max: 200 });
const tokens = fc.nat({ max: 5_000_000 });
const duration = fc.nat({ max: 3600_000 });

// A theme paints with true-colour SGR and dims with intensity, as pi's own themes do.
const ansi: CCTheme = {
	fg: (color, s) => `\x1b[38;2;${({ toolOutput: "180;180;180", error: "255;95;95", dim: "130;130;130", success: "135;195;120", accent: "255;175;135", muted: "150;150;150", warning: "255;195;135" } as Record<string, string>)[color] ?? "200;200;200"}m${s}\x1b[39m`,
	bold: (s) => `\x1b[1m${s}\x1b[22m`,
};
// CCTheme is an interface: a theme may add visible characters.
const tone: CCTheme = { fg: (c, s) => `⟦${c}⟧${s}⟦/⟧`, bold: (s) => `**${s}**` };
const plain: CCTheme = { fg: (_c, s) => s, bold: (s) => s };
const theme = fc.constantFrom(...([plain, ansi, tone] as const));
const tonePair: SubagentPresentationTheme = { fg: (name, t) => `⟦${name}⟧${t}⟦/⟧` };
const plainPair: SubagentPresentationTheme = { fg: (_name, t) => t };

function check(rows: readonly string[], columns: number, what: string): void {
	if (columns < 1) return;
	for (const [i, row] of rows.entries()) {
		const measured = visibleWidth(row);
		assert.ok(measured <= columns, `${what}: row ${i} of ${rows.length} is ${measured} cells on a ${columns}-column terminal: ${JSON.stringify(row)}`);
	}
}

const statusFrame = fc.record({
	modelName: lineText,
	effort: fc.option(fc.constantFrom("off", "minimal", "low", "medium", "high", "xhigh"), { nil: undefined }),
	workingStats: lineText,
	noticeChip: lineText,
	lines: fc.array(lineText, { maxLength: 3 }),
	coreFooter: fc.array(lineText, { maxLength: 2 }),
	on: fc.boolean(),
	badge: fc.boolean(),
	running: fc.boolean(),
	compacting: fc.boolean(),
	spinnerIdx: fc.nat({ max: 40 }),
	editorHasText: fc.boolean(),
	bgShells: fc.nat({ max: 9 }),
}).map((r): StatusFrame => ({
	width: 120,
	now: 10_000,
	modelName: r.modelName,
	effort: r.effort,
	usage: { cost: 0, usedPercent: null, usedTokens: null, contextWindow: 0, totalInput: 0, totalOutput: 0, structured: null },
	pm: { workingStats: r.workingStats, mode: "ask" },
	bgShells: r.bgShells,
	run: { running: r.running, compacting: r.compacting, spinnerIdx: r.spinnerIdx, runStart: 0, verb: "Working", lastWorkedLine: "" },
	statusline: { on: r.on, badge: r.badge, lines: r.lines, hasOutput: r.lines.length > 0 },
	noticeChip: r.noticeChip,
	editorHasText: r.editorHasText,
	coreFooter: r.coreFooter,
}));

const fleetRows: fc.Arbitrary<SubagentPresentationFleetRow[]> = fc.array(
	fc.oneof(
		fc.record({ rowKind: fc.constant("main" as const), rowKey: fc.constant("main"), selected: fc.boolean() }),
		fc.record({
			rowKind: fc.constant("agent" as const), rowKey: lineText, agentIdentity: lineText, state: fc.constantFrom("running", "done", "error", "waiting"),
			startedAt: duration.map((d) => 1_000_000_000_000 - d), tokens: tokens, branch: fc.option(fc.constantFrom("├─", "└─"), { nil: undefined }), selected: fc.boolean(),
		}).map((r): SubagentPresentationFleetRow => ({ rowKind: r.rowKind, rowKey: r.rowKey, agentIdentity: r.agentIdentity, state: r.state, startedAt: r.startedAt, branch: r.branch, selected: r.selected, usage: { tokens: r.tokens } })),
		fc.record({ rowKind: fc.constant("workflow-lane" as const), rowKey: lineText, ownerKey: lineText, branch: fc.constantFrom("├─", "└─" as const), kind: fc.option(lineText, { nil: undefined }), name: lineText, context: fc.option(lineText, { nil: undefined }), state: fc.constantFrom("running", "done", "error", "waiting"), startedAt: duration.map((d) => 1_000_000_000_000 - d), tokens: tokens }).map((r): SubagentPresentationFleetRow => ({ ...r, usage: { tokens: r.tokens } })),
		fc.record({ rowKind: fc.constant("overflow" as const), rowKey: fc.constantFrom("more:above", "more:below"), direction: fc.constantFrom("above", "below" as const), hidden: fc.nat({ max: 10_000 }) }),
		fc.record({ rowKind: fc.constant("workflow-phase" as const), rowKey: lineText, ownerKey: lineText, branch: fc.constantFrom("├─", "└─" as const), label: lineText, text: lineText, state: fc.constantFrom("complete", "running", "blocked", "failed", "queued") }),
		fc.record({ rowKind: fc.constant("section-header" as const), rowKey: lineText, text: lineText }),
		fc.record({ rowKind: fc.constant("nested" as const), rowKey: lineText, ownerKey: lineText, branch: fc.constantFrom("├─", "└─" as const), name: lineText, agentIdentity: fc.option(lineText, { nil: undefined }), state: fc.constantFrom("running", "done", "error", "waiting"), startedAt: duration.map((d) => 1_000_000_000_000 - d), tokens: tokens, depth: fc.nat({ max: 4 }), overflow: fc.option(fc.nat({ max: 50 }), { nil: undefined }) }).map((r): SubagentPresentationFleetRow => ({ ...r, usage: { tokens: r.tokens } })),
	),
	{ maxLength: 6 },
);

const fleetFrame = fc.record({ rows: fleetRows, columns: width, paint: fc.constantFrom(plainPair, tonePair), selected: fc.option(fc.nat({ max: 5 }), { nil: undefined }) }).map(
	(r): SubagentPresentationFleetFrame => ({
		protocol: SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
		surface: "fleet",
		revision: "r1",
		session: "session-1",
		runtimeGeneration: 0,
		width: r.columns,
		theme: r.paint,
		now: 1_000_000_000_000,
		rows: r.rows,
		selection: { active: r.selected !== undefined, selectedKey: r.selected === undefined ? null : r.rows[r.selected]?.rowKey ?? null },
		budget: { visibleRows: r.rows.length, hiddenAbove: 0, hiddenBelow: 0, maxRows: 6 },
		summary: { activeLeafAgents: 1, anyExternal: false, nativeUsage: { tokens: 0, count: 0 }, hasWorkflowWrapper: false, panes: { total: 0, attention: 0 } },
	}),
);

const asyncJob = fc.record({
	name: lineText,
	title: lineText,
	activity: fc.option(lineText, { nil: undefined }),
	state: fc.constantFrom("running", "done", "error", "queued", "stopped"),
	compactWorkflow: fc.boolean(),
	singleChildJob: fc.boolean(),
	details: fc.array(fc.record({ text: lineText, gutter: fc.boolean(), tone: fc.constantFrom("plain", "dim", "accent" as const) }), { maxLength: 3 }),
});
const asyncFrame = fc.record({
	columns: width,
	paint: fc.constantFrom(plainPair, tonePair),
	tier: fc.constantFrom("single-line", "progressive", "full" as const),
	hidden: fc.option(fc.record({ running: fc.nat({ max: 9 }), finished: fc.nat({ max: 9 }), queued: fc.nat({ max: 9 }) }), { nil: undefined }),
	jobs: fc.array(fc.record({ job: asyncJob, children: fc.array(asyncJob, { maxLength: 2 }) }), { maxLength: 3 }),
}).map(
	(r): SubagentPresentationAsyncFrame => {
		const section = (job: typeof r.jobs[number]["job"], key: string, children: SubagentPresentationAsyncFrame["jobs"]): SubagentPresentationAsyncFrame["jobs"][number] => ({
			rowKey: key,
			header: { name: job.name, title: job.title, state: job.state, activity: job.activity, glyphState: "running", compactWorkflow: job.compactWorkflow, singleChildJob: job.singleChildJob, itemHeadLine: `● ${job.name} · ${job.state}` },
			rows: job.details.map((detail, di) => ({ rowKind: "detail" as const, rowKey: `${key}:detail:${di}`, text: `  ⎿  ${detail.text}`, gutter: detail.gutter, tone: detail.tone })),
			children,
		});
		return {
			protocol: SUBAGENT_PRESENTATION_PROTOCOL_VERSION,
			surface: "async",
			revision: "r",
			session: "s",
			runtimeGeneration: 0,
			width: r.columns,
			theme: r.paint,
			now: 1_000_000_000_000,
			tier: r.tier,
			counts: { running: 1, queued: 0, failed: 0, stopped: 0, paused: 0, partial: 0, rejected: 0, complete: 0, total: 1 },
			jobs: r.jobs.map((entry, index) => section(entry.job, `async:${index}`, entry.children.map((child, ci) => section(child, `async:${index}:${ci}`, [])))),
			multiHeader: { active: true, anyRunning: true },
			hidden: r.hidden,
		};
	},
);

test("property: CC call rows never throw and fit the terminal", () => {
	fc.assert(fc.property(theme, lineText, text, fc.constantFrom("running", "success", "error" as const), fc.nat(), fc.option(lineText), width, (t, name, args, status, now, badge, columns) => {
		check(ccCall(t, name, args, status, now, badge ?? undefined).render(columns), columns, "ccCall");
		const call = ccCall(t, name, args, status, now, badge ?? undefined);
		check(ccThenRunCall(t, call, args).render(columns), columns, "ccThenRunCall");
	}), RUNS);
});

test("property: CC result rows never throw and fit the terminal", () => {
	const result = fc.record({
		blocks: fc.array(fc.oneof(fc.record({ type: fc.constant("text" as const), text }), fc.record({ type: fc.constant("image" as const), data: fc.constant("AAAA"), mimeType: fc.constant("image/png") })), { maxLength: 4 }),
		details: fc.option(fc.oneof(fc.record({ diff: text }), fc.record({ bytes: tokens, lines: fc.nat({ max: 9_999_999 }), offset: fc.nat({ max: 9_999_999 }), nextOffset: fc.nat({ max: 9_999_999 }), eof: fc.boolean() })), { nil: undefined }),
		isError: fc.boolean(),
		expanded: fc.boolean(),
	}).map((r) => ({ ...r, result: r.blocks.length === 0 ? {} : { content: r.blocks, details: r.details } }));
	fc.assert(fc.property(theme, fc.constantFrom("bash", "read", "edit", "write", "Recall Observation", "mcp__srv__tool"), result, width, (t, tool, r, columns) => {
		check(ccResult(t, tool, r.result, { expanded: r.expanded }, r.isError).render(columns), columns, `ccResult ${tool}`);
		if (r.details !== undefined && "diff" in r.details) {
			check(ccResult(t, "edit", { content: [{ type: "text", text: "ok" }], details: { diff: r.details.diff } }, { expanded: r.expanded }, r.isError).render(columns), columns, "ccResult edit diff");
		}
	}), RUNS);
});

test("property: packed observations, terminal rows, background tasks and notice rows fit the terminal", () => {
	const sites = fc.array(fc.record({ tool: lineText, id: fc.constantFrom("obs_5caf95927c3a939296aa5f60", "obs_x"), avoidedTokens: fc.option(tokens, { nil: undefined }) }), { maxLength: 5 });
	const snapshot = fc.array(fc.record({ level: fc.constantFrom("error", "warning" as const), message: text, at: duration, count: fc.nat({ max: 99 }), altered: fc.boolean(), viewed: fc.boolean() }), { maxLength: 6 }).map((notices) => ({ v: 1, takenAt: 1, notices }));
	const task = fc.record({ command: text, description: fc.option(lineText, { nil: undefined }), state: fc.constantFrom("exited", "killed", "ended"), exitCode: fc.option(fc.nat({ max: 255 }), { nil: undefined }), runtimeMs: duration });
	fc.assert(fc.property(theme, sites, snapshot, task, fc.constantFrom("length", "aborted", "error" as const), text, fc.boolean(), width, (t, s, snap, bg, kind, errorMessage, expanded, columns) => {
		check(packedEventRows(t, s.map((x) => ({ tool: x.tool, id: x.id, avoidedTokens: x.avoidedTokens ?? 0 })), columns), columns, "packedEventRows");
		check(ccTerminalRows(t, kind, kind === "length" ? undefined : errorMessage, columns, expanded), columns, `ccTerminalRows ${kind}`);
		check(noticeEntryRows(t, snap, columns, expanded), columns, "noticeEntryRows");
		check(bgTaskRows(t, { id: "bg-1", command: bg.command, description: bg.description, state: bg.state, exitCode: bg.exitCode, runtimeMs: bg.runtimeMs }, columns), columns, "bgTaskRows");
	}), RUNS);
});

test("property: the status row and the footer rows never throw and fit the terminal", () => {
	fc.assert(fc.property(statusFrame, fc.constantFrom(...([plain, ansi, tone] as const)), width, fc.boolean(), (frame, t, columns, hints) => {
		check(renderStatusRow({ ...frame, width: columns }, t), columns, "renderStatusRow");
		check(renderFooterRows({ ...frame, width: columns }, t, hints), columns, "renderFooterRows");
	}), RUNS);
});

test("property: the subagent fleet and async frames never throw and fit the terminal", () => {
	fc.assert(fc.property(fleetFrame, asyncFrame, (fleet, async) => {
		check(drawCcFleetFrame(fleet).lines, fleet.width, "drawCcFleetFrame");
		check(drawCcAsyncFrame(async).lines, async.width, "drawCcAsyncFrame");
	}), RUNS);
});

test("property: the startup header and the Skill row never throw and fit the terminal", () => {
	const headerData = fc.record({ model: lineText, effort: fc.option(lineText, { nil: undefined }), cwd: lineText, commands: fc.array(lineText, { maxLength: 6 }) });
	const skill = fc.record({ name: lineText, location: lineText, content: fc.option(text, { nil: undefined }) });
	fc.assert(fc.property(headerData, skill, fc.boolean(), fc.boolean(), width, (h, s, expanded, painted, columns) => {
		const header = new PiStartupHeader({ requestRender() {} } as never, painted ? ansi : plain, {
			modelLabel: () => h.model,
			effort: () => h.effort,
			cwd: () => h.cwd,
			commands: () => h.commands.map((name) => ({ name })),
		});
		try {
			check(header.render(columns), columns, "PiStartupHeader");
		} finally {
			header.dispose();
		}
		patchSkillRow(() => (painted ? ansi.fg : plain.fg));
		try {
			const block = { name: s.name, location: s.location, content: s.content, userMessage: undefined } as unknown as ConstructorParameters<typeof SkillInvocationMessageComponent>[0];
			const component = new SkillInvocationMessageComponent(block, {} as never);
			if (expanded) component.setExpanded(true);
			check(component.render(columns), columns, `SkillInvocationMessageComponent ${expanded ? "expanded" : "collapsed"}`);
		} finally {
			restoreSkillRow();
		}
	}), RUNS);
});

test("property: the editor never throws and fits the terminal", () => {
	fc.assert(fc.property(text, fc.boolean(), width, (body, painted, columns) => {
		const editor = new CodexStyleEditor(
			{ requestRender() {}, terminal: { rows: 40, columns: 100 } } as never,
			{ borderColor: (b: string) => b, selectList: {} } as never,
			{} as never,
			() => (painted ? "\x1b[38;2;215;215;215m" : ""),
		);
		try {
			editor.setText(body);
			check(editor.render(columns), columns, "CodexStyleEditor");
		} finally {
			editor.release();
		}
	}), RUNS);
});

// pi copies its own editor padding (0 by default) onto a custom editor when it mounts it: with a
// layout wider than the room left by the gutter, every full row lost its last cell.
test("property: the editor frame carries every character the user typed", () => {
	const glyphs = fc.constantFrom("a", "Z", "7", "測", "試", "漢", "＿", "ｱ");
	fc.assert(fc.property(fc.array(glyphs, { maxLength: 24 }), fc.integer({ min: 5, max: 200 }), (chars, columns) => {
		const body = chars.join("");
		const editor = new CodexStyleEditor(
			{ requestRender() {}, terminal: { rows: 40, columns: 100 } } as never,
			{ borderColor: (b: string) => b, selectList: {} } as never,
			{} as never,
			() => "",
		);
		try {
			editor.setPaddingX(0);
			editor.setText(body);
			const rows = editor.render(columns);
			const frame = rows
				.slice(1, findBottomBorderIndex(rows))
				.map((row) => stripAnsi(row).replace(/^(❯ |  )/, "").trimEnd().replace(/▏$/, ""))
				.join("");
			assert.equal(frame, body, `on a ${columns}-column terminal`);
			check(rows, columns, "CodexStyleEditor");
		} finally {
			editor.release();
		}
	}), RUNS);
});
