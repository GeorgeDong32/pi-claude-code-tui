/**
 * Claude Code TUI 复刻扩展（v2 — 全页面复刻）
 * 参考 Claude Code 官方源码 UI（spinnerVerbs / Clawd / BuiltinStatusLine / PromptInput /
 * AssistantToolUseMessage），在 pi 上复刻其 TUI 观感：
 * - 启动头：Clawd 吉祥物 + "Claude Code vX" + 模型名（第三方模型名原样保留）+ cwd
 * - 输入框：CC 式半开圆角边框（只有上下边）+ accent 块状光标（移植自 MIT 的
 *   pi-claude-code-tui 包，见 lib/claude-tui-editor.ts）
 * - 工具行（pi ≥ 1.0.1）：官方渲染器通道 pi.registerToolRenderer —— 单一
 *   resolver 按槽位（call/result/shell）合并 CC 渲染器与 next() 的原渲染器，
 *   内置七件 + 无自带渲染器的第三方/MCP 工具渲染为 CC 风格 `⏺ Tool(args)`
 *   + `⎿  输出`（错误红色、edit 带彩色 diff、read 折叠摘要），renderShell
 *   "self" 去掉背景盒；自带渲染器的第三方工具 auto 让路，显式 on
 *   （/claude-tools on）时接管（subagent / obs_recall 的 result 豁免）。
 *   只换渲染器，execute 与参数从不触碰；旧机制（registerTool 重注册
 *   内置七件 + ToolExecutionComponent 原型补丁）已删，spec
 *   2026-10-03-pi-1.0-tool-renderer-migration
 * - pi 1.1.0 适配（outputPad）：ToolRenderContext 新增必填 durationMs /
 *   outputPad（上下文由 pi 传入，本包不镜像该类型，无需改动）；
 *   outputPad 不影响 self 壳 —— updateDisplay 的 setPaddingX 只打在
 *   instanceof Box 的默认壳 contentBox 上，self 壳是 plain Container，
 *   1.0.1/1.1.0 均零 padding、render(width) 原样透传全宽，官方类型注释
 *   明示 self 壳渲染器自行决定是否消费 outputPad。CC 工具行保持 CC
 *   原生第 0 列顶格，故不消费 outputPad，宽度数学与 golden 字节不变
 *   （详见 CHANGELOG Unreleased 的 1.1.0 条目）
 * - Thinking 折叠：折叠开关本身是 pi 原生设置（hideThinkingBlock / ctrl+t），
 *   本扩展只把折叠标签换成 CC 风格 `✻ Thinking… (ctrl+t to expand)`，
 *   并在用户未做过选择时一次性提示快捷键
 * - Spinner：✻ 花型动画 + Claude 橙 + CC 同款 187 词表（Clauding→Piing 彩蛋）——
 *   每 run 加权抽一个定终身（骨干词高频、彩蛋稀有，CC 本尊是等概率抽样不轮换），
 *   词面有 claudeShimmer 流光扫过 + (esc to interrupt · Ns)
 * - 收尾：✻ Worked for 12s（CC 过去式动词）
 * - 状态栏：模型 │ Context 23% (50k/200k) │ $0.042（/claude-footer 切换；
 *   开原生底栏时自动隐藏，避免与 pi-mcp-adapter / pi-lens 的 footer 重复）
 *
 * 入口结构（spec P2-1）：本文件只保留加载期注册（渲染器 resolver、packed
 * entry renderer、markdown transformer、命令）与事件路由；全部可变状态与
 * 生命周期归 lib/replica-session.ts 的 ReplicaSession。
 *
 * Commands:
 *   /claude-tui  — 裸命令开设置面板（effort 式 select 循环；on|off|toggle 直切整套复刻 UI，off 时工具行一并回 stock）
 *   /claude-tools — CC 工具行：on / off / auto（auto 碰到别家自动让路）
 *   /claude-verb — 立即换一个随机动词
 *   /claude-footer — 开/关原生底栏（开：兼容其它扩展 footer；关：CC 极简风）
 */

