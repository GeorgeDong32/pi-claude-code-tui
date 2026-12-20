#!/usr/bin/env node
// Unified gate: two lints + typecheck. `pnpm run check` must be exit-0.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

execFileSync(process.execPath, [join(repoRoot, "scripts", "lint-comments.mjs")], { stdio: "inherit" });
execFileSync(process.execPath, [join(repoRoot, "scripts", "lint-source.mjs")], { stdio: "inherit" });

try {
	execFileSync(process.execPath, [join(repoRoot, "node_modules", "typescript", "bin", "tsc"), "--noEmit"], { stdio: "inherit" });
} catch {
	console.error("check: type errors");
	process.exit(1);
}
console.log("check: lint OK; types OK");
