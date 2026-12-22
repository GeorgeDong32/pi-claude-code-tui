[package]
name = "pi_claude_code_tui"
edition = "v0.13.3"
version = "0.1.0"

[dependencies]
ael = { path = ".gen/ael" }
packs = { path = ".gen/packs" }

[ael]
# Repository-relative globs excluded from source indexing.
ignore = ["spec/fixtures/**", "vitest.oracle.config.ts"]