import { InteractiveMode, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MouseRegion } from "@earendil-works/pi-tui";
import {
	
	ccCall,
	ccThenRunCall,
	mcpArgsSummary,
	mcpDisplayName,
	callArgsFor,
	createWidthCache,
	dotStatus,
	type CCTheme,
	ccResult,
	displayToolName,
	obsRecallDisplayView,
	packedEventRows,
} from "./lib/cc-rows.ts";
import { bgTaskRows } from "./lib/bg-task-row.ts";
import { isBuiltinToolName, planResolverTakeover } from "./lib/takeover-rules.ts";
import { assistantWhiteText, userMessageBar } from "./lib/cc-markdown.ts";
import { patchCompactionRow, restoreCompactionRow } from "./lib/cc-compaction-row.ts";
import { patchApiErrorRow, restoreApiErrorRow } from "./lib/cc-api-error-row.ts";
import { patchSkillRow, restoreSkillRow } from "./lib/cc-skill-row.ts";
import { createSkillOrderPatch } from "./lib/cc-skill-order.ts";
import { weightedVerbSample } from "./lib/spinner-verbs.ts";
import { SubagentPresentationBridge } from "./lib/subagent-presentation.ts";
import { drawCcAsyncFrame, drawCcFleetFrame } from "./lib/cc-subagent-rows.ts";
import { defaultPrefsPath, loadPrefs, resolveNoticeMode, resolveStatusLinePrefs, savePrefs } from "./lib/prefs.ts";
import {
	noticeModeMenuItems,
	rootMenuItems,
	statuslineMenuItems,
	toolRowsMenuItems,
	type CcTuiMenuState,
} from "./lib/settings-menu.ts";
import {
	buildNoticeSnapshot,
	createNoticeExpansionTracker,
	createNoticeTaps,
	installFatalExitDump,
	noticeChip as noticeChipText,
	noticeEntryRows,
	sharedNoticeCenter,
	type NoticeMode,
} from "./lib/cc-notices.ts";
import { createNotificationAdapter, readPmStatus } from "./lib/pm-capability.ts";
import { runningBgShells } from "./lib/bg-tasks-capability.ts";
import { createObsAdapter, type ObsSavingsSite } from "./lib/obs-savings.ts";
import { createCoreBusClient, createFooterChannel, readCoreUsage } from "./lib/core-bus.ts";
import { PrototypeMethodAdapter } from "./lib/pi-proto-adapter.ts";
import { ReplicaSession, type UiSlots } from "./lib/replica-session.ts";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const gray = (s: string) => `\x1b[38;2;153;153;153m${s}\x1b[39m`;

