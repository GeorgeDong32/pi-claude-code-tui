# A8 Manual Verification Checklist (1.4.2)

> Context for what each item is testing lives in [ARCHITECTURE.md](ARCHITECTURE.md)
> (§4 rendering takeover, §5 statusline protocol).

Automated tests pin the data layer (cc-rows golden, status-snapshot, pm-capability)
but rendering is inherently visual — `node --test` cannot see a frame advance or a
resize artifact. Run this in a real terminal after installing 1.4.2. Each item notes
what the code path is and what "broken" looks like, so a failure can be triaged
without re-deriving the design.

Setup: pi with this extension enabled, ideally alongside pi-permission-modes ≥ 2.7.0
(for item 5). Use a real project with a git repo so usage stats accumulate.

## 1. Spinner frame advance (working state)

Send a prompt that takes ≥5s (e.g. "write a file with 200 lines, slowly").

- [ ] The working spinner frames cycle (braille/verb animation advances), not a
      static glyph.
- [ ] The rotating working verb comes from `setWorkingMessage` /
      `indicator.setMessage` live rotation (C3 step 2) — you should see different
      verbs over a long turn, not one verb for the whole turn.
- [ ] When the turn completes, a `✻ <verb> for <duration>` line appears in the
      status widget (bottom), **not** injected into the chat transcript (A8).

Broken looks like: frozen spinner for the whole turn; completion line appearing
as a chat message; status widget flickering or duplicating per frame.

## 2. Cursor blink

- [ ] Focused input: cursor blinks at a steady cadence.
- [ ] Unfocused (e.g. while a background panel owns focus): cursor stops
      blinking (steady, no ghost blink).

## 3. Resize without artifacts

With history on screen and a spinner running, resize the terminal window:

- [ ] No residual/leftover rows (garbage lines from the previous frame width).
- [ ] The status row and input box reflow to the new width; no truncation of the
      usage segment at narrow widths (it should compress, not overflow).
- [ ] Shrinking then re-widening restores the full layout (no permanent clip).

## 4. Usage row (status-snapshot)

After at least one completed turn with token usage:

- [ ] The usage segment (tokens / cost / duration per UsageTracker) appears in
      the status row and updates at `message_end` — i.e. right when the turn
      finishes, without a full re-render flash of the transcript.
- [ ] It does **not** update mid-stream per token (streaming frames leave it
      alone; only message_end/session_start refresh it).

## 5. B7 pm capability bridge (with pi-permission-modes ≥ 2.7.0)

Start pi with both extensions enabled, with a permission mode active (e.g.
`/permission-mode plan` or whatever the pm command surface is):

- [ ] The PM mode chip renders (e.g. ⏸⏸/plan/edit style marker) and reflects
      mode switches live.
- [ ] While a pm-supervised turn runs, the working-stats segment appears
      (from `__piPermissionModes.workingStats`); it disappears when idle.
- [ ] Without pm installed, no chip and no errors — the row degrades cleanly
      (readPmStatus returns null → segment omitted, not rendered as "undefined").

Broken looks like: chip showing stale mode after a switch; `[object Object]` or
"undefined" text in the row; pm missing but the row still reserving space.

## 6. Tool-call rows (cc-rows golden layer, visual spot check)

Trigger a tool call (edit/bash) that needs approval and one that runs:

- [ ] Tool-call rows match the CC visual grammar (verb-colored title,
      expandable body via ctrl+o or the keyText("app.tools.expand") fallback).
- [ ] Expanded body renders monospaced content with no width overflow at the
      terminal edge.

## 9. Statusline (plan SL4/SL5 — CC-compatible external script)

Requires bash + jq. Toggle with `/claude-statusline`; the bundled default
script renders `~dir │ ◆branch dirty │ model │ Ctx p% (u/w) │ $cost`.

- [ ] Default (statusline off): the belowEditor area shows exactly the old
      mode/hints row — byte-identical to 1.4.5 (no blank rows, no duplicates).
- [ ] `/claude-statusline` on (native footer on AND off): script rows render
      ABOVE the mode/hints row; no second copy of model/ctx/cost in the
      spinner row (right group collapsed).
- [ ] Badge: `model·effort` right-aligned on the first script row; wide
      script output → badge omitted, output itself never truncated.
- [ ] Completion line after a run ≥1s: dim gray `✻ Baked for Xs · HH:MM`
      (end time in local time), no longer accent-colored.
