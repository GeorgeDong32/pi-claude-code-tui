# 代码审查与优化方案（2026-12-06）

> **核验结果（2026-12-06，逐条对代码复核，每条修复都有先红后绿的用例）**
>
> | 编号 | 结论 | 落点 |
> | --- | --- | --- |
> | B1 B2 B3 B4 B6 B7 B8 R1 R4 | 属实，已修 | `ac94bf94` `5f24a119` `2da6ab2d` `5019097e` `522e7949` `3ce35ca5` `de2b40e1` `e2e104e1`（B6 在 `5f24a119`，B3 含一处 golden 变更：20 列下 `... +2 lines` 行截到行宽） |
> | P1 | 部分属实，已做（隐藏行只计数，与逐行折行逐字节一致） | `60fab61f`；5000 行代码输出 1.47ms → 0.13ms，每行都需折行的输出无变化 |
> | R2 | 不属实 | pi 跟踪 `pi.events.on` 的订阅并在 runtime invalidate 时退订；每个 `session_shutdown` 路径都紧跟 invalidate |
> | B5 | 真实生命周期里到不了 | `/reload` 先对旧 runtime 发 `session_shutdown`（旧实例已 restore）再装新实例；槽位重设计会引入新的所有权问题 |
> | R3 | 不值得 | 每秒 3 次 `stat` 成本可忽略；`fs.watch` 有平台差异且与 README 的 watchFile 描述冲突 |
> | P2 P3 P4 | 实测可忽略 | 启动头 `render` 15µs/帧、`readHostState()` 0.18µs、statusline JSON 往返 1.75µs；`requestRender` 由 pi-tui 合并 |
>
> 下文为原始报告，未改动。

对 `@georgedong32/pi-claude-code-tui`（`extensions/` 全量模块）进行只读审查，聚焦**明确缺陷（Bug）**、**资源占用与泄漏**、**渲染热路径与 CPU 效率**三类问题，并在每个问题下方给出可直接落地的修改方案与验证要点。

> 约束提示（见 `AGENTS.md`）：
> - `extensions/lib/cc-status-line.ts` 与 `extensions/lib/statusline.ts` 归 `@tanstack/oracles` 守卫，修改前需先跑/更新 oracle 与 `pnpm run gaps`。
> - `extensions/lib/cc-rows.ts` 渲染输出由 `test/cc-rows.golden.test.ts` 逐字节锁定，凡涉及视觉/行数口径变化须同步更新 golden。

## 总览与建议修复顺序

| 编号 | 类别 | 问题简述 | 影响面 | 优先级 |
| --- | --- | --- | --- | --- |
| B1 | Bug / 竞态 | `SubagentPresentationBridge` 启动双重注册 + `stop()` 泄漏 handle | subagent 面板 | P0 |
| B2 | Bug / 时序 | `refreshStatuslineCoalesced` 吞掉 `agent_settled` 最终用量 | statusline 准确性 | P0 |
| R1 | 资源 / 内存泄漏 | `installFatalExitDump` 闭包永久保活首个 `ReplicaSession` | `/reload` / 切会话 | P0 |
| R2 | 资源 / 监听器泄漏 | `SubagentPresentationBridge.dispose()` 未调用，`pi.events` 监听残留 | `/reload` / 切会话 | P0 |
| B3 | Bug / 越界 | 窄终端或展开态多处未按 `width` 截断，可能触发 pi-tui 异常 | 窄分屏稳定性 | P1 |
| B4 | Bug / 跨实例 | `git-segment-provider` 调用无 listener 的 `unwatchFile` | 多实例 / 同仓多 cwd | P1 |
| P1 | 性能 / 渲染热路径 | `ccResult` 折叠态对全量输出做 `wrapTextWithAnsi` 与 `renderDiff` | 大输出 / resize 卡顿 | P1 |
| P2 | 性能 / 渲染热路径 | `PiStartupHeader.render()` 无缓存且每帧 56 次 `.split(" ")` | 全程高频重绘 CPU | P1 |
| B5 | Bug / 补丁卸载 | `PrototypeMethodAdapter` 遇 incumbent 时 `restore()` 失效且不更新闭包 | 禁用 / 热重载 | P1 |
| B6 | Bug / 路径一致 | statusline 硬编码 `process.cwd()` 而非 `ui.cwd` | 非进程 cwd 会话 | P2 |
| B7 | Bug / 并发安全 | `savePrefs()` 固定临时文件 `${path}.tmp` 多进程写冲突 | 多终端并行 | P2 |
| B8 | Bug / 潜伏 | `cc-api-error-row.ts` 中 `theme.bold` 错写成 `fg("bold", s)` | 潜伏样式/异常 | P2 |
| R3 | 资源 / 系统调用 | `git-segment-provider` 用 `watchFile` 每秒轮询 3 个文件 | 空闲 CPU / syscall | P2 |
| R4 | 资源 / 定时器 | `CodexStyleEditor` 失焦后 530ms 定时器持续空转 | 空闲唤醒 | P2 |
| P3 | 性能 / 热路径 | 单帧重复 `hostState()`、无意义 JSON 往返、冗余 `requestRender()` | 高频渲染开销 | P2 |
| P4 | 性能 / 轻量冗余 | 重复 `loadPrefs`、`ui.branch()`、`stripAnsi` 及多余 debounce | 启动与单帧开销 | P3 |

