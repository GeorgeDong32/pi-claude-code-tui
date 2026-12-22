import ael
import ael.ref

# ---------------------------------------------------------------------------
# status row 与 footer 布局（status_row）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("status_row"), "compose_rows") {
    title = "布局 status row 与 footer"
    statement = "status row 左侧是目录、git 段、模型与上下文，右侧是费用与 badge；宽度不足时从右到左丢弃左侧段，右侧组始终完整地贴在右边缘。"
    description = "`cc-status-line.ts`：`buildStatusRightGroup` 组右侧（model · effort │ Ctx p% │ cost），`pinnedRightLayout` 给左侧至少留一格、右侧前至少留两格间隙，放不下就把左侧截到 `…`；`composeFooterLines` 把 statusline 行、mode / hints 行与 badge 排进同一个 `cc-footer` 挂件，天然定序。宽度一律用 pi-tui 的 `visibleWidth` / `truncateToWidth`。"
    calls = [
        ref.component("runner").operation("append_badge")
        ref.component("tokens").operation("format_cwd")
    ]
    reads = [
        ref.component("run_indicator").state("run_indicator")
        ref.component("usage").state("tracker")
    ]
    post = ["每一行的可见宽度不超过终端宽度"]
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("status_row"), "render_footer_rows") {
    title = "renderFooterRows"
    statement = "footer 的各行依次是 statusline 行、core 的 display.footer 行（economy 模块的降级说明等 dim 行）、mode / hints 行；每行按宽度截断，hints 行已先被 cut 到行宽。"
    description = "`renderFooterRows(input)`：core footer 行由 footer channel 提供，来自 bus 的 display.footer 订阅；行数随宽度变化，宽度为零时返回 null。"
    reads = [
        ref.component("bus").state("core_snapshot")
        ref.component("host_state").state("host_state")
    ]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

# ---------------------------------------------------------------------------
# 运行指示（run_indicator）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("run_indicator"), "start_run") {
    title = "RunStateMachine.startRun"
    statement = "记录开始时间、换一个 spinner verb、清掉上一条 completion line，并按 tick 驱动 spinner 前进。"
    description = "`RunStateMachine.startRun`；tick 定时器由注入的 `setTick` 提供，渲染请求走非强制 `requestRender`。"
    writes = [ref.component("run_indicator").state("run_indicator")]
    effects = ["io"]
}

ael.Operation(ref.component("run_indicator"), "end_run") {
    title = "RunStateMachine.endRun"
    statement = "停掉 tick；运行满一秒才留一条 completion line（verb、时长、本地结束时刻），否则什么都不留。"
    description = "`RunStateMachine.endRun`：`elapsed >= 1000` 时调用注入的 `completionLine` 并 `requestRender`；会话已禁用或从未开始时不渲染。"
    writes = [ref.component("run_indicator").state("run_indicator")]
    effects = ["io"]
}

ael.Operation(ref.component("run_indicator"), "start_compaction") {
    title = "RunStateMachine.startCompaction"
    statement = "置 compacting 标志；若没在运行也起 tick，让 spinner 在压缩期间继续转。"
    description = "`startCompaction` 只置 `compacting_ = true` 并按需 `startTick`；压缩期间的 working 文案由 host_state 的 working stats 提供。"
    writes = [ref.component("run_indicator").state("run_indicator")]
}

ael.Operation(ref.component("run_indicator"), "stop_compaction") {
    title = "RunStateMachine.stopCompaction"
    statement = "清 compacting 标志；若也没在运行就停 tick。"
    description = "`stopCompaction`：`compacting_ = false`，`!running_` 时 `stopTick`。"
    writes = [ref.component("run_indicator").state("run_indicator")]
}

ael.Operation(ref.component("run_indicator"), "reroll_verb") {
    title = "/claude-verb：重掷动词"
    statement = "`weightedVerbSample` 按 verb 表的权重重新抽一个动词并请求重绘；`pickCompletionVerb` 给完成行抽另一个。"
    description = "`/claude-verb` 命令与 /claude-tui 菜单的 reroll-verb 都调 `RunStateMachine.rerollVerb`。"
    writes = [ref.component("run_indicator").state("run_indicator")]
    effects = ["io"]
}

# ---------------------------------------------------------------------------
# 宿主易变状态（host_state）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("host_state"), "read_host") {
    title = "readHostState：读取宿主易变状态"
    statement = "从 core bus 与 pi 的 ctx 读取 effort、permission mode、working stats、bg-shell 数、宿主用量与 core footer 行；读不到的字段留空，不抛出。"
    description = "`host-status.ts` 是宿主易变状态的单一 read model：permission mode 按 tier 读取——typed 版本化对象优先，legacy 未类型化键只在无 typed 来源时读；bg-shell registry 来自 core 发布的 Symbol.for 全局；core 的结构化通道里 0 是有效数据而不是缺失；`selectDisplayUsage` 决定 status row 显示本包窗口还是宿主窗口。pi 未导出的形状用 `Like` 镜像接口。"
    calls = [
        ref.component("bus").operation("read_core_usage")
        ref.component("host_state").operation("read_pm_status")
    ]
    reads = [
        ref.component("bus").state("core_snapshot")
        ref.component("usage").state("tracker")
    ]
    writes = [ref.component("host_state").state("host_state")]
    post = ["返回完整的 HostState；缺字段为 undefined / 空 / null，绝不抛出"]
    preserves = [ref.invariant("host_reads_fail_open")]
}