- [ ] Custom script: `/claude-statusline set ~/.claude/statusline-command.sh`
      → your CC statusline renders verbatim (ANSI, 1–2 adaptive rows).
- [ ] Refresh triggers: after each assistant reply, after model switch,
      after compaction, on terminal resize — NOT on every keystroke/frame.
- [ ] Failure path: `set false-cmd` three times in a row → dim
      `<statusline> cmd failed (…) — /claude-statusline off`; a subsequent
      successful refresh restores output.
- [ ] Prefs: toggle `/claude-tools` and `/claude-statusline` in one session,
      restart — both survive in claude-tui.json, neither key wiped.
- [ ] Perf sanity: `node scripts/bench-statusline.mjs` — p50 ~30ms for the
      default script on a quiet machine (bash fork floor ~25ms; refreshes
      are async and event-driven, never on the render path).
- [ ] Force-mode obs_recall row (`/claude-tools on`, then trigger an
      obs_recall): the call row reads `⏺ obs_recall(obs_xxxx · +N.NKB)` —
      the TR D2 summary format, now single-sourced from the callArgsFor
      table. Broken looks like the raw `@bytes` offset format returning.
- [ ] Skill expansion gutter: trigger a skill, expand (ctrl+o) — ONE ⎫
      gutter on the first body row, continuations aligned with 5 spaces,
      same shape as tool-result blocks (now the shared gutter-wrap helper;
      byte-pinned by cc-skill-row tests).
- [ ] Skill invocation ORDER: submit `/skill:name args` — the user bubble
      comes FIRST and shows the full typed command (`❯ /skill:name args`,
      normalized single space), the `⏺ Skill(name)` row follows, not the
      reverse. No-args `/skill:name` also shows a `❯ /skill:name` bubble
      (pi renders none). Resume a session with skill messages — same order
      (initial history render rides the same patch). ctrl+o and click
      expand still work; an interrupted run's terminal row still lands
      after the block. Note: the synthesized no-args bubble emits OSC133
      prompt-zone markers like every user bubble (visible only to
      shell-integration-aware terminals; acceptable).
- [ ] cc-status three states: while generating (spinner + verb + shimmer),
      during /compact ("Compacting context…" on the same line), idle after a
      ≥1s run (dim `✻ Verb for Xs · HH:MM`). Weird sequences worth one pass:
      /compact landing mid-run (spinner must not stall), /claude-tui off
      mid-run (no orphan tick — a later requestRender proves the timer died).
- [ ] Footer mode chip: with pi-permission-modes cycling shift+tab — icon +
      label from MODE_META (◐ plan mode on…), unknown modes fall back to ●;
      the chip never blanks the footer when no mode is published.
- [ ] Assistant body color: plain prose renders white, headings/quotes/code
      fences keep theme colors; user messages keep the full-width grey bar
      with ❯ (both now live in lib/cc-markdown.ts — visually unchanged).

Broken looks like: statusline row flickering on every keystroke (per-frame
spawn — regression of the debounce); blank row between script rows and the
hints row; toolRows/statusLine keys overwriting each other in the prefs
file; badge overlapping wide CJK output.

## 10. Subagent Fleet 底栏（展示 seam，spec P4 验收）

前置：pi-subagents 装上 presentation-seam 分支（≥ 7ce8518），本包 ≥ a785ccb。

- [ ] 底栏外观与本仓库 CC 视觉语言一致：`● main` 实心标记、agent 空心 `○`、树分支 `├─/└─` 明确父子、右侧紧凑 `tok·time`（如 `8.1k·16s`，dim）。
- [ ] 无原生折叠摘要行（"N active agents · ↓/← to inspect"）——那是无 CC-TUI 时的原生形态；出现即说明 bridge 未注册（查 console 的 `[claude-tui] subagent fleet drawing fell back to native`）。
- [ ] 默认展开；`↓`/`←`（编辑器空且聚焦）进入选择：`>` 箭头原位替换标记列，行与右列不跳列；`↑` 在顶部退出；Enter 开 inspector（main 上 Enter 退出）；Esc 退出。
- [ ] 超行预算：>6 行时出现 `↓ N more`（滚动后 `↑ N more`），选中项始终可见。
- [ ] 40/60/80/120 列与极窄 20 列：无异常、无错位；窄宽度先保标记与身份，token/time 退让。
- [ ] `/claude-tui off` → 底栏立即恢复原生形态（折叠摘要行 + 交互时上游样式）；`/claude-tui on` 再开 → CC 底栏回来。
- [ ] workflow 底栏：wrapper 行右侧 "usage on child rows"、phase 行（`● Tasks · …`）、完成 lane `✓ name · complete · 8s · ↓ N window · M spent`。
- [ ] **async widget**（`subagent-async` 下方面板，多开后台任务时可见）：CC 视觉语言——`● subagents · background` 头、树连接符 `├─/└─`、detail 行 CC `⎿` gutter、折叠态单行 `● subagents (N/M running, …)`；`/claude-tui off` 后回到原生 `⠋ Async agents · background` 形态。极窄终端（<22 行）下是原生渐进卡片（v1 已知降级，见 spec/notes/async-surface-plan.md）。
- [ ] 对应 async 树被 Fleet 完整覆盖时折叠（coverage），不完整时保持双显——中途 resize/展开不应闪烁丢行。

