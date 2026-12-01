# ARCHITECTURE — pi-claude-code-tui

本文档描述 `@georgedong32/pi-claude-code-tui` 的内部架构：模块划分、数据流、渲染接管机制、statusline 子进程协议、配置持久化，以及与 pi 宿主的集成点。面向要改代码的贡献者；用户手册见 [README](../README.md)。

> English version: [ARCHITECTURE.en.md](ARCHITECTURE.en.md)。仓库工作约定与常见坑见 [../AGENTS.md](../AGENTS.md)。

## 1. 总览

本包是一个 pi 扩展 + 主题包，全部代码运行在 pi 的 TUI 进程内，**只改显示层**：渲染接管通过 pi 公开的扩展 API（工具行走官方 `pi.registerToolRenderer` 渲染器通道、`ctx.ui.setHeader/setEditorComponent/setWidget`、`registerMarkdownTransformer`）和有限的原型补丁（prototype patch：压缩行 / skill 行与顺序 / 用户消息条 / InteractiveMode 两个 notice tap / assistant 终态行）实现，工具的 `execute` 与发给模型的内容一律不动。

```
package.json ("pi": { extensions, themes })
        │ jiti 加载（data: URL，moduleCache: false）
        ▼
extensions/claude-code-tui.ts   ← 入口 factory：事件接线 / 命令 / 模式开关
        │ 调用
        ▼
extensions/lib/*                ← 纯模块：渲染器、协议、IO、工具函数
themes/claude-code.json         ← 主题（pi theme 系统）
```

## 2. 模块地图

