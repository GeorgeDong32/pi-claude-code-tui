# 稳定性、可靠性、内存与运行速度系统优化规划（spec 2026-12-08）

> **评审与实施结果（2026-12-08，每条先量后改；下文为原始 spec，未改动）**
>
> | 节 | 结论 | 依据 |
> | --- | --- | --- |
> | 2.1 启动头缓存 | 已做 | 稳态帧 **~300 µs**（动画结束后那张图，每帧重画）；按（宽度、帧、模型、effort、cwd）缓存后一帧（头图 + 50 行工具行 + 状态/底栏）p95 330 → 21 µs。命令名 Set 本来就在构造时算好 |
> | 2.2 已完成工具行缓存 | 已做 | 50 行已完成 `ccCall` 每帧 388 µs → 0.5 µs；运行中的行不缓存 |
> | 2.3 冗余 | 部分做 | (a) 双重 `stripAnsi`、(c1) 双读偏好：已做（行为不变）。(b) `InProcessStatusline.request` 仅在行变化时 `onUpdate`：**不做**——`onUpdate` 触发的 `requestRender` 同时负责重画状态行等其它部件（模型名变了而脚本行没变时没有别人调度重绘），而 `requestRender` 本身是合并、延迟的，省不出东西 |
> | 2.4 桥的 dispose | 已做 | B1 重写后 `start()` 会在 dispose 后重新订阅，所以 shutdown 时 dispose 没有之前的风险；同一 runtime 内的 disable 仍只 stop |
> | 2.5 适配器槽位 | **不做** | 现有实现里「非 owner 的 restore」本来就是空操作（`wrapper` 不是自己的就只清自身字段），不存在「误拆」；pi 的生命周期（`/reload` 先 `session_shutdown` 旧 runtime；同一会话内 `restoreAll` 后紧跟 `applyAll`）到不了「A 仍 owner 时 B 接管」的重叠态。槽位方案在重叠态下只是把失败方从 B 换成 A，还要改 5 个适配器的宿主语义 |
> | 2.6 hush 定时器 | 已做 | 定时器句柄入会话，`release` / 压缩结束 / 失败时清除；用例：释放后推进 1 秒不再触达 TUI |
> | 2.7 statusline 边界 | 已做（不含「kill() 抛错则跳过升级」） | 回退到已显示状态时取消待执行的重跑；无 pid（spawn 失败）时跳过升级。**kill() 抛错时仍保留升级**——抛错不代表子进程已死（现有 E8 用例钉的正是这一点） |
> | 3.1 单文件打包 | **不做** | 实测（pi 自己的 jiti 加载器、pi 包已常驻）：34 个 TS 源文件 **10.5 ms / 0.86 MB**，bun 打包产物 4.5 ms / 0.57 MB——只省 6 ms 和 0.3 MB，代价是 git 里放生成物、CI 漂移守卫、新工具链依赖。pi 的加载器只认 `.ts`/`.js`，产物还得叫 `dist/index.js` |
> | 3.2 git 段 | 只做正则 | SHA-256 的 packed-refs 识别已修并用真仓库钉用例。packed-refs 只在 HEAD/ref 变化的事件里读一次（罕见），不值得加缓存与失效；`fs.watch`：3 次 stat/秒 ≈ 5 µs/秒 CPU（实测整个 provider 空闲 3 秒 1.2 ms CPU），换事件驱动要吃 macOS 上 FSEvents 的延迟与平台差异 |
> | 4.1 三组 oracle | 已做（定律经审阅批准，第 1 组措辞按审阅修订） | `test/pi-proto-adapter.oracle.ts`（3 定律）、`test/subagent-presentation.oracle.ts`（5 定律）、`test/replica-session.oracle.ts`（4 定律）。**抓到三个真缺陷**：桥——两次 `start` 后孤儿探针定时器把状态翻成 `no-host`；桥——已停止的桥对异构协议的 READY 仍回调 `unsupported`；会话——setup 在 footer 装好之后抛错时回滚不还原 footer/组件/编辑器。顺带删掉三处冗余分支。gap check：这三个源文件里归 oracle 所属函数的突变体 273 个，235 个被定律杀死；剩余 38 个见下方「gap check 遗留」。三条 open question 见下 |
> | 4.2 渲染 property 测试 | 已做 | `test/render-invariants.property.test.ts`，14 个渲染入口 × 固定种子 400 组，另用 3 个种子各 6000 组复核。**抓到 4 个真问题**（都属 B3 那一类）：gutter 折行在宽度 < 15 时超界（终止行 / 展开通知明细 / 展开 Skill 正文）、启动头宽度 < 24 不截断、展开通知标题行不截断、编辑器在 ≤ 2 列 + ZWJ emoji 上栈溢出（pi 自身编辑器的 bug，我们的 `render` 现在降级） |
> | 4.3 基准脚本 | 已做 | `scripts/bench-runtime.mjs`：加载 0.79 MB / 17.5 ms、80 条折叠结果 114 KB、稳态帧 p95 21 µs、空闲 1.2 ms CPU/3 秒；阈值定在实测值 2 倍以上 |
>
> **4.1 实施时留下的 open question（定律里以 limits 标注，待拍板）**
> 1. `pi-proto-adapter`：第三方接管了原型方法之后，安装者 `restore()` 时 marker 仍留在原型上；此后新的 `apply()` 会把 getter 交接给这个「已不在调用路径上」的 marker 而不再安装，于是该适配器处于「已 apply 但什么都不渲染」的状态。现有权威只规定了「restore 不碰接管者」。要不要让 marker 记住自己的 wrapper、在 `proto[method]` 不是它时重新安装？
> 2. `subagent-presentation`：一个请求还在等 host 应答时又来了一个「没有公共 surface」的 READY，生产代码会让旧请求的应答作废（`register()` 先递增序号，旧请求的续作被丢弃，状态停在 `unsupported`）；按定律字面，那个应答仍应算数。两种都说得通，oracle 在这之后到下一次 `start`/`stop`/被接受的应答之间不判定状态与注册数。
> 3. `replica-session`：`shutdown` 不还原 footer 与两个 widget（runtime 将被替换，留给下一个 runtime 覆盖）；`disable` 与「setup 抛错的回滚」还原。oracle 按现状建模，但这是否是想要的，没有权威。

