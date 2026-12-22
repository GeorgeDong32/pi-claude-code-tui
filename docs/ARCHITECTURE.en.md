# ARCHITECTURE — pi-claude-code-tui

Internal architecture: module layout, lifecycle, rendering takeover, the statusline child-process protocol, preference persistence, and the integration points with pi and other extensions. For contributors changing code; the user manual is [README](../README.md), the working conventions are [AGENTS.md](../AGENTS.md).

> 中文版：[ARCHITECTURE.md](ARCHITECTURE.md)

## 1. Overview

This package is a pi extension + theme; all code runs inside pi's TUI process and **only changes the display layer**: rendering goes through pi's public extension API (tool rows through the official `pi.registerToolRenderer` channel, `ctx.ui.setHeader/setEditorComponent/setWidget`, `registerMarkdownTransformer`) plus a few prototype patches. No tool's `execute` and nothing sent to the model is ever touched.

```
package.json ("pi": { extensions, themes })
        │ jiti (data: URLs, moduleCache: false)
        ▼
extensions/claude-code-tui.ts   ← entry factory: constructs ReplicaSession + pi registration
        │
        ▼
extensions/lib/*                ← pure modules: renderers, protocol, IO, utilities
themes/claude-code.json         ← theme (pi theme system)
```

## 2. Module map

