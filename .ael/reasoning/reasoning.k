import ael
import ael.impl
import ael.ref

# ---------------------------------------------------------------------------
# 度量与需求
# ---------------------------------------------------------------------------

ael.Measure("statusline_run_ms") {
    title = "statusline 脚本运行时长"
    statement = "一次脚本运行从 launch 到 settle 的毫秒数，含 2 s 超时与 750 ms 升级。"
    scope = [
        ref.component("runner").operation("launch")
        ref.flow("statusline_script_run")
    ]
    unit = "ms"
}

ael.Measure("statusline_output_lines") {
    title = "statusline 输出行数"
    statement = "一次脚本运行被采用为 statusline 的 stdout 行数。"
    scope = [
        ref.component("runner").operation("settle")
        ref.invariant("statusline_input_contract")
    ]
    unit = "lines"
}

ael.Measure("statusline_output_bytes") {
    title = "statusline 输出字节"
    statement = "一次脚本运行被读取的 stdout 字节数，超过上限即停止读取。"
    scope = [
        ref.component("runner").operation("settle")
        ref.invariant("statusline_input_contract")
    ]
    unit = "bytes"
}

ael.Measure("result_slot_rows") {
    title = "折叠态 result slot 行数"
    statement = "未展开时一个 result slot 渲染的物理行数。"
    scope = [
        ref.component("tool_rows").operation("render_result")
        ref.requirement("transcript_stays_compact")
    ]
    unit = "lines"
}

ael.Requirement("cc_look_without_behaviour_change") {
    title = "观感复刻 CC，行为不变"
    statement = "tool row、编辑器、启动头、通知与 statusline 复刻 Claude Code 的观感，而工具的执行与模型收到的内容一字不改。"
    description = "这是 AGENTS.md 的红线「纯显示层」：工具行覆盖只换 renderCall / renderResult，执行始终委托给 pi 内置实现。"
}

ael.Requirement("statusline_matches_reference_script") {
    title = "进程内渲染与参考脚本一致"
    statement = "默认的进程内 statusline 渲染器对同一输入与 bash+jq 参考脚本逐字节一致，唯一可见差异是未跟踪文件的计数可能滞后到 10 s。"
    description = "parity 测试矩阵钉死两者输出；README › Status line 写明了那 10 s 的差异。"
}

ael.Requirement("pi_survives_render_faults") {
    title = "渲染故障不拖垮 pi"
    statement = "本包任何渲染回调、事件处理器或定时器回调里的失败都被吞掉并降级，pi 继续运行。"
    description = "pi 捕获不到这些调用栈；一次 uncaught 就是整个 TUI 退出。"
}

ael.Requirement("windows_and_macos_parity") {
    title = "Windows 与 macOS 都能跑"
    statement = "同一份代码在 Windows Terminal 与 macOS 终端上都能启动、渲染 statusline、画 tool row，不依赖 PATH 上有 bash 或 jq。"
    description = "Windows 上 PATH 里裸的 `bash` 常是 WSL 启动器存根；默认路径不得 spawn，脚本路径用 pi 解析的 shell；CRLF 在源头归一。"
}

ael.Requirement("transcript_stays_compact") {
    title = "对话保持紧凑"
    statement = "工具结果默认折叠成至多三行（`MAX_RESULT_ROWS = 3`，以 result_slot_rows 度量）加一行折叠提示，长路径只留文件名，通知折叠成一行 chip，屏幕上留给对话。"
}

ael.Requirement("statusline_shows_latest_usage") {
    title = "statusline 反映最新用量"
    statement = "每个用量点、模型切换、终端 resize 与配置变更之后，statusline 在下一帧前反映最新状态。"
    description = "合并同一 tick 的触发；宿主读不出来时跳过本次，下一帧再试。"
}

# ---------------------------------------------------------------------------
# 约束
# ---------------------------------------------------------------------------

ael.Constraint("pi_extension_api_is_versioned") {
    title = "pi 扩展接口带版本"
    statement = "只用 pi 与 pi-tui 的公开导出；pi 未导出的形状写 `Like` 镜像接口并加版本门控，升级前先比对 dist 导出。"
    category = "compatibility"
    scope = [
        ref.component("proto")
        ref.component("host_state")
        ref.component("lifecycle")
        ref.decision("render_only_never_execute")
    ]
    description = "参考 `lib/core-bus.ts` 的 `CoreSnapshotLike` 与 `lib/host-status.ts` 的 `PmCapabilityLike`；pi 升级审计配方见知识库 pi-bump-audit-recipe。"
}

