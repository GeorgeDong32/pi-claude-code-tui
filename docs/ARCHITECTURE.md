# ARCHITECTURE — pi-claude-code-tui

内部架构：模块划分、生命周期、渲染接管、statusline 子进程协议、配置持久化、与 pi 宿主及其他扩展的集成点。面向要改代码的贡献者；用户手册见 [README](../README.md)，工作约定见 [AGENTS.md](../AGENTS.md)。

> English version: [ARCHITECTURE.en.md](ARCHITECTURE.en.md)

## 1. 总览

本包是一个 pi 扩展 + 主题包，全部代码运行在 pi 的 TUI 进程内，**只改显示层**：渲染接管通过 pi 公开的扩展 API（工具行走官方 `pi.registerToolRenderer` 渲染器通道、`ctx.ui.setHeader/setEditorComponent/setWidget`、`registerMarkdownTransformer`）和有限的原型补丁完成；不改任何工具的 `execute`，不改任何发给模型的内容。

```
package.json ("pi": { extensions, themes })
        │ jiti 加载（data: URL，moduleCache: false）
        ▼
extensions/claude-code-tui.ts   ← 入口 factory：构造 ReplicaSession + pi 注册
        │
        ▼
extensions/lib/*                ← 纯模块：渲染器、协议、IO、工具函数
themes/claude-code.json         ← 主题（pi theme 系统）
```

## 2. 模块地图