| 模块 | 职责 | 关键导出 | 测试 |
| --- | --- | --- | --- |
| `extensions/claude-code-tui.ts` | 入口。`export default function (pi)`：构造 `ReplicaSession`（唯一构造根——session 自己建 core-bus client / footer channel / notice center / schema 缓存），只传入 pi 类绑定的协作者（patch 集、subagent bridge、obs adapter 的 appendEntry 闭包）；注册命令、事件路由（每个 handler 一行转发到 session）、三个 entry renderer、`pi.registerToolRenderer(createCcToolResolver(...))`；设置菜单与致命退出 stderr 兜底 | extension factory | `entry-lifecycle.test.ts`（fake pi 驱动全生命周期） |
| `lib/cc-rows.ts` | CC 工具行渲染：`⏺ Tool(args)` call 行 + `⎿` 输出槽、彩色 diff、折叠（3 物理行上限）、gutter-wrap 布局、args 摘要表（result 引用 memo 已删——spec 8.4 评估证明全路径不命中）；`createCcToolResolver`：pi 逐组件求值的 resolver 组装（决策输入 + schemaFor → call/result 工厂、MCP 命名、then_run 角标、obs_recall envelope 改写、shell 映射） | `createCcToolResolver`、`ccCall`、`ccResult`、`callArgsFor`、`gutterWrapRows` | `cc-rows.golden.test.ts`（逐字节 golden + 布局表测） |
| `lib/cc-style.ts` | CC 样式表：`RESET` / `CC_WHITE` / `CC_DIM` / `BOLD` / `BOLD_OFF` / `GUTTER`、`gray()`、`expandKeyHint()`、`ThemeFg`——所有行渲染器共用，不再各自定义裸 ANSI | 同左 | golden 间接覆盖 |
| `lib/takeover-rules.ts` | 工具行接管决策矩阵（用户开关 × MCP × 内置七件 × force × 豁免，call/result 槽位 + shell 派生）与 resolver 计划层 `planResolverTakeover`；BUILTIN_SEVEN / FORCE_RESULT_EXEMPT 唯一定义点 | `decideTakeover` / `planResolverTakeover` | `takeover-rules.test.ts`（布尔矩阵全组合 + plan 表测） |
| `lib/tool-summary.ts` | schema 驱动的通用工具参数摘要（preferred 字段 + required string）：call 行的 args 文本、resolver 的 `schemaFor` 来源 | `summarizeArgs`、`ToolParamSchema` | `tool-summary.test.ts` |
| `lib/cc-markdown.ts` | markdown transformer：assistant 白字（fence 追踪、list marker 保留）、user 灰条（NBSP 填充数学） | `assistantWhiteText`、`userMessageBar` | `cc-markdown.test.ts` |
| `lib/cc-status-line.ts` | cc-status 行与 cc-footer 行的纯渲染：输入 `StatusFrame`（session 收集的一帧纯数据）。右侧组（model·effort │ Ctx p% │ cost）、左右拼接、footer 组合（statusline 行 + core footer 行 + hints 行）、PM 模式标签、effort badge | `renderStatusRow`、`renderFooterRows`、`StatusFrame`、`composeFooterLines`、`buildStatusRightGroup`、`statusRowLayout`、`pinnedRightLayout`、`permissionModeLabel`、`stripDuplicateStats` | `cc-status-line.test.ts`（literal frame 表测） |
| `lib/run-state.ts` | run/compaction 状态机：tick 单一 owner、verb 每 run 采样一次、≥1s 完成行门控、stale ctx 静默停摆 | `RunStateMachine` | `run-state.test.ts`（注入 clock/timer 的事件序） |
| `lib/host-status.ts` | 宿主易变状态的 read model：`readHostState({ pi, tracker, hostContextWindow, coreFooter })` → `{ effort, usage, usageCore, pm, bgShells, coreFooter }`。guard 与回退链全在此（pm 的 env 回退对所有 tier 生效；usage 的真 0 是数据；`usageCore` 保留原始引用供相等检测）。并入原 pm-capability / bg-tasks-capability / selectDisplayUsage | `readHostState`、`readEffortLevel`、`readPmStatus`、`runningBgShells`、`selectDisplayUsage` | `host-status.test.ts` |
| `lib/cc-compaction-row.ts` | 把原生 `[compaction]` 盒子补丁成 CC 风格行（经 pi-proto-adapter 生命周期）；在组件树里静音原生 "Compacting…" 指示器 | `patchCompactionRow`、`restoreCompactionRow`、`silenceNativeCompactionIndicator` | `cc-compaction-row.test.ts` |
| `lib/cc-skill-row.ts` | 把原生 `[skill]` 盒子补丁成 CC 式 `⏺ Skill(name)` 行（经 pi-proto-adapter）；展开块复用 cc-rows 的 gutter-wrap（字节钉死），保留原生点击展开 | `patchSkillRow`、`restoreSkillRow` | `cc-skill-row.test.ts`（含字节级展开块断言） |
| `lib/cc-skill-order.ts` | skill 调用顺序（spec 2026-10-22）：wrapper patch `InteractiveMode.addMessageToChat`，把本次 append 切片重排为「用户条（归一化重建的 `/skill:name args` 原文）在前、⏺ 行在后」，无 args 时补合成用户条；DEC-N4 豁免形态（original 自吞 + 后置全 swallow） | `createSkillOrderPatch`、`reorderAppendedSkillBlock` | `cc-skill-order.test.ts`（切片表测 + adapter 级不变量） |
| `lib/cc-notices.ts` | cc-notices（spec 2026-10-13）：进程级 NoticeCenter（compact/quiet/off 三模式、×N 合并、50 条环形）、DEC-N3 compact 改写、`cc-tui/notices` CustomEntry 行、quiet chip、InteractiveMode showError/showWarning 两 tap（随 patches 生命周期）、致命退出 stderr 兑底 | `createNoticeCenter`、`sharedNoticeCenter`、`compactNotice`、`noticeEntryRows`、`noticeChip`、`createNoticeTaps`、`installFatalExitDump` | `cc-notices.test.ts`（含 N-T5b 真原型 + 金丝雀） |
| `lib/cc-api-error-row.ts` | assistant 终态行（spec 2026-10-13）：包裀式 patch `AssistantMessageComponent.updateContent`，只替换末尾终态 Text；识别 = pi 原生分支条件 + ANSI 剥除后文案精确匹配（fail-open）；error → ccResult 折叠行（`API Error:` 前缀去重）、aborted → dim Interrupted、length → 红；实例级 setExpanded 接入全局 ctrl+o | `nativeTerminalText`、`ccTerminalText`、`ccTerminalRows`、`classifyTerminal`、`patchApiErrorRow`、`restoreApiErrorRow` | `cc-api-error-row.test.ts`（含真组件矩阵 + 点击展开） |
| `lib/claude-tui-editor.ts` | CC 式编辑器：平面分隔线、金色 `❯`、主题色条状光标（530ms 闪烁、仅 focused、unref、release 幂等——spec 8.1）、补全面板弹到框上方 | `CodexStyleEditor` | `claude-tui-editor.test.ts`（timer 生命周期）+ 人工验证 |
| `lib/pi-startup-header.ts` | Pi-look 启动头：13 帧动画 logo、"Let's build something great"、模型/effort/cwd、tips 侧栏；header 布局宽度与 tips 选取纯函数同居于此（唯一使用者） | `PiStartupHeader`、`headerColumnWidths`、`pickSlashCommandTips` | `pi-startup-header.test.ts`（布局/tips 表测） |
| `lib/statusline.ts` | CC 兼容 statusline 的协议端：stdin JSON 合成（字段镜像参考脚本）、badge 右对齐数学、一次性子进程 runner（TERM→KILL 有界终止、`unref` 定时器）。`StatuslineSource` 是 seam，两个 adapter：`StatuslineRunner`（spawn 自定义命令）与 `statusline-inprocess.ts` 的 `InProcessStatusline`（默认命令零 fork；其内部 seam：`statusline-renderer.ts` 与 bash 脚本字节对齐、`git-segment-provider.ts` 提供 git 段） | `buildStatuslineJson`、`appendBadge`、`StatuslineSource`、`StatuslineRunner`、`InProcessStatusline` | `statusline.test.ts`、`statusline-renderer.test.ts`、`statusline-inprocess.test.ts`、`git-segment-provider.test.ts` |
| `lib/statusline-default-script.ts` | 内置默认脚本的 TS 内联副本（运行时无文件锚点，见 §8） | `DEFAULT_STATUSLINE_SCRIPT` | `statusline.test.ts`（与 scripts/ 字节同步） |
| `lib/status-snapshot.ts` | `UsageTracker`：按 `USAGE_OBSERVATION_POINTS` 在 pi 事件上采样会话用量快照（每事件重算，供每帧读缓存） | `UsageTracker`、`USAGE_OBSERVATION_POINTS` | `status-snapshot.test.ts` |
| `lib/replica-session.ts` | 生命周期控制器：可变状态、enable/disable/shutdown 顺序（slot 化、任一步失败整体回滚）、generation、事件处理、命令态变更（toolRows / footer / statusline / notice 模式）、`collectFrame()` 帧收集。两个 render 薄包装承担渲染路径的副作用（dockTui 捕获、每帧一次 `coreBus.retry()`、宽度变化刷新 statusline、last-good 兜底）；渲染本身是 `cc-status-line` 的纯函数 | `ReplicaSession`、`ReplicaSessionDeps`、`UiSlots` | `replica-session.test.ts`（fake read model + fake editor factory，无私有改写） |
| `lib/core-bus.ts` | core-bus client（spec P0-2）：通知尾队列 / observation sites / display.footer 三个通道的唯一订阅所有者——在场声明带所有权、交接基线（B3 游标 / B5 sites 基线）、bus 实例更换检测（instance 优先，回退 onChange 闭包身份）、generation 失效旧回调；`createNotificationAdapter`（通知尾队列消费 adapter，从 pm-capability 并入） | `createNotificationAdapter`、`createCoreBusClient`、`createFooterChannel` | `core-bus.joint.test.ts`（真实 core 联测） |
| `lib/obs-savings.ts` | OBS-09-SITES adapter：per-site 去重（全元组 key、会话/branch 域、branch 扫描重建）；callback 失败标记已尝试 | `createObsAdapter` | `obs-savings.test.ts` |
| `lib/subagent-presentation.ts` | subagent 展示 seam 消费端镜像：v1 协议常量/事件名、frame/row/layout 类型、有界 register/probe 客户端、bridge 生命周期（probe→注册→晚宿主补注册→撤回） | `SubagentPresentationBridge`、`registerSubagentPresentation`、`probeSubagentPresentation` | `subagent-presentation.test.ts`（7 生命周期）+ `cc-subagent-rows.test.ts` 协议段 |
| `lib/cc-subagent-rows.ts` | CC subagent 纯绘制：Fleet roster（glyph/树分支/选择箭头原位/紧凑 tok·time 右列/双向 overflow/identity 色散列）消费只读 frame，产出 lines+layout；无 IO、无 runtime | `drawCcFleetFrame`、`drawCcAsyncFrame`、`subagentIdentityColor` | `cc-subagent-rows.test.ts`（行型×选择×宽度×布局钉死） |
| `lib/pi-proto-adapter.ts` | pi 自有组件原型补丁的集中生命周期：原方法保存、marker=refresh 函数（重装刷新 getter）、宿主形状检查、异常降级到原方法、restore 仅撤自己仍拥有的改写 | `PrototypeMethodAdapter` | `pi-proto-adapter.test.ts`（8 生命周期） |
| `lib/prefs.ts` | `~/.pi/agent/claude-tui.json` 读改写：合并写 + tmp/rename 原子替换，坏文件回退 `{}` | `loadPrefs`、`savePrefs` | `prefs.test.ts` |
| `lib/format.ts` | 纯值格式化：时长、模型标签、effort badge、完成行、文件大小（CC formatFileSize 对齐），以及四条 token/cost 压缩规则——`formatCcTokens`/`formatCcCost`（CC UI）、`formatStatuslineTokens`/`formatStatuslineCost`（jq 字节对齐）、`formatPackedTokens`（k 封顶）、`formatFleetTokenCount`（到 M）——各钉一个外部契约，不合并 | 同左 | `format.test.ts` |
| `lib/spinner-verbs.ts` | spinner 动词表：187 词与 CC 字节对齐（Clauding→Piing）、加权抽样（staples ×3 / eggs ×0.25） | `weightedVerbSample`、`SPINNER_VERBS` | `spinner-verbs.test.ts` |
| `lib/spinner-shimmer.ts` | spinner 动词流光（CC computeShimmerSegments 移植） | `shimmerSegments`、`SPINNER_TICK_MS` | `spinner-shimmer.test.ts` |
| `themes/claude-code.json` | claude-code 主题：vars（色板变量）+ colors（pi 语义色映射）+ export | — | — |
| `scripts/statusline-default.sh` | 默认 statusline 脚本（source of truth） | — | 字节同步由 `statusline.test.ts` 钉住 |
| `scripts/bench-statusline.mjs` | 默认脚本性能基准（p50 ≈ 30ms，bash fork 地板 ~25ms） | — | — |

