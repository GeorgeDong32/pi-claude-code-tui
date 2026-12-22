import ael
import ael.impl
import ael.ref

# 组件按真实模块和导入边界划分（`ael scan --jsonl` 的 76 条文件级导入边）。
# `uses` 只写代码里确实存在的直接导入；`forbids` 只写「下游不得反向依赖上游」这条真成立的边界。

ael.Component("tokens") {
    title = "主题与格式化"
    statement = "给所有渲染部件共用的纯函数：CC 主题 token、按键提示、数字与路径格式化，自己不依赖任何本仓模块。"
    description = "`cc-style.ts` 包住 pi 的 `keyText` 和 token 名；`format.ts` 的 `formatCwd` 只在路径边界处把家目录缩成 `~`，Windows 路径大小写不敏感，Git Bash 导出的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`。"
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
        impl.glob("extensions/lib/cc-style.ts", "CC 主题 token 与按键提示")
        impl.glob("extensions/lib/format.ts", "数字、用量、路径的显示格式化")
    ]
}

ael.Component("diag") {
    title = "诊断日志"
    statement = "把扩展内部的告警写进 `~/.pi/agent/logs/pi-claude-code-tui.log`，永不抛出，也永不退回 stdio。"
    description = "pi 把终端光标停在编辑器里，stderr 上的一行会打进输入框，所以 `writeDiagToFile` 的每一步都静默失败；超过 2 MiB 轮转到 `.log.1`，Windows 上旧 `.1` 被占用时删掉再试一次。"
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
    owns = [impl.glob("extensions/lib/diag.ts", "文件日志与轮转")]
}

ael.Component("usage") {
    title = "用量快照"
    statement = "累计一次会话的 token 与费用，给状态行一份可序列化的快照，不关心它从哪个事件来。"
    description = "`status-snapshot.ts` 的 `UsageTracker`：`message_end`、子任务用量、core 总线的用量都喂进同一个累加器，状态行每次刷新取一份快照。"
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
    title = "core 事件总线"
    statement = "通过 globalThis 上的版本化符号与 `pi-claude-code-core` 握手，读取它发布的用量和宿主状态，加载顺序不假设。"
    description = "`core-bus.ts` 的 `createCoreBusClient` 带 `activate`、`retry` 和快照读取；`obs-savings.ts` 读 Observation Pack 的节省统计。两者都只认 globalThis 上的符号，不 import core 的代码。"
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
        impl.glob("extensions/lib/core-bus.ts", "与 pi-claude-code-core 的握手与快照读取")
        impl.glob("extensions/lib/obs-savings.ts", "Observation Pack 的节省统计读取")
    ]
}

ael.Component("proto") {
    title = "pi 原型适配"
    statement = "在 pi-tui 组件的原型上做幂等的显示层补丁，让 CC 风格的行能替换 pi 自己的消息组件。"
    description = "jiti 在 `moduleCache: false` 下同一个类可能有多个模块实例，所以每个补丁都先查标记再安装；只换渲染，不碰 `execute`，也不碰发给模型的内容。"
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
    owns = [impl.glob("extensions/lib/pi-proto-adapter.ts", "pi-tui 原型补丁与版本门控")]
}

ael.Component("rows") {
    title = "工具行渲染"
    statement = "把 pi 的工具调用和结果画成 CC 风格的行：圆点、工具名、参数摘要、`⎿` 结果槽，超过三行折叠到 ctrl+o 展开。"
    description = "`cc-rows.ts` 是核心；`textOfResult` 把工具输出的 CRLF 一次性归一成 LF，`ccResult` 据此数行、截断、折叠。`takeover-rules.ts` 决定哪个工具由本包接管、何时让路给原渲染器；其余 `cc-*-row.ts` 各管一种行（后台任务、API 错误、压缩、技能）。"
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
        impl.glob("extensions/lib/cc-rows.ts", "工具调用行、结果槽、CRLF 归一与折叠")
        impl.glob("extensions/lib/tool-summary.ts", "工具参数的一行摘要")
        impl.glob("extensions/lib/takeover-rules.ts", "接管决策与工具行通道阶段")
        impl.glob("extensions/lib/bg-task-row.ts", "后台任务行")
        impl.glob("extensions/lib/cc-api-error-row.ts", "API 错误行")
        impl.glob("extensions/lib/cc-compaction-row.ts", "压缩摘要行")
        impl.glob("extensions/lib/cc-skill-row.ts", "技能调用行")
        impl.glob("extensions/lib/cc-skill-order.ts", "技能消息的排序补丁")
        impl.glob("extensions/lib/cc-markdown.ts", "助手消息的 Markdown 着色")
    ]
}

