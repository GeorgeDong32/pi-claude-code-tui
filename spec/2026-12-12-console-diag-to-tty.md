# 报告：observation-pack 诊断行出现在 pi 输入框里

- **日期**：2026-12-12
- **状态**：根因已定位并复现；修复方案待讨论（见 §7、§8）
- **涉及仓库**：`pi-claude-code-core`（根因所在）、`pi-claude-code-tui`（同类调用点 5 处）
- **现象来源**：用户报告「observation 好像泄露到输入框里，是不是 OpenCV 的 log 或输出」

## 0. 结论

- **现象**：TUI 输入框里出现一行 `[observation-pack] fail-open for tool result: Content-addressed observation size mismatch for obs_<id>`。
- **根因**：`pi-claude-code-core` 的 observation-pack 用 `console.error` 输出 fail-open 诊断；pi 不给扩展提供日志通道，也从不重定向 stderr，所以这行字直接写进了终端。fullscreen 模式下 pi-tui 每帧都把真实的终端光标定位到编辑器的光标格（给 IME 用），这行字就正好打印在 `❯ ` 后面，直到那一行下次被重画才消失。
- **不是 OpenCV**：本机当天的会话记录、工具输出、observation 文件里没有任何 OpenCV / cv2 字样。「像 log」的是另一条刚被打包的 observation（某条命令的超长单行输出，单行 5–6.7 KB），它只是让人联想到 observation；泄漏的那一行与它无关。
- **这是一类问题**：core 运行路径有 37 处 `console.*`（15 个文件），TUI 有 5 处，任何一处触发都会同样打到屏幕上。
- **触发这条诊断的次级事件不是数据损坏**：那个 observation 对象文件曾被外部原地改写、字节数变短，内容寻址校验拒绝覆盖并 fail-open，行为正确。

## 1. 原始证据

1. **屏幕**：用 `rex capture` 抓 pi 所在 pane（cwd `~`，agent 正在运行），编辑器行是：

   ```
   ❯ [observation-pack] fail-open for tool result: Content-addressed observation size mismatch for obs_<id>
   ```

   约 10 分钟后（该轮运行结束）再抓，同一行恢复为 `❯ ▏`。期间没有用户清空输入框的记录。

2. **出处**（core，commit `db99e8d`）：
   - `extensions/economy/observation-pack/index.ts:165`
     `console.error(\`[observation-pack] fail-open for tool result: ${reason}\`)`
   - reason 文本来自 `extensions/economy/observation-pack/observation.ts:139-140`：对象文件已存在且 `existing.size !== observation.bytes` 时抛 `Content-addressed observation size mismatch for <id>`。

3. **不在输入框的真实文本里**：会话 JSONL 里该时刻之后的 user message 都是用户正常输入，没有包含这段文字的消息被提交——它是显示层面的产物。

## 2. 机制（四个环节，逐环证据）

1. **谁打**：`pi.on("context", …)`（`index.ts:140`）。pi 的 `ContextEvent`「Fired before each LLM call」。处理器对每条还没 `stored` 的 tool result 调 `ports.store(...)`；失败时把 `error.message` 推进 `failOpenReasons`（`projection.ts:97,155`），随后逐条 `console.error`（`index.ts:165`）。因为失败的 id 不会进入 `state.stored`，**只要那条消息还在上下文里，每次 LLM 调用前都会再打一次**（一轮含 N 次工具调用的运行 ≈ N+1 次）。
2. **写到哪**：pi 1.10.0 的 `ExtensionAPI` 没有 logger / diagnostics 方法（`core/extensions/types.d.ts` 里搜 `log*` / `diagnostic` 只有注释）；pi 不 patch `console`，stderr 从未被重定向（唯一的接管是 `core/output-guard.js` 的 `takeOverStdout()`，把 **stdout** 写转给 stderr，不碰 stderr）。所以 `console.error` = 写 pi 进程的 stderr = 用户的 tty。
3. **为什么正好在输入框**：fullscreen 模式用 `TuiAltScreen`。每帧结束时（`pi-tui/dist/tui-alt-screen.js:1565-1567`）它执行 `\x1b[{row};{col}H` 把真实光标移到 `extractCursorPosition` 得到的位置——即焦点编辑器的 `CURSOR_MARKER` 所在格，再 `?25h` / `?25l` 显示或隐藏。任何同 tty 的 stray 输出都从这个格子开始打印，也就是 `❯ ` 的后面。
4. **为什么留着 / 何时消失**：差分渲染只重写虚拟内容变了的行（`tui-alt-screen.js:1560`：`screen[row] === this.previousScreen[row]` 则跳过，重写时先 `CSI 2K`）。pi-tui 不知道屏幕被别人写过。编辑器行的虚拟内容随光标闪烁（530 ms）在「亮 / 灭」间变化，所以下一次闪烁重画就把这行擦掉；但运行中每次 LLM 调用前又打一次，用户看到的是「一直在闪现」。