---

## 一、明确 Bug

### B1. `SubagentPresentationBridge` 每次 `start()` 触发双重注册，且 `stop()` 竞态泄漏 host handle

- **位置**：`extensions/lib/subagent-presentation.ts`（`SubagentPresentationBridge`：`constructor`、`probeAndRegister`、`register`）
- **问题说明**：
  1. `start()` 将 `this.state` 设为 `"registering"` 并调用 `probeAndRegister()`；后者调用 `probeSubagentPresentation()` 发出 `SUBAGENT_PRESENTATION_PROBE_EVENT`。当 host 回复 `SUBAGENT_PRESENTATION_READY_EVENT` 时，`probeSubagentPresentation` 的临时监听器与 `constructor` 中常驻的 `READY_EVENT` 监听器**同时收到同一条消息**，导致并发触发两次 `register()`。
  2. `register()` 在 `await registerSubagentPresentation(...)` 返回后，若期间调用了 `stop()`（`this.state === "off"`），函数直接 `return`，**没有调用 `result.handle.dispose()`**，刚激活的注册句柄在 host 侧泄漏。

#### 修改方案

1. 在 `SubagentPresentationBridge` 增加单调递增的 `private regGeneration = 0` 与 `private probing = false`（或直接在 `probeAndRegister` 阶段由常驻监听器统一接管，不再在 `probeSubagentPresentation` 里重复订阅 `READY_EVENT`）。
2. 更简洁的做法：`start()` 只置状态并直接发出 `PROBE_EVENT` + 启动超时定时器，由 `constructor` 中唯一的 `READY_EVENT` 监听器统一收到后进入 `register(ready)`；若超时前未收到 `READY_EVENT`，则切到 `"no-host"`。这样彻底消除双订阅。
3. 在 `register(ready)` 中使用 generation 守卫，并在过期或 `state === "off"` 时主动释放新拿到的 handle：

```ts
private async register(ready: SubagentPresentationReadyPayload): Promise<void> {
	const gen = ++this.regGeneration;
	const surfaces = Object.fromEntries(
		Object.entries(this.options.surfaces).filter(([s]) =>
			ready.surfaces.includes(s as SubagentPresentationSurface),
		),
	);
	if (!Object.keys(surfaces).length) {
		this.setStatus("unsupported");
		return;
	}
	const result = await registerSubagentPresentation({
		events: this.options.events,
		identity: this.options.identity ?? "cc-tui",
		surfaces: surfaces as SubagentPresentationSurfaces,
		session: ready.session ?? this.session,
		runtimeGeneration: ready.runtimeGeneration,
		timeoutMs: this.options.handshakeTimeoutMs ?? 250,
	});
	const activated = result.status === "activated" || result.status === "replaced";
	if (this.state === "off" || gen !== this.regGeneration) {
		if (activated) {
			try { result.handle.dispose(); } catch {}
		}
		return;
	}
	if (activated) {
		this.withdraw();
		this.handle = result.handle;
		this.setStatus("active");
	} else if (result.status === "not-ready") {
		this.withdraw();
		this.setStatus("registering");
	} else {
		this.setStatus("unsupported");
	}
}
```

4. 在 `stop()` 中递增 `this.regGeneration++` 并清理 probe 超时定时器。
5. **验证**：在 `test/subagent-presentation.test.ts` 新增用例：
   - `start()` 后 host 同步回发 `READY_EVENT`，断言 `REGISTER_EVENT` 只发出 **1 次**。
   - `register()` 等待回包期间调用 `stop()`，随后回包返回 `{ status: "activated", handle }`，断言 `handle.dispose()` 被调用且 `bridge.status() === "off"`。