依赖方向：入口 → lib 单向；lib 之间是纯函数复用、无环：`cc-status-line` → `format`/`statusline`(appendBadge)/`spinner-shimmer`，`host-status` → `core-bus`/`status-snapshot`(type)，`cc-rows` → `takeover-rules`/`tool-summary`/`cc-style`/`format`，各 patch 模块 → `pi-proto-adapter`/`cc-style`，`replica-session` → 以上全部。lib 不 import pi 运行时状态，只 import 纯函数（`pi-tui` 的 `visibleWidth` 等）与少量 pi-coding-agent 导出（`keyText`、`renderDiff`、被 patch 的组件类）。

## 3. 生命周期与事件流

入口 factory 在扩展加载时执行一次，但**工具注册与槽位接管发生在 `session_start`**（`enable(ctx)`）——因为所有权探测需要等所有扩展注册完毕，且非 TUI 模式保持原样。

```
load（jiti）
  ├─ 注册命令：claude-tui / claude-tools / claude-footer / claude-verb / claude-statusline（handler 只路由到 ReplicaSession）
  ├─ registerToolRenderer resolver（读 session.toolRowsDecisionInput()，见 §4）
  ├─ registerEntryRenderer(cc-tui/observation-packed)
  └─ registerMarkdownTransformer（assistant 纯文本强制白色；user 消息 CC 式全宽灰条）

生命周期状态与顺序归 lib/replica-session.ts（P2-1）：入口事件 handler 全部是
`session.onXxx(ctx)` 一行路由；enable 顺序 = core-bus activate（在场/交接基线）
→ 模型信息 → 工具行判定 → bridge start → 补丁 → header → editor → footer 模式
→ working → thinking tip → statusline，任一步失败整体回滚。

session_start → enable(ctx)
  ├─ 工具行模式判定（见 §4）
  ├─ ctx.ui.setHeader(...)            ← 启动头（tui 模式）
  ├─ ctx.ui.setEditorComponent(...)   ← CC 编辑器
  ├─ ctx.ui.setWidget("cc-status")    ← spinner / 完成行状态组件
  ├─ ctx.ui.setWidget("cc-footer")    ← statusline + mode/hints 行
  ├─ patchCompactionRow(getFg)        ← 压缩行 CC 化
  ├─ patchSkillRow / userBarAdapter.apply（UserMessageComponent.rebuild 补丁在 enable 打，非加载期）
  ├─ skillOrderPatch.apply()          ← addMessageToChat wrapper：skill 顺序 CC 化（随 patches 生命周期）
  ├─ noticeTaps.apply()               ← showError/showWarning 两 tap（center/repaint 来自 session）
  └─ session.coreBus.activate()  ← P0-2（session 构造的 core-bus client 声明 presence）：交接基线 + 在场声明 + 三通道订阅（重试点：session_start / cc-status / cc-footer render）

运行期事件
  ├─ message_end / agent_start / agent_settled → UsageTracker.observe() → statusline 刷新、cc-status 更新
  ├─ model_select → 状态行刷新
  ├─ session_before_compact → 静音原生指示器、cc-status 显示压缩进度
  ├─ session_compact(_failed) → 恢复
  └─ session_shutdown / disable → setHeader/setEditorComponent/setWidget(undefined)，withdraw 能力
```