> **gap check 遗留（所属函数内的 38 个突变体，按类）**
> - **类型强制、且被吞掉的守卫（9）**：`clearTimeout` 前的 `!== null` 判断（桥 ×3、`release` ×1——`clearTimeout(null)` 是空操作）、吞异常的 `slot`/`try` 里的 `?.`（`withdraw`、`release` ×2——突变后抛出的 `TypeError` 正好被旁边的 `catch` 吃掉）、`releaseHandle` 的状态判断 ×2（非授权应答没有 handle，突变后同样是抛了就吞）。只有窥探 `clearTimeout(null)` 才能看见，建议框架把「吞异常块里的可选调用」判为无效突变体。
> - **在 pi 生命周期里到不了的分支（11）**：`registerSubagentPresentation` 的 `settled`/`timer` 守卫（7）——桥总是传超时、内层定时器先于桥的定时器触发并先退订，所以「超时后又来应答」到不了这个函数；`release` 的 `ui.mode === "tui"`（1）——只有 TUI 会话会被 enable；`onCompactionEnd` 的 `!enabled`（3）——未启用的会话没有 spinner/hush 可停。
> - **`unref`（3）**：假时钟上看不出。
> - **无权威的文本（4）**：`enable` 回滚时的 `console.warn` 文案 ×3、握手超时的 `reason` 字符串 ×1。
> - **住在所属函数里、但属于别的契约（7）**：工具行接管的 `suspiciousYieldFlag`（`enable`）、statusline 的 `refreshStatusline`/`statuslineRefreshPending`/`onUsagePoint`（`release`、`onCompactionStart/End`）、stale-refs 槽清掉的渲染缓存（`release` ×2）、原生 footer 模式（`onCompactionStart`）。这些归渲染/statusline/接管的测试与 golden 管，不在这三组生命周期定律里。
> - **open question 1（3）**：`apply` 对「非函数 marker」的守卫。
> - **冗余标志（1）**：`release` 早退条件里 `!enabled && state === "inactive"` 的 `&&`——可达状态里两者同真同假。

日期：2026-12-08
基线：`v1.11.5`（`8fb2e2d`）
状态：已评审并实施（除 2.5 / 3.1 / 3.2(fs.watch) / 2.3(b)），4.1 的三条 open question 待拍板
性质：纯显示层内部实现与工程门禁优化（红线：不改任何工具 `execute`、不改发给模型的内容、不破坏既有 golden test 与对外行为契约）

---