---

### B2. `refreshStatuslineCoalesced()` 吞掉同 tick 内的 `agent_settled` 最终用量

- **位置**：`extensions/lib/replica-session.ts`（`onUsagePoint`、`refreshStatuslineCoalesced`）
- **问题说明**：
  - 当前逻辑在第一次调用时立即执行 `this.refreshStatusline()` 并设 `statuslineSuppressRefresh = true`，在 `setImmediate` 触发前的后续调用直接 `return` 丢弃。
  - `message_end` 在消息写入 branch 前触发（用量滞后 1 条），`agent_settled` 在写入后触发（最终准确值）。两者在同一 tick 连续触发时，`message_end` 先刷出旧值，`agent_settled` 被直接丢弃，statusline 会停留在滞后数据。

#### 修改方案

改为 trailing-edge 合并（或 leading + trailing 补刷），并在 `release()` 时清理句柄：

```ts
private statuslineRefreshPending = false;
private statuslineRefreshTimer: ReturnType<typeof setImmediate> | null = null;

private refreshStatuslineCoalesced(): void {
	if (this.statuslineRefreshTimer) {
		this.statuslineRefreshPending = true;
		return;
	}
	this.refreshStatusline();
	this.statuslineRefreshTimer = setImmediate(() => {
		this.statuslineRefreshTimer = null;
		if (!this.statuslineRefreshPending || !this.enabled) {
			this.statuslineRefreshPending = false;
			return;
		}
		this.statuslineRefreshPending = false;
		this.refreshStatusline();
	});
}
```

在 `release()` 中同步清理：

```ts
if (this.statuslineRefreshTimer) {
	clearImmediate(this.statuslineRefreshTimer);
	this.statuslineRefreshTimer = null;
	this.statuslineRefreshPending = false;
}
```

- **验证**：在 `test/replica-session.test.ts` 新增用例：同一 tick 内先触发 `onUsagePoint("message_end", ctx1)`（旧用量），再触发 `onUsagePoint("agent_settled", ctx2)`（新用量），等待 `setImmediate` 后断言 `statuslineSource.request` 最终收到了 `ctx2` 的用量。

---

### B3. 窄终端 / 展开态多处渲染行未保证宽度 `<= width`

- **位置**：
  - `extensions/lib/cc-skill-row.ts`（`row.render`）
  - `extensions/lib/cc-rows.ts`（`ccCall`、`ccResult`）
- **问题说明**：
  - `pi-tui` 主屏在渲染行宽大于终端列数时会直接抛异常。
  - `cc-skill-row.ts` 展开态直接返回 `` `${head}${name})${RESET}` `` 未截断；折叠态 `avail = Math.max(1, ...)` 在极窄宽度下也会超宽。
  - `cc-rows.ts` 中 `ccCall` 的 `Math.max(1, ...)` 以及 `ccResult` 的 `Read N lines (ctrl+o to expand)`、`Read image (...)`、`(no content)`、`... +N lines (ctrl+o to expand)` 均未做最终 `truncateToWidth(..., width, "")`。

#### 修改方案

1. `cc-skill-row.ts`：
   - 展开态改为 `[truncateToWidth(`${head}${name})${RESET}`, width, "…")]`。
   - 折叠态对最终拼接串再包一层 `truncateToWidth(..., width, "…")` 兜底。
2. `cc-rows.ts`：
   - `ccCall` 返回前用 `truncateToWidth(`${head}${shown})${RESET}`, width, "…")` 兜底（正常宽度下无变化，不破 golden）。
   - `ccResult` 中 4 处单行拼接（`... +N lines`、`Read image`、`Read N lines`、`(no content)`）均包 `truncateToWidth(..., width, "…")`。
3. **验证**：在 `test/cc-skill-row.test.ts` 与 `test/cc-rows.golden.test.ts` 补充窄宽度（如 `width = 10`、`width = 20`）断言 `lines.every((l) => visibleWidth(l) <= width)`，同时确保原有 golden 零 diff。

---

### B4. `git-segment-provider.ts` 调用无 listener 的 `unwatchFile(path)`

