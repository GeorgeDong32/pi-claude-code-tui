# AGENTS.md

`@georgedong32/pi-claude-code-tui` — a [pi](https://pi.dev) package that restyles pi's TUI to look like Claude Code: CC-style tool rows, startup header, spinner, configurable statusline, editor and claude-code theme.

**One red line: it is a pure display layer.** Never change any tool's `execute` and never change anything sent to the model. Tool-row takeover only swaps `renderCall` / `renderResult`; execution always delegates to pi's built-in implementation.

中文：[AGENTS.md](AGENTS.md) · Architecture and module details: [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md)

## Verification

```bash
pnpm test                                   # node --test; TS runs directly, no build
pnpm typecheck                              # tsc --noEmit
pnpm run check                             # comment-hygiene lint + types (run before every commit)
node scripts/bench-statusline.mjs           # run after touching statusline
```

No build step, no lint. Development uses pnpm (`packageManager` pins 10.x; do not switch to 12). `test` + `typecheck` both green is the bar for every commit.

## Code conventions

- The entry `extensions/claude-code-tui.ts` only wires: it constructs the one `ReplicaSession` (the construction root — the core-bus client, footer channel, notice center and schema cache are built by the session itself) and registers with pi (commands / one-line event forwarders / renderers); the entry holds no session-scoped state. Anything testable without the pi runtime lives in `extensions/lib/`, pure modules with injectable deps (theme duck typing, injected RNG/path/clock).
- Rendering is pure: `renderStatusRow` / `renderFooterRows` in `cc-status-line.ts` take a `StatusFrame`; volatile host state is read once per frame through `readHostState()` in `host-status.ts`; the only render-path side effects live in the session's two thin wrappers (dockTui capture, one `coreBus.retry()` per render, width-change refresh). Style constants come only from `cc-style.ts`, formatting only from `format.ts` (four token/cost rules, each pinned to an external contract, not merged).
- TypeScript ESM runs directly (pi loads it with jiti), so relative imports **must carry the `.ts` extension**. Indent with tabs.
- Do not import types pi does not export; follow the house pattern of `XxxLike` mirror interfaces plus a version gate (see `CoreSnapshotLike` in `lib/core-bus.ts`, `PmCapabilityLike` in `lib/host-status.ts`).
- The output of `lib/cc-rows.ts` is pinned byte-for-byte by golden tests: changing rendered output means updating the goldens and stating the visual difference in the commit message.
- There is no file anchor at runtime (`import.meta.url` does not point at the install dir): anything that needs file contents is inlined as a TS string. The default statusline script is byte-identical to `scripts/statusline-default.sh` (tested).
- devDependencies pin the current pi version; peerDependency is `>=1.0.1`.
- **Comments state external constraints only**: name the outside system and the behavior it forces (pi's event ordering, pi-tui's APC markers, jiti's second module instance, git/Node edge cases…). No file headers, no spec/date archaeology, no restatement of the code, no rationale for this package's own design — invariants live in `docs/ARCHITECTURE.md` §8. `pnpm run check` enforces it.

## Constraints that crash pi or regress behavior

1. `render()` / `updateDisplay()` must never throw — render callbacks run in a stack pi cannot catch. Swallow every failure and degrade.
2. No spawning and no full rescans on the render hot path; read caches only (usage via `UsageTracker`, statusline is event-driven + debounced).
3. `ctx` / `ctx.ui.theme` go stale on session replacement or `/reload`: read from the current ctx every frame, or pass a getter; never keep it in a closure.
4. Prototype patches must be idempotent (marker against double patching; with jiti `moduleCache: false` the same class may exist as several module instances). Tool rows go through the official `pi.registerToolRenderer`; yielding must return `next()` untouched. Header and editor are single slots — last writer wins.
5. Never assume load order: every probe retries, and all subscriptions go through `lib/core-bus.ts`; the client is constructed and owned by `ReplicaSession`; `readHostState()` stays a pure read and never subscribes.
6. `keyText()` returns `""` without a host; expand hints need a literal fallback.
7. `~/.pi/agent/claude-tui.json` is a shared file: write only through `savePrefs()` (read-modify-write + atomic replace).
8. Use `visibleWidth` / `truncateToWidth` for width math; hand-rolled ANSI stripping must handle APC sequences.
9. `unref()` every timer; blink only while the editor is focused; non-forced `requestRender()`.
10. In a notice tap the original call must be the last step, and the tap only rewrites the display string handed to the host; this package's own feedback uses info-level `notify` only. The single exemption and its reason are in docs/ARCHITECTURE.en.md §8.
11. Never reuse these environment switches: `CC_TUI_TOOL_ROWS`, `PERMISSION_MODES_INHERITED_MODE`, `OVERRIDE_TERM_WIDTH`.

## Commits and docs

- Commit messages follow Conventional Commits (common scopes: `rows` / `status` / `statusline` / `tui`); a release bumps the `package.json` version and adds a `CHANGELOG.md` entry.
- Docs: [README.md](README.md) (user manual) · [docs/manual-verification.md](docs/manual-verification.md) (manual verification checklist) · [CHANGELOG.md](CHANGELOG.md)
- `src/` is an empty leftover directory — do not put code there.