## 11. Lifecycle fixes (spec 2026-10-07 P0-1) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

These are the host-timing/visual counterparts of the automated
`test/entry-lifecycle.test.ts` / statusline runner suites.

- [x] **`pi -p "hello"` output has no thinking tip** and the print session
      writes no `cc-tui/observation-packed` entry (check the session file
      afterwards). Broken looks like: the one-time "ctrl+t toggles collapsed
      thinking" tip appearing in `-p` output, or packed rows in child sessions.
      *Evidence: run/ht1 print-mode logs — stdout exactly `ok`, 0 packed entries.*
- [x] **TUI `/reload` round-trip**: after `/reload`, a repeatable core
      configuration warning still displays (isolated test config — see the
      P0-2 joint protocol in §13; do not assume a CLI flag name).
      *Evidence: run/ht1 — `--effort ultra` (core flag) warns each start, no
      accumulation. Cross-package note: core's effort warning itself
      double-displays (its DC3 dual-write), with AND without cctui — core's
      issue, not this package's.*
- [x] **`/claude-tui off → on`**: header/editor/status widget all return; no
      duplicate thinking tip; packed rows and notifications behave.
      *Evidence: run/ht1 after-off/after-on snapshots — header + footer chip
      gone and back; tip exactly once across the cycle.*
- [x] **Shutdown cleanliness**: quit pi after a run — no lingering
      statusline child processes (`ps` while a slow custom script would have
      been in flight) beyond the TERM→KILL window.
      *Evidence: run/ht1c — `sleep 30` script in flight at quit; no survivor
      3s later.*

## 12. Core tool display (spec 2026-10-07 P1-1) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

- [x] **Force mode goal rows**: with `toolRows: true` (or `/claude-tools on`),
      the core goal-family tools render one-line CC rows —
      `⏺ propose_goal_draft(verify goal row rendering end to end)` and
      `⏺ get_goal({})` (bounded JSON fallback). **Correction (follow-up
      batch)**: `goal_question` and `apply_goal_tweak` DO exist in core —
      they are drafting/tweak-phase-gated (active only during `/goals`·
      `/sisyphus` drafting and `/goal-tweak` flows); real-flow rows
      verified: `⏺ goal_question(The current objective reads …)` during a
      `/goal-tweak` interview and `⏺ apply_goal_tweak(…)` + `⎿ Goal tweak
      applied. …` (asking for them OUTSIDE the phase correctly reports them
      unavailable). *Evidence: run/ht2b (first batch) + run/ht2g
      (follow-up, core e98ce4a).*
- [x] **Generic schema rows**: any newly registered core tool with a
      recognizable top-level string param summarizes without a per-name
      branch; tools with no schema window render the bounded JSON fallback.
      *Evidence: run/ht2b (schema summary + `{}` fallback).*
- [x] **obs_recall**: an error recall keeps its raw text —
      `⏺ Recall Observation(obs_nonexistent1 · start)` +
      `⎿ Unknown observation id: obs_nonexistent123`; the multi-page header
      is now verified against a populated pack — after a real large tool
      result, `⏺ Observation Packed(bash · 2.7k tokens avoided)` and the
      real-id recall renders `⎿ 2.3KB · 398 lines · start→+2.3KB · more ▸`
      (next_offset=2388, eof=false). *Evidence: run/ht2 (first batch) +
      run/ht2i (follow-up).*
