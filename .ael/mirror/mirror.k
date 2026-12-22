import ael
import ael.ref

# ---------------------------------------------------------------------------
# 子代理镜像（Inspect）
# ---------------------------------------------------------------------------

ael.Operation(ref.component("mirror_entry"), "start_mirror") {
    title = "镜像入口工厂"
    statement = "Inspect 另起一个 pi 加载本包入口与此文件：扩展工厂里先发布 external dock，再按环境变量定位子任务目录、建 tail / transcript / session，并把编辑器组件换成镜像视图。"
    description = "`mirror/cc-subagent-mirror.ts`：`CC_MIRROR_ASYNC_DIR`、`CC_MIRROR_INDEX`、`CC_MIRROR_FORK_DIR` 定位子任务，`CC_MIRROR_ALLOW_STEER` / `CC_MIRROR_ALLOW_STOP` 决定是否放行控制通道；dock 在任何 session_start 之前发布，会话控制器随后让路。"
    calls = [
        ref.component("dock").operation("publish_dock")
        ref.component("mirror_session").operation("pump")
        ref.component("mirror_tail").operation("tail_entries")
        ref.component("mirror_transcript").operation("reduce_entries")
    ]
    effects = ["io", "blocking"]
    errors = {
        "NoAsyncDir": "缺少 CC_MIRROR_ASYNC_DIR：镜像不可用，退出时清除 dock"
    }
}

ael.Operation(ref.component("mirror_tail"), "tail_entries") {
    title = "tail：增量读 session.jsonl"
    statement = "按上次读到的字节偏移读新增内容，整行解析成条目；残行留到下一次，文件被替换或截断时报告 rewritten，缺失时报告 missing。"
    description = "`createSessionTail(io)` 以注入的 TailIo 读写；pi 整行 `appendFileSync`，读者仍可能撞上半行；换分支或 `/resume` 会换 inode，所以 rewritten 触发全量重建。"
    writes = [ref.component("mirror_tail").state("tail_cursor")]
    effects = ["io"]
    errors = {
        "Rewritten": "文件被替换或截断：之前的显示可能与文件不再对应，调用方重建 transcript"
    }
}

ael.Operation(ref.component("mirror_transcript"), "reduce_entries") {
    title = "reduceSessionEntry：条目归约"
    statement = "把子任务会话的每条 entry 归约成显示事件：prompt / 正文 / thinking / 工具行，结果按 `toolCallId` 归并，轮次从开轮的 user 条目算起，用量累加进 MirrorUsage。"
    description = "`createMirrorTranscript(deps)` 是纯归约，`MirrorToolState` 记每个工具调用的状态，`MirrorTurn` / `MirrorTurnEnd` 给轮次边界。"
    calls = [ref.component("tokens").operation("format_cwd")]
    effects = []
    post = ["显示事件按顺序交给 mirror_session 的重绘队列"]
}

ael.Operation(ref.component("mirror_session"), "pump") {
    title = "pump：推进镜像会话"
    statement = "读 tail、归约条目、读 status.json，把 mirror phase 在 queued / running / idle / terminal / unavailable 之间推进，并标出需要重绘的工具行。"
    description = "`createMirrorSession` 的 `pump`：`parseMirrorStatus` 读 pi-subagents 的 status.json（`AsyncStatus.state`），TERMINAL 集合是 complete / failed / partial / paused / stopped / rejected；`steerPending` 来自 steering.pending。"
    calls = [
        ref.component("mirror_tail").operation("tail_entries")
        ref.component("mirror_transcript").operation("reduce_entries")
    ]
    reads = [ref.component("mirror_tail").state("tail_cursor")]
    writes = [
        ref.component("mirror_session").state("mirror_phase")
        ref.component("mirror_tail").state("tail_cursor")
    ]
    effects = ["io"]
}

ael.Operation(ref.component("mirror_session"), "submit") {
    title = "submit：镜像里的输入"
    statement = "Enter 是 steer（mode 为 steer / follow_up / auto，带 targetIndex），`/stop` 是 stop，其余斜杠命令被拒绝并 notify；控制通道缺失或运行已结束时以 notify 说明。"
    description = "`guardSubmit` 在编辑器层面拦截非 /stop 的斜杠命令；`controls.steer(asyncDir, payload)` 与 `controls.stop(asyncDir, payload)` 是 pi-subagents 的控制通道，子任务在长工具调用里只在其返回后读到 steer。"
    reads = [ref.component("mirror_session").state("mirror_phase")]
    effects = ["io"]
    errors = {
        "NoControls": "pi-subagents 的控制通道未找到：notify「Stop / Steering is unavailable」"
    }
}

ael.Operation(ref.component("mirror_rows"), "render_mirror_rows") {
    title = "mirrorStatusRow / mirrorFooterRow"
    statement = "镜像的 status row 左边是主界面同款的 spinner / completion line / run 结束行，右边是子任务的「模型 · thinking │ Ctx p% │ 费用」；另有 mirrorNoteRow、mirrorQueuedRow、mirrorThinkingRows。"
    description = "`cc-mirror-rows.ts` 复用 `buildStatusRightGroup`、`shimmerSegments` 与 ccCall / ccResult；`markdownThemeFrom` 从 pi-tui 主题派生 markdown 主题。这两行经 external dock 替父会话绘制。"
    calls = [
        ref.component("status_row").operation("compose_rows")
        ref.component("run_indicator").operation("start_run")
    ]
    reads = [ref.component("mirror_session").state("mirror_phase")]
    effects = []
    preserves = [ref.invariant("rows_fit_the_width")]
}