ael.Constraint("windows_has_no_bare_bash") {
    title = "Windows 没有可依赖的裸 bash"
    statement = "PATH 上的 `bash` 可能是 WSL 启动器存根，Windows 的 HOME 可能未设或是 Git Bash 的 POSIX 路径；代码里不写死 `bash`、不信 HOME。"
    category = "platform"
    scope = [
        ref.component("runner").operation("launch")
        ref.component("tokens").operation("format_cwd")
        ref.decision("statusline_runs_in_pi_resolved_shell")
    ]
}

ael.Constraint("render_path_is_sync_and_cheap") {
    title = "渲染热路径同步且便宜"
    statement = "渲染回调里不 spawn、不全量重扫，只读缓存：用量靠 UsageTracker，宿主状态每帧读一次，git 段至多每 10 s 一次。"
    category = "resource"
    scope = [
        ref.component("lifecycle").operation("collect_frame")
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("tool_rows").operation("render_call")
        ref.component("status_row").operation("compose_rows")
        ref.component("git_segment").operation("count_dirty_status")
    ]
}

ael.Constraint("crlf_tool_output") {
    title = "工具输出可能以 CRLF 结行"
    statement = "Windows 程序（Python、PowerShell、cmd）的 stdout 以 CRLF 结行，`git status` 的输出也可能带 `\\r`；渲染前必须归一。"
    category = "compatibility"
    scope = [
        ref.component("tool_rows").operation("normalize_text")
        ref.component("tool_rows").operation("render_call")
        ref.component("git_segment").operation("count_dirty_status")
        ref.decision("crlf_normalized_at_the_source")
    ]
}

ael.Constraint("console_free_runtime") {
    title = "运行时无 console 输出"
    statement = "扩展运行时不写 console：pi 在两帧之间把光标停在编辑器内，stderr 上的一行会打进输入框；诊断只进文件日志。"
    category = "policy"
    scope = [
        ref.component("diag")
        ref.component("lifecycle")
        ref.component("notices").operation("dump_fatal_exit")
    ]
    description = "唯一的豁免是进程非零退出时的 fatal exit dump，原因写在 docs/ARCHITECTURE.md §8。"
}

ael.Constraint("statusline_script_deadline") {
    title = "statusline 脚本的时限与上限"
    statement = "一次脚本运行至多 2 s（statusline_run_ms），输出至多 4 行（statusline_output_lines）、64 KiB（statusline_output_bytes），250 ms 内的请求合并为一次。"
    category = "resource"
    scope = [
        ref.component("runner").operation("launch")
        ref.component("runner").operation("settle")
        ref.component("runner").operation("request")
    ]
}

# ---------------------------------------------------------------------------
# 不变量（零 pin：每条都声明未验证的缺口，不绑定锚点）
# ---------------------------------------------------------------------------

ael.Invariant("rows_fit_the_width") {
    title = "每行可见宽度不超过终端宽度"
    statement = "本包渲染的每一行，其可见宽度都不超过它拿到的终端宽度，截断处使用 pi-tui 自己的省略标记。"
    category = "consistency"
    scope = [
        ref.component("status_row").operation("compose_rows")
        ref.component("status_row").operation("render_footer_rows")
        ref.component("tool_rows").operation("render_result")
        ref.component("renderer").operation("render_inprocess")
        ref.component("header").operation("render_header")
        ref.component("editor").operation("restyle_cursor")
        ref.flow("tool_row_render")
    ]
    description = "宽度一律用 `visibleWidth` / `truncateToWidth`：pi-tui 主屏会对更宽的行抛 `Rendered line N exceeds terminal width` 并停止 TUI，所以一个超宽行就是整屏停摆。自写 ANSI 剥离时必须处理 APC 序列。"
    assumes = [ref.assumption("pi_tui_width_is_the_measure")]
}
impl.Bind(ref.invariant("rows_fit_the_width")) {
    unverified = [{ reason = "`test/cc-status-line.oracle.ts` 的 rows-fit law 与 `test/status-frame.oracle.ts` 钉住了 status row 与 footer；editor、header 与 tool row 的行宽只有 golden 测试覆盖，此处不绑定锚点。" }]
}

