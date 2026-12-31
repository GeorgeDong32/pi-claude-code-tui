/**
 * createCcToolResolver: the composition pi consults per tool row. The plan
 * comes from takeover-rules (tested there); this file pins that the resolver
 * wires plan → renderer fields, the suspicious-yield hook, and the obs_recall
 * envelope rewrite — the parts that used to live in the entry.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { CC_TAKEN_OVER, compactResultMetric, createCcToolResolver, type CcToolResolverDeps } from "../extensions/lib/cc-rows.ts";
import type { ChannelPhase } from "../extensions/lib/takeover-rules.ts";

type Decision = { phase: ChannelPhase; toolRowsEnabled: boolean; forced: boolean };
type Renderer = { renderShell?: unknown; renderCall?: unknown; renderResult?: unknown; [CC_TAKEN_OVER]?: unknown };

const markerOf = (out: Renderer): unknown => out[CC_TAKEN_OVER];

const identity = { fg: (_c: string, s: string) => s, bold: (s: string) => s };

const makeResolver = (decision: Decision) => {
	let yields = 0;
	const deps: CcToolResolverDeps = {
		decision: () => decision,
		schemaFor: () => undefined,
		onSuspiciousYield: () => {
			yields++;
		},
	};
	return { resolve: createCcToolResolver<Renderer>(deps), yields: () => yields };
};

const origRenderer = (): Renderer => ({
	renderShell: "orig-shell",
	renderCall: () => ({ render: () => ["orig call"] }),
	renderResult: () => ({ render: () => ["orig result"] }),
});



test("resolver: pi-claude-code-core recall/memory tools keep their orig rows in auto but are foldable in compact mode", () => {
	for (const name of ["obs_recall", "session_recall", "memory_consolidate"]) {
		const orig = origRenderer();
		const out = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve(name, () => orig)!;
		assert.equal(out.renderCall, orig.renderCall, `${name}: detailed mode keeps the core call renderer`);
		assert.equal(out.renderResult, orig.renderResult, `${name}: detailed mode keeps the core result renderer`);
		assert.equal(markerOf(out), true, `${name}: compact projection may fold the whole card`);
	}
});

test("resolver: unknown third-party renderers customizing rows stay unfoldable in auto", () => {
	const orig = origRenderer();
	const out = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve("custom_party_tool", () => orig)!;
	assert.equal(out.renderCall, orig.renderCall);
	assert.equal(out.renderResult, orig.renderResult);
	assert.equal(markerOf(out), undefined);
});

const textResult = (text: string): unknown => ({ content: [{ type: "text", text }] });

test("compactResultMetric: edit counts diff additions and removals", () => {
	const result = { content: [{ type: "text", text: "Updated" }], details: { diff: "--- a/x\n+++ b/x\n-old\n+new\n+next" } };
	assert.equal(compactResultMetric("edit", result, undefined, { path: "x" }), "+2/-1");
	assert.equal(compactResultMetric("edit", { details: { diff: "+one" } }, undefined, {}), "+1");
	assert.equal(compactResultMetric("edit", { details: { diff: "-one" } }, undefined, {}), "-1");
	assert.equal(compactResultMetric("edit", textResult("Updated"), undefined, {}), "updated");
});

test("compactResultMetric: write counts the content being written, never the success sentence", () => {
	const written = textResult("Successfully wrote to y.ts");
	assert.equal(compactResultMetric("write", written, undefined, { path: "y.ts", content: "one\ntwo\n" }), "2 lines");
	assert.equal(compactResultMetric("write", written, undefined, { path: "y.ts", content: "" }), "wrote");
	assert.equal(compactResultMetric("write", written, undefined, { path: "y.ts" }), "wrote");
});

test("compactResultMetric: image reads and session recall hits use concise facts", () => {
	const image = { content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/png" }] };
	assert.equal(compactResultMetric("read", image, undefined, { path: "x.png" }), "image");
	const hits = { content: [{ type: "text", text: "done" }], details: { hits: 1 } };
	assert.equal(compactResultMetric("session_recall", hits, undefined, {}), "1 hit");
	(hits.details as { hits: number }).hits = 3;
	assert.equal(compactResultMetric("session_recall", hits, undefined, {}), "3 hits");
});

test("resolver: inactive phases hand back next() untouched; window + enabled + auto flags the suspicious yield", () => {
	for (const phase of ["user-off", "never-active"] as const) {
		const r = makeResolver({ phase, toolRowsEnabled: true, forced: true });
		const orig = origRenderer();
		assert.equal(r.resolve("read", () => orig), orig, `${phase}: identity`);
		assert.equal(r.yields(), 0);
	}
	const window = makeResolver({ phase: "window", toolRowsEnabled: true, forced: false });
	const orig = origRenderer();
	assert.equal(window.resolve("read", () => orig), orig, "window: identity");
	assert.equal(window.yields(), 1, "window: suspicious yield reported once");
	const windowForced = makeResolver({ phase: "window", toolRowsEnabled: true, forced: true });
	assert.notEqual(windowForced.resolve("read", () => orig), orig, "window + forced: plan applies");
	assert.equal(windowForced.yields(), 0);
	assert.equal(makeResolver({ phase: "active", toolRowsEnabled: false, forced: false }).resolve("read", () => orig), orig);
});

test("resolver: active — builtin seven always take cc call/result and a self shell, with or without a native renderer", () => {
	for (const withOrig of [false, true]) {
		const r = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false });
		const orig = withOrig ? origRenderer() : undefined;
		const out = r.resolve("read", () => orig)!;
		assert.equal(typeof out.renderCall, "function", `call cc (orig=${withOrig})`);
		assert.equal(typeof out.renderResult, "function", `result cc (orig=${withOrig})`);
		assert.equal(out.renderShell, "self");
		assert.equal(markerOf(out), true, `fold marker on (orig=${withOrig})`);
	}
});

test("resolver: active — a non-builtin tool with a native renderer yields in auto, takes the call when forced, keeps subagent results exempt", () => {
	const orig = origRenderer();
	const auto = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve("subagent", () => orig)!;
	assert.equal(auto.renderCall, orig.renderCall, "auto: native call kept");
	assert.equal(auto.renderResult, orig.renderResult, "auto: native result kept");
	assert.equal(auto.renderShell, "self", "non-builtin shell is ours");
	assert.equal(markerOf(auto), undefined, "auto: yielded tool must not carry the fold marker");

	const forced = makeResolver({ phase: "active", toolRowsEnabled: true, forced: true }).resolve("subagent", () => orig)!;
	assert.equal(typeof forced.renderCall, "function", "forced: cc call");
	assert.equal(forced.renderResult, orig.renderResult, "forced: subagent result stays native (keepsOwnResultInForceMode)");
	assert.equal(markerOf(forced), undefined, "forced: the result row stays third-party, so the tool must not fold");
});

test("resolver: active — an auto-yielded third-party renderer keeps its rows without the fold marker", () => {
	const orig = origRenderer();
	const out = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve("custom_party_tool", () => orig)!;
	assert.equal(markerOf(out), undefined, "no fold marker on a yielded renderer");
	assert.equal(out.renderCall, orig.renderCall, "call delegates to the third-party renderer");
	assert.equal(out.renderResult, orig.renderResult, "result delegates to the third-party renderer");
});

test("resolver: active — a third-party renderer customizing only renderResult never carries the fold marker", () => {
	const resultOnly: Renderer = { renderResult: () => ({ render: () => ["custom result"] }) };
	const out = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve("custom_party_tool", () => resultOnly)!;
	assert.equal(typeof out.renderCall, "function", "the missing call row still falls back to CC");
	assert.equal(out.renderResult, resultOnly.renderResult, "the custom result row is preserved");
	assert.equal(markerOf(out), undefined, "call-only CC ownership is not enough to fold the result away");
});

test("resolver: active — forced mode keeps every pi-subagents tool's own result row and takes its call row", () => {
	const make = makeResolver({ phase: "active", toolRowsEnabled: true, forced: true });
	for (const name of ["subagent_status", "subagent_steer", "subagent_wait", "subagent_reply", "subagents"]) {
		const orig = origRenderer();
		const out = make.resolve(name, () => orig)!;
		assert.equal(typeof out.renderCall, "function", `${name}: cc call`);
		assert.equal(out.renderResult, orig.renderResult, `${name}: own result kept`);
	}
});

test("resolver: active — a non-builtin tool without a native renderer (obs_recall) gets cc rows", () => {
	const out = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve("obs_recall", () => undefined)!;
	assert.equal(typeof out.renderCall, "function");
	assert.equal(typeof out.renderResult, "function");
	assert.equal(out.renderShell, "self");
	assert.equal(markerOf(out), true, "no native renderer: cc owns the call, marker on");
});

test("resolver: obs_recall result — the protocol header is rewritten to one human line inside the result factory", () => {
	const page = [
		"[obs_recall id=obs_5caf95927c3a939296aa5f60 offset=0 next_offset=15872 eof=false]",
		"[chunk_bytes=15872 chunk_lines=241; use next_offset to continue]",
		"line one of the actual content",
	].join("\n");
	const out = makeResolver({ phase: "active", toolRowsEnabled: true, forced: false }).resolve("obs_recall", () => undefined)!;
	const renderResult = out.renderResult as (
		result: unknown,
		options: { expanded?: boolean },
		theme: unknown,
		rctx: { isError?: boolean },
	) => { render(width: number): string[] };
	const lines = renderResult({ content: [{ type: "text", text: page }] }, { expanded: false }, identity, { isError: false }).render(120);
	const joined = lines.join("\n");
	assert.ok(joined.includes("15.5KB · 241 lines · start→+15.5KB · more ▸"), `summary line present:\n${joined}`);
	assert.ok(!joined.includes("[obs_recall id="), "raw protocol header never reaches the row");
});