- **位置**：`extensions/lib/git-segment-provider.ts`（`RepoEntry`、`watchBranchRef`、`watchEntry`、`dispose`）
- **问题说明**：Node.js 的 `fs.unwatchFile(path)` 不传第二个 `listener` 参数会移除进程内**所有**监听该文件的回调，影响同进程其他实例或同仓多 cwd。

#### 修改方案

1. 在 `RepoEntry` 中保存具体的 listener 引用：
   - `headListener: (cur: Stats, prev: Stats) => void`
   - `indexListener: (cur: Stats, prev: Stats) => void`
   - `refListener: ((cur: Stats, prev: Stats) => void) | null`
2. 所有 `unwatchFile(path)` 改为 `unwatchFile(path, listener)`。
3. **验证**：在 `test/git-segment-provider.test.ts` 创建两个指向同一 repo 的 provider，销毁其中一个后验证另一个仍能感知分支切换。

---

### B5. `PrototypeMethodAdapter` 遇 incumbent 时 `restore()` 失效且不更新非 `fg` 闭包

- **位置**：`extensions/lib/pi-proto-adapter.ts`（`PrototypeMethodAdapter.apply` / `restore`）
- **问题说明**：当 `proto[marker]` 已有前实例函数时，`apply()` 只执行 `incumbent(getFg)` 后返回，`this.wrapper` 保持 `undefined`；后续该实例 `restore()` 静默跳过，且 `noticeTaps` 等依赖 `body` 闭包内 `session` 引用的补丁仍绑定在旧实例上。

#### 修改方案

将 `proto[marker]` 存为一个可控槽位对象（而非仅更新 `getFg` 的函数）：

```ts
interface IncumbentSlot {
	update(getFg: () => ThemeFg | null, body: PrototypeMethodAdapterOptions["body"]): void;
	restore(): void;
}
```

- 首次安装时挂上 `wrapper` 与 `IncumbentSlot`，`wrapper` 始终读取 `slot.currentBody` 与 `slot.currentFg`。
- 若再次 `apply()` 遇到 `incumbent` 槽位：调用 `incumbent.update(getFg, this.options.body)` 接管回调与 `fg`，并记录 `this.attachedSlot = incumbent`。
- `restore()` 时无论自己是首装者还是接管者，只要当前仍处于活跃接管态就调用 `slot.restore()` 恢复 `original` 并删除 `proto[marker]`。
- **验证**：在 `test/pi-proto-adapter.test.ts` 补充“实例 A `apply()` → 实例 B `apply()` → 验证调用进入实例 B 的 `body` → 实例 B `restore()` → 验证原型恢复为 `original`”用例。

---

### B6. statusline 使用 `process.cwd()` 而非 `ui.cwd`

- **位置**：`extensions/lib/replica-session.ts`（`ensureStatuslineRunner`、`buildStatuslineInput`）
- **问题说明**：`this.headerCwd` 已正确取 `ui.cwd ?? process.cwd()`，但 `InProcessStatusline` 和 `buildStatuslineInput` 仍写死 `process.cwd()`；同时 `StatuslineRunner.launch()` 也固定用 `cwd: process.cwd()`。

#### 修改方案

1. `ensureStatuslineRunner()` 传入 `new InProcessStatusline({ cwd: this.headerCwd })`，`StatuslineRunner` 支持可选 `cwd?: string`（默认 `process.cwd()`）并由 `ReplicaSession` 传入 `this.headerCwd`。
2. `buildStatuslineInput()` 改为 `cwd: this.headerCwd`。
3. 注意：若修改 `extensions/lib/statusline.ts`，需先按 `AGENTS.md` 检查 `test/cc-status-line.oracle.ts` 与 `pnpm run gaps`。

---

### B7. `savePrefs()` 固定临时文件名 `${path}.tmp` 多进程写冲突

- **位置**：`extensions/lib/prefs.ts`（`savePrefs`）
- **问题说明**：多进程并发保存偏好时会争抢同一个 `${path}.tmp` 导致 `renameSync` 失败或写入截断。

#### 修改方案

使用进程唯一临时名，并在写失败时尽力清理残留临时文件：

