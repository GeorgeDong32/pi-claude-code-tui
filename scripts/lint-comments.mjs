#!/usr/bin/env node
// Comment-hygiene lint (no-comments policy): bans suppressions, section
// banners, date-stamped archaeology, sermon markers and commented-out code
// in comments. Zero dependencies; runs as part of `pnpm run check`.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SCANDIRS = ["extensions", "scripts"];
const SKIP_PATH = [/\.test\.ts$/, /\/tests?\//, /\/test\//, /\/node_modules\//, /\/spec\//, /\/docs\//];

// Entries: { file, includes } — a comment containing `includes` (substring,
// whitespace-normalized) in that file is exempt. Every entry is a date stamp
// inside a REVIEW-kept external claim or a kept invariant doc.
const ALLOW = [
{ file: "extensions/claude-code-tui.ts", includes: "2026-10-03" },
	{ file: "extensions/claude-code-tui.ts", includes: "2026-10-13" },
	{ file: "extensions/claude-code-tui.ts", includes: "2026-10-22" },
	{ file: "extensions/claude-code-tui.ts", includes: "2026-11-03" },
	{ file: "extensions/lib/cc-api-error-row.ts", includes: "2026-10-13" },
	{ file: "extensions/lib/cc-rows.ts", includes: "2026-10-02" },
	{ file: "extensions/lib/cc-rows.ts", includes: "2026-10-06" },
	{ file: "extensions/lib/cc-rows.ts", includes: "2026-10-07" },
	{ file: "extensions/lib/cc-skill-order.ts", includes: "2026-10-22" },
	{ file: "extensions/lib/cc-status-line.ts", includes: "2026-10-13" },
	{ file: "extensions/lib/cc-subagent-rows.ts", includes: "2026-10-05" },
	{ file: "extensions/lib/prefs.ts", includes: "2026-10-13" },
	{ file: "extensions/lib/replica-session.ts", includes: "2026-10-13" },
	{ file: "extensions/lib/replica-session.ts", includes: "2026-11-03" },
	{ file: "extensions/lib/subagent-presentation.ts", includes: "2026-10-05" },
	{ file: "extensions/lib/takeover-rules.ts", includes: "2026-11-03" },
];

const RULES = [
	{ name: "suppression", re: /@ts-ignore|@ts-expect-error|eslint-disable|biome-ignore/ },
	{ name: "banner", re: /^[─\s-]*\/\/\s*[─-]+\s*$|^\/\/\s*[─-]{3,}.*[─-]{3,}\s*$|^\s*#\s*[-=]{4,}\s*$|^#\s*[-=]{3,}.*[-=]{3,}\s*$/ },
	{ name: "date-archaeology", re: /\b(19|20)\d{2}-\d{2}-\d{2}\b/ },
	{ name: "sermon-marker", re: /\b(IMPORTANT|do not remove|do NOT remove|DO NOT REMOVE)\b/ },
	{ name: "commented-out-code", re: /^\s*(const |let |var |return |import |export |function |class |await |console\.)/ },
];

// Naive lexer: yields comment lines, skipping string/template literals.
// Shell files (.sh) use # comments instead.
function* commentLines(src, shell) {
	if (shell) {
		let line = 1;
		for (const l of src.split("\n")) {
			const t = l.trim();
			if (t.startsWith("#")) yield { line, text: t };
			line++;
		}
		return;
	}
	let i = 0;
	let line = 1;
	const n = src.length;
	while (i < n) {
		const c = src[i];
		if (c === "\n") { line++; i++; continue; }
		if (c === '"' || c === "'" || c === "`") {
			const quote = c;
			i++;
			while (i < n) {
				if (src[i] === "\\") { i += 2; continue; }
				if (src[i] === "\n") { line++; if (quote !== "`") { i++; break; } }
				if (src[i] === quote) { i++; break; }
				i++;
			}
			continue;
		}
		if (c === "/" && src[i + 1] === "/") {
			let text = "";
			while (i < n && src[i] !== "\n") { text += src[i]; i++; }
			yield { line, text: text.trim() };
			continue;
		}
		if (c === "/" && src[i + 1] === "*") {
			i += 2;
			let text = "";
			while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
				if (src[i] === "\n") { line++; text += " "; } else text += src[i];
				i++;
			}
			i += 2;
			yield { line, text: `/*${text.trim()}`.trim() };
			continue;
		}
		i++;
	}
}

function* walk(dir) {
	for (const entry of readdirSync(dir)) {
		const abs = join(dir, entry);
		const st = statSync(abs, { throwIfNoEntry: false });
		if (!st) continue;
		if (st.isDirectory()) yield* walk(abs);
		else if (/\.(ts|mjs|sh)$/.test(entry)) yield abs;
	}
}

const violations = [];
const files = [];
for (const dir of SCANDIRS) {
	files.push(...walk(join(ROOT, dir)));
}

for (const abs of files) {
	const rel = relative(ROOT, abs);
	if (SKIP_PATH.some((re) => re.test(rel))) continue;
	const shell = rel.endsWith(".sh");
	const src = readFileSync(abs, "utf8");
	for (const c of commentLines(src, shell)) {
		const norm = c.text.replace(/\s+/g, " ");
		if (ALLOW.some((a) => a.file === rel && norm.includes(a.includes))) continue;
		for (const rule of RULES) {
			if (rule.re.test(c.text) || rule.re.test(norm)) {
				violations.push(`${rel}:${c.line} [${rule.name}] ${norm.slice(0, 100)}`);
				break;
			}
		}
	}
}

if (violations.length > 0) {
	console.error(`lint-comments: ${violations.length} violation(s)`);
	for (const v of violations) console.error(`  ${v}`);
	process.exit(1);
}
console.log(`lint-comments: OK (${files.length} files scanned)`);
