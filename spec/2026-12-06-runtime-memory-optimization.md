# 运行态常驻内存优化（spec 2026-12-06）

> **实施结果（2026-12-06，先量后改，每条改动对原始算法做差分）**
>
> | 节 | 结论 | 说明 |
> | --- | --- | --- |
> | §2.1 折叠结果零常驻 | 已做，但计数口径与 spec 不同 | 着色会改变 `wrapTextWithAnsi` 的折行结果（约 10% 随机输入差 1 行），所以「在原始文本上计数」做不到输出不变；现在的做法是：原始行是可打印 ASCII 且放得下 → 直接记 1 行，否则在着色后的行上折行计数。116,550 组对照与原算法零差异。80 个千行折叠结果的边际常驻 ≈100 KB（`test/cc-result-memory.test.ts`，阈值 400 KB），首次渲染/resize 11.5→10.5ms / 14.4→10.8ms（着色主题） |
> | §2.2 obs_recall 零拷贝 | 已做，前缀多一个字段 | 「正文是原文后缀」在「有 `details`、首行不像协议头、次行像 chunk 行」时不成立（旧逻辑删第二行留第一行），前缀描述为 `{ header, lead, bodyStart }`；`obsRecallDisplayView` 改为由它导出，对外输出不变 |
> | §2.3 通知入队截断 | 已做 | 入队处截到 16000 字符并带 `…(truncated)`；指针与单行摘要仍读全文；合并判定按截断后文本 |
> | §2.4 Skill 行 | 已做 | 切分移进 render 的 serve 回调 |
> | §2.5 settings-menu 懒加载 | 未做 | jiti 实测：加载其余 32 个模块后单独加载它的边际成本 ≤ 42 KB（噪声级，它依赖的两个模块本来就已加载）；动态 import 在 jiti 下还有模块双实例风险 |
> | Phase 2 单文件预打包 | 未做，待定 | 能省掉 jiti 逐模块转译的常驻（约 4 MB），但要给 git 安装加构建步骤、改入口布局与 sourcemap，需要单独拍板 |
>
> **差分复核（2026-12-06）**：以 `2da6ab2d`（1.11.4 的算法 + 宽度截断）为基准，重构后与它在 2,600 组（工具 × 结果形状 × 展开/错误 × 4 种主题 × 宽度 0–1000）工具结果上逐字节一致；`renderCall` 600/600、`obsRecallDisplayView` 4,000/4,000、通知中心 30,990/30,990（单行显示、未读数、快照、16000 字符以内的原始记录）一致；Skill 行在两个进程里 2,952 组渲染逐字节一致。差分顺带修了两处：① 快路径只在 `paint("x")` 零宽时启用（会加可见字符的主题下原始行放得下也不一定是 1 行，已钉用例）；② 通知的合并判定改用全文指纹（两条只在 16000 字符之后不同的超长消息仍是两条，已钉用例）。中间版本 `280dccf7`（缓存版）与基准有 410 组不一致（含 CR/NUL 的行计数差 1），本次一并消除。
>
> 下文为原始 spec，未改动。

日期：2026-12-06
状态：待实施
性质：纯显示层内部实现优化（红线：不改任何工具 `execute`、不改发给模型的内容、不改变任何对外渲染输出与 golden test）

## 1. 问题与实测证据

在 `pi` 宿主已加载（`@earendil-works/pi-coding-agent` + `@earendil-works/pi-tui`，基线堆 `33.25 MB`）的前提下，用 `node --expose-gc` 实测当前代码（`280dccf`）内存结构：

- **静态加载增量**：本包 35 个 `.ts` 模块加载后堆增量约 `4.0 MB`（V8 字节码与模块图元数据）。
- **长会话运行态增量（主要瓶颈）**：模拟 80 条折叠态工具结果（40×`bash` + 40×`read`，各 1000 行，原始结果文本共 `5.86 MB`）：
  - 当前 `ccResult` 额外常驻堆：**`9.15 MB`**（`bash` 约 `200.4 KB/条`，`read` 约 `40.2 KB/条`，相对原始文本放大 **1.6×–2.6×**）。
  - 首次渲染耗时：**`23.2 ms`**。

### 源码根因