`/claude-tui` 是总开关（头图/编辑器/动画/状态行；工具行独立），`/claude-tools`、`/claude-footer`、`/claude-statusline` 分别控制三个子系统并把选择持久化到 prefs。

## 4. 渲染接管机制（核心）

### 4.1 工具行：官方渲染器通道（pi ≥ 1.0.1，`pi.registerToolRenderer`）

全部工具行（内置七件 / 第三方 / MCP）经由**单一 resolver** 接管（spec：`specs/design/2026-10-03-pi-1.0-tool-renderer-migration`）。pi 在每次 `ToolExecutionComponent` 构造时（流式 / 执行开始 / 转录重建）调用 resolver，`next()` 返回「其余 resolver + 注册工具定义 + pi 内置渲染器表」的合成结果。resolver 按 `lib/takeover-rules.ts` 的 `planResolverTakeover` 决策，**按槽位合并**：接管的槽换成 CC 渲染器，让路的槽原样保留 `next()` 的值，`renderShell` 由 call 决策派生（接管→`"self"` 平铺；第三方让路也保平铺）。只换渲染器，`execute` 与参数从不触碰。

决策矩阵（单一家园，全组合表测）：用户开关门控一切；官方 MCP 工具恒接管（CC 行即用户要的形状）；内置七件（`BUILTIN_SEVEN` 名单，**不含 powershell**——pi 内置渲染器表的第 8 键，保持 stock）rows-on 即接管；自带渲染器的第三方工具 auto 让路（另一 TUI 扩展可能拥有视觉）、`/claude-tools on` 强制接管；无渲染器的第三方工具恒接管；`FORCE_RESULT_EXEMPT`（只含 `subagent`——pi-subagents 的 live workflow 卡自渲染；obs_recall 的结果走 ccResult 折叠）豁免 forced 的 result 槽。