## 1. 目标与量化基线

基于 `v1.11.5` 在 `pi` 宿主（`@earendil-works/pi-coding-agent` + `@earendil-works/pi-tui`，基线堆 `33.28 MB`）之上的实测数据，设定本轮三阶段定量目标：

| 指标 | 当前基线（`v1.11.5`） | 目标值 | 达成阶段 |
| --- | --- | --- | --- |
| 稳态单帧插件渲染耗时（Header + 50×`ccCall` + 状态/底栏） | `~821 µs/帧` | **`< 60 µs/帧`（提速 > 13×）** | Phase 1 |
| `PiStartupHeader.render(120)` 动画结束后单次耗时 | `449.1 µs` | **`< 3 µs`（提速 > 150×）** | Phase 1 |
| 50× 已完成 `ccCall.render(120)` 合计耗时 | `335.0 µs` | **`< 5 µs`（提速 > 60×）** | Phase 1 |
| 长会话运行态额外常驻堆（80 条折叠工具结果） | `194.1 KB` | **维持 `< 200 KB`**（回归红线） | Phase 1–3 |
| 插件静态加载堆增量（宿主之上） | `4.02 MB`（RSS `+19.8 MB`） | **`< 2.2 MB`（降 ~45%–55%）** | Phase 2 |
| 插件模块首次导入耗时 | `81.1 ms` | **`< 35 ms`（提速 > 2×）** | Phase 2 |
| 终端完全空闲时后台 `stat` 系统调用 | `3 次/秒`（180 次/分钟） | **`0 次/秒`**（事件驱动） | Phase 2 |
| 已知跨重载泄漏 / 竞态 / 卸载失效缺陷 | `4` 类未闭环 | **`0`** | Phase 1 |
| Oracle 守卫覆盖的核心状态机模块 | `2` 个文件 | **`6` 个核心模块 + 全组件渲染红线 Fuzz** | Phase 3 |

---

## 2. Phase 1：稳态提速 > 10× & 封堵剩余生命周期/竞态漏洞

**原则**：零构建体系变动、零对外 API 变化、不破任何现有 golden test。

### 2.1 `PiStartupHeader` 渲染缓存与坐标集合预编译
- **路径**：`extensions/lib/pi-startup-header.ts`（`hasCell`、`hasPiece`、`logoCellColor`、`PiStartupHeader`）
- **实现**：
  1. 将 `logoCellColor` 中每次循环执行 `cells.split(" ").includes(...)` 的 8 处硬编码坐标串提取为模块级 `ReadonlySet<string>`；`hasPiece` 的 3 组方块偏移预解析为 `readonly [number, number][]`。
  2. 在 `PiStartupHeader` 增加单槽缓存 `private cacheKey: string | null = null` 与 `private cachedLines: string[] | null = null`。
  3. `renderFrame(width)` 入口读取 `model`、`effort`、`cwd`，构造 `key = `${width}\0${this.frame}\0${model}\0${effort}\0${cwd}``；命中直接返回 `this.cachedLines`。
  4. `invalidate()` 清空 `cacheKey` 与 `cachedLines`。

### 2.2 `ccCall` 非 running 态宽度缓存
- **路径**：`extensions/lib/cc-rows.ts`（`ccCall`）
- **实现**：
  1. 当 `status !== "running"` 时，在 `ccCall` 内部持有 `const cache = createWidthCache()`，`invalidate()` 调 `cache.clear()`，`render(width)` 走 `cache.serve(width, ...)`。
  2. 当 `status === "running"` 时，因 `blinkGlyph(status, now ?? Date.now())` 随 600ms 周期翻转，不复用固定 width 缓存（或按 `(width, glyph)` 双键缓存，防止闪烁失效）。

### 2.3 热路径轻量冗余清理
- **路径**：
  - `extensions/lib/claude-tui-editor.ts`（`CodexStyleEditor.render`）：将 `isEditorBorderLine(stripAnsi(core[i]!))` 改为 `isEditorBorderLine(core[i]!)`（函数内部已剥离 ANSI）。
  - `extensions/lib/statusline-inprocess.ts`（`InProcessStatusline.rerender` / `request`）：`rerender()` 返回 `boolean` 表示 `nextLine !== this.lines[0]`；仅在输出实际变化时触发 `this.onUpdate?.()`，消除无变化的冗余 `requestRender()`。
  - `extensions/lib/replica-session.ts`（`constructor` / `onSessionStart`）：构造函数只调用一次 `loadPrefs(deps.prefsPath)` 并复用；`onSessionStart` 只调用一次 `ui.branch?.()` 并同时喂给 `usageTracker.observe` 与 `obsAdapter.resetSeenFromBranch`。

