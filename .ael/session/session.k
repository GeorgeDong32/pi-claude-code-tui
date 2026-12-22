import ael
import ael.ref

# ---------------------------------------------------------------------------
# ReplicaSession 的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("session"), "enable") {
    title = "enable：启用会话"
    statement = "先 release 上一代，再从当前 ctx 读取 `shellPath`，然后按固定顺序装配各个 ui slot，全部成功才进入 active。"
    description = "`ReplicaSession.enable`：`ui.mode !== \"tui\"` 时直接返回（print / RPC 会话保持 stock）。setup 顺序：core-bus presence 声明 → 模型信息 → tool-row takeover 判定 → bridge → prototype 补丁 → header → editor → footer 模式 → working → thinking look → statusline 源。任一步抛出即回滚，并写一条 diag 告警。"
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
        "SetupThrew": "任一步抛出：release 回滚，channel phase 写回 never-active，diag 记 `enable failed and rolled back`"
    }
}

ael.Operation(ref.component("session"), "disable") {
    title = "disable：禁用会话"
    statement = "把 channel phase 记为 user-off 并 release 全部 ui slot；此后的事件处理器一律早退。"
    description = "`ReplicaSession.disable`：`sessionState` 先进入 disposing，release 结束后回到 inactive；`enabled` 在 release 开始时就置假，让排队中的定时器回调不再写任何 slot。"
    calls = [ref.component("session").operation("release")]
    writes = [
        ref.component("session").state("lifecycle")
        ref.component("session").state("tool_rows_phase")
    ]
}

ael.Operation(ref.component("session"), "shutdown") {
    title = "shutdown：窗口关闭"
    statement = "TUI 窗口关闭而进程仍在时，把 channel phase 记为 window：只有强制模式继续接管 tool row，供 RPC 与导出消费。"
    description = "`ReplicaSession.shutdown` 写 `writePhaseSnapshot(\"window\")` 后 release。pi 的 `exportToHtml` 会在 TUI 之外消费工具渲染器，所以 phase 要落盘。"
    calls = [ref.component("session").operation("release")]
    writes = [
        ref.component("session").state("lifecycle")
        ref.component("session").state("tool_rows_phase")
    ]
}

ael.Operation(ref.component("session"), "release") {
    title = "release：释放 ui slot 与补丁"
    statement = "拆掉 statusline 源、footer 重排定时器、编辑器、启动头与 prototype 补丁，把 sessionState 归回 inactive；enable 失败时的回滚也走这里。"
    description = "`ReplicaSession.release`：清掉 `footerRequeueTimer`、`compactionHushTimer` 与挂起的 statusline 刷新，恢复全部 prototype 补丁；每个 slot 包在各自的 try 里，一个拆不掉不影响其余。"
    writes = [ref.component("session").state("lifecycle")]
    effects = ["io"]
}

ael.Operation(ref.component("session"), "refresh_statusline") {
    title = "合并触发并刷新 statusline"
    statement = "每个触发点只登记一次刷新意图：同一 tick 内的多次触发合并为一次请求；宿主读取失败时跳过并写 diag，不抛出。"
    description = "`refreshStatuslineCoalesced` 用 `setImmediate` 合并同一 tick 的 `message_end`、`agent_settled`、模型切换、终端 resize 与配置变更；`refreshStatusline` 组好 JSON 文档后向 statusline 源 `request`。禁用态或宽度未知时不请求。"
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
    title = "/claude-footer：切换 footer 模式"
    statement = "`/claude-footer on|off|<空>` 在 pi 原生 footer 与本包的紧凑 cc-footer 之间切换，空参数取反；禁用态只保存偏好，不写 slot。"
    description = "`setFooterModeFromCommand` 翻转 `showNativeFooter` 后立即 `applyFooterMode`。紧凑模式注册 `cc-status` 挂件后，还要在下一个 macrotask 再注册一次，让本包的 spinner 留在最贴近编辑器的位置——后加载的扩展（如 core 的 goal block）会把同键挂件挤到前面，而 microtask 不够：extension runner 的逐 handler await 会先清空微任务队列。"
    writes = [ref.component("session").state("lifecycle")]
}

