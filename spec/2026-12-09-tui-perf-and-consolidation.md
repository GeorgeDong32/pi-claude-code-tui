# Spec: TUI Performance Optimization, Cleanup & Module Consolidation (Zero Visual Regression)

- **Date**: 2026-12-09
- **Package**: `@georgedong32/pi-claude-code-tui`
- **Status**: Reviewed; only §3.2's two safe leftovers and one stale read were implemented (see the table below)

> **评审与实施结果（2026-12-09；下文为原始 spec，未改动）**
>
> | 节 | 结论 | 依据（本机实测，pi 1.8.0） |
> | --- | --- | --- |
> | 2.1 状态行 / 底栏 memoization | **不做** | `renderStatusRow` 8–11 µs、`renderFooterRows` 8–13 µs 一次（statusline 开/关 × running/idle 四种组合各 2 万次）。这两行只在 `requestRender` 时重画（spinner 200 ms、光标闪烁 530 ms、按键），每秒最多约 7 帧 × 20 µs ≈ 0.14 ms CPU。多键缓存换不来可测收益，却把「同步测试里连改 `globalThis`」变成陈旧读风险 |
> | 2.2 statusline 零序列化 + 同输出跳过 `onUpdate` | **不做** | 371 字节 JSON 往返 2.4 µs，只发生在用量点 / 总线快照 / 模型切换，空闲零次。`onUpdate` 触发的 `requestRender` 还负责「模型名变了而脚本行没变」时的状态行重绘（路线图 spec 2.3(b)，reviewer 已确认）；跳过它要改 3–4 个调用点显式 `requestRender`，为省一次本就合并的重绘不值 |
> | 2.3 预计算 22 帧 Logo | **不做** | `PiStartupHeader` 的渲染缓存按（宽度、帧、模型、effort、cwd）命中：每个键 22 帧各排一次（冷帧 ~260 µs 含整帧），稳态 0.37 µs。预计算只是把每键 ~6 ms 的一次性工作从动画 tick 挪到模块加载，总工作量不变 |
> | 2.4 `UsageTracker` 增量 | **不做** | 500 条 branch 全量扫描 1.2 µs，只在 5 个用量点调用。增量还得处理「同一 entry 的 usage 事后才填上」（pi 的 `message_end` 先于 append），风险大于收益 |
> | 2.4 `cachedVisibleWidth` | **不做** | pi-tui 的 `visibleWidth` 自带 ASCII/ANSI 快路径和非 ASCII 的 `widthCache`：实测 ascii 0.01 µs、带 ANSI 0.03 µs、CJK 0.02 µs、emoji 0.01 µs，再包一层是重复 |
> | 3.1 删 bash statusline 回退 | **不做（已拍板保留）** | 默认路径早就是进程内渲染；脚本是 README 写明的对照 / 逃生口（`forceScript`），也是 `statusline-renderer.ts` 唯一的独立参照（parity 金测逐字节对比 bash）。删掉省 4 KB 源码（加载 ~0.1 ms），丢的是对照物 |
> | 3.2 遗留兼容分支 | 部分做 | **做**：`__ccTuiActive` 的写入删除——core 自 v0.2.0 起同一提交里就先读 `__piCcTui.active`，四个读者都是 `primary.active === true \|\| legacy`；`pickSlashCommandTips` 的默认值改成 `claude-tui`（旧命令名是改名前残留，生产路径传了 fixed 所以没触发）。**不做**：`obsRecallPrefix` 的纯文本回退——core 的 `obs_recall` 自首个提交起每个结果都带 `details`，但单测钉的正是无 `details` 的协议文本路径；没有版本化来源时的纯遗留读取保留。**顺手修**：版本化来源已在时的层内回退会读到上一轮留下的旧别名（core 从不清它）——下一轮开跑、core 还没发布统计的瞬间，状态行显示上一轮的「3 tool uses」；现在版本化来源说了算，core 真 modes 生产者驱动的 joint 测试通过 |
> | 3.3 合并 slash 命令 | **不做** | 四条命令各 3–10 行，都是 settings 菜单同一方法的带参直达形式（`/claude-tools auto`、`/claude-statusline set <cmd>`、`/claude-footer on`）；README 引用 `/claude-tools` 18 处、`/claude-statusline` 23 处、`/claude-footer` 9 处；`/claude-verb` 是此前拍板保留的 |
> | 4 模块合并 33 → 18 | **不做** | 用 pi 自己的 jiti 加载器实测：一个空模块的边际成本 0.12 ms → 合并 15 个文件省 ≈ 1.8 ms（整个扩展导入 ~10 ms），一次性、只在启动。代价是 tests / scripts / docs 的 import 全改、循环依赖风险、ARCHITECTURE 模块表重写，运行时零变化 |
> | 5.2 门禁 | 全绿 | `pnpm run check`；`pnpm test` 494（含 core 真生产者的 joint 测试）；`test:oracles` 1204。`gaps` 没重跑（未改 5 个 anchor 文件），bench 没重跑（未动热路径） |
- **Reference**: Claude Code TUI (`Spinner.tsx`, `StatusLine.tsx`, `ink/line-width-cache.ts`, `ink/stringWidth.ts`)

