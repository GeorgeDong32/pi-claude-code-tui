import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { defaultDiagLogPath, diag, setDiagSinkForTest, writeDiagToFile, DIAG_MAX_BYTES, type DiagLevel } from "../extensions/lib/diag.ts";

const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) \[pid=(\d+)\] \[(warn|error)\] (.*)\n$/;

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "cc-tui-diag-"));
}

function stdioCalls(run: () => void): string[] {
	const calls: string[] = [];
	const { log, warn, error, info, debug } = console;
	const outWrite = process.stdout.write.bind(process.stdout);
	const errWrite = process.stderr.write.bind(process.stderr);
	console.log = console.warn = console.error = console.info = console.debug = (...a: unknown[]) => {
		calls.push(`console ${a.join(" ")}`);
	};
	process.stdout.write = ((chunk: unknown) => {
		calls.push(`stdout ${String(chunk)}`);
		return true;
	}) as typeof process.stdout.write;
	process.stderr.write = ((chunk: unknown) => {
		calls.push(`stderr ${String(chunk)}`);
		return true;
	}) as typeof process.stderr.write;
	try {
		run();
	} finally {
		console.log = log;
		console.warn = warn;
		console.error = error;
		console.info = info;
		console.debug = debug;
		process.stdout.write = outWrite;
		process.stderr.write = errWrite;
	}
	return calls;
}

