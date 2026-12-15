import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionTail, type TailIo } from "../extensions/lib/cc-mirror-tail.ts";

// The real filesystem through the two calls the tail needs; everything else about the tail is pure bookkeeping.
const diskIo: TailIo = {
	statSync: (file) => {
		const s = fs.statSync(file);
		return { size: s.size, ino: s.ino };
	},
	readSlice: (file, start, end) => {
		const fd = fs.openSync(file, "r");
		try {
			const buffer = Buffer.alloc(end - start);
			const read = fs.readSync(fd, buffer, 0, end - start, start);
			return buffer.subarray(0, read).toString("utf8");
		} finally {
			fs.closeSync(fd);
		}
	},
};

test("the tail yields each appended line once, keeps a torn last line until it is finished, and never re-reads", () => {
	const dir = mkdtempSync(join(tmpdir(), "cc-mirror-tail-"));
	try {
		const file = join(dir, "session.jsonl");
		writeFileSync(file, "");
		const tail = createSessionTail(file, diskIo);
		assert.deepEqual(tail.read(), { entries: [], rewritten: false, missing: false });
		appendFileSync(file, JSON.stringify({ type: "session", id: "s" }) + "\n");
		assert.deepEqual(tail.read(), { entries: [{ type: "session", id: "s" }], rewritten: false, missing: false });
		appendFileSync(file, '{"type":"message","id":"a"}\n{"type":"me');
		const torn = tail.read();
		assert.deepEqual(torn.entries, [{ type: "message", id: "a" }]);
		assert.equal(torn.rewritten, false);
		appendFileSync(file, 'ssage","id":"b"}\nnot json\n\n');
		const rest = tail.read();
		assert.deepEqual(rest.entries, [{ type: "message", id: "b" }], "a torn line is completed, a non-JSON line is skipped, an empty line is nothing");
		assert.deepEqual(tail.read().entries, []);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a rewritten session file (new inode, or a shrunken size) is reported once and then read from the start", () => {
	const dir = mkdtempSync(join(tmpdir(), "cc-mirror-tail-"));
	try {
		const file = join(dir, "session.jsonl");
		writeFileSync(file, JSON.stringify({ id: 1 }) + "\n" + JSON.stringify({ id: 2 }) + "\n");
		const tail = createSessionTail(file, diskIo);
		assert.equal(tail.read().entries.length, 2);
		writeFileSync(join(dir, "new"), JSON.stringify({ id: "rewritten" }) + "\n");
		fs.renameSync(join(dir, "new"), file);
		const afterRewrite = tail.read();
		assert.deepEqual(afterRewrite, { entries: [{ id: "rewritten" }], rewritten: true, missing: false });
		assert.equal(tail.read().rewritten, false, "reported once");
		writeFileSync(file, JSON.stringify({ id: "short" }) + "\n");
		const afterShrink = tail.read();
		assert.deepEqual(afterShrink, { entries: [{ id: "short" }], rewritten: true, missing: false });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a missing file is reported, not thrown, and reading resumes when it appears", () => {
	const dir = mkdtempSync(join(tmpdir(), "cc-mirror-tail-"));
	try {
		const file = join(dir, "session.jsonl");
		const tail = createSessionTail(file, diskIo);
		assert.deepEqual(tail.read(), { entries: [], rewritten: false, missing: true });
		writeFileSync(file, JSON.stringify({ id: 1 }) + "\n");
		assert.deepEqual(tail.read(), { entries: [{ id: 1 }], rewritten: false, missing: false });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
