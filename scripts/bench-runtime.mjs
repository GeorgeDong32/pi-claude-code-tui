#!/usr/bin/env node
// Runtime cost gate (docs: the reliability roadmap spec, §4.3): what a pi process pays for this extension.
//
//   node --expose-gc scripts/bench-runtime.mjs
//
// Four measurements, each in a fresh child where isolation matters, each with a gate:
//   1. load        — heap and time the extension's module graph adds on top of pi's own packages
//   2. results     — heap retained by 80 collapsed renderers of 1,000-line tool results
//   3. frame       — p95 wall time of one TUI frame: startup header + 50 settled tool rows + status/footer rows
//   4. idle        — CPU burnt in 3 s by a statusline git segment that has nothing to report
//
// The gates sit well above the measured values (about 2×); a run that goes OVER means a
// regression to look at, not a machine that is slow. Exit status 1 when any gate is over.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { ccCall } from "../extensions/lib/cc-rows.ts";
import { renderFooterRows, renderStatusRow } from "../extensions/lib/cc-status-line.ts";
import { PiStartupHeader } from "../extensions/lib/pi-startup-header.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(root, "extensions", "claude-code-tui.ts");
const rowsModule = join(root, "extensions", "lib", "cc-rows.ts");
const providerModule = join(root, "extensions", "lib", "git-segment-provider.ts");

if (!globalThis.gc) {
	console.log("run with: node --expose-gc scripts/bench-runtime.mjs");
	process.exit(2);
}

const child = (script, env = {}) =>
	execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], {
		encoding: "utf8",
		timeout: 120_000,
		cwd: root,
		env: { ...process.env, ...env },
	}).trim().split("\n").at(-1);

// What pi's own themes do: true-colour SGR around the text, bold on/off. Written once as
// source so the children can build the same object.
const ANSI_THEME = `{
	fg: (color, s) => "\x1b[38;2;" + ({ toolOutput: "180;180;180", error: "255;95;95", dim: "130;130;130", success: "135;195;120" })[color] + "m" + s + "\x1b[39m",
	bold: (s) => "\x1b[1m" + s + "\x1b[22m",
}`;
const ansi = eval(`(${ANSI_THEME})`);
const identity = { fg: (_c, s) => s, bold: (s) => s };

let over = 0;
const gate = (label, value, limit, format) => {
	const ok = value < limit;
	if (!ok) over++;
	console.log(`${label.padEnd(7)}: ${format(value).padStart(12)}   gate < ${format(limit)} → ${ok ? "PASS" : "OVER"}`);
};

// 1. load -------------------------------------------------------------------------
// pi is the host, so its packages are already in memory; the extension arrives through
// jiti exactly as pi's loader brings it in: the same createJiti pi imports, moduleCache off,
// the pi packages aliased to the entries pi itself has loaded (so they are not evaluated twice).
// Measured on the second of two loads: when a source changed since the last run, the first one
// also pays jiti's transpiler start-up (about 10 MB and 100 ms of babel), which is pi's cost.
const loadScript = `
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const piEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const tuiEntry = import.meta.resolve("@earendil-works/pi-tui");
const { createJiti } = await import(join(dirname(fileURLToPath(piEntry)), "core", "extensions", "jiti-loader.js"));
await import(piEntry);
await import(tuiEntry);
const jiti = createJiti(import.meta.url, { moduleCache: false, alias: { "@earendil-works/pi-coding-agent": fileURLToPath(piEntry), "@earendil-works/pi-tui": fileURLToPath(tuiEntry) } });
const settle = async () => { for (let i = 0; i < 4; i++) { global.gc(); await new Promise((r) => setImmediate(r)); } };
const heap = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
await settle();
const before = heap();
const t0 = performance.now();
await jiti.import(${JSON.stringify(entry)}, { default: true });
const ms = performance.now() - t0;
await settle();
console.log(JSON.stringify({ bytes: heap() - before, ms }));
`;
// The second load sees jiti's transform cache warm.
child(loadScript);
const loadRaw = child(loadScript);
const loaded = JSON.parse(loadRaw);
gate("load", loaded.bytes, 2.5 * 1024 * 1024, (v) => `${(v / 1024 / 1024).toFixed(2)} MB`);
gate("import", loaded.ms, 40, (v) => `${v.toFixed(1)} ms`);

