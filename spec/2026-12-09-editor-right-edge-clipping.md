# Spec: Fix `CodexStyleEditor` Right-Edge Character Clipping

- **Date**: 2026-12-09
- **Package**: `@georgedong32/pi-claude-code-tui`
- **Target File**: `extensions/lib/claude-tui-editor.ts`
- **Test Files**: `test/claude-tui-editor.test.ts`, `test/render-invariants.property.test.ts`
- **Status**: Implemented (see the result table below)

> **实施结果（2026-12-09；下文为原始 spec，未改动）**
>
> | 节 | 结论 | 依据 |
> | --- | --- | --- |
> | §2.1–2.2 锁定 padding、先扣 gutter 再排版 | 已做 | `super(…, { paddingX: 0 })`，`setPaddingX` 被吸收；`layout(width - 2)`，去掉 `strip1`；宽度 ≤ 2 时直接委托并截断 |
> | §2.3 边框整宽 | 已做（按结构定位，计数取自边框） | 帧的结构固定：顶边框、正文行、底边框、菜单行——菜单被抬到框上方，所以没有菜单时最后一行就是底边框，有菜单时才按形状找；正文行不再靠 `isEditorBorderLine` 跳过（用户输入的 `────` 现在也带 gutter）。用 pi-tui 的 `renderTopBorder(width, n)` / `renderBottomBorder` 按整宽重画，`n` 是 `Editor` 的私有状态，所以取内层边框上完整的 `↑/↓ N more`；内层窄到放不下整个计数时（宽 12–13 列且两位数以上）保留 pi-tui 截断的那一行并补 `─`，不猜数字；没有箭头就画素边框 |
> | §2.4 菜单行 | 已做（缩进两列） | 按括号里的方案：菜单行加 `"  "` 与正文对齐并截到整宽（视觉变化，已记 CHANGELOG） |
> | §2.4 鼠标纵向 | 已做（已验证原来是错的） | 探针：菜单打开时点正文行 → 应用了补全项 `/beta`；点菜单行 → 只是移动光标。按 `Editor.handleMouse` 的行号规则换算：菜单行 `y + 正文行数 + 2`，框内行 `y − 菜单行数`；列统一扣 2 |
> | §3.1 回归用例 | 已做 | 9 条单测 + 1 条 property（5–200 列任意宽度不丢字，旧代码缩到 `["a","漢","a","a"]` @ 6 列即红）。旧代码上 7 条红；「边框满宽」那条旧代码本来就过（旧边框按整宽画），它是新代码边框重画的守卫（去掉重画即红）。另加「窄边框不谎报计数」（宽 12、13 列隐藏 18 行时不得出现 `↑ 1 more`）。逐个突变验证：去边框重画 / 只按数字猜计数 / 去纵向换算 / 菜单行不换算 / 列不扣 gutter / `setPaddingX` 改回透传 / 按整宽排版，各红 2 / 1 / 1 / 1 / 2 / 1 / 4 条 |
> | §3.2 门禁 | 全绿 | `pnpm run check`；`pnpm test` 494；`pnpm run test:oracles` 1194；`bench-runtime` 5 PASS（帧 p95 23 µs） |
> | §4 跟进 | 未动 | `cc-notices.ts` / `prefs.ts` 没改，等泄漏的错误原文 |

---

## 1. Problem Statement & Verified Root Cause

In `pi` fullscreen/regular TUI, the custom input box (`CodexStyleEditor`) clips the rightmost visible character on every wrapped/full line.

### Root Cause (Two Compounding Defects)

1. **`pi` overwrites `paddingX` to `0` on mount and settings sync**
   - `CodexStyleEditor` calls `super(tui, theme, keybindings, { paddingX: 1 })` (`extensions/lib/claude-tui-editor.ts:131`).
   - Immediately after constructing the custom editor, `pi`'s `InteractiveMode.setCustomEditorComponent()` (`interactive-mode.js:2422-2423`) executes:
     ```js
     if (newEditor.setPaddingX !== undefined) {
         newEditor.setPaddingX(this.defaultEditor.getPaddingX());
     }
     ```
   - `InteractiveMode.applyRuntimeSettings()` (`interactive-mode.js:1746`) and `onEditorPaddingXChange` (`interactive-mode.js:4441`) do the same.
   - `SETTINGS_DEFAULTS.editorPaddingX` in `pi` is `0` (`settings-defaults.js:44`). As a result, `this.paddingX` is reset from `1` to `0`.

