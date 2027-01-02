# Manual Verification Checklist

> Context for what each item is testing lives in [ARCHITECTURE.md](ARCHITECTURE.md)
> (§4 rendering takeover, §5 statusline protocol).

Automated tests pin the data layer (cc-rows golden, status-snapshot, host-status)
but rendering is inherently visual — `node --test` cannot see a frame advance or a
resize artifact. Run this in a real terminal with the extension installed. Each item notes
what the code path is and what "broken" looks like, so a failure can be triaged
without re-deriving the design.

Setup: pi with this extension enabled, ideally alongside pi-permission-modes ≥ 2.7.0
(for item 5). Use a real project with a git repo so usage stats accumulate.

## 1. Spinner frame advance (working state)

Send a prompt that takes ≥5s (e.g. "write a file with 200 lines, slowly").

- [ ] The working spinner frames cycle (braille/verb animation advances), not a
      static glyph.
- [ ] The rotating working verb comes from the live `setWorkingMessage` /
      `indicator.setMessage` rotation — different verbs over a long turn,
      not one verb for the whole turn.
- [ ] When the turn completes, a `✻ <verb> for <duration>` line appears in the
      status widget (bottom), **not** injected into the chat transcript.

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
- [ ] A wrapped input row keeps its last cell at any width: paste a line longer
      than the box (ASCII and CJK) and check that no character is clipped at the
      right edge, with the cursor parked at the end of a full row too — also
      after `/settings` changes the editor padding.

## 4. Usage row (status-snapshot)

After at least one completed turn with token usage:

- [ ] The usage segment (tokens / cost / duration per UsageTracker) appears in
      the status row and updates at `message_end` — i.e. right when the turn
      finishes, without a full re-render flash of the transcript.
- [ ] It does **not** update mid-stream per token (streaming frames leave it
      alone; only message_end/session_start refresh it).

## 5. pm capability bridge (with pi-permission-modes installed)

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

## 6. Tool-call rows (visual spot check of the golden layer)

Trigger a tool call (edit/bash) that needs approval and one that runs:

- [ ] Tool-call rows match the CC visual grammar (verb-colored title,
      expandable body via ctrl+o or the keyText("app.tools.expand") fallback).
- [ ] Expanded body renders monospaced content with no width overflow at the
      terminal edge.

## 9. Statusline (CC-compatible external script)

Requires bash + jq. Toggle with `/claude-statusline`; the bundled default
script renders `~dir │ ◆branch dirty │ model │ Ctx p% (u/w) │ $cost`.

- [ ] Default (statusline off): the belowEditor area shows exactly the
      mode/hints row (no blank rows, no duplicates).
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
- [ ] Prefs: toggle **Tool rows** (via `/claude-tui`) and `/claude-statusline` in one session,
      restart — both survive in claude-tui.json, neither key wiped.
- [ ] Force-mode obs_recall row (**Tool rows → on** in `/claude-tui`, then trigger an
      obs_recall): the call row reads `⏺ obs_recall(obs_xxxx · +N.NKB)` —
      the summary format from the callArgsFor table. Broken looks like the
      raw `@bytes` offset format returning.
- [ ] Skill expansion gutter: trigger a skill, expand (ctrl+o) — ONE ⎫
      gutter on the first body row, continuations aligned with 5 spaces,
      same shape as tool-result blocks.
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
      with ❯ (both live in lib/cc-markdown.ts — visually unchanged).

Broken looks like: statusline row flickering on every keystroke (per-frame
spawn — regression of the debounce); blank row between script rows and the
hints row; toolRows/statusLine keys overwriting each other in the prefs
file; badge overlapping wide CJK output.

## 10. Subagent Fleet 底栏（展示 seam）

前置：pi-subagents 装上 presentation-seam 分支（≥ 7ce8518），本包 ≥ a785ccb。

