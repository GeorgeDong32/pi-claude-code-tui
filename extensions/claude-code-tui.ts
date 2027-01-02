import { InteractiveMode, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MouseRegion } from "@earendil-works/pi-tui";
import {
	
	createCcToolResolver,
	createWidthCache,
	type CCTheme,
	packedEventRows,
} from "./lib/cc-rows.ts";
import { bgTaskRows } from "./lib/bg-task-row.ts";
import { assistantWhiteText, userMessageBar } from "./lib/cc-markdown.ts";
import { gray } from "./lib/cc-style.ts";
import { patchCompactionRow, restoreCompactionRow } from "./lib/cc-compaction-row.ts";
import { patchApiErrorRow, restoreApiErrorRow } from "./lib/cc-api-error-row.ts";
import { patchSkillRow, restoreSkillRow } from "./lib/cc-skill-row.ts";
import { createSkillOrderPatch } from "./lib/cc-skill-order.ts";
import { weightedVerbSample } from "./lib/spinner-verbs.ts";
import { SubagentPresentationBridge } from "./lib/subagent-presentation.ts";
import { drawCcAsyncFrame, drawCcFleetFrame } from "./lib/cc-subagent-rows.ts";
import { diag } from "./lib/diag.ts";
import { defaultPrefsPath } from "./lib/prefs.ts";
import { openSettingsMenu } from "./lib/settings-menu.ts";
import {
	buildNoticeSnapshot,
	createNoticeExpansionTracker,
	createNoticeTaps,
	installFatalExitDump,
	noticeEntryRows,
	sharedNoticeCenter,
	type NoticeMode,
} from "./lib/cc-notices.ts";
import { createObsAdapter, type ObsSavingsSite } from "./lib/obs-savings.ts";
import { createChatCompactPatch } from "./lib/cc-chat-compact.ts";
import { PrototypeMethodAdapter } from "./lib/pi-proto-adapter.ts";
import { ReplicaSession } from "./lib/replica-session.ts";