| 模块 | 职责 |
|---|---|
| `extensions/claude-code-tui.ts` | 入口。构造 `ReplicaSession`（唯一构造根：core-bus client、footer channel、notice center、schema 缓存都由 session 自建）并注册命令 / 事件一行转发 / 渲染器 / 工具行 resolver。只有与 pi 类绑定、必须在加载期存在的东西留在入口：patch 集、notice tap、subagent bridge、obs adapter 的 appendEntry 闭包、致命退出 stderr 兜底（进程一次）。 |
| `lib/replica-session.ts` | 生命周期控制器：enable / disable / shutdown 顺序（每步一个 slot，任一步失败整体回滚）、generation、事件处理、命令态变更、`collectFrame()` 帧收集。渲染路径的全部副作用只在两个薄包装里：dockTui 捕获、每帧一次 `coreBus.retry()`、宽度变化刷新 statusline、last-good 兜底。 |
| `lib/host-status.ts` | 宿主易变状态的唯一 read model：`readHostState({ pi, tracker, hostContextWindow, coreFooter })` → `{ effort, usage, usageCore, pm, bgShells, coreFooter }`。所有 guard 与回退链都在这里（pm 的 env 回退对全 tier 生效；usage 的真 0 是数据；`usageCore` 保留原始引用供相等检测）。纯读、永不订阅（有测试）。 |
| `lib/core-bus.ts` | pi-claude-code-core 的客户端与三通道订阅（通知尾队列 / observation sites / display.footer）。load 顺序不可假设，所以每个探测点都重试；`XxxLike` 镜像接口 + 版本号门控的惯例以此文件为参考。 |
| `lib/status-snapshot.ts` | `UsageTracker`：按 pi 事件采样会话用量快照，每帧只读缓存。 |
| `lib/cc-status-line.ts` | cc-status 行与 cc-footer 行的纯渲染，输入 `StatusFrame`：右侧组（model·effort │ Ctx p% │ cost）、左右拼接、footer 组合、PM 模式标签、effort badge。 |
| `lib/cc-rows.ts` | 工具行渲染（golden 逐字节钉死）与 `createCcToolResolver`：pi 逐组件求值的 resolver 组装。调用行摘要：内置七件套、MCP、pi-subagents 的 `subagent`（agent · task，`tasks` 批次同 workflow lane）与其余八个 typed 工具（run · message）。 |
| `lib/cc-tool-group.ts` | 简洁模式的纯分组引擎（零宿主运行时依赖）：工具分类（成功/进行中 `bash`、`edit`/`write`/`notebook_edit`/图片读取/observation pack 可折叠，报错/`subagent*`/`ask_user_question`/第三方接管永不折叠，纯只读单命令 bash 细分 read/search/list）、相邻合并与跨轮隐藏 thinking 透明吸收（`partitionCompactItems`）、单条 1 行带目标+指标与多条 1–2 行汇总（固定类别顺序、MCP server 去重封顶 `+K`）、`⎿` 实时提示文本与 600 ms 防闪烁稳定器、`Ctrl+O` 全局展开追踪器。由 `test/cc-tool-group.test.ts` 与 `test/cc-tool-group.oracle.ts`（LAW-CG-01–07）驱动。
| `lib/cc-chat-compact.ts` | `InteractiveMode.chatContainer` 的非破坏性投影补丁：`PrototypeMethodAdapter` 幂等包装 `setHiddenThinkingLabel` / `addMessageToChat` / `showLoadedResources` / `setToolsExpanded` 四个入口，在 live `chatContainer` 实例上挂自有 `render`/`handleMouse`（pi-tui 以 `child.render === containerRender` 判定，实例自有方法即被外层容器严格调用）。绝不修改 `children` 数组；鸭子类型探测 `ToolExecutionComponent`（含 `cc-rows.ts` 打的 `cc-tui.ccTakenOver` 只读标记）、`AssistantMessageComponent`（无可见正文/无错误提示/全部 thinking 隐藏才可吸收）、`cc-tui/observation-packed` 自定义条目（有效 sites 折叠成 `pack`，空/畸形 sites 透明）、镜像条目（内层 `customComponent` 上的 `cc-tui.mirror.itemMeta`）；点击单组展开/收起与透传组件的鼠标坐标按行号映射转发（dispatch 语义与 pi-tui 的 `dispatchMouseEvent` 对齐，根路径未导出故本地复刻）；渲染/探测任何异常回退原生 `Container.prototype.render`。restore 删除实例自有方法与原型包装，可重复 `/reload`。
| `lib/cc-mirror-meta.ts` | 镜像条目的只读元数据协议（`Symbol.for("cc-tui.mirror.itemMeta")`）：镜像给 `tool` / `thinking` 渲染组件附着读取器，投影层鸭子类型读取后与主会话共用同一套简洁模式引擎；不改 `cc-mirror-transcript.ts` 的 append-only 事件流。
| `lib/takeover-rules.ts` | 接管决策矩阵，纯函数、全组合表测。强制模式接管扩展工具的调用行，但 `subagent…` 命名空间（pi-subagents 自渲染 `⎿` 结果槽与 live 卡片）的结果行始终让给它自己。 |
| `lib/tool-summary.ts` | schema 驱动的工具参数摘要（call 行的 args 文本）。 |
| `lib/cc-style.ts` | CC 样式表与带字面量 fallback 的按键提示；`keyText` 只在这里调用。 |
| `lib/format.ts` | 纯值格式化；四条 token/cost 压缩规则各钉一个外部契约，不合并。`formatCwd` 只在路径边界处缩写家目录（等于家目录，或家目录后紧跟分隔符），Windows 路径大小写不敏感、正反斜杠互认，Git Bash 导出的 POSIX `HOME` 对不上 Windows cwd 时回退 `os.homedir()`。 |
| `lib/statusline.ts` | CC 兼容 statusline 的协议端：stdin JSON 合成、badge 数学、一次性子进程 runner。`StatuslineSource` 是 seam，两个 adapter：`StatuslineRunner`（spawn 自定义命令）与 `statusline-inprocess.ts`（默认命令零 fork；内部 seam：`statusline-renderer.ts` 与 bash 脚本字节对齐、`git-segment-provider.ts` 提供 git 段）。 |
| `lib/pi-proto-adapter.ts` | prototype 补丁与 notice tap 的通用机制：幂等标记、degrade 重放、original 必须是最后一步。 |
| `lib/diag.ts` | 诊断 sink：`diag.warn` / `diag.error` 追加写 `<agent dir>/logs/pi-claude-code-tui.log`（单行、转义换行、2 MiB 轮转到 `.log.1`、永不抛、永不写 stdio）。运行时扩展禁止 `console.*`（lint `no-console-in-runtime`）。 |
| `lib/external-dock.ts` | 外部停靠：别的扩展（子代理镜像）替本会话画状态行与底栏的契约。`globalThis[Symbol.for("pi-cc-tui.external-dock.v1")]` 上一个 `{ version: 1, instance, renderStatus?, renderFooter? }`；会话只认版本号，`readExternalDock` 交出两个渲染器；`clearExternalDock` 只在发布的仍是自己时撤回。归 `test/external-dock.oracle.ts` 管。 |
| `mirror/cc-subagent-mirror.ts` | 子代理镜像的入口，只接线；在 `extensions/` 之外，普通会话不加载。Inspect 插件用 `pi --offline --no-mcp -ne -e <本包入口> -e <此文件> --no-session` 另起一个 pi。扩展工厂里就发布外部停靠（早于任何 session_start），状态行与按键行经本包的两个槽位画出；tail 子任务的 `session.jsonl` 喂给 `appendEntry`。 |
| `lib/cc-mirror-transcript.ts` | 子任务会话条目 → 显示事件的纯归约：prompt / 正文 / thinking / 工具行，结果按 `toolCallId` 归并；轮次从开轮的 user 消息计到结束它的回复（`stopReason` 是 stop / length / error / aborted），满 1 秒给一条与主界面同款的完成行；顺手记下模型、thinking 等级、最新上下文与累计费用。镜像自己发的 steer 被 pi-subagents 包装后写回会话，不重复显示。 |
| `lib/cc-mirror-tail.ts` | 跟随另一个进程追加的 `session.jsonl`：按字节偏移增量读，残行等写完，文件被替换或截断时报告 `rewritten`。 |
| `lib/cc-mirror-session.ts` | 镜像的状态机，依赖注入、脱离 pi 可测：`pump`（tail → 条目 / 用量 / 需重绘的工具行）、`submit`（Enter = steer，option+enter = follow_up，`/stop`；无权限、已结束或没有控制通道时说明原因）、`guardSubmit`（其余斜杠命令在按键层拒绝）、`dock()`（两行要的一切：queued / running / idle / terminal / unavailable、轮次计时、未读 steer 数、能否 steer / stop）、`parseMirrorStatus`。 |
| `lib/cc-mirror-rows.ts` | 镜像两行的纯渲染：状态行左边是主界面同款的转圈 / 完成行 / run 结束行，右边是子任务的 `模型·thinking│Ctx p%│费用`（复用 `buildStatusRightGroup`）；按键行；thinking 行；Markdown 主题派生。prompt / 正文复用 `userMessageBar` / `assistantWhiteText`，工具行复用 `ccCall` / `ccResult`。 |
| `lib/pi-startup-header.ts` | 启动头 `PiStartupHeader`：模型、effort、cwd 与 tips 按列居中排版，布局按宽度缓存；渲染时从当前 ctx 取命令名（捕获的 ctx 在 session 替换 / reload 后会失效）。 |
| `lib/claude-tui-editor.ts` | CC 风格编辑器 `CodexStyleEditor`：圆角边框、主题 accent 光标（用 APC 假光标标记包住 pi 自己的光标）；输入原样交回 pi。 |
| `lib/cc-markdown.ts` | assistant 正文白字化与 user 消息灰色色条，只改渲染、不改消息；镜像入口复用。 |
| `lib/cc-api-error-row.ts` | API 错误行：`classifyTerminal` 区分可重试与终态，以 CC 样式重画 pi 的错误组件（patch / restore 成对）。 |
| `lib/cc-compaction-row.ts` | 压缩摘要行：重画 pi 的 compaction 摘要组件并静默原生压缩指示器（类未导出，从 TUI 树找活实例）。 |
| `lib/cc-skill-row.ts` | skill 调用行：`⏺ Skill(name)` 一行，展开仍走 pi 原生（ctrl+o）。 |
| `lib/cc-skill-order.ts` | skill 块排序补丁：把追加到 user 消息之后的 skill 调用块排到 `[skill 行, args 气泡]` 的位置，无 args 时合成一个气泡。 |
| `lib/bg-task-row.ts` | 后台任务行：core 发布的 bg-shell registry 画成 footer 上方的一行 pill；registry 缺席或畸形时 fail-open 到零任务。 |
| `lib/cc-notices.ts` | 通知中心：notice tap 收集 pi 的 notify，按 compact / quiet / off 决定通知条与 `/notice` 全文查看器；记录的 viewed / altered 驱动未读 chip；非零退出时的 fatal dump 是唯一的 stderr 豁免。 |
| `lib/subagent-presentation.ts` | 与 pi-subagents 的注册握手 `SubagentPresentationBridge`（probe → ready → register / withdraw，协议主版本 1）及 fleet / async 两帧的数据模型。 |
| `lib/cc-subagent-rows.ts` | 子代理行：`drawCcFleetFrame`（花名册：agent · 模型 · thinking · label）与 `drawCcAsyncFrame`（单个异步任务），身份色由 agent 名散列。 |
| `lib/run-state.ts` | 运行指示状态机 `RunStateMachine`：idle / running 往返、compaction 标志、tick 定时器，运行满一秒才留完成行；依赖注入、脱离 pi 可测。 |
| `lib/spinner-verbs.ts` | spinner 动词表（与 CC 的 spinnerVerbs.ts 字节对齐）与完成行动词；每个 run 固定一个。 |
| `lib/spinner-shimmer.ts` | spinner 的闪光常量（`SHIMMER_*`、`SPINNER_TICK_MS`）与 `shimmerSegments` / `glimmerIndexAt`：按经过时间算闪光位置，按宽度把文字切成普通段与闪光段。 |
| `lib/prefs.ts` | `~/.pi/agent/claude-tui.json` 的 read-modify-write：本进程独有的临时文件再 `rename`，坏输入与 BOM 都容忍，写入失败静默放弃。 |
| `lib/settings-menu.ts` | `/claude-tui` 设置面板的菜单结构（replica / tool rows / footer / statusline / notices / verb）；宿主是 `ReplicaSession`，入口只转发 ctx。 |
| `lib/statusline-inprocess.ts` | 进程内 `StatuslineSource`（`InProcessStatusline`）：默认路径，不 spawn，同步渲染并缓存行，git 段变化时 `onUpdate`。 |
| `lib/statusline-renderer.ts` | statusline 纯渲染函数 `renderDefaultStatusline`：对同一输入与 bash 脚本逐字节一致，放不下的段从右到左整段丢弃。 |
| `lib/statusline-default-script.ts` | 内嵌的 bash+jq 参考脚本源码（故意内联而不从包目录解析），供 parity 测试与 `forceScript` 路径使用。 |
| `lib/git-segment-provider.ts` | git 段提供者：branch 读 `.git/HEAD`（worktree 的 `.git` 文件指针与 `commondir` 都解析），dirty count 至多每 10 s 跑一次 `git status --porcelain`，`fs.watchFile` 监听 HEAD / index / 引用。 |
| `lib/obs-savings.ts` | Observation Pack 适配器：`createObsAdapter` 收集 `ObsSavingsSite`，经 core bus 的 obs-savings 通道发布，底栏显示节省量。 |