---

## 1. Goals & Non-Goals

### Goals

Improve runtime render performance, reduce module/load overhead, and remove obsolete compatibility shells **without sacrificing any Claude Code TUI visual polish**:

1. **Part A — Zero-Aesthetic-Loss Performance**: Eliminate wasted per-frame work (widget memoization, in-process statusline zero-serialization + output-equality bailout, precomputed startup logo frames, incremental `UsageTracker`, hot-path width cache).
2. **Part B — Redundancy Cleanup**: Remove bundled bash statusline fallback, stale legacy compatibility branches, and duplicate slash commands.
3. **Part C — Module Consolidation**: Merge 15 fragmented `< 3 KB` files under `extensions/lib/` (33 files → ~18 files) while preserving all 5 oracle anchor files.

### Non-Goals (Hard Constraints)

- **No condensed startup header**: Keep `PiStartupHeader`'s current boxed layout and 22-frame animation unchanged.
- **No visual feature cuts**: Keep `spinner-verbs.ts`, shimmer sweep, blossom spinner, `cc-skill-row.ts`, `cc-api-error-row.ts`, CC tool rows, and notice styling intact.
- **Do not touch `cc-notices.ts`**: Any settings-diagnostic leak is tracked separately.
- **Preserve the 5 `pnpm run gaps` oracle anchor filenames & public contracts**:
  - `extensions/lib/cc-status-line.ts`
  - `extensions/lib/statusline.ts`
  - `extensions/lib/pi-proto-adapter.ts`
  - `extensions/lib/subagent-presentation.ts`
  - `extensions/lib/replica-session.ts`

---

## 2. Part A — Zero-Aesthetic-Loss Performance Optimizations

### 2.1 Status & Footer Memoization (`replica-session.ts`, `cc-status-line.ts`)

**Current bottleneck**: `ReplicaSession.renderStatusRow()` and `ReplicaSession.renderFooterRows()` each call `collectFrame()` → `readHostState()` independently on every render call (including every 200ms spinner tick and every editor keystroke). Unchanged footer rows, idle status rows, right-hand usage groups, and `visibleWidth(verbText)` are recomputed repeatedly.

**Changes**:

1. **Footer memoization (`ReplicaSession.renderFooterRows`)**:
   - Cache the last rendered `string[]` keyed by all inputs that affect `renderFooterFrame`: `width`, `includeHints`, `theme` (ref), `statusline.on`, `statusline.badge`, `statusline.lines` (array ref or length + element equality), `effort`, `pm.mode`, `pm.meta` (ref), `bgShells`, `noticeChip`, `editorHasText`, `coreFooter` (array ref or element equality).
   - When every key matches, return the cached `string[]` without calling `renderFooterFrame()`.
   - Clear cache on `release()`, `invalidate()`, and `setFooterModeFromCommand()` / `setStatusline()`.