resolver 本身由 `cc-rows.ts` 的 `createCcToolResolver({ decision, schemaFor, onSuspiciousYield })` 组装，入口只注册。memo（plan A6）：resolver 每次调用恰好对应一个组件构造（pi 不缓存），闭包内建 `createWidthCache()` 即每组件一 memo；`renderResult` 每帧被调用时复用组件与 wrap cache。折叠上限是 **3 个物理行**（终端换行后的行数）。

旧机制（`pi.registerTool` 重注册内置七件 + `ToolExecutionComponent` 原型补丁）已于 1.8.0 删除。工具所有权探测仍在 `session_start` 用 `pi.getAllTools()` 源元数据（`externalToolOwner`，名单 import `BUILTIN_SEVEN`）——resolver 的 `next()` 无法区分内置渲染器与他人注册的渲染器；像 SoL-Pi 这种更晚 `session_start` 才注册工具的扩展探测不到，README 建议同用时手动 `/claude-tools on`。pi < 1.0.1 时扩展照常加载，但工具行走 stock 并打一条 console.warn（git 安装不强制 peerDependency）。

三种模式：`auto`（默认）、`on`（全量接管）、`off`（让路）。开关只影响**新出现的工具行**（resolver 逐构造求值）；已渲染行不回改。`off`/`auto-off` 让路即时生效，不再重注册踩掉他人定义。