```ts
const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
try {
	writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`);
	renameSync(tmp, path);
} catch {
	try { unlinkSync(tmp); } catch {}
}
```

- **验证**：`test/prefs.test.ts` 补充并发调用 `savePrefs` 不丢数据、不留 `.tmp` 垃圾文件的测试。

---

### B8. `cc-api-error-row.ts` 中 `theme.bold` 错写成 `fg("bold", s)`

- **位置**：`extensions/lib/cc-api-error-row.ts`（`adapter.body`）
- **问题说明**：`bold: (s) => fg("bold", s)` 将样式名当成了颜色 token 传给 `theme.fg`。

#### 修改方案

改用 `cc-style.ts` 已有的 `BOLD` / `BOLD_OFF`：

```ts
import { BOLD, BOLD_OFF, GUTTER } from "./cc-style.ts";
// ...
const theme: CCTheme = {
	fg: (c, s) => fg(c, s),
	bold: (s) => `${BOLD}${s}${BOLD_OFF}`,
};
```

---

## 二、资源占用与泄漏

### R1. `installFatalExitDump` 闭包永久保活首个 `ReplicaSession`

- **位置**：`extensions/claude-code-tui.ts:120`、`extensions/lib/cc-notices.ts:365`
- **问题说明**：`installFatalExitDump(() => session.notices)` 借助 `EXIT_DUMP_SLOT` 全进程只注册一次 `process.once("exit", ...)`，但闭包捕获了首次创建的 `session`，在 `/reload` 或 session switch 后阻止首个 `ReplicaSession` 及其全部协作者被 GC。

#### 修改方案

在 `extensions/claude-code-tui.ts` 中直接传入 `sharedNoticeCenter`（它本身就是 `globalThis` 单例，不需要经过 `session`）：

```ts
import { sharedNoticeCenter, ... } from "./lib/cc-notices.ts";
// ...
installFatalExitDump(sharedNoticeCenter);
```

- **验证**：无需改动 `installFatalExitDump` 签名，现有 `test/cc-notices.test.ts` 全绿即可。

---

### R2. `SubagentPresentationBridge.dispose()` 从未被调用，事件总线监听器泄漏

- **位置**：`extensions/claude-code-tui.ts`、`extensions/lib/replica-session.ts`（`SessionBridge`、`shutdown`）、`extensions/lib/subagent-presentation.ts`
- **问题说明**：`ReplicaSession.release()` / `shutdown()` 只调用 `bridge.stop()`，从未调用 `bridge.dispose()`；`constructor` 注册在 `pi.events` 上的两个监听器永不解绑，且 `DIAGNOSTIC_EVENT` 回调不检查 `this.state !== "off"`。

#### 修改方案

1. 在 `SessionBridge` 接口补上可选的 `dispose?(): void`（保持对已有测试 mock 的向后兼容）。
2. 在 `ReplicaSession.shutdown()` 中调用 `this.slot(ui, "subagent-bridge-dispose", () => this.deps.bridge.dispose?.())`（注意：`disable()` 后用户可能再 `enable()`，所以 `disable()` 保持 `stop()`，仅在进程/扩展卸载的 `shutdown()` 中 `dispose()`）。
3. 在 `SubagentPresentationBridge` 的 `DIAGNOSTIC_EVENT` 监听回调中增加 `if (this.state === "off") return;` 守卫，避免已停用实例仍打印告警。
4. **验证**：在 `test/replica-session.test.ts` 与 `test/subagent-presentation.test.ts` 验证 `shutdown()` 后监听器被移除且停用态不触发 `onDiagnostic`。

---

### R3. `git-segment-provider.ts` 以 1s 间隔轮询 3 个文件

- **位置**：`extensions/lib/git-segment-provider.ts`（`watchEntry`、`watchBranchRef`）
- **问题说明**：每个仓库对 `HEAD`、`index`、`refs/heads/<branch>` 挂 3 个 `fs.watchFile({ interval: 1000 })`，Node.js 底层每秒触发 3 次 libuv `stat` 轮询，终端完全空闲时也在持续唤醒。

#### 修改方案

1. **优先方案（事件驱动 + 降级）**：用 `fs.watch(gitDir, { persistent: false })` 监听 `.git` 目录本身（能安全捕获 `HEAD` 和 `index` 的原子重命名替换，macOS FSEvents / Linux inotify 零空闲唤醒）；仅对 unborn 分支（`branch.startsWith("No commits yet on ")`）在首提交前短时监听 `refs/heads` 目录，一旦 ref 存在即切回 `gitDir` 监听。`fs.watch` 抛错（如网络盘/inotify 上限）时再降级到 `fs.watchFile`。
2. **保守方案（零行为风险）**：若需完全保留 `watchFile` 语义，可将默认 `watchIntervalMs` 从 `1000` 调整为 `2500`–`3000`（`poke()` 本身就会在用户交互时触发刷新），并将 `index` 的监听合并进 `poke()` 的 TTL 检查（或仅在 `index` mtime 变化时标脏），把空闲 syscall 降低 60%–80%。
3. **额外小优化**：`refExists()` 读 `packed-refs` 时可按 `mtimeMs` 缓存解析结果，且正则兼容 SHA-256（`[0-9a-f]{40,64}`）并去掉误匹配的 `#?`。