ael.Operation(ref.component("session"), "toggle_tool_rows") {
    title = "/claude-tools：开关 tool-row takeover"
    statement = "`/claude-tools on|off|<空>` 决定本包是否接管 tool row；强制模式下连其他扩展的 typed 工具也接管，否则给有自己渲染器的工具让路。"
    description = "off 时 channel phase 写 user-off 并落盘；无参数时若从未保存过选择则回到自动，否则取反。保存后立即重算 takeover 判定并刷新 statusline。"
    writes = [ref.component("session").state("tool_rows_phase")]
    effects = ["io"]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("session"), "lifecycle") {
    title = "会话生命周期（sessionState）"
    statement = "会话控制器只在 active 期间持有 ui slot；enabling 中任一步失败都回到 inactive，不留半装配的 slot。"
    description = "`ReplicaSession.sessionState`。每次 `enable` 先 release 上一代，所以 active → inactive 也是合法迁移；`sessionGeneration` 随每次 release 递增，让排队中的 footer 重排定时器识别出自己已过期。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["inactive", "enabling", "active", "disposing"]
    transitions = [
        ael.Transition {
            from = "inactive"
            to = "enabling"
            via = [ref.component("session").operation("enable")]
            condition = "ui.mode 为 tui；非 TUI 进程（print / RPC）原地返回"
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
            condition = "setup 任一步抛出：回滚，channel phase 写回 never-active"
        }
        ael.Transition {
            from = "active"
            to = "disposing"
            via = [
                ref.component("session").operation("disable")
                ref.component("session").operation("shutdown")
            ]
            condition = "用户禁用或窗口关闭；enabled 立即置假"
        }
        ael.Transition {
            from = "disposing"
            to = "inactive"
            via = [ref.component("session").operation("release")]
            condition = "全部 slot 拆除完毕"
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
    title = "tool-row 渲染通道阶段（channel phase）"
    statement = "记录 tool-row takeover 通道所处的阶段，并落盘供 TUI 之外的消费者（RPC、导出）读取。"
    description = "`ReplicaSession.channelPhase` 由 `writePhaseSnapshot` 持久化。active 下按 takeover 规则决定谁渲染；window 下只有强制模式继续接管；user-off 与 never-active 一律让路给 pi 原渲染器。"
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
# 流程
# ---------------------------------------------------------------------------

ael.Flow("session_enable") {
    title = "session_enable：从 session_start 到 active"
    statement = "pi 的 session_start 或 `/reload` 触发 enable：release 上一代、读取当前 ctx、按固定顺序装配 slot，任一步失败整体回滚，pi 不会因此崩溃。"
    mode = "pipeline"
    trigger = "pi 的 `session_start` 事件，或 `/reload` 后扩展重新加载"
    description = "顺序由 `ReplicaSession.setup` 决定：core-bus presence 声明 → 模型信息 → tool-row takeover 判定 → bridge → prototype 补丁 → header → editor → footer 模式 → working → thinking look → statusline 源。每步只触碰一个 slot；statusline 源建好后若已知宽度就立即刷新一次。"
    steps = [
        ael.Step(ref.component("session").operation("release")) {
            action = "release 上一代：清定时器、拆挂件、恢复补丁，sessionGeneration 加一。"
        }
        ael.Step(ref.component("session").operation("enable")) {
            action = "从当前 ctx 取 ui slot 与 settings.shellPath；非 TUI 模式到此为止。"
            on_error = ref.component("session").operation("release")
        }
        ael.Step(ref.component("session").operation("switch_footer_mode")) {
            action = "按偏好装配原生 footer 或紧凑 cc-footer，并在下一个 macrotask 重排 cc-status 挂件。"
        }
        ael.Step(ref.component("session").operation("refresh_statusline")) {
            action = "statusline 源就位后，已知宽度则先出第一帧。"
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
