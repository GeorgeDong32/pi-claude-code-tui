import ael
import ael.ref

# ---------------------------------------------------------------------------
# 状态行与底栏的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("status"), "compose_rows") {
    title = "排状态行与底栏"
    statement = "状态行左侧是目录、git、模型、上下文，右侧是费用与 badge；宽度不够时从右到左丢段，右侧永远完整地贴在右边缘。"
    description = "`cc-status-line.ts`：`pinnedRightLayout` 给左侧至少留一格、右侧至少留两格间隙；放不下就把左侧截到 `…`；`composeFooterLines` 把 statusline 行、mode/hints 行和 badge 排在同一个 `cc-footer` 挂件里，天然定序。宽度都用 pi-tui 的 `visibleWidth` / `truncateToWidth`。"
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
    title = "开始运行"
    statement = "记下开始时间、换一个 spinner 动词、清掉上一条完成行，并按 tick 驱动 spinner 前进。"
    description = "`RunStateMachine.startRun`；tick 定时器由注入的 `setTick` 提供，非强制 `requestRender`。"
    writes = [ref.component("status").state("run_indicator")]
}

ael.Operation(ref.component("status"), "end_run") {
    title = "结束运行"
    statement = "停掉 tick；运行满一秒才留一条完成行（动词、时长、本地结束时刻），否则什么都不留。"
    description = "`RunStateMachine.endRun`：`elapsed >= 1000` 时调注入的 `completionLine` 并 `requestRender`；会话已禁用或从未开始时不画。"
    writes = [ref.component("status").state("run_indicator")]
}

ael.Operation(ref.component("status"), "read_host") {
    title = "读宿主状态"
    statement = "从 core 总线和 pi 的 ctx 读权限模式、模型、分支与宿主用量，读不到的字段留空而不是抛。"
    description = "`host-status.ts`：权限模式按 tier 回退到环境变量 `PERMISSION_MODES_INHERITED_MODE`；pi 未导出的形状用 `Like` 镜像接口加版本门控，不 import 内部类型。"
    calls = [ref.component("bus").operation("read_core_usage")]
    reads = [ref.component("bus").state("core_snapshot")]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("status"), "run_indicator") {
    title = "运行指示"
    statement = "空闲与运行之间来回；运行满一秒结束时留一条完成行，下一次开始时清掉。"
    description = "`RunStateMachine` 的 `running_`、`runStart_`、`verb_`、`lastWorkedLine_`；`compacting_` 是叠加在 running 上的标志，压缩开始时若没在运行也会起 tick。"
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
            condition = "回合结束；满一秒才画完成行"
        }
    ]
}