---

### R4. `CodexStyleEditor` 失焦后 530ms 定时器持续空转

- **位置**：`extensions/lib/claude-tui-editor.ts`（`CodexStyleEditor.ensureBlink`）
- **问题说明**：失焦后定时器虽然不调 `requestRender()`，但 `setInterval(..., 530)` 仍全程每 530ms 唤醒事件循环。

#### 修改方案

重写 `focused` 的 getter/setter（委托给父类或同步父类属性）：
- `focused = true` 时启动 `blinkTimer`（若未释放）；
- `focused = false` 时 `clearInterval(this.blinkTimer)`、`this.blinkTimer = undefined`、`this.blinkOn = true`。
- **验证**：在 `test/claude-tui-editor.test.ts` 验证失焦后定时器已停止、重新聚焦后恢复闪烁。

---

## 三、渲染热路径与 CPU 效率优化

### P1. 折叠态 `ccResult` 对全量输出做 `wrapTextWithAnsi` 与 `renderDiff`

- **位置**：`extensions/lib/cc-rows.ts`（`ccResult` -> `renderRows` / `emit`）
- **问题说明**：
  - 折叠态只显示 2 行 + `... +N lines`，但当前会先对全部数千行输出执行 `paint` + `wrapTextWithAnsi` 折行，再 `slice(0, 2)` 丢弃其余行。
  - `edit` 工具的 `renderDiff(diff)` 写在 `renderRows(width)` 内部，每次终端 resize 击穿 `wrapCache` 时都会重跑完整 diff 高亮。

#### 修改方案

1. **缓存与宽度无关的预处理**（零视觉变化，不破 golden）：
   - 在 `ccResult` 闭包顶层惰性缓存 `output`/`lines` 与 `edit` 的 `renderDiff(diff).split("\n")`，避免 resize 时重复 `textOfResult`、`split("\n")` 和 `renderDiff`。
2. **折叠态提前剪枝**（需确认 `+N lines` 口径是否允许微调）：
   - **完全保持物理行数口径（零 golden 变化）**：前 `MAX_RESULT_ROWS` 条物理行正常调用 `wrapTextWithAnsi` 生成实际字符串；一旦物理行累计超过 `MAX_RESULT_ROWS`，后续逻辑行**不再执行 `paint` 和 `wrapTextWithAnsi`**，改为快路径计数：对无 ANSI 的纯文本行直接按 `Math.max(1, Math.ceil(visibleWidth(line) / wrapW))`（或 ASCII 快路径 `Math.ceil(line.length / wrapW)`）累加隐藏行数，避免为数千条被丢弃的行分配 ANSI 包装与切分后的子串数组。
   - **若允许改为逻辑行数口径**：直接只折前 `MAX_RESULT_ROWS` 条逻辑行，隐藏行数用 `logicalLines.length - consumedLogical`（需同步更新 `test/cc-rows.golden.test.ts`）。
3. **顺带优化 `ccCall`**：对非 running 状态（`status !== "running"`，占历史记录 99%）加上 `createWidthCache()`，避免每次全局重绘重算 `visibleWidth(head)` 和 `truncateToWidth`。

---

### P2. `PiStartupHeader.render()` 无缓存且每帧 56 次 `.split(" ")`

- **位置**：`extensions/lib/pi-startup-header.ts`（`hasCell`、`hasPiece`、`logoCellColor`、`piLogoFrame`、`renderFrame`）
- **问题说明**：开场动画 2.7s 结束后画面静止，但此后每次 spinner（5 FPS）、光标闪烁或按键重绘都会重跑 7×8 网格（56 次 `cells.split(" ").includes(...)` 分配短命数组）和 12 行 `visibleWidth`/`truncateToWidth`。

#### 修改方案