| Module | Responsibility |
|---|---|
| `extensions/claude-code-tui.ts` | Entry. Constructs the one `ReplicaSession` (the construction root: the core-bus client, footer channel, notice center and schema cache are built by the session itself) and registers commands / one-line event forwarders / renderers / the tool-row resolver. Only what is bound to pi classes and must exist at load time stays here: the patch set, notice taps, the subagent bridge, the obs adapter's appendEntry closure, the fatal-exit stderr dump (once per process). |
| `lib/replica-session.ts` | Lifecycle controller: enable / disable / shutdown ordering (one slot per step, full rollback on any throw), generation, event handlers, command-driven state, `collectFrame()`. All render-path side effects live in two thin wrappers: dockTui capture, one `coreBus.retry()` per render, width-change statusline refresh, last-good fallback. |
| `lib/host-status.ts` | The one read model for volatile host state: `readHostState({ pi, tracker, hostContextWindow, coreFooter })` → `{ effort, usage, usageCore, pm, bgShells, coreFooter }`. Every guard and fallback lives here (pm env fallback on every tier; a true 0 in usage is data; `usageCore` keeps the raw reference for identity checks). Pure read, never subscribes (tested). |
| `lib/core-bus.ts` | Client for pi-claude-code-core and the three-channel subscription (notification tail queue / observation sites / display.footer). Load order cannot be assumed, so every probe retries; this file is the reference for the `XxxLike` mirror + version-gate convention. |
| `lib/status-snapshot.ts` | `UsageTracker`: samples the session usage snapshot on pi events, read from cache per frame. |
| `lib/cc-status-line.ts` | Pure rendering of the cc-status and cc-footer rows from a `StatusFrame`: right group (model·effort │ Ctx p% │ cost), left/right join, footer composition, PM mode label, effort badge. |
| `lib/cc-rows.ts` | Tool-row rendering (pinned byte for byte by the golden) and `createCcToolResolver`, the resolver assembly pi evaluates per component. |
| `lib/external-dock.ts` | The external dock: the contract by which another extension (the subagent mirror) draws this session's status and footer rows. One `{ version: 1, instance, renderStatus?, renderFooter? }` under `globalThis[Symbol.for("pi-cc-tui.external-dock.v1")]`; the session checks the version and nothing else, `readExternalDock` hands back the two renderers, `clearExternalDock` withdraws only while the published dock is still the same one. Owned by `test/external-dock.oracle.ts`. |
| `mirror/cc-subagent-mirror.ts` | Entry of the subagent mirror, wiring only; outside `extensions/`, so ordinary sessions never load it. An Inspect plugin starts a second pi with `pi --offline --no-mcp -ne -e <this package's entry> -e <this file> --no-session`. The extension factory publishes the external dock at once (before any session_start), so the status row and the keys row are drawn through this package's two slots; it tails the child's `session.jsonl` and feeds it to `appendEntry`. |
| `lib/cc-mirror-transcript.ts` | Pure reduction of the child's session entries into display events: prompt / text / thinking / tool rows, results merged by `toolCallId`; a turn runs from the user message that started it to the reply that ended it (`stopReason` stop, length, error or aborted) and, when it took a second or more, gets the main session's completion line; it also keeps the model, the thinking level, the latest context and the running cost. A steer this mirror sent comes back wrapped by pi-subagents and is not shown twice. |
| `lib/cc-mirror-tail.ts` | Follows a `session.jsonl` another process appends to: incremental byte-offset reads, a torn line waits for its rest, a replaced or truncated file is reported as `rewritten`. |
| `lib/cc-mirror-session.ts` | The mirror's state machine, dependencies injected so it runs without pi: `pump` (tail → entries / usage / tool rows to redraw), `submit` (Enter = steer, option+enter = follow_up, `/stop`; says why when there is no permission, the run ended or the control channel is missing), `guardSubmit` (every other slash command refused at the key level), `dock()` (everything the two rows draw: queued / running / idle / terminal / unavailable, the turn's clock, unread steers, whether steer or stop is allowed), `parseMirrorStatus`. |
| `lib/cc-mirror-rows.ts` | Pure rendering of the mirror's two rows: the status row has the main session's spinner, completion line or run outcome on the left and the child's `model·thinking│Ctx p%│cost` on the right (through `buildStatusRightGroup`); the keys row; thinking rows; the Markdown theme derivation. Prompts and text reuse `userMessageBar` / `assistantWhiteText`, tool rows reuse `ccCall` / `ccResult`. |
| `lib/takeover-rules.ts` | The takeover decision matrix: pure, exhaustively table-tested. |
| `lib/tool-summary.ts` | Schema-driven tool-argument summary (the args text of call rows). |
| `lib/cc-style.ts` | The CC style sheet and key hints with literal fallbacks; `keyText` is called only here. |
| `lib/format.ts` | Pure value formatting; four token/cost compaction rules, each pinned to a different external contract, not merged. `formatCwd` shortens the home directory only at a path boundary (equal to it, or followed by a separator); Windows paths compare case-insensitively with either separator, and a POSIX `HOME` exported by Git Bash that cannot match a Windows cwd falls back to `os.homedir()`. |
| `lib/statusline.ts` | Protocol end of the CC-compatible statusline: stdin JSON synthesis, badge math, the one-shot child-process runner. `StatuslineSource` is the seam with two adapters: `StatuslineRunner` (spawns a custom command) and `statusline-inprocess.ts` (zero-fork default command; internal seams: `statusline-renderer.ts`, byte-aligned with the bash script, and `git-segment-provider.ts`). |
| `lib/pi-proto-adapter.ts` | The shared machinery for prototype patches and notice taps: idempotence markers, degrade replay, the original call last. |
| `lib/pi-startup-header.ts` | The startup header `PiStartupHeader`: model, effort, cwd and tips laid out in centered columns, layout cached per width; command names are read from the current ctx while rendering (a captured ctx goes stale after session replace / reload). |
| `lib/claude-tui-editor.ts` | The CC-style editor `CodexStyleEditor`: rounded borders and a theme-accent cursor (an APC fake-cursor marker wraps pi's own cursor); input is handed back to pi untouched. |
| `lib/cc-markdown.ts` | White assistant body text and the gray user-message bar; rendering only, messages unchanged; reused by the mirror entry. |
| `lib/cc-api-error-row.ts` | The API error row: `classifyTerminal` tells retryable from terminal and the pi error component is repainted CC-style (patch / restore paired). |
| `lib/cc-compaction-row.ts` | The compaction summary row: repaints pi's compaction summary component and silences the native compaction indicator (the class is not exported, so the live instance is found in the TUI tree). |
| `lib/cc-skill-row.ts` | The skill invocation row: one `⏺ Skill(name)` line; expansion stays native (ctrl+o). |
| `lib/cc-skill-order.ts` | The skill-block ordering patch: moves a skill invocation block appended after the user message into the `[skill row, args bubble]` order, synthesizing a bubble when there are no args. |
| `lib/bg-task-row.ts` | The background-task row: core's published bg-shell registry as one pill row above the footer; a missing or malformed registry fails open to zero tasks. |
| `lib/cc-notices.ts` | The notice center: the notice tap collects pi's notify calls and, per compact / quiet / off mode, decides the notice chip and the `/notice` full-text viewer; each record's viewed / altered flags drive the unread chip; the fatal-exit dump is the one stderr exemption. |
| `lib/subagent-presentation.ts` | The registration handshake with pi-subagents, `SubagentPresentationBridge` (probe → ready → register / withdraw, protocol major 1), plus the data model of the fleet and async frames. |
| `lib/cc-subagent-rows.ts` | Subagent rows: `drawCcFleetFrame` (the roster: agent · model · thinking · label) and `drawCcAsyncFrame` (one async task); identity colors are hashed from the agent name. |
| `lib/run-state.ts` | The run-indicator state machine `RunStateMachine`: idle / running, the compaction flag and the tick timer; a run shorter than one second leaves no completion line. Dependency-injected, testable without pi. |
| `lib/spinner-verbs.ts` | The spinner verb table (byte-aligned with CC's spinnerVerbs.ts) and the completion-line verbs; `/claude-verb` rerolls. |
| `lib/spinner-shimmer.ts` | The spinner's shimmer constants (`SHIMMER_*`, `SPINNER_TICK_MS`) and `shimmerSegments` / `glimmerIndexAt`: the glimmer position from elapsed time, and the text split into plain and shimmering segments by width. |
| `lib/prefs.ts` | Read-modify-write of `~/.pi/agent/claude-tui.json`: a per-process temp file renamed into place, malformed input and a BOM tolerated, a failed write silently dropped. |
| `lib/settings-menu.ts` | The menu structure of the `/claude-tui` settings panel (replica / tool rows / footer / statusline / notices / verb); the host is `ReplicaSession`, the entry only forwards ctx. |
| `lib/statusline-inprocess.ts` | The in-process `StatuslineSource` (`InProcessStatusline`): the default path, no spawn, renders synchronously and caches the line; `onUpdate` when the git segment changes. |
| `lib/statusline-renderer.ts` | The pure statusline renderer `renderDefaultStatusline`: byte-identical to the bash script on the same input; segments that do not fit drop right-to-left, whole. |
| `lib/statusline-default-script.ts` | The bundled bash+jq reference script source (inline on purpose rather than resolved from the package directory), used by the parity tests and the `forceScript` path. |
| `lib/git-segment-provider.ts` | The git-segment provider: branch from `.git/HEAD` (a worktree's `.git` file pointer and `commondir` are both resolved), dirty count from at most one `git status --porcelain` per 10 s, `fs.watchFile` on HEAD / index / refs. |
| `lib/obs-savings.ts` | The Observation Pack adapter: `createObsAdapter` collects `ObsSavingsSite` values and publishes them on the core bus's obs-savings channel; the bottom bar shows the savings. |
| `lib/diag.ts` | The diagnostic sink: `diag.warn` / `diag.error` append to `<agent dir>/logs/pi-claude-code-tui.log` (one line per entry, newlines escaped, rotated to `.log.1` at 2 MiB, never throws, never writes stdio). `console.*` is forbidden in runtime code (lint `no-console-in-runtime`). |

Dependency direction: entry → lib, one-way; libs reuse pure functions only, acyclic. Libs never import pi runtime state — only pi-tui pure functions and a few pi-coding-agent exports (`keyText`, `renderDiff`, the component classes being patched).

## 3. Lifecycle

- **Load time** does only what is bound to pi classes and must precede any session (see the entry row). Everything else happens in the `session_start` enable: `ctx` / `ctx.ui.theme` go stale on session replacement or `/reload` and must not be captured at load for later use.
- **Enable order** is owned by `ReplicaSession`'s setup: core-bus presence → model info → tool-row decision → bridge → patches → header → editor → footer mode → working → thinking tip → statusline. Release / disable / shutdown are symmetric (disable removes every slot, shutdown only the slots that die with ctx).
- **Retry points**: core-bus attach / retry at session_start, cc-status render and cc-footer render; the pi-subagents presentation seam is probed at session_start.
- **Commands**: `/claude-tui` (header / editor / animation / status rows; tool rows are separate), `/claude-tools`, `/claude-footer`, `/claude-statusline`, each persisted.

## 4. Rendering takeover

### 4.1 Tool rows

Through the official `pi.registerToolRenderer` (pi ≥ 1.0.1): pi calls the resolver every time it builds a `ToolExecutionComponent`; the resolver merges slot by slot according to `takeover-rules` — taken-over slots become CC renderers, yielding slots return `next()`'s value untouched. Only renderers change; execution and parameters are never touched. One resolver call corresponds to one component construction (pi caches nothing), so the memo lives in that closure. The fold caps at 3 physical lines. Result text comes only from `textOfResult`: all text blocks are joined and CRLF is normalized to LF once, there — Windows programs (Python, PowerShell, cmd) end lines with CRLF, and one trailing `\r` makes the terminal overwrite the whole line from column 0; the line count, truncation, folding and the obs_recall view all read that one normalized text.

Boundaries: `BUILTIN_SEVEN` excludes powershell (the 8th key of pi's built-in renderer table, kept stock). Tool ownership is probed at `session_start` from `pi.getAllTools()` source metadata, because the resolver's `next()` cannot tell a built-in renderer from one another extension registered — an extension that registers tools later (SoL-Pi) is invisible, so run `/claude-tools on` when using both. On pi < 1.0.1 the extension still loads, tool rows stay stock and a `console.warn` explains why (git installs do not enforce peerDependencies). The switch affects only rows that appear afterwards; rendered rows are not rewritten.

### 4.2 Other rendering patches

- **Compaction row**: `CompactionSummaryMessageComponent.prototype.updateDisplay` is patched into one `⏺ Context compacted from N tokens` line with the summary in the `⎿` slot; the Box background and padding are stripped so the line sits flat in the transcript.
- **Native compaction indicator silenced**: the class is not exported, so the TUI component tree is searched for `CompactionStatusIndicator` instances and their `render` is overridden to zero lines (instance-level; pi cleans up itself when compaction ends).
- **User message bar**: the `UserMessageComponent.prototype.rebuild` patch zeroes the child `paddingY`; the markdown transformer renders user messages as a `❯ ` prefix + full-width rgb(55,55,55) bar (NBSP padding), forces assistant plain-text lines white and leaves markdown structure lines in theme colors.

## 5. Statusline child-process protocol

Modeled on Claude Code's statusline contract: the extension synthesizes **CC-shaped JSON** (`model` / `workspace` / `context_window`, plus the extension fields `pi.cost_usd`, `pi.effort`), pipes it to the user command's stdin and renders stdout (ANSI included) line by line under the input box; script rows on top, mode/hints rows below (one `cc-footer` widget, so the order is structural). An existing `~/.claude/statusline-command.sh` works unchanged.

The command runs in the shell pi resolves for its own shell tool (`getShellConfig(shellPath)`: `shellPath` from settings.json, otherwise the platform default bash; on Windows the WSL launcher under `WindowsApps` is avoided), read by the session from ctx settings at `enable` and `/claude-statusline` and handed to the runner. The runner's stdin is always the script's JSON input, so a shell to which pi passes the command on stdin (the WSL launcher) gets it as a `-c` argument instead, and a Windows bash that takes the command from an environment variable (Cygwin truncates long arguments) gets `PI_BASH_COMMAND` as usual. No resolvable shell counts as a spawn failure; nothing throws.

The runner's scheduling discipline keeps the render path from ever spawning: event-driven (`message_end` / model switch / compaction / width change / config change), debounced bursts, in-flight coalescing, timeout and output caps, consecutive failures degrade to one gray line and self-heal on the next success; when a script exits early and closes the pipe, the asynchronous `EPIPE` / `ERR_STREAM_DESTROYED` on the stdin write is swallowed silently (the exit event still settles the run) while any other stdin error goes to `diag.warn`; `OVERRIDE_TERM_WIDTH` is injected into the child env so the script drops segments right-to-left. The numbers live in `statusline.ts` and its tests. The default command is zero-fork: `statusline-inprocess.ts` renders with a JS renderer that is byte-aligned with the bash script.

`/claude-footer on` hides the whole CC status widget and restores pi's native footer (keeping footers from MCP adapters and other extensions).

## 6. Preference persistence

All switches live in `~/.pi/agent/claude-tui.json` (the path honors `PI_CODING_AGENT_DIR`) and are written only through `savePrefs`: read → expand → merge → write tmp → rename; an `undefined` value deletes the key (how `/claude-tools auto` returns to automatic). `CC_TUI_TOOL_ROWS=0` is the environment-level force-off (ignores prefs).

The rename only guarantees that every reader sees a complete document, not that the merge holds: when several pi processes save at once, the later renamer writes from a base that never saw the other's key. So `savePrefs` holds `claude-tui.json.lock` in the same directory for the whole critical section (`wx` creates it atomically on Windows and POSIX alike); a waiter backs off 5–25 ms per attempt and, if it cannot get the lock within 2 s, still writes — only without merge safety. A lock left by a holder that crashed is reclaimed by age (> 10 s): renamed to a unique name first and deleted then, and since only one waiter can rename a given file, even the reclaim cannot race. The lock is released in `finally`. No timers, no daemon.

## 7. Integration with other extensions

- **permission-modes (pm)**: `Shift+Tab` is intercepted in the editor's `handleInput` (before pi's built-in thinking cycle) to switch Plan/Auto. pm state is read through a three-tier fallback chain: core-bus snapshot `__piClaudeCodeCore.modes` (primary) → versioned `__piPermissionModes` capability → legacy `__pmWorkingStats` string + `PERMISSION_MODES_INHERITED_MODE` env var. Mode glyph and label come from the `meta` pm publishes (single source: core's MODE_META).
- **Notification display**: declaring presence is the ownership handoff — this package declares `notificationsConsumer: true`, the core stops forwarding directly and its fallback only advances the cursor. Cursor start: attached to the same bus instance as the declaration → continue from the queue's max id at declaration time; bus replaced (reload / late load) → start from 0. Attaching consumes the current snapshot immediately (onChange does not replay, so the handoff window loses nothing); shutdown / close withdraw presence — between shutdown and the next session_start the core fallback displays on its own. Both load orders work; a replaced bus instance is detected through `snapshot.instance`.
- **Core footer rows**: `display.footer` messages the core's economy module publishes when it degrades (e.g. the observation-pack compatibility hint) are rendered as a dim row after the script rows and before the hints row; missing fields or a replaced bus clear the cache. `/claude-tui off` restores the host's stock footer and does not hand back to core (core only tries to install its modes footer at session_start).
- **pi-subagents**: the bottom bar (Fleet roster) is drawn through the `pi-subagents:presentation:v1:*` event family — `SubagentPresentationBridge` probes / registers `drawCcFleetFrame` at session_start; the host-side projection reads frames only, validates the layout and falls back to native on failure with one deduplicated diagnostic; `/claude-tui off` withdraws the adapter and native returns. Tool rows follow the regular resolver decision (auto yields / `/claude-tools on` forces).
- **Subagent mirror (Inspect)**: the contract is the external dock (`lib/external-dock.ts`, its law in `test/external-dock.oracle.ts`). The mirror publishes `{ version: 1, instance, renderStatus, renderFooter }` on globalThis when it starts; before `ReplicaSession` draws the status row or the footer it asks the dock — present, it draws exactly those rows and starts no statusline script; absent, of another version, or throwing, it draws exactly what it would have drawn with no dock at all (a throw is diagnosed). The `requestRender` the dock receives reaches this session's TUI. The Rex plugin `pi-rex-inspector`, when it finds this package with a `mirror/` directory under `<agent dir>/git/**/@georgedong32/pi-claude-code-tui`, opens the mirror pane with the parent's own pi and passes `PI_CODING_AGENT_DIR`, `CC_MIRROR_ASYNC_DIR`, `CC_MIRROR_INDEX`, `CC_MIRROR_ALLOW_STEER`, `CC_MIRROR_ALLOW_STOP` and `CC_MIRROR_FORK_DIR` by `--env`; without this package it falls back to pi-subagents' own runner. Steer and stop go through pi-subagents' `requestAsyncSteer` / `requestAsyncStop` (dynamically imported by module path inside the fork; when that fails the mirror is read-only).
- **Slot coexistence**: the header and editor slots are last-writer-wins; with other TUI packages, list this package after them.

## 8. Runtime constraints (why the code looks like this)

- **jiti `moduleCache: false`**: the same component class may exist as several module instances → prototype patches must be idempotent and must use the classes pi exports, never deep imports.
- **Render callbacks must not throw**: `render()` runs in a stack pi cannot catch. Every degraded path (no jq, script failure, corrupt prefs, missing theme) falls back silently.
- **Per-frame cost**: render reads caches only (UsageTracker snapshot, completed runner rows); the width change is the one detection point per frame; the blink timer exists only while focused (the first frame after a blur stops it, the first frame after a refocus restarts it); `requestRender` is non-forced to keep pi's line-diff cache.
- **ctx lifetime**: the `session_start` ctx goes stale after a session replacement → theme is read lazily / per frame, the accent ANSI sequences are cached once at enable.
- **Degrade replay in the prototype adapter**: when the wrapper body throws, `PrototypeMethodAdapter` replays the original with the actual arguments (the render path must not throw, only fall back) → any original call with side effects must be the last step of the body, or the failure path executes it twice (e.g. a chat append). The one exception is `cc-skill-order.ts`: it must rewrite message order before the original runs, so it accepts replay-on-failure semantics.
- **The child is another process**: only it may write its session, so the mirror is a second pi's read-only tail and messages go through pi-subagents' control channel instead of opening the same session (two writers would fight over its lease). A child inside a long tool call reads a steer only when the tool returns, which is why the hint line shows how many steers are unread.
- **Keys and redraws inside the mirror**: pi dispatches built-in slash commands before an extension's `input` event, so the mirror refuses every other command's Enter in `onTerminalInput`, going by the editor text. ctrl+o uses the `expanded` option pi hands to entry renderers: every `invalidate` calls the renderer again and rebuilds the inner component, so rows read state at render time and nothing is registered.
- **Why the external dock looks like this**: under jiti `moduleCache: false` every extension is its own module instance and globalThis is the only object they share, so the contract is a versioned symbol key rather than an import; the session checks the version and nothing else (`instance` exists for withdrawal alone). Whether the statusline runner is created is decided at setup, so the mirror publishes in its extension factory, before any `session_start`. A throwing dock is caught by the session, which draws its own rows and writes one line through `diag` — the render path must not throw and must not write to stdio. After a disable the session's TUI handle is empty, so the `requestRender` a dock kept must be safe to call, or the mirror's timer would throw.


## 9. Theme

`themes/claude-code.json` follows the pi theme schema: `vars` defines the Claude dark palette (accent = `#8ABEB7` sage, userMsgBg, diff color pairs…), `colors` maps pi's semantic colors (accent / border / toolOutput / mdHeading / …) onto vars. The editor cursor and completion panel derive their ANSI sequences from the theme accent (fg→bg conversion), so the cursor follows the accent across themes.

## 10. Testing

- `node --test` runs TS directly (type stripping), no build step; `pnpm run check` (two lints + nodenext typecheck) and `pnpm test` are the floor, and CI runs the same.
- The golden pins `cc-rows` output byte for byte (identity and recording themes) and is the equivalence net for rendering changes; a byte-sync test pins the default statusline script.
- Joint tests run only when the sibling `pi-claude-code-core` checkout exists, otherwise they skip.
- `docs/manual-verification.md` covers the visual behavior automation cannot see.
- Oracles (`@tanstack/oracles`, `pnpm run gaps`): `cc-status-line`, `statusline`, `pi-proto-adapter`, `subagent-presentation`, `replica-session`, and `test/external-dock.oracle.ts` for the external dock (`readExternalDock` / `publishExternalDock` / `clearExternalDock` / `ReplicaSession.dockedRows` / `ReplicaSession.ensureStatuslineRunner`).

## 11. Historical design docs

`docs/STATUSLINE-PLAN.md` and `docs/STATUSLINE-PERF-PLAN.md` record the statusline subsystem's design process and performance gates; everything in them has landed, they are kept as decision archives. Current behavior is defined by this document and the code.
