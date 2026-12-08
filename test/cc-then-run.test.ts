import test from "node:test";
import assert from "node:assert/strict";
import { Theme } from "@earendil-works/pi-coding-agent";
import { ccCall, ccThenRunCall } from "../extensions/lib/cc-rows.ts";

// Use pi's actual class methods: arrow-function theme mocks hide lost receivers.
const theme = new Theme({
	dim: "", success: "", error: "", text: "", muted: "", thinkingXhigh: "",
} as ConstructorParameters<typeof Theme>[0], {
	selectedBg: "",
} as ConstructorParameters<typeof Theme>[1], "truecolor");

test("then_run renders with pi's receiver-dependent theme methods", () => {
	const call = ccCall(theme, "edit", "a.ts", "success", 0);
	const component = ccThenRunCall(theme, call, "echo ok");
	const expected = [...call.render(80), `  ${theme.fg("dim", "↳ then_run: echo ok")}`];
	assert.deepEqual(component.render(80), expected);
	component.invalidate();
	assert.deepEqual(component.render(80), expected);
});

test("a settled row is laid out once per width; a running row follows the clock", () => {
	const settled = ccCall(theme, "bash", '{"command":"ls -la"}', "success");
	const first = settled.render(80);
	assert.strictEqual(settled.render(80), first, "same width → the rows laid out before");
	settled.render(100);
	assert.notStrictEqual(settled.render(80), first, "another width relayouts; the old rows are not kept");
	settled.invalidate();
	const afterInvalidate = settled.render(80);
	assert.notStrictEqual(afterInvalidate, undefined);
	assert.strictEqual(settled.render(80), afterInvalidate);
	const running = ccCall(theme, "bash", '{"command":"ls -la"}', "running", 0);
	const blinkA = running.render(80);
	const blinkB = running.render(80);
	assert.notStrictEqual(blinkA, blinkB, "a running row is never served from a cache");
	assert.notEqual(blinkA[0], ccCall(theme, "bash", '{"command":"ls -la"}', "running", 600).render(80)[0], "…and its dot follows the clock");
	const withTail = ccThenRunCall(theme, settled, "echo hi");
	const t1 = withTail.render(80);
	const t2 = withTail.render(80);
	assert.equal(t1.length, 2);
	assert.strictEqual(t2[0], t1[0], "the call row is the one laid out before");
	assert.strictEqual(t2[1], t1[1], "the then_run row is laid out once per width too");
});

test("absent, blank, or invalid then_run commands preserve the original call", () => {
	const call = ccCall(theme, "write", "a.ts", "success", 0);
	for (const command of [undefined, null, "", " \t", 42, {}]) {
		assert.equal(ccThenRunCall(theme, call, command), call);
	}
});
