# Changelog

## Unreleased

### Changed
- **顶层命令收口为 3 个（`/claude-tui`、`/claude-statusline`、`/notice`）**：删除 `/claude-tools`、`/claude-view`、`/claude-footer`、`/claude-verb` 四个顶层命令。工具行（`auto|on|off`）、视图模式、原生 footer 完整保留在 `/claude-tui` 面板与 `claude-tui.json`；面板移除「Reroll spinner verb」项（`ReplicaSession.rerollVerb` / `RunStateMachine.rerollVerb` 死代码一并清理）。`setToolRows` 不再接受无参切换（面板只给 `auto|on|off` 三个显式选项），提示文案统一指向 `/claude-tui`。

### Added
- **简洁模式（Compact Tool Grouping Mode，默认开启）**：连续的探索/编辑/校验类工具调用（`read` / `grep` / `find` / `ls` / `edit` / `write` / `notebook_edit` / 图片读取 / `obs_recall` / `session_recall` / `memory_consolidate` / observation pack / MCP / `codemode` / `bash`（含失败结果）等）折叠为一行 dim 汇总（多工具收口后为 CC 风格两格缩进、无圆点：`  Searched 2 patterns, read 4 files, edited 1 file, wrote 1 file, ran 2 commands (ctrl+o to expand)`，类别计数按固定顺序、MCP server 去重封顶 `+K`）；组内只有 1 条时直接压成单行紧凑视图，保留目标与精简指标（`⏺ Read src/a.ts · 120 lines`、`⏺ Edit src/a.ts · +4/-2`、`⏺ Write src/a.ts · 38 lines`、图片读取 `· image`、`⏺ Bash(pnpm test) · 1.8s`），不做 `Read 1 file` 式计数黑盒。活跃组底部有 1 行 `⎿` 实时提示（600 ms 防闪烁；`bash` 运行超 2 s 追加耗时），组收口立即移除。CC-owned 的失败调用也进组：活跃组任一成员失败时呼吸圆点变红；单条失败调用渲染为红色 `⏺ … · failed`，点击 / `Ctrl+O` 展开完整原生错误卡。`subagent*` / `ask_user_question` / 让路给第三方的工具永远独立显示并作硬分组边界；跨轮隐藏的 `✻ Thinking…` 占位被透明吸收（`Ctrl+T` 展开即还原）。fullscreen 下点击汇总行单组展开（`▾ … (click to collapse)` 收起头，透传子组件鼠标坐标精确映射），`Ctrl+O` 全局展开/收起并清空单组覆盖。实现为纯显示层投影：`extensions/lib/cc-tool-group.ts`（零宿主运行时依赖的纯分组引擎，`@tanstack/oracles` 七条法律 `test/cc-tool-group.oracle.ts` 全绿）+ `extensions/lib/cc-chat-compact.ts`（`PrototypeMethodAdapter` 幂等包装 `setHiddenThinkingLabel` / `addMessageToChat` / `showLoadedResources` / `setToolsExpanded`，在 live `chatContainer` 实例上挂自有 `render`/`handleMouse`，绝不改 `children` 数组，任何异常回退原生渲染；`/reload` / `/claude-tui off` / `session_shutdown` 彻底还原可重复）。子代理镜像分屏（`mirror/cc-subagent-mirror.ts`）给 `tool`/`thinking` 渲染组件附着只读 `cc-tui.mirror.itemMeta` 元数据，与主会话共用同一套引擎；`/claude-view compact|detailed`、`/claude-tui` 面板新增 `View mode` 项，`viewMode` 持久化到 `claude-tui.json`（默认 `compact`）。`cc-rows.ts` 仅新增 `cc-tui.ccTakenOver` 只读标记与 `compactResultMetric` 指标辅助；pi-claude-code-core 自绘的 `obs_recall` / `session_recall` / `memory_consolidate` 在 detailed 模式仍用 core 的富渲染器，只在 compact 投影里整卡折叠。`ccCall`/`ccResult` 既有输出零改动（golden 全绿）。
- **Session Loop footer pill（core `CoreSnapshot.loop` 的纯显示联动，LOOP-UI-01）**：core 发布会话 loop（`/loop` 定时循环）时，底栏 hints 行在 bg shell pill 之后渲染 loop pill——有活跃任务显示 `· ⟳ 1 loop (4m)`（accent，剩余时间 `<1m`/`Xm`/`Xh[ Ym]`/`Xd`），只有暂停任务显示 `· ◐ 1 loop paused`（warning）；无 loop 通道（旧版 core）或畸形数据一律无 pill、不抛错。`extensions/lib/core-bus.ts` 新增 `readCoreLoop` 纯读取，`host-status.ts` 的 `HostState.loop` 由 `readHostState` 统一读入，`cc-status-line.ts` 新增纯函数 `formatLoopPill` 并入 `footerLineText`（与 bg pill 同样的 typing 退让与宽度截断保护），`replica-session.ts` 把 `host.loop` 传入 status frame、订阅 CoreBus 变化时按值检测重绘，并在有活跃 loop 时挂一个 15s `.unref()` 刷新（让分钟级倒计时平滑推进，通道空了或会话释放即清除）。unit、oracle（`status-frame.oracle.ts` footer-content 法律纳入 loop pill 的活跃/暂停/空态/typing 退让/畸形数据形态）与宽度法律同步更新。
- **子代理镜像（Inspect 分屏）**：新增 `mirror/cc-subagent-mirror.ts`（不在 `extensions/` 下，普通会话不加载）。Inspect 插件发现本包后，用父会话同一个 pi 在分屏里起镜像：tail 子任务的 `session.jsonl`，用本包的用户条、Markdown 正文和 `ccCall` / `ccResult` 工具行原样重画，工具结果到达时从转圈翻成 `⎿`，每轮结束留下与主界面同款的完成行。编辑器上方是主界面同款的状态行——子任务在跑时转圈计时（有未读 steer 时附在括号里），等待时显示上一轮的完成行，结束后显示 run 的结果和耗时——右侧是子任务的模型、thinking 等级、上下文和费用；编辑器下方只列这里有效的按键。`Enter` = steer、`option+enter` = follow-up、`/stop`，能不能发由 run 的 authority policy 决定，run 结束后只读。插件找不到本包时仍回退 pi-subagents 自带的 runner。
- **外部停靠（`extensions/lib/external-dock.ts`）**：别的扩展可以替本包画状态行和底栏——在 globalThis 的版本化符号键上发布 `{ version: 1, instance, renderStatus, renderFooter }`。本包画这两行前先问它：有就画它给的行、不启动 statusline 脚本；没有、版本不对或它抛了，就和没有停靠时一模一样。主会话不受影响；law 在 `test/external-dock.oracle.ts`。

