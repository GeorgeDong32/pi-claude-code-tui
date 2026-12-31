/** Plan SL2: claude-tui.json read-modify-write store — writers must not wipe
 *  sibling keys, writes must be atomic, bad input must fall back to defaults. */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadPrefs, resolveNoticeMode, resolveStatusLinePrefs, resolveViewMode, savePrefs, withPrefsLock } from "../extensions/lib/prefs.ts";

test("loadPrefs reads a file saved with a UTF-8 byte-order mark (Windows editors)", () => {
	const path = withTempFile();
	writeFileSync(path, "\uFEFF" + JSON.stringify({ statusLine: { enabled: true } }));
	assert.deepEqual(loadPrefs(path), { statusLine: { enabled: true } });
});

const withTempFile = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "cctui-prefs-"));
	return join(dir, "claude-tui.json");
};

test("loadPrefs: absent file → {}", () => {
	const path = withTempFile();
	assert.deepEqual(loadPrefs(path), {});
});

test("loadPrefs: corrupt JSON → {} (never throws)", () => {
	const path = withTempFile();
	writeFileSync(path, "{ not json");
	assert.deepEqual(loadPrefs(path), {});
});

test("savePrefs merges instead of overwriting sibling keys", () => {
	const path = withTempFile();
	savePrefs({ toolRows: true }, path);
	savePrefs({ statusLine: { enabled: true } }, path);
	const onDisk = JSON.parse(readFileSync(path, "utf8"));
	assert.deepEqual(onDisk, { toolRows: true, statusLine: { enabled: true } });
});

test("savePrefs(undefined) clears its own key, keeps siblings (old toolRows semantics)", () => {
	const path = withTempFile();
	savePrefs({ toolRows: true, statusLine: { enabled: true, command: "my.sh" } }, path);
	savePrefs({ toolRows: undefined }, path);
	const onDisk = JSON.parse(readFileSync(path, "utf8"));
	assert.equal("toolRows" in onDisk, false);
	assert.deepEqual(onDisk.statusLine, { enabled: true, command: "my.sh" });
});

test("savePrefs creates parent directories", () => {
	const dir = mkdtempSync(join(tmpdir(), "cctui-prefs-"));
	const path = join(dir, "nested", "deep", "claude-tui.json");
	savePrefs({ toolRows: false }, path);
	assert.equal(loadPrefs(path).toolRows, false);
});

test("savePrefs leaves no .tmp file behind", () => {
	const path = withTempFile();
	savePrefs({ toolRows: true }, path);
	assert.equal(existsSync(`${path}.tmp`), false);
});

test("resolveStatusLinePrefs defaults and partial fills", () => {
	assert.deepEqual(resolveStatusLinePrefs(undefined), { enabled: false, command: "", badge: true, forceScript: false });
	assert.deepEqual(resolveStatusLinePrefs({ enabled: true }), { enabled: true, command: "", badge: true, forceScript: false });
	assert.deepEqual(resolveStatusLinePrefs({ enabled: true, command: "x", badge: false, forceScript: true }), {
		enabled: true,
		command: "x",
		badge: false,
		forceScript: true,
	});
	// Wrong-typed fields degrade to defaults instead of leaking through.
	assert.deepEqual(resolveStatusLinePrefs({ enabled: "yes" as unknown as boolean }), {
		enabled: false,
		command: "",
		badge: true,
		forceScript: false,
	});
});

test("unknown keys on disk survive round-trips", () => {
	const path = withTempFile();
	writeFileSync(path, JSON.stringify({ futureKey: [1, 2], toolRows: true }));
	savePrefs({ statusLine: { enabled: false } }, path);
	const onDisk = JSON.parse(readFileSync(path, "utf8"));
	assert.deepEqual(onDisk.futureKey, [1, 2]);
	assert.equal(onDisk.toolRows, true);
});

// ── N-T10 (spec 2026-10-13-cc-notices): notices.mode ──────────────────────

test("N-T10 resolveNoticeMode: quiet/off pass through; absent/illegal → compact", () => {
	assert.equal(resolveNoticeMode(undefined), "compact");
	assert.equal(resolveNoticeMode("compact"), "compact");
	assert.equal(resolveNoticeMode("quiet"), "quiet");
	assert.equal(resolveNoticeMode("off"), "off");
	// Illegal values (corrupt file, future modes) stay on the safe default.
	assert.equal(resolveNoticeMode("loud" as never), "compact");
	assert.equal(resolveNoticeMode(null as never), "compact");
});

test("N-T10 notices pref round-trips and keeps sibling keys", () => {
	const path = withTempFile();
	savePrefs({ toolRows: true }, path);
	savePrefs({ notices: { mode: "quiet" } }, path);
	const loaded = loadPrefs(path);
	assert.equal(loaded.toolRows, true, "sibling toolRows survived");
	assert.equal(loaded.notices?.mode, "quiet");
	assert.equal(resolveNoticeMode(loadPrefs(path).notices?.mode), "quiet");

	// A corrupt mode value resolves to compact without touching the file.
	writeFileSync(path, JSON.stringify({ notices: { mode: 42 }, toolRows: false }));
	assert.equal(resolveNoticeMode(loadPrefs(path).notices?.mode), "compact");
});

