import ael
import ael.ref

# ---------------------------------------------------------------------------
# core capability bus 客户端
# ---------------------------------------------------------------------------

ael.Operation(ref.component("bus"), "activate") {
    title = "activate：向 core bus 声明 presence"
    statement = "setup 的第一步向 core bus 声明 cctui presence（`{ version: 1, active: true, notificationsConsumer: true }`），让 `pi-claude-code-core` 开始向本包发布状态。"
    description = "`createCoreBusClient` 只认 globalThis 上带版本号的 Symbol 键，不 import core 的代码。两个包的加载顺序不可假设：activate 找不到快照时什么也不做，由每次渲染前的 `retry` 补上。"
    writes = [ref.component("bus").state("core_snapshot")]
    post = ["快照存在时 presence 对象已写入，三条通道已订阅；不存在时留给 retry"]
    errors = {
        "CoreAbsent": "快照不在 globalThis 上：静默返回，下次渲染前 retry"
    }
}

ael.Operation(ref.component("bus"), "retry") {
    title = "retry：渲染前补一次握手"
    statement = "status row 与 footer 每次渲染前各调用一次：快照已存在而尚未 attach 时完成订阅与首次读取，已 attach 则无事发生。"
    description = "`createCoreBusClient.retry` 返回是否已 attached；attach 时先读一次快照（onChange 不回放当前状态），把 handoff（同一 bus 的 presence 最大 notification id）交给各 adapter，避免重复消费通知。"
    reads = [ref.component("bus").state("core_snapshot")]
    writes = [ref.component("bus").state("core_snapshot")]
    effects = ["blocking"]
}

ael.Operation(ref.component("bus"), "read_core_usage") {
    title = "readCoreUsage"
    statement = "从 globalThis 上的 core 快照读取宿主（主会话）的上下文窗口与用量；读不到就视为没有，不抛出。"
    description = "`readCoreUsage(store)` 通过 `CoreUsageLike` 镜像接口读字段，缺字段回退为空；本包自己的 `UsageTracker` 不混入宿主窗口，footer 分开显示。"
    reads = [ref.component("bus").state("core_snapshot")]
}

ael.Operation(ref.component("bus"), "subscribe_footer") {
    title = "createFooterChannel：订阅 display.footer"
    statement = "订阅 core 的 display.footer 通道（economy 模块的降级说明等行），行到达时推入 footer channel 并请求重绘。"
    description = "`createFooterChannel` 是 core 三通道之一在本包的落点：行按到达顺序缓存，`lines()` 给 footer 布局读取；通知尾队列与 observation sites 分别由 notice adapter 与 obs adapter 承接。"
    reads = [ref.component("bus").state("core_snapshot")]
    effects = ["io"]
}

ael.Operation(ref.component("bus"), "read_obs_savings") {
    title = "ObsAdapter：读取节省统计"
    statement = "`createObsAdapter` 在 core 快照 attach 时读取 Observation Pack 的节省统计站点，缺了就当零。"
    description = "`obs-savings.ts`：`ObsSavingsSite` 的字段缺失或 core 不在都退化为空值；入口用它构造 obs adapter 交给会话控制器。"
    reads = [ref.component("bus").state("core_snapshot")]
    effects = ["io"]
}

ael.Operation(ref.component("bus"), "close") {
    title = "close：撤回 presence"
    statement = "会话结束时只撤回本包自己的 presence 对象并退订三条通道，不碰 core 发布的其他状态。"
    description = "`createCoreBusClient.close`：core 的回退逻辑在 presence 消失后恢复原生显示；`/reload` 不会留下悬空的 presence 键。"
    writes = [ref.component("bus").state("core_snapshot")]
    effects = ["io"]
}

ael.State(ref.component("bus"), "core_snapshot") {
    title = "CoreSnapshot 快照"
    statement = "`pi-claude-code-core` 发布在 globalThis 上的版本化只读快照；本包只读不写，且随时可能不存在。"
    description = "快照随 core 的加载与更新变化，revision 单调递增；本包的所有读取都包在 try 里，字段缺失或 core 不在场都退化为空值。presence 对象是本包唯一写进去的东西。"
    form = "stream"
    persistence = "memory"
    access = "shared_write"
    consistency = "每次读到的都是 core 最近一次发布的整份快照"
    derived_from = ref.component("usage").state("tracker")
    preserves = [ref.invariant("host_reads_fail_open")]
}

# ---------------------------------------------------------------------------
# pi-tui prototype 补丁
# ---------------------------------------------------------------------------

ael.Operation(ref.component("proto"), "install_patch") {
    title = "安装 prototype 补丁"
    statement = "在 pi-tui 组件的 prototype 上安装幂等的渲染补丁：先查安装标记，已安装则只更新实现，不重复包裹。"
    description = "jiti 在 `moduleCache: false` 下同一个类可能有多个模块实例，每个实例各装一次；补丁只替换 render，original 的调用结果被丢弃或改写，但 `execute` 与发给模型的内容不在补丁范围内。"
    effects = ["unsafe"]
    post = ["同一类的所有模块实例都已装上补丁；重复调用无副作用"]
    errors = {
        "HostShapeUnknown": "pi 未导出该形状或版本不符：不安装，走 pi 原生渲染"
    }
}

ael.Operation(ref.component("proto"), "restore_patch") {
    title = "恢复 prototype 补丁"
    statement = "把 prototype 上的方法恢复为 original 并清掉安装标记；release 时逐个调用，一个失败不影响其余。"
    description = "每个 patch 模块导出一对 `patchXxx` / `restoreXxx`；`/reload` 后旧实例的补丁必须先恢复，否则同一类会被包裹两次。"
    effects = ["unsafe"]
}

ael.Operation(ref.component("proto"), "tap_notice") {
    title = "notice tap"
    statement = "在 pi 的 notify 原型上做 tap：只改传给宿主的显示字符串，original 的调用必须是最后一步。"
    description = "`createNoticeTaps` 让通知条与全文查看器看到每条 notify；tap 只改显示字符串，不吞通知、不改级别。本包内部反馈只走 info 级，唯一的豁免（退出时的 fatal dump）写在 docs/ARCHITECTURE.md §8。"
    effects = ["io"]
    preserves = [ref.invariant("notices_only_info_level")]
}
