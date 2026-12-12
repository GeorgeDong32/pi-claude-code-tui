# Spec: Route Extension Diagnostics to File Log Sink (`diag`) — Eliminate TTY / Input-Box Leaks

- **Date**: 2026-12-12
- **Root-Cause Report**: `spec/2026-12-12-console-diag-to-tty.md`
- **Repositories**: `pi-claude-code-tui`, `pi-claude-code-core`
- **Status**: §1 + §2 implemented in `pi-claude-code-tui` (`2943c08a`, not pushed yet; see the result table below); §3 (`pi-claude-code-core`) not started

> **实施结果（2026-12-12，仅 §1 与 §2；下文为原始 spec，未改动）**
>
> | 节 | 结论 | 依据 |
> | --- | --- | --- |
> | §1.1 / §2.1 `extensions/lib/diag.ts` | 已做 | `defaultDiagLogPath()`（跟随 `PI_CODING_AGENT_DIR`）、`setDiagSinkForTest`、`writeDiagToFile(logPath, level, message, maxBytes?)`、`DIAG_MAX_BYTES`、`diag.warn` / `diag.error`。每条一行：`ISO 毫秒时间 [pid=N] [level] 消息\n`；`\r\n` / `\r` / `\n` 转成字面 `\n`；追加前 `statSync().size >= maxBytes` 则 `renameSync` 到 `.log.1`；追加遇到 `ENOENT` 才 `mkdirSync(recursive)` 后重试一次；每个 fs 调用和 test sink 调用各自在 `try/catch` 里，任何失败都静默，不回退 stdio。 |
> | §2.2 5 处调用点 | 已做 | `rg "console\." extensions` 为 0。`replica-session.ts` 只换了 `enable` 的 catch 里那一行的被调名并加一行 import，回滚控制流未动。 |
> | §2.3 lint | 已做 | `scripts/lint-source.mjs` 新增 `no-console-in-runtime`，`prefs-writes-home` 豁免 `lib/diag.ts`。规则只看代码：字符串、模板文本、注释里的 `console.warn(` 不算，`${}` 插值里的算——为此给 lexer 补了字符串偏移表（原来字符串不抹，`pi-root-imports` 要读 import 路径），只有新规则用它。 |
> | §2.4 文档 | 已做 | `docs/manual-verification.md`（查 log 而不是 console）、`README.md`（「one deduplicated console warning」改指 log）、`docs/ARCHITECTURE.md`（模块表一行 + §8 一条约束）、`CHANGELOG.md`。 |
> | §2.5 测试 | 已做 | `test/diag.test.ts` 9 条：单行格式与 pid、换行转义、轮转（小阈值逐条逼近 + 默认 2 MiB 实值）、缺目录时创建、三种写不了的路径（`ENOTDIR` / `EISDIR` / 悬空符号链接的 `ENOENT`→`mkdir` 再 `ENOENT`，覆盖内外两层 catch）都不抛且 console / stdout / stderr 零调用、`PI_CODING_AGENT_DIR` 路径、test sink 接管两级并跳过磁盘、卸下 sink 后回到磁盘、sink 抛错不外传。把实现改坏 7 种（不转义换行、不轮转、不建目录、外层 / 内层 catch 回退 stdio、装了 sink 仍写盘、sink 抛错外传），每种至少红 1 条。 |
> | §2.5 迁移 `console.warn` spy | 已做 | `test/support/replica-session-harness.ts` 在导入时装 test sink 并记到 `diagLog`（单测和 oracle 都经它，测试全程不碰真实 log）；`test/replica-session.test.ts` 的回滚用例从「把 `console.warn` 换成空函数」改成断言恰好一条 `enable failed and rolled back: boom: statusline factory`。 |
> | §2.5 门禁 | 全绿 | `pnpm run check`；`pnpm test` 503；`pnpm run test:oracles` 1204；`pnpm run gaps` 1344 突变体、544 gap、退出码 0；`node --expose-gc scripts/bench-runtime.mjs` 5 项 PASS（import 12.6 ms，帧 p95 8.1 µs）。lint 的红灯验证：往 `extensions/` 里临时注入 `console.warn("x")`、`` console.error(`x ${1}`) ``、`console.debug("x")` 三种都被 `no-console-in-runtime` 拦下。 |
> | §2.5 gaps 对比 | 无新增 | 磁盘上没有父提交的基线（最近一份是 12-08，之后动过 `restoreStockUi()`），所以在临时 jj workspace 里对 `4c1398fc` 只跑 `replica-session.ts`：725 突变体 / 319 gap（killed 150、survived 178、unreached 141、unowned 256）↔ 工作树 725 / 319，逐项相同；唯一文本差异是 `enable` 里 `delete-call` 突变体的被调名，前后都是 survived（诊断文本没有权威来源，属于已分类的「无权威文本」）。 |
> | §3 `pi-claude-code-core` | 未做 | 不在本次范围。 |
> | §4 PTY / fullscreen 验证（TUI 半边） | 已做 | pi 1.10.0、fullscreen、120×24、临时 agent 目录，stderr 留在 pty 上（与 Rex pane 的真实情况一致）；另加一个探针扩展在 `session_start` 6 秒后往总线发一条 `pi-subagents:presentation:v1:diagnostic`，触发入口的 `onDiagnostic`。**旧副本（已安装的 `4c1398fc`）**：pty 流里标记文本出现 1 次，编辑器行在 t=6.8 s 变成 `❯ [claude-tui] subagent fleet drawing fell back to native: E2E-DIAG-PROBE`，t=7.2 s 被闪烁重画擦掉。**工作树**：pty 流 0 次，编辑器行 9.5 秒内始终是 `❯` / `❯ ▏`，`<agent dir>/logs/pi-claude-code-tui.log` 恰好一行 `2026-12-12T15:07:18.391Z [pid=93465] [warn] [claude-tui] subagent fleet drawing fell back to native: E2E-DIAG-PROBE`。core 半边待 §3 实施后再验。 |