- [x] **Proxy / direct MCP rows**: a native MCP tool
      (`mcp__dummy__echo_search`, local stdio server) renders
      `⏺ dummy - echo_search (MCP)(query=…)` + `⎿ dummy echo: …`.
      The follow-up batch exercised the remaining shapes on the real
      render path (probe-sourced tools, source documented in the ledger):
      proxy `mcp` → `⏺ dummy - echo_search (MCP)(tool=… args=…)`;
      env-allowlisted direct `dummy_echo` (PI_CORE_MCP_DIRECT_SERVERS=dummy)
      → `⏺ dummy - echo (MCP)(note=…)`; bare `mcp_bareprobe` → generic row
      WITHOUT the (MCP) badge. Host facts: `--no-extensions` also disables
      MCP registration; mcp.json default (codemode) exposure keeps MCP
      tools code-only — use exposure "direct" for model-callable tools.
      *Evidence: run/ht2f + run/ht2d (first batch); run/ht2h/ht2h2
      (follow-up).*

## 12.5 Usage numbers shown once (spec 2026-10-07 P1-2) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

- [x] During a run with core publishing workingStats, the cc-status row shows
      cost and ctx% exactly once: while the statusline script has output the
      numbers live on the script row and the core segment keeps only
      ↑/↓/R/tok-s; with the statusline disabled/pending/failed the RIGHT group
      shows them and the core segment drops `$…` / `…% ctx`. A true zero
      (`$0.000`, `0% ctx`) counts as present (never dropped as "missing").
      `pi -p`-style sessions and native-footer mode show no extra copies.
      *Evidence: run/ht1 (script row `Ctx 0% (0/1M)`, right collapsed),
      run/ht3 (off → right group `Ctx 1%(10k/1.0M)│$0.0008`; native footer →
      pi stock line only), run/ht4a (mid-run `↑3k · ↓64 · ⚡10 tok/s` +
      right group), run/ht3c (persistent error row + self-heal). The
      WAITING state (script in flight after a refresh) is now stably
      captured with a controlled slow script (follow-up batch,
      run/ht3w/ht3w2): during the in-flight window no script row exists
      and the right group holds the numbers; a script slower than the
      runner timeout lands in the error state (`cmd failed (timeout)`);
      `sleep 1` shows the script row + collapsed right group. NOTE: the
      "set false-cmd three times" recipe below cannot reach the 3-failure
      threshold (each `set` recreates the runner and resets the counter) —
      use `set` once plus real turns (message_end refreshes).*

## 13. Core-bus handoff (spec 2026-10-07 P0-2) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

Automated joint fixtures (`test/core-bus.joint.test.ts`) drive the real core
bus/notify/fallback for the three review scenarios; the items below are the
host-timing counterparts that automation cannot see. Use an ISOLATED test
agentDir/settings fixture (PI_CODING_AGENT_DIR to a temp dir); never touch the
daily settings. Record host version, both repo revisions, launch args, result.