ael.Invariant("render_never_throws") {
    title = "渲染路径不抛出"
    statement = "渲染回调、事件处理器与定时器回调中的任何失败都被吞掉并降级，绝不抛回 pi。"
    category = "safety"
    scope = [
        ref.component("lifecycle").operation("enable")
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("lifecycle").operation("on_bus_snapshot")
        ref.component("lifecycle").operation("collect_frame")
        ref.component("tool_rows").operation("render_call")
        ref.component("tool_rows").operation("render_result")
        ref.component("runner").operation("launch")
        ref.component("dock").operation("read_dock")
        ref.component("host_state").operation("read_host")
        ref.flow("session_enable")
        ref.flow("statusline_refresh")
        ref.flow("notice_pipeline")
    ]
    description = "渲染回调运行在 pi 捕获不到的调用栈里；`setImmediate` 中的一次 statusline 刷新抛出就是 uncaught，pi 会直接退出。因此宿主读取失败写 diag 并跳过，setup 失败回滚，`launch` 的 shell 解析失败按 spawn 失败 settle，写 stdin 的异步 `EPIPE` / `ERR_STREAM_DESTROYED`（脚本提前退出关掉管道）由 stdin 的 error 监听静默收口、其他 stdin 错误进 diag.warn。"
}
impl.Bind(ref.invariant("render_never_throws")) {
    unverified = [{ reason = "`test/cc-status-line.oracle.ts` 的 no-throw law、`test/session-rows.oracle.ts` 的 error 观察与 `test/session-lifecycle.oracle.ts` 的故障注入覆盖了 status row、刷新链与 setup 回滚；dock、notice tap 与 mirror 路径只有单测，此处不绑定锚点。" }]
}

ael.Invariant("statusline_input_contract") {
    title = "statusline stdin / stdout 契约"
    statement = "喂给脚本的 stdin 永远是 UTF-8 编码的 CC 形状 JSON；stdout 只取前四行与 64 KiB；stderr 丢弃。"
    category = "consistency"
    scope = [
        ref.component("runner").operation("build_input")
        ref.component("runner").operation("launch")
        ref.component("runner").operation("settle")
        ref.component("inprocess").operation("request")
        ref.interface("statusline_stdio_protocol")
    ]
    description = "字段名沿用 CC 参考脚本读取的名字，多出的 `pi.cost_usd`、`pi.effort`、`pi.provider` 由 jq 的 `//` 回退兜底；进程内渲染器与参考脚本对同一输入逐字节一致，由 parity 测试钉死。上限以 statusline_output_lines（≤ 4）与 statusline_output_bytes（≤ 65536）度量。"
}
impl.Bind(ref.invariant("statusline_input_contract")) {
    unverified = [{ reason = "`test/statusline-protocol.oracle.ts` 的 statusline-json 与 runner-defaults law 钉住了 JSON 文档与运行默认值；真实脚本只在 macOS 上跑过 parity，Windows 的 git-bash 传输未经 oracle 覆盖。" }]
}

ael.Invariant("prefs_replaced_atomically") {
    title = "claude-tui.json 原子替换"
    statement = "`claude-tui.json` 经本进程独有的临时文件 rename 替换，且读改写全程持有同目录的锁文件；坏输入与带 BOM 的文件都回退默认值，写入失败静默放弃。"
    category = "consistency"
    scope = [
        ref.component("settings")
        ref.interface("claude_tui_prefs")
    ]
    description = "多个 pi 进程共享同一份偏好文件：rename 只保证读者看到完整文档，不保证合并，所以 `withPrefsLock` 以 `wx` 原子创建 `claude-tui.json.lock` 串行化读改写；等待者 5–25 ms 退避，2 s 拿不到就无锁照写；崩溃持有者的锁按年龄（> 10 s）rename 走再删（同一文件只有一个等待者能 rename）；`finally` 释放。Windows 上目标被占用时的 EPERM 被吞掉，本次不保存但不崩。"
}
impl.Bind(ref.invariant("prefs_replaced_atomically")) {
    unverified = [{ reason = "`test/prefs-concurrency.test.ts` 在 macOS 上实测 6 个进程 360 次写全部键存活、3194 次并发读无半截、无残留；陈旧锁回收、2 s 超时后无锁写入与 finally 释放只有 `test/prefs.test.ts` 注入时钟的单测；Windows 的 EPERM 路径与真实崩溃留下的锁未经实测，此处不绑定锚点。" }]
}

ael.Invariant("timers_never_hold_the_loop") {
    title = "定时器全部 unref"
    statement = "statusline 的 debounce、timeout、升级定时器，footer 的重排定时器，握手的超时定时器与 git 文件的 watch 都不拖住事件循环，一个待处理的刷新不会让 pi 无法退出。"
    category = "liveness"
    scope = [
        ref.component("runner").operation("request")
        ref.component("runner").operation("launch")
        ref.component("runner").operation("settle")
        ref.component("runner").operation("dispose")
        ref.component("lifecycle").operation("requeue_status_widget")
        ref.component("presentation").operation("probe")
        ref.component("git_segment").operation("watch_git_files")
    ]
    description = "`RunnerScheduler` 的句柄与 `setTimeout` 的返回值都调用 `unref?.()`，`fs.watchFile` 用 `persistent: false`；lint 规则 `timers-unrefd` 兜底，oracle 用 `process.getActiveResourcesInfo` 统计仍 ref 着的 Timeout。"
}
impl.Bind(ref.invariant("timers_never_hold_the_loop")) {
    unverified = [{ reason = "`test/statusline-protocol.oracle.ts` 的 runner-timers law 用 getActiveResourcesInfo 钉住了 runner；footer 重排、握手超时与 git watch 只有单测，此处不绑定锚点。" }]
}

