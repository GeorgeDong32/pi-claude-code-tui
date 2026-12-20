#!/usr/bin/env node
// Source-level guardrails that AGENTS.md used to carry as prose. Every message
// names the replacement; `pnpm run check` runs this before typecheck.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const walk = (dir) =>
	readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
	});
const sources = [...walk(join(repoRoot, "extensions")), ...walk(join(repoRoot, "test"))];

// A small JS/TS lexer: just enough state to know which characters are comments,
// string/template bodies or regex literals, so the rules only ever see code.
const REGEX_ALLOWED_AFTER = /(return|typeof|case|in|of|instanceof|new|delete|void|do|else|[({[,;:!&|?+=%^~<>])\s*$/;
const lex = (text) => {
	const chars = text.split("");
	const templateOffsets = new Set();
	const stringOffsets = new Set();
	const braces = [];
	let state = "code";
	let i = 0;
	const blank = (len) => {
		for (let k = 0; k < len; k++) if (chars[i + k] !== "\n") chars[i + k] = " ";
	};
	while (i < text.length) {
		const c = text[i];
		const n = text[i + 1];
		if (state === "code") {
			if (c === "/" && n === "/") {
				state = "line";
				blank(2);
				i += 2;
			} else if (c === "/" && n === "*") {
				state = "block";
				blank(2);
				i += 2;
			} else if (c === "'" || c === '"') {
				state = c;
				i++;
			} else if (c === "`") {
				state = "template";
				i++;
			} else if (c === "/" && REGEX_ALLOWED_AFTER.test(text.slice(0, i))) {
				state = "regex";
				i++;
			} else {
				if (c === "{") braces.push("{");
				else if (c === "}" && braces.pop() === "${") state = "template";
				i++;
			}
		} else if (state === "line") {
			if (c === "\n") state = "code";
			else blank(1);
			i++;
		} else if (state === "block") {
			if (c === "*" && n === "/") {
				blank(2);
				state = "code";
				i += 2;
			} else {
				blank(1);
				i++;
			}
		} else if (state === "'" || state === '"') {
			if (c === "\\") {
				stringOffsets.add(i);
				stringOffsets.add(i + 1);
				i += 2;
			} else {
				if (c === state) state = "code";
				else stringOffsets.add(i);
				i++;
			}
		} else if (state === "regex" || state === "regexClass") {
			if (c === "\\") i += 2;
			else {
				if (state === "regex" && c === "[") state = "regexClass";
				else if (state === "regexClass" && c === "]") state = "regex";
				else if (state === "regex" && c === "/") state = "code";
				i++;
			}
		} else {
			// template body
			if (c === "\\") {
				templateOffsets.add(i);
				templateOffsets.add(i + 1);
				i += 2;
			} else if (c === "`") {
				state = "code";
				i++;
			} else if (c === "$" && n === "{") {
				state = "code";
				braces.push("${");
				i += 2;
			} else {
				templateOffsets.add(i);
				i++;
			}
		}
	}
	return {
		code: chars.join(""),
		inTemplate: (offset) => templateOffsets.has(offset),
		inString: (offset) => stringOffsets.has(offset),
	};
};

const rules = [
	{
		id: "tabs",
		scope: () => true,
		check(_file, _text, { code, inTemplate }) {
			const out = [];
			let offset = 0;
			for (const line of code.split("\n")) {
				if (/^ +\S/.test(line) && !inTemplate(offset)) out.push({ offset, message: "indent with tabs" });
				offset += line.length + 1;
			}
			return out;
		},
	},
	{
		id: "no-file-anchors",
		scope: (f) => f.startsWith("extensions"),
		check(_file, _text, { code }) {
			return [...code.matchAll(/import\.meta\.(url|dirname|filename)|__dirname\b/g)].map((m) => ({
				offset: m.index,
				message:
					"no file anchors at runtime: pi loads extensions through jiti and import.meta.url never points at the package — inline the content as a TS string",
			}));
		},
	},
	{
		id: "keytext-home",
		scope: (f) => f.startsWith("extensions") && !f.endsWith("lib/cc-style.ts"),
		check(_file, _text, { code }) {
			return [...code.matchAll(/\bkeyText\(/g)].map((m) => ({
				offset: m.index,
				message:
					'keyText() yields "" without a host session: use expandKeyHint() / thinkingToggleHint() from lib/cc-style.ts, which carry the literal fallback',
			}));
		},
	},
	{
		id: "prefs-writes-home",
		scope: (f) => f.startsWith("extensions") && !f.endsWith("lib/prefs.ts") && !f.endsWith("lib/diag.ts"),
		check(_file, _text, { code }) {
			return [...code.matchAll(/\b(writeFileSync|writeFile|renameSync|rename|appendFileSync|mkdirSync|rmSync|unlinkSync)\(/g)].map(
				(m) => ({
					offset: m.index,
					message:
						"~/.pi/agent/claude-tui.json is a shared file: write it only through savePrefs() in lib/prefs.ts (read-modify-write + atomic replace)",
				}),
			);
		},
	},
	{
		id: "no-console-in-runtime",
		scope: (f) => f.startsWith("extensions"),
		check(_file, _text, { code, inTemplate, inString }) {
			return [...code.matchAll(/\bconsole\.(log|warn|error|info|debug|trace)\(/g)]
				.filter((m) => !inTemplate(m.index) && !inString(m.index))
				.map((m) => ({
					offset: m.index,
					message:
						"never call console.* in runtime extensions (writes to stderr/tty and corrupts fullscreen editor): use diag.warn() / diag.error() from lib/diag.ts",
				}));
		},
	},
	{
		id: "timers-unrefd",
		scope: (f) => f.startsWith("extensions"),
		check(_file, text) {
			const out = [];
			const lines = text.split("\n");
			lines.forEach((line, i) => {
				const m = /\b(setTimeout|setInterval)\(/.exec(line);
				if (!m || /^\s*set(Timeout|Interval)\(.*\)\s*:\s*\w+.*;\s*$/.test(line)) return;
				if (!/\.unref\??\.\(/.test(lines.slice(i, i + 16).join("\n"))) {
					out.push({
						offset: lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0) + m.index,
						message: "unref() every timer so pi can exit; a live handle keeps the process alive",
					});
				}
			});
			return out;
		},
	},
	{
		id: "pi-root-imports",
		scope: () => true,
		check(_file, _text, { code }) {
			return [...code.matchAll(/from\s+"(@earendil-works\/[a-z-]+)\/[^"]+"/g)].map((m) => ({
				offset: m.index,
				message: `import ${m[1]} from its package root only; mirror internal shapes as a XxxLike interface behind a version gate`,
			}));
		},
	},
	{
		id: "entry-stateless",
		scope: (f) => f === "extensions/claude-code-tui.ts",
		check(_file, _text, { code }) {
			return [...code.matchAll(/^(let|var)\s/gm)].map((m) => ({
				offset: m.index,
				message: "the entry holds no module-level mutable state: session-scoped state belongs to ReplicaSession",
			}));
		},
	},
	{
		id: "oracle-property-only",
		scope: (f) => f.endsWith(".oracle.ts"),
		check(_file, _text, { code }) {
			return [...code.matchAll(/(?:\b(?:fc\.assert|fc\.check|fc\.pre|test|it|describe)|\.prop)\(/g)].map((m) => ({
				offset: m.index,
				message: `${m[0]} registers no oracle test: give the law its own oracleProperty({ … }) (stands in for @tanstack/eslint-plugin-oracles, which cannot parse TypeScript 7)`,
			}));
		},
	},
];

let violations = 0;
for (const abs of sources) {
	const rel = relative(repoRoot, abs).replaceAll("\\", "/");
	const text = readFileSync(abs, "utf8");
	const ctx = lex(text);
	for (const rule of rules) {
		if (!rule.scope(rel)) continue;
		for (const v of rule.check(rel, text, ctx)) {
			const line = text.slice(0, v.offset).split("\n").length;
			console.error(`${rel}:${line} [${rule.id}] ${v.message}`);
			violations++;
		}
	}
}
if (violations > 0) {
	console.error(`lint-source: ${violations} violation(s)`);
	process.exit(1);
}
console.log("lint-source: OK");
