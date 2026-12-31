import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { visibleWidth } from "@earendil-works/pi-tui";

import { pinnedRightLayout, statusRowLayout } from "../extensions/lib/cc-status-line.ts";
import { formatGroupSummaryRows, formatSingleCompactRow, type CompactToolInfo } from "../extensions/lib/cc-tool-group.ts";
import type { CCTheme } from "../extensions/lib/cc-rows.ts";

const RUNS = { numRuns: 400, seed: 20270101 };

const fragment = fc.constantFrom(
	"bash", "Read", "mcp__github__create_pull_request_review_comment", "漢字テスト中文", "👍🏽", "👨‍👩‍👧‍👦", "🇯🇵", "e\u0301",
	"\x1b[31m", "\x1b[0m", "\x1b[38;2;1;2;3m", "\x1b[1m", "\x1b]8;;https://example.com/x\x1b\\link\x1b]8;;\x1b\\", "\x1b]1337;CurrentDir=x\x1b\\",
	"\r", "\n", "\t", " ", "​", "x".repeat(160), "＿".repeat(40), "ß", "ﬃ", "…", "⏺", "●", "│", "·", "",
);
const lineText = fc.array(fragment, { maxLength: 12 }).map((parts) => parts.join("").replace(/[\r\n]/g, " "));
const width = fc.integer({ min: 1, max: 200 });

const ansi: CCTheme = {
	fg: (color, s) => `\x1b[38;2;${({ toolOutput: "180;180;180", error: "255;95;95", dim: "130;130;130", success: "135;195;120", accent: "255;175;135", muted: "150;150;150", warning: "255;195;135" } as Record<string, string>)[color] ?? "200;200;200"}m${s}\x1b[39m`,
	bold: (s) => `\x1b[1m${s}\x1b[22m`,
};
const tone: CCTheme = { fg: (c, s) => `⟦${c}⟧${s}⟦/⟧`, bold: (s) => `**${s}**` };
const theme = fc.constantFrom(ansi, tone);

function checkFit(rows: readonly string[], columns: number, what: string): void {
	for (const [i, row] of rows.entries()) {
		const measured = visibleWidth(row);
		assert.ok(measured <= columns, `${what}: row ${i} is ${measured} cells on a ${columns}-column terminal: ${JSON.stringify(row)}`);
	}
}

test("property: the status row layouts never exceed the terminal width", () => {
	fc.assert(fc.property(theme, lineText, lineText, width, (t, left, right, columns) => {
		checkFit(statusRowLayout(left, right, columns), columns, "statusRowLayout");
		checkFit([pinnedRightLayout(left, right, columns)], columns, "pinnedRightLayout");
	}), RUNS);
});

const compactInfo = fc.record({
	toolCallId: fc.constantFrom("call-1", "call-2"),
	toolName: fc.constantFrom("bash", "read", "edit", "write", "mcp__exa__search", "webfetch", "TaskOutput"),
	args: fc.constantFrom<Record<string, unknown>>({ command: "rm -rf ./build" }, { path: "/a/very/long/path/that/keeps/going/on/and/on.txt" }, { url: "https://example.com/中文?q=1" }, { pattern: "**/*.ts" }),
	category: fc.constantFrom("bash", "read", "edit", "write", "mcp", "pack", "search" as const),
	isPartial: fc.boolean(),
	isError: fc.boolean(),
	metric: fc.option(fc.constantFrom("2.3k lines", "412 B/s", "1h 23m"), { nil: undefined }),
}).map((r) => r as CompactToolInfo);

test("property: compact chat rows never throw and fit the terminal width", () => {
	fc.assert(fc.property(theme, compactInfo, fc.option(lineText, { nil: undefined }), width, fc.nat({ max: 3_600_000 }), (t, info, hint, columns, now) => {
		checkFit([formatSingleCompactRow(t, info, columns, now)], columns, "formatSingleCompactRow");
		checkFit(formatGroupSummaryRows(t, { items: [info, info], hint }, columns, now), columns, "formatGroupSummaryRows");
	}), RUNS);
});
