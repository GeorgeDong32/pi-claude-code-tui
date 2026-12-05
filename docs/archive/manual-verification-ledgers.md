# Manual verification — executed ledgers (archive)

Moved verbatim from `docs/manual-verification.md` on 2026-12-05: these are dated records of verification runs that already happened, kept for traceability. The live checklist is `docs/manual-verification.md`.

## 11. Lifecycle fixes (spec 2026-10-07 P0-1) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

These are the host-timing/visual counterparts of the automated
`test/entry-lifecycle.test.ts` / statusline runner suites.

- [x] **`pi -p "hello"` output has no thinking tip** and the print session
      writes no `cc-tui/observation-packed` entry (check the session file
      afterwards). Broken looks like: the one-time "ctrl+t toggles collapsed
      thinking" tip appearing in `-p` output, or packed rows in child sessions.
      *Evidence: run/ht1 print-mode logs — stdout exactly `ok`, 0 packed entries.*
- [x] **TUI `/reload` round-trip**: after `/reload`, a repeatable core
      configuration warning still displays (isolated test config — see the
      P0-2 joint protocol in §13; do not assume a CLI flag name).
      *Evidence: run/ht1 — `--effort ultra` (core flag) warns each start, no
      accumulation. Cross-package note: core's effort warning itself
      double-displays (its DC3 dual-write), with AND without cctui — core's
      issue, not this package's.*
- [x] **`/claude-tui off → on`**: header/editor/status widget all return; no
      duplicate thinking tip; packed rows and notifications behave.
      *Evidence: run/ht1 after-off/after-on snapshots — header + footer chip
      gone and back; tip exactly once across the cycle.*
- [x] **Shutdown cleanliness**: quit pi after a run — no lingering
      statusline child processes (`ps` while a slow custom script would have
      been in flight) beyond the TERM→KILL window.
      *Evidence: run/ht1c — `sleep 30` script in flight at quit; no survivor
      3s later.*

## 12. Core tool display (spec 2026-10-07 P1-1) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

- [x] **Force mode goal rows**: with `toolRows: true` (or `/claude-tools on`),
      the core goal-family tools render one-line CC rows —
      `⏺ propose_goal_draft(verify goal row rendering end to end)` and
      `⏺ get_goal({})` (bounded JSON fallback). **Correction (follow-up
      batch)**: `goal_question` and `apply_goal_tweak` DO exist in core —
      they are drafting/tweak-phase-gated (active only during `/goals`·
      `/sisyphus` drafting and `/goal-tweak` flows); real-flow rows
      verified: `⏺ goal_question(The current objective reads …)` during a
      `/goal-tweak` interview and `⏺ apply_goal_tweak(…)` + `⎿ Goal tweak
      applied. …` (asking for them OUTSIDE the phase correctly reports them
      unavailable). *Evidence: run/ht2b (first batch) + run/ht2g
      (follow-up, core e98ce4a).*
- [x] **Generic schema rows**: any newly registered core tool with a
      recognizable top-level string param summarizes without a per-name
      branch; tools with no schema window render the bounded JSON fallback.
      *Evidence: run/ht2b (schema summary + `{}` fallback).*
- [x] **obs_recall**: an error recall keeps its raw text —
      `⏺ Recall Observation(obs_nonexistent1 · start)` +
      `⎿ Unknown observation id: obs_nonexistent123`; the multi-page header
      is now verified against a populated pack — after a real large tool
      result, `⏺ Observation Packed(bash · 2.7k tokens avoided)` and the
      real-id recall renders `⎿ 2.3KB · 398 lines · start→+2.3KB · more ▸`
      (next_offset=2388, eof=false). *Evidence: run/ht2 (first batch) +
      run/ht2i (follow-up).*
- [x] **Proxy / direct MCP rows**: a native MCP tool
      (`mcp__dummy__echo_search`, local stdio server) renders
      `⏺ dummy - echo_search (MCP)(query=…)` + `⎿ dummy echo: …`.
      The follow-up batch exercised the remaining shapes on the real
      render path (probe-sourced tools, source documented in the ledger):
      proxy `mcp` → `⏺ dummy - echo_search (MCP)(tool=… args=…)`;
      env-allowlisted direct `dummy_echo` (PI_CORE_MCP_DIRECT_SERVERS=dummy)
      → `⏺ dummy - echo (MCP)(note=…)`; bare `mcp_bareprobe` → generic row
      WITHOUT the (MCP) badge. Host facts: `--no-extensions` also disables
      MCP registration; mcp.json default (codemode) exposure keeps MCP
      tools code-only — use exposure "direct" for model-callable tools.
      *Evidence: run/ht2f + run/ht2d (first batch); run/ht2h/ht2h2
      (follow-up).*