ael.Component("subagents") {
    title = "子代理展示"
    statement = "给 `pi-subagents` 的九个 typed 工具提供 CC 风格的调用行、花名册与工作流行，经 pi 的 renderer 通道接入。"
    description = "`subagent-presentation.ts` 用 pi 事件总线上的 `pi-subagents:presentation:v1:*` 事件完成注册握手（probe → register → withdraw），`cc-subagent-rows.ts` 画行。它不 import 工具行渲染的内部，只共享 `format.ts`。"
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
        impl.glob("extensions/lib/subagent-presentation.ts", "与 pi-subagents 的注册握手与行模型")
        impl.glob("extensions/lib/cc-subagent-rows.ts", "子代理调用行、花名册行、工作流行")
    ]
}

ael.Component("statusline") {
    title = "statusline 协议"
    statement = "合成 CC 形状的 JSON 喂给用户命令，或者用进程内的纯渲染器直接出状态行，两条路径输出逐字节一致。"
    description = "`statusline.ts` 的 `StatuslineRunner` 在 pi 为自己的 shell 工具解析的 shell 里运行命令（250 ms 合并、2 s 超时、SIGTERM 后 750 ms SIGKILL、最多 4 行 64 KiB）；默认不 spawn，`statusline-inprocess.ts` 调 `statusline-renderer.ts` 和 `git-segment-provider.ts`（读 `.git/HEAD`、`fs.watchFile`、至多每 10 s 一次 `git status`）。`forceScript` 才走 `statusline-default-script.ts` 那段 bash+jq。"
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
        impl.glob("extensions/lib/statusline.ts", "JSON 合成、badge、StatuslineRunner")
        impl.glob("extensions/lib/statusline-inprocess.ts", "进程内状态行源")
        impl.glob("extensions/lib/statusline-renderer.ts", "状态行纯渲染函数")
        impl.glob("extensions/lib/statusline-default-script.ts", "内嵌的 bash+jq 参考脚本")
        impl.glob("extensions/lib/git-segment-provider.ts", "分支与脏文件数提供者")
    ]
}

ael.Component("status") {
    title = "状态行与底栏"
    statement = "把模型、上下文、费用、运行指示和 git 段排成输入框上方的两行：状态行与底栏，宽度不够时从右到左丢段。"
    description = "`cc-status-line.ts` 的 `statusRowLayout`/`composeFooterLines` 是纯函数；`run-state.ts` 的 `RunStateMachine` 驱动 spinner 与完成行；`host-status.ts` 从 core 总线读权限模式和宿主状态；`spinner-*.ts` 提供动词与闪光。"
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
        impl.glob("extensions/lib/cc-status-line.ts", "状态行与底栏的布局")
        impl.glob("extensions/lib/run-state.ts", "运行指示的状态机")
        impl.glob("extensions/lib/host-status.ts", "权限模式与宿主状态读取")
        impl.glob("extensions/lib/spinner-shimmer.ts", "spinner 的闪光效果")
        impl.glob("extensions/lib/spinner-verbs.ts", "spinner 动词表")
    ]
}

ael.Component("chrome") {
    title = "编辑器、头图与通知"
    statement = "CC 风格的编辑器、启动头图、通知条与全文查看器：三者都只替 pi 的显示槽，不改输入处理和消息内容。"
    description = "`claude-tui-editor.ts` 用主题的 accent 序列画光标，并以假光标标记包住 pi 自己的光标；`pi-startup-header.ts` 画头图和每日提示；`cc-notices.ts` 维护通知中心，只以 info 级 `notify` 给宿主反馈。"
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
        impl.glob("extensions/lib/claude-tui-editor.ts", "CC 风格编辑器组件")
        impl.glob("extensions/lib/pi-startup-header.ts", "启动头图")
        impl.glob("extensions/lib/cc-notices.ts", "通知中心与通知条")
    ]
}

