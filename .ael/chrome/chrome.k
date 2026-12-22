import ael
import ael.ref

# ---------------------------------------------------------------------------
# 编辑器（editor）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("editor"), "restyle_cursor") {
    title = "restyleEditorCursor"
    statement = "把 pi 编辑器渲染出的光标行改用主题 accent 的 ANSI 序列重画；主题 fg 不是 truecolor 时退回反色。"
    description = "`claude-tui-editor.ts`：`cursorOpenFromFgAnsi` 从主题 fg 序列派生光标 opening，`setEditorAccentOpen` 在每帧从当前 ctx 的 theme 取；fg 序列不是 `38;` 形式时用 `\\x1b[7m` 反色块。"
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("editor"), "apply_borders") {
    title = "applyRoundedEditorBorders"
    statement = "把编辑器上下边框改成圆角：识别边框行（`isEditorBorderLine` / `findBottomBorderIndex`），用 `roundedBorderLine` 重画并 padRight 补齐。"
    description = "假光标标记 `\\x1b_pi:fc\\x07 … \\x1b_pi:/fc\\x07` 包住 pi 自己的光标，渲染时 `restyleEditorCursor` 把它换成可见光标；`stripAnsi` 剥离时记得 APC 序列。"
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("editor"), "handle_input") {
    title = "CodexStyleEditor.handleInput"
    statement = "输入原样交给 pi 自己的编辑器处理，本包不拦截键；shift+tab 等按键的显示由 pi 决定。"
    description = "`CodexStyleEditor` 包住 pi 的编辑器组件：`handleInput` 与 `handleMouse` 透传，`render` 只在输出行上做光标与边框的重画；`release` 恢复。"
    effects = ["blocking"]
    preserves = [ref.invariant("render_only_display")]
}

# ---------------------------------------------------------------------------
# 启动头（header）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("header"), "render_header") {
    title = "PiStartupHeader.render"
    statement = "按宽度居中排版模型、effort、cwd 与 tips：布局按宽度缓存，任一输入变化即 `invalidate`；tips 从 pi 的斜杠命令里挑。"
    description = "`pi-startup-header.ts`：`headerColumnWidths` 定列宽，`center` 居中；`pickSlashCommandTips` 只选以 `/` 开头的命令名，`collectPiCommandNames` 从 ctx 收集；cwd 经 formatCwd 缩写。"
    calls = [ref.component("tokens").operation("format_cwd")]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("header"), "pick_tips") {
    title = "pickSlashCommandTips"
    statement = "从 pi 当前注册的命令名里选出以 `/` 开头的提示，排除镜像里不可用的命令。"
    description = "`collectPiCommandNames` 在每帧从当前 ctx 读；命令集随扩展加载变化，所以不缓存到下一帧。"
    effects = []
}

# ---------------------------------------------------------------------------
# 通知中心（notices）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("notices"), "record_notice") {
    title = "记录一条 notice"
    statement = "notice tap 把宿主的 notify 交来：compact 与 quiet 模式把被折叠或改写的记录标为未读（viewed 为假），off 模式直接标为已读；相同文案在窗口内合并计数。"
    description = "`createNoticeCenter`：`records.push({ level, message, at, count, altered, viewed })`；`altered` 表示显示被截断或改写，`viewed` 驱动未读计数与 chip。"
    calls = [ref.component("proto").operation("tap_notice")]
    writes = [ref.component("notices").state("notice_record")]
    effects = ["io"]
    preserves = [ref.invariant("notices_only_info_level")]
}

ael.Operation(ref.component("notices"), "render_notice_chip") {
    title = "noticeChip"
    statement = "未读的错误与警告数画成一枚 chip（宽屏带最新一条的首行）；零未读时不画。"
    description = "`noticeChip(theme, width)`：`firstNonEmptyLine` 取最新一条的首行，`visibleWidth` 超宽则退回只画计数；chip 由 /claude-tui 菜单与 footer 布局放置。"
    reads = [ref.component("notices").state("notice_record")]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("notices"), "open_viewer") {
    title = "/notice：打开全文查看器"
    statement = "`/notice` 把所有被改写过的记录标为已读，并以通知条展示全文快照（`buildNoticeSnapshot` / `noticeEntryRows`）。"
    description = "`NoticeExpansionTracker` 记录展开状态；查看器里的文本经 `compactNotice` 压缩后按 `extractActionPointer` 提取动作指针（如 `/mcp`）。"
    reads = [ref.component("notices").state("notice_record")]
    writes = [ref.component("notices").state("notice_record")]
    effects = ["io"]
}