- [x] **Both load orders + a repeatable config warning + `/reload`**: with a
      deterministic warning source (e.g. an invalid effort pin or profile in
      the isolated settings), start pi with extensions in core-first order,
      `/reload`, confirm the warning shows exactly once; repeat with cctui
      first. Do not assume a CLI flag name — use whatever the isolated config
      can trigger deterministically.
      *Evidence: run/ht1 (core-first) + run/ht4a (tui-first) — `--effort
      ultra` warns per session_start in both. Follow-up re-verification on
      the FIXED core (e98ce4a, run/ht4r-*): the warning now displays
      exactly once per session_start in core-only and both TUI orders,
      re-fires once after /reload, and each NEW warning displays once
      across the off/on handover (the first batch's doubled display was
      core's DC3 dual-write, fixed at core 25c38b2).*
- [x] **`/claude-tui off → on` + native footer toggle**: notifications, packed
      rows and the footer show no unexpected duplicates; after off the footer
      slot is the host stock footer (no cc-footer widget, no downgrade row);
      after on the rows return.
      *Evidence: run/ht1 after-off/after-on, run/ht3 native-footer.*
- [x] **TUI load failure after reload** (isolated fixture with a deliberately
      broken cctui entry): core's own session_start paths own the display —
      the footer slot and warnings come from core, not a stale replica.
      *Evidence: run/ht4e — mid-session entry break + `/reload`: session
      survives, core fallback warnings + core modes footer + stock usage
      line, no stale cc surfaces. (Startup-time breakage aborts pi entirely —
      run/ht4c — a different host behavior, recorded.)*
- [ ] **Economy downgrade row**: with the observation-pack degraded in the
      isolated fixture, the dim `[core] … degraded` row appears between the
      statusline rows and the hints line, in both footer modes.
      *OPEN — cannot be triggered on this host: `probePiCompat` gates on
      `pi < 0.87.0` (host is 1.0.2) and exposes no override; patching core is
      out of scope. Recovery: re-run on a pi < 0.87 host. The rendering path
      is covered by joint C6 + composeFooterLines tables.*


## 14. 2026-10-08 follow-up evidence ledger — terminal items executed; economy row OPEN

Current implementation baseline: TUI `d846302` + the 2026-10-08 follow-up
batches (U-F1 basis fix, J-USAGE joint suite, H-T evidence + the same-day
follow-up: notify re-verification, goal/obs/MCP/waiting/macrotask rows),
core `e98ce4a` (fixed snapshot: D4 withdrawal + C5 lifecycle + effort
notify fix), pi host 1.0.2. Automated
status: 278 passing / 0 skipped tests + clean typecheck;
`test/modes-producer.joint.test.ts` drives the REAL core modes producer
through the real bus into this package's real entry wiring (status row +
statusline JSON through the actual script protocol) — factory-fixture-level
evidence. H-T1–H-T5 terminal evidence was executed on 2026-10-08 via a PTY
driver with pyte screen emulation — see the
[host evidence ledger](evidence/2026-10-08-host/LEDGER.md) (per-item logs and
visible-screen snapshots). ~~Remaining OPEN: the economy downgrade row (host
version gate) and the multi-page obs_recall header (needs a populated
observation pack).~~ **2026-10-08 correction**: the multi-page obs_recall
header WAS captured in the same-day follow-up (`run/ht2i`:
`2.3KB · 398 lines · start→+2.3KB · more ▸`) — only the economy downgrade
row remains OPEN. XPKG-09-HOST ordering evidence delivered (both load
orders, live widget updates; best-effort semantics described, not a general
async guarantee).

**2026-10-09 additions** (LEDGER "bare-MCP + widget-order correction"
batch, core `c4dab5f`): H-T2j — the accurate bare-MCP acceptance (tool
name exactly `mcp` with `args.tool` missing/empty/unparseable + the valid
control) executed on the real host in BOTH takeover modes, all PASS;
H-T5's macrotask causal narrative corrected against the host source (pi
awaits session_start handlers strictly in load order — nothing registers
"during" an await; widget stacking is insertion-order with re-set moving
to the map tail); the economy downgrade row re-verified and kept OPEN
with structurally-unreachable conditions spelled out.

The pre-existing cross-module reload ownership observation for
pi-proto-adapter is a separate investigation, not a completed fix or a reason
to silently skip an affected terminal scenario.

## 15. cc-notices (spec 2026-10-13) — executed 2026-10-13 (verification record: `~/Coding/Pi-Extension/specs/design/VERIFY-2026-10-13-cc-notices.md`)

- [x] **Compact boot**: with a broken `models.json`, the two startup notices above the input are each a single line ending `· /claude-notices` (baseline was a 4-line Error block + a 7-line Warning block).
- [x] **Short single-line passthrough**: `/thinking foo` renders the identical one-liner as bare pi (no pointer appended).
- [x] **`/claude-notices` + ctrl+o**: appends `⏺ Notices(N · x errors · y warnings) · latest… (ctrl+o to expand)`; ctrl+o expands every notice in full (long paths intact, dim HH:MM:SS, `×N` on repeats). A second ctrl+o collapses everything.
- [x] **Quiet mode**: `/claude-notices mode quiet` → new notices render zero transcript rows and the footer hint row gains a right-pinned `⚠ N notices · /claude-notices` chip that updates immediately (no key press); `/claude-footer on` keeps the chip visible.
- [x] **On/off contrast**: `/thinking <200-char garbage>` compacts while enabled; after `/claude-tui` (off) the same command renders the native multi-line block. The off feedback mentions unread notices when any exist.
- [x] **Narrow terminal (quiet)**: the chip stays whole; the hint side truncates first.
- [ ] **Click-to-expand (fullscreen only)**: clicking the `⏺ Notices` row toggles it — pty-level click could not reach transcript entries (overlay clicks verified working; see the verification record), so this needs a real-terminal click. Override logic is unit-pinned (N-T6).
- [x] **Persistence**: `notices.mode` survives restart via `claude-tui.json` (sibling keys intact); notices themselves are process-scoped by design (no log file).

