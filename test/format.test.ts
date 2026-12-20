/** Plan SL1/D0: completion-line formatting + shared numeric formatters. */
import test from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, sep } from "node:path";

import { buildCompletionLine, effortBadgeSymbol, formatCcFileSize, formatCcCost, formatDuration, formatCcTokens, formatStatuslineCost, formatStatuslineTokens, formatPackedTokens, formatFleetTokenCount, formatCwd } from "../extensions/lib/format.ts";

test("formatCwd shortens the home directory even where HOME is unset (Windows)", () => {
	const saved = process.env.HOME;
	delete process.env.HOME;
	try {
		assert.equal(formatCwd(join(homedir(), "proj")), `~${sep}proj`);
		assert.equal(formatCwd(homedir()), "~");
		assert.equal(formatCwd("/elsewhere"), "/elsewhere");
	} finally {
		if (saved !== undefined) process.env.HOME = saved;
	}
});

test("formatCwd shortens only at a path boundary, whatever the separators and the drive letter's case", () => {
	assert.equal(formatCwd("/Users/gd32/proj", "/Users/gd"), "/Users/gd32/proj", "a sibling whose name starts with the home's is not inside it");
	assert.equal(formatCwd("/Users/gd", "/Users/gd"), "~");
	assert.equal(formatCwd("/Users/gd/proj", "/Users/gd/"), "~/proj", "a trailing separator on the home is tolerated");
	assert.equal(formatCwd("c:\\Users\\Alice\\proj", "C:\\Users\\Alice"), "~\\proj", "Windows paths match case-insensitively");
	assert.equal(formatCwd("C:\\Users\\Alice\\proj", "C:\\Users\\alice\\"), "~\\proj");
	assert.equal(formatCwd("/Users/Ann/x", "/users/ann"), "/Users/Ann/x", "a POSIX home is case-sensitive");
	assert.equal(formatCwd("/tmp/x", "", ""), "/tmp/x", "no home at all prefixes nothing");
	assert.equal(formatCwd("C:/Users/Alice/proj", "C:\\Users\\Alice"), "~/proj", "either separator matches the other");
});

test("formatCwd ignores a POSIX HOME in front of a Windows cwd (Git Bash) and takes the OS's home directory", () => {
	// Git Bash exports HOME=/c/Users/alice; Node's cwd stays C:\Users\alice\…
	assert.equal(formatCwd("C:\\Users\\alice\\proj", "/c/Users/alice", "C:\\Users\\alice"), "~\\proj");
	assert.equal(formatCwd("C:\\Users\\alice\\proj", undefined, "C:\\Users\\alice"), "~\\proj");
	assert.equal(formatCwd("/home/alice/proj", "/home/alice", "/home/other"), "~/proj", "a matching HOME wins over the OS's home directory");
});

test("formatDuration table", () => {
	assert.equal(formatDuration(0), "0s");
	assert.equal(formatDuration(540), "1s"); // rounds to nearest second
	assert.equal(formatDuration(59_400), "59s");
	assert.equal(formatDuration(61_000), "1m 1s");
	assert.equal(formatDuration(90_000), "1m 30s");
	assert.equal(formatDuration(3_723_000), "62m 3s"); // no hour unit, minutes keep growing
});

test("formatCcTokens table", () => {
	assert.equal(formatCcTokens(0), "0");
	assert.equal(formatCcTokens(999), "999");
	assert.equal(formatCcTokens(1_000), "1k");
	assert.equal(formatCcTokens(26_400), "26k");
	assert.equal(formatCcTokens(1_050_000), "1.1M");
});

test("formatCcCost keeps cent precision under $0.01", () => {
	assert.equal(formatCcCost(0.0072), "$0.0072");
	assert.equal(formatCcCost(0.04), "$0.04");
	assert.equal(formatCcCost(1.5), "$1.50");
});

test("effortBadgeSymbol: CC ○◐●◉ fill ladder over pi's seven levels", () => {
	assert.equal(effortBadgeSymbol("minimal"), "\u25cb"); // ○
	assert.equal(effortBadgeSymbol("low"), "\u25cb"); // ○
	assert.equal(effortBadgeSymbol("medium"), "\u25d0"); // ◐
	assert.equal(effortBadgeSymbol("high"), "\u25cf"); // ●
	assert.equal(effortBadgeSymbol("xhigh"), "\u25cf"); // ● (nearest CC rung)
	assert.equal(effortBadgeSymbol("max"), "\u25c9"); // ◉
	assert.equal(effortBadgeSymbol("whatever"), "\u25cf"); // unknown → ● (CC's defensive default)
});

test("formatCcFileSize table (CC formatFileSize: no space, .0 dropped)", () => {
	assert.equal(formatCcFileSize(0), "0 bytes");
	assert.equal(formatCcFileSize(512), "512 bytes");
	assert.equal(formatCcFileSize(1023), "1023 bytes");
	assert.equal(formatCcFileSize(1024), "1KB");
	assert.equal(formatCcFileSize(12_288), "12KB");
	assert.equal(formatCcFileSize(1_234_567), "1.2MB");
	assert.equal(formatCcFileSize(2_400_000), "2.3MB");
	assert.equal(formatCcFileSize(1_048_576), "1MB");
	assert.equal(formatCcFileSize(1_073_741_824), "1GB");
});

test("buildCompletionLine: verb + duration + local HH:MM end time", () => {
	// Local-time Date constructor keeps both sides in the test's timezone.
	const end = new Date(2026, 8, 22, 13, 54, 5).getTime();
	assert.equal(buildCompletionLine("Baked", 81_000, end), "✻ Baked for 1m 21s · 13:54");
});

test("buildCompletionLine zero-pads small hours and minutes", () => {
	const end = new Date(2026, 0, 3, 1, 2, 0).getTime();
	assert.equal(buildCompletionLine("Cooked", 2_000, end), "✻ Cooked for 2s · 01:02");
});

test("buildCompletionLine is deterministic for identical inputs", () => {
	const end = new Date(2026, 8, 22, 23, 59, 0).getTime();
	assert.equal(buildCompletionLine("Brewed", 60_000, end), buildCompletionLine("Brewed", 60_000, end));
});

test("four compaction rules stay distinct on purpose (CC UI vs statusline jq parity vs decimal-k variants)", () => {
	// CC rule: integer k, M with one decimal.
	assert.equal(formatCcTokens(26_400), "26k");
	assert.equal(formatCcTokens(1_050_000), "1.1M");
	assert.equal(formatCcTokens(2_000_000), "2.0M");
	// statusline jq rule: integer k too, but M drops a trailing ".0" (byte parity with the script).
	assert.equal(formatStatuslineTokens(26_400), "26k");
	assert.equal(formatStatuslineTokens(1_050_000), "1.1M");
	assert.equal(formatStatuslineTokens(2_000_000), "2M");
	// packed-event rows: one decimal, never leaves k.
	assert.equal(formatPackedTokens(12_476), "12.5k");
	assert.equal(formatPackedTokens(1_500_000), "1500.0k");
	// fleet rows: one decimal, switches to M at 1M, clamps negatives.
	assert.equal(formatFleetTokenCount(8_100), "8.1k");
	assert.equal(formatFleetTokenCount(1_192_000), "1.2M");
	assert.equal(formatFleetTokenCount(-5), "0");
	assert.equal(formatStatuslineCost(0.0072), "$0.0072");
	assert.equal(formatStatuslineCost(1.5), "$1.5", "jq: no trailing zero");
	assert.equal(formatCcCost(1.5), "$1.50", "CC: cents precision");
});