ael.Component("config") {
    title = "偏好与设置菜单"
    statement = "读写 `~/.pi/agent/claude-tui.json`：本进程独有的临时文件再 rename，坏输入回退默认，多个 pi 进程共享同一份。"
    description = "`prefs.ts` 的 `loadPrefs` 剥掉 UTF-8 BOM 后解析；`settings-menu.ts` 是 `/claude-tui` 的开关面板，每次变更持久化。"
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
        impl.glob("extensions/lib/prefs.ts", "claude-tui.json 的读改写")
        impl.glob("extensions/lib/settings-menu.ts", "/claude-tui 设置菜单")
    ]
}

ael.Component("dock") {
    title = "外部停靠"
    statement = "让别的扩展替本包画状态行和底栏：在 globalThis 的版本化符号上发布 `{ renderStatus, renderFooter }`，本包画之前先读。"
    description = "`external-dock.ts` 是唯一被 Inspect 镜像和会话控制器共享的接口文件；停靠者后写者胜，本包只在 `readExternalDock()` 返回渲染函数时让路。"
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
    owns = [impl.glob("extensions/lib/external-dock.ts", "外部停靠的发布与读取")]
}

ael.Component("session") {
    title = "会话控制器"
    statement = "`ReplicaSession` 是唯一的构造根：按固定顺序启用各个显示槽，任一步失败整体回滚，并把 pi 的事件翻译成状态行刷新和行渲染。"
    description = "`replica-session.ts` 持有 `sessionState`（inactive / enabling / active / disposing）、工具行通道阶段、footer 模式与 statusline 的合并刷新；`ctx` 与 `ctx.ui.theme` 会随 session 替换或 `/reload` 失效，所以每次都从当前 ctx 取。"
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
    owns = [impl.glob("extensions/lib/replica-session.ts", "生命周期控制器、事件处理、帧收集")]
}

ael.Component("entry") {
    title = "入口接线"
    statement = "把各个部件注册进 pi：`registerToolRenderer`、`registerCommand`、`pi.on`，并把它们装进一个 `ReplicaSession`；自己不含业务逻辑。"
    description = "`extensions/claude-code-tui.ts` 是 pi 加载的唯一入口；它决定 `session_start` 时 enable、`session_shutdown` 时 shutdown，并把 `/claude-*` 命令接到会话控制器。"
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
    owns = [impl.glob("extensions/claude-code-tui.ts", "pi 扩展入口")]
}

ael.Component("mirror") {
    title = "Inspect 分屏镜像"
    statement = "供 Inspect 插件在分屏里起一个镜像会话：tail 子任务的 `session.jsonl`，用父会话同一个 pi 重放对话，普通会话不加载。"
    description = "`mirror/cc-subagent-mirror.ts` 是独立入口；`cc-mirror-tail.ts` 做增量读取，`cc-mirror-transcript.ts` 把消息行翻成镜像视图，`cc-mirror-session.ts` 承接输入与控制通道，`cc-mirror-rows.ts` 画行。它复用工具行与 spinner，但不经会话控制器。"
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
        impl.glob("mirror/cc-subagent-mirror.ts", "镜像入口")
        impl.glob("extensions/lib/cc-mirror-session.ts", "镜像会话与控制通道")
        impl.glob("extensions/lib/cc-mirror-tail.ts", "session.jsonl 的增量 tail")
        impl.glob("extensions/lib/cc-mirror-transcript.ts", "消息行到镜像视图的翻译")
        impl.glob("extensions/lib/cc-mirror-rows.ts", "镜像的行渲染")
    ]
}

ael.Component("toolchain") {
    title = "仓库工具链"
    statement = "lint、类型检查和两个基准脚本：只读生产模块做度量，不参与 pi 运行时。"
    description = "`check.mjs` 用 `process.execPath` 跑 TypeScript 的 JS 入口（Windows 没有 `.bin/tsc` 可执行），再跑两个 lint；`bench-*.mjs` import 生产模块做渲染热路径和 statusline 的基准。"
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
        impl.glob("scripts/check.mjs", "lint 与类型检查的总入口")
        impl.glob("scripts/lint-source.mjs", "源码 lint 规则")
        impl.glob("scripts/lint-comments.mjs", "注释 lint")
        impl.glob("scripts/bench-runtime.mjs", "渲染热路径基准")
        impl.glob("scripts/bench-statusline.mjs", "statusline 基准")
    ]
}