test("savePrefs: a failed replace leaves no temporary file behind", () => {
	const dir = mkdtempSync(join(tmpdir(), "cc-tui-prefs-"));
	// A directory where the file should land: rename() onto it fails.
	const blocked = join(dir, "prefs.json");
	mkdirSync(blocked);
	savePrefs({ toolRows: true }, blocked);
	assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith(".tmp")), [], "no temporary survives a failed save");
});

// ---------------------------------------------------------------------------
// The cross-process lock (timing injected; the real race runs in prefs-concurrency.test.ts)

const lockOf = (path: string): string => `${path}.lock`;

test("savePrefs: a lock left by a crashed holder is reclaimed by age and nothing of it survives", () => {
	const path = withTempFile();
	writeFileSync(lockOf(path), "4242\n");
	const crashed = new Date(Date.now() - 60_000);
	utimesSync(lockOf(path), crashed, crashed);
	savePrefs({ toolRows: true }, path);
	assert.deepEqual(loadPrefs(path), { toolRows: true });
	assert.equal(existsSync(lockOf(path)), false, "released after the save");
	assert.deepEqual(readdirSync(dirname(path)).filter((name) => name.includes("stale")), [], "the reclaimed lock is gone, not renamed aside");
});

test("withPrefsLock: waits for a live holder, then runs on top of what it wrote", () => {
	const path = withTempFile();
	savePrefs({ toolRows: false }, path);
	writeFileSync(lockOf(path), `${process.pid}\n`);
	let now = 1_000;
	const waits: number[] = [];
	const seen = withPrefsLock(
		path,
		() => {
			assert.equal(existsSync(lockOf(path)), true, "the critical section runs under the lock");
			return loadPrefs(path);
		},
		{
			now: () => now,
			waitMs: (ms) => {
				waits.push(ms);
				now += 10;
				if (waits.length === 3) {
					unlinkSync(lockOf(path));
					writeFileSync(path, JSON.stringify({ toolRows: false, statusLine: { enabled: true } }));
				}
			},
		},
	);
	assert.equal(waits.length, 3, "three short waits while the holder was alive");
	for (const ms of waits) assert.ok(ms >= 5 && ms < 25, `backoff inside its range (${ms})`);
	assert.deepEqual(seen, { toolRows: false, statusLine: { enabled: true } }, "the read happened after the holder's write");
	assert.equal(existsSync(lockOf(path)), false, "released afterwards");
});

test("withPrefsLock: past the deadline the save goes ahead unlocked and leaves the holder's lock alone", () => {
	const path = withTempFile();
	savePrefs({ toolRows: false }, path);
	writeFileSync(lockOf(path), "99999\n");
	let now = 0;
	const result = withPrefsLock(
		path,
		() => existsSync(lockOf(path)),
		{ now: () => now, waitMs: (ms) => void (now += ms), deadlineMs: 50 },
	);
	assert.equal(result, true, "ran without the lock");
	assert.ok(now >= 50 && now < 75, `gave up at the deadline, not before (${now})`);
	assert.equal(existsSync(lockOf(path)), true, "the holder's lock is untouched");
});

test("withPrefsLock: the lock is released when the critical section throws", () => {
	const path = withTempFile();
	assert.throws(() =>
		withPrefsLock(path, () => {
			throw new Error("boom");
		}),
		/boom/,
	);
	assert.equal(existsSync(lockOf(path)), false);
});

test("savePrefs: an unusable lock location is not an error", () => {
	const dir = mkdtempSync(join(tmpdir(), "cc-tui-prefs-"));
	const notADir = join(dir, "file");
	writeFileSync(notADir, "x");
	savePrefs({ toolRows: true }, join(notADir, "claude-tui.json"));
	assert.equal(readFileSync(notADir, "utf8"), "x");
});

test("AC-01 resolveViewMode: absent, corrupt or unknown values fall back to compact", () => {
	assert.equal(resolveViewMode(undefined), "compact");
	assert.equal(resolveViewMode("detailed"), "detailed");
	assert.equal(resolveViewMode("compact"), "compact");
	assert.equal(resolveViewMode("bogus"), "compact");
	assert.equal(resolveViewMode(null), "compact");
	assert.equal(resolveViewMode(42), "compact");
});

test("AC-01 viewMode round-trips through savePrefs without touching siblings", () => {
	const path = withTempFile();
	savePrefs({ toolRows: true }, path);
	savePrefs({ viewMode: "detailed" }, path);
	assert.deepEqual(loadPrefs(path), { toolRows: true, viewMode: "detailed" });
	const parsed = JSON.parse(readFileSync(path, "utf8")) as { viewMode?: unknown };
	assert.equal(resolveViewMode(parsed.viewMode), "detailed");
});