# ---------------------------------------------------------------------------
# 状态机
# ---------------------------------------------------------------------------

ael.State(ref.component("mirror_session"), "mirror_phase") {
    title = "镜像会话阶段（MirrorPhase）"
    statement = "镜像按子任务 status.json 的 state 在 queued / running / idle / terminal / unavailable 之间推进；terminal 之后 steer 与 stop 都无效。"
    description = "`parseMirrorStatus(root)`：`TERMINAL` 集合里的 state 或 step.status 都是 terminal；status.json 缺失或不可读是 unavailable。queued 与 running 之外的阶段没有活着的子进程可以对话。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
    phases = ["unavailable", "queued", "running", "idle", "terminal"]
    transitions = [
        ael.Transition {
            from = "unavailable"
            to = "queued"
            via = [ref.component("mirror_session").operation("pump")]
            condition = "status.json 出现且 state 为 queued"
        }
        ael.Transition {
            from = "unavailable"
            to = "running"
            via = [ref.component("mirror_session").operation("pump")]
            condition = "status.json 出现且 state 为 running"
        }
        ael.Transition {
            from = "queued"
            to = "running"
            via = [ref.component("mirror_session").operation("pump")]
            condition = "子任务开始执行"
        }
        ael.Transition {
            from = "running"
            to = "idle"
            via = [ref.component("mirror_session").operation("pump")]
            condition = "子任务等待输入"
        }
        ael.Transition {
            from = "idle"
            to = "running"
            via = [ref.component("mirror_session").operation("submit")]
            condition = "steer 或 follow_up 让子任务继续"
        }
        ael.Transition {
            from = "running"
            to = "terminal"
            via = [
                ref.component("mirror_session").operation("pump")
                ref.component("mirror_session").operation("submit")
            ]
            condition = "state 落入 TERMINAL 集合，或用户 /stop"
        }
        ael.Transition {
            from = "queued"
            to = "terminal"
            via = [ref.component("mirror_session").operation("submit")]
            condition = "用户 /stop 一个尚未开始的任务"
        }
    ]
}

ael.State(ref.component("mirror_tail"), "tail_cursor") {
    title = "tail 游标"
    statement = "记录读到的字节偏移与残行：下一次从偏移处续读；rewritten 或 missing 时游标作废。"
    description = "`TailRead` 返回 `entries`、`rewritten`、`missing`；半行留到下一次读，不丢字节。"
    form = "model"
    persistence = "memory"
    access = "shared_write"
}

# ---------------------------------------------------------------------------
# 流程
# ---------------------------------------------------------------------------

ael.Flow("mirror_session_pump") {
    title = "mirror_session_pump：镜像分屏的一次推进"
    statement = "Inspect 另起的 pi 先发布 external dock 替父会话画两行，然后循环 tail 子任务的 session.jsonl、归约条目、读 status.json 推进阶段并重绘；用户输入只放行 steer 与 /stop。"
    mode = "loop"
    trigger = "Inspect 以 `pi --offline --no-mcp -ne -e <本包入口> -e mirror/cc-subagent-mirror.ts --no-session` 另起一个 pi"
    watches = [
        ref.component("mirror_tail").state("tail_cursor")
        ref.component("mirror_session").state("mirror_phase")
    ]
    description = "tail 由定时 pump 驱动；文件 rewritten 时 transcript 全量重建，镜像之前显示的内容不再对应文件。控制通道是 pi-subagents 的 `steer` / `stop`，子任务在长工具调用里只在其返回后读到 steer。"
    steps = [
        ael.Step(ref.component("mirror_entry").operation("start_mirror")) {
            action = "读环境变量定位子任务，发布 external dock，建 tail / transcript / session。"
        }
        ael.Step(ref.component("mirror_tail").operation("tail_entries")) {
            action = "按字节偏移增量读 session.jsonl，残行留到下一次；rewritten 或 missing 时游标作废，下一步全量重建 transcript。"
        }
        ael.Step(ref.component("mirror_transcript").operation("reduce_entries")) {
            action = "条目归约成显示事件，结果按 toolCallId 归并，用量累加。"
        }
        ael.Step(ref.component("mirror_session").operation("pump")) {
            action = "读 status.json 推进 mirror phase，标出需重绘的工具行。"
        }
        ael.Step(ref.component("mirror_rows").operation("render_mirror_rows")) {
            action = "画镜像两行，经 dock 交给父会话的 status row 与 footer。"
        }
        ael.Step(ref.component("mirror_session").operation("submit")) {
            action = "用户输入：Enter 是 steer，/stop 是 stop，其余斜杠命令拒绝并 notify。"
        }
    ]
    effects = ["io", "blocking"]
    preserves = [
        ref.invariant("rows_fit_the_width")
        ref.invariant("render_never_throws")
    ]
    satisfies = [ref.requirement("pi_survives_render_faults")]
}