test("diag: one line per entry — ISO timestamp, pid, level, message", () => {
	const dir = tempDir();
	try {
		const path = join(dir, "tui.log");
		writeDiagToFile(path, "warn", "[claude-tui] enable failed and rolled back: boom");
		const text = readFileSync(path, "utf8");
		const match = LINE.exec(text);
		assert.ok(match, `one entry, one line: ${JSON.stringify(text)}`);
		assert.equal(match![2], String(process.pid));
		assert.equal(match![3], "warn");
		assert.equal(match![4], "[claude-tui] enable failed and rolled back: boom");
		assert.ok(Math.abs(Date.parse(match![1]) - Date.now()) < 60_000, "the timestamp is now");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: embedded newlines are escaped, so an entry can never span two lines", () => {
	const dir = tempDir();
	try {
		const path = join(dir, "tui.log");
		writeDiagToFile(path, "error", "first\r\nsecond\rthird\nfourth");
		const text = readFileSync(path, "utf8");
		assert.equal(LINE.exec(text)?.[4], "first\\nsecond\\nthird\\nfourth", JSON.stringify(text));
		assert.equal(text.split("\n").length, 2, "only the terminating newline is a real newline");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: a file at the cap is rotated to .log.1 before the next entry", () => {
	const dir = tempDir();
	try {
		const path = join(dir, "tui.log");
		const cap = 300;
		writeDiagToFile(path, "warn", "a", cap);
		while (statSync(path).size < cap) writeDiagToFile(path, "warn", "fill", cap);
		assert.equal(existsSync(`${path}.1`), false, "the check runs before the append, so the entry that reaches the cap stays in the live file");
		const live = readFileSync(path, "utf8");
		writeDiagToFile(path, "warn", "newest", cap);
		assert.equal(existsSync(`${path}.1`), true, "over the cap: rotated");
		assert.equal(readFileSync(`${path}.1`, "utf8"), live, "the rotated file holds exactly what the live file held");
		assert.equal(readFileSync(path, "utf8").trimEnd().split("\n").length, 1, "the live file starts over with the newest entry");
		assert.match(readFileSync(path, "utf8"), /\[warn\] newest\n$/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: rotation over an existing .log.1 replaces it and never throws", () => {
	const dir = tempDir();
	try {
		const path = join(dir, "tui.log");
		writeFileSync(`${path}.1`, "stale rotation\n");
		writeDiagToFile(path, "warn", "a", 10);
		while (statSync(path).size < 10) writeDiagToFile(path, "warn", "fill", 10);
		const live = readFileSync(path, "utf8");
		assert.doesNotThrow(() => writeDiagToFile(path, "warn", "newest", 10));
		assert.equal(readFileSync(`${path}.1`, "utf8"), live, "the previous rotation gave way");
		assert.match(readFileSync(path, "utf8"), /\[warn\] newest\n$/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: the default cap is 2 MiB", () => {
	assert.equal(DIAG_MAX_BYTES, 2 * 1024 * 1024);
	const dir = tempDir();
	try {
		const path = join(dir, "tui.log");
		writeFileSync(path, "x".repeat(2 * 1024 * 1024));
		writeDiagToFile(path, "warn", "over");
		assert.equal(existsSync(`${path}.1`), true);
		assert.equal(statSync(`${path}.1`).size, 2 * 1024 * 1024);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: a missing logs directory is created on the first entry", () => {
	const dir = tempDir();
	try {
		const path = join(dir, "logs", "nested", "tui.log");
		writeDiagToFile(path, "warn", "hello");
		assert.match(readFileSync(path, "utf8"), /\[warn\] hello\n$/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: an unwritable path never throws and never falls back to stdio", () => {
	const dir = tempDir();
	try {
		// Three ways a log path cannot be written, none of which depends on the user running the tests.
		const blocker = join(dir, "not-a-dir");
		writeFileSync(blocker, "x");
		const folder = join(dir, "is-a-dir");
		mkdirSync(folder);
		symlinkSync(join(dir, "gone"), join(dir, "dangling"));
		const calls = stdioCalls(() => {
			assert.doesNotThrow(() => writeDiagToFile(join(blocker, "tui.log"), "error", "cannot land"));
			assert.doesNotThrow(() => writeDiagToFile(folder, "error", "still cannot land"));
			assert.doesNotThrow(() => writeDiagToFile(join(dir, "dangling", "tui.log"), "error", "nor here"));
		});
		assert.deepEqual(calls, [], "nothing on console, stdout or stderr");
		assert.equal(existsSync(join(blocker, "tui.log")), false);
		assert.equal(statSync(folder).isDirectory(), true, "the directory is left as it was");
		assert.equal(existsSync(join(dir, "gone")), false, "the dangling link's target was not created");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: the default path follows PI_CODING_AGENT_DIR like prefs.ts", () => {
	const previous = process.env.PI_CODING_AGENT_DIR;
	try {
		process.env.PI_CODING_AGENT_DIR = "/tmp/agent-dir-x";
		assert.equal(defaultDiagLogPath(), join("/tmp/agent-dir-x", "logs", "pi-claude-code-tui.log"));
		delete process.env.PI_CODING_AGENT_DIR;
		assert.equal(defaultDiagLogPath(), join(homedir(), ".pi", "agent", "logs", "pi-claude-code-tui.log"));
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});

test("diag: a test sink takes both levels and keeps the disk untouched", () => {
	const dir = tempDir();
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const seen: Array<[DiagLevel, string]> = [];
		setDiagSinkForTest((level, message) => seen.push([level, message]));
		diag.warn("w");
		diag.error("e");
		assert.deepEqual(seen, [
			["warn", "w"],
			["error", "e"],
		]);
		assert.equal(existsSync(join(dir, "logs")), false, "no file was written while the sink was installed");
		setDiagSinkForTest(null);
		diag.warn("back to disk");
		assert.equal(existsSync(defaultDiagLogPath()), true, "without a sink the entry goes to the log file");
		assert.match(readFileSync(defaultDiagLogPath(), "utf8"), /\[warn\] back to disk\n$/);
	} finally {
		setDiagSinkForTest(null);
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("diag: a test sink that throws does not take the caller down", () => {
	setDiagSinkForTest(() => {
		throw new Error("sink exploded");
	});
	try {
		assert.doesNotThrow(() => diag.warn("still fine"));
	} finally {
		setDiagSinkForTest(null);
	}
});
