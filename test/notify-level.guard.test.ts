/** AGENTS.md: this package's own feedback goes out only as info-level `notify`. Every `notify`
 * call in production source must pass no level or the literal "info", except the call sites
 * listed in RELAYS, which forward another extension's notification with its level unchanged
 * and must each still exist. pi 1.10.0 treats a missing level as info (showExtensionNotify). */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");
const sourceRoots = ["extensions", "mirror"];
const isProductionSource = (path: string): boolean => path.endsWith(".ts") && !/\.(test|oracle|d)\.ts$/.test(path);

/** A relay forwards another extension's level verbatim; the key is the file, the value the exact call. */
const RELAYS: Record<string, string> = {
	"extensions/lib/replica-session.ts": `notify(msg, level as "info" | "warning" | "error")`,
	"mirror/cc-subagent-mirror.ts": "notify(message, type)",
};

function productionSources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? productionSources(path) : [path];
	});
}

const flatten = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Top-level arguments of the call whose `(` sits at `open`, or undefined when the parens never close. */
function callArguments(source: string, open: number): string[] | undefined {
	const args: string[] = [];
	let current = "";
	let depth = 0;
	const enclosingDepths: number[] = [];
	let state: "code" | "single" | "double" | "template" | "line" | "block" = "code";
	for (let i = open + 1; i < source.length; i++) {
		const char = source[i]!;
		const next = source[i + 1];
		if (state === "line") {
			if (char === "\n") state = "code";
			continue;
		}
		if (state === "block") {
			if (char === "*" && next === "/") {
				state = "code";
				i++;
			}
			continue;
		}
		if (state === "single" || state === "double") {
			current += char;
			if (char === "\\") current += source[++i] ?? "";
			else if ((state === "single" && char === "'") || (state === "double" && char === '"')) state = "code";
			continue;
		}
		if (state === "template") {
			current += char;
			if (char === "\\") current += source[++i] ?? "";
			else if (char === "`") {
				state = "code";
				depth = enclosingDepths.pop()!;
			} else if (char === "$" && next === "{") {
				current += next!;
				i++;
				enclosingDepths.push(depth);
				depth = 0;
				state = "code";
			}
			continue;
		}
		if (char === "/" && next === "/") {
			state = "line";
			i++;
			continue;
		}
		if (char === "/" && next === "*") {
			state = "block";
			i++;
			continue;
		}
		if (char === ")" && depth === 0) {
			args.push(current.trim());
			return args.length === 1 && args[0] === "" ? [] : args;
		}
		if (char === "," && depth === 0) {
			args.push(current.trim());
			current = "";
			continue;
		}
		current += char;
		if (char === "'") state = "single";
		else if (char === '"') state = "double";
		else if (char === "`") state = "template";
		else if (char === "(" || char === "[" || char === "{") depth++;
		else if (char === ")" || char === "]") depth--;
		else if (char === "}") {
			if (depth === 0) state = "template";
			else depth--;
		}
	}
	return undefined;
}

/** `x.notify(…)` is a call; a bare `notify(message: string, …): void` is a member signature. */
const isCall = (source: string, at: number): boolean => source[at - 1] === "." && !/^\s*\w+\??\s*:/.test(source.slice(at + "notify(".length));

interface NotifyCall {
	file: string;
	line: number;
	level: string | undefined;
	call: string;
}

function notifyCalls(path: string): NotifyCall[] {
	const source = readFileSync(path, "utf8");
	const calls: NotifyCall[] = [];
	for (const match of source.matchAll(/\bnotify\(/g)) {
		if (!isCall(source, match.index!)) continue;
		const args = callArguments(source, match.index! + "notify".length);
		const call = `notify(${(args ?? []).join(", ")})`;
		calls.push({
			file: relative(repoRoot, path).replaceAll("\\", "/"),
			line: source.slice(0, match.index).split("\n").length,
			level: args?.[1] === "" ? undefined : args?.[1],
			call,
		});
	}
	return calls;
}

test("callArguments: strings, templates, nesting and comments never split an argument", () => {
	assert.deepEqual(callArguments(`(a, "b, c", \`d\${e(1, 2)}f\`, g(h(i)), /* ( */ j)`, 0), ["a", '"b, c"', "`d${e(1, 2)}f`", "g(h(i))", "j"]);
	assert.deepEqual(callArguments("()", 0), []);
	assert.equal(callArguments("(a, (b", 0), undefined);
});

test("pi's notify signature: an omitted level is allowed and the levels are exactly info / warning / error", () => {
	const types = readFileSync(join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core", "extensions", "types.d.ts"), "utf8");
	assert.match(types, /notify\(message: string, type\?: "info" \| "warning" \| "error"\): void;/);
});

test("every notify in production source is info-level (no level or the literal \"info\")", () => {
	const calls = sourceRoots.flatMap((root) => productionSources(join(repoRoot, root)).filter(isProductionSource).flatMap(notifyCalls));
	assert.ok(calls.length >= 20, `the scan found the call sites (${calls.length})`);

	const violations: string[] = [];
	const seenRelays = new Map<string, number>();
	for (const call of calls) {
		const level = call.level;
		if (level === undefined || level === '"info"' || level === "'info'") continue;
		const relay = RELAYS[call.file];
		if (relay !== undefined && flatten(relay) === flatten(call.call)) {
			seenRelays.set(call.file, (seenRelays.get(call.file) ?? 0) + 1);
			continue;
		}
		violations.push(`${call.file}:${call.line} ${call.call}`);
	}
	assert.deepEqual(violations, [], "non-info notify calls (add a RELAYS entry only for a pass-through of another extension's level)");
	assert.deepEqual(
		Object.keys(RELAYS).filter((file) => seenRelays.get(file) !== 1),
		[],
		"every RELAYS entry matches exactly one call site; drop or update a stale entry",
	);
});