---

## 1. Problem & Shared Design

In `pi` fullscreen mode (`TuiAltScreen`), `pi-tui` places the real terminal cursor at the focused editor's `CURSOR_MARKER` (right after `❯ `) at the end of every frame for IME support. `pi` provides no extension logger API and never redirects `stderr`. Consequently, any `console.warn` / `console.error` / `console.log` in an extension writes directly to the user's tty and prints inside the input box.

Both packages must replace **all** runtime `console.*` calls with a lightweight, fault-isolated file logger (`diag`) and enforce a static lint rule preventing future regressions.

### 1.1 Shared `diag` Contract (Inlined Independently in Each Package)

The two packages must **not** import each other. Each package implements its own small (~40-line) `diag` module with the following contract:

1. **Log file path** (respecting `PI_CODING_AGENT_DIR`, matching `prefs.ts`):
   - `pi-claude-code-core`: `join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "logs", "pi-claude-code-core.log")`
   - `pi-claude-code-tui`: `join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "logs", "pi-claude-code-tui.log")`

2. **Public API**:
   ```ts
   export type DiagLevel = "warn" | "error";
   export type DiagSink = (level: DiagLevel, message: string) => void;

   export function defaultDiagLogPath(): string;
   export function setDiagSinkForTest(sink: DiagSink | null): void;
   export const diag: {
   	warn(message: string): void;
   	error(message: string): void;
   };
   ```
   - When a test sink is installed via `setDiagSinkForTest(fn)`, `diag.warn` / `diag.error` route exclusively to `fn(level, message)` and skip disk I/O (so unit tests never touch `~/.pi/agent/logs/`).

3. **Line format** (strictly one line per entry, grep-friendly):
   ```text
   2026-12-12T14:55:00.123Z [pid=12345] [warn] [claude-tui] enable failed and rolled back: ...
   ```
   - Escape embedded `\r\n`, `\r`, and `\n` to literal `\\n` so multi-line error messages never break single-line log parsing.

4. **Simple size-cap rotation**:
   - Before appending, check `statSync(logPath).size` (wrapped in `try/catch`). If `size >= 2 * 1024 * 1024` (2 MiB), `renameSync(logPath, `${logPath}.1`)` best-effort, then `appendFileSync(logPath, line, "utf8")`.
   - Ensure parent directory exists (`mkdirSync(dirname(logPath), { recursive: true })` once or on `ENOENT`).

5. **Strict fault isolation**:
   - Every filesystem operation and test-sink invocation is wrapped in `try/catch` and silently ignored on failure.
   - `diag` must **never** throw and must **never** fall back to `console.*`, `process.stderr`, or `process.stdout`.

---

## 2. Repository 1: `pi-claude-code-tui`

### 2.1 Add `extensions/lib/diag.ts`

- Implement the §1.1 contract writing to `<PI_CODING_AGENT_DIR>/logs/pi-claude-code-tui.log`.
- Export a testable `writeDiagToFile(logPath, level, message, maxBytes?)` helper (or accept optional path override) so unit tests can verify formatting, rotation, and unwritable-directory resilience in a temp directory.

### 2.2 Replace All 5 Runtime `console.warn` Call Sites

Replace every runtime `console.warn` with `diag.warn`:

1. `extensions/claude-code-tui.ts:47` (`InteractiveMode.showError/showWarning missing ...`)
2. `extensions/claude-code-tui.ts:60` (`subagent ${diagnostic.surface} drawing fell back to native: ...`)
3. `extensions/claude-code-tui.ts:91` (`InteractiveMode.addMessageToChat missing ...`)
4. `extensions/claude-code-tui.ts:131` (`pi >= 1.0.1 required for CC tool rows ...`)
5. `extensions/lib/replica-session.ts:297` (`enable failed and rolled back: ...`)

Note: `extensions/lib/replica-session.ts` is one of the 5 `pnpm run gaps` oracle anchor files — keep the rollback behavior and surrounding control flow unchanged.

### 2.3 Update `scripts/lint-source.mjs`

