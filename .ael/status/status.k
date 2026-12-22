import ael
import ael.ref

# ---------------------------------------------------------------------------
# status row 与 footer 的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("status"), "compose_rows") {
    title = "布局 status row 与 footer"
    statement = "status row 左侧是目录、git 段、模型与上下文，右侧是费用与 badge；宽度不足时从右到左丢弃左侧段，右侧组始终完整地贴在右边缘。"
    description = "`cc-status-line.ts`：`pinnedRightLayout` 给左侧至少留一格、右侧前至少留两格间隙，放不下就把左侧截到 `…`；`composeFooterLines` 把 statusline 行、mode / hints 行与 badge 排进同一个 `cc-footer` 挂件，天然定序。宽度一律用 pi-tui 的 `visibleWidth` / `truncateToWidth`。"
    calls = [
        ref.component("statusline").operation("append_badge")
        ref.component("statusline").operation("render_inprocess")
    ]
    reads = [
        ref.component("status").state("run_indicator")
        ref.component("usage").state("tracker")
    ]
    post = ["每一行的可见宽度不超过终端宽度"]
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("status"), "start_run") {
    title = "RunStateMachine.startRun"
    statement = "记录开始时间、换一个 spinner verb、清掉上一条 completion line，并按 tick 驱动 spinner 前进。"
    description = "`RunStateMachine.startRun`；tick 定时器由注入的 `setTick` 提供，渲染请求走非强制 `requestRender`。"
    writes = [ref.component("status").state("run_indicator")]
}

ael.Operation(ref.component("status"), "end_run") {
    title = "RunStateMachine.endRun"
    statement = "停掉 tick；运行满一秒才留一条 completion line（verb、时长、本地结束时刻），否则什么都不留。"
    description = "`RunStateMachine.endRun`：`elapsed >= 1000` 时调用注入的 `completionLine` 并 `requestRender`；会话已禁用或从未开始时不渲染。"
    writes = [ref.component("status").state("run_indicator")]
}

ael.Operation(ref.component("status"), "read_host") {
    title = "readHostState：读取宿主易变状态"
    statement = "从 core bus 与 pi 的 ctx 读取 permission mode、模型、分支与宿主用量；读不到的字段留空，不抛出。"
    description = "`host-status.ts` 是宿主易变状态的单一 read model：permission mode 按 tier 回退到环境变量 `PERMISSION_MODES_INHERITED_MODE`；pi 未导出的形状用 `Like` 镜像接口加版本门控，不 import 内部类型。"
    calls = [ref.component("bus").operation("read_core_usage")]
    reads = [ref.component("bus").state("core_snapshot")]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("status"), "run_indicator") {
    title = "运行指示（RunStateMachine）"
    statement = "在 idle 与 running 之间往返；运行满一秒结束时留一条 completion line，下一次开始时清掉。"
    description = "`RunStateMachine` 的 `running_`、`runStart_`、`verb_`、`lastWorkedLine_`；`compacting_` 是叠加在 running 上的标志，compaction 开始时若没在运行也会起 tick。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["idle", "running"]
    transitions = [
        ael.Transition {
            from = "idle"
            to = "running"
            via = [ref.component("status").operation("start_run")]
            condition = "agent 开始一个回合"
        }
        ael.Transition {
            from = "running"
            to = "idle"
            via = [ref.component("status").operation("end_run")]
            condition = "回合结束；满一秒才渲染 completion line"
        }
    ]
}
