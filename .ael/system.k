import ael
import ael.impl
import ael.ref

# 两级组件：父组件只声明边界（forbids 由子组件继承），子组件拥有文件并声明 uses。
# 边界与导入边来自 `ael scan --jsonl`（76 条文件级导入边，含 `import type`）与源码阅读。

# ---------------------------------------------------------------------------
# 外部组件（第三方，不在本仓）
# ---------------------------------------------------------------------------

ael.Component("pi_host") {
    external = True
    title = "pi 与 pi-tui"
    statement = "宿主：`@earendil-works/pi-coding-agent` 的 ExtensionAPI 与 `@earendil-works/pi-tui` 的终端组件、宽度函数和 shell 解析。"
    description = "本包只 import 两个包的公开导出：`registerToolRenderer`、`registerCommand`、`pi.on`、`ui.*` 槽、`getSettings`、`getShellConfig`、`visibleWidth`、`truncateToWidth`。pi 未导出的形状一律写 `Like` 镜像接口加版本门控。"
    implements = [
        ref.interface("pi_extension_api")
        ref.interface("pi_tui_rendering")
    ]
}
impl.Bind(ref.component("pi_host")) {
    packages = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui"]
}

ael.Component("core") {
    external = True
    title = "pi-claude-code-core"
    statement = "能力总线的那一端：在 globalThis 上发布冻结的版本化快照与 presence 键，本包只读不写。"
    description = "core 发布 `globalThis.__piClaudeCodeCore`（`version`、`revision`、`onChange` 订阅、notification tail queue、observation sites、display.footer 三条通道）以及 presence 键；pm 与 bg-shell 的 typed 对象也在 globalThis 上。本仓不 import core 的代码。"
    implements = [ref.interface("capability_bus_v2")]
}
impl.Bind(ref.component("core")) {
    packages = ["pi-claude-code-core"]
}

ael.Component("pi_subagents") {
    external = True
    title = "pi-subagents"
    statement = "子代理扩展：在 pi 事件总线上以 `pi-subagents:presentation:v1:*` 事件应答注册握手，并提供 `steer` / `stop` 控制通道。"
    description = "握手事件：`probe`（本包询问）、`ready`（对方宣布就绪）、`register`（本包注册渲染器）、`withdraw`（撤回）、`diagnostic`（对方诊断）。协议版本 `SUBAGENT_PRESENTATION_PROTOCOL_VERSION = 1`。"
    implements = [ref.interface("subagent_presentation_v1")]
}
impl.Bind(ref.component("pi_subagents")) {
    packages = ["pi-subagents"]
}

# ---------------------------------------------------------------------------
# 接口
# ---------------------------------------------------------------------------

ael.Interface("pi_extension_api") {
    mechanism = "plugin"
    compatibility = "随 pi 版本变化；升级前先比对 dist 导出，未导出形状只走 Like 镜像接口加版本门控"
    delivery = "pi 进程内：包的默认导出是工厂，收到 ExtensionAPI；之后靠事件、命令与 ui 槽交互"
    title = "pi 扩展接口"
    statement = "pi 只认包的默认导出工厂，把 ExtensionAPI 交给它；本包订阅事件、注册命令与渲染器，并通过 ui 槽替换显示。"
    description = "本包订阅的事件：session_start、session_shutdown、agent_start、agent_settled、message_end、model_select、session_before_compact、session_compact、session_compact_failed、session_tree、mcp_servers_change。命令：/claude-tui、/claude-tools、/claude-footer、/claude-statusline、/claude-verb、/notice。渲染器走 `registerToolRenderer`；显示槽是 setHeader、setEditorComponent、setWidget、setFooter、notify；设置经 `getSettings()`（本包只读 shellPath）。"
    preserves = [ref.invariant("render_never_throws")]
}