### 4.2 其他渲染层补丁

- **压缩行**：`CompactionSummaryMessageComponent.prototype.updateDisplay` 补丁成 `⏺ Context compacted from N tokens` 一行，摘要走 `⎿` 槽展开；同时剥掉 Box 背景/内边距，让行贴平转录区。
- **原生压缩指示器静音**：类未导出，所以在 TUI 组件树上搜 `CompactionStatusIndicator` 实例并覆盖其 `render` 为零行（实例级覆盖，pi 自己会在压缩结束时清理）。
- **用户消息条**：`UserMessageComponent.prototype.rebuild` 补丁把子组件 `paddingY` 清零（紧凑条）；markdown transformer 把 user 消息渲染成 `❯ ` 前缀 + rgb(55,55,55) 全宽背景条（NBSP 补宽），assistant 纯文本行强制白色、markdown 结构行保留主题色。

## 5. Statusline 子进程协议

参照 Claude Code 的 statusline 契约：扩展合成 **CC 形状 JSON**（`model` / `workspace` / `context_window`，外加本包扩展字段 `pi.cost_usd`、`pi.effort`）喂给用户命令的 stdin，stdout（含 ANSI）按行渲染在输入框下方；脚本行在上，mode/hints 行在下（同一个 `cc-footer` widget，天然定序）。用户的 `~/.claude/statusline-command.sh` 零改动复用。

`StatuslineRunner` 的调度纪律（保证渲染路径绝不 spawn）：

- **事件驱动**：`message_end` / 切模型 / compaction / 终端宽度变化 / 配置变更才刷新；
- **250ms debounce** 合并突发；**in-flight 合并**（飞行中的请求若输入没变则丢弃，变了记 `pendingAfterInFlight` 落地后补一发）；
- **2s 超时**；输出截到 **4 行 / 64KB**；
- **连续失败 3 次**降级为一行灰色提示，下次成功自愈；
- 子进程 env 里注入 `OVERRIDE_TERM_WIDTH`，脚本按宽度从右往左丢段。

