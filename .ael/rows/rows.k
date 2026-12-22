import ael
import ael.ref

# ---------------------------------------------------------------------------
# tool-row 渲染的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("rows"), "decide_takeover") {
    title = "takeover 决策：接管或让路"
    statement = "按 tool-row 开关、channel phase、工具类型与是否强制模式，决定一次工具调用的 call row 与 result slot 由本包渲染，还是原样交回 pi 的渲染器。"
    description = "`takeover-rules.ts` 的 `planResolverTakeover`：MCP 工具与七个内建工具一律接管；其他扩展的 typed 工具只在强制模式下接管，且其 result slot 仍可保留原渲染。tool row 关闭，或 phase 为 never-active / user-off 时返回 undefined，pi 沿用自己的组件。channel phase 由会话控制器作为入参传入，本模块不反向依赖会话。"
}

ael.Operation(ref.component("rows"), "render_call") {
    title = "渲染 call row"
    statement = "一次工具调用渲染为一行：白色工具名、参数摘要、running 状态的闪烁圆点；参数里的长路径只保留文件名。"
    description = "`ccCall` 与 `callArgsFor`：七个内建工具各有摘要规则，MCP 工具显示 `server - tool`，pi-subagents 的 typed 工具优先用模型写的 `label`，再按 `agent · task` 摘要（`tasks` 批次同 workflow lane）。多行命令只保留首行加省略号，首尾的 `\\r` 先剥掉。`decideTakeover` 返回 orig 时原样返回 `next()`。read 图片时对文件做一次 `statSync`，结果缓存在渲染器状态里，不重扫。"
    calls = [ref.component("rows").operation("decide_takeover")]
    writes = [ref.component("rows").state("dot")]
    effects = ["io"]
}

ael.Operation(ref.component("rows"), "normalize_text") {
    title = "textOfResult：归一化结果文本"
    statement = "把结果里所有 text 块用换行拼接，并把 CRLF 一次性归一为 LF；任何渲染行里都不能残留回车符。"
    description = "`textOfResult` 是 `ccResult`、obs_recall 视图与行数统计的唯一文本来源。Windows 程序（Python、PowerShell、cmd）的输出以 CRLF 结行，行尾一个 `\\r` 就会让终端从第 0 列覆盖整行。"
}

ael.Operation(ref.component("rows"), "render_result") {
    title = "渲染 ⎿ result slot"
    statement = "结果渲染在 `⎿` result slot 里，至多三行；超出则折叠为 `… +N lines (ctrl+o to expand)`，展开后全部渲染并按宽度截断。"
    description = "`ccResult`：`MAX_RESULT_ROWS` 为 3，折叠按物理行数计，截断用 pi-tui 的 `truncateToWidth`，行尾的省略标记是 pi-tui 自己的。read 工具未展开时只给一行预览；图片只给字节数；obs_recall 的协议头两行翻译为一句人话。"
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
    title = "tool-row 状态圆点（dot）"
    statement = "每个 tool row 的状态圆点从 pending 进入 running，再落定到 success 或 error；只有 running 才闪烁。"
    description = "`CCDotStatus` 由 `dotStatus(rctx)` 从 pi 的工具执行上下文读出；`blinkGlyph` 只在 running 时按 `now` 翻转，落定后不再变化。"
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
            condition = "tool_result 到达且 isError 为假"
        }
        ael.Transition {
            from = "running"
            to = "error"
            via = [ref.component("rows").operation("render_result")]
            condition = "tool_result 标记 isError"
        }
    ]
}

# ---------------------------------------------------------------------------
# 流程
# ---------------------------------------------------------------------------

ael.Flow("tool_row_render") {
    title = "tool_row_render：从工具调用到 tool row"
    statement = "pi 经 `registerToolRenderer` 交来一次调用或结果：先做 takeover 决策，接管则渲染 call row；结果到达后归一化文本再渲染 result slot。工具如何执行、模型看到什么都不在此处改。"
    mode = "pipeline"
    trigger = "pi 为某个 ToolExecutionComponent 构造渲染器时的 `registerToolRenderer` 回调"
    description = "call row 与 result slot 是两次独立的渲染：call row 在执行开始时出现并带 running 圆点，result slot 在 `tool_result` 到达后替换它。让路必须原样返回 `next()`；任何异常都不能从渲染回调里冒出去。"
    steps = [
        ael.Step(ref.component("rows").operation("decide_takeover")) {
            action = "按 tool-row 开关、channel phase、内建 / MCP / typed 与强制模式决定 cc 或 orig。"
        }
        ael.Step(ref.component("rows").operation("render_call")) {
            action = "渲染工具名与参数摘要，圆点进入 running。"
        }
        ael.Step(ref.component("rows")) {
            action = "pi 执行工具；本包不参与，也不改它的 execute 与发给模型的内容。"
        }
        ael.Step(ref.component("rows").operation("normalize_text")) {
            action = "拼接结果文本并把 CRLF 归一为 LF。"
        }
        ael.Step(ref.component("rows").operation("render_result")) {
            action = "渲染 ⎿ result slot：至多三行，折叠或展开，圆点落定。"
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
