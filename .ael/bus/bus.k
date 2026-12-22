import ael
import ael.ref

# ---------------------------------------------------------------------------
# core 事件总线（pi-claude-code-core 在 globalThis 上发布的符号）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("bus"), "activate") {
    title = "声明在场"
    statement = "setup 的第一步向 core 总线声明本包在场，让 core 开始发布用量与宿主状态；core 还没加载时每次渲染重试一次。"
    description = "`createCoreBusClient` 只认 globalThis 上带版本号的符号键，不 import core 的代码；加载顺序不可假设，所以 `retry` 挂在状态行和底栏的每次渲染上，每帧至多一次。"
    writes = [ref.component("bus").state("core_snapshot")]
}

ael.Operation(ref.component("bus"), "read_core_usage") {
    title = "读 core 用量"
    statement = "从 globalThis 上的 core 快照读宿主（主会话）的上下文窗口与用量，读不到就当没有，不抛。"
    description = "`readCoreUsage(store)` 用 `CoreSnapshotLike` 镜像接口读字段，缺字段回退为空；本包自己的 `UsageTracker` 不混进宿主窗口，底栏分别显示。"
    reads = [ref.component("bus").state("core_snapshot")]
}

ael.State(ref.component("bus"), "core_snapshot") {
    title = "core 快照"
    statement = "pi-claude-code-core 发布在 globalThis 上的版本化只读快照，本包只读不写，随时可能不存在。"
    description = "快照随 core 的加载与更新变化；本包的读取都在 try 里，字段缺失或 core 不在都退化为空值。"
    form = "stream"
    persistence = "memory"
    access = "shared_write"
    consistency = "读到的永远是 core 最近一次发布的整份快照"
    derived_from = ref.component("usage").state("tracker")
}

# ---------------------------------------------------------------------------
# 用量快照
# ---------------------------------------------------------------------------

ael.Operation(ref.component("usage"), "track_usage") {
    title = "累计用量"
    statement = "`message_end`、子任务的 usage、core 的宿主用量各喂一次累加器，刷新时取一份快照，不重新扫描任何文件。"
    description = "`UsageTracker` 只在内存里累加 `used`、`cost`、`lastInput`、`lastOutput`、`totalInput`、`totalOutput`；状态行每次刷新取一份快照，渲染热路径不读文件。"
    writes = [ref.component("usage").state("tracker")]
}

ael.State(ref.component("usage"), "tracker") {
    title = "用量累加器"
    statement = "一次会话的 token 与费用只在内存里累加，随会话重置，不落盘。"
    description = "`UsageTracker` 的字段就是 `buildStatuslineJson` 读的字段；子会话 assistant 消息自带的 `usage` 原样喂进来。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
}
