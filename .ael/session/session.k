import ael
import ael.ref

# ---------------------------------------------------------------------------
# ReplicaSession（lifecycle）的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("lifecycle"), "enable") {
    title = "enable：启用会话"
    statement = "先 release 上一代，再从当前 ctx 读取 `shellPath`，然后按固定顺序装配各个 ui slot，全部成功才进入 active。"
    description = "`ReplicaSession.enable`：`ui.mode !== \"tui\"` 时直接返回（print / RPC 会话保持 stock）。setup 顺序：core-bus presence 声明 → 模型信息 → tool-row takeover 判定 → bridge → prototype 补丁 → header → editor → footer 模式 → working → thinking look → statusline 源。任一步抛出即回滚，并写一条 diag 告警。"
    calls = [
        ref.component("lifecycle").operation("release")
        ref.component("lifecycle").operation("resolve_tool_rows")
        ref.component("lifecycle").operation("switch_footer_mode")
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("bus").operation("activate")
    ]
    writes = [
        ref.component("lifecycle").state("lifecycle")
        ref.component("lifecycle").state("tool_rows_phase")
    ]
    pre = ["ui.mode 为 tui"]
    post = ["sessionState 为 active；每个 slot 已装上；statusline 源已建"]
    errors = {
        "SetupThrew": "任一步抛出：release 回滚，channel phase 写回 never-active，diag 记 `enable failed and rolled back`"
    }
    preserves = [ref.invariant("render_never_throws")]
}

ael.Operation(ref.component("lifecycle"), "disable") {
    title = "disable：禁用会话"
    statement = "把 channel phase 记为 user-off 并 release 全部 ui slot；此后的事件处理器一律早退。"
    description = "`ReplicaSession.disable`：`sessionState` 先进入 disposing，release 结束后回到 inactive；`enabled` 在 release 开始时就置假，让排队中的定时器回调不再写任何 slot。"
    calls = [
        ref.component("lifecycle").operation("release")
        ref.component("bus").operation("close")
    ]
    writes = [
        ref.component("lifecycle").state("lifecycle")
        ref.component("lifecycle").state("tool_rows_phase")
    ]
    post = ["enabled 为假；所有 slot 回到 pi 原生"]
}

ael.Operation(ref.component("lifecycle"), "shutdown") {
    title = "shutdown：窗口关闭"
    statement = "TUI 窗口关闭而进程仍在时，把 channel phase 记为 window：只有强制模式继续接管 tool row，供 RPC 与导出消费。"
    description = "`ReplicaSession.shutdown` 写 `writePhaseSnapshot(\"window\")` 后 release。pi 的 `exportToHtml` 会在 TUI 之外消费工具渲染器，所以 phase 要落盘。"
    calls = [ref.component("lifecycle").operation("release")]
    writes = [
        ref.component("lifecycle").state("lifecycle")
        ref.component("lifecycle").state("tool_rows_phase")
    ]
    effects = ["io"]
}

ael.Operation(ref.component("lifecycle"), "release") {
    title = "release：释放 ui slot 与补丁"
    statement = "拆掉 statusline 源、footer 重排定时器、编辑器、启动头与 prototype 补丁，把 sessionState 归回 inactive；enable 失败时的回滚也走这里。"
    description = "`ReplicaSession.release`：清掉 `footerRequeueTimer`、`compactionHushTimer` 与挂起的 statusline 刷新，恢复全部 prototype 补丁；每个 slot 包在各自的 try 里，一个拆不掉不影响其余。"
    writes = [ref.component("lifecycle").state("lifecycle")]
    effects = ["io"]
    post = ["sessionState 为 inactive；sessionGeneration 已加一"]
}