依赖方向：入口 → lib 单向；lib 之间只复用纯函数，无环。lib 不 import pi 运行时状态，只 import pi-tui 纯函数与少量 pi-coding-agent 导出（`keyText`、`renderDiff`、被 patch 的组件类）。

## 3. 生命周期

- **加载期**只做与 pi 类绑定、必须先于任何 session 存在的事（见入口行）。其余全部在 `session_start` 的 enable 里做：`ctx` / `ctx.ui.theme` 会随 session 替换或 `/reload` 失效，不能在加载期捕获后长期使用。
- **enable 顺序**由 `ReplicaSession` 的 setup 决定：core-bus 在场声明 → 模型信息 → 工具行判定 → bridge → 补丁 → header → editor → footer 模式 → working → thinking tip → statusline。release / disable / shutdown 对称卸载（disable 卸全部槽，shutdown 只卸会随 ctx 失效的槽）。
- **重试点**：core-bus 的 attach / retry 在 session_start、cc-status render、cc-footer render；pi-subagents 的展示 seam 在 session_start probe。
- **命令**：顶层只注册 `/claude-tui`（统一设置面板：replica / 工具行 / 视图模式 / 原生 footer / statusline / notices，各自持久化）、`/claude-statusline`、`/notice` 三个；原 `/claude-tools`、`/claude-view`、`/claude-footer`、`/claude-verb` 已收口进面板，不再单独注册。

