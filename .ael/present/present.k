import ael
import ael.ref

# ---------------------------------------------------------------------------
# 显示工具的操作（tokens / diag）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("tokens"), "format_cwd") {
    title = "formatCwd"
    statement = "cwd 等于家目录或家目录后紧跟分隔符时缩写为 `~`；Windows 路径大小写不敏感、正反斜杠互认，Git Bash 的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`。"
    description = "`format.ts`：比较前去掉家目录尾部的分隔符（根目录除外），两侧把 `\\` 归一为 `/` 再比较，切片仍切原 cwd；家目录为空串时不缩写任何路径。启动头、statusline 渲染器与 tool row 的路径摘要都经它。"
    post = ["返回值不含家目录前缀；不抛出"]
}

ael.Operation(ref.component("diag"), "warn") {
    title = "diag.warn"
    statement = "把一条告警追加写进日志文件：单行、转义换行、带 ISO 时间戳与 pid；任何一步失败都静默，永不回退 stdio。"
    description = "`writeDiagToFile`：写入前检查大小，超过 2 MiB 先轮转到 `.log.1`（Windows 上旧 `.1` 被占用时 unlink 后重试一次）；目录不存在时在 ENOENT 后创建再写。这是所有降级路径的统一出口。"
    effects = ["io"]
    post = ["调用方继续运行；文件日志可能落后一条"]
}

ael.Operation(ref.component("usage"), "track_usage") {
    title = "UsageTracker 累计用量"
    statement = "`message_end`、子任务 assistant 消息自带的 usage、core 发布的宿主用量各喂一次累加器；刷新时只取快照，不重新扫描任何文件。"
    description = "`UsageTracker.observe` 只在内存里累加 `used`、`cost`、`lastInput`、`lastOutput`、`totalInput`、`totalOutput`，`get` 返回一份 `UsageSnapshot`；statusline 每次刷新取快照，渲染热路径不读文件。"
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
