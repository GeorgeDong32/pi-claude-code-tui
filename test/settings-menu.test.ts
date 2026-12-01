/** Settings-menu model tests: bare /claude-tui picker items are pure state → label/action. */
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

import {
	noticeModeMenuItems,
	rootMenuItems,
	statuslineMenuItems,
	toolRowsMenuItems,
	type CcTuiMenuState,
	openSettingsMenu,
	snapshotMenuState,
} from "../extensions/lib/settings-menu.ts";

const base: CcTuiMenuState = {
	replicaOn: true,
	toolRows: "auto",
	nativeFooter: false,
	statuslineOn: true,
	statuslineBadge: true,
	statuslineCommand: "",
	noticeMode: "compact",
};

test("rootMenuItems reflects current state in labels", () => {
	const items = rootMenuItems(base);
	const labels = items.map((i) => i.label);
	assert.deepEqual(labels, [
		"CC replica: on",
		"Tool rows: auto",
		"Native footer: off",
		"Statusline: on · badge on",
		"Notices mode: compact",
		"Reroll spinner verb",
	]);
	// Labels must stay unique — the entry maps the selected string back to an action.
	assert.equal(new Set(labels).size, labels.length);
	assert.deepEqual(
		items.map((i) => i.action),
		["toggle-replica", "pick-tool-rows", "toggle-footer", "pick-statusline", "pick-notice-mode", "reroll-verb"],
	);
});

test("rootMenuItems tracks flipped state", () => {
	const items = rootMenuItems({ ...base, replicaOn: false, nativeFooter: true, noticeMode: "quiet" });
	assert.equal(items[0]!.label, "CC replica: off");
	assert.equal(items[2]!.label, "Native footer: on");
	assert.equal(items[4]!.label, "Notices mode: quiet");
});

test("toolRowsMenuItems marks the current value", () => {
	const items = toolRowsMenuItems("auto");
	assert.deepEqual(
		items.map((i) => [i.label, i.arg]),
		[
			["on", "on"],
			["off", "off"],
			["auto (current)", "auto"],
		],
	);
});

test("statuslineMenuItems synthesizes setter args from current state", () => {
	const on = statuslineMenuItems({ statuslineOn: true, statuslineBadge: false, statuslineCommand: "x.sh" });
	assert.equal(on[0]!.arg, "off");
	assert.equal(on[1]!.arg, "badge on");
	assert.equal(on[2]!.arg, "set-input");

	const off = statuslineMenuItems({ statuslineOn: false, statuslineBadge: true, statuslineCommand: "" });
	assert.equal(off[0]!.arg, "on");
	assert.equal(off[1]!.arg, "badge off");
	assert.match(off[2]!.label, /bundled default/); // empty command annotated
});

test("noticeModeMenuItems covers all three modes and marks current", () => {
	const items = noticeModeMenuItems("off");
	assert.deepEqual(items.map((i) => i.arg), ["compact", "quiet", "off"]);
	assert.equal(items[2]!.label, "off (current)");
});

test("settings flow: picks drive the host; Esc closes; toggle reports through the host", async () => {
	const calls: string[] = [];
	let enabled = true;
	const host = {
		isEnabled: () => enabled,
		footerMode: () => false,
		noticeMode: () => "compact" as const,
		setFooterModeFromCommand: (args: string) => {
			calls.push(`footer:${args}`);
			return { native: true };
		},
		setToolRows: (args: string) => {
			calls.push(`rows:${args}`);
			return "rows ok";
		},
		setStatusline: (args: string) => {
			calls.push(`sl:${args}`);
			return "sl ok";
		},
		setNoticeMode: (mode: string) => calls.push(`notice:${mode}`),
		rerollVerb: () => "Baking",
		toggleFromCommand: () => {
			enabled = !enabled;
			calls.push("toggle");
			return "toggled";
		},
	};
	const notified: string[] = [];
	const answers = ["Native footer: off", undefined];
	const ctx = {
		ui: {
			select: async () => answers.shift(),
			input: async () => undefined,
			notify: (m: string) => notified.push(m),
		},
	};
	await openSettingsMenu(ctx as never, host as never, join(tmpdir(), "no-such-prefs.json"));
	assert.deepEqual(calls, ["footer:"]);
	assert.deepEqual(notified, ["Native footer on — CC status widget hidden"]);
	assert.equal(snapshotMenuState(host as never, join(tmpdir(), "no-such-prefs.json")).replicaOn, true);
});