ael.Operation(ref.component("lifecycle"), "resolve_tool_rows") {
    title = "resolveToolRows：tool-row 模式判定"
    statement = "按 tool_rows_mode 与外部拥有者决定是否接管：off 或环境变量 CC_TUI_TOOL_ROWS=0 关闭，on 强制接管，auto 下有别的扩展拥有 typed 工具就自动关闭并只提示一次。"
    description = "`ReplicaSession.resolveToolRows` → `externalToolOwner` 探测；结果写进 `toolRowsEnabled` 与 `forced`，供 takeover 决策在每次渲染时读取。"
    writes = [ref.component("lifecycle").state("tool_rows_phase")]
    when = [ael.ConfigGate { config = ref.component("settings").config("tool_rows_mode"), any_of = ["auto", "on", "off"] }]
}

ael.Operation(ref.component("lifecycle"), "refresh_statusline") {
    title = "合并触发并刷新 statusline"
    statement = "每个触发点只登记一次刷新意图：同一 tick 内的多次触发合并为一次请求；宿主读取失败时跳过并写 diag，不抛出。"
    description = "`refreshStatuslineCoalesced` 用 `setImmediate` 合并同一 tick 的 `message_end`、`agent_settled`、模型切换、终端 resize 与配置变更；`refreshStatusline` 组好 JSON 文档后向 statusline 源 `request`。禁用态或宽度未知时不请求。"
    calls = [
        ref.component("host_state").operation("read_host")
        ref.component("runner").operation("build_input")
        ref.component("inprocess").operation("request")
        ref.component("runner").operation("request")
    ]
    reads = [ref.component("usage").state("tracker")]
    effects = ["blocking"]
    errors = {
        "HostUnreadable": "宿主状态读不出来：diag.warn 记 `statusline refresh skipped`，本次不刷新"
    }
    preserves = [
        ref.invariant("disabled_session_touches_no_slot")
        ref.invariant("render_never_throws")
    ]
}

ael.Operation(ref.component("lifecycle"), "on_usage_point") {
    title = "observeUsage：用量点"
    statement = "`message_end` 与 `agent_settled` 让 UsageTracker 沿当前会话分支重新采样用量，并各登记一次 statusline 刷新；同一 tick 内两者合并。"
    description = "`ReplicaSession.observeUsage` 把 `ui.branch()` 的条目交给 `usageTracker.observe`，子会话 assistant 消息自带的 usage 也在这一步累加；采样失败被吞掉。用量只在这里进 tracker，渲染路径不读文件。"
    calls = [
        ref.component("usage").operation("track_usage")
        ref.component("lifecycle").operation("refresh_statusline")
    ]
    reads = [ref.component("usage").state("tracker")]
    effects = ["blocking"]
}

ael.Operation(ref.component("lifecycle"), "on_bus_snapshot") {
    title = "onBusSnapshot：core 快照到达"
    statement = "core bus 的快照变化时读一次宿主用量：与上次相同则无事发生，不同且会话启用中才刷新 statusline 并请求重绘。"
    description = "`ReplicaSession.onBusSnapshot` 运行在 core bus 自己的通知回调里，宿主读不出来就跳过（与 refreshStatusline 同样的容错）；`lastSeenCoreUsage` 按引用比较。"
    calls = [
        ref.component("host_state").operation("read_host")
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("lifecycle").operation("request_render")
    ]
    reads = [ref.component("bus").state("core_snapshot")]
    effects = ["blocking"]
    preserves = [
        ref.invariant("host_reads_fail_open")
        ref.invariant("disabled_session_touches_no_slot")
    ]
}

ael.Operation(ref.component("lifecycle"), "on_model_select") {
    title = "onModelSelect：模型切换"
    statement = "记下模型名、provider 与上下文窗口（缺省为 0），更新启动头的模型标签，并刷新 statusline。"
    description = "`ReplicaSession.onModelSelect`：`currentContextWindow = model?.contextWindow || 0`；`headerModelLabel = formatModelLabel(model)`；禁用态早退。"
    calls = [
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("header").operation("render_header")
    ]
    writes = [ref.component("lifecycle").state("lifecycle")]
    effects = ["blocking"]
}