## 3. 复现（不调模型）

- pty 里启动 pi 1.10.0 + 已安装的 TUI 扩展（`-e …/claude-code-tui.ts`，`--offline --ne`，100×24），外层用
  `zsh -lc "( sleep 9; echo '[observation-pack] fail-open for tool result: STRAY-DIAGNOSTIC-LINE' > /dev/tty ) & pi …"`
  让同一 tty 上的另一个进程在第 9 秒写一行。
- 回放屏幕，采样编辑器行：

  | 时刻 | 编辑器行 |
  |---|---|
  | +0.1 s | `❯` |
  | +0.2 s | `❯ [observation-pack] fail-open for tool result: STRAY-DIAGNOSTIC-LINE` |
  | +0.4 s | `❯ ▏` |
  | +0.6 s ~ +2.0 s | `❯ ▏` / `❯`（正常闪烁） |

  与用户屏幕上看到的位置、形态完全一致。

## 4. 已排除

| 假设 | 结论 | 依据 |
|---|---|---|
| OpenCV / 其它子进程往 tty 写 | 否 | `ps` 列出所有 pi 所在 tty，只有 `zsh` + `pi`；core 的 bg-shell 任务用文件 fd（`bg-shell/launch.ts:136` `stdio: ["ignore", fd, fd]`）；当天会话 / 日志 / observation 文件无 `opencv\|cv2\|objc[\|WARN:0@` |
| 渲染行超宽把内容顶进输入框 | 否 | 把那条 18 KB / 11 行、单行 6.7 KB 无空格的 observation 喂给 `ccResult`：60 / 120 / 200 列下折叠 3 行、展开 106–370 行，0 行超宽，重渲染逐字节稳定 |
| 当天升级 pi 1.10.0 引入 | 否 | `tui-alt-screen.js`、`stdin-buffer.js`、`components/editor.js` 在 1.8.0 → 1.10.0 字节一致；问题与 pi 版本无关，任何版本都成立 |
| 当天的编辑器 gutter 改动 | 否 | 复现用的是同一份代码，且机制在 pi-tui 的光标定位，不在编辑器排版 |
| observation 对象被 core 写坏 | 否 | 见 §5 |

## 5. 触发这条诊断的次级事件（size mismatch 的来历）

- `obs_<id>`：ledger 三条记录（12-11 06:09:06Z full、06:09:21Z full、06:12:56Z placeholder）都是 `originalBytes: 13774`；磁盘文件 13324 字节，mtime 12-11 14:26（本地）。
- 该对象文件曾被外部原地改写导致字节数变短（会话记录能对上改写的时间；改写过程与本报告无关）。
- 所以：id 由 `toolName\0toolCallId\0contentHash` 派生（`observation.ts:106`）不变，但文件内容被改短了 450 字节；之后每次重投影 `ensureStored` 都因大小不符拒绝覆盖 → fail-open（模型拿到全文，损失的是节省量，不是正确性）。
- 范围：`<session-dir>/<cwd-key>/observation-pack/` 下 110 个对象，只有这 1 个与 ledger 不符。
- **更正**：排查过程中曾口头推断为「CRLF → LF、少 450 = 行数」，这是错的（450 与 LF 计数相等是巧合），真实原因是外部原地改写。

## 6. 影响面

