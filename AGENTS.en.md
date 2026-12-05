# AGENTS.md

`@georgedong32/pi-claude-code-tui` — a [pi](https://pi.dev) package that restyles pi's TUI to look like Claude Code: CC-style tool rows, startup header, spinner, configurable statusline, editor and claude-code theme.

**One red line: it is a pure display layer.** Never change any tool's `execute` and never change anything sent to the model. Tool-row takeover only swaps `renderCall` / `renderResult`; execution always delegates to pi's built-in implementation.

中文：[AGENTS.md](AGENTS.md) · Architecture and module details: [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md)

## Verification and commits

- `pnpm run check` + `pnpm test` is the floor; CI runs the same. After touching the statusline also run `node scripts/bench-statusline.mjs`.
- Commit messages follow Conventional Commits (common scopes: `rows` / `status` / `statusline` / `tui`); a release bumps the `package.json` version and adds a `CHANGELOG.md` entry.
- Docs: [README.md](README.md) (user manual) · [docs/manual-verification.md](docs/manual-verification.md) (manual verification checklist) · [CHANGELOG.md](CHANGELOG.md)

## Code conventions (the parts checks cannot catch)

- The entry only wires; session-scoped state and collaborators belong to `ReplicaSession` (the one construction root). Logic that can be tested off the pi runtime lives in `extensions/lib/` (pure modules, injectable deps). Rendering is pure functions in `cc-status-line.ts`; the only render-path side effects sit in the session's two thin wrappers.
- Never import shapes pi does not export: write an `XxxLike` mirror interface plus a version gate (see `CoreSnapshotLike` in `lib/core-bus.ts`, `PmCapabilityLike` in `lib/host-status.ts`).
- `lib/cc-rows.ts` output is pinned byte for byte by the golden test: changing rendered output means updating the golden and describing the visual difference in the commit message.
- Comments state external constraints only: name the outside system and the behavior it forces (pi's event ordering, pi-tui's APC markers, jiti's second module instance…). Design rationale goes to `docs/ARCHITECTURE.md` §8.

## Constraints that crash pi or regress behavior

1. `render()` / `updateDisplay()` must never throw — render callbacks run in a stack pi cannot catch. Swallow every failure and degrade.
2. No spawning and no full rescans on the render hot path; read caches only (usage via `UsageTracker`, statusline is event-driven + debounced).
3. `ctx` / `ctx.ui.theme` go stale on session replacement or `/reload`: read from the current ctx every frame, or pass a getter; never keep it in a closure.
4. Prototype patches must be idempotent (with jiti `moduleCache: false` the same class may exist as several module instances). Tool rows go through the official `pi.registerToolRenderer`; yielding must return `next()` untouched; the header and the editor are single-occupancy slots — last writer wins.
5. Never assume load order: every probe retries, and all subscriptions go through `lib/core-bus.ts`.
6. Use `visibleWidth` / `truncateToWidth` for width math; hand-rolled ANSI stripping must handle APC sequences.
7. Blink only while the editor is focused; non-forced `requestRender()`.
8. In a notice tap the original call must be the last step, and the tap only rewrites the display string handed to the host; this package's own feedback uses info-level `notify` only. The single exemption and its reason live in docs/ARCHITECTURE.md §8.
9. Never reuse these environment switches: `CC_TUI_TOOL_ROWS`, `PERMISSION_MODES_INHERITED_MODE`, `OVERRIDE_TERM_WIDTH`.