## 12.5 Usage numbers shown once (spec 2026-10-07 P1-2) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

- [x] During a run with core publishing workingStats, the cc-status row shows
      cost and ctx% exactly once: while the statusline script has output the
      numbers live on the script row and the core segment keeps only
      ↑/↓/R/tok-s; with the statusline disabled/pending/failed the RIGHT group
      shows them and the core segment drops `$…` / `…% ctx`. A true zero
      (`$0.000`, `0% ctx`) counts as present (never dropped as "missing").
      `pi -p`-style sessions and native-footer mode show no extra copies.
      *Evidence: run/ht1 (script row `Ctx 0% (0/1M)`, right collapsed),
      run/ht3 (off → right group `Ctx 1%(10k/1.0M)│$0.0008`; native footer →
      pi stock line only), run/ht4a (mid-run `↑3k · ↓64 · ⚡10 tok/s` +
      right group), run/ht3c (persistent error row + self-heal). The
      WAITING state (script in flight after a refresh) is now stably
      captured with a controlled slow script (follow-up batch,
      run/ht3w/ht3w2): during the in-flight window no script row exists
      and the right group holds the numbers; a script slower than the
      runner timeout lands in the error state (`cmd failed (timeout)`);
      `sleep 1` shows the script row + collapsed right group. NOTE: the
      "set false-cmd three times" recipe below cannot reach the 3-failure
      threshold (each `set` recreates the runner and resets the counter) —
      use `set` once plus real turns (message_end refreshes).*

## 13. Core-bus handoff (spec 2026-10-07 P0-2) — executed 2026-10-08 (see the [evidence ledger](evidence/2026-10-08-host/LEDGER.md))

Automated joint fixtures (`test/core-bus.joint.test.ts`) drive the real core
bus/notify/fallback for the three review scenarios; the items below are the
host-timing counterparts that automation cannot see. Use an ISOLATED test
agentDir/settings fixture (PI_CODING_AGENT_DIR to a temp dir); never touch the
daily settings. Record host version, both repo revisions, launch args, result.

- [x] **Both load orders + a repeatable config warning + `/reload`**: with a
      deterministic warning source (e.g. an invalid effort pin or profile in
      the isolated settings), start pi with extensions in core-first order,
      `/reload`, confirm the warning shows exactly once; repeat with cctui
      first. Do not assume a CLI flag name — use whatever the isolated config
      can trigger deterministically.
      *Evidence: run/ht1 (core-first) + run/ht4a (tui-first) — `--effort
      ultra` warns per session_start in both. Follow-up re-verification on
      the FIXED core (e98ce4a, run/ht4r-*): the warning now displays
      exactly once per session_start in core-only and both TUI orders,
      re-fires once after /reload, and each NEW warning displays once
      across the off/on handover (the first batch's doubled display was
      core's DC3 dual-write, fixed at core 25c38b2).*
- [x] **`/claude-tui off → on` + native footer toggle**: notifications, packed
      rows and the footer show no unexpected duplicates; after off the footer
      slot is the host stock footer (no cc-footer widget, no downgrade row);
      after on the rows return.
      *Evidence: run/ht1 after-off/after-on, run/ht3 native-footer.*
- [x] **TUI load failure after reload** (isolated fixture with a deliberately
      broken cctui entry): core's own session_start paths own the display —
      the footer slot and warnings come from core, not a stale replica.
      *Evidence: run/ht4e — mid-session entry break + `/reload`: session
      survives, core fallback warnings + core modes footer + stock usage
      line, no stale cc surfaces. (Startup-time breakage aborts pi entirely —
      run/ht4c — a different host behavior, recorded.)*
- [ ] **Economy downgrade row**: with the observation-pack degraded in the
      isolated fixture, the dim `[core] … degraded` row appears between the
      statusline rows and the hints line, in both footer modes.
      *OPEN — cannot be triggered on this host: `probePiCompat` gates on
      `pi < 0.87.0` (host is 1.0.2) and exposes no override; patching core is
      out of scope. Recovery: re-run on a pi < 0.87 host. The rendering path
      is covered by joint C6 + composeFooterLines tables.*


## 14. 2026-10-08 follow-up evidence ledger — terminal items executed; economy row OPEN

Current implementation baseline: TUI `d846302` + the 2026-10-08 follow-up
batches (U-F1 basis fix, J-USAGE joint suite, H-T evidence + the same-day
follow-up: notify re-verification, goal/obs/MCP/waiting/macrotask rows),
core `e98ce4a` (fixed snapshot: D4 withdrawal + C5 lifecycle + effort
notify fix), pi host 1.0.2. Automated
status: 278 passing / 0 skipped tests + clean typecheck;
`test/modes-producer.joint.test.ts` drives the REAL core modes producer
through the real bus into this package's real entry wiring (status row +
statusline JSON through the actual script protocol) — factory-fixture-level
evidence. H-T1–H-T5 terminal evidence was executed on 2026-10-08 via a PTY
driver with pyte screen emulation — see the
[host evidence ledger](evidence/2026-10-08-host/LEDGER.md) (per-item logs and
visible-screen snapshots). ~~Remaining OPEN: the economy downgrade row (host
version gate) and the multi-page obs_recall header (needs a populated
observation pack).~~ **2026-10-08 correction**: the multi-page obs_recall
header WAS captured in the same-day follow-up (`run/ht2i`:
`2.3KB · 398 lines · start→+2.3KB · more ▸`) — only the economy downgrade
row remains OPEN. XPKG-09-HOST ordering evidence delivered (both load
orders, live widget updates; best-effort semantics described, not a general
async guarantee).

