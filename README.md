# pi-claude-code-tui

**Claude Code's terminal look, with Pi's models and tools.**

A UI extension and dark theme for the [Pi coding agent](https://pi.dev). Get compact tool output, colorful diffs, a cleaner editor, animated working indicators, and a configurable statusline—with an animated Pi startup header.

This package changes presentation only. Tool execution, permissions, and content sent to the model stay under Pi and your other extensions' control. It works with the models you already use in Pi; Claude is not required.

<img width="691" height="448" alt="Claude Code-style conversation, tool output, editor, and status display in Pi" src="https://github.com/user-attachments/assets/3a030401-ed14-4705-b865-fdaf35fcba4f" />

*Earlier version shown. The current startup header uses an animated Pi logo.*

[Installation](#installation) · [Features](#features) · [Commands](#commands) · [Statusline](#statusline) · [Compatibility](#compatibility) · [Troubleshooting](#troubleshooting)

## Installation

Install with Pi's package manager:

```sh
pi install git:github.com/GeorgeDong32/pi-claude-code-tui
```

Start Pi, open `/settings`, select the **claude-code** theme, and restart Pi. The UI is enabled automatically in interactive sessions.

### Requirements

- Pi: declared peer support is `@earendil-works/pi-coding-agent >=1.0.1` (tool rows render through the official `pi.registerToolRenderer` channel, added in 1.0.1); development and tests currently target **1.7.0**. On older pi the extension loads but tool rows stay stock with a console warning. Some visual features depend on Pi internals and may need adaptation on other versions.
- A dark terminal with Unicode support. True color gives the best match to the bundled palette.
- **Bash and jq** for the optional bundled statusline script. They are not needed for the main UI.
- **Windows**: use Windows Terminal (or another true-color terminal; the legacy console shows the glyphs and colors poorly). Git for Windows is not required — the statusline command runs in the shell Pi resolves for its own shell tool (`shellPath` in `settings.json`, else Git Bash; Pi ships one), and the Git segment reads `.git` and calls `git` straight from Node.

## Features

### Compact, readable tool output

Tool calls use Claude Code-style `⏺ Tool(args)` rows, with results under a muted `⎿` gutter. Long output collapses to **three terminal rows after wrapping**, keeping large JSON responses and command output from filling the conversation. Press `Ctrl+O` to expand tool output.

- Styles Pi's built-in `read`, `bash`, `grep`, `find`, `ls`, `write`, and `edit` tools.
- Shows colored edit diffs, clear error indicators, and blinking call dots while tools run.
- Gives third-party tools without custom renderers the same compact layout.
- Displays MCP calls as `server - tool (MCP)`.
- Renders skill invocations as `⏺ Skill(name)`, preserving click-to-expand.
- Keeps Claude Code's skill layout: the user bubble (with the full typed `/skill:name args`) comes first, the `⏺ Skill(name)` row after.
- Shows context compaction as `⏺ Context compacted from N tokens`, with an expandable summary.

### Compact tool grouping (default)

Long exploration and editing runs — reads, greps, finds, `ls`, edits, writes, notebook edits, observation packs, recall/memory calls, MCP queries, plain `bash` — collapse into **one summary line** per run of consecutive calls. A settled multi-tool summary uses Claude Code's two-space indent, without a dot: `  Searched 2 patterns, read 4 files, edited 1 file, wrote 1 file, ran 2 commands (ctrl+o to expand)`. A single call keeps its target and a short metric (`⏺ Read src/a.ts · 120 lines`, `⏺ Edit src/a.ts · +4/-2`, `⏺ Write src/a.ts · 38 lines`, image reads as `· image`, `⏺ Bash(pnpm test) · 1.8s`) instead of a count. While the group is active, a live `⎿` hint names the current action under the summary (a `bash` running past two seconds shows its elapsed time, and the hint never flickers faster than 600 ms). Failed CC-owned calls fold too: an active group containing one breathes with a red dot, a lone failed call renders as a red `⏺ … · failed` row, and expanding the group or row reveals the full native error card. `ask_user_question`, subagent cards and tools owned by other extensions **always stay fully visible**; hidden `✻ Thinking…` placeholders between calls are absorbed into the group and reappear with `Ctrl+T` or `Ctrl+O`. In fullscreen, clicking a summary expands just that group (a `▾ … (click to collapse)` header folds it back); `Ctrl+O` expands or collapses everything. The subagent mirror pane shares the same grouping. Switch with `/claude-view compact|detailed` (`detailed` is the classic per-call view) or the `/claude-tui` panel; persisted in `claude-tui.json`.

### A consistent conversation and editor

- **Pi startup header:** animated pixel logo, model and effort level, working directory, and tips drawn from available commands.
- **Editor:** minimal borders, an accent-colored `❯` prompt, a blinking bar cursor, and suggestions when the input is empty.
- **Messages:** full-width gray user-message bars and white assistant text, while preserving themed Markdown headings, quotes, and code.
- **Thinking:** a compact `✻ Thinking… (ctrl+t to expand)` label when Pi's thinking blocks are hidden. Pi owns the collapse preference.
- **Theme:** a bundled `claude-code` dark palette for the whole terminal UI.

### Working indicators and session information

Each run gets one of 187 playful spinner verbs, such as `Pondering…` or `Vibing…`, with an animated shimmer. The verb stays fixed for the run; `/claude-verb` rerolls it. Completed runs show elapsed time and a finish timestamp.

The default status display shows the model, thinking effort, context usage, and session cost. You can keep Pi's native footer or enable a script-based statusline below the editor. Keyboard hints collapse while you type.

### Compact notices with a full-text viewer

Pi prints native `Error:` / `Warning:` notices (a broken `models.json`, "No models available", retry-exhausted failures, extension `notify(error/warning)`) as multi-line blocks right above the input. This package taps those two channels and **compacts them to one-line summaries** (`… · /notice`) by default; `/notice` appends a snapshot entry to the transcript — ctrl+o (or clicking, in fullscreen) expands every captured notice in full, with timestamps and ×N counts. `mode quiet` suppresses the native rows entirely and shows a `⚠ N notices · /notice` chip on the footer's hint row instead (kept whole even in narrow terminals); if pi exits non-zero with unread notices, their full text is dumped to stderr. **Coverage boundary:** only pi's `showError`/`showWarning` channels are tapped — assistant API-error rows (handled below), tool errors (already CC rows), `showStatus` info lines, update banners, and billing hints stay native.

### CC-style API error rows

When an assistant message ends in a terminal state, pi appends a bare red line (`Error: …`, `Operation aborted`, `Response was truncated…`). These become CC-style gutter rows instead: API errors render as `⎿  API Error: …` (prefix de-duplicated, folded to three rows with a `... +N lines` hint — ctrl+o or click expands the full text), interruptions as a dim `⎿  Interrupted · What should Pi do instead?` (custom abort reasons kept whole), and truncations as a red one-liner. Resumed sessions replay them the same way, `/export` HTML is unchanged, and any drift in pi's own rendering falls back to the native rows automatically.

## Commands

Run these inside Pi:

| Command | What it does |
| --- | --- |
| `/claude-tui` | Open the settings panel (replica / tool rows / view mode / footer / statusline / notices / spinner verb — current value shown per row, Esc to close). `/claude-tui on\|off\|toggle` switches the replica directly; off also restores stock tool rows. |
| `/claude-tools auto` | Use automatic tool-row ownership detection; yield when another extension owns the built-in rows. **Default.** |
| `/claude-tools on` | Force Claude Code-style call/result rendering, including tools with custom renderers, with the live-result exceptions below. |
| `/claude-tools off` | Disable this package's tool-row overrides. |
| `/claude-view compact\|detailed` | Tool-call grouping: `compact` collapses consecutive read/search/list/bash calls into one summary line (**default**), `detailed` renders every call on its own rows. No argument shows the current mode. Persisted in `claude-tui.json`. |
| `/claude-footer [on\|off]` | `on` restores Pi's native footer and hides the default CC status widget; `off` uses the compact layout. No argument toggles. |
| `/claude-verb` | Reroll the working verb. |
| `/notice` | Append a notices snapshot entry to the transcript (ctrl+o or click to expand every captured error/warning in full). |
| `/notice clear` | Drop the captured notices buffer. |
| `/notice mode compact\|quiet\|off` | How native Error/Warning notices render: `compact` one-liners (**default**), `quiet` footer chip only, `off` fully native. Persisted in `claude-tui.json`. |
| `/claude-statusline [on\|off]` | Enable or disable the script-based statusline. No argument toggles. **Off by default.** |
| `/claude-statusline set <command>` | Set a custom statusline command and enable it. |
| `/claude-statusline badge on\|off` | Show or hide the right-aligned effort badge. **On by default.** |

Tool-row and statusline preferences persist across `/reload` and restarts in `~/.pi/agent/claude-tui.json`. The main UI and native-footer toggles are session controls.

### Permission modes

When a companion extension such as `pi-claude-code-core` or `pi-permission-modes` publishes permission state, the footer displays its current mode and working statistics. Mode switching, `/mode`, and any `Shift+Tab` binding belong to that companion extension.

This package does not implement Plan Mode or change which tools are allowed. Without a mode provider, Pi's existing permissions and keybindings apply.

## Recommended Pi settings

For a layout closer to Claude Code, merge these settings into `~/.pi/agent/settings.json` and restart Pi:

```json
{
  "theme": "claude-code",
  "tuiMode": "fullscreen",
  "outputPad": 0,
  "quietStartup": true,
  "hideThinkingBlock": true
}
```

| Setting | Effect |
| --- | --- |
| `tuiMode: "fullscreen"` | Keep the editor near the terminal bottom with a scrollable conversation. |
| `outputPad: 0` | Align conversation output with the left edge. |
| `quietStartup: true` | Hide Pi's resource listing while keeping the custom header. |
| `hideThinkingBlock: true` | Collapse thinking into a single line; `Ctrl+T` toggles it in-session. |

These are Pi settings, separate from this extension's preferences. Availability depends on your Pi version.

## Statusline

The optional statusline runs a shell command with session JSON on stdin and displays its stdout below the editor, preserving ANSI colors.

### Use the bundled script

Run:

```text
/claude-statusline on
```

With no custom command set, the statusline renders **in-process** (no
`bash`/`jq`/`git` subprocess per refresh): the row is produced by a pure
renderer byte-identical to the bundled script (pinned by a parity test
suite), and the Git segment comes from a two-layer provider modeled on
Claude Code's own design — the branch is read straight from `.git/HEAD`
(with `fs.watchFile` invalidation, so branch switches and new commits show
up immediately), and the dirty-file count refreshes at most once per 10s
with instant refresh on tracked edits. The only visible difference to the
script: an untracked file's `±N` count may lag up to 10s. If Bash and jq are
installed you can still force the original script path for comparison:
set `"statusLine": {"forceScript": true}` in `~/.pi/agent/claude-tui.json`.
A custom command runs in the shell pi resolves for its own shell tool —
your `shellPath` in `settings.json`, else the platform's bash — so on
Windows it runs in Git Bash (pi's bundled one when `shellPath` points at
it), never in the WSL launcher that a bare `bash` on PATH may be.

The default layout shows the directory, Git branch and dirty-file count,
model, context usage, and cost. It drops segments as terminal width decreases.

```text
~/project │ ◆main ±2 │ model │ Ctx 23% (46k/200k) │ $0.042
```

When enabled, the script replaces the model/context/cost section of the default status display to avoid duplication. An optional effort badge appears at the right when space allows. Its `/effort` hint refers to the companion core extension's command.

### Use your own script

Point the extension at a command—for example, an existing Claude Code statusline script:

```text
/claude-statusline set ~/.claude/statusline-command.sh
```

The input provides these Claude Code-shaped fields:

| Object | Fields |
| --- | --- |
| `model` | `display_name`, `id` |
| `workspace` | `current_dir`, `project_dir` |
| `context_window` | `context_window_size`, `current_usage.input_tokens`, `current_usage.output_tokens`, `total_input_tokens`, `total_output_tokens`, `used_percentage`, `remaining_percentage` |
| `pi` | `cost_usd`, `effort`, `provider` |

Scripts that use these fields can be reused; scripts expecting other Claude Code fields need adjustment. For a minimal custom script:

```sh
#!/usr/bin/env bash
jq -r '"\(.model.display_name) │ Context \(.context_window.used_percentage)%"'
```

Save it as `~/pi-statusline.sh`, then run `/claude-statusline set bash ~/pi-statusline.sh`.

The command runs in the shell Pi uses for its own shell tool — `shellPath` in `settings.json`, else the platform's bash; on Windows that is Git Bash, never the WSL launcher a bare `bash` on PATH may be. A `.ps1` works the same way (`pwsh -NoProfile -File ~/statusline.ps1`). If your directory name holds non-ASCII characters and a PowerShell script shows them garbled, set `[Console]::InputEncoding` to UTF-8 in the script: the JSON arrives on stdin as UTF-8.

Refreshes happen asynchronously on session events, model changes, compaction, terminal resizing, and configuration changes. Commands have a two-second timeout and output is limited to four lines. After three consecutive failures, a muted error appears; a later successful run clears it.

## Compatibility

### Other TUI extensions

Pi's tool-renderer, header, editor, and footer slots can have competing owners. In the default `auto` mode, this package checks tool ownership at session start and yields to detected overrides of the built-in tools.

- Use `/claude-tools on` to give this package control of tool rendering, or `/claude-tools off` to let another extension handle it. Switches apply to newly appearing tool rows immediately (already-rendered rows keep their renderers).
- Put this package **after other TUI packages** in your settings' `packages` list if you want its header and editor to win.
- Use `/claude-footer on` when you want Pi's native footer, including status information from other extensions.
- Set `CC_TUI_TOOL_ROWS=0` before launching Pi to disable tool rows through the environment.

Tool-row overrides replace presentation only; the owning tool's execution and parameters stay intact. Print and RPC sessions keep their stock rendering.

### Subagents and SoL-Pi

In forced tool-row mode, pi-subagents' calls get concise rows — a `subagent` launch reads as `agent · task` (a parallel `tasks` batch like a workflow's lanes), and the typed tools since post-v0.90.0 as what tells calls apart: `subagent_status(abcdef12)`, `subagent_steer(abcdef12 · fix the tests)`, `subagent_stop(interrupt abcdef12, zzzzzzzz)`, `subagent_wait(all · 30s)` — while every `subagent…` tool keeps its own result row (live cards, `⎿` rows), preserving progress, token counts, and checklists.

The **subagent bottom bar (Fleet roster)** is drawn by this package through the
pi-subagents presentation seam (`pi-subagents:presentation:v1:*`): the CC look
is registered at session start and any adapter failure falls back to the
native roster with one deduplicated line in `~/.pi/agent/logs/pi-claude-code-tui.log`. Requires pi-subagents
with the `presentation-seam` branch (fork `GeorgeDong32/pi-subagents`); without
it the native roster stays — no timers, no blank placeholders. `/claude-tui off`
withdraws the adapter and restores the native roster immediately. See
`spec/2026-10-05-cc-tui-subagent-presentation.md` and `docs/ARCHITECTURE.md` §7.

#### Subagent mirror (Inspect)

With a Rex inspector plugin that knows this package (`GeorgeDong32/pi-rex-inspector`), inspecting a subagent opens a pane that runs a second pi with this package and the bundled mirror entry (`mirror/cc-subagent-mirror.ts`): the child's conversation drawn exactly like the main session — the `❯` prompt bar, CC tool rows with their `⎿` results that flip from running to done as the child works, and a completion line (`✻ Cogitated for 14s · 15:08`) under every turn that took a second or more — instead of pi-subagents' plain-text runner.

The line above the editor is the main session's status row drawn for the child: its spinner while the child is on a turn (`✻ Cooking… (1m 20s)`, or `(… · 1 steer pending)` while a steer waits to be read), the last turn's completion line while the child waits, the run's outcome once it ended (`✻ Run complete · 3m 12s · read-only`), with the child's model, thinking level, context and cost on the right. The line below the editor names the keys that work here — `enter steer · opt+enter queue · /stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit` — shortened to `read-only · …` when the run's policy allows nothing. `Enter` steers the child, `option+enter` queues the message for the next turn boundary, `/stop` stops it, `ctrl+t` expands thinking, `ctrl+o` expands tool output and `ctrl+d` leaves (an empty editor; `ctrl+c` only clears it). Steering and stopping follow the authority policy the parent computed for the run and are refused once the run is complete; a child inside a long tool call reads a steer only when the tool returns. The pane never writes the child's session and starts no statusline script; other extensions can take over these two rows the same way through the package's external dock (`extensions/lib/external-dock.ts`).

For SoL-Pi, `/claude-tools on` can unify rows even when its tools register after startup detection. `obs_recall` gets a short call summary and its recall detail renders in the unified CC result slot (⎿ gutter with collapse/expand). Fused `write`/`edit` calls retain a visible `then_run` badge. These integrations do not alter Action Fusion or Observation Pack execution.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| Header or editor is missing | Move this package after other TUI extensions in `packages`, then `/reload` or restart. Check the other extension's own header/editor settings. |
| Tool rows use another style | `auto` may have yielded to another owner. Run `/claude-tools on` to override it. |
| Tool rows conflict with another extension | Run `/claude-tools off` — new tool calls render stock immediately; no `/reload` needed. |
| Another extension's footer information is missing | Run `/claude-footer on`. |
| Statusline says `jq required` | Install jq, or choose a custom command with its own dependencies. |
| Custom statusline fails or stays empty | Check that the command accepts JSON on stdin, writes display text to stdout, and finishes within two seconds. |
| An update does not appear | Update the installed package, then restart Pi. |

If the issue persists, [open an issue](https://github.com/GeorgeDong32/pi-claude-code-tui/issues) with your Pi version (`pi --version`), package version, terminal, package load order, and a screenshot or reproduction steps.

## Development

The package loads TypeScript directly; there is no build step.

Development uses pnpm; the `packageManager` field in `package.json` pins the version and CorePack picks it up automatically.

```sh
pnpm install
pnpm test
pnpm typecheck
```

When changing the statusline, also run `node scripts/bench-statusline.mjs`. Tool rendering is covered by byte-level golden tests; terminal behavior also needs visual verification.

- [Contributor guide](AGENTS.en.md) ([中文](AGENTS.md))
- [Architecture](docs/ARCHITECTURE.en.md) ([中文](docs/ARCHITECTURE.md))
- [Manual verification checklist](docs/manual-verification.md)
- [Changelog](CHANGELOG.md)

## Credits and license

The editor is adapted from Phoobobo's MIT-licensed [pi-claude-code-tui](https://github.com/Phoobobo/pi-claude-code-tui). This fork is maintained by GeorgeDong32.

Claude Code is an Anthropic product. This is an independent Pi extension inspired by its terminal interface and is not affiliated with Anthropic.

Released under the [MIT License](LICENSE).
