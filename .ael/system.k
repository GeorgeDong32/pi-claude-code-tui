import ael
import ael.impl
import ael.ref

# 组件按真实模块和导入边界划分（`ael scan --jsonl` 的 76 条文件级导入边）。
# `uses` 只写代码里确实存在的直接导入；`forbids` 只写「下游不得反向依赖上游」这条真成立的边界。

ael.Component("tokens") {
    title = "CC 主题 token 与格式化"
    statement = "供所有渲染部件共用的纯函数：CC 主题 token、按键提示、数字与路径格式化；不依赖任何本仓模块。"
    description = "`cc-style.ts` 封装 pi 的 `keyText` 与 token 名；`format.ts` 的 `formatCwd` 只在路径边界处把家目录前缀缩写为 `~`，Windows 路径大小写不敏感，Git Bash 导出的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`。"
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("tokens")) {
    owns = [
        impl.glob("extensions/lib/cc-style.ts", "CC 主题 token 与 keyText 按键提示")
        impl.glob("extensions/lib/format.ts", "数字、用量、路径的显示格式化")
    ]
}

ael.Component("diag") {
    title = "diag 日志 sink"
    statement = "把扩展内部的告警追加写进 `~/.pi/agent/logs/pi-claude-code-tui.log`，永不抛出，也永不回退到 stdio。"
    description = "pi 在两帧之间把终端光标停在编辑器内，stderr 上的一行会打进输入框，所以 `writeDiagToFile` 的每一步都静默失败；超过 2 MiB 轮转到 `.log.1`，Windows 上旧 `.1` 被占用时 unlink 后重试一次。"
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("diag")) {
    owns = [impl.glob("extensions/lib/diag.ts", "diag 日志文件与轮转")]
}

ael.Component("usage") {
    title = "UsageTracker 与用量快照"
    statement = "按 pi 事件累计一次会话的 token 与费用，向 status row 提供一份可序列化的快照，不关心用量来自哪个事件。"
    description = "`status-snapshot.ts` 的 `UsageTracker`：`message_end`、子任务的 usage、core bus 发布的宿主用量都喂进同一个累加器；status row 每次刷新只读缓存里的快照，渲染热路径不重扫。"
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("status")
        ref.component("statusline")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("usage")) {
    owns = [impl.glob("extensions/lib/status-snapshot.ts", "UsageTracker 与快照类型")]
}

ael.Component("bus") {
    title = "core capability bus 客户端"
    statement = "通过 globalThis 上带版本号的 Symbol 键与 `pi-claude-code-core` 握手（presence 声明、重试、快照读取），不假设两个包的加载顺序。"
    description = "`core-bus.ts` 的 `createCoreBusClient` 持有三条通道的订阅（notification tail queue / observation sites / display.footer），`activate` 声明 presence、`retry` 在每帧渲染前补一次握手；`obs-savings.ts` 读 Observation Pack 的节省统计。两者只认 globalThis 上的 Symbol 键，不 import core 的代码。"
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("bus")) {
    owns = [
        impl.glob("extensions/lib/core-bus.ts", "core capability bus 客户端：presence、retry、三通道订阅")
        impl.glob("extensions/lib/obs-savings.ts", "Observation Pack 节省统计读取")
    ]
}

ael.Component("proto") {
    title = "pi-tui prototype 补丁适配"
    statement = "在 pi-tui 组件的 prototype 上安装幂等的显示层补丁，让 CC 风格的行替换 pi 自己的消息组件渲染。"
    description = "jiti 在 `moduleCache: false` 下同一个类可能有多个模块实例，所以每个补丁先查安装标记再安装；只替换 render，不碰工具的 `execute`，也不碰发给模型的内容。notice tap 的 original 调用必须是最后一步。"
    uses = [ref.component("tokens")]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("proto")) {
    owns = [impl.glob("extensions/lib/pi-proto-adapter.ts", "pi-tui prototype 补丁、notice tap 与版本门控")]
}