ael.Operation(ref.component("host_state"), "read_pm_status") {
    title = "readPmStatus"
    statement = "按 tier 读 permission mode：typed 版本化对象 → legacy 未类型化键 → 环境变量 PERMISSION_MODES_INHERITED_MODE；每一层都没有就显示为空。"
    description = "`host-status.ts` 的 `readPmStatus`：`PmModeMeta` 与 `PmStatus` 是 `Like` 镜像接口；legacy 字符串外层的括号被剥掉；core 写 legacy 键时不清除，所以 tier 内的回退不会显示上一轮的旧统计。"
    effects = []
    preserves = [ref.invariant("host_reads_fail_open")]
}

# ---------------------------------------------------------------------------
# External dock（dock）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("dock"), "publish_dock") {
    title = "publishExternalDock"
    statement = "在 globalThis 的 Symbol 键上发布 `{ version: 1, instance, renderStatus?, renderFooter? }`；后写者胜，同一 instance 重写不叠加。"
    description = "`publishExternalDock`：子代理镜像在扩展工厂里就调用它，早于任何 session_start；`instance` 用于会话控制器识别是不是自己。"
    writes = [ref.component("dock").state("dock_slot")]
    effects = ["unsafe"]
}

ael.Operation(ref.component("dock"), "read_dock") {
    title = "readExternalDock"
    statement = "读取当前发布者：version 不是 1 的对象被当作不存在；返回的渲染函数由会话控制器在每次 collectFrame 前调用。"
    description = "`readExternalDock`：`renderStatus` / `renderFooter` 任一存在即让路对应的那一行；mirror 的两行由此替父会话绘制。"
    reads = [ref.component("dock").state("dock_slot")]
    preserves = [ref.invariant("render_never_throws")]
}

ael.Operation(ref.component("dock"), "clear_dock") {
    title = "clearExternalDock"
    statement = "只在自己仍是当前发布者时清除，避免误清后来者的 dock。"
    description = "`clearExternalDock(instance)`：镜像退出时调用；instance 不匹配则不动。"
    writes = [ref.component("dock").state("dock_slot")]
    effects = ["unsafe"]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("run_indicator"), "run_indicator") {
    title = "运行指示（RunStateMachine）"
    statement = "在 idle 与 running 之间往返；运行满一秒结束时留一条 completion line，下一次开始时清掉。"
    description = "`RunStateMachine` 的 `running_`、`runStart_`、`verb_`、`lastWorkedLine_`；`compacting_` 是叠加在 running 上的标志，compaction 开始时若没在运行也会起 tick。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
    phases = ["idle", "running"]
    transitions = [
        ael.Transition {
            from = "idle"
            to = "running"
            via = [ref.component("run_indicator").operation("start_run")]
            condition = "agent 开始一个回合"
        }
        ael.Transition {
            from = "running"
            to = "idle"
            via = [ref.component("run_indicator").operation("end_run")]
            condition = "回合结束；满一秒才渲染 completion line"
        }
    ]
}

ael.State(ref.component("host_state"), "host_state") {
    title = "HostState read model"
    statement = "渲染时对宿主易变状态的一次读取结果：effort、usage、usageCore、pm、bgShells、coreFooter；只在 collectFrame 里重建，不缓存到下一帧。"
    description = "`readHostState({ pi, tracker, hostContextWindow, coreFooter, store })` 返回一个新对象；`usage` 由 `selectDisplayUsage` 决定显示本包窗口还是宿主窗口，两者不混。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
    derived_from = ref.component("bus").state("core_snapshot")
    preserves = [ref.invariant("host_reads_fail_open")]
}

ael.State(ref.component("dock"), "dock_slot") {
    title = "External dock 槽"
    statement = "globalThis 上同一时刻只有一个发布者：空着，或被某个 instance 以 version 1 占据。"
    description = "`globalThis[Symbol.for(\"pi-cc-tui.external-dock.v1\")]`；后写者胜，清除只认自己的 instance。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
    phases = ["empty", "published"]
    transitions = [
        ael.Transition {
            from = "empty"
            to = "published"
            via = [ref.component("dock").operation("publish_dock")]
            condition = "镜像启动时发布 version 1 的 dock"
        }
        ael.Transition {
            from = "published"
            to = "empty"
            via = [ref.component("dock").operation("clear_dock")]
            condition = "发布者自己退出并清除"
        }
    ]
}
