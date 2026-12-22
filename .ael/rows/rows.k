import ael
import ael.ref

# ---------------------------------------------------------------------------
# call row 与 result slot（tool_rows）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("tool_rows"), "decide_takeover") {
    title = "planResolverTakeover：接管或让路"
    statement = "按 tool-row 开关、channel phase、工具类型与是否强制模式，决定一次工具调用的 call row 与 result slot 由本包渲染，还是原样交回 pi 的渲染器。"
    description = "`takeover-rules.ts` 的 `planResolverTakeover`：MCP 工具与七个内建工具一律接管；其他扩展的 typed 工具只在强制模式下接管，且其 result slot 仍可保留原渲染（`keepsOwnResultInForceMode`）。tool row 关闭，或 phase 为 never-active / user-off 时返回 undefined，pi 沿用自己的组件。channel phase 由会话控制器作为入参传入，本模块不反向依赖会话。pi 逐组件求值，无缓存。"
    when = [ael.ConfigGate { config = ref.component("settings").config("tool_rows_mode"), any_of = ["auto", "on", "off"] }]
    post = ["返回 { call, result, shell } 或 undefined；让路即原样返回 next()"]
    preserves = [ref.invariant("render_only_display")]
}

ael.Operation(ref.component("tool_rows"), "summarize_args") {
    title = "summarizeArgs：参数一行摘要"
    statement = "按工具的参数 schema 给出 call 行的参数文本：内置七件套、MCP 与 typed 工具各有规则，长路径只留文件名，多行命令只留首行。"
    description = "`tool-summary.ts` 的 `summarizeArgs` 与 `summaryExcerpt`；`callArgsFor` 是调用行的唯一入口（force-mode 路径不再有本地副本）。"
    calls = [ref.component("tokens").operation("format_cwd")]
    effects = []
}

ael.Operation(ref.component("tool_rows"), "render_call") {
    title = "渲染 call row"
    statement = "一次工具调用渲染为一行：白色工具名、参数摘要、running 状态的闪烁圆点；参数里的长路径只保留文件名。"
    description = "`ccCall` 与 `callArgsFor`：七个内建工具各有摘要规则，MCP 工具显示 `server - tool`，pi-subagents 的 typed 工具优先用模型写的 `label`，再按 `agent · task` 摘要（`tasks` 批次同 workflow lane）。多行命令只保留首行加省略号，首尾的 `\\r` 先剥掉。`decideTakeover` 返回 orig 时原样返回 `next()`。read 图片时对文件做一次 `statSync`，结果缓存在渲染器状态里，不重扫。"
    calls = [
        ref.component("tool_rows").operation("decide_takeover")
        ref.component("tool_rows").operation("summarize_args")
    ]
    writes = [ref.component("tool_rows").state("dot")]
    effects = ["io"]
    post = ["返回一行，可见宽度不超过终端宽度"]
    preserves = [
        ref.invariant("rows_fit_the_width")
        ref.invariant("render_never_throws")
    ]
}

ael.Operation(ref.component("tool_rows"), "normalize_text") {
    title = "textOfResult：归一化结果文本"
    statement = "把结果里所有 text 块用换行拼接，并把 CRLF 一次性归一为 LF；任何渲染行里都不能残留回车符。"
    description = "`textOfResult` 是 `ccResult`、obs_recall 视图与行数统计的唯一文本来源。Windows 程序（Python、PowerShell、cmd）的输出以 CRLF 结行，行尾一个 `\\r` 就会让终端从第 0 列覆盖整行。"
    effects = []
    post = ["返回的文本不含 \\r\\n"]
}

ael.Operation(ref.component("tool_rows"), "render_result") {
    title = "渲染 ⎿ result slot"
    statement = "结果渲染在 `⎿` result slot 里，至多三行；超出则折叠为 `… +N lines (ctrl+o to expand)`，展开后全部渲染并按宽度截断。"
    description = "`ccResult`：`MAX_RESULT_ROWS` 为 3，折叠按物理行数计，截断用 pi-tui 的 `truncateToWidth`，行尾的省略标记是 pi-tui 自己的。read 工具未展开时只给一行预览；图片只给字节数；obs_recall 的协议头两行翻译为一句人话。"
    calls = [ref.component("tool_rows").operation("normalize_text")]
    reads = [ref.component("tool_rows").state("dot")]
    effects = []
    post = ["每一行的可见宽度不超过终端宽度"]
    preserves = [
        ref.invariant("rows_fit_the_width")
        ref.invariant("render_never_throws")
    ]
}

ael.Operation(ref.component("tool_rows"), "create_resolver") {
    title = "createCcToolResolver"
    statement = "组装 pi 的 tool-row resolver：pi 每次构造 ToolExecutionComponent 时求值一次，接管时返回 CC 渲染器，让路时返回 pi 原组件的构造。"
    description = "`cc-rows.ts` 的 `createCcToolResolver` 以 `planResolverTakeover` 为决策核心；入口把它交给 `registerToolRenderer`（三个通道：call、result、shell）。"
    calls = [ref.component("tool_rows").operation("decide_takeover")]
}

