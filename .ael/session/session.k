import ael
import ael.ref

# ---------------------------------------------------------------------------
# 会话控制器的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("session"), "enable") {
    title = "启用会话"
    statement = "先释放上一代，再从当前 ctx 读 shellPath，然后按固定顺序把每个显示槽装上，全部成功才进入 active。"
    description = "`ReplicaSession.enable`：`ui.mode !== \"tui\"` 时直接返回；setup 顺序是 core-bus 在场声明 → 模型信息 → 工具行判定 → bridge → 补丁 → header → editor → footer 模式 → working → thinking look → statusline 源。任一步抛出就回滚并写一条 diag 告警。"
    calls = [
        ref.component("session").operation("release")
        ref.component("session").operation("switch_footer_mode")
        ref.component("session").operation("refresh_statusline")
    ]
    writes = [
        ref.component("session").state("lifecycle")
        ref.component("session").state("tool_rows_phase")
    ]
    errors = {
        "SetupThrew": "任一步抛出：release 回滚，channelPhase 写回 never-active，diag 记 `enable failed and rolled back`"
    }
}

ael.Operation(ref.component("session"), "disable") {
    title = "禁用会话"
    statement = "把通道阶段记为 user-off 并释放全部显示槽，之后的事件处理器一律早退。"
    description = "`ReplicaSession.disable`：`sessionState` 先变为 disposing，`release` 结束后回到 inactive；`enabled` 在释放开始时就置假，让排队的定时器回调不再碰任何槽。"
    calls = [ref.component("session").operation("release")]
    writes = [
        ref.component("session").state("lifecycle")
        ref.component("session").state("tool_rows_phase")
    ]
}

ael.Operation(ref.component("session"), "shutdown") {
    title = "窗口关闭"
    statement = "TUI 窗口关闭而进程仍在时，把通道阶段记为 window：只有强制工具行模式继续接管，供 RPC 和导出消费。"
    description = "`ReplicaSession.shutdown` 写 `writePhaseSnapshot(\"window\")`，然后释放槽。pi 的 `exportToHtml` 会在 TUI 之外消费工具渲染器，所以阶段要落盘。"
    calls = [ref.component("session").operation("release")]
    writes = [
        ref.component("session").state("lifecycle")
        ref.component("session").state("tool_rows_phase")
    ]
}

ael.Operation(ref.component("session"), "release") {
    title = "释放显示槽"
    statement = "拆掉 statusline 源、footer 定时器、编辑器、头图和补丁，把 sessionState 归回 inactive；enable 失败时的回滚也走这里。"
    description = "`ReplicaSession.release`：清掉 `footerRequeueTimer`、`compactionHushTimer` 与挂起的 statusline 刷新，恢复全部原型补丁；每个槽都包在各自的 try 里，一个拆不掉不影响其余。"
    writes = [ref.component("session").state("lifecycle")]
    effects = ["io"]
}

ael.Operation(ref.component("session"), "refresh_statusline") {
    title = "刷新 statusline"
    statement = "每个触发点只登记一次意图：250 ms 内的多次触发合并成一次请求，读宿主失败时跳过并写 diag，不抛。"
    description = "`refreshStatuslineCoalesced` 用 `setImmediate` 把同一 tick 的 `message_end`、`agent_settled`、模型切换、终端 resize、配置变更合并；`refreshStatusline` 组好 JSON 文档后向 statusline 源 `request`。禁用态或宽度未知时不请求。"
    calls = [
        ref.component("statusline").operation("build_input")
        ref.component("statusline").operation("request")
    ]
    reads = [ref.component("usage").state("tracker")]
    effects = ["blocking"]
    errors = {
        "HostUnreadable": "宿主状态读不出来：diag 记 `statusline refresh skipped`，本次不刷新"
    }
}

ael.Operation(ref.component("session"), "switch_footer_mode") {
    title = "切换 footer 模式"
    statement = "`/claude-footer on|off|<空>` 在原生 footer 与本包的紧凑底栏之间切换，空参数取反；禁用态只记偏好不碰槽。"
    description = "`setFooterModeFromCommand` 翻转 `showNativeFooter` 后立刻 `applyFooterMode`。紧凑模式注册 `cc-status` 挂件后，还要在下一个 macrotask 再注册一次，让本包的 spinner 留在最贴近编辑器的位置——后来的扩展（如 core 的 goal block）会把同键挂件挤到前面。"
    writes = [ref.component("session").state("lifecycle")]
}