## 4. 渲染接管

### 4.1 工具行

走官方 `pi.registerToolRenderer`（pi ≥ 1.0.1）：pi 每次构造 `ToolExecutionComponent` 时调用 resolver，resolver 按 `takeover-rules` 的决策逐槽合并——接管的槽换成 CC 渲染器，让路的槽原样返回 `next()` 的值；只换渲染器，执行与参数从不触碰。resolver 每次调用对应一个组件构造（pi 不缓存），所以 memo 按组件建在闭包里。折叠上限是 3 个物理行。结果文本只从 `textOfResult` 取：所有 text 块拼接后把 CRLF 一次性归一为 LF——Windows 程序（Python、PowerShell、cmd）的输出以 CRLF 结行，行尾一个 `\r` 就会让终端从第 0 列覆盖整行；行数统计、截断、折叠与 obs_recall 视图都读同一份归一后的文本。

边界：`BUILTIN_SEVEN` 不含 powershell（pi 内置渲染器表的第 8 键，保持 stock）。工具所有权探测在 `session_start` 用 `pi.getAllTools()` 的源元数据，因为 resolver 的 `next()` 分不清内置渲染器与他人注册的渲染器——像 SoL-Pi 这种更晚才注册工具的扩展探测不到，同用时需在 `/claude-tui` 面板手动把 Tool rows 选成 `on`。pi < 1.0.1 时扩展照常加载、工具行走 stock 并 `console.warn`（git 安装不强制 peerDependency）。开关只影响新出现的工具行，已渲染行不回改。