1. **`ccResult` 闭包常驻两份全量文本数组**（`extensions/lib/cc-rows.ts`）：
   - `60fab61` 在 `ccResult` 闭包中引入了 `prepared: { plain: string[]; diff: string[] }` 与 `painted: string[]` 两个长生命周期变量。
   - 每个 `ccResult` 实例在 chat 容器中常驻整个会话，导致折叠态（实际只渲染 1–3 行）的工具结果在堆里永久持有 **3 份完整文本**（原始 `result` + `prepared.plain` + `painted`）。
   - `read` 折叠态仅需要行数（`Read N lines`），却永久持有整份 `plain: string[]`；`edit` 折叠态永久持有整份 `renderDiff(diff).split("\n")`。
   - **连带性能缺陷**：`renderRows` 先执行 `painted = plain.map(paint)`，再把每行带 `\x1b[...` 的 `painted` 传入 `emit()`，导致 `hiddenRows()` 中的 `PRINTABLE_ASCII.test(line)` **恒为 `false`**，ASCII 快路径从未命中。
2. **`obs_recall` 构造整段大文本浅拷贝**（`extensions/lib/cc-rows.ts` `createCcToolResolver`）：
   - `resultFactory` 在 `toolName === "obs_recall"` 时调用 `obsRecallDisplayView(result)` 拼出 `${header}\n${body}`，并新建 `displayResult = { ...result, content: [{ type: "text", text: view.text }, ...kept] }` 传给 `ccResult`，导致大段召回文本在堆中常驻两份。
3. **`NoticeCenter.intercept()` 入队不截断长消息**（`extensions/lib/cc-notices.ts`）：
   - `SNAPSHOT_MESSAGE_LIMIT = 16_000` 仅在 `buildNoticeSnapshot` 时生效；`globalThis` 上的 50 条环形缓冲直接保留未截断的原始错误/堆栈文本。
4. **`cc-skill-row.ts` 展开态闭包保留冗余 `lines` 数组**（`extensions/lib/cc-skill-row.ts`）：
   - 展开态同时持有 `self.skillBlock.content`、`lines: string[]` 与 `bodyCache.rows` 三份内容。

### 零常驻原型实测对比

在同等 80 条折叠态工具结果（40×`bash` + 40×`read`，各 1000 行）下对比原型实现：

| 指标 | 当前实现 | 零常驻流式实现 | 降幅 / 提升 |
| --- | --- | --- | --- |
| 插件额外常驻堆 | `9.15 MB` | `76.6 KB` | **-99.2%** |
| 首次渲染耗时 | `23.2 ms` | `8.6 ms` | **2.7× 提速** |

---

## 2. 修改方案

### 2.1 `extensions/lib/cc-rows.ts`：`ccResult` 零常驻流式渲染

**核心思路**：删除 `prepared` 与 `painted` 两个长生命周期缓存，仅保留 `wrapCache = createWidthCache()`（折叠态仅缓存最终 1–3 行输出，体积 < 1 KB）。常规渲染直接命中 `wrapCache` 零计算；仅在首次渲染、终端 resize 改变 `width` 或 `invalidate()` 时按需流式扫描 `result`。

具体改动：

1. 新增纯辅助函数：
   - `trimmedEndIndex(text: string): number`：从末尾向前跳过所有 `\n`（`charCodeAt(end - 1) === 10`），等价于 `text.replace(/\n+$/, "").length`，不分配新字符串。
   - `countLinesInSlice(text: string, start: number, end: number): number`：若 `start >= end` 返回 `0`，否则统计 `[start, end)` 中 `\n` 个数加 `1`。
2. `ccResult` 内部 `renderRows(width)`：
   - 取 `text = textOfResult(result)` 与 `end = trimmedEndIndex(text)`（当传入 `obs_recall` 范围参数时，起点为 `bodyStart` 并在首行前置 `header`，见 §2.2）。
   - **`read` 折叠态（`name === "read" && !options.expanded`）**：
     - `imageBlockOf(result)` 分支保持不变。
     - 文本分支直接用 `countLinesInSlice(text, 0, end)` 输出 `Read ${count} lines (${expandKeyHint()} to expand)`，不切分任何行数组。
   - **`edit` 工具**：
     - 不在闭包常驻 `diff` 行数组。`renderRows` 中取首行（`end === 0 ? "Updated file" : firstLineOf(text, end)`），若有 `details.diff` 则在 `renderRows` 局部调用 `renderDiff(diff).split("\n")` 走同一折叠/展开计数逻辑，用完即由 GC 回收。
   - **普通工具与 `isError` 分支**：
     - `end === 0` 且 `!isError` 返回 `(no content)`；`end === 0 && isError` 按单行 `Error` 渲染。
     - 流式循环 `for (let pos = start; pos < end; )` 用 `text.indexOf("\n", pos)` 切出 `rawLine = text.slice(pos, nl)`：
       - 若 `!options.expanded && rows.length > MAX_RESULT_ROWS`（**严格保持 `>`，确保恰好 3 行时不折叠**）：直接对**未染色的 `rawLine`** 调用 `hiddenRows(rawLine, wrapW)` 累加 `hidden`。此时纯 ASCII 行真正命中 `PRINTABLE_ASCII.test(rawLine)` 快路径，不调 `paint()`，不保留字符串。
       - 否则对 `rawLine` 调 `paint(rawLine)` 后 `wrapTextWithAnsi(..., wrapW)` 推入 `rows`。
     - 收尾保持与原实现完全一致：`options.expanded || rows.length + hidden <= MAX_RESULT_ROWS` 时返回 `withGutter(rows)`，否则取 `withGutter(rows.slice(0, MAX_RESULT_ROWS - 1))` + `... +${rows.length + hidden - shown.length} lines (${expandKeyHint()} to expand)`。
   - 外层 `wrapCache.serve(width, (w) => renderRows(w).map((row) => truncateToWidth(row, w, "…")))` 保持不变。