export default function (pi: ExtensionAPI) {
	const prefsPath = defaultPrefsPath();

	// --- cc-notices (spec 2026-10-13): process-wide center + DEC-N11 guard ---
	// Mode loads once; afterwards only /notice mode … changes it. The
	// fatal-exit dump is registered once per process (DEC-N9).
	const noticeCenter = sharedNoticeCenter();
	noticeCenter.setMode(resolveNoticeMode(loadPrefs(prefsPath).notices?.mode));
	installFatalExitDump(() => noticeCenter);
	// `repaint` is bound to the session's requestRender right after the
	// session exists; before that the taps' quiet fallback is a no-op —
	// harmless: startup notices repaint via the host's own ui anyway (S1).
	const noticeTaps =
		typeof InteractiveMode?.prototype?.showError === "function"
			&& typeof InteractiveMode?.prototype?.showWarning === "function"
			? createNoticeTaps(InteractiveMode.prototype, {
				center: () => noticeCenter,
				repaint: () => repaint(),
			})
			: null;
	if (noticeTaps === null) {
		console.warn(
			"[claude-tui] InteractiveMode.showError/showWarning missing — cc-notices disabled, notices stay native",
		);
	}

	// --- Thinking-block preference probe (tip gate; session owns the tip) ---
	const settingsPath = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "settings.json");
	const thinkingPrefExplicit = (): boolean => {
		try {
			if (!existsSync(settingsPath)) return false;
			const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { hideThinkingBlock?: unknown };
			return typeof settings.hideThinkingBlock === "boolean";
		} catch {
			return true; // unreadable settings: stay quiet rather than nag
		}
	};

	// --- P0-2: one core-bus client for the three channels (notifications /
	// obs sites / display.footer); the session activates/closes it. The
	// notification sink and repaint hook are bound to the session right
	// after it exists (holders keep the adapters stable). ---
	const obsAdapter = createObsAdapter((sites: readonly ObsSavingsSite[]) => {
		pi.appendEntry("cc-tui/observation-packed", { sites });
	});
	let notifySink: (msg: string, level: string) => void = () => {};
	let repaint: () => void = () => {};
	const coreFooterChannel = createFooterChannel(() => repaint());

	// --- Subagent presentation bridge (spec P3): the CC fleet drawing over
	// pi-subagents' presentation seam; degraded to native on any failure. ---
	const subagentBridge = new SubagentPresentationBridge({
		events: pi.events,
		surfaces: { fleet: drawCcFleetFrame, async: drawCcAsyncFrame },
		onDiagnostic: (diagnostic) => {
			console.warn(`[claude-tui] subagent ${diagnostic.surface} drawing fell back to native: ${diagnostic.reason}`);
		},
	});

	// Compact CC-style user bars: UserMessageComponent wraps content in a Box
	// with hardcoded paddingY=1 (a blank row above and below the bar). Patch
	// rebuild to zero it — wrapper-style (the native rebuild runs FIRST, or
	// user messages vanish). Centralized lifecycle via the session's patches
	// dep (spec 8.3).
	const userBarAdapter = new PrototypeMethodAdapter({
		proto: UserMessageComponent.prototype,
		method: "rebuild",
		marker: "__ccCompact",
		hostMatches: (host): boolean => Array.isArray((host as { children?: unknown })?.children),
		body: (host, _fg, original) => {
			original?.call(host);
			for (const child of (host as { children?: Array<{ paddingY?: number }> }).children ?? []) {
				if (child && typeof child.paddingY === "number" && child.paddingY > 0) child.paddingY = 0;
			}
		},
	});

	// --- CC-style skill invocation ORDER (spec 2026-10-22): user bubble
	// (full typed "/skill:name args") BEFORE the ⏺ Skill(name) row. pi
	// renders skill-first with an args-only bubble (and none at all without
	// args). DEC-N11 guard mirrors the notice taps (the method is private in
	// pi's d.ts, so the guard reads it through a typed view). ---
	const interactiveModeProto = (InteractiveMode as unknown as {
		prototype?: { addMessageToChat?: unknown };
	}).prototype;
	const skillOrderPatch =
		typeof interactiveModeProto?.addMessageToChat === "function"
			? createSkillOrderPatch(interactiveModeProto)
			: null;
	if (skillOrderPatch === null) {
		console.warn(
			"[claude-tui] InteractiveMode.addMessageToChat missing — skill invocation order stays native",
		);
	}

	// --- P2-1: the session owns every mutable state + lifecycle. ---
	const uiOf = (ctx: unknown): UiSlots => {
		const c = ctx as ExtensionContext & {
			sessionManager?: { getSessionId?: () => string; getBranch?: () => unknown[] };
		};
		const ui = c.ui as unknown as Record<string, ((...args: unknown[]) => void) | undefined> & {
			theme?: { fg(color: string, s: string): string; bold(s: string): string };
		};
		const fn = (name: string) => ui[name] as ((...args: unknown[]) => void) | undefined;
		return {
			mode: c.mode,
			notify: (message, level) => fn("notify")?.(message, level),
			setHeader: (factory) => fn("setHeader")?.(factory),
			setTitle: (title) => fn("setTitle")?.(title),
			setEditorComponent: (factory) => fn("setEditorComponent")?.(factory),
			setWidget: (key, content, options) => fn("setWidget")?.(key, content, options),
			setFooter: (factory) => fn("setFooter")?.(factory),
			setWorkingVisible: ui.setWorkingVisible ? (visible: boolean) => fn("setWorkingVisible")?.(visible) : undefined,
			setHiddenThinkingLabel: ui.setHiddenThinkingLabel
				? (label?: string) => fn("setHiddenThinkingLabel")?.(label)
				: undefined,
			setWorkingIndicator: (...args: unknown[]) => fn("setWorkingIndicator")?.(...args),
			setWorkingMessage: (...args: unknown[]) => fn("setWorkingMessage")?.(...args),
			theme: ui.theme,
			model: c.model as UiSlots["model"],
			cwd: c.cwd,
			branch: () => c.sessionManager?.getBranch?.() ?? [],
			sessionId: () => c.sessionManager?.getSessionId?.() ?? null,
		};
	};
	const coreBusClient = createCoreBusClient({
		adapters: [
			createNotificationAdapter((m, l) => notifySink(m, l)),
			obsAdapter.adapter,
			coreFooterChannel.adapter,
			// P1-2 step 2: core publishes a new usage object AFTER this
			// session's own message_end refresh point in cctui-first order —
			// the bus snapshot hook re-refreshes the statusline input.
			{ onAttach: () => session.onBusSnapshot(), onSnapshot: () => session.onBusSnapshot() },
		],
	});
	const session = new ReplicaSession({
		pi: pi as never,
		uiOf,
		coreBus: coreBusClient,
		obsAdapter,
		bridge: subagentBridge,
		patches: {
			applyAll: (getFg) => {
				patchCompactionRow(getFg);
				patchSkillRow(getFg);
				skillOrderPatch?.apply();
				patchApiErrorRow(getFg);
				userBarAdapter.apply(() => null);
				noticeTaps?.apply();
			},
			restoreAll: () => {
				restoreCompactionRow();
				restoreSkillRow();
				skillOrderPatch?.restore();
				restoreApiErrorRow();
				userBarAdapter.restore();
				noticeTaps?.restore();
			},
		},
		prefsPath,
		noticeChip: (theme) => noticeChipText(theme as never, noticeCenter.mode() === "quiet" ? noticeCenter.unread() : { errors: 0, warnings: 0 }),
		readPmStatus,
		readBgShells: runningBgShells,
		readCoreUsage,
		thinkingPrefExplicit,
		pickRunVerb: weightedVerbSample,
	});
	// Bind the sinks to the session (UiSlots stay current across session
	// switches; the footer repaint rides the session's dock).
	notifySink = session.displayNotification;
	repaint = () => session.requestRender();
	session.coreFooterLines = () => coreFooterChannel.lines();

	// --- CC tool rows via the official renderer channel (pi >= 1.0.1) ---
	// One resolver replaces the two pre-1.0 mechanisms. pi consults it per
	// ToolExecutionComponent construction, passing next() = what the remaining
	// resolvers, the registered tool, then pi's builtin renderer table would
	// use. Merging keeps every slot we don't own at its next() value; execute
	// is never touched (pure display layer). Spec: 2026-10-03-migration.
	// P1-1 R2: name → parameter schema cache for the generic summaries;
	// refreshed at session_start / enable / mcp_servers_change — the resolver
	// and renderers only READ it.
	let toolSchemas = new Map<string, import("./lib/tool-summary.ts").ToolParamSchema>();
	const refreshToolSchemas = (): void => {
		try {
			const next = new Map<string, import("./lib/tool-summary.ts").ToolParamSchema>();
			for (const tool of pi.getAllTools()) {
				if (tool?.name && tool.parameters) next.set(tool.name, tool.parameters as import("./lib/tool-summary.ts").ToolParamSchema);
			}
			toolSchemas = next;
		} catch {
			// getAllTools unavailable (early load window) — keep the last cache
		}
	};
	const schemaFor = (name: string): import("./lib/tool-summary.ts").ToolParamSchema | undefined => toolSchemas.get(name);
	if (typeof pi.registerToolRenderer !== "function") {
		// Loud guard, no silent optional-chain no-op (spec DEC-02): on pi 0.x
		// the extension still loads (git installs don't enforce peers), so say
		// why the tool rows stay stock. Register-time only, never per render.
		console.warn("[claude-tui] pi >= 1.0.1 required for CC tool rows (registerToolRenderer missing) — tool rows stay stock");
	} else {
		pi.registerToolRenderer((toolName, next) => {
			const orig = next();
			const decision = session.toolRowsDecisionInput();
			const plan = planResolverTakeover({
				phase: decision.phase,
				toolRowsEnabled: decision.toolRowsEnabled,
				forced: decision.forced,
				isMcp: mcpDisplayName(toolName) !== null,
				isBuiltin: isBuiltinToolName(toolName),
				hasOrigCall: Boolean(orig?.renderCall),
				hasOrigResult: Boolean(orig?.renderResult),
				toolName,
			});
			if (!plan) {
				// DEC-S3 (spec 2026-11-03): 仅切换窗口的 auto 让路置指纹标志
				// （off/never-active 不置 —— 防假通报；setup 补打，per-process-once）。
				if (decision.phase === "window" && decision.toolRowsEnabled && !decision.forced) {
					session.flagSuspiciousYield();
				}
				return orig;
			}
			// Call factory — MCP badge / builtin seven / third-party + then_run
			// (TR D2/D3). P1-1 R4/R5: the proxy shape resolves only once args
			// are visible here (the resolver itself never sees args).
			const callFactory = (args: unknown, theme: unknown, rctx?: { isError?: boolean; isPartial?: boolean }) => {
				const mcpName = mcpDisplayName(toolName, args);
				const call = ccCall(
					theme as CCTheme,
					mcpName ?? displayToolName(toolName),
					mcpName ? mcpArgsSummary(args) : callArgsFor(toolName, args, schemaFor),
					dotStatus(rctx),
					undefined,
					// CC's userFacingName suffix (`server - tool (MCP)`).
					mcpName ? "(MCP)" : undefined,
				);
				// TR D3: fused write/edit calls carry then_run — in force mode
				// the core's own call badge is replaced by the CC row, so the
				// badge is re-stated here as a dim second row.
				const cmd = (args as { then_run?: { command?: string } } | null | undefined)?.then_run?.command;
				return ccThenRunCall(theme as CCTheme, call, cmd);
			};
			// Result factory: direct CC renderer (spec 8.4). obs_recall results
			// are shaped first (details-first, P1-1 R3); renderResult has NO
			// args parameter, so proxy MCP result titles fall back to the bare
			// tool name — never a module-level "last args" guess.
			const resultFactory = (result: unknown, options: { expanded?: boolean }, theme: unknown, rctx: { isError?: boolean }) => {
				let displayResult: unknown = result;
				if (toolName === "obs_recall") {
					const view = obsRecallDisplayView(result);
					if (view.header !== null) {
						const content = (result as { content?: unknown[] } | null | undefined)?.content;
						const kept = Array.isArray(content)
							? content.filter((block) => !(block != null && typeof block === "object" && (block as { type?: string }).type === "text"))
							: [];
						displayResult = { ...(result as object), content: [{ type: "text", text: view.text }, ...kept] };
					}
				}
				return ccResult(theme as CCTheme, mcpDisplayName(toolName) ?? displayToolName(toolName), displayResult, options, Boolean(rctx?.isError));
			};
			return {
				renderShell: plan.shell === "self" ? ("self" as const) : orig?.renderShell,
				renderCall: plan.call === "cc" ? callFactory : orig?.renderCall,
				renderResult: plan.result === "cc" ? resultFactory : orig?.renderResult,
			};
		});
	}

	// bg-shell task-status pseudo tool row (BG-ENTRY-03): core appends the
	// display-only entry, THIS package renders it (core registers no renderer
	// — first-wins lookup would shadow us). Renderers never throw.
	pi.registerEntryRenderer<import("./lib/bg-task-row.ts").BgTaskEventData>("cc-core-bg-shell-task", (entry, _options, theme) => ({
		invalidate() {},
		render(width: number): string[] {
			try {
				const data = entry.data;
				if (data === undefined || data === null || typeof data !== "object") return [];
				return bgTaskRows(theme as unknown as CCTheme, data, width);
			} catch {
				return []; // red line 1: render must never throw
			}
		},
	}));

	// OBS-09-SITES packed entries: display-only CustomEntry rendered in the
	// conversation flow (registered at load; renderers never throw).
	pi.registerEntryRenderer<{ sites: ObsSavingsSite[] }>("cc-tui/observation-packed", (entry, _options, theme) => ({
		invalidate() {},
		render(width: number): string[] {
			try {
				const sites = entry.data?.sites;
				if (!Array.isArray(sites) || sites.length === 0) return [];
				return packedEventRows(theme as unknown as import("./lib/cc-rows.ts").CCTheme, sites, width);
			} catch {
				return []; // red line 1: render must never throw
			}
		},
	}));

	// cc-tui/notices snapshots (spec 2026-10-13 DEC-N6): one-row collapse,
	// guttered full-text expansion. Global ctrl+o is the main channel (the
	// host rebuilds this renderer with a new `expanded`); clicking is a
	// fullscreen-only auxiliary that flips a local override keyed by the
	// stable entry object — a later global toggle (atGlobal mismatch)
	// invalidates it (DEC-N6 / S6). `expanded` is resolved PER RENDER (the
	// override must survive a repaint without a rebuild), so the click also
	// clears the width cache. Render never throws (AGENTS trap 1).
	const noticeExpansion = createNoticeExpansionTracker();
	pi.registerEntryRenderer<{ v: 1 }>("cc-tui/notices", (entry, options, theme) => {
		const globalExpanded = options.expanded === true;
		const cache = createWidthCache();
		const rows = {
			invalidate() {
				cache.clear();
			},
			render(width: number): string[] {
				try {
					const expanded = noticeExpansion.effective(entry as object, globalExpanded);
					return cache.serve(width, (w) => noticeEntryRows(theme as unknown as CCTheme, entry.data, w, expanded));
				} catch {
					return []; // red line 1: render must never throw
				}
			},
		};
		return new MouseRegion(rows, (event) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			noticeExpansion.toggle(entry as object, globalExpanded);
			cache.clear(); // a repaint alone must show the flipped state
			return { handled: true };
		});
	});
	// --- Event routing (handlers stay thin; the session owns behavior) ---
	pi.on("session_start", async (_event, ctx) => {
		session.onSessionStart(ctx);
		if (session.isEnabled()) refreshToolSchemas(); // P1-1 R2 — TUI sessions only
	});
	pi.on("session_before_compact", async (_event, ctx) => session.onCompactionStart(ctx));
	pi.on("session_compact", async (_event, ctx) => session.onCompactionEnd(ctx));
	pi.on("session_compact_failed", async () => session.onCompactionFailed());
	pi.on("message_end", async (_event, ctx) => session.onUsagePoint("message_end", ctx));
	pi.on("model_select", async (event) => session.onModelSelect((event as { model?: object }).model));
	pi.on("agent_start", async (_event, ctx) => session.onRunStart(ctx));
	pi.on("agent_settled", async (_event, ctx) => session.onRunSettled(ctx));
	pi.on("session_tree", async (_event, ctx) => session.onUsagePoint("session_tree", ctx));
	pi.on("session_shutdown", async (_event, ctx) => session.shutdown(ctx));
	pi.on("mcp_servers_change", async () => {
		if (session.isEnabled()) refreshToolSchemas();
	});

	// --- Commands (state changes live in the session) ---
	const toggleReplica = (ctx: { ui: { notify(m: string, t: "info"): void } }) => {
		const enabled = session.toggle(ctx);
		// DEC-N7/N11: off removes the cc-footer (and the quiet chip with
		// it) — unread notices must not vanish silently.
		let unreadHint = "";
		if (!enabled) {
			const un = noticeCenter.unread();
			const n = un.errors + un.warnings;
			if (n > 0) unreadHint = ` — ${n} unread notices: /notice`;
		}
		ctx.ui.notify(`Claude Code TUI replica ${enabled ? "enabled" : "disabled"}${unreadHint}`, "info");
	};

	const snapshotMenuState = (): CcTuiMenuState => {
		const prefs = loadPrefs(prefsPath);
		const sl = resolveStatusLinePrefs(prefs.statusLine);
		return {
			replicaOn: session.isEnabled(),
			toolRows: prefs.toolRows === true ? "on" : prefs.toolRows === false ? "off" : "auto",
			nativeFooter: session.footerMode(),
			statuslineOn: sl.enabled,
			statuslineBadge: sl.badge,
			statuslineCommand: sl.command,
			noticeMode: noticeCenter.mode(),
		};
	};

	// Effort-style config window: select loop until Esc; every arm routes
	// through the existing session setters so persisted prefs stay consistent
	// with the individual /claude-* commands.
	const openSettingsMenu = async (ctx: {
		ui: {
			select(t: string, o: string[]): Promise<string | undefined>;
			input(t: string, p?: string): Promise<string | undefined>;
			notify(m: string, t: "info"): void;
		};
	}): Promise<void> => {
		for (;;) {
			const items = rootMenuItems(snapshotMenuState());
			const choice = await ctx.ui.select("Claude Code TUI — settings (Esc to close)", items.map((i) => i.label));
			if (choice === undefined) return;
			const action = items.find((i) => i.label === choice)?.action;
			if (action === "toggle-replica") {
				toggleReplica(ctx);
			} else if (action === "toggle-footer") {
				const { native } = session.setFooterModeFromCommand("", ctx);
				ctx.ui.notify(`Native footer ${native ? "on — CC status widget hidden" : "off — CC status widget shown"}`, "info");
			} else if (action === "pick-tool-rows") {
				const sub = toolRowsMenuItems(snapshotMenuState().toolRows);
				const pick = await ctx.ui.select("Tool rows", sub.map((i) => i.label));
				const arg = sub.find((i) => i.label === pick)?.arg;
				if (arg) ctx.ui.notify(session.setToolRows(arg, ctx), "info");
			} else if (action === "pick-statusline") {
				const sub = statuslineMenuItems(snapshotMenuState());
				const pick = await ctx.ui.select("Statusline", sub.map((i) => i.label));
				const arg = sub.find((i) => i.label === pick)?.arg;
				if (arg === "set-input") {
					const cmd = await ctx.ui.input("Statusline command (receives CC-shaped JSON on stdin)", snapshotMenuState().statuslineCommand);
					if (cmd?.trim()) ctx.ui.notify(session.setStatusline(`set ${cmd.trim()}`, ctx) ?? "", "info");
				} else if (arg) {
					ctx.ui.notify(session.setStatusline(arg, ctx) ?? "", "info");
				}
			} else if (action === "pick-notice-mode") {
				const sub = noticeModeMenuItems(snapshotMenuState().noticeMode);
				const pick = await ctx.ui.select("Notices mode", sub.map((i) => i.label));
				const mode = sub.find((i) => i.label === pick)?.arg;
				if (mode === "compact" || mode === "quiet" || mode === "off") {
					savePrefs({ notices: { mode } }, prefsPath);
					noticeCenter.setMode(mode);
					ctx.ui.notify(`Notices mode: ${mode}`, "info");
				}
			} else if (action === "reroll-verb") {
				ctx.ui.notify(`✻ ${session.rerollVerb()}…`, "info");
			} else {
				return; // unknown/cancel-safe
			}
		}
	};

	pi.registerCommand("claude-tui", {
		description: "CC TUI settings panel; 'on|off|toggle' switches the replica directly",
		getArgumentCompletions: (prefix) => {
			const value = prefix.trim();
			return ["on", "off", "toggle"]
				.filter((t) => t.startsWith(value))
				.map((t) => ({ value: t, label: t }));
		},
		handler: async (args, ctx) => {
			const a = args.trim().toLowerCase();
			if (a === "on" || a === "off" || a === "toggle") {
				if ((a === "on") !== session.isEnabled() || a === "toggle") toggleReplica(ctx);
				else ctx.ui.notify(`Claude Code TUI replica already ${a}`, "info");
				return;
			}
			if (a !== "") {
				ctx.ui.notify("Usage: /claude-tui [on|off|toggle]", "info");
				return;
			}
			// Bare command: effort-style settings window when a picker exists;
			// keep the legacy bare-toggle as the non-interactive fallback. RPC
			// ctx reports hasUI + select but waits on extension_ui_request with
			// no timeout — gate on the real TUI mode.
			if (!ctx.hasUI || ctx.mode !== "tui" || typeof ctx.ui.select !== "function") {
				toggleReplica(ctx);
				return;
			}
			await openSettingsMenu(ctx);
		},
	});

	pi.registerCommand("claude-tools", {
		description: "CC tool rows: on | off | auto (auto yields to other TUI extensions)",
		handler: async (args, ctx) => {
			ctx.ui.notify(session.setToolRows(args, ctx), "info");
		},
	});

	pi.registerCommand("claude-verb", {
		description: "Reroll the Claude Code spinner verb",
		handler: async (_args, ctx) => {
			ctx.ui.notify(`✻ ${session.rerollVerb()}…`, "info");
		},
	});

	pi.registerCommand("claude-footer", {
		description: "Toggle pi's native footer (on: keep MCP/other footers, hide CC status widget; off: CC-clean look)",
		handler: async (args, ctx) => {
			const { native } = session.setFooterModeFromCommand(args, ctx);
			ctx.ui.notify(
				`Native footer ${native ? "on — CC status widget hidden" : "off — CC status widget shown"}`,
				"info",
			);
		},
	});

	// cc-notices viewer (spec 2026-10-13 §2.2-5): snapshot → CustomEntry;
	// mode persists via savePrefs (read-modify-write, sibling keys kept).
	pi.registerCommand("notice", {
		description: "Notices log: view captured errors/warnings | clear | mode compact|quiet|off",
		handler: async (args, ctx) => {
			const cmd = args.trim();
			if (cmd === "clear") {
				noticeCenter.clear();
				ctx.ui.notify("Notices buffer cleared", "info");
				return;
			}
			if (cmd === "mode compact" || cmd === "mode quiet" || cmd === "mode off") {
				const mode = cmd.slice(5) as NoticeMode;
				savePrefs({ notices: { mode } }, prefsPath);
				noticeCenter.setMode(mode);
				ctx.ui.notify(`Notices mode: ${mode}`, "info");
				return;
			}
			if (cmd !== "") {
				ctx.ui.notify("Usage: /notice [clear | mode compact|quiet|off]", "info");
				return;
			}
			if (noticeCenter.snapshot().length === 0) {
				ctx.ui.notify("No notices captured in this pi process", "info");
				return;
			}
			// Non-empty even when everything is already read: the user asked.
			pi.appendEntry("cc-tui/notices", buildNoticeSnapshot(noticeCenter, Date.now()));
			noticeCenter.markRead();
			repaint();
		},
	});

	// Plan SL4: CC-compatible statusline (external script; JSON on stdin).
	pi.registerCommand("claude-statusline", {
		description: "Statusline: on | off | badge on|off | set <command>",
		handler: async (args, ctx) => {
			const message = session.setStatusline(args, ctx);
			if (message === null) {
				ctx.ui.notify("Usage: /claude-statusline [on|off|badge on|off|set <command>]", "info");
				return;
			}
			ctx.ui.notify(message, "info");
		},
	});

	// History user messages: CC-style slim bar. Assistant/user markdown
	// styling lives in lib/cc-markdown.ts (pure, table-tested); the
	// transformer itself only routes by message type.
	pi.registerMarkdownTransformer((markdown, { messageType, availableWidth }) => {
		if (messageType === "assistant") return assistantWhiteText(markdown);
		if (messageType !== "user") return markdown;
		return userMessageBar(markdown, Math.max(1, Math.floor(availableWidth ?? 80)), gray);
	});
}
