# AGENTS.md

`@georgedong32/pi-claude-code-tui` — a [pi](https://pi.dev) package that restyles pi's TUI to look like Claude Code: CC-style tool rows, startup header, spinner, configurable statusline, editor and claude-code theme.

**One red line: it is a pure display layer.** Never change any tool's `execute` and never change anything sent to the model. Tool-row takeover only swaps `renderCall` / `renderResult`; execution always delegates to pi's built-in implementation.

中文：[AGENTS.md](AGENTS.md) · Architecture and module details: [docs/ARCHITECTURE.en.md](docs/ARCHITECTURE.en.md)

## Verification and commits

- `pnpm run check` + `pnpm test` + `pnpm run test:oracles` is the floor; CI runs the same. After touching the statusline also run `node scripts/bench-statusline.mjs`; after touching a render hot path or what a lib module keeps resident, run `node --expose-gc scripts/bench-runtime.mjs`.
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

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle
captures the code's design as laws and enforces them against an independent
model. Work oracle first, production second.

**Who owns what.** The laws belong to the people who maintain this
repository: what the code promises, the authority for each promise, and its
limits. Propose a law, but do not adopt or change one without their
approval. The production code that the oracles own is yours. Whenever you
change it, do a good job, not a minimal or lazy one: the fast, small,
elegant version, as an optimizing compiler for the oracle would write it.
Anything that keeps every oracle passing is allowed, so a big refactor is
fine when it makes the code better; the oracle is the review. Keep it in
proportion to the task: improve the code the work touches, and when you see
a larger win elsewhere, offer it instead of turning the task into a long
optimization project.

**How the work goes.**

- **Probe first.** Before you propose anything, call the real code with
  small scripts and show what they print. Every law and every finding comes
  with a probe that can be rerun.
- **Propose the laws, then build only the approved ones.** Each law is a
  "For every …" sentence with where its promise is written: the docs, a
  test, or a maintainer's decision. A question nobody has decided is fine:
  state it as a limit.
- **Red first, like TDD, but the oracle goes red.** A bug becomes a law and
  a history that fail on the unchanged code. Then fix production at once,
  and show the run going green.
- **Never weaken or quarantine an oracle:** no skip, no `test.fails`, no
  loosened expectation, no switch that turns a check off.
- **Build the strongest model the laws need.** Compare every observable
  result they speak about. The model states the rule a user relies on,
  never the code's algorithm, even when the docs describe that algorithm.
  Give each law a calibration: a wrong answer the check must reject.
- **Run the oracles only through the gap check, never Vitest alone.** It
  prints each test file's result first, then each gap as it is judged, and
  ends with one `oracle-gaps: done` line. A run
  can take minutes: start it in the background with output to a log at a
  path of its own (never a fixed path under `/tmp`), and read the new lines
  every few seconds, acting on a failure first. Stop a
  run only by the process ID you recorded, never by name.
- **Green is not done.** A gap is a change to the owned code that no law
  notices. There are no equivalent mutants: never call one equivalent.
  Widen the histories or the check until the oracle sees it, and keep going
  until a bug or a design question turns up.
- **Report classes of bugs:** the rule broken, and the measured share of
  generated inputs that break it. Never call one minor.

**Skills.**

- To explore an area of the code (or the whole repository), find where an
  oracle would help, or propose a new one, read
  `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md` in full
  and follow it.
- Before you create or change an oracle, or change production code that an
  oracle owns, read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`
  in full and follow it.
- Before you review oracle work, read
  `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md` in full.
- Before you act on review findings, read
  `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md` in
  full.
- Lint: not available here (typescript-eslint does not support TypeScript 7 yet).
  `pnpm run check` runs the repository's own lint on oracle files instead
  (`scripts/lint-source.mjs`, rule `oracle-property-only`).
- Typecheck each oracle file after you edit it (Vitest strips types without
  checking them).
- Oracle files: `test/**/*.oracle.ts`. Gap check: `pnpm run gaps`.

<!-- END @tanstack/oracles -->
