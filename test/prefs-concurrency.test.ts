/** Several pi processes share one claude-tui.json. Each replaces the file through a temp
 * file of its own, so a concurrent reader must always see a complete document and no temp
 * file may outlive the write; and the read-modify-write is serialized across processes, so
 * no writer's key is lost to another's. Real child processes race here (macOS/Linux); the
 * Windows EPERM-on-rename path is not exercised by this test. */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { savePrefs } from "../extensions/lib/prefs.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const writers = 6;
const writesPerWriter = 60;

const writerScript = `
import { savePrefs } from ${JSON.stringify(join(repoRoot, "extensions", "lib", "prefs.ts"))};
const [path, who, count] = process.argv.slice(1);
for (let i = 0; i < Number(count); i++) savePrefs({ ["writer" + who + "_" + i]: i }, path);
`;

test("concurrent savePrefs from several processes: every read is a complete document, no temp file survives", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "cctui-prefs-race-"));
	const path = join(dir, "claude-tui.json");
	savePrefs({ toolRows: false }, path);

	const children = Array.from({ length: writers }, (_, who) =>
		spawn(process.execPath, ["--input-type=module", "-e", writerScript, "--", path, String(who), String(writesPerWriter)], {
			stdio: ["ignore", "pipe", "pipe"],
		}),
	);
	const stderr: string[] = [];
	let pending = children.length;
	const exits: (number | null)[] = [];
	children.forEach((child, i) => {
		child.stderr.on("data", (chunk: Buffer) => {
			stderr[i] = (stderr[i] ?? "") + chunk.toString();
		});
		child.on("exit", (code) => {
			exits[i] = code;
			pending--;
		});
	});

	let reads = 0;
	let incomplete: string[] = [];
	let withoutFinalNewline = 0;
	while (pending > 0) {
		reads++;
		const text = readFileSync(path, "utf8");
		if (!text.endsWith("\n")) withoutFinalNewline++;
		try {
			const parsed: unknown = JSON.parse(text);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) incomplete.push(`not an object: ${text.slice(0, 60)}`);
		} catch (error) {
			incomplete.push(`${(error as Error).message}: ${text.slice(0, 60)}`);
		}
		await new Promise<void>((resolve) => setImmediate(resolve));
	}

	const final = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	assert.deepEqual(exits, children.map(() => 0), `every writer exits 0; stderr: ${stderr.join(" | ")}`);
	const survivors = Object.keys(final).filter((key) => key.startsWith("writer")).length;
	t.diagnostic(`${writers} writers × ${writesPerWriter} writes; ${reads} reads while they ran; ${survivors} writer keys survived`);
	assert.ok(reads >= writers, `the reader observed the race (${reads} reads over ${writers} writers)`);
	assert.deepEqual(incomplete, [], "every read parsed as a complete JSON object");
	assert.equal(withoutFinalNewline, 0, "every read ended with the newline savePrefs writes last");

	assert.equal(final.toolRows, false, "the sibling key written before the race survives");
	for (const [key, value] of Object.entries(final)) {
		if (key.startsWith("writer")) assert.equal(value, Number(key.slice(key.lastIndexOf("_") + 1)), `${key} carries its own value`);
	}
	assert.equal(survivors, writers * writesPerWriter, "every key of every writer survives: the read-modify-write is serialized across processes");
	assert.deepEqual(
		readdirSync(dir).filter((name) => name !== "claude-tui.json"),
		[],
		"no temp file survives the race",
	);
});