- **core**（37 处 / 15 文件，运行路径，不含测试）：

  | 文件 | 处数 | 典型内容 |
  |---|---|---|
  | `economy/observation-pack/index.ts` | 5 | fail-open、no persistent session directory |
  | `modes/profiles.ts`、`modes/index.ts`、`modes/classifier-client.ts`、`modes/auto-engine.ts` | 各 4 | 配置读写失败、loop-guard failed open、classifier 调试 |
  | `modes/permissions-loader.ts` | 3 | Failed to read/write permissions |
  | `review`、`compaction`、`action-fusion`、`config`、`plan`、`web-gov`、`goal`、`bus`、`bg-shell` | 各 1–2 | 各种 failed open / 降级提示 |

  其中有不少是正常运行就会走到的路径（写配置失败、监听器抛错、compaction 警告）。

- **TUI**（5 处）：`claude-code-tui.ts:47/60/91/131`、`lib/replica-session.ts:297`（`enable failed and rolled back`、`subagent … drawing fell back`、`pi >= 1.0.1 required`）。`docs/manual-verification.md` 还把「查 console 的 `[claude-tui] subagent fleet drawing fell back`」当排障手段。
- **测试面**：core 有 7 个测试文件、16 处 stub 了 `console.*` 来断言这些输出，换 sink 时要同步改。

## 7. 修复选项

pi 没有 logger API，只能在我们自己的包里收口。

| 选项 | 做法 | 优点 | 代价 |
|---|---|---|---|
| **A. 文件日志 sink（建议）** | 两个包各加一个几行的 `diag`（`diag.warn/error(msg)`），追加写 `~/.pi/agent/logs/<包名>.log`，永不写 stdio；把 42 处调用点机械替换；测试里的 console stub 改成读 sink；文档里「查 console」改「查 log」 | 一次解决整类；诊断可追溯（带时间戳）；不刷屏 | 用户失去「碰巧在屏幕上看到」的渠道；需要记得去看 log |
| B. 走 notice 通道 | fail-open 等以 warning / info notify 进 CC notices，在输入框上方正经渲染 | 用户当场可见 | 同一原因每次 LLM 调用重复，必须做去重；37 处都进通知会很吵；TUI 规则 8 要求本包反馈只用 info 级 notify |
| C. 只改 observation-pack | 三个 `console.*` 改成追加 ledger 事件（ledger 本来就是审计通道） | 改动最小，与「查 ledger」的既有习惯一致 | 其余 39 处仍会打到屏幕上 |
| D. 上游 | 请 pi 捕获 / 重定向扩展的 console | 治本，惠及所有扩展 | 不在我们掌控内，时间不定 |

A + C 可以并存（ledger 记审计事件，log 记其它诊断）。B 更适合「用户必须知道」的少数事件。

## 8. 待讨论的问题

1. sink 选 A（文件）还是 B（通知），或 A 为主 + 少数关键事件走 notice？
2. 日志路径约定：`~/.pi/agent/logs/pi-claude-code-core.log` 与 `…/pi-claude-code-tui.log` 分开，还是共用一个 `extensions.log`？（两包不能互相 import，只能约定路径。）
3. 范围：一次替换全部 42 处，还是先 observation-pack + TUI 的 `enable failed`？
4. §5 的次级事件是否值得处理：observation 对象被外部改写后，这条 fail-open 会在该消息留在上下文期间每次 LLM 调用重复一次（进 log 后也会重复刷行）——要不要对同一 reason 去重，或让内容寻址校验在「文件被外部改过」时换一种不重试的处理？
5. 是否同时给 pi 提上游 issue（扩展的 console 输出会破坏 TUI）？

## 9. 环境

- macOS，Rex 终端；`tuiMode: fullscreen`；pi 1.10.0（当天 18:49 安装），出问题的会话 20:13 启动。
- TUI 扩展：已安装副本 `9bbfd21` / `4c1398fc`（二者对运行时等价，后者只升 devDeps）；core 已安装副本 `db99e8d`。
- 出问题的 pi 会话：`<session-dir>/<cwd-key>/<会话文件>.jsonl`；observation 库：`<session-dir>/<cwd-key>/observation-pack/<session-id>/{ledger.jsonl,objects/}`。

## 10. 未验证的点

没有在「agent 运行中」的状态下做 pty 复现（那需要真实模型调用）。「运行中每次 LLM 调用前重打一次」是读代码得出的（`pi.on("context")` + `state.stored` 不记录失败 id），与用户屏幕上「运行时可见、运行结束后消失」的观察一致。
