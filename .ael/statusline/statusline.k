import ael
import ael.ref

# ---------------------------------------------------------------------------
# statusline 协议的操作
# ---------------------------------------------------------------------------

ael.Operation(ref.component("statusline"), "build_input") {
    title = "buildStatuslineJson：合成 stdin JSON"
    statement = "把用量快照、模型、上下文窗口与 cwd 合成为 CC 形状的 JSON，另加 pi 独有的 `cost_usd`、`effort`、`provider`。"
    description = "`buildStatuslineJson`：`workspace.current_dir` 与 `project_dir` 都是会话 cwd（pi 从不 chdir，进程 cwd 是另一个目录）；`used_percentage` 由上下文窗口算出并夹在 100 以内。进程内渲染器与脚本拿到的是同一份字段，由 parity 测试钉死。"
    reads = [ref.component("usage").state("tracker")]
}

ael.Operation(ref.component("statusline"), "request") {
    title = "StatuslineRunner.request"
    statement = "登记最新的输入与宽度：有脚本在跑就记为待处理，与已显示的完全相同就撤销排定的重跑，否则 250 ms 后 launch。"
    description = "`StatuslineRunner.request` 用 `scheduler.setTimeout` 排定 debounce；定时器全部 unref，不阻止进程退出。dispose 之后的请求直接丢弃。"
    calls = [ref.component("statusline").operation("launch")]
    writes = [
        ref.component("statusline").state("run")
        ref.component("statusline").state("failures")
    ]
}

ael.Operation(ref.component("statusline"), "launch") {
    title = "launch：启动脚本进程"
    statement = "在 pi 为自己的 shell 工具解析出的 shell 里以 `-c` 运行命令：stdin 喂 JSON，stdout 收行，stderr 丢弃，并武装 2 s 超时。"
    description = "`StatuslineRunner.launch` → `spawnCall`：`getShellConfig(shellPath)` 优先用户的 `shellPath`，Windows 上避开 `WindowsApps` 的 WSL 启动器；Windows bash 按 pi 的方式把命令放进 `PI_BASH_COMMAND` 环境变量（Cygwin 会截断长参数），pi 以 stdin 传命令的 WSL 路径改走 `-c`，因为 stdin 要留给 JSON。解析不到 shell 等同 spawn 失败。超时先 SIGTERM，750 ms 后仍未结束则 SIGKILL。"
    calls = [ref.component("statusline").operation("settle")]
    writes = [ref.component("statusline").state("run")]
    effects = ["io", "blocking"]
    errors = {
        "SpawnFailed": "shell 解析不到或 spawn 抛出：以 `spawn: …` 作为一次失败 settle"
    }
}

ael.Operation(ref.component("statusline"), "settle") {
    title = "settle：收敛一次脚本运行"
    statement = "成功则把 stdout 切成至多四行、64 KiB 并清零失败计数；失败则累加，连续第三次起显示常驻错误行，直到下一次成功。"
    description = "`StatuslineRunner.settle`：失败时保留上一次的好行；错误行为 `<statusline> cmd failed (reason) — /claude-statusline off`。settle 后若有待处理请求，用最新的输入与宽度再 request 一次。流式分块在 settle 时一次性按 UTF-8 解码，避免切断多字节序列。"
    writes = [
        ref.component("statusline").state("run")
        ref.component("statusline").state("failures")
    ]
    post = ["`onUpdate` 回调已触发，宿主据此 requestRender"]
}

ael.Operation(ref.component("statusline"), "render_inprocess") {
    title = "InProcessStatusline：进程内渲染"
    statement = "不 spawn：用与参考脚本逐字节一致的纯渲染函数直接产出 statusline；git 段来自 `.git/HEAD` 与节流后的 `git status`。"
    description = "`InProcessStatusline` 调用 `renderDefaultStatusline`；`git-segment-provider.ts` 用 `fs.watchFile` 监听 HEAD、index 与分支引用，dirty count 至多每 10 s 刷新一次，index 一变即标脏。"
    calls = [
        ref.component("statusline").operation("build_input")
        ref.component("statusline").operation("append_badge")
    ]
    effects = ["io"]
}