**必须守住的边界不变量**：
- `""` 与 `"\n\n"` → `end === 0`（0 行），`read` 显示 `Read 0 lines`，普通结果 `(no content)`，`isError` 显示 `Error`。
- `"a\n\nb\n"` → `end === 4`，流式扫出 `["a", "", "b"]` 共 3 行，不触发折叠。
- 含 `\t`（`0x09`）、宽字符或自带 ANSI 转义（`0x1b`）的行，`PRINTABLE_ASCII`（`/^[\x20-\x7e]*$/`）返回 `false`，自动回落 `visibleWidth` / `wrapTextWithAnsi`，物理行数统计与染色后完全一致。

### 2.2 `extensions/lib/cc-rows.ts`：`obs_recall` 零拷贝流式视图

- **保持导出兼容**：`obsRecallDisplayView(result)` 签名与行为完全不动（兼容 `test/obs-recall-view.test.ts` 与任何外部调用）。
- **新增内部辅助**：`obsRecallHeaderSlice(result: unknown): { header: string; bodyStart: number } | null`：
  - 复用 `parseObsDetails` / `OBS_HEADER_LINE` / `OBS_CHUNK_LINE` 判定逻辑，计算跳过前 1–2 行元数据头及紧随其后的至多 1 个 `\n`（对应原 `.replace(/^\n/, "")`）之后的起始偏移 `bodyStart`。
  - 仅在有结构化 details 或匹配正则头时返回 `{ header, bodyStart }`，否则返回 `null`。
- **接入 `resultFactory` 与 `ccResult`**：
  - `resultFactory` 不再克隆 `{ ...result, content: [{ type: "text", text: view.text }, ...kept] }`，直接传原始 `result` 给 `ccResult`，并通过可选内部参数（如 `prefix?: { header: string; bodyStart: number }`）指示 `ccResult`：首行先产出 `header`，随后从 `text` 的 `bodyStart` 处开始流式扫描正文。
  - 若正文 `bodyStart >= end`，仅产出 `[header]`（注意与原 `${header}\n${body}` 经 `.replace(/\n+$/, "")` 后得到 `[header]` 完全一致）。

### 2.3 `extensions/lib/cc-notices.ts`：入队截断长消息

- **改动点**：`createNoticeCenter` -> `intercept(level, message, padX = 1)`。
- **实现要求**：
  - 抽取共用截断函数 `capNoticeMessage(message: string): string`：
    ```ts
    const capNoticeMessage = (message: string): string =>
    	message.length > SNAPSHOT_MESSAGE_LIMIT
    		? `${message.slice(0, SNAPSHOT_MESSAGE_LIMIT)}…(truncated)`
    		: message;
    ```
  - **关键语义边界**：
    - `extractActionPointer(message)`、`compactNotice(message, ...)` 及返回值 `display`（特别是 `mode === "off"` 原样透传给宿主、以及 `compact` 模式下提取消息末尾 `Run /mcp to fix.` 指针）**必须继续使用原始未截断的 `message`**。
    - 仅在存入 `records` 环形缓冲前令 `stored = capNoticeMessage(message)`，去重比较 `last.message === stored` 与 `rec.message = stored` 均使用 `stored`。
  - `buildNoticeSnapshot` 复用 `capNoticeMessage`（兼容直接注入外部 `NoticeCenter` mock 的测试场景）。

### 2.4 `extensions/lib/cc-skill-row.ts`：展开态移除闭包常驻 `lines`

- **改动点**：`skillRowAdapter` 的 `body`（`if (expanded)` 分支）。
- **实现要求**：将 `const lines = (self.skillBlock?.content ?? "").replace(/\n+$/, "").split("\n");` 移入 `bodyCache.serve(width, (w) => { ... })` 回调内部，避免闭包与 `self.skillBlock.content`、`bodyCache.rows` 同时常驻三份内容。

### 2.5 `extensions/claude-code-tui.ts`：设置菜单惰性加载（零风险）