ael.Operation(ref.component("notices"), "dump_fatal_exit") {
    title = "installFatalExitDump"
    statement = "进程以非零码退出时，把尚未完整展示过的 notice 以 `[claude-tui]` 前缀写到 stderr——这是「永不回退 stdio」的唯一豁免。"
    description = "`installFatalExitDump` 挂在 `process.once(\"exit\")`（或注入的 on），回调里再抛也不传出去；槽位用 `Symbol.for(\"pi-claude-code-tui/notices-exit-dump\")` 防止重复安装。"
    reads = [ref.component("notices").state("notice_record")]
    effects = ["io"]
    preserves = [ref.invariant("notices_only_info_level")]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("notices"), "notice_record") {
    title = "NoticeRecord 的已读状态"
    statement = "一条记录从 queued 进入未读或直接已读：显示被改写（altered）的记录才算未读，/notice 打开查看器后全部置为已读。"
    description = "`NoticeRecord.viewed` 与 `altered`：`unread()` 只数 `altered && !viewed`；相同文案在窗口内合并时 `count` 加一并重新置为未读。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["queued", "unread", "viewed"]
    transitions = [
        ael.Transition {
            from = "queued"
            to = "unread"
            via = [ref.component("notices").operation("record_notice")]
            condition = "compact / quiet 模式下显示被折叠或改写"
        }
        ael.Transition {
            from = "queued"
            to = "viewed"
            via = [ref.component("notices").operation("record_notice")]
            condition = "off 模式，或显示未被改写"
        }
        ael.Transition {
            from = "unread"
            to = "viewed"
            via = [ref.component("notices").operation("open_viewer")]
            condition = "/notice 打开全文查看器"
        }
    ]
}

# ---------------------------------------------------------------------------
# 流程
# ---------------------------------------------------------------------------

ael.Flow("notice_pipeline") {
    title = "notice_pipeline：从 notify 到通知条"
    statement = "pi 的每条 notify 经 notice tap 进入 notice center：按 notice_mode 决定是否折叠，折叠过的记录成为未读并驱动 chip；/notice 打开查看器后全部置为已读。"
    mode = "pipeline"
    trigger = "pi 的 notify（宿主或其他扩展发出）"
    watches = [ref.component("notices").state("notice_record")]
    description = "本包内部反馈只走 info 级 notify；tap 只改传给宿主的显示字符串，original 的调用必须是最后一步。进程非零退出时尚未展示的 notice 由 fatal exit dump 写到 stderr，是唯一豁免。"
    steps = [
        ael.Step(ref.component("proto").operation("tap_notice")) {
            action = "在 pi 的 notify 原型上 tap：只改显示字符串，original 最后调用。"
        }
        ael.Step(ref.component("notices").operation("record_notice")) {
            action = "按 notice_mode 折叠或放行；被改写的记录标为未读。"
            on_error = ref.component("diag").operation("warn")
        }
        ael.Step(ref.component("notices").operation("render_notice_chip")) {
            action = "未读的错误与警告数画成 chip，宽屏带最新一条的首行。"
        }
        ael.Step(ref.component("lifecycle").operation("request_render")) {
            action = "请求 pi 重绘，chip 出现在 footer 上方。"
        }
        ael.Step(ref.component("notices").operation("open_viewer")) {
            action = "用户 /notice：展示全文快照并全部置为已读。"
        }
    ]
    effects = {
        has = ["io"]
        forbids = ["blocking", "unsafe"]
    }
    preserves = [
        ref.invariant("notices_only_info_level")
        ref.invariant("render_never_throws")
    ]
    satisfies = [ref.requirement("pi_survives_render_faults")]
}