### Fixed
- **Windows 兼容加固（工具链 + 运行时）**：`pnpm run check` 改用 `process.execPath` 跑 TypeScript 的 JS 入口（`.bin/tsc` 是 sh 脚本，Windows 起不来）；两个 lint 脚本把 `relative()` 结果归一为 `/`，路径规则在 Windows 上不再失效；`formatCwd` 只在路径边界处缩写（`/Users/gd` 不再把 `/Users/gd32/proj` 写成 `~32/proj`），Windows 路径大小写不敏感，Git Bash 的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`；工具输出的 CRLF 在进渲染前归一为 LF（之前每行末尾的 `\r` 会把该行从头覆盖），`git status` 的 CRLF 输出不再把空行计为脏文件；`readImageBytes` 认 `~\`；diag 日志轮转在旧 `.1` 被占用时删掉再试一次。
- **statusline 外部命令不再硬编码 `bash -c`**：改在 pi 为自己的 shell 工具解析的 shell 里运行（settings.json 的 `shellPath`，否则平台默认 bash，Windows 上即 Git Bash）。此前 Windows 上 PATH 里若只有 WSL 启动器存根 `bash.exe`，命令会被送进 WSL 而以 exit 127 失败，常驻错误行永不消退；解析不到 shell 时按 spawn 失败处理（3 次后出错误行），不再抛进 pi。
- **强制工具行模式（`toolRows: true`）下，pi-subagents 的其余 typed 工具的结果行不再被压成 3 行预览**：上游 post-v0.90.0 把 `subagent` 拆成九个工具并各自渲染 `⎿` 结果槽与 live 卡片，而让路规则只豁免了 `subagent` 一个名字；现在整个 `subagent…` 命名空间的结果行都让给 pi-subagents（调用行仍由本包接管）。
- Fleet 花名册的顶层 agent 行现在显示模型与 thinking 等级（如 `reviewer (glm-5.4 · thinking high)`，dim，紧跟在 agent 类型之后、label 之前），并且不再把 label 硬截到 20 个字符：宽屏完整显示，超出终端宽度才截断，截的是 label 的尾部——模型信息和右侧的 `tokens·elapsed` 不受影响。宿主把 async step 的 label 拼成 `<label> (<agent>)`，行首已经显示 agent 时，结尾重复的 `(agent)` 不再显示。
- **诊断不再打进输入框**：扩展里的 5 处 `console.warn`（`enable failed and rolled back`、subagent 绘图回退、pi 缺 `showError` / `addMessageToChat` / `registerToolRenderer`）直接写到 stderr，而 fullscreen 下 pi-tui 每帧把真实光标定位到 `❯ ` 后面，所以这一行会出现在输入框里，直到该行下次重画才消失。现在它们追加写 `~/.pi/agent/logs/pi-claude-code-tui.log`（跟随 `PI_CODING_AGENT_DIR`）。
- 状态行不再在下一轮开跑的瞬间显示上一轮的工作统计：core 写在 `globalThis` 的旧别名 `__pmWorkingStats` 从不清除，而版本化来源（`__piClaudeCodeCore` / `__piPermissionModes`）说「没有统计」时读取器还会回退到它。现在有版本化来源就以它为准，旧别名只在没有任何版本化来源时才读。
- 编辑器每个满行的最右一列不再被吃掉：pi 挂载自定义编辑器、应用设置或在 `/settings` 里改 padding 时，会把它自己的 `paddingX`（默认 0）复制过来；原来按 `paddingX: 1` 排版再加两列 `❯ ` 的做法此时每行超宽，折行处丢一个字（CJK 同样），满行行尾的光标也被截。现在先把两列 gutter 从宽度里扣掉再排版，`setPaddingX` 被吸收；用户输入开头的空格不再被吃掉；边框按整宽重画。
- 编辑器菜单打开时鼠标点错行：菜单画在输入框上方，而点击命中仍按「菜单在下方」算——点正文会应用一个补全项，点菜单项只是移动光标。现在两段行号各自换算，列坐标扣掉 gutter。
- pi-subagents 展示桥：host 还没应答时会话又切换（两次 `start`）后，第一个探针定时器不再留着——之前 READY 已到、注册还在进行，250 ms 后它仍把状态翻成 `no-host`。现在 `probe()` 先清掉上一次的等待。
- pi-subagents 展示桥：已停止的桥（`stop` 之后）收到协议版本不符的 READY 时不再回调 `unsupported`——off 状态对总线上的一切事件静默（之前协议检查排在 off 检查前面）。
- 会话 `enable` 的 setup 抛错时，回滚现在也还原 pi 自己的 footer、两个 footer widget 和编辑器组件（之前只有 `disable` 还原）：已启用的会话重新 enable 失败、或 statusline 源创建失败时，旧会话的 footer 不再留在 TUI 里。
- **窄终端下漏截断的四行**（property 测试抓到）：被截断/中断的回复行、展开的通知明细与展开的 Skill 正文（都走 gutter 折行）在宽度 < 15 时比终端宽；启动头在宽度 < 24 时返回不截断的 `Pi v…`；展开通知的标题行不截断。现在都截到行宽。
- 编辑器在 ≤ 2 列且含 ZWJ emoji 的文本上不再栈溢出：pi 自己的编辑器在「一个字比一行宽」时会无限折行；`CodexStyleEditor.render` 遇到这种布局失败时按 10 列排版再截断，仍不抛。
- 会话释放时仍在重试的压缩静默定时器（`onCompactionStart` 的 hush 循环）被取消，不再去碰已释放的 TUI；压缩结束/失败也结束它。
- `session_shutdown` 时销毁 pi-subagents 展示桥的事件监听（同一 runtime 内的 disable/enable 仍只 stop）；已停止的桥不再转发上游诊断。
- statusline：输入在防抖窗口内回到已显示的状态时取消待执行的重跑，不再多起一个进程；spawn 失败（无 pid，如 ENOENT）后的 `error` 事件不再安排 750ms 的 SIGKILL 升级。
- packed-refs 里的分支识别兼容 SHA-256 仓库（40–64 位哈希）。

### Changed
- devDeps `^1.10.0` → `^1.12.0`（pi-ai / pi-coding-agent / pi-tui，跨 1.11.0）。**零适配**：pi-tui 的 dist 1.11.0 → 1.12.0 逐字节一致；pi-coding-agent 的 seam 里只有 `interactive-mode.js` 变了（Radius MCP 安装提示的文案与 `compareProviders` 的 import 位置），三个 notice tap、页眉 / 页脚槽和编辑器 padding 的复制都没碰。`themes/claude-code.json` 经 1.12.0 自己的加载器与 schema 校验通过并确认生效（未知 token 仍被拒绝）。
- 不再写 `globalThis.__ccTuiActive`：core 自 v0.2.0 起优先读 `__piCcTui.active`，这个别名没有只认它的读者。
- 编辑器的补全菜单行缩进两列，与正文对齐。
- 已完成的工具行按宽度缓存布局：pi-tui 每帧重渲染整段对话，之前 50 行已完成工具行每帧 388 µs，现在 0.5 µs。运行中的行仍每帧跟随时钟。
- 启动头每次渲染按（宽度、动画帧、模型、effort、cwd）缓存：动画结束后的稳态帧从 ~300 µs 降到 ~0（头图 + 50 行工具行 + 状态/底栏的一帧 p95 从 ~330 µs 降到 ~21 µs）。
- 会话构造只读一次偏好文件。

### Added
- pi-subagents typed 工具的 CC 调用行：`subagent_status(abcdef12)`、`subagent_steer(abcdef12 · fix the tests)`、`subagent_stop(interrupt abcdef12, zzzzzzzz)`、`subagent_wait(all · 30s)`、`subagent_workflow(review.mjs)` 等；`subagent` 的并行批次 `tasks` 按 workflow lane 的方式读（`scout+writer+reviewer · 任务 · +1`）。
- `lib/diag.ts`：诊断文件 sink（单行 `ISO 时间 [pid=N] [level] 消息`、换行转义、超 2 MiB 轮转到 `.log.1`、任何文件系统失败都静默，永不回退到 stdio）；`pnpm run check` 新增 `no-console-in-runtime` 规则，`extensions/` 下出现 `console.*` 即失败。
- 三组 oracle（`@tanstack/oracles`）：`test/pi-proto-adapter.oracle.ts`（原型补丁的安装/交接/还原/degrade，3 条定律）、`test/subagent-presentation.oracle.ts`（pi-subagents 桥的注册握手：状态轨迹、至多一个注册、请求与回调、监听生命周期、永不抛错，5 条定律）、`test/replica-session.oracle.ts`（会话生命周期：host 复原、定时器与压缩静默重试、shutdown 释放、永不抛错，4 条定律）。**各抓到真缺陷**：桥——两次 `start` 后孤儿探针定时器把状态翻成 `no-host`、已停止的桥对异构协议的 READY 仍回调 `unsupported`；会话——setup 在 footer 装好之后抛错时回滚不还原 footer/组件/编辑器。顺带删掉三处冗余分支（桥的构造函数不再提前订阅——第一次 `start` 才订阅；会话 `enable` 无条件先 `release`；`release` 的早退条件去掉永假的定时器项）。gap check 的 `--source` 扩到这三个源文件；所属函数内突变体 273 个，235 个被定律杀死，剩余 38 个与三条 open question 的归类见 spec。单测的会话 harness 抽到 `test/support/replica-session-harness.ts`（带一次性故障注入与 `hostState()`）。
- property 测试再加一条：编辑器在 5–200 列的任意宽度下，帧上能读回用户输入的每一个字符（ASCII / CJK 混排）。
- `test/render-invariants.property.test.ts`：所有 CC 渲染入口（工具行、结果行、obs 打包行、终止行、通知行、后台任务行、状态/底栏行、子代理 fleet/async 帧、启动头、Skill 行、编辑器）的 property 测试——固定种子、fast-check 生成极端宽度/CJK/组合 emoji/畸形 ANSI 与 APC 序列，断言永不抛异常且每行不超终端宽。
- `node --expose-gc scripts/bench-runtime.mjs`：运行时成本门禁（加载堆增量与耗时、80 条折叠结果常驻、稳态单帧 p95、statusline git 段 3 秒空闲 CPU），超阈值退出码 1。

## 1.11.5 (2026-12-07)

### Fixed
- **窄终端 / 分屏不再崩 TUI**：工具行（含超长 MCP 工具名、`↳ then_run` 行）、工具结果的计数行与 `Read N lines` / `Read image` / `(no content)` 行、Skill 行现在都截断到行宽。之前只要行比终端宽，pi-tui 就会在下一帧抛 `Rendered line exceeds terminal width` 并停掉 TUI。20 列下 `... +2 lines (ctrl+o to expand)` 这一行现在被截到 20 格（原来超宽 13 格）。
- statusline 的用量不再停在倒数第二条消息：`message_end`（pi 此时还没把最终消息写进 branch）与 `agent_settled` 同一 tick 到达时，被合并掉的这次刷新会在 tick 结束后补一次，带着最终用量。
- statusline 跟随会话目录（`ui.cwd`）：默认的进程内渲染、传给脚本的 `workspace.current_dir`、脚本进程的 cwd 之前都是 pi 进程的启动目录，而启动头显示的是会话目录。
- 同一仓库有多个 statusline provider 时（如同仓不同目录的会话先后启用），销毁其中一个不再拆掉其余 provider 的 HEAD/index 监听（`fs.unwatchFile` 现在带 listener）。
- pi-subagents 展示桥：host 异步应答时每次启动只注册一次（之前探针与常驻监听各注册一次）；握手途中停用，晚到的 host 句柄会被释放而不是漏在宿主里。
- 偏好保存：每次保存用进程内唯一的临时文件，替换失败时删掉；多个 pi 进程同时保存不再争用同一个 `.tmp`。跨进程的最后写入者覆盖仍然存在（读-改-写无锁）。
- 退出时的通知转储改为读全局通知中心，不再持有第一个会话（`/reload` 后旧会话可被回收）。
- 编辑器失焦后的第一帧停掉 blink 定时器，重新聚焦的第一帧恢复（之前每 530ms 空转，只是不重绘）。
- API 错误行主题的 `bold` 改成真正的粗体转义（之前把样式名当颜色名传给 `theme.fg`；该属性目前无人调用）。

### Changed
- 折叠的工具结果按需从结果原文切片渲染：只折要显示的行，其余行只计行数（在着色后的行上计数，与原算法 116,550 组随机输入逐字节一致）；渲染器在两次渲染之间不持有任何派生文本。实测（着色主题、5000 行代码输出）：首次渲染 11.5ms → 10.5ms，resize 14.4ms → 10.8ms；80 个千行折叠结果的边际常驻 ≈100 KB（1.11.4 之后的中间版本是 10 MB），由 `test/cc-result-memory.test.ts` 守住。
- obs_recall 结果不再为显示克隆整段文本：头行与正文起点以切片描述。通知环在入队处截断超长消息（单行摘要与命令指针仍读全文）。展开的 Skill 行在渲染时才切分正文。

## 1.11.4 (2026-12-06)

### Added — oracle test harness (`@tanstack/oracles`)
- `test/cc-status-line.oracle.ts`：第一条 oracle，拥有状态行/页脚布局的宽度契约（行宽不超、不抛、右侧存活、有空间就右对齐、挤压保序、无右侧不补空格、badge 有空间就靠右）；`pnpm run test:oracles` 跑它（CI 同），`pnpm run gaps` 做变异 gap check。依赖 `@tanstack/oracles`（preview）、`fast-check`、`vitest`，oracle 文件用独立的 `vitest.oracle.config.ts`，不并入 `node --test` 套件。

### Fixed
- 自定义 statusline 脚本输出的行现在会被截断到行宽（带 `…`）：之前原样进入页脚，行比终端宽时（窗口缩窄、分屏、长分支名）pi-tui 会在下一帧抛 `Rendered line exceeds terminal width` 并停掉整个 TUI。

### Changed — repo guardrails become checks; agent docs shrink (no user-facing change)
- `pnpm run check` 新增 `scripts/lint-source.mjs`（7 条源码级规则：tab 缩进、`extensions/` 禁 `import.meta`/`__dirname`、`keyText()` 只在 `cc-style.ts`、文件写入只在 `prefs.ts`、定时器必须 `unref()`、pi 包只从根导入、入口无模块级状态）；`tsconfig` 改 `nodenext`，相对导入漏写 `.ts` 成为编译错误；GitHub Actions 在 push/PR 跑同一套门禁。
- `AGENTS.md` 5014 → 3176 字节，只留检查抓不住的运行时护栏与判断性约定；`docs/ARCHITECTURE*.md` 去掉复述代码的导出/测试列与事件树（≈24.8 KB → 13–14 KB）；`docs/manual-verification.md` 只留人工清单，已执行记录移到 `docs/archive/`。
- 默认 statusline 的进程内 scheduler 在创建定时器处即 `unref()`（行为不变）；golden 测试对 sibling `pi-claude-code-core` 的交叉检查改为运行时可选（无 sibling 时 CI 也能 typecheck）。

## 1.11.3 (2026-12-04)

### Changed — pi 1.8.0 compatibility (devDeps)
- devDeps `^1.7.0` → `^1.8.0`（pi-coding-agent / pi-tui；pi-ai `^1.6.0` → `^1.8.0` 随之）。**零适配**：dist diff 确认 seam 不变（`tool-execution.js`、`assistant-message.js`、compaction、theme、`read.js` / `core/tools/index.js`、pi-tui `tui-main-screen.js`）；`core/extensions/types.d.ts` 只新增 `pi.appendUsage()`（subagent 用量入账，本包未用）；`InteractiveMode` 的 140 行变更集中在终端丢失处理（`handleTerminalLost`：记录 `terminal_lost` crash、dispose runtime、exit 129）与 /resume 树导航，不触及 showError / showWarning / addMessageToChat 三个 tap；pi-tui editor 把 shift+backspace / shift+delete 并入默认 keybinding（行为等价），markdown 新增 blockquote 文本样式上下文，keys 丢弃 C1 控制码。本包的致命退出 dump 挂在 `process.once("exit")`，与 pi 私有方法改名无关，写死终端已有 try/catch 兜底。typecheck + 451 项测试全绿；statusline in-process bench p95 0.005ms。
### Changed — pi 1.10.0 compatibility (devDeps)
- devDeps `^1.8.0` → `^1.10.0`（pi-coding-agent / pi-tui；pi-ai `^1.8.0` → `^1.10.0` 随之，1.9.0 起被 pi 钉死同版本）。**零适配**：按配方 diff 两份 dist，seam 清单里只有两处变了——`core/extensions/types.d.ts`（只新增 `pi.registerPendingNamespace` / `getPendingNamespaces` 与 `PendingNamespace`、`SystemPromptModel` 两个类型，我们订阅的 11 个事件名、`ui.*` 槽位、`registerToolRenderer` / `registerEntryRenderer` / `registerMessageRenderer` / `registerCommand` 都没动）和 `interactive-mode.js`（66 行：`/radius` 彩蛋、keybindings 加载失败时 `showWarning`、模型选择器带标签——`showError` / `showWarning` / `addMessageToChat` 三个 tap 与 `setCustomEditorComponent` 复制 padding 的逻辑都没碰）。`tool-execution` / `assistant-message` / compaction / `skill-invocation-message` / theme / `read.js` / `jiti-loader` 字节一致；pi-tui `editor.js` 字节一致（上一轮编辑器修复依赖的 `render` / `handleMouse` 没变）。
- 顺手核了两处 1.9.1 / 1.10.0 的渲染性能改动不改变数值：pi-tui 的 `visibleWidth` / `truncateToWidth` / `wrapTextWithAnsi` 对 CJK、希腊/西里尔、ZWJ emoji、框线、APC/OSC 样本与 1.8.0 结果逐项一致（只是不再走 `Intl.Segmenter`）；主屏幕新增的「屏上方未变行按字符串身份复用」对我们是纯收益（已完成的工具行本来就按宽度缓存同一数组），不命中也只是走老路径。主题 `claude-code.json` 用 1.10.0 的真加载器 `loadThemeFromPath` 加载通过、`THEME_TOKENS` 表未变。本包的 14 个 pi 根导出与 15 个 pi-tui 根导出在 1.10.0 全部仍在。
- 门禁：typecheck + 494 项测试（含 core 真生产者的 joint 测试）+ 1204 项 oracle 全绿；`bench-runtime` 5 PASS（导入 11.4 ms、帧 p95 8.2 µs——1.10.0 的宽度快路径带来的）；statusline in-process bench p95 0.004 ms；用 pi 1.10.0 自己的 jiti 加载器跑入口，11 个事件订阅、6 条命令、生命周期 `session_start` → `session_shutdown` 都正常。

### Changed — internals（渲染输出零变化）
- 架构深化：`ReplicaSession` 成为唯一构造根（core-bus client / footer channel / notice center / schema 缓存自建）；`host-status.ts` 单一 read model 取代 5 处宿主状态读取；工具行 resolver 组装回 `cc-rows`；渲染纯化（`StatusFrame` + `renderStatusRow` / `renderFooterRows`，渲染路径的副作用钉在 session 的两个薄包装）；新增 `cc-style.ts` 样式表，`format.ts` 收口四条 token/cost 规则；statusline 一族只留 `StatuslineSource` seam。入口 `default()` 491 → 271 行，lib 模块 34 → 33，golden 字节不变。
- `/claude-tui` 设置面板里切换 replica 时，提示与命令行一致地带上未读 notice 数（`— N unread notices: /notice`）。

## 1.11.2 (2026-11-28)

### Fixed (rows — subagent `args` container)
- **`subagent` 调用行读 lift 后的字段**：pi-subagents ≥ 0.90 把工具表面收成单个 `subagent` + 一个 `args` lift 容器字段，扩展执行前把 `args.*` 提升到顶层（`liftArgsFields`）；CC 调用行此前拿原始调用做摘要，嵌套形态显示成 JSON。现在 `subagentCallSummary` 镜像 lift 规则：`args.*` 在前、其余顶层字段优先、空值重复项（true/"true"/null/"null"/{}）丢弃；workflow 调用的 `args` 是脚本数据不提升，`options.script` 亦然。纯显示层。

## 1.11.1 (2026-11-28)

### Changed — pi 1.7.0 compatibility (devDeps)
- devDeps `^1.6.1` → `^1.7.0`（pi-coding-agent / pi-tui，transitive 同步）。1.7.0 唯一 breaking 是删除安装 telemetry（`enableInstallTelemetry` / `PI_TELEMETRY`），本包未用；其余为 Program Resume（OSC 7577）、`--agent-dir`、codemode 图像生成、key hint 修正。**零适配**：dist diff 确认 seam 文件不变（`tool-execution.js`、`assistant-message.js`、theme、`read.js`、`core/extensions/types.d.ts`、`runner`），`InteractiveMode` 101 行变更不触及 showError/showWarning/showStatus/addMessageToChat 四个 tap；pi-tui editor 改动为 autocomplete 内部重构。行为观察：models.json 报错从 `showError` 改走 `showWarning`（同一套 notice tap，无需改）。typecheck + 437 项测试全绿；statusline in-process bench p95 0.004ms。1.11.0 本身已在 1.7.0 上可跑（peer `>=1.0.1`），本条仅声明 devDeps 下限，未切版本。

## 1.11.0 (2026-11-27)

### Changed — pi 1.6.1 compatibility (devDeps)
- devDeps `^1.6.0` → `^1.6.1`（pi-coding-agent / pi-tui，transitive 同步）。1.6.1 变更全在发行说明内且均为加法：dialog `blockedKind`、bash `fullOutputError` 贯穿 runner/session/原生渲染器、notices 设置拆分（`getShowCacheMissNotices` 移除——本包未用）、editor history 去重、paste/clipboard。**零适配**：dist diff 确认 CC-TUI 的 seam 文件字节不变（`tool-execution.js`、`assistant-message.js`、theme、`read.js`、compaction），`InteractiveMode` 79 行变更不触及 showError/showWarning/addMessageToChat tap，`types.d.ts` 仅加 `blockedKind` 与注释。typecheck + 437 项测试全绿；statusline in-process bench p95 0.005ms。

### Added (rows — image read result, CC parity)
- **图片 `read` 结果行 CC 化**：读图片不再显示 `⎿  Read 1 lines (ctrl+o to expand)`，改为 CC FileReadTool 的 `⎿  Read image (275.4KB)`（无 expand 提示；调用行 `⏺ Read(path)` 不变；展开仍显示 pi 原文 `Read image file [image/png]` 含尺寸 hint）。识别走结果 content 的 `type:"image"` 块（pi 按 magic bytes 嗅探不看后缀；`[Image omitted: …]` 失败态无块、保持原文本行）。大小：pi `details` 无 originalSize、image 块是 resize 后 base64，故对 `args.path` 做 `statSync` 并 memo 在 pi `ToolRenderContext.state`（每行共享、一次/图；失败 memo `null` 不重试 → 退化为 `Read image`）；格式为 CC `formatFileSize` 移植 `formatCcFileSize`（`512 bytes`/`12KB`/`2.3MB`）。`resultFactory` 第 4 参类型从 `{isError}` 放开为 `ToolRenderContextLike`（args/cwd/state 运行时本就在）。测试 +5。

### Changed — pi 1.6.0 compatibility (devDeps)
- devDeps `^1.5.2` → `^1.6.0`（pi-ai / pi-coding-agent / pi-tui，transitive 同步）。适配 1.6.0 唯一 breaking：组件 `render()` 返回 `readonly string[]` 且 `Container` 缓存同一数组——**src/ 扩展层零改动**（现有组件均为自建数组返回或 `.map()` 复制，`claude-tui-editor` 的 `super.render().map(...)` 天然安全），仅 5 处测试 helper 的参数/断言类型放宽为 `readonly string[]`。typecheck + 433 项测试全绿。

### Changed — `/claude-tui` settings panel (effort-style)
- 裸 `/claude-tui` 从"直接开关 replica"改为打开**设置面板**：`ctx.ui.select` 循环菜单，每行显示当前值——CC replica、Tool rows(on/off/auto)、Native footer、Statusline(含 badge 与 `set <command>` 输入框)、Notices mode、Reroll spinner verb，Esc 关闭。所有项复用既有 session setter，与 `/claude-tools`、`/claude-footer`、`/claude-statusline`、`/notice mode` 写入完全同构（无旁路逻辑）。显式开关走 `/claude-tui on|off|toggle`；无 `ui.select` 的环境（非 TUI/RPC）保持旧的裸命令 toggle 兜底。纯模块 `lib/settings-menu.ts` + `test/settings-menu.test.ts`、entry 菜单路径用例 C11c。

### Changed — pi 1.5.2 compatibility (devDeps)
- devDeps `^1.5.0` 语义本就覆盖 1.5.x，lockfile 刷新至 1.5.2（pi-ai / pi-coding-agent / pi-tui + transitive pi-agent-core / pi-mcp 同步 1.5.2）。1.5.1/1.5.2 无必选 API、无扩展面 breaking，零代码适配；`registerMarkdownTransformer` 新增 `{messageTypes}` 过滤为可选增强（现有注册不传 = 行为不变，后续可选跟进把 CC 风格扩展到 summary/changelog 面）。typecheck + 427 项测试全绿。

### Fixed (resume tool rows regression — channel phase)
- **修复进程内会话切换（/resume、/fork、import）后历史工具行回退 pi 原生渲染**（spec specs/design/2026-11-03-resume-toolrows-native-spec.md，双轮对抗评审）：根因是 pi 的 rebind `renderBeforeBind` 先渲染历史后绑扩展，而旧闸门 `!channelActive → 整体让路` 在该窗口误触发且组件永不重建；`channelActive` 布尔升级为四态相位（never-active/active/window/user-off，判别缝 = shutdown vs disable），仅 window 相位对 forced 免疫——prefs `toolRows=true` 用户切换后历史行保持 `⏺/⎿` CC 形态；user-off 与 never-active 无条件让路（保 `/claude-tui off` 语义与 RPC exportToHtml 原生导出，评审钉住的两个回归锚）。
- **auto 态有声降级（DEC-S3）**：切换窗口 auto 让路时下一次 session_start 补打一条 info notice（per-process-once；`CC tool rows skipped during session switch — reopen the session to re-render (/claude-tools on to prevent)`）；决策矩阵按相位全枚举（256 行）+ 相位迁移/flag 生命周期直测。
- **相位跨实例存续（spec 附录 T7）**：人工验证发现 pi 在进程内切换时**重新执行 loadExtension**（entry factory 与 ReplicaSession 重建，历史渲染恰落在新实例构造与 session_start 之间）——相位镜像到进程级快照（`Symbol.for` 挂 globalThis），新实例构造继承旧实例终态，切换后 forced 用户的历史行才真正稳定 CC。

### Changed (statusline in-process rendering — perf plan SP1-SP3)
- **默认状态栏进程内化（spec docs/STATUSLINE-PERF-PLAN.md）**：`/claude-statusline on`（未设自定义命令时）不再为每次刷新 spawn `bash+jq+git` 子进程链（p95 ~50ms）——同一 JSON 直接喂 SP1 纯函数渲染器（p95 ≈0.005ms，四舍级提升），字节级与脚本一致（三方 parity 金测：TS 渲染器 / 内嵌脚本 / .sh 逐字节互证，含 cost/tok 边界、gitless/detached/worktree fixture、右到左宽度裁剪、CJK 字符宽度）。
- **git 段 CC 式双层（对标 claude-code `gitFilesystem.ts`）**：branch 零 fork 直读 `.git/HEAD`（worktree/gitbutler 的 gitdir file 形态、detached → 字面 `HEAD (no branch)` 与 `git status` 显示一致），`fs.watchFile(HEAD)` 单点失效（checkout/rebase/detach 都重写它）→ **切分支/新提交即时反映**；dirty 计数每 10s TTL 窗口至多一次异步 `git status`，`.git/index` mtime watch 提前失效（tracked 改动/暂存立即刷新；**唯一可见语义变化**：仅 untracked 新文件的 ±N 计数最多 10s 陈旧）。失败静默保留旧值（对齐脚本 `2>/dev/null`），in-flight 去重，错误退避到下个窗口。
- **每 turn 双触发合并（D3）**：`message_end` + `agent_settled` 同 tick 落地时合并为恰好一次刷新（两事件是独立异步分发，跨 tick 时仍是两次——合并语义是 tick 级而非 turn 级）；首帧保持同步语义。
- **自定义命令路径字节不变（D1）**：`/claude-statusline set <cmd>` 仍走 CC 兼容 spawn 协议；逃生口 `statusLine.forceScript: true`（claude-tui.json）强制默认命令也走脚本，用于 parity 对照排障。
- bench：`node scripts/bench-statusline.mjs --in-process`（门 p95<1ms）；`node scripts/bench-statusline.mjs`（spawn 路径门不变 p95<50ms）。

### Changed (skill invocation order — CC parity)
- **skill 调用顺序与用户条恢复（spec 2026-10-22）**：`/skill:name args` 展开后 pi 原生渲染为「⏺ Skill 行在前、只剩 args 的用户条在后」（无 args 时连用户条都不出）。新增 `cc-skill-order.ts` wrapper patch `InteractiveMode.addMessageToChat`，把本次 append 切片重排为 CC 形态：**用户条在前且显示完整敲入命令**（`❯ /skill:diagnosing-bugs 测试`，归一化单空格重建），⏺ 行在后；无 args 时补一个合成用户条 `❯ /skill:name`。纯显示层：transcript 与模型上下文不变。DEC-N4 豁免形态（original 自吞失败 + 后置步骤全 swallow，豁免条款同步 `pi-proto-adapter.ts` 头注释与 AGENTS 踩坑 12）；降级 = 原生顺序，永不崩。多条消息多 skill 仍是 pi 核心语义（一条消息只展开行首 `/skill:`），不在本包范围。

### Added (host-oracle canaries — arch review C6 corrected)
- **宿主识别 oracle 金丝雀补齐**：全仓盘点 19 处识别点，16 处已有测试钉住（7 处真包驱动）——外部评审「仅一处金丝雀」的声明核实失准。真实缺口 3 处补 7 测：`bg-tasks-capability` 的 registry 探测（footer pill 的 Symbol.for 探针，此前零测试——registry 缺席/畸形必须 fail-open 到 0）；editor APC 线格式 canary（原测试手搓字符串，pi-tui 换光标线格式会静默失配——现在真 `renderFakeCursor`/`Editor` 驱动对照镜像字节）；`externalToolOwner` 的 source 豁免半边。358/358 全绿。

### Added (bg-shell pseudo tool row — BG-ENTRY-03 rendering owner)
- **伪工具行支持任务标签**：模型给 background 调用带 `description` 时，标题行显示 `⏺ Background Task(build the frontend)`——**对齐 CC GenericTaskStatus：有标签时 id 不出现在可见行**（id 活在模型侧通知与 /tasks 面板）；**无标签时标题行显示命令本身**（对齐 CC /tasks 面板 local_bash 的 label=command 分工），`ccCall` 按终端宽度截断永不换行，gutter 行相应去重不重复命令。
- **后台任务状态行升级为伪工具行**：core bg-shell 只 append `cc-core-bg-shell-task` display-only entry（数据面），本包成为唯一渲染方（pi 的 entry renderer 查找是 first-wins，core 侧注册会永久遮蔽 TUI）——`⏺ Background Task(bg-N)` 调用行（状态色圆点：success 绿/error 红/停 dim 实心）+ `⎿ completed in background · ran 8.0s · 命令` 明细 gutter，与 agent 随后的 `TaskOutput(bg-N)` 行视觉成对（对齐 CC task_status attachment 形态）。无本包环境 entry 落盘不显示、装上即现。


### Added (bg-shell footer pill — CC parity)
- **footer 任务指示（对齐 CC `pillLabel`）**：bg-shell 有任务在跑时，cc-footer 的 hint 行在权限模式 label 后多一枚 `· 1 shell` / `· N shells` pill；零任务时该行字节不变。实现为 render-time 纯拉取（`readBgShells` dep，默认 0）：直读 core bg-shell 挂在 `Symbol.for("cc-core.bg-shell.registry")` 的注册表数 running 任务，core 缺席 fail-open 返回 0——与 `readPmStatus` 同款消费端模式，不走 bus 订阅。打字时随 hints 一起隐藏（label-only 规则）。

## 1.10.4 (2026-10-14)

### Changed (notices: /notice rename + action-pointer routing)
- **`/claude-notices` 更名 `/notice`**：命令名、compact 尾指针、quiet chip（`⚠ N notices · /notice`）、`/claude-tui off` 的未读提示、Usage 文案全部随改；无 alias（一次性切换）。README 同步。
- **action 指针路由（对齐 CC 的「指针长在消息里」形态）**：pi 的 MCP 警告原文末行自带 `Run /mcp to fix.`，但 compact 只取首行 + 自家通用指针，把可执行指到 fixer 的线索截掉了（呈现为 `MCP servers need attention: · /claude-notices`，不如 CC 的 `Use /mcp to authenticate.` 直接）。现在 `extractActionPointer()` 从消息文本提取最后一个 `Run /xxx` / `Use /xxx`（大小写不敏感，`/notice` 自身不作路由目标），提取到就替换尾指针：MCP 警告呈现为 `MCP servers need attention: · /mcp`——用户直接奔修复入口，通用 `/notice` 只兜底没有自带指针的通知。budget 计算按实际指针宽度；展开态（/notice 全文）不受影响。

## 1.10.3 (2026-10-14)

### Fixed (api-error-row spacer parity, DEC-A4 layout follow-up)
- Interrupted / API Error / truncation 行与上方内容之间多出一个空行：pi 原生在终态 Text 前固定嵌 `Spacer(1)`（assistant-message.js:139/147/152），终态行替换时只换 Text 留下了空行。而 CC 原生零空行——`AssistantTextMessage` 终态路径在 `addMargin` 之前就返回 `MessageResponse`（无 margin），`UserPromptMessage` 无下边距、列表层无 gap，`⎿ Interrupted` 直接贴着 user 条/部分文本。修复：换行时顺带弹出尾部相邻的 Spacer（鸭子类型识别 `lines: number + render + 无 text`，避开 jiti 多实例 instanceof 坑）；`vars` 无涉，三种终态（error/aborted/length）统一。真组件回归测试 A-T6 钉住「部分文本后无空行 + 空内容时 ⎿ 行为首行」。

## 1.10.2 (2026-10-14)

### Fixed (pi 1.2.0 compatibility, claude-code theme silent fallback)
- pi 1.2.0 的 theme token 表移除了裸 `diffAdded`/`diffRemoved`（只剩 `toolDiff*`），而 `splitThemeColors()` 对 colors 里的未知 key 取 `THEME_TOKENS[key].slot` 直接抛 `Cannot read properties of undefined (reading 'slot')` → `loadThemeFromPath` 失败 → `initTheme` 静默回退 system 主题——所有走 theme 的表面（markdown 标题/链接/内联代码等）配色整体漂移（实测标题金 `#C59D4A`、链接钢蓝、代码紫，均为内置主题色族；应为 teal `#8ABEB7` 系）。修复：从 colors 删除这两个已不存在的 key（`vars` 里同名变量保留，`toolDiffAdded/Removed` 仍引用它们），纯删 key 对旧版 pi 向后兼容；`$schema` 同步换成 1.2.0 官方发布的 `https://pi.dev/schemas/theme.schema.json`。用 pi 1.2.0 自带加载器验证 `LOADED OK`。