## 16. API error rows (spec 2026-10-13) — executed 2026-10-13 (verification record: `~/Coding/Pi-Extension/specs/design/VERIFY-2026-10-13-cc-api-error-row.md`)

- [x] **Per-attempt rows**: a dead-endpoint model renders each failed attempt as `  ⎿  API Error: Connection error.` (baseline was bare `Error: Connection error.`).
- [x] **Long error fold**: a 400 with a long JSON body folds to `⎿  API Error: 400` + `... +19 lines (ctrl+o to expand)`; ctrl+o reveals the full wrapped body under the gutter.
- [x] **Off contrast**: after `/claude-tui` (off), new errors render the native bare red lines again.
- [x] **Resume replay**: `pi --session <id>` replays an old errored session with the CC rows.
- [x] **Interrupted / truncated**: dim `⎿  Interrupted · …` and the red truncated row are covered by the real-component matrix (A-T3) — the probe env has no working streaming model, per spec fallback.
- [ ] **Click-to-expand (fullscreen only)**: same pty limitation as cc-notices §15 — needs a real-terminal click on the `⎿  API Error:` row; the MouseRegion toggle is unit-pinned (A-T5).

## 17. Statusline in-process rendering (STATUSLINE-PERF-PLAN SP1–SP3) — executed 2026-10-25 (unit/parity evidence in test/statusline-renderer.test.ts; items below are the live-TUI checks)

- [ ] **Default row, zero fork**: `/claude-statusline on` (no custom command) renders the standard `~dir │ ◆branch ±N │ model │ Ctx p% (u/w) │ $cost` row; `ps` during an active turn shows no `bash -c`/`jq` children for the statusline (git status may appear at most once per 10s window).
- [ ] **Branch switch immediacy**: `git checkout -b other` in the session repo — the `◆` segment flips within ~1-2s (watchFile poll), no turn needed.
- [ ] **Dirty early refresh**: edit + `git add` a tracked file → `±N` updates within ~1-2s; a purely untracked new file may lag up to 10s (documented semantic).
- [ ] **Custom command path intact**: `/claude-statusline set 'echo hello'` shows the script output row; `/claude-statusline set ''`… is invalid — use `/claude-statusline on` to return to the bundled default (in-process).
- [ ] **forceScript escape hatch**: with `"statusLine": {"forceScript": true}` in `~/.pi/agent/claude-tui.json`, the default row renders via the bash script (needs jq) — byte-identical to the in-process row; flip back after comparing.
- [ ] **Coalescing (tick-level)**: message_end and agent_settled arriving in the same tick refresh once; cross-tick arrivals still refresh twice (both async dispatches) — visible as at most one footer repaint per same-tick pair.

## 18. /resume switch tool rows (spec 2026-11-03, channel phase + T7 snapshot) — executed 2026-11-03 (verification: specs/design/VERIFY-2026-11-03-resume-toolrows.md; live checks via rex-driven tabs)

- [x] **State A (forced prefs, the fix's target)**: with `"toolRows": true`, an in-process `/resume` (picker → select a session with tool calls) renders history rows CC — `⏺ read(...)` + `⎿  Read N lines (ctrl+o to expand)`; native fingerprints (`$ cmd` / `(N earlier lines` / `Took Xs`) absent. The history render happens while the entry is a **freshly re-instantiated** extension (pi re-runs loadExtension on switch) whose inherited phase snapshot is `window` — the T7 path.
- [x] **State B (auto + external owner)**: prefs key removed → switch renders history rows native **with no notice** (owner-detected auto-off is not the suspicious window — flag condition includes `toolRowsEnabled`; no false positive). The notice's positive path is unit-pinned (entry resolver wiring + RS flag lifecycle tests).
- [x] **State C (off regression anchor)**: `/claude-tui off` → a new read tool call renders the native bare row (phase `user-off` cannot be rescued by `forced`); `/resume` while off keeps history native and emits **no notice**; the post-switch re-enable restores CC chrome (footer/editor).
- [ ] **State D (/fork same window)**: `/fork` shares the switchSession → finishSessionReplacement → renderBeforeBind path with `/resume` (spec §1.1); the multi-level fork picker is not reliably pty-drivable (same class of limitation as §15/§16 click items) — mechanism-equivalent to State A, not key-by-key driven. `--session`/`-c` direct opens were regression-checked CC throughout the investigation.