`composeFooterLines` 负责组合：statusline 行（可选）+ effort badge（`appendBadge`，右对齐芯片）+ cc-footer 原样的 mode/hints 行；`/claude-footer on` 时整个 CC 状态组件隐藏、pi 原生 footer 回归（保留 MCP 适配器等扩展的 footer）。

## 6. 配置持久化

所有开关存 `~/.pi/agent/claude-tui.json`（路径尊重 `PI_CODING_AGENT_DIR`）：

```json
{ "toolRows": true, "statusLine": { "enabled": true, "command": "", "badge": true } }
```

写入统一走 `savePrefs`：读盘 → 展开 → 合并 → 写 tmp → rename。`undefined` 值删除键（`/claude-tools auto` 回到自动模式用）。历史上 `toolRows` 和 `statusLine` 互相覆盖过，这是纯模块 + 原子写重构（SL2）的直接原因。`CC_TUI_TOOL_ROWS=0` 是环境级强制关（无视 prefs）。

## 7. 与其他扩展的集成

- **permission-modes（pm）**：`Shift+Tab` 在编辑器 `handleInput` 里拦截（先于 pi 内置思考循环），切 Plan/Auto。pm 状态经 `readPmStatus` 的三级降级链读取：核心总线快照 `__piClaudeCodeCore.modes`（主源）→ 版本化 `__piPermissionModes` 能力对象 → 遗留 `__pmWorkingStats` 字符串 + `PERMISSION_MODES_INHERITED_MODE` 环境变量。模式图标/标签取自 pm 发布的 `meta`（单一来源：core 的 MODE_META）。
- **通知显示（P0-2，`lib/core-bus.ts` 统一订阅）**：在场声明的那一刻即通知所有权交接点——本包声明 `notificationsConsumer: true`，核心停掉直接转发、fallback 只推进游标。游标起点（B3）：attach 到声明时的同一 bus 实例 → 从声明时刻的队列最大 id 续（fallback 已显示的历史不重放）；bus 更换（reload/迟到加载）→ 从 0 开始（新 bus 的队列从未被显示——本包在场压制了两条路径）。attach 立即消费当前快照（onChange 不回放，交接窗口不丢）；shutdown/close 撤回在场（B4）——shutdown 到下一次 session_start 之间由核心 fallback 自行显示，不丢失。两种加载顺序都成立；bus 实例更换由 `snapshot.instance`（core P1-1+）或 `onChange` 闭包身份检测（旧 core，同一 bus 复用同一 register 闭包）。局限如实：尾队列 cap 20 无 ACK——早于 attach 被挤出窗口的条目不可恢复。
- **core footer 行（B6）**：核心经济模块降级时发布的 `display.footer`（如 observation-pack 兼容降级提示）由本包渲染为独立 dim 行，位于 statusline 脚本行之后、hints 行之前；字段缺失/换 bus 清空缓存。`/claude-tui off` 恢复宿主 stock footer，不自动交回 core（core 只在 session_start 尝试安装 modes footer；off 后降级行无渲染者，直到后续实际安装扩展 footer——core 加载期 console.warn 仍在）。
- **pi-subagents（展示 seam）**：subagent **底栏**（Fleet roster）经 `pi-subagents:presentation:v1:*` 事件族接管绘制——本包的 `SubagentPresentationBridge` 在 session_start 时 probe/注册 `drawCcFleetFrame`，宿主侧投影只读 frame、校验 layout、失败自动回退原生并去重诊断（console.warn 一条）。spec：`spec/2026-10-05-cc-tui-subagent-presentation.md`。工具行走原有 resolver 决策不变（auto 让路 / `/claude-tools on` 强制）；`/claude-tui off` 撤回 adapter 即恢复原生。要求 pi-subagents ≥ presentation-seam 分支（fork GeorgeDong32/pi-subagents），无 seam 时保持原生底栏、无 timer 无空白占位。
- **pi-subagents（工具行）**：`on` 模式专门适配（call 行 agent 类型 + 任务摘要、live 卡豁免折叠），见 §4.1 与 README。
- **槽位共存**：头图/编辑器槽位后写者胜；与其余 TUI 套件同用时建议本包排在 packages 列表后面。