## 1.10.1 (2026-10-13)

### Fixed (pi-tui 1.2 compatibility, editor cursor)
- pi-tui 1.2.0 把编辑器光标从裸反显序列改为 APC fake-cursor 标记（合成阶段才转反显，且硬件光标可见时 `CURSOR_MARKER` 相邻的 fake cursor 会被丢弃）——原 `restyleEditorCursor` 在 1.2.0 下失配，accent 块状光标与闪烁会退化。现在双形态兼容：≥1.2 的 fake-cursor 对（含 END 被行截断丢掉的变体，按 pi 自己的 resolver 语义取到行尾）与 1.1 的反显序列都改写为 accent bar；改写成普通 SGR 后该单元不再进入 1.2 的丢弃路径，行为与 1.1.0 一致。devDeps 同步升 `@earendil-works/*` ^1.2.0，全套测试（含真组件与 joint 用例）跑在 1.2.0 上验证。

## 1.10.0 (2026-10-13)

### Added (cc-notices, spec 2026-10-13-cc-notices)
- **Pi 原生 Error/Warning 通知的紧凑化与全文查看。** pi 的 `showError` / `showWarning`（坏 `models.json`、No models available、重试耗尽、扩展 `notify(error/warning)` 等）原本以多行块糊在输入框上方；现在被两个 prototype tap 接管：**默认 compact**（DEC-N2）— 多行/超长通知压成一行摘要 + `· /claude-notices` 指针（首非空行、空白折叠、截断，budget = max(40, 列宽 − 内边距 − 前缀 − 指针)；捕获后 resize 不重排，已披露）；短单行原样透传。
- `/claude-notices`：把缓冲快照（含未读已读全部历史，×N 合并计数，16k 截断）追加为一条 `⏺ Notices(N · x errors · y warnings)` CustomEntry，ctrl+o（或 fullscreen 下点击）展开逐条全文（dim 时间戳 + 级别色）；`clear` 清空；`mode compact|quiet|off` 切换并经 `savePrefs` 持久化（兄弟键不丢）。notices 本身进程级存活，不落盘。
- **quiet 模式**：原生行完全静音，cc-footer 提示行右侧常驻 `⚠ N notices · /claude-notices` chip（新增 `pinnedRightLayout`：右侧优先，窄终端下 chip 完整、左侧截断；两种 footer 模式都可见，打字时也保留）；查看后清零。pi 非零退出且有未读时，全文（剥 ANSI）同步写入 stderr（`fs.writeSync(2)`，失败吞掉）——致命错误不再随进程消失。
- **覆盖边界（DEC-N12）**：只接管这两个通道；`showStatus`（命令反馈/Tip）、assistant API 错误行（见下个特性）、更新提示块、计费提示等仍为原生。tap 版本门控：宿主方法缺失时一次 `console.warn` 并保持原生（fail-open）；body 异常降级为原参数调用原方法。