ael.Invariant("disabled_session_touches_no_slot") {
    title = "禁用态不写 ui slot"
    statement = "会话禁用后，事件处理器与排队中的定时器回调一律早退，不向任何 ui slot 写入。"
    category = "consistency"
    scope = [
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("lifecycle").operation("switch_footer_mode")
        ref.component("lifecycle").operation("requeue_status_widget")
        ref.component("lifecycle").operation("on_bus_snapshot")
        ref.component("lifecycle").state("lifecycle")
    ]
    description = "`enabled` 在 release 开始时就置假，`sessionGeneration` 随 release 递增：footer 重排定时器回调要同时满足仍启用、世代未变、非原生 footer 且 `ui` 仍在，才会写 slot。"
}
impl.Bind(ref.invariant("disabled_session_touches_no_slot")) {
    unverified = [{ reason = "`test/session-lifecycle.oracle.ts` 的 footer-mode law 钉住了 footer 路径，`test/session-rows.oracle.ts` 钉住了刷新路径；gap check 里若干 `!this.enabled` 守卫被判为等价（另一处守卫给出同样结果），此处不绑定锚点。" }]
}

ael.Invariant("host_reads_fail_open") {
    title = "宿主读取 fail-open"
    statement = "读 core bus、宿主状态或 presence 时任何缺失、畸形或抛出都退化为空值或跳过本次，绝不把异常传回 pi。"
    category = "consistency"
    scope = [
        ref.component("host_state").operation("read_host")
        ref.component("host_state").operation("read_pm_status")
        ref.component("bus").operation("read_core_usage")
        ref.component("bus").operation("retry")
        ref.component("lifecycle").operation("on_bus_snapshot")
        ref.component("lifecycle").operation("collect_frame")
        ref.component("bus").state("core_snapshot")
        ref.interface("capability_bus_v2")
    ]
    description = "每层读取都包在 try 里；`readPmStatus` 按 tier 回退，legacy 键只在无 typed 来源时读；core 的 bg-shell registry 缺席或畸形时 fail-open 到零任务。这是 oracle 先红出来的真 bug 的修复面。"
}
impl.Bind(ref.invariant("host_reads_fail_open")) {
    unverified = [{ reason = "`test/session-rows.oracle.ts` 的 host-unreadable 历史与 `test/host-status.test.ts` 的 tier 回退覆盖了主要路径；core 缺席时的 bg-shell 探针只有单测，此处不绑定锚点。" }]
}

ael.Invariant("render_only_display") {
    title = "纯显示层"
    statement = "本包只替换 tool row 的 renderCall / renderResult、pi 的显示 slot 与消息组件的 render，不改任何工具的 execute，也不改任何发给模型的内容。"
    category = "consistency"
    scope = [
        ref.component("tool_rows").operation("decide_takeover")
        ref.component("tool_rows").operation("render_call")
        ref.component("tool_rows").operation("render_result")
        ref.component("proto").operation("install_patch")
        ref.component("editor").operation("handle_input")
        ref.component("markdown").operation("paint_assistant_text")
        ref.component("markdown").operation("user_message_bar")
        ref.flow("tool_row_render")
    ]
    description = "让路必须原样返回 `next()`；补丁只换 render；镜像里的输入只放行 steer 与 /stop，其余斜杠命令拒绝而不是改写。"
}
impl.Bind(ref.invariant("render_only_display")) {
    unverified = [{ reason = "这是 AGENTS.md 的红线，靠评审与 `test/cc-rows.golden.test.ts` 的让路用例守住，没有能绑定符号的自动化 law。" }]
}

ael.Invariant("notices_only_info_level") {
    title = "内部反馈只走 info 级 notify"
    statement = "本包自己发出的 notify 只用 info 级；notice tap 只改显示字符串，不吞通知、不改级别。"
    category = "consistency"
    scope = [
        ref.component("proto").operation("tap_notice")
        ref.component("notices").operation("record_notice")
        ref.component("notices").operation("dump_fatal_exit")
    ]
    description = "warning / error 级别留给宿主与其他扩展；唯一的豁免是进程非零退出时的 fatal exit dump。"
}
impl.Bind(ref.invariant("notices_only_info_level")) {
    unverified = [{ reason = "`test/cc-notices.test.ts` 覆盖了 tap 与记录，但「本包只发 info 级」是对全部调用点的盘点结论，没有自动化守卫。" }]
}

