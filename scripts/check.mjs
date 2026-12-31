#!/usr/bin/env node
// Unified gate: two lints + oxlint + typecheck. `pnpm run check` must be exit-0.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const oxlintCli = join(repoRoot, "node_modules", "oxlint", "dist", "cli.js");
const tscCli = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(oxlintCli) || !existsSync(tscCli)) {
	console.error("check: oxlint / typescript not installed; run pnpm install");
	process.exit(1);
}

for (const script of ["lint-comments.mjs", "lint-source.mjs"]) {
	const { status } = spawnSync(process.execPath, [join(repoRoot, "scripts", script)], { stdio: "inherit" });
	if (status !== 0) process.exit(status ?? 1);
}

const oxlint = spawn(process.execPath, [oxlintCli, "--deny-warnings"], { stdio: "inherit" });
const { status: tscStatus } = spawnSync(process.execPath, [tscCli, "--noEmit"], { stdio: "inherit" });
const oxlintStatus = (await new Promise((resolve) => oxlint.on("close", resolve))) ?? 1;

if (tscStatus !== 0 || oxlintStatus !== 0) {
	console.error("check: type errors or oxlint warnings");
	process.exit(1);
}
console.log("check: lint OK; oxlint OK; types OK");