ael.Operation(ref.component("session"), "toggle_tool_rows") {
    title = "开关工具行"
    statement = "`/claude-tools on|off|<空>` 决定本包是否接管工具行；强制模式下连别的扩展的 typed 工具也接管，否则给有自己渲染器的工具让路。"
    description = "off 时通道阶段写 user-off 并落盘；无参数时若没有保存过选择则回到自动，否则取反。保存后立刻重算工具行判定并刷新 statusline。"
    writes = [ref.component("session").state("tool_rows_phase")]
    effects = ["io"]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("session"), "lifecycle") {
    title = "会话生命周期"
    statement = "会话控制器只在 active 期间持有显示槽；enabling 中任一步失败都回到 inactive，不留半装的槽。"
    description = "`ReplicaSession.sessionState`。每次 `enable` 先 `release` 上一代，所以 active → inactive 也是合法迁移；`sessionGeneration` 随每次 release 递增，让排队的 footer 重排定时器认出自己已经过期。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["inactive", "enabling", "active", "disposing"]
    transitions = [
        ael.Transition {
            from = "inactive"
            to = "enabling"
            via = [ref.component("session").operation("enable")]
            condition = "ui.mode 是 tui；非 TUI 进程（print/RPC）原地返回"
        }
        ael.Transition {
            from = "enabling"
            to = "active"
            via = [ref.component("session").operation("enable")]
            condition = "setup 的每一步都返回且未抛出"
        }
        ael.Transition {
            from = "enabling"
            to = "inactive"
            via = [ref.component("session").operation("release")]
            condition = "setup 任一步抛出：回滚，channelPhase 写回 never-active"
        }
        ael.Transition {
            from = "active"
            to = "disposing"
            via = [
                ref.component("session").operation("disable")
                ref.component("session").operation("shutdown")
            ]
            condition = "用户禁用或窗口关闭；enabled 立刻置假"
        }
        ael.Transition {
            from = "disposing"
            to = "inactive"
            via = [ref.component("session").operation("release")]
            condition = "全部槽拆完"
        }
        ael.Transition {
            from = "active"
            to = "inactive"
            via = [ref.component("session").operation("enable")]
            condition = "再次 enable（session 切换或 /reload）先 release 上一代"
        }
    ]
    preserves = [ref.invariant("render_never_throws")]
}

ael.State(ref.component("session"), "tool_rows_phase") {
    title = "工具行通道阶段"
    statement = "记录工具行接管通道处在哪个阶段，并落盘给 TUI 之外的消费者（RPC、导出）读取。"
    description = "`ReplicaSession.channelPhase` 由 `writePhaseSnapshot` 持久化。active 下按接管规则决定谁画；window 下只有强制模式继续接管；user-off 与 never-active 一律让路给原渲染器。"
    form = "model"
    persistence = "disk"
    access = "shared_write"
    phases = ["never-active", "active", "window", "user-off"]
    transitions = [
        ael.Transition {
            from = "never-active"
            to = "active"
            via = [ref.component("session").operation("enable")]
            condition = "setup 成功走到最后一步"
        }
        ael.Transition {
            from = "window"
            to = "active"
            via = [ref.component("session").operation("enable")]
            condition = "新窗口或 /reload 再次启用"
        }
        ael.Transition {
            from = "active"
            to = "window"
            via = [ref.component("session").operation("shutdown")]
            condition = "TUI 窗口关闭而进程仍在"
        }
        ael.Transition {
            from = "active"
            to = "user-off"
            via = [ref.component("session").operation("toggle_tool_rows")]
            condition = "/claude-tools off"
        }
        ael.Transition {
            from = "user-off"
            to = "active"
            via = [ref.component("session").operation("toggle_tool_rows")]
            condition = "/claude-tools on，或无参数取反回到接管"
        }
        ael.Transition {
            from = "active"
            to = "never-active"
            via = [ref.component("session").operation("release")]
            condition = "enable 失败回滚"
        }
    ]
}

# ---------------------------------------------------------------------------
# 流
# ---------------------------------------------------------------------------

ael.Flow("session_enable") {
    title = "从 session_start 到 active"
    statement = "pi 的 session_start 或 `/reload` 触发 enable：释放上一代、读当前 ctx、按固定顺序装槽，任一步失败整体回滚，pi 不会因此崩。"
    mode = "pipeline"
    trigger = "pi 的 `session_start` 事件，或 `/reload` 后扩展重新加载"
    description = "顺序由 `ReplicaSession.setup` 决定：core-bus 在场声明 → 模型信息 → 工具行判定 → bridge → 补丁 → header → editor → footer 模式 → working → thinking look → statusline 源。每步只碰一个槽；statusline 源建好后若已知宽度就立刻刷新一次。"
    steps = [
        ael.Step(ref.component("session").operation("release")) {
            action = "释放上一代：清定时器、拆挂件、恢复补丁，sessionGeneration 加一。"
        }
        ael.Step(ref.component("session").operation("enable")) {
            action = "从当前 ctx 取 ui 槽和 settings.shellPath；非 TUI 模式到此为止。"
            on_error = ref.component("session").operation("release")
        }
        ael.Step(ref.component("session").operation("switch_footer_mode")) {
            action = "按偏好装原生 footer 或紧凑底栏，并在下一个 macrotask 重排 cc-status 挂件。"
        }
        ael.Step(ref.component("session").operation("refresh_statusline")) {
            action = "statusline 源就位后，已知宽度就先出第一帧。"
        }
    ]
    effects = {
        has = ["io", "blocking"]
        forbids = ["unsafe"]
    }
    preserves = [
        ref.invariant("render_never_throws")
        ref.invariant("disabled_session_touches_no_slot")
    ]
}