### 4.2 其他渲染层补丁

- **压缩行**：`CompactionSummaryMessageComponent.prototype.updateDisplay` 补丁成 `⏺ Context compacted from N tokens` 一行，摘要走 `⎿` 槽展开；同时剥掉 Box 背景/内边距，让行贴平转录区。
- **原生压缩指示器静音**：类未导出，所以在 TUI 组件树上搜 `CompactionStatusIndicator` 实例并覆盖其 `render` 为零行（实例级覆盖，pi 自己会在压缩结束时清理）。
- **用户消息条**：`UserMessageComponent.prototype.rebuild` 补丁把子组件 `paddingY` 清零；markdown transformer 把 user 消息渲染成 `❯ ` 前缀 + rgb(55,55,55) 全宽背景条（NBSP 补宽），assistant 纯文本行强制白色、markdown 结构行保留主题色。
- **简洁模式投影（默认 `compact`）**：不改 `chatContainer.children`，改在实例上挂 `render`/`handleMouse`——pi-tui 的 `isPlainContainer` 以 `child.render === containerRender` 识别「纯容器」，实例自有 `render` 让外层 `documentContainer` 走逐组件路径，投影的分组行（折叠组）与透传行（提问、subagent、第三方工具、正文等）按原序拼接输出；多工具汇总收口后是 CC 的两格缩进无圆点行，单行成功仍保留绿色 `⏺`，单行失败保留红色 `⏺ … · failed` 并可展开原生错误卡。折叠组按 `(width, 部分态位图, 错误位图, blink 相位桶, hint)` 签名缓存行；活跃组随 600 ms blink 相位呼吸，任一成员失败时圆点用 error 色，空闲帧零额外开销、零定时器。`viewMode` 存 `claude-tui.json`（`/claude-tui` 面板 View mode 行、`resolveViewMode` 缺省/损坏回退 `compact`），`detailed` 与 `/claude-tui off` 完全回到既有渲染路径。