### 2.4 `SubagentPresentationBridge.dispose()` 接入与停用态过滤
- **路径**：`extensions/lib/replica-session.ts`（`SessionBridge`、`shutdown`）、`extensions/lib/subagent-presentation.ts`（`constructor`）
- **实现**：
  1. `SessionBridge` 增加可选方法 `dispose?(): void`（向后兼容既有测试 stub）。
  2. `ReplicaSession.shutdown()` 在 `release(ui)` 后调用 `this.slot(ui, "subagent-bridge-dispose", () => this.deps.bridge.dispose?.())`（`disable()` 仍只调 `stop()`，确保 `/claude-tui on` 可再次启用）。
  3. `SubagentPresentationBridge` 的 `SUBAGENT_PRESENTATION_DIAGNOSTIC_EVENT` 监听器入口增加 `if (this.state === "off") return;`。

### 2.5 `PrototypeMethodAdapter` 槽位化接管与可靠卸载
- **路径**：`extensions/lib/pi-proto-adapter.ts`（`PrototypeMethodAdapter`）
- **实现**：
  1. 将 `proto[marker]` 从单一函数升级为可控槽位对象：
     ```ts
     interface IncumbentSlot {
     	owner: PrototypeMethodAdapter;
     	getFg: () => ThemeFg | null;
     	body: PrototypeMethodAdapterOptions["body"];
     	hostMatches: PrototypeMethodAdapterOptions["hostMatches"];
     	original: ((...args: unknown[]) => unknown) | undefined;
     	wrapper: (this: never, ...args: unknown[]) => void;
     }
     ```
  2. 首次 `apply()` 安装 `wrapper` 与 `slot`，`wrapper` 始终通过 `slot.getFg` / `slot.body` / `slot.hostMatches` 动态分发。
  3. 后续实例 `apply()` 遇到已存在的 `slot` 时，接管 `slot.owner = this` 并更新 `slot.getFg`、`slot.body`、`slot.hostMatches`（同时兼容旧版函数型 marker 的平滑降级）。
  4. `restore()` 时只要 `slot.owner === this` 且 `proto[method] === slot.wrapper`，即恢复 `slot.original` 并删除 `proto[marker]`，保证任何接管者都能干净卸载。

### 2.6 `onCompactionStart` 定时器生命周期守卫
- **路径**：`extensions/lib/replica-session.ts`（`onCompactionStart`、`onCompactionEnd`、`onCompactionFailed`、`release`）
- **实现**：
  1. 新增 `private compactionHushTimer: ReturnType<typeof setTimeout> | null = null`。
  2. `hush(retries, gen)` 检查 `this.enabled && this.sessionGeneration === gen`，每次排程前清理旧 timer 并保存句柄。
  3. 在 `onCompactionEnd`、`onCompactionFailed`、`release` 中统一 `clearTimeout(this.compactionHushTimer)` 并置 `null`。

### 2.7 `StatuslineRunner` 边界清理（Oracle 守卫文件）
- **路径**：`extensions/lib/statusline.ts`（`StatuslineRunner.request`、`launch` 中 `child.on("error")`）
- **前置约束**：先按 `AGENTS.md` 在 `test/cc-status-line.oracle.ts` 补齐对应 law 并运行 `pnpm run gaps` 确认红→绿。
- **实现**：
  1. `request(input, width)`：当 `input === this.servedInput && width === this.servedWidth` 时，无论 `this.timer` 是否为 `null`，先取消 pending timer 并置 `null` 后直接返回，避免输入回退后多余 spawn `bash`。
  2. `child.on("error")`：若 `child.kill()` 抛出或子进程从未启动（如 `ENOENT` 无有效 pid），跳过 750ms `SIGKILL` 升级定时器。

---

## 3. Phase 2：静态内存 & 启动耗时减半 + 空闲系统调用清零

**原则**：源码目录 `extensions/lib/*.ts` 与全部 `test/*.test.ts` 保持原样开发体验，仅优化运行加载形态与 git 文件监听机制。

