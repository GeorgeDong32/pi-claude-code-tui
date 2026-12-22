import ael
import ael.impl
import ael.ref

# ---------------------------------------------------------------------------
# 不变量
# ---------------------------------------------------------------------------

ael.Invariant("rows_fit_the_width") {
    title = "行不超宽"
    statement = "本包画出的每一行的可见宽度都不超过它拿到的终端宽度，截断处用 pi-tui 自己的省略标记。"
    category = "consistency"
    scope = [
        ref.component("status").operation("compose_rows")
        ref.component("rows").operation("render_result")
        ref.component("statusline").operation("render_inprocess")
        ref.flow("tool_row_render")
    ]
    description = "宽度一律用 `visibleWidth` / `truncateToWidth`：pi-tui 的主屏会对更宽的行抛 `Rendered line N exceeds terminal width` 并停止 TUI，所以一个宽行就是整屏停摆。自写 ANSI 剥离时记得 APC 序列。"
    assumes = [ref.assumption("pi_tui_width_is_the_measure")]
}

ael.Invariant("render_never_throws") {
    title = "渲染永不抛出"
    statement = "渲染回调、事件处理器和定时器回调里的任何失败都被吞掉并降级，绝不抛回 pi。"
    category = "safety"
    scope = [
        ref.component("session").operation("refresh_statusline")
        ref.component("session").operation("enable")
        ref.component("rows").operation("render_call")
        ref.component("rows").operation("render_result")
        ref.component("statusline").operation("launch")
        ref.flow("session_enable")
    ]
    description = "渲染回调运行在 pi 捕获不到的调用栈里；`setImmediate` 里的一次 statusline 刷新抛出就是 uncaught，pi 会直接退出。所以读宿主失败写 diag 跳过，setup 失败回滚，`launch` 的解析失败当 spawn 失败收敛。"
}
impl.Bind(ref.invariant("render_never_throws")) {
    unverified = [{ reason = "零 pin 试点：`test/cc-status-line.oracle.ts` 的 no-throw law 与 `test/session-rows.oracle.ts` 的 error 观察覆盖了状态行与刷新链，但此处不绑定符号锚点，代码变了不会红。" }]
}

ael.Invariant("statusline_input_contract") {
    title = "statusline 输入契约"
    statement = "喂给脚本的 stdin 永远是 UTF-8 的 CC 形状 JSON，stdout 只取前四行与 64 KiB，stderr 丢弃。"
    category = "consistency"
    scope = [
        ref.component("statusline").operation("build_input")
        ref.component("statusline").operation("launch")
        ref.component("statusline").operation("settle")
    ]
    description = "字段名沿用 CC 参考脚本读的名字，多出的 `pi.cost_usd`、`pi.effort`、`pi.provider` 由 `//` 回退兜底；进程内渲染器与参考脚本对同一输入逐字节一致，由 parity 测试钉死。"
}

ael.Invariant("prefs_replaced_atomically") {
    title = "偏好原子替换"
    statement = "`claude-tui.json` 经本进程独有的临时文件再 rename 替换，坏输入与带 BOM 的文件都回退默认，写不进去就静默放弃。"
    category = "consistency"
    scope = [ref.component("config")]
    description = "多个 pi 进程共享同一份偏好文件：临时文件名带 pid 与序号，`renameSync` 原子覆盖；Windows 上目标被占用时 EPERM 被吞，本次不保存但也不崩。"
}

ael.Invariant("timers_never_hold_the_loop") {
    title = "定时器不拖住事件循环"
    statement = "statusline 的防抖、超时、升级和 footer 的重排定时器全部 unref，一个待处理的刷新不会让 pi 退不出去。"
    category = "liveness"
    scope = [
        ref.component("statusline").operation("request")
        ref.component("statusline").operation("launch")
        ref.component("session").operation("switch_footer_mode")
    ]
    description = "`RunnerScheduler` 的句柄与 `setTimeout` 的返回值都调 `unref?.()`；lint 规则 `timers-unrefd` 兜底，oracle 用 `process.getActiveResourcesInfo` 数 ref 着的 Timeout。"
}