**2026-10-09 additions** (LEDGER "bare-MCP + widget-order correction"
batch, core `c4dab5f`): H-T2j — the accurate bare-MCP acceptance (tool
name exactly `mcp` with `args.tool` missing/empty/unparseable + the valid
control) executed on the real host in BOTH takeover modes, all PASS;
H-T5's macrotask causal narrative corrected against the host source (pi
awaits session_start handlers strictly in load order — nothing registers
"during" an await; widget stacking is insertion-order with re-set moving
to the map tail); the economy downgrade row re-verified and kept OPEN
with structurally-unreachable conditions spelled out.

The pre-existing cross-module reload ownership observation for
pi-proto-adapter is a separate investigation, not a completed fix or a reason
to silently skip an affected terminal scenario.

## 15. cc-notices (spec 2026-10-13) — executed 2026-10-13 (verification record: `~/Coding/Pi-Extension/specs/design/VERIFY-2026-10-13-cc-notices.md`)

- [x] **Compact boot**: with a broken `models.json`, the two startup notices above the input are each a single line ending `· /claude-notices` (baseline was a 4-line Error block + a 7-line Warning block).
- [x] **Short single-line passthrough**: `/thinking foo` renders the identical one-liner as bare pi (no pointer appended).
- [x] **`/claude-notices` + ctrl+o**: appends `⏺ Notices(N · x errors · y warnings) · latest… (ctrl+o to expand)`; ctrl+o expands every notice in full (long paths intact, dim HH:MM:SS, `×N` on repeats). A second ctrl+o collapses everything.
- [x] **Quiet mode**: `/claude-notices mode quiet` → new notices render zero transcript rows and the footer hint row gains a right-pinned `⚠ N notices · /claude-notices` chip that updates immediately (no key press); `/claude-footer on` keeps the chip visible.
- [x] **On/off contrast**: `/thinking <200-char garbage>` compacts while enabled; after `/claude-tui` (off) the same command renders the native multi-line block. The off feedback mentions unread notices when any exist.
- [x] **Narrow terminal (quiet)**: the chip stays whole; the hint side truncates first.
- [ ] **Click-to-expand (fullscreen only)**: clicking the `⏺ Notices` row toggles it — pty-level click could not reach transcript entries (overlay clicks verified working; see the verification record), so this needs a real-terminal click. Override logic is unit-pinned (N-T6).
- [x] **Persistence**: `notices.mode` survives restart via `claude-tui.json` (sibling keys intact); notices themselves are process-scoped by design (no log file).