2. **Post-layout 2-column gutter insertion overflows `width` and triggers `truncateToWidth` clipping**
   - In `@earendil-works/pi-tui` `Editor.render(width)` (`editor.js:398-475`):
     - When `paddingX === 0`: `contentWidth = width`, `layoutWidth = Math.max(1, width - 1)`, `leftPadding = ""` (0 spaces), `rightPadding = ""`.
     - Each rendered text line already occupies up to `width` columns (`width - 1` chars of text + 1 column reserved for cursor/trailing space), with **no** leading space.
   - `CodexStyleEditor.render(width)` (`extensions/lib/claude-tui-editor.ts:173-202`) calls `this.layout(width)` (full `width`), then runs:
     ```ts
     const strip1 = (l: string) => (l.startsWith(" ") ? l.slice(1) : l);
     core[i] = truncateToWidth(`${prompt} ${strip1(core[i]!)}`, width, ""); // +2 cols
     core[i] = truncateToWidth(`  ${strip1(core[i]!)}`, width, "");        // +2 cols
     ```
   - When `paddingX === 0`:
     - `strip1` removes `0` columns (unless the user literally typed a leading space, in which case it corrupts user text by eating their space).
     - Prepending `"❯ "` / `"  "` adds `2` columns → line width becomes `width + 1` (or `width + 2` with cursor at EOL).
     - `truncateToWidth(..., width, "")` chops the rightmost 1 character on every full wrapped line.
   - Even when `paddingX === 1`:
     - `Editor.render(width)` sets `contentWidth = width - 2`, `layoutWidth = width - 2`, and relies on `rightPadding` (1 col) for cursor overflow at EOL.
     - `strip1` removes `1` col, `"❯ "` adds `2` cols → total becomes `width + 1`, so a full line with cursor at EOL still clips the cursor/last cell.

---

## 2. Design & Implementation Plan

### 2.1 Own the 2-Column Gutter Before Layout (Do Not Over-Layout and Truncate)

Let `GUTTER_WIDTH = 2` (`"❯ "` on the first text row, `"  "` on continuation rows).