ael.Interface("pi_tui_rendering") {
    mechanism = "api"
    compatibility = "pi-tui 的导出；宽度函数与截断标记的形态随版本变化"
    delivery = "进程内函数调用：渲染回调返回行数组，主屏按 visibleWidth 判宽"
    title = "pi-tui 渲染原语"
    statement = "渲染只用 pi-tui 的 visibleWidth 与 truncateToWidth 计算和截断宽度，组件以 render / invalidate 协议交给主屏。"
    description = "主屏会对更宽的行抛 `Rendered line N exceeds terminal width` 并停止 TUI；截断标记的精确形态是 pi-tui 自己的。"
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Interface("capability_bus_v2") {
    mechanism = "format"
    compatibility = "快照 version 2；legacy 的 __piPermissionModes 与 __pmWorkingStats 键只在无 typed 来源时读取"
    delivery = "globalThis.__piClaudeCodeCore：整快照替换、revision 单调递增、订阅用快照携带的 onChange；另有一个 presence 键"
    title = "能力总线 v2"
    statement = "本包通过 globalThis 上冻结的快照读取 permission mode、working stats、宿主用量与 display.footer 行，并用 presence 键声明自己在场。"
    description = "三条订阅通道：notification tail queue、observation sites、display.footer。onChange 不回放当前状态，所以 attach 时先读一次快照；加载顺序不可假设，握手失败在每次渲染前重试。"
    preserves = [ref.invariant("host_reads_fail_open")]
}

ael.Interface("statusline_stdio_protocol") {
    mechanism = "wire"
    compatibility = "字段名沿用 Claude Code 参考脚本读取的名字；多出的 pi.cost_usd、pi.effort、pi.provider 由脚本的 // 回退兜底"
    delivery = "一次性子进程：stdin 喂一份 UTF-8 JSON，stdout 行原样渲染（含 ANSI），stderr 丢弃；2 s 超时，至多 4 行 64 KiB"
    title = "statusline stdio 协议"
    statement = "用户命令以子进程运行一次：stdin 是 CC 形状的 JSON，stdout 的前四行成为 statusline，stderr 丢弃，环境变量 OVERRIDE_TERM_WIDTH 给出行宽。"
    description = "`~/.claude/statusline-command.sh` 零改动复用；参考脚本是 bash+jq。命令在 pi 为自己的 shell 工具解析出的 shell 里以 `-c` 运行。"
    preserves = [ref.invariant("statusline_input_contract")]
}

ael.Interface("external_dock_v1") {
    mechanism = "plugin"
    compatibility = "version 1：别的版本的 dock 被当作不存在"
    delivery = "globalThis[Symbol.for(\"pi-cc-tui.external-dock.v1\")] 上的对象 { version: 1, instance, renderStatus?, renderFooter? }，后写者胜"
    title = "外部停靠 v1"
    statement = "别的扩展在 globalThis 的版本化 Symbol 键上发布渲染函数，替本会话画 status row 与 footer；本包画之前先读。"
    description = "pi 以 jiti `moduleCache: false` 加载每个扩展，各扩展是不同的模块实例，globalThis 是唯一共享对象。镜像启动时发布 dock，会话控制器在每次 collectFrame 前读取。"
    preserves = [ref.invariant("render_never_throws")]
}

ael.Interface("subagent_presentation_v1") {
    mechanism = "stream"
    compatibility = "协议版本 1；ready 载荷的 protocol 不等于 1 时状态记为 unsupported 并撤回"
    delivery = "pi 事件总线上的五种事件：probe / ready / register / withdraw / diagnostic；握手超时 250 ms 记为 no-host"
    title = "子代理展示握手 v1"
    statement = "本包与 pi-subagents 通过 pi 事件总线完成注册握手：本包先 probe，收到 ready 或应答后 register，退出时 withdraw。"
    description = "桥的状态是 off / registering / active / unsupported / no-host；对方就绪事件随时可能先于本包加载到达，所以两边都同时监听与宣告。"
}

ael.Interface("claude_tui_prefs") {
    mechanism = "format"
    compatibility = "JSON，键缺省即默认值；未知键保留不删；UTF-8 BOM 容忍"
    delivery = "文件 ~/.pi/agent/claude-tui.json（PI_CODING_AGENT_DIR 可改目录），经临时文件 rename 原子替换"
    title = "claude-tui.json 偏好"
    statement = "本包的全部持久偏好都在 claude-tui.json：toolRows、statusLine（enabled / command / badge / forceScript）与 notices.mode。"
    description = "多个 pi 进程共享同一份文件；读时合并默认值，写时 read-modify-write 保留兄弟键。"
    preserves = [ref.invariant("prefs_replaced_atomically")]
}

# ---------------------------------------------------------------------------
# 叶子：显示工具与用量
# ---------------------------------------------------------------------------

ael.Component("present") {
    title = "显示工具"
    statement = "所有渲染部件共用的纯函数与日志 sink，不依赖任何其他内部组件。"
    description = "两个子组件 tokens 与 diag 都是叶子；任何向下的 import 都会在这里被 forbids 拦住。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "显示工具不得依赖会话控制器" }
        ael.Forbid(ref.component("seams")) { reason = "显示工具不得依赖跨包接缝" }
        ael.Forbid(ref.component("statusline")) { reason = "显示工具不得依赖 statusline 协议" }
        ael.Forbid(ref.component("status")) { reason = "显示工具不得依赖 status row" }
        ael.Forbid(ref.component("rows")) { reason = "显示工具不得依赖 tool row" }
        ael.Forbid(ref.component("subagents")) { reason = "显示工具不得依赖子代理展示" }
        ael.Forbid(ref.component("chrome")) { reason = "显示工具不得依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("mirror")) { reason = "显示工具不得依赖镜像" }
        ael.Forbid(ref.component("entry")) { reason = "叶子不依赖入口" }
        ael.Forbid(ref.component("usage")) { reason = "显示工具不得依赖用量" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}

ael.Component("tokens") {
    parent = ref.component("present")
    visibility = "public"
    title = "CC 主题 token 与格式化"
    statement = "供所有渲染部件共用的纯函数：CC 主题 token、按键提示、数字与路径格式化；不依赖任何本仓模块。"
    description = "`cc-style.ts` 封装 pi 的 `keyText` 与 token 名；`format.ts` 的 `formatCwd` 只在路径边界处把家目录前缀缩写为 `~`，Windows 路径大小写不敏感，Git Bash 导出的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`。"
    consumes = [ref.interface("pi_tui_rendering")]
    uses = [ael.Use(ref.component("pi_host")) { purpose = "pi 的 keyText 与 pi-tui 主题类型" }]
}
impl.Bind(ref.component("tokens")) {
    owns = [
        impl.glob("extensions/lib/cc-style.ts", "CC 主题 token 与 keyText 按键提示")
        impl.glob("extensions/lib/format.ts", "数字、用量、路径的显示格式化")
    ]
}

ael.Component("diag") {
    parent = ref.component("present")
    visibility = "public"
    title = "diag 日志 sink"
    statement = "把扩展内部的告警追加写进 `~/.pi/agent/logs/pi-claude-code-tui.log`，永不抛出，也永不回退到 stdio。"
    description = "pi 在两帧之间把终端光标停在编辑器内，stderr 上的一行会打进输入框，所以 `writeDiagToFile` 的每一步都静默失败；超过 2 MiB 轮转到 `.log.1`，Windows 上旧 `.1` 被占用时 unlink 后重试一次。"
    runtime = "pi 进程内；console_free_runtime 约束的唯一出口"
}
impl.Bind(ref.component("diag")) {
    owns = [impl.glob("extensions/lib/diag.ts", "diag 日志文件与轮转")]
}

ael.Component("usage") {
    title = "UsageTracker 与用量快照"
    statement = "按 pi 事件累计一次会话的 token 与费用，向 status row 提供一份可序列化的快照，不关心用量来自哪个事件。"
    description = "`status-snapshot.ts` 的 `UsageTracker`：`message_end`、子任务的 usage、core bus 发布的宿主用量都喂进同一个累加器；status row 每次刷新只读缓存里的快照，渲染热路径不重扫。"
    forbids = [
        ael.Forbid(ref.component("present")) { reason = "用量是纯数据，不依赖显示工具" }
        ael.Forbid(ref.component("session")) { reason = "叶子不依赖会话" }
        ael.Forbid(ref.component("seams")) { reason = "叶子不依赖接缝" }
        ael.Forbid(ref.component("statusline")) { reason = "叶子不依赖 statusline" }
        ael.Forbid(ref.component("status")) { reason = "叶子不依赖 status row" }
        ael.Forbid(ref.component("rows")) { reason = "叶子不依赖 tool row" }
        ael.Forbid(ref.component("subagents")) { reason = "叶子不依赖子代理展示" }
        ael.Forbid(ref.component("chrome")) { reason = "叶子不依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("mirror")) { reason = "叶子不依赖镜像" }
        ael.Forbid(ref.component("entry")) { reason = "叶子不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}
impl.Bind(ref.component("usage")) {
    owns = [impl.glob("extensions/lib/status-snapshot.ts", "UsageTracker 与快照类型")]
}

# ---------------------------------------------------------------------------
# 跨包接缝：core bus 客户端与 pi-tui prototype 补丁
# ---------------------------------------------------------------------------

ael.Component("seams") {
    title = "跨包接缝"
    statement = "只认 globalThis 与 pi 导出的两块接缝：core capability bus 的客户端，以及在 pi-tui prototype 上安装显示层补丁的机制。"
    description = "两者都是其他组件的下游：它们只 import tokens，不 import 任何渲染部件；bus 的快照与 presence 都是 globalThis 上的 Symbol 键，prototype 补丁只换渲染。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "接缝不依赖会话控制器" }
        ael.Forbid(ref.component("statusline")) { reason = "接缝不依赖 statusline 协议" }
        ael.Forbid(ref.component("status")) { reason = "接缝不依赖 status row" }
        ael.Forbid(ref.component("rows")) { reason = "接缝不依赖 tool row" }
        ael.Forbid(ref.component("subagents")) { reason = "接缝不依赖子代理展示" }
        ael.Forbid(ref.component("chrome")) { reason = "接缝不依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("mirror")) { reason = "接缝不依赖镜像" }
        ael.Forbid(ref.component("entry")) { reason = "接缝不依赖入口" }
        ael.Forbid(ref.component("usage")) { reason = "接缝不依赖用量" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}

ael.Component("bus") {
    parent = ref.component("seams")
    visibility = "public"
    title = "core capability bus 客户端"
    statement = "通过 globalThis 上带版本号的 Symbol 键与 `pi-claude-code-core` 握手（presence 声明、重试、快照读取），不假设两个包的加载顺序。"
    description = "`core-bus.ts` 的 `createCoreBusClient` 持有三条通道的订阅（notification tail queue / observation sites / display.footer），`activate` 声明 presence、`retry` 在每帧渲染前补一次握手；`obs-savings.ts` 读 Observation Pack 的节省统计。两者只认 globalThis 上的 Symbol 键，不 import core 的代码。"
    consumes = [ref.interface("capability_bus_v2")]
}
impl.Bind(ref.component("bus")) {
    owns = [
        impl.glob("extensions/lib/core-bus.ts", "core capability bus 客户端：presence、retry、三通道订阅")
        impl.glob("extensions/lib/obs-savings.ts", "Observation Pack 节省统计读取")
    ]
}

ael.Component("proto") {
    parent = ref.component("seams")
    visibility = "public"
    title = "pi-tui prototype 补丁适配"
    statement = "在 pi-tui 组件的 prototype 上安装幂等的显示层补丁，让 CC 风格的行替换 pi 自己的消息组件渲染。"
    description = "jiti 在 `moduleCache: false` 下同一个类可能有多个模块实例，所以每个补丁先查安装标记再安装；只替换 render，不碰工具的 `execute`，也不碰发给模型的内容。notice tap 的 original 调用必须是最后一步。"
    uses = [ael.Use(ref.component("tokens")) { purpose = "cc-style 的 token 与按键提示" }]
    consumes = [ref.interface("pi_tui_rendering")]
}
impl.Bind(ref.component("proto")) {
    owns = [impl.glob("extensions/lib/pi-proto-adapter.ts", "pi-tui prototype 补丁、notice tap 与版本门控")]
}

# ---------------------------------------------------------------------------
# statusline 协议
# ---------------------------------------------------------------------------

ael.Component("statusline") {
    title = "statusline 协议"
    statement = "合成 CC 形状的 JSON 喂给用户命令，或由进程内的纯渲染器直接产出 statusline；两条路径对同一输入逐字节一致。"
    description = "四个子组件：runner（脚本协议端）、inprocess（进程内 StatuslineSource 与参考脚本源码）、renderer（纯渲染函数）、git_segment（branch 与 dirty count 提供者）。statusline 只依赖 tokens、usage 与 pi_host。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "协议层不知道会话控制器" }
        ael.Forbid(ref.component("seams")) { reason = "协议层不读 core bus，也不打 prototype 补丁" }
        ael.Forbid(ref.component("status")) { reason = "statusline 在 status row 之下，不反向依赖" }
        ael.Forbid(ref.component("rows")) { reason = "协议层不依赖 tool row" }
        ael.Forbid(ref.component("subagents")) { reason = "协议层不依赖子代理展示" }
        ael.Forbid(ref.component("chrome")) { reason = "协议层不依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("mirror")) { reason = "协议层不依赖镜像" }
        ael.Forbid(ref.component("entry")) { reason = "协议层不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}

ael.Component("runner") {
    parent = ref.component("statusline")
    visibility = "public"
    title = "StatuslineRunner"
    statement = "在 pi 为自己的 shell 工具解析出的 shell 里运行用户命令：250 ms debounce、2 s timeout、SIGTERM 后 750 ms SIGKILL、至多 4 行 64 KiB，连续三次失败常驻错误行。"
    description = "`statusline.ts`：`buildStatuslineJson` 合成 stdin 文档，`appendBadge` 在行尾追加 badge，`StatuslineRunner` 用 `scheduler` 与 `spawnFn` 两个可注入的依赖驱动一次性子进程；`spawnCall` 调 pi 导出的 `getShellConfig(shellPath)`，Windows bash 经 `PI_BASH_COMMAND` 环境变量收命令，WSL 启动器改走 `-c`。"
    uses = [
        ael.Use(ref.component("usage")) { purpose = "UsageSnapshot 类型，合成 JSON 的输入" }
        ael.Use(ref.component("pi_host")) { purpose = "getShellConfig 与 SHELL_COMMAND_ENV_VAR：命令在哪个 shell 里运行" }
    ]
    implements = [ref.interface("statusline_stdio_protocol")]
    satisfies = [ref.requirement("windows_and_macos_parity")]
}
impl.Bind(ref.component("runner")) {
    owns = [impl.glob("extensions/lib/statusline.ts", "stdin JSON 合成、appendBadge、StatuslineRunner")]
}

ael.Component("inprocess") {
    parent = ref.component("statusline")
    visibility = "public"
    title = "InProcessStatusline"
    statement = "默认路径：不 spawn，用与参考脚本逐字节一致的纯渲染函数直接产出 statusline。"
    description = "`statusline-inprocess.ts` 实现 StatuslineSource，`statusline-renderer.ts` 的 `renderDefaultStatusline` 按段从右到左丢弃，`statusline-default-script.ts` 内嵌 bash+jq 参考脚本源码供 parity 测试与 forceScript 路径使用。"
    uses = [
        ael.Use(ref.component("git_segment")) { purpose = "branch 与 dirty count" }
        ael.Use(ref.component("runner")) { purpose = "StatuslineSource 契约与 appendBadge（类型导入）" }
        ael.Use(ref.component("renderer")) { purpose = "renderDefaultStatusline" }
    ]
    satisfies = [ref.requirement("windows_and_macos_parity")]
}
impl.Bind(ref.component("inprocess")) {
    owns = [
        impl.glob("extensions/lib/statusline-inprocess.ts", "进程内 StatuslineSource：InProcessStatusline")
        impl.glob("extensions/lib/statusline-default-script.ts", "内嵌的 bash+jq 参考脚本源码")
    ]
}

ael.Component("renderer") {
    parent = ref.component("statusline")
    visibility = "public"
    title = "renderDefaultStatusline"
    statement = "statusline 的纯渲染函数：目录、git 段、模型、上下文、费用按段从右到左丢弃，输出与 bash+jq 参考脚本逐字节一致。"
    description = "`statusline-renderer.ts` 只依赖 tokens；`StatuslineGitSegment` 类型定义在这里，git_segment 的 provider 实现它（类型导入的方向是 git_segment → renderer，不是反向）。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "formatCwd 与数字格式化" }
    ]
    consumes = [ref.interface("pi_tui_rendering")]
    satisfies = [ref.requirement("statusline_matches_reference_script"), ref.requirement("windows_and_macos_parity")]
}
impl.Bind(ref.component("renderer")) {
    owns = [impl.glob("extensions/lib/statusline-renderer.ts", "statusline 纯渲染函数（与参考脚本 parity）")]
}

ael.Component("git_segment") {
    parent = ref.component("statusline")
    visibility = "public"
    title = "git 段提供者"
    statement = "branch 读自 `.git/HEAD`，dirty count 来自至多每 10 s 一次的 `git status --porcelain`，HEAD、index 与分支引用用 `fs.watchFile` 监听。"
    description = "`git-segment-provider.ts`：worktree 的 `.git` 文件指针与 `commondir` 都解析；CRLF 输出按 `\\r?\\n` 切分；spawnGit 可注入，`persistent: false` 的 watch 不拖住事件循环。"
    uses = [ael.Use(ref.component("renderer")) { purpose = "StatuslineGitSegment 类型（类型导入）" }]
    satisfies = [ref.requirement("windows_and_macos_parity")]
}
impl.Bind(ref.component("git_segment")) {
    owns = [impl.glob("extensions/lib/git-segment-provider.ts", "git 段提供者：branch 与 dirty count")]
}

# ---------------------------------------------------------------------------
# status row 与 footer
# ---------------------------------------------------------------------------

ael.Component("status") {
    title = "Status row 与 footer"
    statement = "把模型、上下文、费用、运行指示与 git 段布局成输入框上方的两行——status row 与 footer——宽度不足时从右到左丢弃左侧段。"
    description = "四个子组件：status_row（布局纯函数）、run_indicator（RunStateMachine 与 spinner）、host_state（宿主易变状态的 read model）、dock（external dock 的发布与读取）。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "status row 不知道会话控制器" }
        ael.Forbid(ref.component("rows")) { reason = "status row 不依赖 tool row" }
        ael.Forbid(ref.component("subagents")) { reason = "status row 不依赖子代理展示" }
        ael.Forbid(ref.component("chrome")) { reason = "status row 不依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("mirror")) { reason = "status row 不依赖镜像" }
        ael.Forbid(ref.component("entry")) { reason = "不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}

ael.Component("status_row") {
    parent = ref.component("status")
    visibility = "public"
    title = "status row 与 footer 布局"
    statement = "status row 左侧是目录、git 段、模型与上下文，右侧是费用与 badge；宽度不足时从右到左丢弃左侧段，右侧组始终完整地贴在右边缘。"
    description = "`cc-status-line.ts`：`pinnedRightLayout` 给左侧至少留一格、右侧前至少留两格间隙，放不下就把左侧截到 `…`；`composeFooterLines` 把 statusline 行、mode / hints 行与 badge 排进同一个 `cc-footer` 挂件，天然定序。输入是 `StatusFrame`，输出是纯行数组。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "formatCcTokens / formatCcCost / formatDuration 与 token 名" }
        ael.Use(ref.component("runner")) { purpose = "appendBadge" }
        ael.Use(ref.component("host_state")) { purpose = "readHostState：StatusFrame 的宿主字段" }
        ael.Use(ref.component("run_indicator")) { purpose = "RunView 与 shimmer 效果" }
    
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 的 visibleWidth / truncateToWidth" }
    ]
    consumes = [ref.interface("pi_tui_rendering")]
    satisfies = [ref.requirement("cc_look_without_behaviour_change")]
}
impl.Bind(ref.component("status_row")) {
    owns = [impl.glob("extensions/lib/cc-status-line.ts", "status row 与 footer 的布局")]
}

ael.Component("run_indicator") {
    parent = ref.component("status")
    visibility = "public"
    title = "RunStateMachine 与 spinner"
    statement = "运行指示的状态机：idle 与 running 往返，compaction 作为叠加标志；spinner 的 verb 表与 shimmer 效果按 tick 前进。"
    description = "`run-state.ts` 的 `RunStateMachine` 以注入的 `setTick` / `clearTick` / `now` / `requestRender` 驱动，运行满一秒才留 completion line；`spinner-verbs.ts` 加权抽样动词，`spinner-shimmer.ts` 计算 shimmer 段。"
}
impl.Bind(ref.component("run_indicator")) {
    owns = [
        impl.glob("extensions/lib/run-state.ts", "运行指示 RunStateMachine")
        impl.glob("extensions/lib/spinner-shimmer.ts", "spinner 的 shimmer 效果")
        impl.glob("extensions/lib/spinner-verbs.ts", "spinner verb 表")
    ]
}

ael.Component("host_state") {
    parent = ref.component("status")
    visibility = "public"
    title = "宿主易变状态 read model"
    statement = "`readHostState` 是渲染时读取宿主易变状态的唯一入口：effort、permission mode、bg-shell 数、宿主用量、core footer 行，读不到的字段留空。"
    description = "`host-status.ts`：permission mode 按 tier 读取——typed 版本化对象优先，legacy 未类型化键只在无 typed 来源时读；bg-shell registry 来自 core 发布的 Symbol.for 全局；core 的结构化通道里 0 是有效数据而不是缺失。pi 未导出的形状用 `Like` 镜像接口。"
    uses = [
        ael.Use(ref.component("bus")) { purpose = "readCoreUsage 与 core 快照类型" }
        ael.Use(ref.component("usage")) { purpose = "UsageSnapshot 类型" }
    ]
    consumes = [ref.interface("capability_bus_v2")]
}
impl.Bind(ref.component("host_state")) {
    owns = [impl.glob("extensions/lib/host-status.ts", "permission mode 与宿主易变状态的 read model")]
}

ael.Component("dock") {
    parent = ref.component("status")
    visibility = "public"
    title = "External dock（外部停靠）"
    statement = "让别的扩展替本包渲染 status row 与 footer：在 globalThis 的版本化 Symbol 键上发布 `{ renderStatus, renderFooter }`，本包渲染前先读取。"
    description = "`external-dock.ts` 的 `publishExternalDock` / `readExternalDock` / `clearExternalDock`：键是 `Symbol.for(\"pi-cc-tui.external-dock.v1\")`，别的版本的 dock 被当作不存在；后写者胜。子代理镜像（Inspect）在扩展工厂里就发布 dock，早于任何 session_start。"
    uses = [ael.Use(ref.component("status_row")) { purpose = "StatusTheme 类型（类型导入）" }]
    implements = [ref.interface("external_dock_v1")]
}
impl.Bind(ref.component("dock")) {
    owns = [impl.glob("extensions/lib/external-dock.ts", "external dock 契约的发布与读取")]
}

# ---------------------------------------------------------------------------
# tool row 渲染
# ---------------------------------------------------------------------------

ael.Component("rows") {
    title = "tool-row 渲染"
    statement = "把 pi 的工具调用与结果渲染成 CC 风格的 tool row：状态圆点、工具名、参数摘要与 `⎿` result slot；结果超过三行折叠，ctrl+o 展开。"
    description = "三个子组件：tool_rows（接管决策、call row、result slot）、special_rows（bg-task、API error、compaction、skill 四种行与 skill 排序补丁）、markdown（assistant 消息着色与 user 消息色条）。rows 只向下依赖 tokens、proto 与 chrome.editor。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "渲染器不知道会话控制器；channel phase 由入参传入" }
        ael.Forbid(ref.component("status")) { reason = "tool row 不读 status row 的宿主状态" }
        ael.Forbid(ref.component("statusline")) { reason = "tool row 不依赖 statusline 协议" }
        ael.Forbid(ref.component("subagents")) { reason = "子代理行经 pi 的 renderer 通道接入，不互相 import" }
        ael.Forbid(ref.component("mirror")) { reason = "tool row 不依赖镜像" }
        ael.Forbid(ref.component("entry")) { reason = "不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
        ael.Forbid(ref.component("usage")) { reason = "tool row 不读用量" }
    ]
}

ael.Component("tool_rows") {
    parent = ref.component("rows")
    visibility = "public"
    title = "call row 与 result slot"
    statement = "`cc-rows.ts` 是核心：takeover 决策、参数摘要、call row、CRLF 归一与 result slot 的折叠；`takeover-rules.ts` 与 `tool-summary.ts` 是它的两个纯函数伙伴。"
    description = "`textOfResult` 把工具输出的 CRLF 一次性归一为 LF，`ccResult` 据此计数物理行、截断、折叠（`MAX_RESULT_ROWS = 3`）；`planResolverTakeover` 决定 cc 或 orig，让路必须原样返回 `next()`；`summarizeArgs` 按 schema 给出参数的一行摘要。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "token 名与 formatCwd 等格式化" }
    
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 的 visibleWidth / truncateToWidth 与工具渲染器类型" }
    ]
    consumes = [ref.interface("pi_tui_rendering")]
    satisfies = [ref.requirement("cc_look_without_behaviour_change"), ref.requirement("windows_and_macos_parity")]
}
impl.Bind(ref.component("tool_rows")) {
    owns = [
        impl.glob("extensions/lib/cc-rows.ts", "call row、⎿ result slot、CRLF 归一与折叠")
        impl.glob("extensions/lib/tool-summary.ts", "schema 驱动的工具参数一行摘要")
        impl.glob("extensions/lib/takeover-rules.ts", "takeover 决策矩阵与 channel phase")
    ]
}

ael.Component("special_rows") {
    parent = ref.component("rows")
    visibility = "public"
    title = "四种特殊行"
    statement = "各管一种 row：bg-task 行、API error 行、compaction 摘要行、skill 调用行，以及 skill 消息块排在 user 消息之后的 prototype 补丁。"
    description = "每种行都是一对 `patchXxxRow` / `restoreXxxRow`，经 proto 的幂等机制安装；compaction 行还负责静默 pi 原生的压缩指示器（`silenceNativeCompactionIndicator`）。API error 行把终端错误分类（`classifyTerminal`）后以 CC 样式重画。"
    uses = [
        ael.Use(ref.component("tool_rows")) { purpose = "ccCall / ccResult 与 takeover 规则" }
        ael.Use(ref.component("tokens")) { purpose = "token 名" }
        ael.Use(ref.component("proto")) { purpose = "prototype 补丁机制" }
        ael.Use(ref.component("editor")) { purpose = "编辑器边框行识别（API error 行）" }
    
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 消息组件类型与 ExtensionAPI（bg-task 事件、API 错误、compaction、skill 组件）" }
    ]
    satisfies = [ref.requirement("cc_look_without_behaviour_change")]
}
impl.Bind(ref.component("special_rows")) {
    owns = [
        impl.glob("extensions/lib/bg-task-row.ts", "bg-task row")
        impl.glob("extensions/lib/cc-api-error-row.ts", "API error row")
        impl.glob("extensions/lib/cc-compaction-row.ts", "compaction 摘要 row")
        impl.glob("extensions/lib/cc-skill-row.ts", "skill 调用 row")
        impl.glob("extensions/lib/cc-skill-order.ts", "skill 消息排序的 prototype 补丁")
    ]
}

ael.Component("markdown") {
    parent = ref.component("rows")
    visibility = "public"
    title = "Markdown 着色"
    statement = "assistant 消息正文白字化与 user 消息的灰色色条，只改渲染不改消息。"
    description = "`cc-markdown.ts` 的 `assistantWhiteText` 与 `userMessageBar`；镜像入口也复用它们。"
    uses = [ael.Use(ref.component("tokens")) { purpose = "token 名" }
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 的主题 token 类型" }
    ]
    satisfies = [ref.requirement("cc_look_without_behaviour_change")]
}
impl.Bind(ref.component("markdown")) {
    owns = [impl.glob("extensions/lib/cc-markdown.ts", "assistant 消息的 Markdown 着色")]
}

# ---------------------------------------------------------------------------
# 子代理展示
# ---------------------------------------------------------------------------

ael.Component("subagents") {
    title = "pi-subagents typed 工具的 tool row"
    statement = "为 `pi-subagents` 的九个 typed 工具提供 CC 风格的 call row、fleet 花名册行与 workflow lane 行，经 pi 的 `registerToolRenderer` 通道接入。"
    description = "两个子组件：presentation（注册握手与行模型）、fleet_rows（fleet / async 两帧的绘制）。subagents 只向下依赖 tokens，与 rows 互不 import。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "握手由入口驱动，不经会话控制器" }
        ael.Forbid(ref.component("seams")) { reason = "不打 prototype 补丁，也不读 core bus" }
        ael.Forbid(ref.component("statusline")) { reason = "不依赖 statusline" }
        ael.Forbid(ref.component("status")) { reason = "不依赖 status row" }
        ael.Forbid(ref.component("rows")) { reason = "子代理行与 tool row 只共享 format.ts" }
        ael.Forbid(ref.component("chrome")) { reason = "不依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("mirror")) { reason = "镜像依赖子代理展示，反向不成立" }
        ael.Forbid(ref.component("entry")) { reason = "不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
        ael.Forbid(ref.component("usage")) { reason = "用量经入参传入" }
    ]
}

ael.Component("presentation") {
    parent = ref.component("subagents")
    visibility = "public"
    title = "注册握手与行模型"
    statement = "`SubagentPresentationBridge` 在 pi 事件总线上完成 probe → register → withdraw 的握手，并把 fleet / async 两帧的数据模型交给渲染器。"
    description = "状态 off / registering / active / unsupported / no-host：`start` 先订阅 ready 与 diagnostic，再 probe；握手超时 250 ms 记 no-host；ready 的 protocol 不是 1 记 unsupported 并 withdraw；`stop` 撤回注册并清定时器。"
    consumes = [ref.interface("subagent_presentation_v1")]
    implements = [ref.interface("subagent_presentation_v1")]
}
impl.Bind(ref.component("presentation")) {
    owns = [impl.glob("extensions/lib/subagent-presentation.ts", "与 pi-subagents 的注册握手与 row 模型")]
}

ael.Component("fleet_rows") {
    parent = ref.component("subagents")
    visibility = "public"
    title = "fleet 与 async 帧"
    statement = "`drawCcFleetFrame` 画花名册（agent · 模型 · thinking 等级 · label），`drawCcAsyncFrame` 画单个异步任务的行；身份色由 agent 名散列得到。"
    description = "`cc-subagent-rows.ts` 复用 `format.ts` 的数字格式化与 `presentation` 的行模型，不 import tool_rows。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "formatCcTokens 等格式化" }
        ael.Use(ref.component("presentation")) { purpose = "行模型与身份色" }
    
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 的 visibleWidth 与主题" }
    ]
    consumes = [ref.interface("pi_tui_rendering")]
}
impl.Bind(ref.component("fleet_rows")) {
    owns = [impl.glob("extensions/lib/cc-subagent-rows.ts", "fleet 花名册行、async 行、workflow lane 行")]
}

# ---------------------------------------------------------------------------
# 编辑器、启动头与通知
# ---------------------------------------------------------------------------

ael.Component("chrome") {
    title = "编辑器、启动头与通知中心"
    statement = "CC 风格的编辑器、启动头、通知条与通知全文查看器；三者都只替换 pi 的显示 slot，不改输入处理与消息内容。"
    description = "三个子组件：editor、header、notices。chrome 只向下依赖 tokens、proto 与 tool_rows（notices 复用其文本工具）。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "显示部件不知道会话控制器" }
        ael.Forbid(ref.component("status")) { reason = "不依赖 status row" }
        ael.Forbid(ref.component("statusline")) { reason = "不依赖 statusline" }
        ael.Forbid(ref.component("subagents")) { reason = "不依赖子代理展示" }
        ael.Forbid(ref.component("mirror")) { reason = "镜像依赖 chrome 的纯函数，反向不成立" }
        ael.Forbid(ref.component("entry")) { reason = "不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
        ael.Forbid(ref.component("usage")) { reason = "不读用量" }
    ]
}

ael.Component("editor") {
    parent = ref.component("chrome")
    visibility = "public"
    title = "CodexStyleEditor"
    statement = "CC 风格编辑器：圆角边框、主题 accent 的光标，并以假光标 APC 标记包住 pi 自己的光标；输入处理原样交回 pi 的编辑器。"
    description = "`claude-tui-editor.ts`：`restyleEditorCursor` 用主题 fg 序列派生 accent（`cursorOpenFromFgAnsi`），`applyRoundedEditorBorders` 画圆角；假光标标记 `\\x1b_pi:fc\\x07 … \\x1b_pi:/fc\\x07` 在渲染时替换为可见光标。blink 只在编辑器 focused 时翻转。"
    uses = [ael.Use(ref.component("pi_host")) { purpose = "pi-tui 编辑器组件与 theme.fg" }]
    consumes = [ref.interface("pi_extension_api"), ref.interface("pi_tui_rendering")]
    satisfies = [ref.requirement("cc_look_without_behaviour_change")]
}
impl.Bind(ref.component("editor")) {
    owns = [impl.glob("extensions/lib/claude-tui-editor.ts", "CC 风格编辑器组件（假光标 APC 标记）")]
}

ael.Component("header") {
    parent = ref.component("chrome")
    visibility = "public"
    title = "启动头 PiStartupHeader"
    statement = "启动头：模型、effort、cwd 与每日提示（tips）按列居中排版，提示从 pi 的斜杠命令里挑选。"
    description = "`pi-startup-header.ts` 布局按宽度缓存（`invalidate` 清缓存），`pickSlashCommandTips` 只选以 `/` 开头的命令名；cwd 经 formatCwd 缩写。"
    uses = [ael.Use(ref.component("tokens")) { purpose = "formatCwd" }
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 组件协议与 ExtensionAPI 的命令名收集" }
    ]
    consumes = [ref.interface("pi_tui_rendering")]
}
impl.Bind(ref.component("header")) {
    owns = [impl.glob("extensions/lib/pi-startup-header.ts", "启动头与 tips")]
}

ael.Component("notices") {
    parent = ref.component("chrome")
    visibility = "public"
    title = "notice center"
    statement = "通知中心：收集 pi 的 notify，按 compact / quiet / off 三种模式决定通知条与全文查看器里显示什么；本包内部反馈只走 info 级。"
    description = "`cc-notices.ts`：`createNoticeTaps` 在 pi 的 notify 原型上做 tap（original 必须是最后一步），`sharedNoticeCenter` 跨扩展共享；记录有 viewed / altered 两个标志，未读计数驱动 chip；`installFatalExitDump` 在进程退出时把未展示的 notice 以 `[claude-tui]` 前缀写到 stderr，这是唯一豁免。"
    uses = [
        ael.Use(ref.component("tool_rows")) { purpose = "excerptLine 等文本工具（类型导入）" }
        ael.Use(ref.component("tokens")) { purpose = "token 名" }
        ael.Use(ref.component("proto")) { purpose = "notice tap 的安装机制" }
    
        ael.Use(ref.component("pi_host")) { purpose = "ExtensionAPI 的 notify 与 pi-tui 的 visibleWidth" }
    ]
    satisfies = [ref.requirement("cc_look_without_behaviour_change"), ref.requirement("transcript_stays_compact")]
}
impl.Bind(ref.component("notices")) {
    owns = [impl.glob("extensions/lib/cc-notices.ts", "notice center 与通知条")]
}

# ---------------------------------------------------------------------------
# 会话与设置
# ---------------------------------------------------------------------------

ael.Component("session") {
    title = "ReplicaSession 会话控制器"
    statement = "`ReplicaSession` 是唯一的构造根：按固定顺序启用各个 ui slot，任一步失败整体回滚，并把 pi 事件翻译为 statusline 刷新与 row 渲染。"
    description = "两个子组件：lifecycle（replica-session.ts）与 settings（prefs.ts、settings-menu.ts）。session 是几乎所有组件的上游，只不依赖 subagents、mirror、entry 与 toolchain。"
    forbids = [
        ael.Forbid(ref.component("subagents")) { reason = "子代理握手由入口驱动，不经会话控制器" }
        ael.Forbid(ref.component("mirror")) { reason = "镜像不经会话控制器" }
        ael.Forbid(ref.component("entry")) { reason = "不依赖入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}

ael.Component("lifecycle") {
    parent = ref.component("session")
    visibility = "public"
    title = "生命周期控制器"
    statement = "持有 `sessionState`（inactive / enabling / active / disposing）、tool-row 的 channel phase、footer 模式与 statusline 的合并刷新，每个事件处理器都以 `!this.enabled` 早退。"
    description = "`replica-session.ts`：setup 顺序 core-bus presence 声明 → 模型信息 → tool-row takeover 判定 → bridge → prototype 补丁 → header → editor → footer 模式 → working → thinking look → statusline 源；`collectFrame` 每帧读一次宿主状态；compaction 的 hush 链以 100 ms 重试静默原生指示器；`ctx` 与 `ctx.ui.theme` 随 session 切换或 `/reload` 失效，每次从当前 ctx 读取。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "token 名与格式化" }
        ael.Use(ref.component("diag")) { purpose = "diag.warn：回滚与刷新跳过时的唯一出口" }
        ael.Use(ref.component("usage")) { purpose = "UsageTracker：observeUsage 与快照" }
        ael.Use(ref.component("bus")) { purpose = "core bus 客户端与 obs adapter" }
        ael.Use(ref.component("tool_rows")) { purpose = "takeover 决策与参数摘要（createCcToolResolver 的输入）" }
        ael.Use(ref.component("special_rows")) { purpose = "compaction 行的 patch 与原生指示器静默" }
        ael.Use(ref.component("status_row")) { purpose = "renderStatusRow / renderFooterRows" }
        ael.Use(ref.component("run_indicator")) { purpose = "RunStateMachine 与 spinner verb" }
        ael.Use(ref.component("host_state")) { purpose = "readHostState：每帧一次" }
        ael.Use(ref.component("runner")) { purpose = "StatuslineRunner 与 StatuslineSource" }
        ael.Use(ref.component("inprocess")) { purpose = "InProcessStatusline 与内嵌参考脚本" }
        ael.Use(ref.component("dock")) { purpose = "readExternalDock：画之前先读" }
        ael.Use(ref.component("editor")) { purpose = "setEditorComponent 的工厂" }
        ael.Use(ref.component("header")) { purpose = "PiStartupHeader 的 setHeader 工厂" }
        ael.Use(ref.component("notices")) { purpose = "notice center 的共享实例" }
        ael.Use(ref.component("settings")) { purpose = "loadPrefs / savePrefs" }
    
        ael.Use(ref.component("pi_host")) { purpose = "ExtensionAPI 的 ctx、ui 槽、getSettings 与事件类型" }
    ]
    consumes = [ref.interface("pi_extension_api"), ref.interface("external_dock_v1"), ref.interface("claude_tui_prefs")]
    preserves = [
        ref.invariant("render_never_throws")
        ref.invariant("disabled_session_touches_no_slot")
    ]
    satisfies = [ref.requirement("pi_survives_render_faults")]
}
impl.Bind(ref.component("lifecycle")) {
    owns = [impl.glob("extensions/lib/replica-session.ts", "ReplicaSession：生命周期、事件处理、collectFrame 帧收集")]
}

ael.Component("settings") {
    parent = ref.component("session")
    visibility = "public"
    title = "偏好持久化与设置菜单"
    statement = "读写 `~/.pi/agent/claude-tui.json`：经本进程独有的临时文件 rename 替换，坏输入回退默认值，多个 pi 进程共享同一份；`/claude-tui` 菜单每次变更立即持久化。"
    description = "`prefs.ts` 的 `loadPrefs` 先剥掉 UTF-8 BOM 再解析；`settings-menu.ts` 的根菜单六项：toggle-replica、pick-tool-rows、toggle-footer、pick-statusline、pick-notice-mode、reroll-verb。"
    uses = [
        ael.Use(ref.component("notices")) { purpose = "resolveNoticeMode 与 notice center（类型导入）" }
    ]
    implements = [ref.interface("claude_tui_prefs")]
    preserves = [ref.invariant("prefs_replaced_atomically")]
}
impl.Bind(ref.component("settings")) {
    owns = [
        impl.glob("extensions/lib/prefs.ts", "claude-tui.json 的 read-modify-write")
        impl.glob("extensions/lib/settings-menu.ts", "/claude-tui 设置菜单")
    ]
}

# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------

ael.Component("entry") {
    title = "扩展入口（entry wiring）"
    statement = "把各部件注册进 pi：`registerToolRenderer`、`registerCommand`、`pi.on`，并构造唯一的 `ReplicaSession` 与 `SubagentPresentationBridge`；入口只接线，不含业务逻辑。"
    description = "`extensions/claude-code-tui.ts`：`session_start` 时 enable、`session_shutdown` 时 shutdown，`/claude-*` 命令一行转发给会话控制器；只有与 pi 类绑定、必须在加载期存在的 patch 集留在入口。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "keyText 等按键提示" }
        ael.Use(ref.component("diag")) { purpose = "diag" }
        ael.Use(ref.component("bus")) { purpose = "obs adapter 的构造" }
        ael.Use(ref.component("proto")) { purpose = "patch 集的安装" }
        ael.Use(ref.component("tool_rows")) { purpose = "createCcToolResolver 与 registerToolRenderer" }
        ael.Use(ref.component("special_rows")) { purpose = "四种行的 patch" }
        ael.Use(ref.component("markdown")) { purpose = "assistant 着色与 user 色条" }
        ael.Use(ref.component("presentation")) { purpose = "SubagentPresentationBridge 的构造与 start / stop" }
        ael.Use(ref.component("fleet_rows")) { purpose = "fleet / async 帧的注册" }
        ael.Use(ref.component("run_indicator")) { purpose = "spinner verb 的 /claude-verb 命令" }
        ael.Use(ref.component("notices")) { purpose = "/notice 命令与 notice center" }
        ael.Use(ref.component("settings")) { purpose = "/claude-tui 菜单" }
        ael.Use(ref.component("lifecycle")) { purpose = "ReplicaSession 的构造与事件转发" }
    
        ael.Use(ref.component("pi_host")) { purpose = "ExtensionAPI：registerToolRenderer、registerCommand、pi.on 与 ui 槽" }
    ]
    consumes = [ref.interface("pi_extension_api")]
    forbids = [
        ael.Forbid(ref.component("mirror")) { reason = "镜像是独立入口，普通会话不加载" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
        ael.Forbid(ref.component("statusline")) { reason = "statusline 经会话控制器使用，入口不直接 import" }
        ael.Forbid(ref.component("usage")) { reason = "用量经会话控制器使用" }]
}
impl.Bind(ref.component("entry")) {
    owns = [impl.glob("extensions/claude-code-tui.ts", "pi 扩展入口（wiring）")]
}

# ---------------------------------------------------------------------------
# 子代理镜像（Inspect）
# ---------------------------------------------------------------------------

ael.Component("mirror") {
    title = "子代理镜像（Inspect）"
    statement = "供 Inspect 插件在分屏里起一个镜像会话：tail 子任务的 `session.jsonl`，用父会话同一个 pi 重放对话；普通会话不加载。"
    description = "五个子组件：mirror_entry（独立入口）、mirror_session（状态机与控制通道）、mirror_tail（增量 tail）、mirror_transcript（条目归约）、mirror_rows（两行渲染）。镜像复用 tool row、markdown 与 spinner，并经 external dock 替父会话画两行，但不经 ReplicaSession。"
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "镜像不经会话控制器" }
        ael.Forbid(ref.component("statusline")) { reason = "镜像不依赖 statusline 协议" }
        ael.Forbid(ref.component("subagents")) { reason = "镜像不依赖子代理展示" }
        ael.Forbid(ref.component("chrome")) { reason = "镜像不依赖编辑器、头图与通知" }
        ael.Forbid(ref.component("seams")) { reason = "镜像不打 prototype 补丁，也不读 core bus" }
        ael.Forbid(ref.component("usage")) { reason = "用量从条目里归约，不用 UsageTracker" }
        ael.Forbid(ref.component("entry")) { reason = "镜像是另一个入口" }
        ael.Forbid(ref.component("toolchain")) { reason = "运行时不依赖仓库工具链" }
    ]
}

ael.Component("mirror_entry") {
    parent = ref.component("mirror")
    visibility = "public"
    title = "镜像入口"
    statement = "Inspect 用 `pi --offline --no-mcp -ne -e <本包入口> -e <此文件> --no-session` 另起一个 pi；扩展工厂里就发布 external dock，然后按环境变量找到子任务目录并起镜像会话。"
    description = "`mirror/cc-subagent-mirror.ts`：`CC_MIRROR_ASYNC_DIR`、`CC_MIRROR_INDEX`、`CC_MIRROR_FORK_DIR` 定位子任务，`CC_MIRROR_ALLOW_STEER` / `CC_MIRROR_ALLOW_STOP` 决定是否放行控制通道；dock 在任何 session_start 之前发布。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "token 名" }
        ael.Use(ref.component("tool_rows")) { purpose = "ccCall / ccResult 重放工具行" }
        ael.Use(ref.component("markdown")) { purpose = "assistant 着色与 user 色条" }
        ael.Use(ref.component("run_indicator")) { purpose = "spinner verb 与 shimmer" }
        ael.Use(ref.component("dock")) { purpose = "publishExternalDock / clearExternalDock" }
        ael.Use(ref.component("mirror_session")) { purpose = "createMirrorSession" }
        ael.Use(ref.component("mirror_tail")) { purpose = "createSessionTail" }
        ael.Use(ref.component("mirror_transcript")) { purpose = "createMirrorTranscript" }
        ael.Use(ref.component("mirror_rows")) { purpose = "mirrorStatusRow / mirrorFooterRow" }
    
        ael.Use(ref.component("pi_host")) { purpose = "ExtensionAPI：镜像入口的工厂与 setEditorComponent" }
    ]
    consumes = [ref.interface("pi_extension_api")]
}
impl.Bind(ref.component("mirror_entry")) {
    owns = [impl.glob("mirror/cc-subagent-mirror.ts", "子代理镜像入口（Inspect）")]
}

ael.Component("mirror_session") {
    parent = ref.component("mirror")
    visibility = "public"
    title = "镜像会话状态机"
    statement = "`createMirrorSession` 把 tail 的条目归约成显示事件，按 status.json 在 queued / running / idle / terminal / unavailable 之间推进，并把输入翻译为 steer 或 stop。"
    description = "`cc-mirror-session.ts`：`pump` 做 tail → 条目 / 用量 / 需重绘的工具行；`submit` 时 Enter 是 steer（mode 为 steer / follow_up / auto），`/stop` 是 stop，其余斜杠命令被拒绝并 notify；控制通道找不到或运行已结束时以 notify 说明。"
    uses = [
        ael.Use(ref.component("mirror_transcript")) { purpose = "reduceSessionEntry 与用量归约" }
        ael.Use(ref.component("mirror_tail")) { purpose = "TailIo / TailRead" }
    ]
}
impl.Bind(ref.component("mirror_session")) {
    owns = [impl.glob("extensions/lib/cc-mirror-session.ts", "镜像会话状态机与 pi-subagents 控制通道")]
}

ael.Component("mirror_tail") {
    parent = ref.component("mirror")
    visibility = "public"
    title = "session.jsonl 增量 tail"
    statement = "`createSessionTail` 按字节偏移增量读另一个进程追加的 `session.jsonl`：残行等写完，文件被替换或截断时报告 rewritten，缺失时报告 missing。"
    description = "`cc-mirror-tail.ts` 以注入的 TailIo 读写，脱离 pi 可测；pi 整行 `appendFileSync`，读者仍可能撞上半行。"
}
impl.Bind(ref.component("mirror_tail")) {
    owns = [impl.glob("extensions/lib/cc-mirror-tail.ts", "session.jsonl 按字节偏移的增量 tail")]
}

ael.Component("mirror_transcript") {
    parent = ref.component("mirror")
    visibility = "public"
    title = "条目到显示事件的归约"
    statement = "`createMirrorTranscript` 把子任务会话条目归约成显示事件：prompt / 正文 / thinking / 工具行，结果按 `toolCallId` 归并，轮次从开轮的 user 条目算起。"
    description = "`cc-mirror-transcript.ts` 是纯归约，依赖注入；MirrorToolStatus、MirrorTurn、MirrorUsage 都是它的输出类型。"
    uses = [ael.Use(ref.component("tokens")) { purpose = "formatCcTokens 等格式化" }]
}
impl.Bind(ref.component("mirror_transcript")) {
    owns = [impl.glob("extensions/lib/cc-mirror-transcript.ts", "会话条目到显示事件的纯归约")]
}

ael.Component("mirror_rows") {
    parent = ref.component("mirror")
    visibility = "public"
    title = "镜像两行渲染"
    statement = "镜像的 status row 左边是主界面同款的 spinner / completion line / run 结束行，右边是子任务的「模型 · thinking │ Ctx p% │ 费用」。"
    description = "`cc-mirror-rows.ts` 复用 `buildStatusRightGroup`、`shimmerSegments` 与 ccCall / ccResult；markdown 主题由 `markdownThemeFrom` 从 pi-tui 主题派生。"
    uses = [
        ael.Use(ref.component("tokens")) { purpose = "token 名与格式化" }
        ael.Use(ref.component("tool_rows")) { purpose = "ccCall / ccResult" }
        ael.Use(ref.component("status_row")) { purpose = "buildStatusRightGroup" }
        ael.Use(ref.component("run_indicator")) { purpose = "shimmerSegments" }
        ael.Use(ref.component("mirror_session")) { purpose = "MirrorStatus / MirrorDockView 类型" }
    
        ael.Use(ref.component("pi_host")) { purpose = "pi-tui 主题与 visibleWidth" }
    ]
    consumes = [ref.interface("pi_tui_rendering")]
}
impl.Bind(ref.component("mirror_rows")) {
    owns = [impl.glob("extensions/lib/cc-mirror-rows.ts", "镜像两行的纯渲染")]
}

# ---------------------------------------------------------------------------
# 仓库工具链
# ---------------------------------------------------------------------------

ael.Component("toolchain") {
    title = "仓库工具链"
    statement = "lint、typecheck 与两个 benchmark 脚本：只 import 生产模块做度量，不参与 pi 运行时。"
    description = "`check.mjs` 用 `process.execPath` 运行 TypeScript 的 JS 入口（Windows 上没有可执行的 `.bin/tsc`），再依次跑两个 lint；`bench-*.mjs` import 生产模块，度量渲染热路径的常驻结构与 statusline。"
    uses = [
        ael.Use(ref.component("tool_rows")) { purpose = "bench-runtime：ccCall / ccResult 的热路径" }
        ael.Use(ref.component("status_row")) { purpose = "bench-runtime：renderStatusRow" }
        ael.Use(ref.component("header")) { purpose = "bench-runtime：启动头布局" }
        ael.Use(ref.component("renderer")) { purpose = "bench-statusline：renderDefaultStatusline" }
    
        ael.Use(ref.component("pi_host")) { purpose = "pi-coding-agent 与 pi-tui：基准脚本的 import 目标" }
    ]
    forbids = [
        ael.Forbid(ref.component("session")) { reason = "基准不驱动会话" }
        ael.Forbid(ref.component("subagents")) { reason = "不度量子代理行" }
        ael.Forbid(ref.component("seams")) { reason = "不触碰接缝" }
        ael.Forbid(ref.component("usage")) { reason = "不读用量" }
        ael.Forbid(ref.component("mirror")) { reason = "不度量镜像" }
        ael.Forbid(ref.component("entry")) { reason = "不 import 入口" }]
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

# ---------------------------------------------------------------------------
# Config：claude-tui.json 里的四个开关（值由 settings 解析，由 lifecycle 消费）
# ---------------------------------------------------------------------------

ael.Config(ref.component("settings"), "tool_rows_mode") {
    title = "tool-row 模式"
    statement = "auto 按是否有别的扩展拥有 typed 工具决定接管与否，on 强制接管，off 关闭；环境变量 CC_TUI_TOOL_ROWS=0 等同 off。"
    description = "`ReplicaSession.resolveToolRows`：pref 为 true 即强制；pref 为 false 或环境变量为 0 即关闭；否则探测 externalToolOwner，有主则自动关闭并只提示一次。"
    set_at = "boot"
    values = ["auto", "on", "off"]
    default = "auto"
}

ael.Config(ref.component("settings"), "statusline_source") {
    title = "statusline 源"
    statement = "command 非空或 forceScript 为真时走脚本 runner，否则走进程内渲染器。"
    description = "`ensureStatuslineRunner` 的分支：`statusLine.command === \"\" && !forceScript` 建 InProcessStatusline，否则建 StatuslineRunner。"
    set_at = "boot"
    values = ["in-process", "script"]
    default = "in-process"
}

ael.Config(ref.component("settings"), "notice_mode") {
    title = "通知模式"
    statement = "compact 保留全文进查看器并折叠成一行，quiet 只留 chip，off 不收集；未知值回退 compact。"
    description = "`resolveNoticeMode`：raw 为 quiet 或 off 时采用，否则 compact。"
    set_at = "dynamic"
    values = ["compact", "quiet", "off"]
    default = "compact"
}

ael.Config(ref.component("settings"), "footer_mode") {
    title = "footer 模式"
    statement = "compact 注册本包的 cc-footer 挂件与 cc-status 挂件，native 撤下它们让 pi 的原生 footer 回来。"
    description = "`/claude-footer on|off|<空>` 切换 `showNativeFooter`；空参数取反。"
    set_at = "dynamic"
    values = ["compact", "native"]
    default = "compact"
}