ael.Component("rows") {
    title = "tool-row 渲染"
    statement = "把 pi 的工具调用与结果渲染成 CC 风格的 tool row：状态圆点、工具名、参数摘要与 `⎿` result slot；结果超过三行折叠，ctrl+o 展开。"
    description = "`cc-rows.ts` 是核心：`textOfResult` 把工具输出的 CRLF 一次性归一为 LF，`ccResult` 据此计数物理行、截断、折叠。`takeover-rules.ts` 是接管决策矩阵，决定哪个工具由本包渲染、何时让路给 pi 原渲染器（原样返回 `next()`）；其余 `cc-*-row.ts` 各管一种 row（bg-task、API error、compaction、skill）。"
    uses = [
        ref.component("tokens")
        ref.component("proto")
        ref.component("chrome")
    ]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("subagents")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("rows")) {
    owns = [
        impl.glob("extensions/lib/cc-rows.ts", "call row、⎿ result slot、CRLF 归一与折叠")
        impl.glob("extensions/lib/tool-summary.ts", "schema 驱动的工具参数一行摘要")
        impl.glob("extensions/lib/takeover-rules.ts", "takeover 决策矩阵与 channel phase")
        impl.glob("extensions/lib/bg-task-row.ts", "bg-task row")
        impl.glob("extensions/lib/cc-api-error-row.ts", "API error row")
        impl.glob("extensions/lib/cc-compaction-row.ts", "compaction 摘要 row")
        impl.glob("extensions/lib/cc-skill-row.ts", "skill 调用 row")
        impl.glob("extensions/lib/cc-skill-order.ts", "skill 消息排序的 prototype 补丁")
        impl.glob("extensions/lib/cc-markdown.ts", "assistant 消息的 Markdown 着色")
    ]
}

ael.Component("subagents") {
    title = "pi-subagents typed 工具的 tool row"
    statement = "为 `pi-subagents` 的九个 typed 工具提供 CC 风格的 call row、fleet 花名册行与 workflow lane 行，经 pi 的 `registerToolRenderer` 通道接入。"
    description = "`subagent-presentation.ts` 用 pi 事件总线上的 `pi-subagents:presentation:v1:*` 事件完成注册握手（probe → register → withdraw），`cc-subagent-rows.ts` 渲染各行。不 import tool-row 渲染的内部实现，只共享 `format.ts`。"
    uses = [ref.component("tokens")]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("proto")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("subagents")) {
    owns = [
        impl.glob("extensions/lib/subagent-presentation.ts", "与 pi-subagents 的注册握手与 row 模型")
        impl.glob("extensions/lib/cc-subagent-rows.ts", "subagent call row、fleet 花名册行、workflow lane 行")
    ]
}

ael.Component("statusline") {
    title = "statusline 协议"
    statement = "合成 CC 形状的 JSON 喂给用户命令，或由进程内的纯渲染器直接产出 statusline；两条路径对同一输入逐字节一致。"
    description = "`statusline.ts` 的 `StatuslineRunner` 在 pi 为自己的 shell 工具解析出的 shell 里运行命令（250 ms debounce、2 s timeout、SIGTERM 后 750 ms SIGKILL、最多 4 行 64 KiB）。默认不 spawn：`statusline-inprocess.ts` 调 `statusline-renderer.ts` 与 `git-segment-provider.ts`（读 `.git/HEAD`、`fs.watchFile` 监听、至多每 10 s 一次 `git status --porcelain`）；`forceScript` 才走 `statusline-default-script.ts` 的 bash+jq 参考脚本。"
    uses = [
        ref.component("tokens")
        ref.component("usage")
    ]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("status")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("statusline")) {
    owns = [
        impl.glob("extensions/lib/statusline.ts", "stdin JSON 合成、appendBadge、StatuslineRunner")
        impl.glob("extensions/lib/statusline-inprocess.ts", "进程内 StatuslineSource：InProcessStatusline")
        impl.glob("extensions/lib/statusline-renderer.ts", "statusline 纯渲染函数（与参考脚本 parity）")
        impl.glob("extensions/lib/statusline-default-script.ts", "内嵌的 bash+jq 参考脚本源码")
        impl.glob("extensions/lib/git-segment-provider.ts", "git 段提供者：branch 与 dirty count")
    ]
}