1. **Lock base `Editor` horizontal padding to `0`**
   - Pass `{ paddingX: 0 }` to `super(tui, theme, keybindings, { paddingX: 0 })`.
   - Override `setPaddingX(_padding: number): void` as a no-op (keep `super`'s `paddingX` at `0`) so `pi`'s `setCustomEditorComponent` / `applyRuntimeSettings` / `/settings` never re-introduces double padding or shifts column geometry.
   - Add a brief external-constraint comment explaining why `setPaddingX` is absorbed (referencing `InteractiveMode.setCustomEditorComponent` syncing `defaultEditor.getPaddingX()`).

2. **Layout inner content at `innerWidth = Math.max(1, width - GUTTER_WIDTH)`**
   - In `CodexStyleEditor.render(width)`:
     - When `width <= GUTTER_WIDTH` (narrow-terminal guard, e.g., `width = 1` or `2`):
       - Delegate safely and clamp every output row with `truncateToWidth(line, width, "")` so `visibleWidth(line) <= width` never breaks.
     - When `width > GUTTER_WIDTH`:
       - Compute `const innerWidth = width - GUTTER_WIDTH;`.
       - Call `this.layout(innerWidth)` instead of `this.layout(width)`.
       - Because `this.paddingX === 0`, `Editor.render(innerWidth)` wraps text at `layoutWidth = Math.max(1, innerWidth - 1)` and guarantees each text row (including cursor at EOL) has `visibleWidth <= innerWidth`.
       - Remove `strip1` completely — do not strip leading spaces from user text.
       - For each non-border row in `core`:
         - First text row: `${prompt} ${row}` (exact width `2 + innerWidth === width`).
         - Continuation text rows: `  ${row}` (exact width `2 + innerWidth === width`).
         - Keep `truncateToWidth(..., width, "")` as a final defensive clamp (guards against pathological wide graphemes / upstream bugs).

3. **Render Borders at Full `width`**
   - Because `super.render(innerWidth)` draws top and bottom borders at `innerWidth` (`width - 2`), stretch/re-render border rows (`core[0]` and `core[bottomIdx]`) to full `width`:
     - Preserve `this.borderColor` and any scroll indicator label (`↑ N more` / `↓ N more`) produced by `Editor`.
     - Preferred approach: use `Editor`'s existing `renderTopBorder(width, hiddenAbove)` / `renderBottomBorder(width, hiddenBelow)` if accessible, or extract a small pure helper `stretchEditorBorderLine(line, width, color)` that expands a `─` border (with or without `↑/↓ N more`) to exact `width` columns.
     - Verify `visibleWidth(borderLine) === width` for all `width >= 1`.

4. **Align Autocomplete Rows & Mouse Hit-Testing**
   - **Autocomplete rows**: `lines.slice(bottomIdx + 1)` are rendered at `innerWidth`; keep them `<= width` (or prefix with `"  "` so they align with text start, clamped to `width`).
   - **Mouse hit-testing (`handleMouse`)**:
     - Override `handleMouse(event)` on `CodexStyleEditor`:
       - When `event.width > GUTTER_WIDTH`, adjust the horizontal coordinate before delegating to `super.handleMouse(...)`:
         `{ ...event, x: Math.max(0, event.x - GUTTER_WIDTH), width: event.width - GUTTER_WIDTH }`.
       - Note: `CodexStyleEditor` lifts autocomplete rows above `core`; keep existing vertical click behavior intact or adjust `y` only if verified against `Editor.handleMouse` without breaking click-to-focus/cursor placement.

5. **Keep Existing Guarantees Intact**
   - `this.lastWidth` in `Editor` is automatically set to `layoutWidth` of `innerWidth` inside `super.render(innerWidth)`, so vertical cursor navigation (`Up`/`Down`, `isOnFirstVisualLine`, `isOnLastVisualLine`, `pageScroll`) automatically matches the visual wrap width!
   - `restyleEditorCursor`, blink timer lifecycle, `Shift+Tab` interception, and narrow-width ZWJ emoji fallback in `layout()` remain unchanged.

---

## 3. Acceptance Criteria & Tests

### 3.1 Red-First Regression Tests (`test/claude-tui-editor.test.ts`)

Add tests that **fail on unchanged code** and **pass after the fix**:

1. **No right-edge clipping with `paddingX` synced to `0` (the real `pi` mount path)**:
   - Construct `CodexStyleEditor`, explicitly call `editor.setPaddingX(0)` (mirroring `InteractiveMode.setCustomEditorComponent`), set text to a long ASCII string (e.g., `"0123456789".repeat(12)` = 120 chars), render at `width = 40` (and `width = 80`).
   - Strip ANSI + `"❯ "` / `"  "` gutter from all non-border rows, join them, and assert the reconstructed text **equals the exact 120-char input** (zero dropped characters at any line break).
2. **No right-edge clipping with CJK double-width characters**:
   - Repeat with a long CJK string (e.g., `"测试字符宽度换行".repeat(10)`), render at both odd and even widths (`width = 39`, `40`), assert zero dropped characters and every line has `visibleWidth(line) <= width`.
3. **Leading spaces in user text are preserved**:
   - Input `"   indented"` → rendered first text line contains `"❯    indented"` (the old `strip1` ate the first user space when `paddingX === 0`).
4. **Cursor at EOL on a full wrapped line is not clipped**:
   - Input exact `layoutWidth` chars so cursor sits at EOL, render focused with `blinkOn = true`, assert both the last character AND the cursor bar (`BAR`) are present and `visibleWidth(line) <= width`.
5. **Borders span full `width`**:
   - Assert top and bottom border rows have `visibleWidth === width` (both plain borders and scrolled `↑/↓ N more` borders).
6. **`setPaddingX` immunity**:
   - Calling `editor.setPaddingX(0)`, `editor.setPaddingX(1)`, `editor.setPaddingX(3)` never causes character loss or width overflow.
7. **Mouse click column alignment**:
   - Clicking at `x = 2 + k` on the first text row places the cursor at column `k` (not `k + 2`).

### 3.2 Existing Gates (All Must Pass)

- `pnpm run check`
- `pnpm test` (including `test/render-invariants.property.test.ts` across narrow widths `1..200`)
- `pnpm run test:oracles`
- `node --expose-gc scripts/bench-runtime.mjs` (render hot-path gate)

---

## 4. Follow-Up Note (Out of Scope for This Patch)

The user also reported seeing JSON/rendering error text leaking to the frontend after editing `pi` config. Code inspection ruled out `extensions/lib/prefs.ts` and `extensions/lib/statusline-inprocess.ts` (both catch and suppress JSON errors); the likely source is `pi`'s `collectSettingsDiagnostics()` (`Warning: Invalid settings file ...`) passing through `cc-notices.ts` in `compact` mode. **Do not** alter `cc-notices.ts` or `prefs.ts` in this patch — wait for the exact leaked error string/screenshot from the user before designing a separate fix.