ael.Operation(ref.component("lifecycle"), "on_compaction") {
    title = "compaction 事件与 hush 链"
    statement = "压缩开始时标记 compacting 并起一条 100 ms 重试的 hush 链静默 pi 原生的压缩指示器；结束或失败时清链、取消 compacting，再刷新 statusline。"
    description = "`onCompactionStart` / `onCompactionEnd` / `onCompactionFailed`：pi 可能在上一条 hush 还在重试时再次报告开始，所以同一时刻只有一条链；hush 定时器 unref。"
    calls = [
        ref.component("special_rows").operation("render_compaction_row")
        ref.component("run_indicator").operation("start_compaction")
        ref.component("run_indicator").operation("stop_compaction")
        ref.component("lifecycle").operation("refresh_statusline")
    ]
    writes = [ref.component("lifecycle").state("lifecycle")]
    effects = ["blocking"]
}

ael.Operation(ref.component("lifecycle"), "collect_frame") {
    title = "collectFrame：每帧一次宿主读取"
    statement = "渲染 status row 与 footer 前各读一次宿主状态与 core bus（至多一次 retry），把结果与外部 dock 的渲染函数一起组成 `StatusFrame`。"
    description = "`ReplicaSession.collectFrame`：`readExternalDock()?.renderFooter` 存在时整帧让路给 dock；`readHostState` 的字段缺失留空；宽度变化时向 statusline 源重新 request。"
    calls = [
        ref.component("dock").operation("read_dock")
        ref.component("host_state").operation("read_host")
        ref.component("bus").operation("retry")
        ref.component("status_row").operation("compose_rows")
    ]
    reads = [
        ref.component("usage").state("tracker")
        ref.component("run_indicator").state("run_indicator")
    ]
    effects = ["blocking"]
    preserves = [ref.invariant("host_reads_fail_open")]
}

ael.Operation(ref.component("lifecycle"), "switch_footer_mode") {
    title = "/claude-footer：切换 footer 模式"
    statement = "`/claude-footer on|off|<空>` 在 pi 原生 footer 与本包的紧凑 cc-footer 之间切换，空参数取反；禁用态只保存偏好，不写 slot。"
    description = "`setFooterModeFromCommand` 翻转 `showNativeFooter` 后立即 `applyFooterMode`。紧凑模式注册 `cc-status` 挂件后，还要在下一个 macrotask 再注册一次，让本包的 spinner 留在最贴近编辑器的位置——后加载的扩展（如 core 的 goal block）会把同键挂件挤到前面，而 microtask 不够：extension runner 的逐 handler await 会先清空微任务队列。"
    calls = [
        ref.component("lifecycle").operation("requeue_status_widget")
        ref.component("settings").operation("save_prefs")
    ]
    writes = [ref.component("lifecycle").state("lifecycle")]
    when = [ael.ConfigGate { config = ref.component("settings").config("footer_mode"), any_of = ["compact", "native"] }]
}

ael.Operation(ref.component("lifecycle"), "requeue_status_widget") {
    title = "重排 cc-status 挂件"
    statement = "下一个 macrotask 再注册一次 cc-status 挂件，让它排到后加载扩展的挂件之后、最贴近编辑器；会话已禁用、世代已变或已切到原生 footer 时放弃。"
    description = "`applyFooterMode` 里的 `setTimeout(0)`：守卫是 `enabled && sessionGeneration === requeueGeneration && !showNativeFooter && ui`；定时器 unref，重复调用先清上一个。"
    writes = [ref.component("lifecycle").state("lifecycle")]
    effects = ["io"]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

ael.Operation(ref.component("lifecycle"), "toggle_tool_rows") {
    title = "/claude-tools：开关 tool-row takeover"
    statement = "`/claude-tools on|off|<空>` 决定本包是否接管 tool row；强制模式下连其他扩展的 typed 工具也接管，否则给有自己渲染器的工具让路。"
    description = "off 时 channel phase 写 user-off 并落盘；无参数时若从未保存过选择则回到自动，否则取反。保存后立即重算 takeover 判定并刷新 statusline。"
    calls = [
        ref.component("lifecycle").operation("resolve_tool_rows")
        ref.component("settings").operation("save_prefs")
        ref.component("lifecycle").operation("refresh_statusline")
    ]
    writes = [ref.component("lifecycle").state("tool_rows_phase")]
    effects = ["io"]
}

ael.Operation(ref.component("lifecycle"), "request_render") {
    title = "requestRender"
    statement = "请求 pi 重绘一帧：非强制，不抛出；渲染热路径之外的一切变更都经它回到屏幕。"
    description = "ui 槽的 `requestRender` 由会话控制器与 notice center 调用；blink 只在编辑器 focused 时翻转，其余动画只在有新帧时推进。"
    effects = ["io"]
}

# ---------------------------------------------------------------------------
# 设置（settings）的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("settings"), "load_prefs") {
    title = "loadPrefs"
    statement = "读取 claude-tui.json：不存在、解析失败、不是对象或带 BOM 之外的任何异常都回退空偏好；BOM 先剥掉。"
    description = "`loadPrefs(path)` 返回 `ClaudeTuiPrefs`，键缺省即默认值；`resolveStatusLinePrefs` 与 `resolveNoticeMode` 把原始值夹到合法集合。"
    effects = ["io"]
    post = ["返回值只含合法值；永不抛出"]
    preserves = [ref.invariant("prefs_replaced_atomically")]
}