ael.Component("status") {
    title = "Status row 与 footer"
    statement = "把模型、上下文、费用、运行指示与 git 段布局成输入框上方的两行——status row 与 footer——宽度不足时从右到左丢弃左侧段，右侧组始终完整贴右边缘。"
    description = "`cc-status-line.ts` 的 `statusRowLayout` / `composeFooterLines` 是纯函数，输入 `StatusFrame`；`run-state.ts` 的 `RunStateMachine` 驱动 spinner 与 completion line；`host-status.ts` 是宿主易变状态（permission mode、model、branch、宿主窗口）的单一 read model；`spinner-*.ts` 提供 verb 表与 shimmer 效果。"
    uses = [
        ref.component("tokens")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
    ]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("status")) {
    owns = [
        impl.glob("extensions/lib/cc-status-line.ts", "status row 与 footer 的布局")
        impl.glob("extensions/lib/run-state.ts", "运行指示 RunStateMachine")
        impl.glob("extensions/lib/host-status.ts", "permission mode 与宿主易变状态的 read model")
        impl.glob("extensions/lib/spinner-shimmer.ts", "spinner 的 shimmer 效果")
        impl.glob("extensions/lib/spinner-verbs.ts", "spinner verb 表")
    ]
}

ael.Component("chrome") {
    title = "编辑器、启动头与通知中心"
    statement = "CC 风格的编辑器、启动头、通知条与通知全文查看器；三者都只替换 pi 的显示 slot，不改输入处理与消息内容。"
    description = "`claude-tui-editor.ts` 用主题的 accent ANSI 序列渲染光标，并以假光标 APC 标记包住 pi 自己的光标；`pi-startup-header.ts` 渲染启动头与 tips；`cc-notices.ts` 维护 notice center，本包内部反馈只走 info 级 `notify`。"
    uses = [
        ref.component("tokens")
        ref.component("rows")
        ref.component("proto")
    ]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("subagents")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("chrome")) {
    owns = [
        impl.glob("extensions/lib/claude-tui-editor.ts", "CC 风格编辑器组件（假光标 APC 标记）")
        impl.glob("extensions/lib/pi-startup-header.ts", "启动头与 tips")
        impl.glob("extensions/lib/cc-notices.ts", "notice center 与通知条")
    ]
}

ael.Component("config") {
    title = "偏好持久化与设置菜单"
    statement = "读写 `~/.pi/agent/claude-tui.json`：经本进程独有的临时文件 rename 替换，坏输入回退默认值，多个 pi 进程共享同一份。"
    description = "`prefs.ts` 的 `loadPrefs` 先剥掉 UTF-8 BOM 再解析；`settings-menu.ts` 是 `/claude-tui` 的开关面板，每次变更立即持久化。"
    uses = [ref.component("chrome")]
    preserves = [ref.invariant("prefs_replaced_atomically")]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("status")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("config")) {
    owns = [
        impl.glob("extensions/lib/prefs.ts", "claude-tui.json 的 read-modify-write")
        impl.glob("extensions/lib/settings-menu.ts", "/claude-tui 设置菜单")
    ]
}

ael.Component("dock") {
    title = "External dock（外部停靠）"
    statement = "让别的扩展替本包渲染 status row 与 footer：在 globalThis 的版本化 Symbol 键上发布 `{ renderStatus, renderFooter }`，本包渲染前先读取。"
    description = "`external-dock.ts` 是唯一被子代理镜像（Inspect）与会话控制器共享的接口文件：`globalThis[Symbol.for(\"pi-cc-tui.external-dock.v1\")]` 上一个 `{ version: 1, instance, renderStatus?, renderFooter? }`；后写者胜，本包只在 `readExternalDock()` 返回渲染函数时让路。"
    uses = [ref.component("status")]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("dock")) {
    owns = [impl.glob("extensions/lib/external-dock.ts", "external dock 契约的发布与读取")]
}