ael.Operation(ref.component("statusline"), "append_badge") {
    title = "appendBadge"
    statement = "行宽允许时在行尾追加 badge（effort、permission mode）；放不下就整段不显示，绝不把行撑宽。"
    description = "`appendBadge` 只在 `leftW + badgeW + 1 <= width` 时拼接；宽度用 pi-tui 的 `visibleWidth`。"
    effects = []
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("statusline"), "run") {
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
            via = [ref.component("statusline").operation("request")]
            condition = "输入或宽度与已显示的不同"
        }
        ael.Transition {
            from = "scheduled"
            to = "idle"
            via = [ref.component("statusline").operation("request")]
            condition = "新请求与已显示的完全相同：排定的重跑不再需要，撤销"
        }
        ael.Transition {
            from = "scheduled"
            to = "in_flight"
            via = [ref.component("statusline").operation("launch")]
            condition = "250 ms debounce 到期"
        }
        ael.Transition {
            from = "in_flight"
            to = "idle"
            via = [ref.component("statusline").operation("settle")]
            condition = "脚本退出、spawn 失败、输出超限或 2 s 超时后 SIGKILL，且没有待处理请求"
        }
        ael.Transition {
            from = "in_flight"
            to = "scheduled"
            via = [ref.component("statusline").operation("settle")]
            condition = "settle 时发现运行期间又有请求：用最新的输入与宽度重新排定"
        }
    ]
    preserves = [ref.invariant("timers_never_hold_the_loop")]
}

ael.State(ref.component("statusline"), "failures") {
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
            via = [ref.component("statusline").operation("settle")]
            condition = "连续第三次失败"
        }
        ael.Transition {
            from = "failing"
            to = "ok"
            via = [ref.component("statusline").operation("settle")]
            condition = "任意一次成功"
        }
    ]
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
        ael.Step(ref.component("session").operation("refresh_statusline")) {
            action = "合并同一 tick 的触发，读取宿主状态与用量快照。"
        }
        ael.Step(ref.component("statusline").operation("build_input")) {
            action = "合成 CC 形状的 JSON 文档，cwd 取会话目录。"
        }
        ael.Step(ref.component("statusline").operation("request")) {
            action = "向当前 StatuslineSource 登记输入与宽度：默认是进程内源，设了 command 或 forceScript 时是脚本 runner。"
            on_error = ref.component("session").operation("refresh_statusline")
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
}

ael.Flow("statusline_script_run") {
    title = "statusline_script_run：一次脚本运行"
    statement = "用户命令在 pi 解析出的 shell 里运行一次：stdin 是 JSON，stdout 至多四行，2 s 未结束先 SIGTERM 再 SIGKILL，连续三次失败常驻错误行。"
    mode = "pipeline"
    trigger = ref.component("statusline").operation("request")
    description = "只在 `statusLine.command` 非空或 `forceScript` 为真时走这条链；默认的进程内路径没有子进程。shell 解析、Windows 的两种命令传输与超时升级都在 `statusline.ts`，协议本身与 shell 种类无关。"
    steps = [
        ael.Step(ref.component("statusline").operation("request")) {
            action = "250 ms debounce；与已显示的相同则撤销重跑。"
        }
        ael.Step(ref.component("statusline").operation("launch")) {
            action = "解析 shell（用户的 shellPath 优先，Windows 避开 WSL 启动器），以 -c 运行命令，喂 JSON，武装 2 s 超时。"
            on_error = ref.component("statusline").operation("settle")
        }
        ael.Step(ref.component("statusline").operation("settle")) {
            action = "退出 0：切行、清零失败计数；否则累加，第三次起显示错误行；超时先 SIGTERM，750 ms 后 SIGKILL。"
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