ael.Operation(ref.component("settings"), "save_prefs") {
    title = "savePrefs"
    statement = "read-modify-write：先读现有文件，合并本次局部变更，写到本进程独有的临时文件再 rename 覆盖；全程持有同目录的锁文件，写不进去就静默放弃。"
    description = "临时文件名带 pid 与序号，多个 pi 进程互不踩踏；`withPrefsLock` 用 `wx` 原子创建 `claude-tui.json.lock`，等待者 5–25 ms 退避，2 s 拿不到就无锁照写（只失去合并安全），崩溃持有者的锁按年龄（> 10 s）rename 走再删，`finally` 释放；`renameSync` 原子覆盖，Windows 上目标被占用时的 EPERM 被吞掉；兄弟键跨进程也不丢。"
    effects = ["io", "blocking"]
    post = ["文件内容是合并后的完整偏好，末尾一个换行", "锁文件已释放，目录里没有 .tmp / .lock 残留"]
    preserves = [ref.invariant("prefs_replaced_atomically")]
}

ael.Operation(ref.component("settings"), "open_menu") {
    title = "/claude-tui 设置菜单"
    statement = "弹出根菜单六项：CC replica 开关、tool-row 模式、原生 footer 开关、statusline 开关与命令、通知模式、重掷 spinner verb；每项变更立即持久化并重算。"
    description = "`settings-menu.ts` 的 `openSettingsMenu`：`snapshotMenuState` 读当前偏好，`toolRowsMenuItems` / `statuslineMenuItems` / `noticeModeMenuItems` 给子菜单；命令处理由宿主 ctx 提供。"
    calls = [
        ref.component("settings").operation("load_prefs")
        ref.component("settings").operation("save_prefs")
    ]
    effects = ["io", "blocking"]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("lifecycle"), "lifecycle") {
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
            via = [ref.component("lifecycle").operation("enable")]
            condition = "ui.mode 为 tui；非 TUI 进程（print / RPC）原地返回"
        }
        ael.Transition {
            from = "enabling"
            to = "active"
            via = [ref.component("lifecycle").operation("enable")]
            condition = "setup 的每一步都返回且未抛出"
        }
        ael.Transition {
            from = "enabling"
            to = "inactive"
            via = [ref.component("lifecycle").operation("release")]
            condition = "setup 任一步抛出：回滚，channel phase 写回 never-active"
        }
        ael.Transition {
            from = "active"
            to = "disposing"
            via = [
                ref.component("lifecycle").operation("disable")
                ref.component("lifecycle").operation("shutdown")
            ]
            condition = "用户禁用或窗口关闭；enabled 立即置假"
        }
        ael.Transition {
            from = "disposing"
            to = "inactive"
            via = [ref.component("lifecycle").operation("release")]
            condition = "全部 slot 拆除完毕"
        }
        ael.Transition {
            from = "active"
            to = "inactive"
            via = [ref.component("lifecycle").operation("enable")]
            condition = "再次 enable（session 切换或 /reload）先 release 上一代"
        }
    ]
    preserves = [ref.invariant("render_never_throws")]
}