## 16. API error rows (spec 2026-10-13) — executed 2026-10-13 (verification record: `~/Coding/Pi-Extension/specs/design/VERIFY-2026-10-13-cc-api-error-row.md`)

- [x] **Per-attempt rows**: a dead-endpoint model renders each failed attempt as `  ⎿  API Error: Connection error.` (baseline was bare `Error: Connection error.`).
- [x] **Long error fold**: a 400 with a long JSON body folds to `⎿  API Error: 400` + `... +19 lines (ctrl+o to expand)`; ctrl+o reveals the full wrapped body under the gutter.
- [x] **Off contrast**: after `/claude-tui` (off), new errors render the native bare red lines again.
- [x] **Resume replay**: `pi --session <id>` replays an old errored session with the CC rows.
- [x] **Interrupted / truncated**: dim `⎿  Interrupted · …` and the red truncated row are covered by the real-component matrix (A-T3) — the probe env has no working streaming model, per spec fallback.
- [ ] **Click-to-expand (fullscreen only)**: same pty limitation as cc-notices §15 — needs a real-terminal click on the `⎿  API Error:` row; the MouseRegion toggle is unit-pinned (A-T5).

## 17. Statusline in-process rendering (STATUSLINE-PERF-PLAN SP1–SP3) — executed 2026-10-25 (unit/parity evidence in test/statusline-renderer.test.ts; items below are the live-TUI checks)

- [ ] **Default row, zero fork**: `/claude-statusline on` (no custom command) renders the standard `~dir │ ◆branch ±N │ model │ Ctx p% (u/w) │ $cost` row; `ps` during an active turn shows no `bash -c`/`jq` children for the statusline (git status may appear at most once per 10s window).
- [ ] **Branch switch immediacy**: `git checkout -b other` in the session repo — the `◆` segment flips within ~1-2s (watchFile poll), no turn needed.
- [ ] **Dirty early refresh**: edit + `git add` a tracked file → `±N` updates within ~1-2s; a purely untracked new file may lag up to 10s (documented semantic).
- [ ] **Custom command path intact**: `/claude-statusline set 'echo hello'` shows the script output row; `/claude-statusline set ''`… is invalid — use `/claude-statusline on` to return to the bundled default (in-process).
- [ ] **forceScript escape hatch**: with `"statusLine": {"forceScript": true}` in `~/.pi/agent/claude-tui.json`, the default row renders via the bash script (needs jq) — byte-identical to the in-process row; flip back after comparing.
- [ ] **Coalescing (tick-level)**: message_end and agent_settled arriving in the same tick refresh once; cross-tick arrivals still refresh twice (both async dispatches) — visible as at most one footer repaint per same-tick pair.

## 18. /resume switch tool rows (spec 2026-11-03, channel phase + T7 snapshot) — executed 2026-11-03 (verification: specs/design/VERIFY-2026-11-03-resume-toolrows.md; live checks via rex-driven tabs)

- [x] **State A (forced prefs, the fix's target)**: with `"toolRows": true`, an in-process `/resume` (picker → select a session with tool calls) renders history rows CC — `⏺ read(...)` + `⎿  Read N lines (ctrl+o to expand)`; native fingerprints (`$ cmd` / `(N earlier lines` / `Took Xs`) absent. The history render happens while the entry is a **freshly re-instantiated** extension (pi re-runs loadExtension on switch) whose inherited phase snapshot is `window` — the T7 path.
- [x] **State B (auto + external owner)**: prefs key removed → switch renders history rows native **with no notice** (owner-detected auto-off is not the suspicious window — flag condition includes `toolRowsEnabled`; no false positive). The notice's positive path is unit-pinned (entry resolver wiring + RS flag lifecycle tests).
- [x] **State C (off regression anchor)**: `/claude-tui off` → a new read tool call renders the native bare row (phase `user-off` cannot be rescued by `forced`); `/resume` while off keeps history native and emits **no notice**; the post-switch re-enable restores CC chrome (footer/editor).
- [ ] **State D (/fork same window)**: `/fork` shares the switchSession → finishSessionReplacement → renderBeforeBind path with `/resume` (spec §1.1); the multi-level fork picker is not reliably pty-drivable (same class of limitation as §15/§16 click items) — mechanism-equivalent to State A, not key-by-key driven. `--session`/`-c` direct opens were regression-checked CC throughout the investigation.