1. 模块级将所有坐标表预编译为 `ReadonlySet<string>`（例如 `const BRAND_CELLS = new Set(["3,2", "3,3", ...])`），`hasPiece` 改为预解析的 `readonly [number, number][]` 元组，彻底消除循环内 `.split()` 和 `Number()` 转换。
2. 在 `PiStartupHeader` 增加单槽缓存：

```ts
private cacheKey: string | null = null;
private cachedLines: string[] | null = null;
```

在 `renderFrame(width)` 入口先读取 `model`、`effort`、`cwd`，拼接 `key = `${width}\0${this.frame}\0${model}\0${effort}\0${cwd}``；命中时直接返回 `this.cachedLines`，`invalidate()` 时清空缓存。
3. **验证**：`test/pi-startup-header.test.ts` 验证同参数连续 `render()` 返回缓存结果，参数变化或 `invalidate()` 后重新计算。

---

### P3. 单帧重复 `hostState()`、无意义 JSON 往返与冗余 `requestRender()`

- **位置**：`extensions/lib/replica-session.ts`（`renderStatusRow`、`renderFooterRows`、`collectFrame`、`buildStatuslineInput`）、`extensions/lib/statusline-inprocess.ts`（`request`、`rerender`）
- **问题说明**：
  1. 同一帧内 `renderStatusRow` 与 `renderFooterRows` 各自调用 `collectFrame()` → `hostState()`，重复读取 `globalThis`、遍历 bg-shell `Map`、计算 `selectDisplayUsage`。
  2. `InProcessStatusline` 路径先 `JSON.stringify` 再同步 `JSON.parse`。
  3. `InProcessStatusline.request()` 末尾无条件触发 `this.onUpdate?.()`（即 `requestRender()`），在 `renderFooterRows` 宽度变化路径里不仅当前帧马上会读最新 `lines`，而且即使 `lines` 未变化也会多排一次重绘。

#### 修改方案

1. **避免 `InProcessStatusline` 冗余重绘**：在 `rerender()` 中比较 `nextLine === this.lines[0]`，仅在输出实际变化时才返回 `true`；`request()` 中如果处于同步调用方即将立即渲染的路径（或 `nextLine` 未变），不调用 `this.onUpdate?.()`（`onSegmentChange` 异步回调时仍按变化触发 `this.onUpdate?.()`）。
2. **消除进程内 JSON 往返**：为 `InProcessStatusline` 增加结构化入参方法（或让 `StatuslineSource` 支持 `requestStructured?(payload, width)`），`ReplicaSession` 仅在走外部子进程 `StatuslineRunner` 时才 `JSON.stringify`。
3. **单帧复用 `hostState`（可选）**：`renderStatusRow` 与 `renderFooterRows` 在 `pi-tui` 同一 render pass 中紧邻执行，可用微任务失效的短缓存（`queueMicrotask(() => { this.frameHostCache = null; })`）让两处共享同一次 `hostState()` 读取。

---

### P4. 其余轻量冗余

- **位置与改法**：
  1. `extensions/lib/replica-session.ts`（`constructor`）：将 `const initial = loadPrefs(deps.prefsPath)` 提到前面，复用于 `noticeCenter.setMode(...)`，避免构造时连续两次同步读盘。
  2. `extensions/lib/replica-session.ts`（`onSessionStart`）：先取一次 `const branch = ui.branch?.() ?? []`，分别传给 `usageTracker.observe(branch)` 与 `obsAdapter.resetSeenFromBranch(branch)`。
  3. `extensions/lib/claude-tui-editor.ts`（`CodexStyleEditor.render`）：将 `isEditorBorderLine(stripAnsi(core[i]!))` 改为 `isEditorBorderLine(core[i]!)`（`isEditorBorderLine` 内部已调用 `stripAnsi`）。
  4. `extensions/lib/statusline.ts`（`StatuslineRunner.request`）：若 `input === this.servedInput && width === this.servedWidth`，即使 `this.timer !== null` 也应先 `clearTimeout(this.timer); this.timer = null;` 再直接 `return`，避免已回退到当前值时仍多余 spawn 一次 `bash`（注意该文件归 oracle 守卫，改动需同步过 `pnpm run gaps`）。

---

## 四、落地后的验证清单

按 `AGENTS.md` 基线执行：

```bash
pnpm run check
pnpm test
pnpm run test:oracles
pnpm run gaps                # 若改动了 cc-status-line.ts 或 statusline.ts
node scripts/bench-statusline.mjs  # 若改动了 statusline / git-segment-provider
```