ael.Component("session") {
    title = "ReplicaSession 会话控制器"
    statement = "`ReplicaSession` 是唯一的构造根：按固定顺序启用各个 ui slot，任一步失败整体回滚，并把 pi 事件翻译为 statusline 刷新与 row 渲染。"
    description = "`replica-session.ts` 持有 `sessionState`（inactive / enabling / active / disposing）、tool-row 的 channel phase、footer 模式与 statusline 的合并刷新；`ctx` 与 `ctx.ui.theme` 会随 session 切换或 `/reload` 失效，所以每次使用都从当前 ctx 读取，不长期持有闭包。"
    uses = [
        ref.component("tokens")
        ref.component("diag")
        ref.component("usage")
        ref.component("bus")
        ref.component("rows")
        ref.component("statusline")
        ref.component("status")
        ref.component("chrome")
        ref.component("config")
        ref.component("dock")
    ]
    forbids = [
        ref.component("entry")
        ref.component("subagents")
        ref.component("proto")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("session")) {
    owns = [impl.glob("extensions/lib/replica-session.ts", "ReplicaSession：生命周期、事件处理、collectFrame 帧收集")]
}

ael.Component("entry") {
    title = "扩展入口（entry wiring）"
    statement = "把各部件注册进 pi：`registerToolRenderer`、`registerCommand`、`pi.on`，并构造唯一的 `ReplicaSession`；入口只接线，不含业务逻辑。"
    description = "`extensions/claude-code-tui.ts` 是 pi 加载的唯一入口：`session_start` 时 enable、`session_shutdown` 时 shutdown，`/claude-*` 命令一行转发给会话控制器；只有与 pi 类绑定、必须在加载期存在的 patch 集留在入口。"
    uses = [
        ref.component("tokens")
        ref.component("diag")
        ref.component("bus")
        ref.component("proto")
        ref.component("rows")
        ref.component("subagents")
        ref.component("status")
        ref.component("chrome")
        ref.component("config")
        ref.component("session")
    ]
    forbids = [
        ref.component("statusline")
        ref.component("usage")
        ref.component("dock")
        ref.component("mirror")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("entry")) {
    owns = [impl.glob("extensions/claude-code-tui.ts", "pi 扩展入口（wiring）")]
}

ael.Component("mirror") {
    title = "子代理镜像（Inspect）"
    statement = "供 Inspect 插件在分屏里起一个镜像会话：tail 子任务的 `session.jsonl`，用父会话同一个 pi 重放对话；普通会话不加载。"
    description = "`mirror/cc-subagent-mirror.ts` 是独立入口（Inspect 用 `pi --offline --no-mcp -ne -e <本包入口> -e <此文件> --no-session` 另起一个 pi）；`cc-mirror-tail.ts` 按字节偏移增量 tail，`cc-mirror-transcript.ts` 把会话条目归约成显示事件，`cc-mirror-session.ts` 承接输入与 pi-subagents 控制通道，`cc-mirror-rows.ts` 渲染两行。复用 tool row 与 spinner，但不经 ReplicaSession。"
    uses = [
        ref.component("tokens")
        ref.component("rows")
        ref.component("status")
        ref.component("dock")
    ]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("subagents")
        ref.component("proto")
        ref.component("statusline")
        ref.component("usage")
        ref.component("bus")
        ref.component("chrome")
        ref.component("config")
        ref.component("toolchain")
    ]
}
impl.Bind(ref.component("mirror")) {
    owns = [
        impl.glob("mirror/cc-subagent-mirror.ts", "子代理镜像入口（Inspect）")
        impl.glob("extensions/lib/cc-mirror-session.ts", "镜像会话状态机与 pi-subagents 控制通道")
        impl.glob("extensions/lib/cc-mirror-tail.ts", "session.jsonl 按字节偏移的增量 tail")
        impl.glob("extensions/lib/cc-mirror-transcript.ts", "会话条目到显示事件的纯归约")
        impl.glob("extensions/lib/cc-mirror-rows.ts", "镜像两行的纯渲染")
    ]
}

ael.Component("toolchain") {
    title = "仓库工具链"
    statement = "lint、typecheck 与两个 benchmark 脚本：只 import 生产模块做度量，不参与 pi 运行时。"
    description = "`check.mjs` 用 `process.execPath` 运行 TypeScript 的 JS 入口（Windows 上没有可执行的 `.bin/tsc`），再依次跑两个 lint；`bench-*.mjs` import 生产模块，度量渲染热路径的常驻结构与 statusline。"
    uses = [
        ref.component("rows")
        ref.component("status")
        ref.component("statusline")
        ref.component("chrome")
    ]
    forbids = [
        ref.component("entry")
        ref.component("session")
        ref.component("subagents")
        ref.component("proto")
        ref.component("usage")
        ref.component("bus")
        ref.component("config")
        ref.component("dock")
        ref.component("mirror")
    ]
}
impl.Bind(ref.component("toolchain")) {
    owns = [
        impl.glob("scripts/check.mjs", "lint 与 typecheck 的总入口")
        impl.glob("scripts/lint-source.mjs", "源码 lint 规则")
        impl.glob("scripts/lint-comments.mjs", "注释 lint")
        impl.glob("scripts/bench-runtime.mjs", "渲染热路径常驻结构 benchmark")
        impl.glob("scripts/bench-statusline.mjs", "statusline benchmark")
    ]
}