- 移除顶部静态 `import { openSettingsMenu } from "./lib/settings-menu.ts"`。
- 在 `/claude-tui` 命令的 `async handler` 中，确认进入交互式 TUI 面板分支后再执行：
  ```ts
  const { openSettingsMenu } = await import("./lib/settings-menu.ts");
  await openSettingsMenu(ctx as never, session, prefsPath);
  ```

---

## 3. 竞态与风险审查

| 改动项 | 异步 / 竞态风险 | 行为等价性检查 |
| --- | --- | --- |
| §2.1 `ccResult` 零常驻流式 | **无**（纯同步单线程 `render(width)`） | 删除 `prepared`/`painted` 后，`invalidate()` 反而能正确反映 `result` 更新；`rows.length > MAX_RESULT_ROWS` 严格保留；尾部 `\n+` 与 `\t`/宽字符/ANSI 路径完全等价 |
| §2.2 `obs_recall` 零拷贝 | **无**（纯同步） | 保留 `obsRecallDisplayView` 导出；空正文、1 行头、2 行头、带/不带前导空行均需与 `obsRecallDisplayView` 逐字节一致 |
| §2.3 `cc-notices` 入队截断 | **无**（纯同步） | 原始 `message` 仍用于 `extractActionPointer` / `compactNotice` / `display` 返回值；仅 `records` 内存储上限对齐 `SNAPSHOT_MESSAGE_LIMIT`（与 `/notice` 快照展示完全一致） |
| §2.4 `cc-skill-row` 去闭包 `lines` | **无**（纯同步） | 仅在 `bodyCache` 未命中时按需切分 `self.skillBlock?.content`，输出不变 |
| §2.5 `settings-menu` 惰性 `import()` | **无**（命令 `handler` 本身是 `async`） | 不影响命令注册与补全，仅推迟打开面板时的模块加载 |

---

## 4. 测试与验收

### 4.1 必过门禁

```bash
pnpm run check
pnpm test
pnpm run test:oracles
```

### 4.2 新增回归测试

1. **`test/cc-rows.golden.test.ts`**：
   - `ccResult` 边界：`""`、`"\n\n"`、`"a\n\nb\n"`（恰好 3 行不折叠）、4 行折叠、折叠点之后包含纯 ASCII / `\t` / 中文宽字符 / 内嵌 ANSI 的长行计数。
   - `read` 折叠态空文本 / 尾换行 / 多行计数与原输出逐字节一致。
   - `edit` 折叠态与展开态在 `render(100)` → `render(60)` resize 下输出一致。
   - 调用 `invalidate()` 后若 `result` 内容变更，`render()` 能输出新内容（验证无过期 `prepared` 残留）。
2. **`test/obs-recall-view.test.ts`**：
   - 覆盖 structured details、正则头匹配、无头回退、正文为空、正文带前导空行 5 种形态，验证经 `createCcToolResolver` 渲染的 `obs_recall` 结果与 `obsRecallDisplayView` + `ccResult` 逐字节一致。
3. **`test/cc-notices.test.ts`**：
   - 长度超过 `SNAPSHOT_MESSAGE_LIMIT`（如 20,000 字符）且末尾带 `"Run /mcp to fix."` 的消息：
     - `compact` 模式返回值仍提取到 `/mcp` 指针；
     - `off` 模式返回值仍为原始未截断全文；
     - `center.snapshot()[0].message` 已截断并以 `"…(truncated)"` 结尾，长度 `<= SNAPSHOT_MESSAGE_LIMIT + "…(truncated)".length`。
4. **内存实测验收**：
   - 使用 `node --expose-gc` 渲染 80 条折叠态工具结果（40×`bash` + 40×`read`，各 1000 行），验收标准：插件额外常驻堆 **`< 200 KB`**（相对优化前 `9.15 MB` 降低 **> 97%**）。

---

## 5. 非目标与后续 Phase 2

- **不做 `statusline-default-script.ts` 异步懒加载**：文件仅 4.1 KB，强行异步化会给同步的 `ensureStatuslineRunner()` 引入初始化竞态，收益极低。
- **不做 `cc-subagent-rows.ts` 同步回调异步化**：`drawCcFleetFrame` / `drawCcAsyncFrame` 是宿主渲染循环内的同步回调，不在本 spec 范围内。
- **Phase 2（可选，针对 4.0 MB 静态加载堆）**：若后续需要进一步压低空闲启动态内存，可为 `package.json` 的 `pi.extensions` 增加单文件预打包构建产物（保留 `extensions/lib/*.ts` 供开发与单测），消除 `jiti`（`moduleCache: false`）逐文件编译 35 个 `.ts` 模块的转译与模块图开销。
