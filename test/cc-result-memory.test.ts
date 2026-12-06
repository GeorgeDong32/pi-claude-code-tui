/**
 * Resident cost of collapsed tool-result renderers. pi keeps every renderer of a
 * transcript alive, so nothing derived from a result's text may be held between
 * renders: a transcript of large outputs would otherwise keep a second and third
 * copy of each one.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rowsModule = join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "lib", "cc-rows.ts");

test("ccResult: 80 collapsed renderers of 1000-line results retain under 400 KB between renders", () => {
	const script = `
import { ccResult } from ${JSON.stringify(rowsModule)};
const theme = { fg: (c, s) => (c === "toolOutput" ? "\\x1b[38;2;180;180;180m" + s + "\\x1b[39m" : c === "dim" ? "\\x1b[2m" + s + "\\x1b[22m" : s), bold: (s) => "\\x1b[1m" + s + "\\x1b[22m" };
const line = (i) => "line " + i + " const value_" + i + " = compute_" + i + "(argA, argB); // trailing comment " + (i % 97);
const results = (from, to) => { const out = []; for (let i = from; i < to; i++) out.push({ name: i % 2 ? "read" : "bash", result: { content: [{ type: "text", text: Array.from({ length: 1000 }, (_, k) => line(k)).join("\\n") }], isError: false } }); return out; };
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
process.exit(0);
`;
	const out = execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], { encoding: "utf8", timeout: 60_000 });
	const retained = Number(out.trim().split("\n").at(-1));
	assert.ok(Number.isFinite(retained), `child printed: ${out.slice(-200)}`);
	assert.ok(retained < 400 * 1024, `80 collapsed renderers retain ${(retained / 1024).toFixed(1)} KB`);
});