### 3.1 单文件 ESM 预打包入口 + 设置菜单惰性加载
- **路径**：`package.json`、`scripts/build.mjs`（新增）、`extensions/claude-code-tui.ts`
- **实现**：
  1. 在 `extensions/claude-code-tui.ts` 中将 `openSettingsMenu` 改为 `/claude-tui` `async handler` 内动态 `await import("./lib/settings-menu.ts")`（冷路径推迟加载）。
  2. 引入轻量打包器（如 `esbuild`，仅 `devDependencies`），新增 `scripts/build.mjs` 将 `extensions/claude-code-tui.ts` 打包为单个 `dist/claude-code-tui.mjs`（`format: "esm"`、`platform: "node"`、`external: ["@earendil-works/*", "node:*"]`、`minifySyntax: true`、`treeShaking: true`）。
  3. `package.json` 的 `pi.extensions` 指向 `["./dist"]`（同时加 `"build"` 与 `"prepack"` 脚本，并将 `dist/` 加入发布 `files`）。
  4. **兼容性校验**：打包前先用真实 `pi`（`jiti` `moduleCache: false`）验证单文件 `.mjs` 加载、`/reload` 幂等性、`Symbol.for` 全局槽位、以及动态 `import()` 解析路径。

### 3.2 `git-segment-provider.ts` 事件驱动化与 `packed-refs` 缓存
- **路径**：`extensions/lib/git-segment-provider.ts`（`watchEntry`、`watchBranchRef`、`refExists`、`dispose`）
- **实现**：
  1. 默认优先用 `fs.watch(entry.gitDir, { persistent: false })` 监听 `.git` 目录（按事件 `filename` 过滤 `HEAD` / `index`），捕获原子 rename 替换，空闲期 `0` 轮询唤醒；仅在 `fs.watch` 抛出（如网络盘、inotify 上限）或 unborn 分支等待首次创建 ref 时降级到 `fs.watchFile`（保留具体 listener 传给 `unwatchFile`）。
  2. `refExists` 对 `packed-refs` 增加按 `(commonDir, mtimeMs)` 缓存的 `Set<string>`，避免大仓库每次切分支全量同步读盘；正则去掉 `#?` 并兼容 SHA-256（`[0-9a-f]{40,64}`）。
  3. `dispose()` 统一关闭 `FSWatcher` 与降级 `watchFile`。

---

## 4. Phase 3：确定性可靠性门禁（Oracle 扩面 + 全组件 Fuzz + 性能基线）

### 4.1 扩充 3 组核心状态机 Oracle
复用仓库已安装的 `@tanstack/oracles` 与 `fast-check`，按 `AGENTS.md` 的 oracle 流程逐步落地：
1. **`test/replica-session.oracle.ts`**（守卫 `extensions/lib/replica-session.ts` + `run-state.ts`）：
   - 生成随机操作序列（`onSessionStart`、`enable`、`disable`、`shutdown`、`onCompactionStart/End/Failed`、`onUsagePoint`、`setFooterMode`、`setStatusline`、模拟 `setup` 中途抛错）。
   - 核心 Law：非 `active` 态下活跃定时器数必为 `0`、statusline 子进程必已 dispose、任意 `setup` 抛错后必完整回滚到 `inactive`、`renderStatusRow`/`renderFooterRows` 永不抛异常。
2. **`test/core-bus-bridge.oracle.ts`**（守卫 `extensions/lib/core-bus.ts` + `subagent-presentation.ts`）：
   - 生成随机 bus 替换、`onChange` 抛错、乱序通知 ID、并发 `start`/`stop`/`READY`/`REGISTER` 延迟回包。
   - 核心 Law：单次 `start()` 至多激活 1 个 handle；`stop()` 后任何晚到 handle 必被 `dispose()`；同 ID 通知至多投递 1 次；`shutdown`/`close` 后零残留 listener。
3. **`test/proto-adapter.oracle.ts`**（守卫 `extensions/lib/pi-proto-adapter.ts`）：
   - 生成多实例任意交错 `apply`/`restore`、host 形状不匹配、`body` 抛错、`original` 抛错序列。
   - 核心 Law：全部实例 `restore()` 后原型方法与初始 `original` 引用严格相等（`===`）；每次调用 `original` 执行次数符合降级契约（无双调）。