# ---------------------------------------------------------------------------
# 决策
# ---------------------------------------------------------------------------

ael.Decision("render_only_never_execute") {
    title = "纯显示层（display-only）红线"
    statement = "本包只替换 tool row 的 `renderCall` / `renderResult` 与 pi 的显示 slot，不改任何工具的 `execute`，也不改任何发给模型的内容。"
    rationale = "tool-row 覆盖一旦触及执行路径或消息内容，就会改变模型看到的世界与工具的副作用；这是「观感复刻」变成「行为分叉」的唯一入口。"
    description = "tool row 走官方的 `pi.registerToolRenderer`，让路时原样返回 `next()`；prototype 补丁幂等且只替换渲染；本包内部反馈只走 info 级 `notify`，唯一的豁免及其原因记录在 docs/ARCHITECTURE.md §8。"
    governs = [
        ref.component("tool_rows")
        ref.component("special_rows")
        ref.component("proto")
        ref.component("editor")
        ref.component("markdown")
        ref.flow("tool_row_render")
        ref.invariant("render_only_display")
    ]
    rejected_alternatives = {
        "wrap_tool_execute": "包住工具的 execute 就能在结果到达前改写它，但那已经是另一个工具，而且会把渲染层的异常带进执行路径。",
        "edit_messages_for_display": "为显示效果改消息内容，会同时改掉模型下一轮看到的上下文。"
    }
}

ael.Decision("statusline_runs_in_pi_resolved_shell") {
    title = "statusline 命令在 pi 解析的 shell 中运行"
    statement = "外部 statusline 命令在 pi 为自己的 shell 工具解析出的 shell 里运行（用户的 `shellPath` 优先，否则平台默认的 bash）；代码里不写死 `bash`。"
    rationale = "Windows 上 PATH 里裸的 `bash` 常是 WSL 启动器存根：写死 `bash -c` 会把命令送进 WSL，`pwsh` 解析不到，exit 127 三次后常驻错误行且永不自愈。"
    description = "`StatuslineRunner.spawnCall` 调用 pi 导出的 `getShellConfig(shellPath)`：Windows 上避开 `WindowsApps`；Git Bash 通过 `PI_BASH_COMMAND` 环境变量接收命令（Cygwin 会截断长参数）；pi 以 stdin 传命令的 WSL 路径改走 `-c`，因为 stdin 永远是脚本的 JSON。解析不到 shell 按 spawn 失败处理，不抛出。"
    governs = [
        ref.component("runner").operation("launch")
        ref.flow("statusline_script_run")
        ref.constraint("windows_has_no_bare_bash")
    ]
    rejected_alternatives = {
        "hardcoded_bash_c": "上一版写死 `spawn(\"bash\", [\"-c\", …])`，在只有 WSL 存根的 Windows 上每次都以 exit 127 失败。",
        "spawn_pwsh_directly": "直接 spawn 可执行文件、不经 shell，就跑不了含管道与重定向的命令串，也放弃了 `~/.claude/statusline-command.sh` 的零改动复用。"
    }
}

ael.Decision("crlf_normalized_at_the_source") {
    title = "CRLF 在 textOfResult 源头归一"
    statement = "工具输出的 CRLF 只在 `textOfResult` 一处归一为 LF；所有行数统计、截断、折叠与 obs_recall 视图都从它取文本。"
    rationale = "Windows 程序（Python、PowerShell、cmd）的输出以 CRLF 结行，行尾一个 `\\r` 就会让终端从第 0 列覆盖整行；分四个渲染函数各剥一次既容易漏又重复。"
    description = "`cc-rows.ts` 的 `textOfResult` 在拼接 text 块后 `replace(/\\r\\n/g, \"\\n\")`；命令串另由 `collapseCommand` 剥掉首行 `\\r`；`git status` 输出的 CRLF 由 `countDirty` 按 `\\r?\\n` 切分。"
    governs = [
        ref.component("tool_rows").operation("normalize_text")
        ref.component("tool_rows").operation("render_call")
        ref.component("git_segment").operation("count_dirty_status")
        ref.constraint("crlf_tool_output")
    ]
    rejected_alternatives = {
        "strip_per_renderer": "在 `ccResult`、`linesBetween`、`trimmedEndIndex`、obs 视图里各剥一次 `\\r`，四处任一处漏掉就串行。",
        "leave_it_to_pi_tui": "pi-tui 不改写行内容，`\\r` 会原样送到终端。"
    }
}

