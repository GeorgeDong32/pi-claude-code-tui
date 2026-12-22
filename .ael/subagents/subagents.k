import ael
import ael.ref

# ---------------------------------------------------------------------------
# 注册握手（presentation）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("presentation"), "start") {
    title = "SubagentPresentationBridge.start"
    statement = "记下当前 session，首次调用时订阅 ready 与 diagnostic 事件，把状态置为 registering 并发出 probe。"
    description = "`SubagentPresentationBridge.start(session)`：订阅只装一次（`unsubscribers` 为空时才 subscribe）；入口在 session_start 时调用。"
    calls = [ref.component("presentation").operation("probe")]
    writes = [ref.component("presentation").state("registration")]
    effects = ["io"]
}

ael.Operation(ref.component("presentation"), "probe") {
    title = "probe：询问 pi-subagents"
    statement = "发出 `pi-subagents:presentation:v1:probe`（带协议版本），并武装 `handshakeTimeoutMs`（默认 250 ms）的定时器：超时仍 registering 就记为 no-host。"
    description = "`probe` 先清上一个定时器再排定；定时器 unref。对方可能先于本包加载，所以同时监听 ready。"
    writes = [ref.component("presentation").state("registration")]
    effects = ["io"]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

ael.Operation(ref.component("presentation"), "register") {
    title = "register：注册渲染器"
    statement = "收到 ready（protocol 为 1）或 probe 的应答后发出 `register`，带上本包的行模型与回调；成功后状态置为 active。"
    description = "`register(ready)` 是异步的，以 `registerSeq` 丢弃过期序号；ready 的 protocol 不是 1 时状态置为 unsupported 并 withdraw。"
    calls = [ref.component("presentation").operation("withdraw")]
    writes = [ref.component("presentation").state("registration")]
    effects = ["io"]
    errors = {
        "UnsupportedProtocol": "ready.protocol 不是 1：unsupported，并撤回可能已发的注册"
    }
}

ael.Operation(ref.component("presentation"), "withdraw") {
    title = "withdraw：撤回注册"
    statement = "发出 `pi-subagents:presentation:v1:withdraw`，清掉注册句柄；stop 与 dispose 都从这里退出。"
    description = "`withdraw` 幂等：没有句柄时只清定时器。"
    writes = [ref.component("presentation").state("registration")]
    effects = ["io"]
}

ael.Operation(ref.component("presentation"), "emit_diagnostic") {
    title = "转发 diagnostic"
    statement = "收到 pi-subagents 的 diagnostic 事件且 protocol 为 1 时转给 `onDiagnostic` 回调；off 状态下忽略。"
    description = "`subscribe` 里的 diagnostic 监听；诊断只走回调，不直接渲染。"
    effects = []
}

ael.Operation(ref.component("fleet_rows"), "draw_fleet_frame") {
    title = "drawCcFleetFrame"
    statement = "画 fleet 花名册帧：顶层 agent 行显示模型与 thinking 等级（如 `reviewer (glm-5.4 · thinking high)`），label 宽屏完整显示、超出才截断。"
    description = "`cc-subagent-rows.ts`：身份色 `subagentIdentityColor` 由 agent 名散列；`formatFleetElapsed` 给经过时间；数据模型来自 presentation 的 `SubagentPresentationFleetRow`。"
    calls = [
        ref.component("presentation").operation("register")
        ref.component("tokens").operation("format_cwd")
    ]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("fleet_rows"), "draw_async_frame") {
    title = "drawCcAsyncFrame"
    statement = "画单个异步任务的帧：agent 行、嵌套行与 workflow lane / phase 行，带计时与预检提示。"
    description = "`drawCcAsyncFrame`：`SubagentPresentationNestedRow`、`SubagentPresentationWorkflowLaneRow` / `PhaseRow` 与 `WorkflowPreflightHints` 决定各行文案。"
    calls = [ref.component("presentation").operation("register")]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("presentation"), "registration") {
    title = "注册握手（SubagentPresentationBridgeStatus）"
    statement = "桥在 off / registering / active / unsupported / no-host 之间推进：probe 后等 ready，超时记 no-host，协议不符记 unsupported。"
    description = "`SubagentPresentationBridge.state`：`start` 置 registering，`register` 成功置 active，`stop` / `dispose` 置 off；no-host 与 unsupported 下 ready 事件仍被监听，所以对方随后加载还能回到 active。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["off", "registering", "active", "unsupported", "no-host"]
    transitions = [
        ael.Transition {
            from = "off"
            to = "registering"
            via = [ref.component("presentation").operation("start")]
            condition = "session_start：订阅事件并发出 probe"
        }
        ael.Transition {
            from = "registering"
            to = "active"
            via = [ref.component("presentation").operation("register")]
            condition = "收到 protocol 为 1 的 ready 或 probe 应答"
        }
        ael.Transition {
            from = "registering"
            to = "no-host"
            via = [ref.component("presentation").operation("probe")]
            condition = "握手超时（默认 250 ms）仍是 registering"
        }
        ael.Transition {
            from = "registering"
            to = "unsupported"
            via = [ref.component("presentation").operation("register")]
            condition = "ready.protocol 不是 1：撤回注册"
        }
        ael.Transition {
            from = "no-host"
            to = "active"
            via = [ref.component("presentation").operation("register")]
            condition = "对方随后加载并发出 ready"
        }
        ael.Transition {
            from = "active"
            to = "off"
            via = [ref.component("presentation").operation("withdraw")]
            condition = "session_shutdown 或 dispose：撤回注册并清定时器"
        }
    ]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

# ---------------------------------------------------------------------------
# 流程
# ---------------------------------------------------------------------------

ael.Flow("subagent_registration") {
    title = "subagent_registration：与 pi-subagents 的注册握手"
    statement = "session_start 时桥先订阅再 probe：对方用 ready 应答则注册渲染器并进入 active；超时记 no-host，协议不符记 unsupported；session_shutdown 时撤回。"
    mode = "reconcile"
    trigger = "pi 的 session_start（入口调用 bridge.start），以及 pi 事件总线上的 ready / diagnostic 事件"
    watches = [ref.component("presentation").state("registration")]
    description = "加载顺序不可假设：pi-subagents 可能先于本包加载并早已发出 ready，也可能根本不在；所以两边都同时监听与宣告，no-host 下仍监听 ready。fleet / async 帧只在 active 下由 pi 的 renderer 通道调用。"
    steps = [
        ael.Step(ref.component("presentation").operation("start")) {
            action = "订阅 ready 与 diagnostic，状态置 registering。"
        }
        ael.Step(ref.component("presentation").operation("probe")) {
            action = "发出 probe 并武装握手超时；超时记 no-host。"
        }
        ael.Step(ref.component("presentation").operation("register")) {
            action = "收到 protocol 为 1 的 ready：发出 register，状态置 active。"
            on_error = ref.component("presentation").operation("withdraw")
        }
        ael.Step(ref.component("presentation").operation("emit_diagnostic")) {
            action = "对方的 diagnostic 事件转给 onDiagnostic 回调。"
        }
        ael.Step(ref.component("fleet_rows").operation("draw_fleet_frame")) {
            action = "active 期间，pi 经 renderer 通道要 fleet / async 帧时绘制。"
        }
    ]
    effects = {
        has = ["io"]
        forbids = ["blocking", "unsafe"]
    }
    preserves = [
        ref.invariant("timers_never_hold_the_loop")
        ref.invariant("render_never_throws")
    ]
}