ael.Invariant("disabled_session_touches_no_slot") {
    title = "禁用态不碰槽"
    statement = "会话禁用后，事件处理器与排队的定时器回调一律早退，不向任何 ui 槽写入。"
    category = "consistency"
    scope = [
        ref.component("session").operation("refresh_statusline")
        ref.component("session").operation("switch_footer_mode")
        ref.component("session").state("lifecycle")
    ]
    description = "`enabled` 在释放开始时就置假，`sessionGeneration` 随 release 递增：footer 重排定时器回调要同时满足仍启用、世代未变、非原生 footer 且 `ui` 仍在才动槽。"
}

# ---------------------------------------------------------------------------
# 决策
# ---------------------------------------------------------------------------

ael.Decision("render_only_never_execute") {
    title = "纯显示层红线"
    statement = "本包只替换工具行的 `renderCall` / `renderResult` 与 pi 的显示槽，不改任何工具的 `execute`，也不改任何发给模型的内容。"
    rationale = "工具行覆盖一旦碰到执行路径或消息内容，就会改变模型看到的世界和工具的副作用；这是把「观感复刻」变成「行为分叉」的唯一入口。"
    description = "工具行走官方 `pi.registerToolRenderer`，让路时原样返回 `next()`；原型补丁幂等且只换渲染；通知反馈只用 info 级 `notify`，唯一的豁免及原因写在 docs/ARCHITECTURE.md §8。"
    governs = [
        ref.component("rows")
        ref.component("subagents")
        ref.component("proto")
        ref.component("chrome")
        ref.flow("tool_row_render")
    ]
    rejected_alternatives = {
        "wrap_tool_execute": "包住工具的 execute 就能在结果到达前改写它，但那已经是另一个工具，而且会把渲染层的异常带进执行路径。",
        "edit_messages_for_display": "改消息内容来换取显示效果会同时改掉模型下一轮看到的上下文。"
    }
}

ael.Decision("statusline_runs_in_pi_resolved_shell") {
    title = "statusline 用 pi 解析的 shell"
    statement = "外部 statusline 命令在 pi 为自己的 shell 工具解析的 shell 里运行（用户的 `shellPath` 优先，否则平台的 bash），代码里不写死 `bash`。"
    rationale = "Windows 上 PATH 里裸的 `bash` 常是 WSL 启动器存根：写死 `bash -c` 会把命令送进 WSL，`pwsh` 解析不到，exit 127 三次后常驻错误行且永不自愈。"
    description = "`StatuslineRunner.spawnCall` 调 pi 导出的 `getShellConfig(shellPath)`：Windows 上避开 `WindowsApps`，Git Bash 走 `PI_BASH_COMMAND` 环境变量传命令（Cygwin 截断长参数）；pi 以 stdin 传命令的 WSL 路径改走 `-c`，因为 stdin 永远是脚本的 JSON。解析不到 shell 当 spawn 失败，不抛。"
    governs = [
        ref.component("statusline").operation("launch")
        ref.flow("statusline_script_run")
    ]
    rejected_alternatives = {
        "hardcoded_bash_c": "上一版写死 `spawn(\"bash\", [\"-c\", …])`，在只有 WSL 存根的 Windows 上每次都以 exit 127 失败。",
        "spawn_pwsh_directly": "直接 spawn 可执行文件不经 shell 就跑不了含管道和重定向的命令串，也抛弃了 `~/.claude/statusline-command.sh` 的零改动复用。"
    }
}

ael.Decision("crlf_normalized_at_the_source") {
    title = "CRLF 在源头归一"
    statement = "工具输出的 CRLF 只在 `textOfResult` 一处归一成 LF；所有数行、截断、折叠和 obs_recall 视图都从它取文本。"
    rationale = "Windows 程序（Python、PowerShell、cmd）的输出以 CRLF 结行，行尾一个 `\\r` 就会让终端从第 0 列覆盖整行；分四个渲染函数各剥一次既漏又重复。"
    description = "`cc-rows.ts` 的 `textOfResult` 在拼接 text 块后 `replace(/\\r\\n/g, \"\\n\")`；命令串另走 `collapseCommand` 剥首行 `\\r`；`git status` 输出的 CRLF 由 `countDirty` 按 `\\r?\\n` 切分。"
    governs = [
        ref.component("rows").operation("normalize_text")
        ref.component("rows").operation("render_call")
        ref.component("statusline").operation("render_inprocess")
    ]
    rejected_alternatives = {
        "strip_per_renderer": "在 `ccResult`、`linesBetween`、`trimmedEndIndex`、obs 视图里各剥一次 `\\r`，四个地方任一处漏掉就串行。",
        "leave_it_to_pi_tui": "pi-tui 不改写行内容，`\\r` 会原样送到终端。"
    }
}