ael.Decision("host_read_failures_degrade") {
    title = "宿主读取失败即降级"
    statement = "刷新 statusline、收到 core bus 快照或每帧读宿主状态时读不出来，就跳过这一次并写一条 diag，不把异常抛回 pi。"
    rationale = "`ctx` 与 `ctx.ui.theme` 会随 session 切换或 `/reload` 失效；`setImmediate` 中的刷新抛出是 uncaught，pi 会直接退出——这是 oracle 先红出来的真 bug。"
    description = "`refreshStatusline`、`onBusSnapshot` 与 `readHostState` 都包在 try 里，失败时写 `[claude-tui] statusline refresh skipped: …`；下一帧从当前 ctx 重新读取，不长期持有闭包。"
    governs = [
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("lifecycle").operation("on_bus_snapshot")
        ref.component("host_state").operation("read_host")
        ref.component("bus").operation("read_core_usage")
        ref.invariant("host_reads_fail_open")
    ]
    rejected_alternatives = {
        "let_pi_catch_it": "pi 捕获不到这些调用栈，异常只会变成 uncaught。",
        "cache_the_ctx": "把 ctx 存成闭包能省一次读取，但 `/reload` 之后画出来的全是失效的 slot。"
    }
}

ael.Decision("inprocess_statusline_by_default") {
    title = "默认走进程内 statusline 渲染器"
    statement = "没有自定义命令时，statusline 由进程内的纯渲染器产出，不 spawn bash+jq；`forceScript` 才走参考脚本。两条路径对同一输入逐字节一致。"
    rationale = "每次刷新一个子进程既慢，又在 Windows 上依赖 jq；纯函数渲染能被 oracle 与 golden 测试直接钉死，parity 测试保证脚本路径不漂移。"
    description = "`InProcessStatusline` 调用 `renderDefaultStatusline`；git 段读 `.git/HEAD` 并用 `fs.watchFile` 监听变化，dirty count 至多每 10 s 运行一次 `git status --porcelain`。"
    governs = [
        ref.component("renderer").operation("render_inprocess")
        ref.component("runner").operation("build_input")
        ref.component("settings").config("statusline_source")
        ref.flow("statusline_inprocess_render")
    ]
    rejected_alternatives = {
        "always_spawn_the_script": "每次刷新都要 bash、jq 与最多五个 git 子进程，Windows 上没有 jq 就空白。",
        "drop_the_script_path": "用户 `~/.claude/statusline-command.sh` 的零改动复用与 parity 基准都依赖脚本路径保留。"
    }
}

ael.Decision("cwd_shortens_only_at_a_boundary") {
    title = "formatCwd 只在路径边界处缩写家目录"
    statement = "`formatCwd` 只在 cwd 等于家目录、或家目录后紧跟分隔符时才缩写为 `~`；Windows 路径大小写不敏感、正反斜杠互认；Git Bash 的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`。"
    rationale = "朴素前缀匹配会把 `/Users/gd32/proj` 写成 `~32/proj`；Windows 没设 HOME，或 Git Bash 导出 POSIX HOME 时，启动头与 statusline 会显示整条 `C:\\Users\\…`。"
    description = "`format.ts`：比较前先去掉家目录尾部的分隔符（根目录除外），Windows 路径两侧都把 `\\` 归一为 `/` 再比较，切片仍切原 cwd；家目录为空串时不缩写任何路径。"
    governs = [
        ref.component("tokens").operation("format_cwd")
        ref.component("header").operation("render_header")
        ref.component("renderer").operation("render_inprocess")
        ref.constraint("windows_has_no_bare_bash")
    ]
    rejected_alternatives = {
        "plain_prefix_match": "`cwd.startsWith(home)` 会把名字以家目录开头的兄弟目录当成子目录。",
        "trust_home_only": "Windows 没有 HOME，Git Bash 的 HOME 又是 POSIX 路径，两者都对不上 Node 的 cwd。"
    }
}

ael.Decision("subscriptions_go_through_core_bus") {
    title = "订阅统一走 core bus 客户端"
    statement = "与 `pi-claude-code-core` 的全部交互经 `createCoreBusClient`：presence 声明、每帧一次的 retry、三条通道的订阅与快照读取都收在一处，别处不直接碰 globalThis。"
    rationale = "两个包的加载顺序不可假设，core 可能晚于本包加载、也可能在 `/reload` 后换实例；分散的探测点各写一套重试会让 presence 键悬空或重复消费通知。"
    description = "`activate` 找不到快照就静默，`retry` 在每次渲染前补上；attach 时先读一次快照（onChange 不回放当前状态），handoff 用同一 bus 的 presence 最大 notification id 避免重复消费；`close` 只撤回自己的 presence。"
    governs = [
        ref.component("bus")
        ref.component("host_state")
        ref.component("lifecycle").operation("collect_frame")
        ref.component("bus").state("core_snapshot")
    ]
    rejected_alternatives = {
        "probe_globalThis_at_each_site": "host-status、footer 与通知各自探测 globalThis，重试与 presence 逻辑会复制五份，`/reload` 后留下悬空的 presence 键。",
        "require_core_loaded_first": "pi 不保证扩展加载顺序，要求 core 先加载会在只有本包的机器上永远不显示。"
    }
}

