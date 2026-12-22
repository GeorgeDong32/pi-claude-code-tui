import ael
import ael.ref

# ---------------------------------------------------------------------------
# StatuslineRunner（runner）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("runner"), "build_input") {
    title = "buildStatuslineJson：合成 stdin JSON"
    statement = "把用量快照、模型、上下文窗口与 cwd 合成为 CC 形状的 JSON，另加 pi 独有的 `cost_usd`、`effort`、`provider`。"
    description = "`buildStatuslineJson`：`workspace.current_dir` 与 `project_dir` 都是会话 cwd（pi 从不 chdir，进程 cwd 是另一个目录）；`used_percentage` 由上下文窗口算出并夹在 100 以内。进程内渲染器与脚本拿到的是同一份字段，由 parity 测试钉死。"
    reads = [ref.component("usage").state("tracker")]
    post = ["输出是一行合法 JSON，字段名与参考脚本读取的一致"]
    preserves = [ref.invariant("statusline_input_contract")]
}

ael.Operation(ref.component("runner"), "request") {
    title = "StatuslineRunner.request"
    statement = "登记最新的输入与宽度：有脚本在跑就记为待处理，与已显示的完全相同就撤销排定的重跑，否则 250 ms 后 launch。"
    description = "`StatuslineRunner.request` 用 `scheduler.setTimeout` 排定 debounce；定时器全部 unref，不阻止进程退出。dispose 之后的请求直接丢弃。"
    calls = [ref.component("runner").operation("launch")]
    writes = [
        ref.component("runner").state("run")
        ref.component("runner").state("failures")
    ]
    effects = ["blocking"]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

ael.Operation(ref.component("runner"), "launch") {
    title = "launch：启动脚本进程"
    statement = "在 pi 为自己的 shell 工具解析出的 shell 里以 `-c` 运行命令：stdin 喂 JSON，stdout 收行，stderr 丢弃，并武装 2 s 超时。"
    description = "`StatuslineRunner.launch` → `spawnCall`：`getShellConfig(shellPath)` 优先用户的 `shellPath`，Windows 上避开 `WindowsApps` 的 WSL 启动器；Windows bash 按 pi 的方式把命令放进 `PI_BASH_COMMAND` 环境变量（Cygwin 会截断长参数），pi 以 stdin 传命令的 WSL 路径改走 `-c`，因为 stdin 要留给 JSON。解析不到 shell 等同 spawn 失败。超时先 SIGTERM，750 ms 后仍未结束则 SIGKILL。"
    calls = [ref.component("runner").operation("settle")]
    writes = [ref.component("runner").state("run")]
    effects = ["io", "blocking"]
    pre = ["statusline_source 为 script；输入或宽度与已显示的不同"]
    errors = {
        "SpawnFailed": "shell 解析不到或 spawn 抛出：以 `spawn: …` 作为一次失败 settle"
    }
}

ael.Operation(ref.component("runner"), "settle") {
    title = "settle：收敛一次脚本运行"
    statement = "成功则把 stdout 切成至多四行、64 KiB 并清零失败计数；失败则累加，连续第三次起显示常驻错误行，直到下一次成功。"
    description = "`StatuslineRunner.settle`：失败时保留上一次的好行；错误行为 `<statusline> cmd failed (reason) — /claude-statusline off`。settle 后若有待处理请求，用最新的输入与宽度再 request 一次。流式分块在 settle 时一次性按 UTF-8 解码，避免切断多字节序列。"
    writes = [
        ref.component("runner").state("run")
        ref.component("runner").state("failures")
    ]
    post = ["`onUpdate` 回调已触发，宿主据此 requestRender"]
    preserves = [
        ref.invariant("statusline_input_contract")
        ref.invariant("timers_never_hold_the_loop")
    ]
}

ael.Operation(ref.component("runner"), "append_badge") {
    title = "appendBadge"
    statement = "行宽允许时在行尾追加 badge（effort、permission mode）；放不下就整段不显示，绝不把行撑宽。"
    description = "`appendBadge` 只在 `leftW + badgeW + 1 <= width` 时拼接；宽度用 pi-tui 的 `visibleWidth`。"
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

ael.Operation(ref.component("runner"), "dispose") {
    title = "dispose"
    statement = "清掉防抖定时器，杀掉在跑的子进程并静默其后续更新；之后的请求一律丢弃。"
    description = "`StatuslineRunner.dispose`：在跑的 run 走同一条终止流程（SIGTERM，必要时 SIGKILL），`onUpdate` 不再触发。"
    writes = [ref.component("runner").state("run")]
    effects = ["io"]
}

# ---------------------------------------------------------------------------
# InProcessStatusline（inprocess）与 git 段
# ---------------------------------------------------------------------------

ael.Operation(ref.component("inprocess"), "request") {
    title = "InProcessStatusline.request"
    statement = "记下输入与宽度并立即同步渲染：解析 JSON、读 git 段、按段布局，宽度变化或 git 段变化时重绘。"
    description = "`InProcessStatusline.request` 无防抖、无子进程；`getRenderLines` 返回缓存的行，`hasPersistentError` 恒为假；git 段变化由 provider 的 `onSegmentChange` 回调触发 `onUpdate`。"
    calls = [
        ref.component("runner").operation("build_input")
        ref.component("renderer").operation("render_inprocess")
        ref.component("runner").operation("append_badge")
        ref.component("git_segment").operation("watch_git_files")
    ]
    effects = ["io"]
    post = ["行已缓存；onUpdate 已触发"]
    preserves = [ref.invariant("statusline_input_contract")]
}

ael.Operation(ref.component("renderer"), "render_inprocess") {
    title = "renderDefaultStatusline"
    statement = "用与参考脚本逐字节一致的纯渲染函数产出 statusline：目录、git 段、模型、上下文、费用按段从右到左丢弃，再 appendBadge。"
    description = "`statusline-renderer.ts` 的 `renderDefaultStatusline`：cwd 经 formatCwd 缩写，段宽用 pi-tui 的 visibleWidth，放不下的段整段不显示；git 段由调用方作为入参传入；parity 测试对同一输入比较它与 bash+jq 参考脚本的输出。"
    calls = [ref.component("tokens").operation("format_cwd")]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
    satisfies = [ref.requirement("statusline_matches_reference_script")]
}

ael.Operation(ref.component("git_segment"), "read_head_branch") {
    title = "读 .git/HEAD"
    statement = "从 git 目录的 HEAD 读 branch：`ref: refs/heads/x` 取分支名，裸 sha 显示 detached，worktree 的 `.git` 文件指针与 `commondir` 都解析。"
    description = "`branchFromHead` 与 `readHeadBranch`：未出生分支显示 `No commits yet on x`（与 `git status -b` 一致）；`resolveGitDir` 向上查找 `.git` 目录或文件。"
    effects = ["io"]
    reads = [ref.component("git_segment").state("repo_entry")]
}

ael.Operation(ref.component("git_segment"), "watch_git_files") {
    title = "监听 HEAD、index 与分支引用"
    statement = "`fs.watchFile` 以 1 s 间隔监听 HEAD、index 与当前分支的引用文件，`persistent: false` 不拖住事件循环；分支切换时换监听目标。"
    description = "`watchEntry` / `watchBranchRef`：HEAD 的 mtime 变化才重读；index 变化把 dirty count 标脏；未出生分支的引用文件在首次提交时出现，所以也监听。"
    effects = ["io"]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

ael.Operation(ref.component("git_segment"), "count_dirty_status") {
    title = "git status --porcelain 计数"
    statement = "至多每 10 s 运行一次 `git --no-optional-locks status -b --porcelain`，按行计数脏文件（`##` 头与空行不计），2 s 超时，失败保留上一次的值。"
    description = "`launchDirty` → `spawnGit`（可注入）：CRLF 输出按 `\\r?\\n` 切分；spawn 失败静默并以 dirtyAt 退避，避免热重试。"
    reads = [ref.component("git_segment").state("repo_entry")]
    writes = [ref.component("git_segment").state("repo_entry")]
    effects = ["io", "blocking"]
    post = ["dirty count 已更新；与上次不同时 onSegmentChange"]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("runner"), "run") {
    title = "脚本运行（StatuslineRunner）"
    statement = "同一时刻至多一个脚本在跑；运行期间到达的请求合并为运行结束后的那一次。"
    description = "`StatuslineRunner` 的 `timer` 与 `run` 两个句柄：`timer` 非空即 scheduled，`run` 非空即 in_flight，`pendingAfterInFlight` 记录运行期间是否又有请求。dispose 把一切归回 idle。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["idle", "scheduled", "in_flight"]
    transitions = [
        ael.Transition {
            from = "idle"
            to = "scheduled"
            via = [ref.component("runner").operation("request")]
            condition = "输入或宽度与已显示的不同"
        }
        ael.Transition {
            from = "scheduled"
            to = "idle"
            via = [ref.component("runner").operation("request")]
            condition = "新请求与已显示的完全相同：排定的重跑不再需要，撤销"
        }
        ael.Transition {
            from = "scheduled"
            to = "in_flight"
            via = [ref.component("runner").operation("launch")]
            condition = "250 ms debounce 到期"
        }
        ael.Transition {
            from = "in_flight"
            to = "idle"
            via = [
                ref.component("runner").operation("settle")
                ref.component("runner").operation("dispose")
            ]
            condition = "脚本退出、spawn 失败、输出超限或 2 s 超时后 SIGKILL，且没有待处理请求；或 dispose"
        }
        ael.Transition {
            from = "in_flight"
            to = "scheduled"
            via = [ref.component("runner").operation("settle")]
            condition = "settle 时发现运行期间又有请求：用最新的输入与宽度重新排定"
        }
    ]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

ael.State(ref.component("runner"), "failures") {
    title = "连续失败计数（consecutiveFailures）"
    statement = "连续三次失败后错误行常驻，一次成功即清零；失败期间继续显示上一次的好行。"
    description = "`StatuslineRunner.consecutiveFailures` 与 `errorLine`。spawn 失败、非零退出、超时都算失败；脚本写到 stderr 的错误不可见，因为 stderr 被丢弃。"
    form = "model"
    persistence = "memory"
    access = "owner_only"
    phases = ["ok", "failing"]
    transitions = [
        ael.Transition {
            from = "ok"
            to = "failing"
            via = [ref.component("runner").operation("settle")]
            condition = "连续第三次失败"
        }
        ael.Transition {
            from = "failing"
            to = "ok"
            via = [ref.component("runner").operation("settle")]
            condition = "任意一次成功"
        }
    ]
}

ael.State(ref.component("git_segment"), "repo_entry") {
    title = "仓库条目缓存（RepoEntry）"
    statement = "每个 cwd 一条：gitDir、commonDir、branch、dirty count 与三个 watch 句柄；dirty count 至多每 10 s 刷新一次，index 一变即标脏。"
    description = "`createGitSegmentProvider` 的 `entries` Map：key 是 `resolve(cwd)`；`inFlight` 防止并发 spawn，`dirtyStale` 让下一次 poke 立即重算；dispose 时 unwatch 全部文件。"
    form = "cache"
    persistence = "memory"
    access = "owner_only"
    invalidation = "TTL 10 s 加 index / HEAD / 引用文件的 watchFile 事件；dispose 清空"
}

# ---------------------------------------------------------------------------
# 流程
# ---------------------------------------------------------------------------

ael.Flow("statusline_refresh") {
    title = "statusline_refresh：从事件到 statusline 请求"
    statement = "用量点、模型切换、终端 resize、配置变更与 core bus 快照都只登记一次刷新意图，同一 tick 内合并，由会话控制器组好 JSON 向 statusline 源发 request。"
    mode = "pipeline"
    trigger = "`message_end`、`agent_settled`、`onModelSelect`、终端 resize、`/claude-statusline`、core bus 快照"
    watches = [ref.component("usage").state("tracker")]
    description = "`replica-session.ts` 里每个触发点都调用 `refreshStatuslineCoalesced`：同一 tick 的多次调用只排一个 `setImmediate`。禁用态、宽度未知或宿主读不出来时不请求，后者写一条 diag。"
    steps = [
        ael.Step(ref.component("lifecycle").operation("refresh_statusline")) {
            action = "合并同一 tick 的触发，读取宿主状态与用量快照。"
            on_error = ref.component("diag").operation("warn")
        }
        ael.Step(ref.component("runner").operation("build_input")) {
            action = "合成 CC 形状的 JSON 文档，cwd 取会话目录。"
        }
        ael.Step(ref.component("runner").operation("request")) {
            action = "向当前 StatuslineSource 登记输入与宽度：默认是 InProcessStatusline.request，设了 command 或 forceScript 时是 StatuslineRunner.request。"
        }
        ael.Step(ref.component("lifecycle").operation("request_render")) {
            action = "源的 onUpdate 触发后请求 pi 重绘，footer 布局取新行。"
        }
    ]
    effects = {
        has = ["blocking"]
        forbids = ["unsafe"]
    }
    preserves = [
        ref.invariant("statusline_input_contract")
        ref.invariant("disabled_session_touches_no_slot")
        ref.invariant("render_never_throws")
    ]
    satisfies = [
        ref.requirement("statusline_shows_latest_usage")
        ref.requirement("pi_survives_render_faults")
    ]
}

ael.Flow("statusline_script_run") {
    title = "statusline_script_run：一次脚本运行"
    statement = "用户命令在 pi 解析出的 shell 里运行一次：stdin 是 JSON，stdout 至多四行，2 s 未结束先 SIGTERM 再 SIGKILL，连续三次失败常驻错误行。"
    mode = "pipeline"
    trigger = ref.component("runner").operation("request")
    description = "只在 `statusLine.command` 非空或 `forceScript` 为真时走这条链。shell 解析、Windows 的两种命令传输与超时升级都在 `statusline.ts`，协议本身与 shell 种类无关。"
    when = [ael.ConfigGate { config = ref.component("settings").config("statusline_source"), any_of = ["script"] }]
    steps = [
        ael.Step(ref.component("runner").operation("request")) {
            action = "250 ms debounce；与已显示的相同则撤销重跑。"
        }
        ael.Step(ref.component("runner").operation("launch")) {
            action = "解析 shell（用户的 shellPath 优先，Windows 避开 WSL 启动器），以 -c 运行命令，喂 JSON，武装 2 s 超时。"
            on_error = ref.component("runner").operation("settle")
        }
        ael.Step(ref.component("runner").operation("settle")) {
            action = "退出 0：切行、清零失败计数；否则累加，第三次起显示错误行；超时先 SIGTERM，750 ms 后 SIGKILL。"
        }
        ael.Step(ref.component("lifecycle").operation("request_render")) {
            action = "onUpdate 触发后请求 pi 重绘，footer 布局取新行。"
        }
    ]
    effects = {
        has = ["io", "blocking"]
        forbids = ["unsafe"]
    }
    preserves = [
        ref.invariant("statusline_input_contract")
        ref.invariant("timers_never_hold_the_loop")
    ]
}

ael.Flow("statusline_inprocess_render") {
    title = "statusline_inprocess_render：进程内渲染"
    statement = "默认路径没有子进程：请求到达或 git 段变化时同步渲染一次，结果缓存为行，footer 布局直接取用。"
    mode = "pipeline"
    trigger = "InProcessStatusline.request（刷新请求）或 git 段的 onSegmentChange（HEAD / index / 引用变化）"
    description = "git 段的 dirty count 至多每 10 s 刷一次，所以未跟踪文件的 `±N` 可能滞后到 10 s——这是与参考脚本唯一的可见差异。"
    when = [ael.ConfigGate { config = ref.component("settings").config("statusline_source"), any_of = ["in-process"] }]
    steps = [
        ael.Step(ref.component("git_segment").operation("read_head_branch")) {
            action = "从 .git/HEAD 读 branch；首次见到该 cwd 时建条目并监听 HEAD / index / 引用。"
        }
        ael.Step(ref.component("git_segment").operation("count_dirty_status")) {
            action = "条目过期或标脏时运行一次 git status --porcelain 计数；spawn 失败静默保留上一次的值，靠 dirtyAt 退避与 watch 标脏等下一次。"
        }
        ael.Step(ref.component("renderer").operation("render_inprocess")) {
            action = "InProcessStatusline.request：buildStatuslineJson → renderDefaultStatusline → appendBadge，产出至多几段的行并缓存。"
        }
        ael.Step(ref.component("lifecycle").operation("request_render")) {
            action = "onUpdate 触发后请求 pi 重绘。"
        }
    ]
    effects = {
        has = ["io", "blocking"]
        forbids = ["unsafe"]
    }
    preserves = [ref.invariant("rows_fit_the_width")]
    satisfies = [ref.requirement("statusline_matches_reference_script")]
}