# ---------------------------------------------------------------------------
# 四种特殊行（special_rows）与 Markdown（markdown）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("special_rows"), "render_bg_task_row") {
    title = "bgTaskRows"
    statement = "core 的后台 shell 任务在 footer 上方画成一行 pill：任务名与状态来自 core 发布的 registry（Symbol.for 探针）。"
    description = "`bg-task-row.ts` 的 `bgTaskRows(event)`：registry 缺席或畸形时 fail-open 到零任务；事件数据类型 `BgTaskEventData`。"
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("special_rows"), "render_api_error_row") {
    title = "API error 行"
    statement = "把 pi 的 API 错误组件重画成 CC 样式：`classifyTerminal` 区分可重试与终态，`nativeTerminalText` / `ccTerminalText` 给出两种文案。"
    description = "`patchApiErrorRow` / `restoreApiErrorRow` 经 proto 安装；终态错误附带下一步提示。"
    calls = [ref.component("proto").operation("install_patch")]
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("special_rows"), "render_compaction_row") {
    title = "compaction 摘要行"
    statement = "压缩后 pi 的摘要组件画成一行 CC 风格的摘要行，同时静默 pi 原生的压缩指示器。"
    description = "`patchCompactionRow` / `restoreCompactionRow` / `silenceNativeCompactionIndicator`：静默由会话控制器的 hush 链以 100 ms 重试完成，因为 pi 可能在指示器挂上之前就报告了开始。"
    calls = [ref.component("proto").operation("install_patch")]
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("special_rows"), "render_skill_row") {
    title = "skill 调用行"
    statement = "SkillInvocationMessageComponent 画成一行 skill 调用行，内容块只在该行渲染期间存在。"
    description = "`patchSkillRow` / `restoreSkillRow`：skill 块的行按 gutter 包裹，拆出来的行只在渲染期间存活。"
    calls = [ref.component("proto").operation("install_patch")]
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("special_rows"), "order_skill_block") {
    title = "skill 块排序补丁"
    statement = "把追加到 user 消息之后的 skill 调用块排到正确位置：识别 skill 调用节点与 user 消息节点，重排后再渲染。"
    description = "`createSkillOrderPatch` 的 `reorderAppendedSkillBlock`：`isSkillInvocationNode` / `isUserMessageNode` 判别，`SkillOrderPatch` 是可恢复的补丁句柄。"
    calls = [ref.component("proto").operation("install_patch")]
}

ael.Operation(ref.component("markdown"), "paint_assistant_text") {
    title = "assistantWhiteText"
    statement = "assistant 消息的正文改成 CC 的白字样式，只改渲染，不改消息。"
    description = "`assistantWhiteText(markdown)` 保留 Markdown 结构，只替换文字颜色；镜像入口也复用。"
    effects = []
}

ael.Operation(ref.component("markdown"), "user_message_bar") {
    title = "userMessageBar"
    statement = "user 消息渲染成带灰色色条的一行，只改渲染，不改消息。"
    description = "`userMessageBar`：色条颜色取 token；镜像入口也复用。"
    effects = []
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("tool_rows"), "dot") {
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
            via = [ref.component("tool_rows").operation("render_call")]
            condition = "pi 开始执行这次工具调用"
        }
        ael.Transition {
            from = "running"
            to = "success"
            via = [ref.component("tool_rows").operation("render_result")]
            condition = "tool_result 到达且 isError 为假"
        }
        ael.Transition {
            from = "running"
            to = "error"
            via = [ref.component("tool_rows").operation("render_result")]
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
        ael.Step(ref.component("tool_rows").operation("create_resolver")) {
            action = "pi 构造 ToolExecutionComponent 时求值 resolver。"
        }
        ael.Step(ref.component("tool_rows").operation("decide_takeover")) {
            action = "按 tool-row 开关、channel phase、内建 / MCP / typed 与强制模式决定 cc 或 orig。"
        }
        ael.Step(ref.component("tool_rows").operation("render_call")) {
            action = "渲染工具名与参数摘要，圆点进入 running。"
        }
        ael.Step(ref.component("tool_rows")) {
            action = "pi 执行工具；本包不参与，也不改它的 execute 与发给模型的内容。"
        }
        ael.Step(ref.component("tool_rows").operation("normalize_text")) {
            action = "拼接结果文本并把 CRLF 归一为 LF。"
        }
        ael.Step(ref.component("tool_rows").operation("render_result")) {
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
        ref.invariant("render_only_display")
    ]
    satisfies = [
        ref.requirement("cc_look_without_behaviour_change")
        ref.requirement("transcript_stays_compact")
    ]
}