ael.Decision("ctx_is_read_per_frame") {
    title = "ctx 与 theme 每帧从当前 ctx 取"
    statement = "`ctx`、`ctx.ui.theme` 与 `getSettings()` 不存成闭包长期使用：每个渲染回调与每次 enable、命令处理都从当时的 ctx 重新读取，或传 getter 惰性读取。"
    rationale = "ctx 会随 session 切换或 `/reload` 失效，缓存的 ctx 会让重载后画出来的全是失效 slot，而 `getSettings().shellPath` 也会跟着过期。"
    description = "`ReplicaSession` 在 `enable(ctx)` 与 `/claude-statusline(ctx)` 时各读一次 settings；`cacheAccentAnsi` 只缓存从当前 theme 派生的 ANSI 序列，theme 对象本身不持有；oracle 以「patched / real / bare」三种 theme 读取路径钉住。"
    governs = [
        ref.component("lifecycle").operation("enable")
        ref.component("lifecycle").operation("collect_frame")
        ref.component("editor").operation("restyle_cursor")
        ref.component("header").operation("pick_tips")
    ]
    rejected_alternatives = {
        "cache_ctx_at_enable": "`/reload` 后旧 ctx 的 ui 槽已失效，往里写会静默丢帧或抛出。",
        "global_theme_singleton": "主题随 `/settings` 切换，单例会在切换后继续用旧配色。"
    }
}

# ---------------------------------------------------------------------------
# 假设
# ---------------------------------------------------------------------------

ael.Assumption("pi_tui_width_is_the_measure") {
    title = "宽度以 pi-tui 为准"
    statement = "pi-tui 的 `visibleWidth` 与 `truncateToWidth` 就是主屏判宽的那把尺子，主屏会对更宽的行抛错。"
    if_broken = "本包按另一把尺子截断的行会在主屏被判超宽，TUI 停摆；或者本包截早了，行尾出现不该有的省略标记。"
}

ael.Assumption("pi_never_chdirs") {
    title = "pi 从不 chdir"
    statement = "pi 不会调用 `process.chdir()`：会话 cwd（`ui.cwd`）与进程 cwd 是两个目录，脚本与 git 看到的必须是会话目录。"
    if_broken = "statusline 的目录段、git 段与用户脚本里的 `pwd` 全部指向进程启动目录，切换项目也不变。"
}

ael.Assumption("default_path_needs_no_subprocess") {
    title = "默认路径不依赖子进程"
    statement = "不设 `forceScript` 时，statusline、tool row、启动头与 footer 都不 spawn 任何进程，只调用 `git` 读 dirty count。"
    if_broken = "没有 bash、jq 或 git 的机器（Windows 默认环境）上默认 statusline 空白或常驻错误行。"
}

ael.Assumption("jiti_instances_share_globalThis_only") {
    title = "jiti 的模块实例只共享 globalThis"
    statement = "pi 以 jiti `moduleCache: false` 加载扩展，同一个类在本包、core 与 pi 里可能是不同的模块实例，各实例之间只有 globalThis 共享。"
    if_broken = "prototype 补丁按 `instanceof` 判安装标记会漏装或重复包裹；core bus 与 external dock 的 Symbol 键也会读不到对方发布的东西。"
}

# ---------------------------------------------------------------------------
# 取舍
# ---------------------------------------------------------------------------

ael.Tradeoff("inprocess_vs_script_statusline") {
    title = "进程内渲染对比脚本运行"
    statement = "默认不 spawn 而在进程内渲染 statusline，换来刷新便宜与 Windows 可用，代价是与参考脚本的一致性只靠 parity 测试守住，且未跟踪文件的计数可能滞后。"
    rationale = "每次刷新一个 bash+jq 子进程在 Windows 上既慢又依赖 jq；纯函数渲染可被 oracle 直接钉死，但 git 段的 dirty count 走 10 s 节流，不再像脚本那样每次都跑 git。"
    via = [
        ref.component("renderer").operation("render_inprocess")
        ref.component("git_segment").operation("count_dirty_status")
        ref.component("settings").config("statusline_source")
    ]
    sides = [
        ael.TradeoffSide { item = ref.requirement("windows_and_macos_parity"), direction = "improves", explanation = "不需要 bash、jq，也不需要 PATH 上有可用的 shell。" }
        ael.TradeoffSide { item = ref.requirement("statusline_matches_reference_script"), direction = "degrades", explanation = "未跟踪文件的 ±N 计数可能滞后到 10 s，是两条路径唯一可见的差异。" }
        ael.TradeoffSide { item = ref.requirement("pi_survives_render_faults"), direction = "improves", explanation = "没有子进程就没有 spawn 失败、超时与退出码要处理。" }
    ]
    assumes = [ref.assumption("default_path_needs_no_subprocess")]
}