2. **Status row memoization (`ReplicaSession.renderStatusRow` & `cc-status-line.ts`)**:
   - **Idle state** (`!rv.running && !rv.compacting`): Cache the full `renderStatusRow` result by `width`, `theme` (ref), `rv.lastWorkedLine`, `modelName`, `effort`, `statusline.hasOutput`, and `usage` display fields (`cost`, `usedPercent`, `usedTokens`, `contextWindow`). On editor typing or cursor blinks while idle, return cached `string[]` directly.
   - **Running/compacting state** (clock isolation, mirroring Claude Code's `Spinner.tsx`):
     - Memoize the right-side group (`buildStatusRightGroup` result) so spinner ticks only recompute the left animated segment when model/effort/usage/`hasOutput` have not changed.
     - Cache `visibleWidth(verbText)` per `verb` instead of re-measuring on every 200ms shimmer tick.

3. **Same-pass `readHostState()` hygiene**:
   - Avoid stale-read bugs in synchronous unit tests that mutate `globalThis` between back-to-back `renderStatusRow()` / `renderFooterRows()` calls. Only coalesce `readHostState()` if invalidation is guaranteed on state/bus mutations or keep `readHostState()` fast and rely on the memoization keys above.

### 2.2 In-Process Statusline Zero-Serialization & Output-Equality Bailout (`statusline.ts`, `statusline-builtin.ts`, `replica-session.ts`)

**Current bottleneck**: `ReplicaSession.buildStatuslineInput()` calls `buildStatuslineJson()` (`JSON.stringify`), then `InProcessStatusline.rerender()` immediately calls `JSON.parse(this.lastInput)`. Worse, `InProcessStatusline.request()` unconditionally invokes `this.onUpdate?.()` even when the rendered line is byte-identical to `this.lines[0]`, triggering redundant full TUI repaints.

**Changes**:

1. **`extensions/lib/statusline.ts`** (oracle anchor — preserve existing `buildStatuslineJson` & `StatuslineRunner` behavior):
   - Export a `StatuslinePayload` type and `buildStatuslinePayload(snapshot, model, contextWindow, extras)` returning the plain object.
   - Implement `buildStatuslineJson(...)` as `JSON.stringify(buildStatuslinePayload(...))`.
   - Extend `StatuslineSource` with an optional method:
     ```ts
     requestData?(payload: StatuslinePayload, width: number): void;
     ```

2. **`InProcessStatusline` (in `extensions/lib/statusline-builtin.ts`)**:
   - Implement `requestData(payload: StatuslinePayload, width: number): void` to store `payload` directly and pass it to `renderDefaultStatusline(payload, width, ...)` with zero JSON serialization/parsing.
   - Keep `request(input: string, width: number): void` working for callers/tests passing JSON strings (parse once into `lastPayload`).
   - **Output-equality bailout** (mirroring Claude Code's `StatusLine.tsx`):
     - In `rerender()`, compute `nextLine`. Compare `nextLine === this.lines[0]` (and `this.lines.length === 1`).
     - If identical, do **not** call `this.onUpdate?.()` (applies to both `request`/`requestData` and `git` `onSegmentChange`).
     - Only assign `this.lines = [nextLine]` and invoke `this.onUpdate?.()` when the rendered output actually changed.

3. **`ReplicaSession.refreshStatusline()`**:
   - Build the payload via `buildStatuslinePayload(...)`.
   - If `this.statuslineSource.requestData` is defined, call `this.statuslineSource.requestData(payload, width)`.
   - Otherwise (external custom `StatuslineRunner`), call `this.statuslineSource.request(JSON.stringify(payload), width)`.

### 2.3 Precompute `PiStartupHeader` 22 Logo Frames (`pi-startup-header.ts`)

**Current bottleneck**: `piLogoFrame()` constructs a 7×8 `LogoColor[][]` grid on every animation frame, invoking `hasCell()` / `hasPiece()` with repeated `.split(" ").includes(...)` and `.split(",").map(Number)` allocations per cell.

**Changes**:

- Precompute all 22 trimmed color grids (`PRECOMPUTED_LOGO_GRIDS: readonly (readonly (readonly LogoColor[])[])[]`, with `minX..maxX` already sliced) once at module load, and render directly from `PRECOMPUTED_LOGO_GRIDS[frameIndex % PRECOMPUTED_LOGO_GRIDS.length]`.
- Keep the exact boxed frame, colors, 22-frame sequence, and `120ms` interval unchanged.
- Verify byte-for-byte identical output across all 22 frames (`0..21`).

### 2.4 `UsageTracker` Incremental / Skip Scan & Hot-Path Width Cache

1. **Incremental `UsageTracker.observe(branch)`** (in `extensions/lib/session-state.ts`):
   - Track `lastLength` and `lastEntry` (object reference of `branch[lastLength - 1]`).
   - When `branch.length >= lastLength && (lastLength === 0 || branch[lastLength - 1] === lastEntry)`, scan only indices `lastLength .. branch.length - 1` and accumulate onto the existing snapshot (`used`, `lastInput`, `lastOutput` updated to the last assistant message with usage; `totalInput`, `totalOutput`, `cost` incremented).
   - Otherwise (branch replaced, compacted, or switched), reset and scan from index `0`.
   - In `ReplicaSession.observeUsage()`: when `point === "message_end" || point === "agent_settled"`, if `readCoreUsage()` is non-null **and** already provides `ctxPercent` or `ctxTokens` (meaning `selectDisplayUsage()` does not read `tracker.used`), skip `usageTracker.observe()` entirely. Still run on `session_start`, `session_tree`, and `session_compact`.

2. **Hot-path `visibleWidth` cache** (mirroring Claude Code's `src/ink/line-width-cache.ts` & `stringWidth.ts`):
   - Add `cachedVisibleWidth(s: string): number` in `extensions/lib/cc-style.ts`:
     - Pure printable ASCII fast path (`/^[\x20-\x7e]*$/`): return `s.length` directly without calling `visibleWidth` or touching the cache.
     - Bounded `Map<string, number>` (cap `2048` entries; clear when reaching cap to keep O(1) overhead).
   - Use `cachedVisibleWidth` in `cc-status-line.ts` (`statusRowLayout`, `pinnedRightLayout`, `verbText` width) and hot row width checks in `cc-rows.ts` / `pi-startup-header.ts`.

---

## 3. Part B — Zero-Aesthetic-Loss Redundancy Cleanup

### 3.1 Remove Bundled Bash Statusline Fallback

- Delete `extensions/lib/statusline-default-script.ts` (and `scripts/statusline-default.sh` if present).
- Remove `forceScript` from `StatusLinePrefs` and `resolveStatusLinePrefs()` (ignore any stale `forceScript` property when reading existing `claude-tui.json`).
- In `ReplicaSession.ensureStatuslineRunner()`:
  - `this.statusLinePrefs.command === ""` → always use `InProcessStatusline` (or `deps.inProcessStatuslineFactory`).
  - `this.statusLinePrefs.command !== ""` → use `StatuslineRunner` (or `deps.statuslineFactory`) with `this.statusLinePrefs.command`.
- Remove unused `DEFAULT_STATUSLINE_SCRIPT` import and `statuslineCommand()` fallback.

### 3.2 Clean Up Stale Legacy Compatibility Branches

- **`core-bus.ts`**: Remove `LEGACY_PRESENCE_KEY = "__ccTuiActive"` writes and deletes (keep `PRESENCE_KEY = "__piCcTui"`). Update any unit test that asserts `__ccTuiActive`.
- **`pi-startup-header.ts`**: Replace stale default `"use-default-tui"` and `"use-claude-code-tui"` exclude strings in `pickSlashCommandTips()` with `"claude-tui"`.
- **`host-status.ts` & `cc-status-line.ts` (gated on contract check)**:
  - Check existing tests and oracles for `__piPermissionModes`, `__pmWorkingStats`, and `stripDuplicateStats`.
  - Remove legacy tiers that are no longer needed by any active `cc-core` / `permission-modes` integration or oracle contract; if an oracle suite explicitly pins `stripDuplicateStats` or `__piPermissionModes`, keep that minimal path and note it in the implementation result table.
- **`cc-rows.ts` (gated on contract check)**:
  - Audit `obsRecallPrefix()` plain-text header regex fallback; remove only if unused by current `cc-core` and not pinned by tests.

### 3.3 Consolidate Duplicate Slash Commands (`extensions/claude-code-tui.ts`, `extensions/lib/settings-menu.ts`)

- Keep `/claude-tui` and `/notice`.
- Before removing `/claude-tools`, `/claude-verb`, `/claude-footer`, and `/claude-statusline`, verify `settings-menu.ts` covers every action they expose:
  - Toggle CC tool rows (`on` / `off` / `auto`)
  - Toggle native footer
  - Toggle statusline, toggle effort badge, and set custom statusline command (if custom command input isn't in `settings-menu.ts`, either keep `/claude-statusline` or add a menu entry / `/claude-tui statusline ...` subcommand)
  - Reroll spinner verb (if not in `settings-menu.ts`, add a menu item or keep `/claude-verb` only if desired; prefer adding to `settings-menu.ts` or removing if low-value)
- Update any user-facing hint strings in `replica-session.ts` and `statusline.ts` that reference removed commands so they point to `/claude-tui`.

---

## 4. Part C — Module Consolidation (`extensions/lib/`: 33 → ~18 Files)

Keep all 5 oracle anchor files (`cc-status-line.ts`, `statusline.ts`, `pi-proto-adapter.ts`, `subagent-presentation.ts`, `replica-session.ts`) at their exact paths. Merge 15 small `< 3 KB` files into 4 cohesive modules:

| Target Module | Merged Source Files | Notes |
| :--- | :--- | :--- |
| `extensions/lib/cc-style.ts` | `cc-style.ts`, `format.ts`, `spinner-shimmer.ts`, `cc-markdown.ts` | Add `cachedVisibleWidth`; keep all existing named exports |
| `extensions/lib/statusline-builtin.ts` | `statusline-inprocess.ts`, `statusline-renderer.ts` | Co-locate `InProcessStatusline` + `renderDefaultStatusline` |
| `extensions/lib/session-state.ts` | `run-state.ts`, `status-snapshot.ts`, `takeover-rules.ts`, `prefs.ts` | Co-locate session state machine, `UsageTracker`, takeover rules, and prefs |
| `extensions/lib/cc-aux-rows.ts` | `bg-task-row.ts`, `cc-compaction-row.ts`, `obs-savings.ts`, `tool-summary.ts` | Co-locate auxiliary row/entry helpers |

Delete the superseded source files after updating all imports in `extensions/`, `test/`, and `scripts/`. Verify zero circular dependencies (`pnpm run check`).

---

## 5. Acceptance Criteria & Verification

### 5.1 New / Updated Regression Tests

1. **`PiStartupHeader` 22-frame equivalence**: Assert precomputed `piLogoFrame(0..21)` matches the exact rendered output of all 22 frames, with zero visual drift.
2. **`InProcessStatusline` zero-serialization & bailout**:
   - `requestData(payload, width)` renders identically to `request(JSON.stringify(payload), width)`.
   - Calling `requestData` / `request` twice with inputs that produce the same rendered line invokes `onUpdate` **once** (not twice).
   - Git segment callback with an unchanged rendered line does **not** invoke `onUpdate`.
3. **`ReplicaSession` memoization**:
   - Back-to-back `renderFooterRows()` with identical state returns the cached array reference (no redundant recomputation).
   - Back-to-back `renderStatusRow()` while idle returns the cached array reference; mutating `modelName` / `effort` / `usage` / `runState` invalidates immediately.
   - Running state still advances spinner glyph, shimmer index, and elapsed duration on every tick.
4. **`UsageTracker` incremental scan**:
   - Appending assistant messages incrementally produces a `UsageSnapshot` deep-equal to a fresh full scan.
   - Replacing or shortening the branch (compaction / tree switch) triggers a full rescan with accurate totals.
5. **`cachedVisibleWidth` equivalence**:
   - Matches `@earendil-works/pi-tui`'s `visibleWidth` on pure ASCII, ANSI SGR sequences, CJK double-width characters, and emoji.

### 5.2 Required Gates (All Must Pass)

- `pnpm run check` (typecheck + lint-source)
- `pnpm test`
- `pnpm run test:oracles`
- `pnpm run gaps` (no new uncategorized gaps in the 5 anchor files)
- `node --expose-gc scripts/bench-runtime.mjs` (record before/after metrics — especially warm jiti load time and steady frame p95 — in the implementation result table at the top of this spec)

### 5.3 Documentation

- Update `CHANGELOG.md` with performance improvements, removed redundant commands/bash fallback, and module consolidation.
- Add an implementation result table at the top of this spec upon completion (following the format in `spec/2026-12-09-editor-right-edge-clipping.md`).