ael.Decision("host_read_failures_degrade") {
    title = "读宿主失败就降级"
    statement = "刷新 statusline 或收到 core 快照时读不出宿主状态，就跳过这一次并写一条 diag，不把异常抛回 pi。"
    rationale = "`ctx` 与 `ctx.ui.theme` 会随 session 切换或 `/reload` 失效；`setImmediate` 里的刷新抛出是 uncaught，pi 会直接停掉——oracle 先红出来的真 bug。"
    description = "`refreshStatusline` 与 `onBusSnapshot` 包在 try 里，失败写 `[claude-tui] statusline refresh skipped: …`；下一帧从当前 ctx 重新取，不长期存闭包。"
    governs = [
        ref.component("session").operation("refresh_statusline")
        ref.component("status").operation("read_host")
        ref.component("bus").operation("read_core_usage")
    ]
    rejected_alternatives = {
        "let_pi_catch_it": "pi 捕获不到这些调用栈，异常只会变成 uncaught。",
        "cache_the_ctx": "把 ctx 存成闭包能省一次读取，但 `/reload` 之后画出来的全是失效槽。"
    }
}

ael.Decision("inprocess_statusline_by_default") {
    title = "默认进程内 statusline"
    statement = "没有自定义命令时状态行由进程内的纯渲染器出，不 spawn bash+jq；`forceScript` 才走参考脚本，两条路径对同一输入逐字节一致。"
    rationale = "每次刷新一个子进程既慢又在 Windows 上依赖 jq；纯函数渲染能被 oracle 和 golden 测试直接钉死，而 parity 测试保证脚本路径不漂移。"
    description = "`InProcessStatusline` 调 `renderDefaultStatusline`；git 段读 `.git/HEAD` 并用 `fs.watchFile` 盯变化，脏文件数至多每 10 s 刷一次 `git status --porcelain`。"
    governs = [
        ref.component("statusline").operation("render_inprocess")
        ref.component("statusline").operation("build_input")
    ]
    rejected_alternatives = {
        "always_spawn_the_script": "每次刷新都要 bash、jq 和最多五个 git 子进程，Windows 上没有 jq 就空白。",
        "drop_the_script_path": "用户 `~/.claude/statusline-command.sh` 的零改动复用和 parity 基准都靠脚本路径保留。"
    }
}

ael.Decision("cwd_shortens_only_at_a_boundary") {
    title = "家目录只在边界处缩写"
    statement = "`formatCwd` 只在 cwd 等于家目录或紧跟分隔符时缩成 `~`，Windows 路径大小写不敏感，正反斜杠互认，Git Bash 的 POSIX `HOME` 遇到 Windows cwd 时回退 `homedir()`。"
    rationale = "前缀匹配会把 `/Users/gd32/proj` 写成 `~32/proj`；Windows 没设 HOME 或 Git Bash 导出 POSIX HOME 时，头图和状态行会显示整条 `C:\\Users\\…`。"
    description = "`format.ts`：比较前先去掉家目录尾部的分隔符（根目录除外），Windows 路径两侧都把 `\\` 归一成 `/` 再比较，切片仍切原 cwd；家目录为空串时什么都不缩写。"
    governs = [
        ref.component("tokens")
        ref.component("statusline").operation("render_inprocess")
        ref.component("chrome")
    ]
    rejected_alternatives = {
        "plain_prefix_match": "`cwd.startsWith(home)` 把名字以家目录开头的兄弟目录当成子目录。",
        "trust_home_only": "Windows 没有 HOME，Git Bash 的 HOME 又是 POSIX 路径，两者都对不上 Node 的 cwd。"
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
    statement = "pi 不会调用 `process.chdir()`：会话 cwd（`ui.cwd`）与进程 cwd 是两个目录，脚本和 git 看到的必须是会话目录。"
    if_broken = "状态行的目录段、git 段和用户脚本里的 `pwd` 全部指向进程启动目录，换个项目也不变。"
}

ael.Assumption("default_path_needs_no_subprocess") {
    title = "默认路径不依赖子进程"
    statement = "不设 `forceScript` 时，状态行、工具行、头图和底栏都不 spawn 任何进程，只调 `git` 读脏文件数。"
    if_broken = "没有 bash、jq 或 git 的机器（Windows 默认）上默认状态行空白或常驻错误行。"
}