ael.Tradeoff("debounce_vs_freshness") {
    title = "合并刷新对比即时刷新"
    statement = "同一 tick 内的多个触发合并为一次刷新，脚本路径再加 250 ms 防抖，换来便宜，代价是 statusline 比事件晚一到两帧。"
    rationale = "`message_end` 与 `agent_settled` 常在同一 tick 到达，resize 会连发几十次；每次都起子进程会把 2 s 预算耗光。"
    via = [
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("runner").operation("request")
        ref.component("settings").config("statusline_source")
    ]
    sides = [
        ael.TradeoffSide { item = ref.requirement("statusline_shows_latest_usage"), direction = "degrades", explanation = "脚本路径下最新的用量要等 250 ms 防抖加一次运行才上屏。" }
        ael.TradeoffSide { item = ref.constraint("statusline_script_deadline"), direction = "improves", explanation = "合并后每次运行都有完整的 2 s 预算，不会因排队而超时。" }
    ]
}

ael.Tradeoff("fold_results_vs_completeness") {
    title = "折叠结果对比完整输出"
    statement = "result slot 默认折叠到三行，换来对话紧凑，代价是工具输出的细节要先按 ctrl+o 才能看到。"
    rationale = "一次 read 或 bash 的输出动辄上百行，全画会把对话挤出屏幕；折叠提示 `… +N lines (ctrl+o to expand)` 让展开成为用户的显式选择。"
    via = [ref.component("tool_rows").operation("render_result")]
    sides = [
        ael.TradeoffSide { item = ref.requirement("transcript_stays_compact"), direction = "improves", explanation = "每个 result slot 至多三行加一行提示（result_slot_rows ≤ 3）。" }
        ael.TradeoffSide { item = ref.requirement("cc_look_without_behaviour_change"), direction = "degrades", explanation = "折叠态下用户看到的是输出的截断，而不是工具实际返回的全部内容——但展开后逐字节一致。" }
    ]
}

ael.Tradeoff("prototype_patches_vs_official_channel") {
    title = "prototype 补丁对比官方通道"
    statement = "tool row 走官方 `registerToolRenderer`，但 API error、compaction、skill 行与 notice tap 只能靠 pi-tui prototype 补丁，换来观感完整，代价是依赖 pi 未导出的形状。"
    rationale = "pi 只为工具行提供渲染器通道；其余消息组件没有可注册的接缝，不打补丁就只能接受 pi 原生样式。"
    via = [
        ref.component("proto").operation("install_patch")
        ref.component("special_rows").operation("render_api_error_row")
        ref.component("special_rows").operation("render_compaction_row")
        ref.component("special_rows").operation("render_skill_row")
    ]
    sides = [
        ael.TradeoffSide { item = ref.requirement("cc_look_without_behaviour_change"), direction = "improves", explanation = "四种行与通知都以 CC 样式出现，且只换 render。" }
        ael.TradeoffSide { item = ref.constraint("pi_extension_api_is_versioned"), direction = "degrades", explanation = "补丁依赖 pi 未导出的组件形状，pi 升级后可能静默不安装，只能靠版本门控与升级审计发现。" }
    ]
    assumes = [ref.assumption("jiti_instances_share_globalThis_only")]
}

ael.Tradeoff("fail_open_reads_vs_strict") {
    title = "fail-open 读取对比严格失败"
    statement = "宿主与 core bus 读取失败时显示空值或跳过本次刷新，换来 pi 不崩，代价是某一帧可能显示旧的或不完整的 statusline。"
    rationale = "这些读取运行在 pi 捕获不到的调用栈里；严格失败等于让 pi 退出，而一次空白远便宜于一次崩溃。"
    via = [
        ref.component("host_state").operation("read_host")
        ref.component("lifecycle").operation("refresh_statusline")
        ref.component("bus").operation("retry")
    ]
    sides = [
        ael.TradeoffSide { item = ref.requirement("pi_survives_render_faults"), direction = "improves", explanation = "任何读取失败都被吞掉并写 diag，pi 继续运行。" }
        ael.TradeoffSide { item = ref.requirement("statusline_shows_latest_usage"), direction = "degrades", explanation = "被跳过的那一帧继续显示上一次的好行，直到下一次触发。" }
    ]
}