## 8. 运行时约束（为什么代码长这样）

- **jiti `moduleCache: false` + data: URL**：`import.meta.url` 不指向安装目录 → 任何"读包内文件"的需求都要内联（默认 statusline 脚本因此以 TS 字符串存在，与 `scripts/statusline-default.sh` 字节同步，`statusline.test.ts` 强制）；同一组件类可能出现多个模块实例 → 深路径 import 补丁不可靠，优先用 pi 导出的类 + 幂等标记。
- **渲染回调不能抛**：`render()` 在 pi 无法捕获的栈里执行。所有降级路径（无 jq、脚本失败、prefs 损坏、主题缺失）都静默回退。
- **每帧成本**：render 只读缓存（UsageTracker 快照、runner 已完成行）；宽度变化是每帧唯一的检测点。blink 定时器仅 focused 翻转，全部 `unref()`，`requestRender` 非强制以保住 pi 的行 diff 缓存。
- **ctx 时效性**：`session_start` 的 ctx 在 session 替换后失效 → theme 一律惰性/每帧读取，accent ANSI 序列在 enable 时缓存一份字符串（`setEditorAccentOpen`）。

- **prototype adapter 的 degrade 重放**：`PrototypeMethodAdapter` 的包装在 body 抛错时会用实参重放原方法（render 路径不可抛，只能回退）→ 任何带副作用的 original 调用必须是 body 的最后一步，否则失败路径会双份执行（如聊天重复 append）。唯一例外 `cc-skill-order.ts`：它必须在 original 之后重排产物，靠「original 自身失败也吞掉 + original 之后所有步骤整体不抛」维持同一不变量。

## 9. 主题

`themes/claude-code.json` 遵循 pi theme schema：`vars` 定义 Claude 暗色板（accent = `#8ABEB7` sage、userMsgBg、diff 色对等），`colors` 把 pi 语义色（accent/border/toolOutput/mdHeading/…）映射到 vars。编辑器光标与补全面板从 theme accent 派生 ANSI 序列（fg→bg 换算），保证换主题时光标跟随 accent。

## 10. 测试架构

- **纯模块单测**（`node --test`，TS type stripping 直跑）：prefs 原子写、UsageTracker 语义（used=最后一条 assistant 的累计；cost=求和）、statusline JSON 形状与 badge 数学、pm 降级链与生命周期配对、format 格式化、header 布局/tips、markdown transformer、cc-status 行三分支、接管矩阵布尔全组合、run 状态机事件序、memo/gutter-wrap 复用。
- **Golden 渲染测试**：`cc-rows.golden.test.ts` 用 identity/recording 两种 theme 钉住渲染字节与颜色路由，是 A6 wrap-cache 及后续渲染改动的等价网。`keyText()` 无 host 返回 `""` → 测试里断言字面量 fallback。
- **字节同步测试**：`DEFAULT_STATUSLINE_SCRIPT` ↔ `scripts/statusline-default.sh`。
- **人工验证**：`docs/manual-verification.md` 覆盖自动化测不到的视觉行为（spinner 帧推进、光标闪烁、resize 伪影、statusline 防抖回归等）。

## 11. 历史设计文档

`docs/STATUSLINE-PLAN.md` 是 statusline 子系统（SL1–SL5）的完整设计过程（rev1→rev3、用户决策 D0–D5、性能门），已全部落地，仅作决策存档；当前行为以本文档与代码为准。