export default function (pi: ExtensionAPI) {
	const prefsPath = defaultPrefsPath();
	const noticeTaps =
		typeof InteractiveMode?.prototype?.showError === "function"
			&& typeof InteractiveMode?.prototype?.showWarning === "function"
			? createNoticeTaps(InteractiveMode.prototype, {
				center: () => session.notices,
				repaint: () => session.requestRender(),
			})
			: null;
	if (noticeTaps === null) {
		diag.warn(
			"[claude-tui] InteractiveMode.showError/showWarning missing — cc-notices disabled, notices stay native",
		);
	}

	const obsAdapter = createObsAdapter((sites: readonly ObsSavingsSite[]) => {
		pi.appendEntry("cc-tui/observation-packed", { sites });
	});

	const subagentBridge = new SubagentPresentationBridge({
		events: pi.events,
		surfaces: { fleet: drawCcFleetFrame, async: drawCcAsyncFrame },
		onDiagnostic: (diagnostic) => {
			diag.warn(`[claude-tui] subagent ${diagnostic.surface} drawing fell back to native: ${diagnostic.reason}`);
		},
	});

	// pi's rebuild() adds a Markdown child with paddingY=1 (a blank row
	// above and below the bar); the patch zeroes it after the native run.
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

	// CC-style order: user bubble (typed "/skill:name args") BEFORE the
	// ⏺ Skill(name) row — pi natively renders skill-first with an
	// args-only bubble. addMessageToChat is private in pi's d.ts, so the
	// guard reads it through a typed view.
	const interactiveModeProto = (InteractiveMode as unknown as {
		prototype?: { addMessageToChat?: unknown; setHiddenThinkingLabel?: unknown };
	}).prototype;
	const skillOrderPatch =
		typeof interactiveModeProto?.addMessageToChat === "function"
			? createSkillOrderPatch(interactiveModeProto)
			: null;
	if (skillOrderPatch === null) {
		diag.warn(
			"[claude-tui] InteractiveMode.addMessageToChat missing — skill invocation order stays native",
		);
	}

	const chatCompactPatch =
		typeof interactiveModeProto?.setHiddenThinkingLabel === "function"
			? createChatCompactPatch(interactiveModeProto, {
				viewMode: () => session.effectiveViewMode(),
				theme: () => session.ccTheme(),
				requestRender: () => session.requestRender(),
				now: () => Date.now(),
			})
			: null;
	if (chatCompactPatch === null) {
		diag.warn(
			"[claude-tui] InteractiveMode compact-mode hooks missing — the chat keeps native rendering",
		);
	}

	const session = new ReplicaSession({
		pi: pi as never,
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
				chatCompactPatch?.apply();
			},
			restoreAll: () => {
				// Restore in strict LIFO order so stacked patches on the same
				// prototype method (e.g. skillOrderPatch + chatCompactPatch on
				// InteractiveMode.prototype.addMessageToChat) unlink cleanly.
				chatCompactPatch?.restore();
				noticeTaps?.restore();
				userBarAdapter.restore();
				restoreApiErrorRow();
				skillOrderPatch?.restore();
				restoreSkillRow();
				restoreCompactionRow();
			},
		},
		prefsPath,
		pickRunVerb: weightedVerbSample,
	});
	// A process-lifetime exit hook must not keep the first session alive: the center is a global singleton.
	installFatalExitDump(sharedNoticeCenter);

	// CC tool rows via the official renderer channel (pi >= 1.0.1): pi
	// consults the resolver per ToolExecutionComponent construction; next()
	// chains the remaining resolvers, the registered tool, then pi's
	// builtin renderer table.
	if (typeof pi.registerToolRenderer !== "function") {
		// On pi 0.x the extension still loads (git installs don't enforce
		// peers) — say why the tool rows stay stock.
		diag.warn("[claude-tui] pi >= 1.0.1 required for CC tool rows (registerToolRenderer missing) — tool rows stay stock");
	} else {
		pi.registerToolRenderer(
			createCcToolResolver({
				decision: () => session.toolRowsDecisionInput(),
				schemaFor: (name) => session.schemaFor(name),
				onSuspiciousYield: () => session.flagSuspiciousYield(),
			}),
		);
	}

	// Core appends the display-only bg-shell task entry but registers no
	// renderer of its own — this package renders it.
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

	// Global ctrl+o makes the host rebuild this renderer with a new
	// `expanded`; clicking is a fullscreen-only auxiliary.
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
	pi.on("session_start", async (_event, ctx) => session.onSessionStart(ctx));
	pi.on("session_before_compact", async (_event, ctx) => session.onCompactionStart(ctx));
	pi.on("session_compact", async (_event, ctx) => session.onCompactionEnd(ctx));
	pi.on("session_compact_failed", async () => session.onCompactionFailed());
	pi.on("message_end", async (_event, ctx) => session.onUsagePoint("message_end", ctx));
	pi.on("model_select", async (event) => session.onModelSelect((event as { model?: object }).model));
	pi.on("agent_start", async (_event, ctx) => session.onRunStart(ctx));
	pi.on("agent_settled", async (_event, ctx) => session.onRunSettled(ctx));
	pi.on("session_tree", async (_event, ctx) => session.onUsagePoint("session_tree", ctx));
	pi.on("session_shutdown", async (_event, ctx) => session.shutdown(ctx));
	pi.on("mcp_servers_change", async () => session.onMcpServersChange());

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
				if ((a === "on") !== session.isEnabled() || a === "toggle") ctx.ui.notify(session.toggleFromCommand(ctx), "info");
				else ctx.ui.notify(`Claude Code TUI replica already ${a}`, "info");
				return;
			}
			if (a !== "") {
				ctx.ui.notify("Usage: /claude-tui [on|off|toggle]", "info");
				return;
			}
			// RPC ctx reports hasUI + select but waits on extension_ui_request
			// with no timeout — gate on the real TUI mode.
			if (!ctx.hasUI || ctx.mode !== "tui" || typeof ctx.ui.select !== "function") {
				ctx.ui.notify(session.toggleFromCommand(ctx), "info");
				return;
			}
			await openSettingsMenu(ctx as never, session, prefsPath);
		},
	});

	pi.registerCommand("claude-tools", {
		description: "CC tool rows: on | off | auto (auto yields to other TUI extensions)",
		handler: async (args, ctx) => {
			ctx.ui.notify(session.setToolRows(args, ctx), "info");
		},
	});

	pi.registerCommand("claude-view", {
		description: "Compact tool grouping: compact | detailed (no arg shows the current mode)",
		getArgumentCompletions: (prefix) => {
			const value = prefix.trim();
			return ["compact", "detailed"]
				.filter((t) => t.startsWith(value))
				.map((t) => ({ value: t, label: t }));
		},
		handler: async (args, ctx) => {
			ctx.ui.notify(session.setViewMode(args, ctx), "info");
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

	pi.registerCommand("notice", {
		description: "Notices log: view captured errors/warnings | clear | mode compact|quiet|off",
		handler: async (args, ctx) => {
			const cmd = args.trim();
			if (cmd === "clear") {
				session.notices.clear();
				ctx.ui.notify("Notices buffer cleared", "info");
				return;
			}
			if (cmd === "mode compact" || cmd === "mode quiet" || cmd === "mode off") {
				const mode = cmd.slice(5) as NoticeMode;
				session.setNoticeMode(mode);
				ctx.ui.notify(`Notices mode: ${mode}`, "info");
				return;
			}
			if (cmd !== "") {
				ctx.ui.notify("Usage: /notice [clear | mode compact|quiet|off]", "info");
				return;
			}
			if (session.notices.snapshot().length === 0) {
				ctx.ui.notify("No notices captured in this pi process", "info");
				return;
			}
			pi.appendEntry("cc-tui/notices", buildNoticeSnapshot(session.notices, Date.now()));
			session.notices.markRead();
			session.requestRender();
		},
	});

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

	pi.registerMarkdownTransformer((markdown, { messageType, availableWidth }) => {
		if (messageType === "assistant") return assistantWhiteText(markdown);
		if (messageType !== "user") return markdown;
		return userMessageBar(markdown, Math.max(1, Math.floor(availableWidth ?? 80)), gray);
	});
}
