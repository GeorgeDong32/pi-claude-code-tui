# AGENTS.md

`@georgedong32/pi-claude-code-tui` —— 一个 [pi](https://pi.dev) 包，把 pi 的 TUI 复刻成 Claude Code 的观感：CC 风格工具行、启动头、spinner、可配置 statusline、编辑器、claude-code 主题。

**红线：纯显示层。** 不改任何工具的 `execute`，不改任何发给模型的内容。工具行覆盖只换 `renderCall` / `renderResult`，执行始终委托给 pi 内置实现。

English: [AGENTS.en.md](AGENTS.en.md) · 架构与模块细节：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## 验证与提交

- `pnpm run check` + `pnpm test` + `pnpm run test:oracles` 是底线，CI 跑同一套；改了 statusline 再跑 `node scripts/bench-statusline.mjs`；改了渲染热路径或 lib 的常驻结构再跑 `node --expose-gc scripts/bench-runtime.mjs`。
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

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

This repository tests its design with `@tanstack/oracles`. An oracle
captures the code's design as laws and enforces them against an independent
model. Work oracle first, production second.

**Who owns what.** The laws belong to the people who maintain this
repository: what the code promises, the authority for each promise, and its
limits. Propose a law, but do not adopt or change one without their
approval. The production code that the oracles own is yours. Whenever you
change it, do a good job, not a minimal or lazy one: the fast, small,
elegant version, as an optimizing compiler for the oracle would write it.
Anything that keeps every oracle passing is allowed, so a big refactor is
fine when it makes the code better; the oracle is the review. Keep it in
proportion to the task: improve the code the work touches, and when you see
a larger win elsewhere, offer it instead of turning the task into a long
optimization project.

**How the work goes.**

- **Probe first.** Before you propose anything, call the real code with
  small scripts and show what they print. Every law and every finding comes
  with a probe that can be rerun.
- **Propose the laws, then build only the approved ones.** Each law is a
  "For every …" sentence with where its promise is written: the docs, a
  test, or a maintainer's decision. A question nobody has decided is fine:
  state it as a limit.
- **Red first, like TDD, but the oracle goes red.** A bug becomes a law and
  a history that fail on the unchanged code. Then fix production at once,
  and show the run going green.
- **Never weaken or quarantine an oracle:** no skip, no `test.fails`, no
  loosened expectation, no switch that turns a check off.
- **Build the strongest model the laws need.** Compare every observable
  result they speak about. The model states the rule a user relies on,
  never the code's algorithm, even when the docs describe that algorithm.
  Give each law a calibration: a wrong answer the check must reject.
- **Run the oracles only through the gap check, never Vitest alone.** It
  prints each test file's result first, then each gap as it is judged, and
  ends with one `oracle-gaps: done` line. A run
  can take minutes: start it in the background with output to a log at a
  path of its own (never a fixed path under `/tmp`), and read the new lines
  every few seconds, acting on a failure first. Stop a
  run only by the process ID you recorded, never by name.
- **Green is not done.** A gap is a change to the owned code that no law
  notices. There are no equivalent mutants: never call one equivalent.
  Widen the histories or the check until the oracle sees it, and keep going
  until a bug or a design question turns up.
- **Report classes of bugs:** the rule broken, and the measured share of
  generated inputs that break it. Never call one minor.

**Skills.**

- To explore an area of the code (or the whole repository), find where an
  oracle would help, or propose a new one, read
  `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md` in full
  and follow it.
- Before you create or change an oracle, or change production code that an
  oracle owns, read `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`
  in full and follow it.
- Before you review oracle work, read
  `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md` in full.
- Before you act on review findings, read
  `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md` in
  full.
- Lint: not available here (typescript-eslint does not support TypeScript 7 yet).
  `pnpm run check` runs the repository's own lint on oracle files instead
  (`scripts/lint-source.mjs`, rule `oracle-property-only`).
- Typecheck each oracle file after you edit it (Vitest strips types without
  checking them).
- Oracle files: `test/**/*.oracle.ts`. Gap check: `pnpm run gaps`.

<!-- END @tanstack/oracles -->