// 2. results ----------------------------------------------------------------------
const retained = Number(child(`
import { ccResult } from ${JSON.stringify(rowsModule)};
const theme = ${ANSI_THEME};
const line = (i) => "line " + i + " const value_" + i + " = compute_" + i + "(argA, argB); // trailing comment " + (i % 97);
const results = (from, to) => { const out = []; for (let i = from; i < to; i++) out.push({ name: i % 2 ? "read" : "bash", result: { content: [{ type: "text", text: Array.from({ length: 1000 }, (_, k) => line(k)).join("\\n") }] } }); return out; };
const renderers = (rs) => rs.map((r) => ccResult(theme, r.name, r.result, {}, false));
const gc = async () => { for (let i = 0; i < 4; i++) { global.gc(); await new Promise((r) => setImmediate(r)); } };
const heap = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
const second = results(80, 160); // the results themselves are pi's own: alive before the baseline
const warm = renderers(results(0, 80));
for (const r of warm) r.render(80);
await gc();
const before = heap();
const more = renderers(second);
for (const r of more) r.render(80);
await gc();
console.log(heap() - before);
`));
gate("results", retained, 250 * 1024, (v) => `${(v / 1024).toFixed(1)} KB`);

// 3. frame -------------------------------------------------------------------------
initTheme(undefined);
const frame = {
	width: 120,
	now: 10_000,
	modelName: "GLM",
	effort: "high",
	usage: { cost: 0, usedPercent: 3, usedTokens: 26_000, contextWindow: 200_000, totalInput: 28_000, totalOutput: 170, structured: null },
	pm: { workingStats: "", mode: "ask" },
	bgShells: 0,
	run: { running: false, compacting: false, spinnerIdx: 0, runStart: 0, verb: "Working", lastWorkedLine: "" },
	statusline: { on: true, badge: true, lines: ["main ↑1 · 3.2k tokens"], hasOutput: true },
	noticeChip: "2 warnings",
	editorHasText: false,
	coreFooter: ["context 97% left"],
};
const header = new PiStartupHeader({ requestRender() {} }, ansi, {
	modelLabel: () => "GLM-5.4",
	effort: () => "high",
	cwd: () => root,
	commands: () => [{ name: "claude-tui" }],
});
try {
	const rows = Array.from({ length: 50 }, (_, i) => ccCall(ansi, i % 3 ? "bash" : "read", JSON.stringify({ command: `ls -la /some/path/${i}`, file_path: `/a/b/c${i}.ts` }), "success"));
	const oneFrame = (width) => {
		const out = [...header.render(width)];
		for (const row of rows) out.push(...row.render(width));
		out.push(...renderStatusRow({ ...frame, width }, identity), ...renderFooterRows({ ...frame, width }, identity, true));
		return out;
	};
	// The logo animates on a timer, not on render, and the finished picture is the one that stays on
	// screen for the rest of the session: wait until two frames 240 ms apart are the same picture.
	let previous = oneFrame(120).join("\n");
	for (;;) {
		await new Promise((resolve) => setTimeout(resolve, 240));
		const current = oneFrame(120).join("\n");
		if (current === previous) break;
		previous = current;
	}
	for (let i = 0; i < 3000; i++) oneFrame(120);
	const samples = [];
	for (let i = 0; i < 4000; i++) {
		const t0 = performance.now();
		oneFrame(120);
		samples.push(performance.now() - t0);
	}
	samples.sort((a, b) => a - b);
	const p95 = samples[Math.floor(samples.length * 0.95)] * 1000;
	console.log(`frame   : ${oneFrame(120).length} rows, p50 ${(samples[Math.floor(samples.length / 2)] * 1000).toFixed(1)} µs`);
	gate("frame", p95, 100, (v) => `${v.toFixed(1)} µs`);
} finally {
	header.dispose();
}

// 4. idle --------------------------------------------------------------------------
const repo = mkdtempSync(join(tmpdir(), "cc-tui-bench-"));
try {
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: repo });
	const idle = Number(child(`
import { createGitSegmentProvider } from ${JSON.stringify(providerModule)};
const provider = createGitSegmentProvider({ onSegmentChange() {} });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
provider.poke(${JSON.stringify(repo)});
await wait(300); // the first git status and the first poll tick
const start = process.cpuUsage();
await wait(3000);
const used = process.cpuUsage(start);
provider.dispose();
console.log((used.user + used.system) / 1000);
`));
	gate("idle", idle, 30, (v) => `${v.toFixed(1)} ms CPU / 3 s`);
} finally {
	rmSync(repo, { recursive: true, force: true });
}

process.exit(over === 0 ? 0 : 1);