## 5. Statusline 子进程协议

参照 Claude Code 的 statusline 契约：扩展合成 **CC 形状 JSON**（`model` / `workspace` / `context_window`，外加扩展字段 `pi.cost_usd`、`pi.effort`）喂给用户命令的 stdin，stdout（含 ANSI）按行渲染在输入框下方；脚本行在上、mode/hints 行在下（同一个 `cc-footer` widget，天然定序）。用户的 `~/.claude/statusline-command.sh` 零改动复用。

命令在 pi 为自己的 shell 工具解析的 shell 里运行（`getShellConfig(shellPath)`：settings.json 的 `shellPath`，否则平台默认 bash；Windows 上避开 `WindowsApps` 的 WSL 启动器），由 session 在 `enable` 和 `/claude-statusline` 时从 ctx 的 settings 读出交给 runner。runner 的 stdin 始终是脚本的 JSON 输入，所以 pi 以 stdin 传命令的 shell（WSL 启动器）改走 `-c` 参数，pi 以环境变量传命令的 Windows bash（Cygwin 截断长参数）照搬 `PI_BASH_COMMAND`。解析不到 shell 等同 spawn 失败，不抛。

runner 的调度纪律保证渲染路径绝不 spawn：事件驱动（`message_end` / 切模型 / compaction / 宽度变化 / 配置变更），debounce 合并突发，in-flight 合并，超时与输出上限，连续失败降级为一行灰色提示、下次成功自愈；脚本提前退出关掉管道时，写 stdin 的异步 `EPIPE` / `ERR_STREAM_DESTROYED` 被静默收口（退出事件照常 settle），其他 stdin 错误进 `diag.warn`；子进程 env 里注入 `OVERRIDE_TERM_WIDTH`，脚本按宽度从右往左丢段。数值以 `statusline.ts` 与其测试为准。默认命令零 fork：`statusline-inprocess.ts` 用与 bash 脚本字节对齐的 JS 渲染器。

面板 Native footer 为 `on` 时整个 CC 状态组件隐藏、pi 原生 footer 回归（保留 MCP 适配器等扩展的 footer）。

## 6. 配置持久化

所有开关存 `~/.pi/agent/claude-tui.json`（路径尊重 `PI_CODING_AGENT_DIR`），写入只走 `savePrefs`：读盘 → 展开 → 合并 → 写 tmp → rename；`undefined` 值删除键（面板 Tool rows 选 `auto` 回到自动模式用）。`CC_TUI_TOOL_ROWS=0` 是环境级强制关（无视 prefs）。

rename 只保证读者永远看到完整文档，不保证合并：多个 pi 进程同时保存时，后写者会以没见过对方键的基线覆盖。所以 `savePrefs` 全程持有同目录的 `claude-tui.json.lock`（`wx` 原子创建，Windows 与 POSIX 一致），等待者以 5–25 ms 退避，2 s 内拿不到就照常写（只失去合并安全）；持有者崩溃留下的锁按年龄（> 10 s）认领——先 rename 到唯一名字再删，同一文件只有一个等待者能 rename，回收本身不会竞态；锁在 `finally` 释放。没有定时器，没有 daemon。

## 7. 与其他扩展的集成

