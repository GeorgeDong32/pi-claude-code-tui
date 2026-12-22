import ael
import ael.ref

# ---------------------------------------------------------------------------
# core capability bus（pi-claude-code-core 在 globalThis 上发布的 Symbol 键）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("bus"), "activate") {
    title = "向 core bus 声明 presence"
    statement = "setup 的第一步向 core bus 声明 cctui presence，让 `pi-claude-code-core` 开始向本包发布用量与宿主状态；core 尚未加载时每次渲染前重试一次。"
    description = "`createCoreBusClient` 只认 globalThis 上带版本号的 Symbol 键，不 import core 的代码。两个包的加载顺序不可假设，所以 `retry` 挂在 status row 与 footer 的每次渲染之前，每帧至多一次；close 只撤回自己的 presence 对象。"
    writes = [ref.component("bus").state("core_snapshot")]
}

ael.Operation(ref.component("bus"), "read_core_usage") {
    title = "readCoreUsage"
    statement = "从 globalThis 上的 core 快照读取宿主（主会话）的上下文窗口与用量；读不到就视为没有，不抛出。"
    description = "`readCoreUsage(store)` 通过 `CoreSnapshotLike` 镜像接口读字段，缺字段回退为空；本包自己的 `UsageTracker` 不混入宿主窗口，footer 分开显示。"
    reads = [ref.component("bus").state("core_snapshot")]
}

ael.State(ref.component("bus"), "core_snapshot") {
    title = "CoreSnapshot 快照"
    statement = "`pi-claude-code-core` 发布在 globalThis 上的版本化只读快照；本包只读不写，且随时可能不存在。"
    description = "快照随 core 的加载与更新变化；本包的所有读取都包在 try 里，字段缺失或 core 不在场都退化为空值。"
    form = "stream"
    persistence = "memory"
    access = "shared_write"
    consistency = "每次读到的都是 core 最近一次发布的整份快照"
    derived_from = ref.component("usage").state("tracker")
}

# ---------------------------------------------------------------------------
# UsageTracker
# ---------------------------------------------------------------------------

ael.Operation(ref.component("usage"), "track_usage") {
    title = "UsageTracker 累计用量"
    statement = "`message_end`、子任务 assistant 消息自带的 usage、core 发布的宿主用量各喂一次累加器；刷新时只取快照，不重新扫描任何文件。"
    description = "`UsageTracker` 只在内存里累加 `used`、`cost`、`lastInput`、`lastOutput`、`totalInput`、`totalOutput`；statusline 每次刷新取一份快照，渲染热路径不读文件。"
    writes = [ref.component("usage").state("tracker")]
}

ael.State(ref.component("usage"), "tracker") {
    title = "UsageTracker 累加器"
    statement = "一次会话的 token 与费用只在内存里累加，随会话重置，不落盘。"
    description = "`UsageTracker` 的字段就是 `buildStatuslineJson` 读取的字段；子会话 assistant 消息自带的 `usage` 原样喂入。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
}
