# AGENTS.md

`@georgedong32/pi-claude-code-tui` —— 一个 [pi](https://pi.dev) 包，把 pi 的 TUI 复刻成 Claude Code 的观感：CC 风格工具行、启动头、spinner、可配置 statusline、编辑器、claude-code 主题。

**红线：纯显示层。** 不改任何工具的 `execute`，不改任何发给模型的内容。工具行覆盖只换 `renderCall` / `renderResult`，执行始终委托给 pi 内置实现。

English: [AGENTS.en.md](AGENTS.en.md) · 架构与模块细节：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## 验证与提交

- `pnpm run check` + `pnpm test` 是底线，CI 跑同一套；改了 statusline 再跑 `node scripts/bench-statusline.mjs`。
- 提交信息用 Conventional Commits（scope 常用 `rows` / `status` / `statusline` / `tui`）；发版改 `package.json` 版本并补 `CHANGELOG.md`。
- 文档：[README.md](README.md)（用户手册）· [docs/manual-verification.md](docs/manual-verification.md)（人工验证清单）· [CHANGELOG.md](CHANGELOG.md)

## 代码约定（检查拦不住的部分）

- 入口只接线；会话作用域的状态与协作者归 `ReplicaSession`（唯一构造根）。能脱离 pi 运行时测的逻辑放 `extensions/lib/`（纯模块、依赖可注入）。渲染是 `cc-status-line.ts` 的纯函数，渲染路径的副作用只在 session 的两个薄包装里。
- 不 import pi 未导出的形状：写 `XxxLike` 镜像接口 + 版本号门控（参考 `lib/core-bus.ts` 的 `CoreSnapshotLike`、`lib/host-status.ts` 的 `PmCapabilityLike`）。
- `lib/cc-rows.ts` 的输出被 golden test 逐字节钉死：改渲染输出必须更新 golden，并在提交信息里说明视觉差异。
- 注释只写外部约束：点名强迫我们的外部系统及其行为（pi 的事件时序、pi-tui 的 APC 标记、jiti 多实例……）。设计理由进 `docs/ARCHITECTURE.md` §8。

## 会让 pi 崩溃或行为回退的约束

1. `render()` / `updateDisplay()` 里绝不抛异常——渲染回调在 pi 捕获不到的调用栈里执行。所有容错吞掉并降级。
2. 渲染热路径不 spawn、不全量重扫，只读缓存（用量靠 `UsageTracker`，statusline 事件驱动 + debounce）。
3. `ctx` / `ctx.ui.theme` 会随 session 替换或 `/reload` 失效：每帧从当前 ctx 取，或传 getter 惰性读取，不存闭包长期用。
4. prototype patch 必须幂等（jiti `moduleCache: false` 下同一个类可能有多个模块实例）。工具行走官方 `pi.registerToolRenderer`，让路必须原样返回 `next()`；头图、编辑器是单占位槽，后写者胜。
5. 加载顺序不可假设：探测点都要有重试，订阅统一走 `lib/core-bus.ts`。
6. 宽度计算用 `visibleWidth` / `truncateToWidth`；自写 ANSI 剥离记得 APC 序列。
7. blink 只在编辑器 focused 时翻转；非强制 `requestRender()`。
8. notice tap 的 original 调用必须是最后一步，tap 只改传给宿主的显示字符串；本包内部反馈只用 info 级 `notify`。唯一豁免及其原因见 docs/ARCHITECTURE.md §8。
9. 环境开关不要挪用：`CC_TUI_TOOL_ROWS`、`PERMISSION_MODES_INHERITED_MODE`、`OVERRIDE_TERM_WIDTH`。