1. **Add `no-console-in-runtime` rule**:
   - Scope: `f.startsWith("extensions")`
   - Match: `/\bconsole\.(log|warn|error|info|debug|trace)\(/g`
   - Error message: `"never call console.* in runtime extensions (writes to stderr/tty and corrupts fullscreen editor): use diag.warn() / diag.error() from lib/diag.ts"`
2. **Exempt `lib/diag.ts` from `prefs-writes-home`**:
   - Update `prefs-writes-home` scope from `f.startsWith("extensions") && !f.endsWith("lib/prefs.ts")` to `f.startsWith("extensions") && !f.endsWith("lib/prefs.ts") && !f.endsWith("lib/diag.ts")` so `diag.ts` can use `mkdirSync`, `renameSync`, and `appendFileSync`.

### 2.4 Update Documentation

- `docs/manual-verification.md:145`: change `查 console 的 [claude-tui] subagent ...` to `查 ~/.pi/agent/logs/pi-claude-code-tui.log 中的 [claude-tui] subagent ...`.
- `CHANGELOG.md`: record the diagnostic file sink + tty leak fix.

### 2.5 Tests & Gates (`pi-claude-code-tui`)

- Add `test/diag.test.ts` covering:
  - Single-line ISO timestamp + pid + level format, newline escaping.
  - Rotation to `.log.1` when exceeding `maxBytes`.
  - Unwritable path does not throw and does not write to `stderr`.
  - `setDiagSinkForTest` intercepts `diag.warn`/`diag.error` and bypasses disk writes.
- Update any existing test that spies on `console.warn` for `replica-session.ts` / `claude-code-tui.ts` to use `setDiagSinkForTest`.
- Gates (all must pass):
  - `pnpm run check` (including new `no-console-in-runtime` rule — verify it fails if a test `console.warn` is temporarily added under `extensions/`)
  - `pnpm test`
  - `pnpm run test:oracles`
  - `pnpm run gaps` (confirm no new uncategorized gaps in `replica-session.ts`)
- Add an implementation result table at the top of this spec upon completion.

---

## 3. Repository 2: `pi-claude-code-core`

### 3.1 Add `diag` Module

- Place according to core's existing shared utility layout (e.g., `extensions/shared/diag.ts` or `extensions/lib/diag.ts`), implementing the §1.1 contract writing to `<PI_CODING_AGENT_DIR>/logs/pi-claude-code-core.log`.

### 3.2 Replace All Runtime `console.*` Call Sites (37 Sites Across 15 Files)

- Grep `extensions/` for `\bconsole\.` and replace **all** runtime occurrences (including `economy/observation-pack/index.ts`, `modes/profiles.ts`, `modes/index.ts`, `modes/classifier-client.ts`, `modes/auto-engine.ts`, `modes/permissions-loader.ts`, `review`, `compaction`, `action-fusion`, `config`, `plan`, `web-gov`, `goal`, `bus`, `bg-shell`) with `diag.warn` / `diag.error` (preserving existing severity and `[prefix]` tags).
- Confirm zero remaining runtime `console.*` calls under `extensions/`.

### 3.3 Session-Scoped Fail-Open Deduplication (`observation-pack`)

- In `extensions/economy/observation-pack/index.ts`:
  - **Preserve fail-open semantics**: never overwrite a content-addressed object when `existing.size !== observation.bytes`; continue returning the full tool result to the model.
  - **Deduplicate diagnostic logging per session**: maintain a session-scoped `Set<string>` (e.g., keyed by the fail-open reason string) cleared on session reset/switch. When `failOpenReasons` contains a reason already in the set, do not emit `diag.error` again.
  - Result: an externally edited observation file staying in context logs **1** diagnostic line per session instead of repeating on every `pi.on("context")` LLM call.

### 3.4 Tests & Static Guard (`pi-claude-code-core`)

- Add unit tests for `diag` (format, newline escaping, 2 MiB rotation, unwritable-path fault isolation, `setDiagSinkForTest`).
- Add a regression test for `observation-pack`: triggering 5 consecutive `context` events with the same size-mismatch object fails open all 5 times, emits **1** `diag.error` entry, and resets cleanly on a new session.
- Migrate the existing 7 test files (16 `console.*` stubs) to capture diagnostics via `setDiagSinkForTest`.
- Add a `no-console-in-runtime` static check to core's lint/check script forbidding `console.(log|warn|error|info|debug|trace)` under runtime `extensions/` files.

### 3.5 Gates (`pi-claude-code-core`)

- Core's full check, unit test, and oracle suites must pass.
- Update `CHANGELOG.md`.

---

## 4. End-to-End Verification & Out-of-Scope Notes

- **PTY / fullscreen verification**: Trigger a diagnostic (e.g., `observation-pack` size mismatch or TUI fallback) inside fullscreen `pi` and confirm:
  1. Zero stray characters appear on the editor line (`❯ `).
  2. The diagnostic lands cleanly as a single timestamped line in `~/.pi/agent/logs/pi-claude-code-core.log` or `pi-claude-code-tui.log`.
- **Upstream `pi` issue (separate follow-up)**: Filing an upstream issue requesting a `pi` extension logger API or fullscreen `stderr` redirection is recommended, but neither repo's fix depends on it.