ael.State(ref.component("lifecycle"), "tool_rows_phase") {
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
            via = [ref.component("lifecycle").operation("enable")]
            condition = "setup 成功走到最后一步"
        }
        ael.Transition {
            from = "window"
            to = "active"
            via = [ref.component("lifecycle").operation("enable")]
            condition = "新窗口或 /reload 再次启用"
        }
        ael.Transition {
            from = "active"
            to = "window"
            via = [ref.component("lifecycle").operation("shutdown")]
            condition = "TUI 窗口关闭而进程仍在"
        }
        ael.Transition {
            from = "active"
            to = "user-off"
            via = [ref.component("lifecycle").operation("toggle_tool_rows")]
            condition = "/claude-tools off"
        }
        ael.Transition {
            from = "user-off"
            to = "active"
            via = [ref.component("lifecycle").operation("toggle_tool_rows")]
            condition = "/claude-tools on，或无参数取反回到接管"
        }
        ael.Transition {
            from = "active"
            to = "never-active"
            via = [ref.component("lifecycle").operation("release")]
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
        "先 release 上一代（清定时器、拆挂件、恢复补丁，sessionGeneration 加一），再进入装配。"
        ael.Step(ref.component("bus").operation("activate")) {
            action = "向 core bus 声明 presence；core 未加载则留给渲染前的 retry。"
        }
        ael.Step(ref.component("lifecycle").operation("resolve_tool_rows")) {
            action = "按 tool_rows_mode 与外部拥有者决定是否接管 tool row。"
        }
        ael.Step(ref.component("lifecycle").operation("enable")) {
            action = "从当前 ctx 取 ui slot 与 settings.shellPath，逐个装配 header、editor、footer、working、thinking look、statusline 源；非 TUI 模式到此为止。"
            on_error = ref.component("lifecycle").operation("release")
        }
        ael.Step(ref.component("lifecycle").operation("switch_footer_mode")) {
            action = "按 footer_mode 装配原生 footer 或紧凑 cc-footer，并在下一个 macrotask 重排 cc-status 挂件。"
        }
        ael.Step(ref.component("lifecycle").operation("refresh_statusline")) {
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
    satisfies = [ref.requirement("pi_survives_render_faults")]
}

ael.Flow("footer_mode_switch") {
    title = "footer_mode_switch：/claude-footer 的一次切换"
    statement = "`/claude-footer` 翻转 footer 模式后立刻重排挂件，并在下一个 macrotask 再排一次，让本包的 spinner 留在最贴近编辑器的位置。"
    mode = "pipeline"
    trigger = "`/claude-footer on|off|<空>`，或 /claude-tui 菜单的 toggle-footer"
    description = "native 模式撤下 cc-footer 与 cc-status 挂件、恢复 pi 原生 footer；compact 模式注册空白行、cc-footer 与 cc-status，再在下一个 macrotask 重排。重排的守卫：仍启用、世代未变、非原生 footer、ui 仍在。"
    steps = [
        ael.Step(ref.component("lifecycle").operation("switch_footer_mode")) {
            action = "翻转 showNativeFooter 并 applyFooterMode：按模式注册或撤下挂件。"
        }
        ael.Step(ref.component("lifecycle").operation("requeue_status_widget")) {
            action = "下一个 macrotask 再注册一次 cc-status，排到后加载扩展的挂件之后。"
        }
        ael.Step(ref.component("status_row").operation("compose_rows")) {
            action = "用当前 StatusFrame 重新布局 status row 与 footer 两行。"
        }
        ael.Step(ref.component("lifecycle").operation("request_render")) {
            action = "请求 pi 重绘一帧。"
        }
    ]
    effects = {
        has = ["io"]
        forbids = ["unsafe"]
    }
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}