### 4.2 全组件渲染红线 Property Test
- **路径**：`test/render-invariants.property.test.ts`（新增）
- **实现**：使用 `fast-check` 生成极端宽度（`1..200`）、CJK 宽字符、组合 Emoji、截断/畸形 ANSI & APC 序列、空对象/缺字段输入，覆盖以下全部渲染入口：
  - `PiStartupHeader.render`
  - `ccCall`、`ccThenRunCall`、`ccResult`、`packedEventRows`
  - `ccTerminalRows`、`noticeEntryRows`、`bgTaskRows`
  - `cc-skill-row`（折叠与展开）、`drawCcFleetFrame`、`drawCcAsyncFrame`、`CodexStyleEditor.render`
- **统一断言**：
  1. 永不抛出未捕获异常（红线 1）；
  2. 对所有返回行满足 `visibleWidth(line) <= width`（当 `width >= 1`，防止 `pi-tui` 主屏越界崩溃）。

### 4.3 运行时性能与内存回归基准脚本
- **路径**：`scripts/bench-runtime.mjs`（新增）
- **输出与阈值**：以 `node --expose-gc scripts/bench-runtime.mjs` 运行，自动打印并校验 4 项指标：
  1. 静态加载堆增量（Phase 2 后 `< 2.5 MB`）与导入耗时（`< 40 ms`）；
  2. 80 条折叠工具结果额外常驻堆（`< 250 KB`）；
  3. 稳态单帧渲染耗时（Header + 50×`ccCall` + 状态/底栏，`< 100 µs/帧`）；
  4. 空闲 3 秒内 `git-segment-provider` 无多余 `stat` 轮询唤醒。

---

## 5. 分阶段验收标准

### 通用底线（每个 Phase 合并前必过）
```bash
pnpm run check
pnpm test
pnpm run test:oracles
```
（凡改动 `extensions/lib/cc-status-line.ts` 或 `extensions/lib/statusline.ts`，额外必须通过 `pnpm run gaps` 且以 `oracle-gaps: done` 零未解释 gap 结束；凡改动 statusline / git provider，额外跑 `node scripts/bench-statusline.mjs`。）

### Phase 1 验收标准
- [ ] `PiStartupHeader.render(120)` 动画结束后 1000 次调用平均耗时 `< 3 µs`（基线 `449.1 µs`）。
- [ ] 50 条已完成 `ccCall.render(120)` 合计耗时 `< 5 µs`（基线 `335.0 µs`）。
- [ ] 单测覆盖：`PiStartupHeader` 缓存命中与失效、`ccCall` 缓存命中与 running 态闪烁、`SubagentPresentationBridge` `shutdown` 解绑监听器与停用态屏蔽诊断、`PrototypeMethodAdapter` 多实例接管后 `body` 切换与 `restore()` 还原、`onCompactionStart` 在 `release()` 后零残留定时器。
- [ ] 全部既有 golden test（`test/cc-rows.golden.test.ts`）零 diff。

### Phase 2 验收标准
- [ ] `pi` 真机加载 `dist/claude-code-tui.mjs` 完整跑通 `docs/manual-verification.md`（含 `/reload`、`/claude-tui` 面板、会话切换）。
- [ ] 静态加载堆增量 `< 2.2 MB`（基线 `4.02 MB`），首次导入耗时 `< 35 ms`（基线 `81.1 ms`）。
- [ ] `git-segment-provider` 在本地 macOS/Linux 仓库走 `fs.watch` 路径（空闲 `0` 次轮询），并在 `fs.watch` 抛错的模拟单测中无缝降级 `watchFile`；`packed-refs` 缓存命中且支持 SHA-256 仓库。

### Phase 3 验收标准
- [ ] 3 组新 Oracle 在 `pnpm run gaps` 下全部通过，无 skip / 无削弱断言。
- [ ] `test/render-invariants.property.test.ts` 在默认 seed 与随机 seed 下全绿，零越界行、零未捕获异常。
- [ ] `node --expose-gc scripts/bench-runtime.mjs` 4 项硬指标全部达标，并纳入发布前检查清单。

---

## 6. 非目标（明确不做）

- **不改工具 `execute` 与模型上下文**：严守 `AGENTS.md` 纯显示层红线。
- **不做 `statusline-default-script.ts` 异步懒加载**：仅 4.1 KB，强行异步化会引入 `ensureStatuslineRunner()` 竞态。
- **不在 Phase 1 改动 `ccResult` 已达标的流式内存架构**：`v1.11.5` 已将 80 条工具结果常驻堆压至 `194 KB`，仅作为回归红线守护，不再过度复杂化。
