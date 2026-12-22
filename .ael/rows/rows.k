import ael
import ael.ref

# ---------------------------------------------------------------------------
# 工具行渲染的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("rows"), "decide_takeover") {
    title = "决定接管还是让路"
    statement = "按工具行开关、通道阶段、工具类型和是否强制，决定一次工具调用与结果由本包画还是原样交回 pi 的渲染器。"
    description = "`takeover-rules.ts` 的 `planResolverTakeover`：MCP 工具和七个内建工具一律接管；别的扩展的 typed 工具只有在强制模式下才接管，且它的结果槽仍可保留自己的渲染。工具行关闭、阶段是 never-active 或 user-off 时返回 undefined，pi 走自己的组件。通道阶段由会话控制器作为入参传进来，本模块不反向依赖会话。"
}

ael.Operation(ref.component("rows"), "render_call") {
    title = "画调用行"
    statement = "一次工具调用画成一行：白色工具名、参数摘要、运行中的闪烁圆点；参数里的长路径只留文件名。"
    description = "`ccCall` 与 `callArgsFor`：七个内建工具各有摘要规则，MCP 工具显示 `server - tool`；多行命令只留第一行加省略号，首尾的 `\\r` 先剥掉。`decideTakeover` 返回 orig 时原样返回 `next()`。read 图片时对文件做一次 `statSync`，结果缓存在渲染器状态里，不重扫。"
    calls = [ref.component("rows").operation("decide_takeover")]
    writes = [ref.component("rows").state("dot")]
    effects = ["io"]
}

ael.Operation(ref.component("rows"), "normalize_text") {
    title = "归一结果文本"
    statement = "把结果里所有 text 块用换行拼起来，并把 CRLF 一次性归一成 LF：行里不能残留回车。"
    description = "`textOfResult` 是 `ccResult`、obs_recall 视图和行数统计的唯一文本来源；Windows 程序（Python、PowerShell、cmd）的输出以 CRLF 结行，一个 `\\r` 就会让终端从第 0 列覆盖整行。"
}

ael.Operation(ref.component("rows"), "render_result") {
    title = "画结果槽"
    statement = "结果画在 `⎿` 槽里，至多三行，超出折叠成 `… +N lines (ctrl+o to expand)`，展开后全画并按宽度截断。"
    description = "`ccResult`：`MAX_RESULT_ROWS` 是 3；折叠时按物理行数算，截断用 pi-tui 的 `truncateToWidth`，行尾是 pi-tui 自己的省略标记。read 工具未展开时只给一行预览；图片只给字节数；obs_recall 的协议头两行翻成一句人话。"
    calls = [ref.component("rows").operation("normalize_text")]
    reads = [ref.component("rows").state("dot")]
    effects = []
    post = ["每一行的可见宽度不超过终端宽度"]
    preserves = [
        ref.invariant("rows_fit_the_width")
        ref.invariant("render_never_throws")
    ]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("rows"), "dot") {
    title = "工具行圆点"
    statement = "每个工具行的圆点从待定到运行中，再落到成功或出错；运行中才闪烁。"
    description = "`CCDotStatus` 由 `dotStatus(rctx)` 从 pi 的工具执行上下文读出；`blinkGlyph` 只在 running 时按 `now` 翻转，落定后不再动。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
    phases = ["pending", "running", "success", "error"]
    transitions = [
        ael.Transition {
            from = "pending"
            to = "running"
            via = [ref.component("rows").operation("render_call")]
            condition = "pi 开始执行这次工具调用"
        }
        ael.Transition {
            from = "running"
            to = "success"
            via = [ref.component("rows").operation("render_result")]
            condition = "结果到达且 isError 为假"
        }
        ael.Transition {
            from = "running"
            to = "error"
            via = [ref.component("rows").operation("render_result")]
            condition = "结果标记 isError"
        }
    ]
}

# ---------------------------------------------------------------------------
# 流
# ---------------------------------------------------------------------------

ael.Flow("tool_row_render") {
    title = "从工具调用到工具行"
    statement = "pi 经 `registerToolRenderer` 交来一次调用或结果：先决定接管还是让路，接管的话画调用行，结果到达后归一文本再画结果槽；工具怎么执行、模型看到什么都不在这里改。"
    mode = "pipeline"
    trigger = "pi 为某个 ToolExecutionComponent 构造渲染器时的 `registerToolRenderer` 回调"
    description = "调用行与结果槽是两次独立的渲染：调用行在执行开始时出现并带运行中的圆点，结果槽在 `tool_result` 到达后替换它。让路必须原样返回 `next()`；任何异常都不能从渲染回调里冒出去。"
    steps = [
        ael.Step(ref.component("rows").operation("decide_takeover")) {
            action = "工具行开关、通道阶段、内建/MCP/typed、是否强制：决定 cc 或 orig。"
        }
        ael.Step(ref.component("rows").operation("render_call")) {
            action = "画工具名与参数摘要，圆点进入 running。"
        }
        ael.Step(ref.component("rows")) {
            action = "pi 执行工具；本包不参与，也不改它的 execute 和发给模型的内容。"
        }
        ael.Step(ref.component("rows").operation("normalize_text")) {
            action = "结果文本拼接并把 CRLF 归一成 LF。"
        }
        ael.Step(ref.component("rows").operation("render_result")) {
            action = "画 ⎿ 结果槽：至多三行，折叠或展开，圆点落定。"
        }
    ]
    effects = {
        has = ["io"]
        forbids = ["blocking", "unsafe"]
    }
    preserves = [
        ref.invariant("rows_fit_the_width")
        ref.invariant("render_never_throws")
    ]
}