- [ ] 底栏外观与本仓库 CC 视觉语言一致：`● main` 实心标记、agent 空心 `○`、树分支 `├─/└─` 明确父子、右侧紧凑 `tok·time`（如 `8.1k·16s`，dim）。
- [ ] 无原生折叠摘要行（"N active agents · ↓/← to inspect"）——那是无 CC-TUI 时的原生形态；出现即说明 bridge 未注册（查 `~/.pi/agent/logs/pi-claude-code-tui.log` 里的 `[claude-tui] subagent fleet drawing fell back to native`；`PI_CODING_AGENT_DIR` 设了就查 `<该目录>/logs/`）。
- [ ] 默认展开；`↓`/`←`（编辑器空且聚焦）进入选择：`>` 箭头原位替换标记列，行与右列不跳列；`↑` 在顶部退出；Enter 开 inspector（main 上 Enter 退出）；Esc 退出。
- [ ] 超行预算：>6 行时出现 `↓ N more`（滚动后 `↑ N more`），选中项始终可见。
- [ ] 40/60/80/120 列与极窄 20 列：无异常、无错位；窄宽度先保标记与身份，token/time 退让。
- [ ] `/claude-tui off` → 底栏立即恢复原生形态（折叠摘要行 + 交互时上游样式）；`/claude-tui on` 再开 → CC 底栏回来。
- [ ] workflow 底栏：wrapper 行右侧 "usage on child rows"、phase 行（`● Tasks · …`）、完成 lane `✓ name · complete · 8s · ↓ N window · M spent`。
- [ ] **async widget**（`subagent-async` 下方面板，多开后台任务时可见）：CC 视觉语言——`● subagents · background` 头、树连接符 `├─/└─`、detail 行 CC `⎿` gutter、折叠态单行 `● subagents (N/M running, …)`；`/claude-tui off` 后回到原生 `⠋ Async agents · background` 形态。极窄终端（<22 行）下是原生渐进卡片（v1 已知降级，见 spec/notes/async-surface-plan.md）。
- [ ] 对应 async 树被 Fleet 完整覆盖时折叠（coverage），不完整时保持双显——中途 resize/展开不应闪烁丢行。

## 11. 子代理镜像（Inspect 分屏）

前置：装了 `pi-rex-inspector`，本包装在 `<agent dir>/git/…/pi-claude-code-tui` 且含 `mirror/`；pi-subagents 有一个进行中或刚结束的 async run。

- [ ] 对子任务按 Enter（inspect）→ 右侧分屏是 CC 头图 + 子任务的 `❯` 任务条 + CC 工具行，不是 pi-subagents 的纯文本看板；编辑器下方一行只有这里有效的按键（`enter steer · opt+enter queue · /stop · ctrl+t thinking · ctrl+o tools · ctrl+d quit`），没有 `! for bash mode` 那串。
- [ ] 子任务在跑时，编辑器上方的状态行是转圈动词 + 计时（如 `✻ Cooking… (1m 20s)`，每 200 ms 走一格），右侧是子任务的 `模型·thinking│Ctx p%│$费用`；工具行的圆点在转，结果到达后变成 `⎿` 结果槽。
- [ ] 子任务一轮结束、等待中：状态行左边变成 `✻ <动词> for <时长> · <HH:MM>`（dim），对话里这一轮的回复下面也有同一行。
- [ ] 允许 steer 的 run：输入一句话回车 → 出现自己的 `❯` 条；子任务在长工具调用里时，状态行括号里先出现 `· 1 steer pending`；它读到并回答后，回答流进镜像，包装过的回显不重复显示。
- [ ] `option+enter` → `❯` 条下方出现 `(queued for the next turn boundary)`。
- [ ] `/stop` → 子任务停住，状态行变成 `✻ Run stopped · <时长> · read-only`，按键行变短（`read-only · …`）。`/model` 等其余斜杠命令被拒绝：`mirror: only /stop is available here`，命令本身没有执行。
- [ ] 只读 run（policy 不允许 steer/stop）：状态行括号里带 `· read-only`，输入任何文字回车只得到说明，不发消息。
- [ ] run 结束后再输入：`The run is complete; nothing to steer.`，没有回合开始。
- [ ] 分屏里没有跑 statusline 脚本（活动监视器里没有本包的 statusline 子进程）。
- [ ] `ctrl+d`（空编辑器）关 pane，不影响 run；绑定文件 `<async dir>/inspectors/rex[-N].json` 被清掉。

## Executed verification ledgers

Dated records of past verification runs (lifecycle, core tool display, usage numbers, core-bus handoff, notices, API error rows, in-process statusline, /resume tool rows) live in [archive/manual-verification-ledgers.md](archive/manual-verification-ledgers.md); they are history, not a checklist.