- **permission-modes（pm）**：`Shift+Tab` 在编辑器 `handleInput` 里拦截（先于 pi 内置思考循环），切 Plan/Auto。pm 状态经三级降级链读取：核心总线快照 `__piClaudeCodeCore.modes`（主源）→ 版本化 `__piPermissionModes` 能力对象 → 遗留 `__pmWorkingStats` 字符串 + `PERMISSION_MODES_INHERITED_MODE` 环境变量。模式图标/标签取自 pm 发布的 `meta`（单一来源：core 的 MODE_META）。
- **通知显示**：在场声明的那一刻即通知所有权交接点——本包声明 `notificationsConsumer: true`，核心停掉直接转发、fallback 只推进游标。游标起点：attach 到声明时的同一 bus 实例 → 从声明时刻的队列最大 id 续；bus 更换（reload / 迟到加载）→ 从 0 开始。attach 立即消费当前快照（onChange 不回放，交接窗口不丢）；shutdown / close 撤回在场——shutdown 到下一次 session_start 之间由核心 fallback 自行显示。两种加载顺序都成立；bus 实例更换由 `snapshot.instance` 识别。
- **core footer 行**：核心经济模块降级时发布的 `display.footer`（如 observation-pack 兼容降级提示）由本包渲染为独立 dim 行，位于脚本行之后、hints 行之前；字段缺失 / 换 bus 清空缓存。`/claude-tui off` 恢复宿主 stock footer，不自动交回 core（core 只在 session_start 尝试安装 modes footer）。
- **pi-subagents**：底栏（Fleet roster）经 `pi-subagents:presentation:v1:*` 事件族接管绘制——`SubagentPresentationBridge` 在 session_start probe / 注册 `drawCcFleetFrame`，宿主侧投影只读 frame、校验 layout、失败自动回退原生并去重诊断；`/claude-tui off` 撤回 adapter 即恢复原生。工具行走原有 resolver 决策（auto 让路 / `/claude-tools on` 强制）。
- **子代理镜像（Inspect）**：契约是「外部停靠」（`lib/external-dock.ts`，law 在 `test/external-dock.oracle.ts`）。镜像启动时在 globalThis 上发布 `{ version: 1, instance, renderStatus, renderFooter }`；本包的 `ReplicaSession` 画状态行和底栏前先问它——有就画它给的行、不启动 statusline 脚本；没有、版本不对、或它抛了，就和没有停靠时一模一样（抛了记一行诊断）。停靠拿到的 `requestRender` 通到本会话的 TUI。Rex 插件 `pi-rex-inspector` 在 `<agent dir>/git/**/@georgedong32/pi-claude-code-tui` 发现含 `mirror/` 的本包后，用父会话同一个 pi 起镜像 pane，并以 `--env` 传 `PI_CODING_AGENT_DIR`、`CC_MIRROR_ASYNC_DIR`、`CC_MIRROR_INDEX`、`CC_MIRROR_ALLOW_STEER`、`CC_MIRROR_ALLOW_STOP`、`CC_MIRROR_FORK_DIR`；找不到本包就回退 pi-subagents 自带的 runner。steer / stop 经 pi-subagents 的 `requestAsyncSteer` / `requestAsyncStop` 写入（按 fork 内的模块路径动态 import，import 不到即只读）。
- **槽位共存**：头图 / 编辑器槽位后写者胜；与其余 TUI 套件同用时建议本包排在 packages 列表后面。

## 8. 运行时约束（为什么代码长这样）

