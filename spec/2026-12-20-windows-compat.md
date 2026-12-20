# Spec: Windows Compatibility Hardening (Toolchain + Runtime)

- **Date**: 2026-12-20
- **Package**: `@georgedong32/pi-claude-code-tui`
- **Status**: Implemented (2026-12-20, local commit; see the result table below)

## 0. 实施结果

| 条目 | 结论 | 证据 |
| --- | --- | --- |
| §2.1 `check.mjs` 走 `typescript/bin/tsc` | 属实并实施：`.bin/tsc` 是 sh 脚本 | `pnpm run check` → `types OK` |
| §2.2 lint 脚本 `relative()` 归一 `/` | 属实并实施 | `pnpm run check` → `lint-comments: OK (46 files)`、`lint-source: OK` |
| §2.3 `diag.test.ts` 路径断言 | 属实并实施；`test/` 其余含 `/` 的断言都是内容字符串，不是路径比较 | `diag: the default path follows PI_CODING_AGENT_DIR` |
| §3.1 `formatCwd` 边界 / 大小写 / POSIX HOME 回退 | 属实并实施（`osHome` 作第三参数便于注入；`statusline-renderer.ts` 只传 `options.home`） | `formatCwd shortens only at a path boundary…`、`…ignores a POSIX HOME…` |
| §3.2 `countDirty` CRLF | 实施（git 自己的输出是 LF，属加固） | `countDirty: ## header excluded…` |
| §3.2 `cc-rows` CRLF | 属实并实施，但改在源头 `textOfResult` 一次性 `\r\n`→`\n`（`ccResult`、`obsRecall*`、`trimmedEndIndex`、`linesBetween` 都从它取文本），不在四个函数里各剥一次；`collapseCommand` 单独剥首行 `\r` | `ccResult: CRLF tool output…`、`obs_recall view: CRLF-delimited protocol lines…` |
| §3.3 `readImageBytes` `~\` | 实施；macOS 上只能断言「展开后未命中」，正向用例需 Windows | `readImageBytes: a failed stat memoizes as null…` 末行 |
| §3.4 diag 轮转重试 | 实施为 best-effort；注意 Node 的 `renameSync` 在 Windows 本就会替换已存在的目标，现实的失败是「文件被占用」（EPERM），此时 `unlink` 同样可能失败——仍在 `try/catch` 内，永不抛、不回退 stdio | `diag: rotation over an existing .log.1 replaces it and never throws`（macOS 上 rename 本就覆盖，为回归守卫） |
| 门禁 | check ✅ · 单测 551 ✅ · oracle 2256 ✅ · `pnpm run gaps`：1388 突变体，1004 被 law 杀，0 崩溃，44 gap 全是文件头已声明的限制 | 与上一轮全量相比新增 3 个位点：`statusRowLayout` 的 `<=` 与 `coreFooter.length > 0`（证明为等价守卫，已声明）、`new StatuslineRunner({ …, shellPath })` 的参数（夹具总是注入工厂，该分支在 rows oracle 不可达，已声明）；`onModelSelect` 的 `\|\| 0` 由新增「模型无上下文窗口」历史杀掉 |

---

## 1. Goals & Non-Goals

### Goals

Close the remaining Windows compatibility gaps in both the local/CI toolchain and runtime extension code while keeping macOS and Linux behavior unchanged:

1. **Toolchain & Lint Gates**: Make `pnpm run check` and `pnpm test` pass cleanly on Windows without Unix-only `.bin/tsc` shims or forward-slash path assumptions.
2. **Runtime Windows Safety**: Fix `formatCwd` prefix/case matching, CRLF (`\r\n`) handling in git dirty counts and tool rows, `~\` home expansion in `readImageBytes`, and best-effort log rotation on Windows.

### Non-Goals

- Do not alter `StatuslineRunner`'s kill semantics (`extensions/lib/statusline.ts` is an oracle anchor and `InProcessStatusline` is the default).
- Do not change any ANSI TrueColor palette or visual layout.

---

## 2. Part A — Toolchain & Test Portability

### 2.1 `scripts/check.mjs`

- Replace `execFileSync(join(repoRoot, "node_modules", ".bin", "tsc"), ["--noEmit"], ...)` with invoking TypeScript's JS entrypoint via `process.execPath` (e.g., `join(repoRoot, "node_modules", "typescript", "bin", "tsc")` or `createRequire(import.meta.url).resolve("typescript/bin/tsc")`) so it works identically on Windows, macOS, and Linux without `.cmd` or `shell: true`.

### 2.2 `scripts/lint-source.mjs` & `scripts/lint-comments.mjs`

- Normalize relative paths to POSIX separators immediately after `relative(...)`:
  - `lint-source.mjs`: `const rel = relative(repoRoot, abs).replaceAll("\\", "/");`
  - `lint-comments.mjs`: `const rel = relative(ROOT, abs).replaceAll("\\", "/");`
- This ensures `scope(f)` checks (`f.endsWith("lib/prefs.ts")`, `lib/diag.ts`, `lib/cc-style.ts`, `f === "extensions/claude-code-tui.ts"`) and `SKIP_PATH` / `ALLOW` match identically on Windows.

### 2.3 Cross-Platform Test Path Assertions

- Update `test/diag.test.ts` (around line 146) so expected paths use `join(...)` instead of hardcoded forward slashes (`"/tmp/agent-dir-x/logs/pi-claude-code-tui.log"`).
- Scan `test/` for any other assertions comparing `path.join()` / `path.resolve()` output against hardcoded `/` strings and normalize them.

---

## 3. Part B — Runtime Windows Fixes

### 3.1 `formatCwd` Boundary & Windows Case Handling (`extensions/lib/format.ts`, `extensions/lib/statusline-renderer.ts`)

1. **Path boundary safety (all platforms)**:
   - Strip any trailing `/` or `\` from `home` (unless `home` is a root like `/` or `C:\`).
   - Only shorten `cwd` to `~...` when `cwd` equals `home` OR the next character after `home` in `cwd` is `/` or `\`. (Prevents `/Users/gd` from shortening `/Users/gd32/proj` into `~32/proj`.)
2. **Windows case-insensitive matching**:
   - When `home` and `cwd` are Windows-style paths (drive letter `^[A-Za-z]:[\\/]` or contains `\`), compare the `home` prefix case-insensitively (`toLowerCase()`) so `c:\Users\Alice\proj` matches `C:\Users\Alice`.
3. **Git Bash `HOME` mismatch (`statusline-renderer.ts:56`)**:
   - Let `renderDefaultStatusline` pass `options.home` directly (falling back to `formatCwd`'s default), and in `formatCwd` if `process.env.HOME` is POSIX-style (`/c/...`) while `cwd` is Windows-style (`C:\...`), fall back to `homedir()` so `~` shortening still works under Git Bash.

### 3.2 CRLF (`\r\n`) Handling

1. **`extensions/lib/git-segment-provider.ts` (`countDirty`)**:
   - Split on `/\r?\n/` (or strip trailing `\r`) so blank `\r\n` lines are never counted as dirty files.
2. **`extensions/lib/cc-rows.ts`**:
   - `collapseCommand`: strip trailing `\r` from the first line (`cmd.split(/\r?\n/)[0] ?? ""` and check `/\r?\n/.test(cmd)` or `cmd.includes("\n")`).
   - `obsRecallPrefix` / `obsRecallBody`: handle `\r\n` line endings cleanly so `OBS_HEADER_LINE` and `OBS_CHUNK_LINE` match even when tool output uses CRLF.
   - `trimmedEndIndex` & `linesBetween`: strip trailing `\r` from yielded logical lines and trailing `\r\n` at end of output so stray `\r` never corrupts terminal rows.

### 3.3 `readImageBytes` Windows `~\` Expansion (`extensions/lib/cc-rows.ts:52`)

- Expand both `~/` and `~\`:
  ```ts
  const expanded = raw === "~" || raw.startsWith("~/") || raw.startsWith("~\\") ? `${homedir()}${raw.slice(1)}` : raw;
  ```

### 3.4 `diag.ts` Log Rotation on Windows (`extensions/lib/diag.ts`)

- When `statSync(logPath).size >= maxBytes`: try `renameSync(logPath, `${logPath}.1`)`; if that throws (e.g., Windows `EEXIST`/`EPERM` when `.log.1` already exists), best-effort `unlinkSync(`${logPath}.1`)` and retry `renameSync` once, keeping everything inside the existing `try/catch` (never throw, never fall back to stdio).
- Note: `lint-source.mjs`'s `prefs-writes-home` already exempts `lib/diag.ts`, so `unlinkSync` is permitted there.

---

## 4. Verification & Gates

### New / Updated Unit Tests

1. `formatCwd`:
   - Boundary check: `formatCwd("/Users/gd32/proj", "/Users/gd")` stays `"/Users/gd32/proj"`.
   - Exact match: `formatCwd("/Users/gd", "/Users/gd")` → `"~"`.
   - Windows case-insensitive match: `formatCwd("c:\\Users\\Alice\\proj", "C:\\Users\\Alice")` → `"~\\proj"`.
   - Trailing separator on `home`: `formatCwd("/Users/gd/proj", "/Users/gd/")` → `"~/proj"`.
2. `countDirty`:
   - CRLF output (`"## main\r\n M a.ts\r\n\r\n"`) returns `1` (not `2`).
3. `cc-rows`:
   - `collapseCommand("echo hi\r\necho bye")` → `"echo hi …"` (no `\r`).
   - `obsRecallPrefix` parses CRLF-delimited header/chunk lines cleanly.
   - `ccResult` strips `\r` from CRLF lines.
   - `readImageBytes` expands `~\...` paths.
4. `diag`:
   - Rotation over an existing `.log.1` succeeds cleanly.

### Required Gates

- `pnpm run check`
- `pnpm test`
- `pnpm run test:oracles`
- `pnpm run gaps` (no new uncategorized gaps in the 6 anchor files)
- Update `CHANGELOG.md` and add an implementation result table at the top of this spec.