### Added (API error rows, spec 2026-10-13-cc-api-error-row)
- **assistant 终态行 CC 化**：`stopReason` 为 error/aborted/length 时，pi 原生的裸红字末行替换为 CC 风 gutter 行——error → `⎿  API Error: …`（复用 ccResult 折叠：最多 3 行 + `... +N lines` 提示；ctrl+o 或点击展开全文）；aborted → dim `⎿  Interrupted · What should Pi do instead?`（自定义中断原因完整换行不截断）；length → 红 `⎿  Response was truncated…`。文案统一为 `API Error:` 前缀（原有 `Error:` / `API Error:` 前缀去重，裸前缀归为 Unknown error）。
- 展开通过实例级 `setExpanded` 接入全局 ctrl+o（不覆盖非本包实现）；新出现的 error 行初始为折叠态（宿主不推送全局展开态，已披露）。resume 回放同样 CC 化；`/export` HTML 不受影响。
- 识别为 fail-open：pi 原生分支条件 + 末尾文案 ANSI 剥除后精确匹配，任一不符即保持原生行——pi 文案/结构变化自动降级。`/claude-tui off` 后：新渲染与重渲染恢复原生，已渲染的行等下一次 `updateContent` 才回退（已披露）。

## Unreleased

### Changed (pi devDeps 1.0.1 → 1.1.0, outputPad accepted as-is, 2026-10-09)
- **All four pi devDependencies bumped together: `pi-agent-core` / `pi-ai` / `pi-coding-agent` / `pi-tui` 1.0.1 → 1.1.0.** typecheck and the full node:test suite are green before and after the bump with an identical failure set (zero upgrade-caused diff); the `>=1.0.1` peerDependency range already covers 1.1.0, unchanged. Fake-host tests (modes-producer.joint / entry-lifecycle) needed no changes — 1.1.0 adds no new mandatory ExtensionAPI methods.
- **pi 1.1.0 outputPad decision (code-level verification, width math untouched): keep as-is.** `ToolRenderContext` gains required `durationMs` / `outputPad` (`dist/core/extensions/types.d.ts:347,375-378`); the official doc comment says "Renderers with `renderShell: \"self\"` apply it themselves" — and the self shell is in fact never auto-padded by the host: in `updateDisplay`, `renderContainer.setPaddingX(this.outputPad)` (`dist/modes/interactive/components/tool-execution.js:211`) is blocked by the `instanceof Box` guard (:210) because the self-shell container has always been a plain `Container` (:53; pi-tui's `Container` has no `setPaddingX`), and the self render path passes the full width through unchanged (`render(width)`, :164). Empirically confirmed (driving the real 1.1.0 component): a self renderer receives the full width (80), row bytes land on screen verbatim, and `setOutputPad(0)` has zero effect on the self shell. Therefore CC tool rows keep CC-native column-0 flush alignment and do NOT consume `rctx.outputPad`: consuming it would inset rows pi never insets, breaking golden-pinned bytes and the CC look. The default shell's 1-column inset for official rows is pre-existing 1.0.1 behavior (hardcoded `Box(1,1)`), not introduced by this upgrade; with the user setting outputPad=0 the official rows align flush like ours. `durationMs` is unused here (CC tool rows show no timing).

### Added (structured usage consumption, spec 2026-10-07 P1-2 step 2)
- core's `modes.usage` channel (core P2-4 / XPKG-08) is consumed per-field through a validated read (`readCoreUsage` in `lib/core-bus.ts` — true zeros are data, an absent/invalid channel falls back wholesale): cost / ctx% / ctx tokens / cumulative totals prefer core with the UsageTracker filling every absent field, and the bus-snapshot hook re-refreshes the statusline when core publishes after this session's own refresh point (the cctui-first load order). The right group and the statusline JSON read the SAME selection — one clamped, once-rounded percentage for both.
- While the structured channel is live, the running row's left segment formats its own ↑/↓/R/⚡ from the raw numbers (no `$`/`%ctx` ever enters it), so single-display holds without string stripping.
- Joint coverage (spec 2026-10-08 follow-up §3): `test/modes-producer.joint.test.ts` drives the REAL core modes producer (production `refreshWorkingMessage` events through the real bus) into this package's real entry wiring — both load orders, the late cctui-first publish, production clears, true zeros and missing-ctx fallback — asserting the status row and the statusline JSON round-tripped through the actual script protocol (`cat`).

### Fixed (usage fallback basis, spec 2026-10-08 follow-up U-F1)
- `selectDisplayUsage` picked pct/tokens as fields but still returned the core-preferred context window: with a cumulative-only `modes.usage` channel (no ctx fields — legal per core P2-4), tracker.used=50k, host window=200k and a core window of 1M, the row rendered `Ctx 25%(50k/1.0M)` — a mixed-source denominator. The ctx choice is now ONE consistent result: when both core ctx fields are absent, pct/tokens/window all switch to the tracker + host window together (`25%(50k/200k)`); cost and cumulative totals stay core-preferred; true zeros remain true zeros. The statusline JSON rides the same selection (`context_window_size` follows the selected basis).

### Changed (architecture, zero visual delta — spec 2026-10-07 P2-1)
- The entry's hidden lifecycle controller moved into `lib/replica-session.ts` (`ReplicaSession`): all mutable state, the enable/disable/shutdown order (with mid-enable rollback), session generation, the cc-status/cc-footer render delegates (try/caught, last-good truncated to the current width), and the five commands' state changes. The entry (364 lines) keeps only load-time registrations (renderer resolver, packed-entry renderer, markdown transformer, commands) and one-line event routing through a narrow `UiSlots` duck type. Golden render assertions untouched; the entry lifecycle / core-bus / P1-2 suites now run through the session path.

### Fixed (core-bus client, spec 2026-10-07 P0-2)
- Notifications lost across load-order/reload windows: subscription ownership for all three core channels (notification tail queue, observation sites, display.footer) moved into one client (`lib/core-bus.ts`) with a presence-declaration handoff baseline (B3 cursor), bus-instance-change detection (`snapshot.instance` preferred, `onChange` closure identity on old cores), generation-invalidated late callbacks, and attach-time consumption of the current snapshot. The reload/startup-window/core-first scenarios from the 2026-10-07 review now show each notification exactly once (joint fixtures drive the REAL core bus/notify/fallback; skipped when the sibling checkout is absent).
- Packed-row duplicates: observation-site dedupe keys the full tuple (tool/id/toolCallId/avoidedTokens) over the current session/branch domain — a stop→start cycle or an unrelated publish re-delivering the persisted channel no longer duplicates rows; reload/resume rebuilds the seen set from the branch's persisted entries; off-period batches are not back-filled.
- Shutdown/`/reload` no longer strands the presence key (P0-1) — the client's close withdraws only its own presence object, so core's fallback regains display exactly until the next session re-declares.

### Added (core footer rows, spec 2026-10-07 P0-2/B6)
- Core-published `display.footer` rows (economy-module downgrade notes) now render as independent dim rows in the cc-footer widget, after the statusline script rows and before the hints line — in native-footer mode too (cc-footer render is the subscription retry point that stays mounted). Absent channel keeps the footer byte-identical; `/claude-tui off` restores the stock footer (no automatic hand-back to core).

### Changed (core tool display, spec 2026-10-07 P1-1)
- Goal-family call rows: `abort_goal` / `apply_goal_tweak` / `goal_question` (previously missing → raw JSON rows in force mode) and the rest of core's registered tools are now summarized by a generic schema-driven rule (`lib/tool-summary.ts`): preferred headline field (objective/query/question/reason/…) or first required string param, from the tool's own parameter schema cached at enable / session_start / mcp_servers_change. Only rules the generic cannot express stay name-based (`obs_recall` id+offset, `memory_consolidate` ops count, `session_recall` since suffix); renderers read the cache only. Visible deltas from the old table: `pi_review_report` shows its `runId` (the old `mode/scope/base` fields no longer exist in core's schema), `step_complete` shows its `evidence` line.
- `obs_recall` result shaping reads the structured `details` first (validated: id non-empty string, finite non-negative numbers, boolean eof) and only strips text lines that verifiably match the protocol patterns; partial/error details never fabricate a paging header; non-text content blocks are preserved in the rebuilt display object (the original result is never mutated).
- MCP display names mirror core's five-shape authority (`lib/mcp-shape.ts`): proxy (`mcp` + `args.tool`) and direct-named (`PI_CORE_MCP_DIRECT_SERVERS`) tools now render `server - tool (MCP)` rows. The resolver itself never claims a bare proxy `mcp` without args — auto mode keeps yielding to its own renderer (R5); a shared-sample test cross-checks the mirror against the real core module.

### Changed (usage single display, spec 2026-10-07 P1-2 step 1)
- The running status row no longer shows cost / ctx% twice: the core-published `workingStats` segment keeps its ↑/↓/R/tok-s parts but drops the `$…` and `…% ctx` segments whenever a replacement holder is on screen (the right group, or the statusline script row when it has output). While the statusline is enabled but has not produced output yet (first run pending / empty / persistent error), the right group now renders as the fallback holder so the numbers never vanish; unknown text segments in the core string are never touched (full-segment numeric match only). True zeros still count as numbers.

### Fixed (lifecycle, spec 2026-10-07 P0-1)
- Non-TUI sessions (`pi -p`, subagent children) are stock again: a guard lost in 1.9.0's packed-events commit let print/RPC sessions declare cctui presence, start bus consumers, install prototype patches, patch the editor, and run statusline scripts.
- `session_shutdown` now releases everything (presence, subagent bridge, obs consumer, statusline runner, run state, editor timer, startup header, prototype patches, stale ctx refs) — a residual presence key used to silence core's notifications/working line forever after `/reload`.
- Startup header no longer reads a captured ctx inside render (the one violation of AGENTS traps 1/3): data comes from entry-maintained getters + the setHeader factory's theme; any failing read degrades to a last-good frame truncated to the current width.
- Statusline runner: every timer is `unref()`d, `dispose()` runs a bounded SIGTERM → 750ms SIGKILL escalation for the in-flight child (previously it cancelled the kill escalation and only sent TERM — scripts trapping TERM survived), repeated dispose keeps the original deadline, `error` events complete the termination flow instead of pretending the child exited, and stdin is fed the launch-time input (`activeInput`) rather than the mutable latest.
- Footer requeue macrotask is generation-guarded and cancelled at teardown; a firing after `/claude-footer on` or a session switch can no longer reinstall a dead widget.

## 1.9.0 (2026-10-06)

### Added (subagent presentation decoupling, spec 2026-10-05-cc-tui-subagent-presentation)
- CC subagent presentation drawing (`lib/cc-subagent-rows.ts`) + seam protocol mirror (`lib/subagent-presentation.ts`): the fleet and async rosters draw in CC style over pi-subagents' versioned presentation seam (P2), wired by `SubagentPresentationBridge` (P3 — probe → register → late-host re-register → withdraw, native fallback on any failure). Async single-line/full tiers follow the seam (P4/step 4); progressive stays native v1 (known degradation).
- Tool rows gain display-only tool names (`displayToolName()`): `obs_recall` reads as **Recall Observation** (the observation pack's own naming) — model-side name/schema unchanged.
- obs_recall result previews lead with a human header (`15.5KB · 241 lines · start→+15.5KB · more ▸` / `… · end ✓`) parsed from the two protocol lines in the result text (no details dependency; non-matching text passes through).
- Observation-pack savings in the conversation flow (user-directed design): on each first-replacement publish (OBS-09-SITES), a display-only CustomEntry renders as a pseudo tool row in the transcript — `⏺ Observation Packed(read · 12.5k tokens avoided)` + `⎿ obs_xxxx… · recall via obs_recall` — never entering the model context, durable across restarts (`appendEntry` + `registerEntryRenderer`).

### Fixed
- User-message bar patch is wrapper-style: the adapter body runs the saved original before clearing padding (the replacement-style regression blanked user messages).
- obs_recall's recall detail renders in the CC result slot (unified ⎿ slot).
- Editor blink timer lifecycle (spec 8.1); usage snapshot samples post-append agent_settled/session_tree/session_compact (spec 8.2); centralized pi prototype adapter with marker-based refresh (spec 8.3).
- Fork visual cleanup (P5) reverted the native roster to upstream 8983754b form; subagent running/completed summary rows keep their CC ⎿ gutter (pi-subagents side `afc6075`).

### Changed
- Result renderer memo removed — hosts rebuild envelopes every updateDisplay, the reference memo never hit (spec 8.4 conclusion).
- Upstream sync drilled 8983754b→6826b054 with zero adapter changes (P6); manual verification checklist expanded (docs/manual-verification.md §10 incl. async).

## 1.8.0 (2026-10-03)

### Changed (tool rows migrate to the official renderer channel, spec 2026-10-03-pi-1.0-tool-renderer-migration)
- Tool rows (builtin seven / third-party / MCP) now render through pi's official `pi.registerToolRenderer` resolver channel (pi >= 1.0.1) — one resolver merges CC renderers with `next()`'s originals per slot (call/result/shell). The pre-1.0 mechanisms (re-registering the builtin seven via `pi.registerTool` + the `ToolExecutionComponent` prototype patch) are gone: tool `execute` is never re-registered, and the jiti multi-instance risk no longer applies to tool rows. Renderer output is byte-identical (golden tests untouched).
- Peer requirement raised to `@earendil-works/pi-coding-agent >=1.0.1` (registerToolRenderer ships in 1.0.1). On pi 0.x the extension still loads (git installs don't enforce peers) but tool rows stay stock with a console warning.

### Behavior deltas (deliberate, reviewed)
- `/claude-tools off`/`auto` yields immediately — new tool calls render stock and other extensions' registrations are no longer clobbered until a `/reload` (the old path re-registered pristine definitions). Toggles apply to newly appearing tool rows; already-rendered rows keep their renderers.
- `/claude-tui off` now restores stock tool rows too (previously CC rows persisted until `/reload` because disable() never re-registered).
- Tools without any definition (resumed-session MCP tools whose server hasn't connected yet, hallucinated tool names) now render as CC rows instead of pi's generic JSON dump.
- The builtin renderer-table's `powershell` key deliberately stays stock (BUILTIN_SEVEN is the seven migrated names only).
- Interactive `/export` and `share` render taken-over rows CC-style; RPC export keeps stock (TUI-only principle).

### Added
- `BUILTIN_SEVEN` / `isBuiltinToolName` / `planResolverTakeover` in `lib/takeover-rules.ts` (single home; matrix isBuiltin route now live — the old `builtInToolDefinition` probe never fired). Table tests cover the full matrix plus the resolver planner, including the yield-path flat-shell regression pin.

## 1.7.0 (2026-10-03)

### Added (TR, spec 2026-10-02-core-tool-renderers)
- Force mode exempts obs_recall dense paged result view (FORCE_RESULT_EXEMPT - same class as subagent); obs_recall args in CC call rows collapse to a short "obs_4b1d7b39 - +15.5KB" form; fused write/edit calls re-state the "then_run: command" badge as a dim second row under the CC row (core own call badge is replaced in force mode). Auto mode unchanged (core renderers flow through natively).

### Fixed
- Startup header's effort label read `pi.getThinkingLevel()` unguarded — a throwing/stale host could kill pi on the render stack. All effort reads now go through one never-throwing seam (`lib/host-status.ts` `readEffortLevel`).
- The run/compaction spinner interval is `unref()`d again (regression of the 2026-10-03 state-machine extraction, caught by code review) — the package's longest-lived timer can no longer hold the event loop open.

### Changed (architecture, zero visual delta — golden render assertions untouched)
- **Tool-row wiring converged** (review 2026-10-03): the obs_recall arg summary has a single definition in the `callArgsFor` table (the force-mode path's local copy is gone — the TR D2 format was already the effective one, so production output is byte-identical); the per-frame component memo is one shared implementation (`renderMemoizedResult`) for both wiring paths (registered overrides + force-mode prototype patch); the ⎿-gutter expansion layout is one shared `gutterWrapRows`/`createWidthCache` pair (ccResult family + skill-row expansion, which is now byte-pinned); the takeover decision matrix (user switches × MCP × builtin × force × exemptions, per call/result/shell slot) is a pure function in `lib/takeover-rules.ts`, pinned by an exhaustive boolean-matrix table test including an edf4fce regression case.
- **Entry slimmed to wiring** (1215 → 1037 lines): the markdown transformer (assistant white paint + user grey bar), the cc-status row composition (right group / left-right join / footer mode chip), and the effort-read seam now live in pure, table-tested lib modules (`cc-markdown.ts`, `cc-status-line.ts`, `host-status.ts`).
- **render-utils drawer dissolved**: dead code dropped (~130 lines: the orphaned 108-word legacy verb table, dead imports, `shortenCwd`, an identity fn) with `noUnusedLocals` on to keep it out; header layout/tips functions homed in their only consumer (`pi-startup-header.ts`, now node-test-loadable via explicit constructor fields); the remaining seven formatters became `lib/format.ts`.
- **Run/compaction state machine** (`lib/run-state.ts`): the seven scattered mutable vars and the double-owned tick timer became one module with injected clock/timer and transition tests (mid-run compact, disable mid-run, throwing-tick containment, ≥1s completion gate).
- **pm-capability**: `readPmStatus` is a pure read now (the DC5b subscription retry used to hide inside it); lifecycle pairs up as `activateCcTuiChannel` / `withdrawCcTuiCapability`, with the entry retrying explicitly at enable / session_start / each status-widget frame.
- Tests 101 → 133 (takeover matrix, memo dimensions, gutter bytes, markdown/cc-status tables, header layout/tips, run-state transitions, pm purity). Docs: AGENTS + ARCHITECTURE (zh/en) module maps refreshed; manual-verification checklist gains six checkpoints for the refactor's visually-sensitive surfaces.

## 1.6.0 (2026-10-02)

### Added
- **CC-style skill invocation row**: pi's native `[skill]` box (customMessageBg, name-only, zero info collapsed) is prototype-patched into the CC tool-row family (`lib/cc-skill-row.ts`, the compaction-row recipe): collapsed `⏺ Skill(name) (ctrl+o to expand)`, body expands under the `⎿` gutter with ANSI-aware wrapping. Box chrome stripped so the row sits flush with the tool rows; expansion state stays native so the global ctrl+o walk keeps working; the MouseRegion is re-armed so click-to-expand survives (which the compaction patch drops).
- **`(MCP)` badge on MCP call rows**: MCP rows read `⏺ exa - web_search (MCP)(query)` now — `mcpDisplayName` yields the CC userFacingName core `server - tool` (was the self-invented `server/tool`; CC's `services/mcp/client.ts` builds `server - tool (MCP)`), and `ccCall` grows an optional badge rendered dim between name and args paren (CC dims the same suffix in `FallbackPermissionRequest`). Detector call sites (auto-yield, force gates) only read null/non-null and are unaffected.

### Changed
- **Golden visual delta**: MCP rows `exa/search(query)` → `exa - search (MCP)(query)`, badge routed through theme `dim`; `mcpDisplayName` tests updated accordingly.

## 1.5.0 (2026-09-30)

### Added
- **CC-compatible configurable statusline** (plan `docs/STATUSLINE-PLAN.md` rev3, SL1–SL5): the extension synthesizes a CC-shaped JSON document (model / workspace / context_window, plus `pi.cost_usd`/`pi.effort`/`pi.provider` extension fields — schema verified against `~/.claude/statusline-command.sh`'s jq fields) and pipes it to an external command's stdin; the command's stdout renders verbatim below the editor — script rows first, then the existing mode/hints row. Your existing CC statusline script works unchanged: `/claude-statusline set ~/.claude/statusline-command.sh`. Off by default (zero visual regression); on enable the spinner row's right group (model/ctx/cost) collapses so nothing shows twice, and `model·effort` becomes a right-aligned CC-style effort chip (`⊙ high · /effort`, muted; hidden when effort is unset or off — the script row already names the model, and `/effort` is a real command registered by pi-claude-code-core) on the first script row (omitted when it cannot fit — script output is never truncated). The bundled default script (bash+jq; source at `scripts/statusline-default.sh`, embedded verbatim as `lib/statusline-default-script.ts` because pi's jiti loader evaluates extensions from data: URLs — no import.meta anchor exists — with a byte-sync test pinning the two) renders `~dir │ ◆branch dirty │ model │ Ctx p% (u/w) │ $cost` with a right-to-left degradation ladder. Refreshes are event-driven only (message_end / model_select / session_compact / width change / config change) — debounced 250ms, in-flight coalesced into one follow-up spawn, 2s timeout kill, output capped at 4 lines / 64KB; three consecutive failures surface a dim `<statusline> cmd failed` row that self-heals on the next success. Benchmark harness: `node scripts/bench-statusline.mjs` (default script p50 ≈ 30ms, p95 ≈ 50ms on a loaded machine; bash fork floor ~25ms — advisory, refreshes never touch the render path).
- **`/claude-statusline` command**: `on | off | badge on|off | set <command>`, persisted in `~/.pi/agent/claude-tui.json` under `statusLine` via a new shared read-modify-write prefs store (`lib/prefs.ts`, atomic tmp+rename) — fixes the latent bug where `saveToolRowsPref` serialized `{toolRows}` alone and would have wiped every sibling key.

### Added (CC-parity surface batch + pi 0.99 adaptation)
- **Blinking call dot**: tool-call rows animate their `⏺` dot at 600ms while running (dim grey phase), solid on success/error — aligned with Claude Code's ToolUseLoader cadence; the clock is read inside `render()` so all rows share the blink phase.
- **CC-style compaction row**: `⏺ Context compacted from N tokens` with an expandable `⎿` block (flat, grey-family; no background box), and the native compaction indicator is silenced; the cc-status spinner mirrors compaction progress.
- **`subagentCallSummary` rewrite**: call rows prefer the model-written `label` param, then `agent · path-collapsed task excerpt`, then lane aggregation (`2×scout · key1 · key2 · +N`).
- **Official MCP tools render as CC rows (pi 0.99)**: `mcp__server__tool` renders as `⏺ server/tool(key=value…)` + `⎿` collapsed result — the takeover deliberately overrides pi 0.99's own MCP renderer; the exception exempts only the (never-true) builtin check and the auto-yield, never the user's `/claude-tools` switches.
- **Footer hints relocated** into the cc-footer widget; the freed footer slot lets pi-subagents' fleet roster sit at the bottom edge.

### Changed
- **Turn-completion line goes CC-dim with an end timestamp** (plan D0): after a run ≥1s the status row shows `✻ Baked for 1m 21s · 13:54` (duration + local wall-clock end time) in theme-dim instead of accent — extracted as the pure `buildCompletionLine` for golden tests.
- `formatDuration`/`formatTokens`/`formatCost` moved to `lib/render-utils.ts` (shared with the statusline module); `UsageTracker` now also reports `lastInput/lastOutput/totalInput/totalOutput` from its existing single branch scan (pi-footer mouth for the JSON totals).

## 1.4.5 (2026-09-19)

### Added
- **pi-subagents adaptation — CC-style subagent call rows**: `callArgsFor` routes `subagent` through a new `subagentCallSummary` (`lib/cc-rows.ts`): `workflowScript` is parsed for lane keys (dedup, last path segment, first 2 shown) → `call 5 agents: claude-md-compliance, pr-guardrails, +3`; a single lane or an `agent` call → `call agent(name)`; management `action`s → `stop abc123`; `workflowScriptPath` → `call workflow review.mjs`. Previously force mode printed the whole args JSON — the entire workflowScript, escapes and all — on the call row. Mirrors CC's Agent tool design (count/type up front, names short; CC's grouped block reads `Running 5 agents…`).

### Changed
- **Force mode no longer flattens live subagent results**: `subagent` joins a `FORCE_RESULT_EXEMPT` set — its own renderResult (pi-subagents' live workflow card: per-agent progress, tokens, checklists, ctrl+o detail) stays even under `/claude-tools on`. Taking it over had pushed all live state down into the belowEditor "Async agents" widget and left a bare "Workflow running." line; CC keeps progress INLINE under the call row, and pi-subagents' widget-coverage mechanism hides widget rows already covered by the inline card, so exempting restores that split (foreground call progress inline; only true background tasks stay in the widget). Banner-style renderers (SoL-Pi) remain taken over — they carry no live detail. The call row is still the CC `⏺` row, in the same flat `self` container as the exempt result.

## 1.4.4 (2026-09-19)

### Added
- **Force mode for `/claude-tools on` — third-party renderers are taken over** (SoL-Pi adaptation): the `ToolExecutionComponent` patch used to yield to ANY tool that shipped its own `renderCall`/`renderResult`, so e.g. SoL-Pi's `obs_recall` / `update_plan` kept their three-line `⚡ SoL-Pi · …` banner blocks. With an explicit `on` (`toolRows: true` in `~/.pi/agent/claude-tui.json`), the CC rows now take over every non-built-in tool at render time — and only the renderers swap: `execute` and `parameters` stay the other extension's, so SoL-Pi Action Fusion and Observation Pack behavior is untouched (their savings notices still arrive via notify/status). `auto` keeps the old yield contract. The patch's result factory gained the plan-A6 component memo (it now serves edit diffs / read summaries in force mode) and passes the tool name through, so a third-party override of a built-in name renders the same concise call rows via the shared `callArgsFor` map (`lib/cc-rows.ts`).
- **Thinking-block label, CC style**: pi natively collapses thinking blocks (`settings.json` `hideThinkingBlock`, toggled and persisted by `ctrl+t` / `app.thinking.toggle`) but labels them with the plain italic "Thinking...". When the CC replica is enabled the hidden label becomes `✻ Thinking… (ctrl+t to expand)`; restored to pi's default on disable. One-time `ctrl+t` tip on enable while the user has never set `hideThinkingBlock` explicitly. The collapse choice itself stays pi-native — there is no extension API to set it, and pi already persists the toggle.

### Changed
- `/claude-tools on` notify now states the takeover semantics ("every tool renders as CC rows; execute untouched") instead of the ambiguous "CC tool rows on".

## 1.4.2 (2026-09-12)

### Changed
- **Typed capability channel from permission-modes (plan B7)**: `lib/pm-capability.ts` reads mode and working-stats from the versioned `globalThis.__piPermissionModes` object pm now publishes, falling back to the legacy untyped keys (`__pmWorkingStats` literal-prefix string, `PERMISSION_MODES_INHERITED_MODE` env) for one compatibility cycle — the priority chain has one owner and five pinned tests. This extension likewise announces its presence via a versioned `__piCcTui` object (legacy `__ccTuiActive` kept in sync).

### Changed
- **Declared pi dependency surface (plan B4 step 1)**: `peerDependencies: "@earendil-works/pi-coding-agent" >= 0.85.0` (the first version this fork's `keyText`/tool-renderer usage targets), and expand hints fall back to `ctrl+o` when `keyText` yields an unregistered binding (previously a bare "( to expand)"). Scope note after probing pi 0.85.1: the built-in tool rows already use the official `registerTool` renderCall/renderResult API; the `ToolExecutionComponent` prototype patch remains deliberately — it is the only way to give third-party/MCP tools without their own renderers CC-style collapsed rows (no official surface covers that), now guarded to skip loudly if pi internals move. The spinner stays in the cc-status row: the official border spinner (`embedWorkingStatus` + `setWorkingMessage` live label rotation, verified in pi source) is technically viable, but moving it would scatter the permission-modes working-stats integration and the esc/duration hints that share the row.

### Changed
- **Status-row usage numbers come from a change-derived snapshot (plan A7)**: the cc-status widget re-summed the whole session branch on every render frame (per keystroke and per spinner tick). Usage is now observed once at message boundaries (`UsageTracker`, semantics pinned by tests: used = last assistant cumulative, cost = sum) — equivalent values because pi freezes the branch while streaming. The permission-modes mode-chip table moved to module scope instead of being rebuilt per frame.

### Changed
- **CC tool rows extracted and golden-tested** (`extensions/lib/cc-rows.ts`): the `⏺ Tool(args)` / `⎿ output` renderers moved verbatim out of the monolith with the theme duck-typed and injected, and the fork regained a test suite (`node --test`, 12 cases) pinning exact rendered strings and color-name routing. No behavior change — verified verbatim against the removed block.
- **Timer hygiene**: the editor cursor blinks only while focused (solid cursor when unfocused) and the spinner/blink/completion timers now request non-forced renders so pi's line-diff cache survives; previously every tick forced a full-terminal repaint (~5-10/s combined). Added `npm run typecheck` (tsc --noEmit passes clean) — the fork's first type gate. Visual verification in a live terminal (spinner frames, cursor blink, no stale rows after resize) is still pending.
- **Result rows wrap once, not per frame**: `ccResult` caches its rendered rows per width and the render wiring reuses the component while `result`/`expanded`/`isError`/`theme` are the same references (official slot-local cache pattern). A 10k-line tool output previously cost one ANSI-aware wrap per logical line on every frame; cached renders are now free (~0ms vs 687ms for 200 renders) and terminal resizes recompute.

## 1.4.0

- **Tool rows auto-yield to other TUI suites** — no more manual setup for
  the common conflict. On every session start the extension checks
  `pi.getAllTools()` source metadata; if another extension (e.g.
  minuque/pi-cc-extensions) owns the built-in tool rows, the CC rows stay
  off with a one-time notice. `/claude-tools` gains an `auto` mode
  (back to detection), explicit `on`/`off` still wins and persists, and
  tool registration moved to session start so print/RPC modes always keep
  stock rendering.

## 1.3.1

- **Tool-rows choice persists + load-order note** — `/claude-tools off`
  is now saved to `~/.pi/agent/claude-tui.json` and survives `/reload`
  and restarts (previously it reset to on). README documents the
  recommended combo with pi-cc-extensions: this package listed **after**
  it in `packages` so the header/editor win the shared slots.

## 1.3.0

- **Tool rows on their own switch — compatible with pi-cc-extensions** —
  new `/claude-tools on|off` command plus a `CC_TUI_TOOL_ROWS=0` env opt-out.
  The CC `⏺ Tool(args)` + `⎿ output` rows (7 built-ins + third-party
  fallback) can now be turned off independently so another TUI suite such as
  [minuque/pi-cc-extensions](https://github.com/minuque/pi-cc-extensions)
  owns tool rendering, while the header / editor / spinner / status line /
  footer stay on. Off at runtime re-registers the stock native tools
  immediately; `/reload` hands rendering fully to the other extension.
  Default is on, so existing setups look exactly the same.

## 1.2.2

- **`⏺` dot states (CC fidelity)** — orange while running, green on success
  (`success` theme color), red on error. pi rebuilds the call row when the
  result lands, so the dot flips via `isPartial` with no extra subscription.

## 1.2.1

- **Native footer toggle** — new `/claude-footer` command (`on` / `off`, no-arg flips).
  `on` restores pi's built-in footer so other extensions' footers survive
  (MCP adapters, pi-lens, …) while the CC status widget above the prompt
  hides itself to avoid duplicating model/context/cost. `off` (default)
  keeps the CC-clean look: mode/hints render in the footer slot and the
  status widget stays visible.
- **Stale-ctx crash fix** — after session replacement or reload, the captured
  extension ctx goes stale and any `ctx.ui` / `ctx.model` / `ctx.sessionManager`
  access inside `render()` threw an uncaught exception that killed pi.
  Third-party tool rows now use the live theme pi passes to the render
  factories (no captured ctx); the status widget falls back to last-good
  usage numbers; the editor cursor callback and the spinner tick timer no
  longer touch ctx.
- **`❯` alignment (CC fidelity)** — the prompt triangle always sits at
  column 0 in both the input and history bars; continuation lines indent
  2 columns so no glyph ever shares the triangle's column (pi's editor
  used to drop the padding on soft-wrapped rows).
- **Footer auto-compact** — while the input holds text, the footer shows
  only the mode label (`⏵⏵ auto mode on …`); the keybinding hints return
  when the input is empty or submitted.

## 1.2.0

- Collapsed tool output capped at 3 physical rows; CC-style fallback rows
  for MCP / third-party tools without their own renderers.

## 1.1.0

- CC-verbatim mode banner (`⏵⏵ auto` / `⏸ plan`); 3-line collapsed output.

## 1.0.0

- Initial release: Clawd header, slim prompt bar, CC tool rows, spinner
  verbs, status line, history bars, claude-code theme.