- **jiti `moduleCache: false`**：同一个组件类可能出现多个模块实例 → prototype patch 必须幂等，且不能靠深路径 import 找类，只能用 pi 导出的类。
- **渲染回调不能抛**：`render()` 在 pi 无法捕获的栈里执行。所有降级路径（无 jq、脚本失败、prefs 损坏、主题缺失）都静默回退。
- **每帧成本**：render 只读缓存（UsageTracker 快照、runner 已完成行）；宽度变化是每帧唯一的检测点；blink 定时器仅在 focused 时存在（失焦后的第一帧停掉，重新聚焦的第一帧恢复）；`requestRender` 非强制以保住 pi 的行 diff 缓存。
- **ctx 时效性**：`session_start` 的 ctx 在 session 替换后失效 → theme 一律惰性 / 每帧读取，accent ANSI 序列在 enable 时缓存一份字符串。
- **诊断不写 stdio**：pi 没有扩展 logger API，也从不重定向 stderr；fullscreen 下 pi-tui 每帧把真实光标定位到编辑器的光标格（IME 需要），所以扩展写到 stderr 的一行会从 `❯ ` 后面打印出来，直到该行下次重画才消失。运行时诊断一律走 `lib/diag.ts` 的文件 sink，pi 在不捕获的栈里调用扩展代码，所以 sink 自己也永不抛。
- **prototype adapter 的 degrade 重放**：`PrototypeMethodAdapter` 的包装在 body 抛错时会用实参重放原方法（render 路径不可抛，只能回退）→ 任何带副作用的 original 调用必须是 body 的最后一步，否则失败路径会双份执行（如聊天重复 append）。唯一例外 `cc-skill-order.ts`：它必须在 original 之前改写消息顺序，所以接受失败时的重放语义。
- **子任务是另一个进程**：它的会话只有它能写，所以镜像是第二个 pi 的只读 tail，发消息走 pi-subagents 的控制通道，而不是打开同一个会话（两个写者会撞 lease）。子任务在一个长工具调用里时，要等工具返回才读到 steer，提示行因此显示未读的 steer 数。
- **镜像里的按键与重绘**：pi 先派发内置斜杠命令，之后才轮到扩展的 `input` 事件，所以镜像在 `onTerminalInput` 里按编辑器文本拒绝其余命令的回车。ctrl+o 用 pi 给 entry renderer 的 `expanded` 选项：pi 每次 `invalidate` 都重调渲染器重建内层组件，所以行在渲染时读状态，不做组件登记。
- **外部停靠为什么长这样**：jiti `moduleCache: false` 下扩展各是独立模块实例，globalThis 是唯一共享的对象，所以契约是一个带版本号的符号键而不是 import；会话只认版本号，别的都不看（`instance` 只给撤回用）。建不建 statusline runner 在 setup 时决定，所以镜像在扩展工厂里就发布，早于任何 `session_start`。停靠抛异常由会话接住、改画自己的行，并经 `diag` 记一行——渲染路径不可抛，也不写 stdio。会话 disable 后 TUI 句柄为空，停靠留下的 `requestRender` 必须能安全调用，否则镜像的定时器里会抛。

## 9. 主题

`themes/claude-code.json` 遵循 pi theme schema：`vars` 定义 Claude 暗色板（accent = `#8ABEB7` sage、userMsgBg、diff 色对等），`colors` 把 pi 语义色（accent / border / toolOutput / mdHeading / …）映射到 vars。编辑器光标与补全面板从 theme accent 派生 ANSI 序列（fg→bg 换算），保证换主题时光标跟随 accent。

## 10. 测试架构

- `node --test` 直接跑 TS（type stripping），无构建步骤；`pnpm run check`（两条 lint + nodenext typecheck）与 `pnpm test` 是底线，CI 同样跑。
- golden 逐字节钉住 `cc-rows` 的渲染输出（identity / recording 两种 theme），是渲染改动的等价网；字节同步测试钉住默认 statusline 脚本。
- 联合测试在 sibling `pi-claude-code-core` 存在时才跑，否则 skip。
- `docs/manual-verification.md` 覆盖自动化测不到的视觉行为。
- oracle（`@tanstack/oracles`，`pnpm run gaps`）：`cc-status-line`、`statusline`、`pi-proto-adapter`、`subagent-presentation`、`replica-session`、`cc-tool-group`（LAW-CG-01–07：折叠范围与硬边界、计数守恒、单条/多条形态、`Ctrl+O` 权威、宽度与零异常、透明吸收边界、提示防闪烁），以及管外部停靠的 `test/external-dock.oracle.ts`（`readExternalDock` / `publishExternalDock` / `clearExternalDock` / `ReplicaSession.dockedRows` / `ReplicaSession.ensureStatuslineRunner`）。

## 11. 历史设计文档

`docs/STATUSLINE-PLAN.md`、`docs/STATUSLINE-PERF-PLAN.md` 是 statusline 子系统的设计过程与性能门记录，已全部落地，仅作决策存档；当前行为以本文档与代码为准。
