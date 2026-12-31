import { Container, Spacer, truncateToWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";

import { CC_TAKEN_OVER, compactResultMetric, mcpDisplayName, mcpServerName, packedEventSummary, type CCTheme, type PackedEventSite } from "./cc-rows.ts";
import { readMirrorMeta, type MirrorItemMeta } from "./cc-mirror-meta.ts";
import { CC_WHITE, RESET } from "./cc-style.ts";
import {
	assistantTransparency,
	classifyToolForCompact,
	compactGroupPhrase,
	compactLabel,
	compactTarget,
	compactHintText,
	createGroupExpansionTracker,
	createHintStabilizer,
	formatGroupSummaryRows,
	formatSingleCompactRow,
	partitionCompactItems,
	type CompactInputItem,
	type CompactSegment,
	type CompactToolInfo,
	type GroupExpansionTracker,
	type HintStabilizer,
	type ViewMode,
} from "./cc-tool-group.ts";
import { PrototypeMethodAdapter } from "./pi-proto-adapter.ts";

export interface ChatCompactDeps {
	viewMode(): ViewMode;
	theme(): CCTheme | null;
	requestRender(): void;
	now(): number;
}

export interface ChatCompactPatch {
	apply(): void;
	restore(): void;
}

interface ToolExecutionLike {
	toolName: string;
	toolCallId: string;
	args?: unknown;
	isPartial?: boolean;
	result?: { content?: unknown; isError?: boolean; durationMs?: number };
	expanded?: boolean;
	imageComponents?: unknown[];
	toolDefinition?: unknown;
	hideComponent?: boolean;
	render(width: number): readonly string[];
	handleMouse?(event: TuiMouseEvent): unknown;
}

interface AssistantLike {
	lastMessage?: { role?: unknown; content?: unknown; stopReason?: unknown };
	hideThinkingBlock?: boolean;
	thinkingVisibilityOverrides?: Map<number, boolean>;
	render(width: number): readonly string[];
	handleMouse?(event: TuiMouseEvent): unknown;
}

// pi's AssistantMessageComponent.updateContent consumes one run index per contiguous
// run of non-empty thinking blocks; overrides are keyed by that index (assistant-message.js).
const assistantVisibility = (component: AssistantLike): { hasVisibleText: boolean; hasErrorIndicator: boolean; thinkingHidden: boolean[] } => {
	const message = component.lastMessage;
	const blocks = (message !== undefined && message !== null && Array.isArray(message.content) ? message.content : []) as Array<{ type?: unknown; text?: unknown; thinking?: unknown }>;
	const globalHide = component.hideThinkingBlock === true;
	const overrides = component.thinkingVisibilityOverrides instanceof Map ? component.thinkingVisibilityOverrides : undefined;
	let hasVisibleText = false;
	let hasToolCalls = false;
	const runs: boolean[] = [];
	let runIndex = 0;
	for (let i = 0; i < blocks.length; i++) {
		const block = blocks[i]!;
		if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "") hasVisibleText = true;
		else if (block.type === "thinking") {
			const collected: string[] = [];
			for (; i < blocks.length; i++) {
				const b = blocks[i]!;
				if (b.type !== "thinking") break;
				const thinking = typeof b.thinking === "string" ? b.thinking.trim() : "";
				if (thinking !== "") collected.push(thinking);
			}
			i--;
			if (collected.length === 0) continue;
			const override = overrides?.get(runIndex);
			runs.push(typeof override === "boolean" ? override : globalHide);
			runIndex++;
		} else if (block.type === "toolCall") hasToolCalls = true;
	}
	const stopReason = typeof message?.stopReason === "string" ? message.stopReason : "";
	const hasErrorIndicator = stopReason === "length" || ((stopReason === "aborted" || stopReason === "error") && !hasToolCalls);
	return { hasVisibleText, hasErrorIndicator, thinkingHidden: runs };
};

const isToolExecutionLike = (component: unknown): component is ToolExecutionLike =>
	typeof component === "object" &&
	component !== null &&
	typeof (component as ToolExecutionLike).toolName === "string" &&
	typeof (component as ToolExecutionLike).toolCallId === "string" &&
	typeof (component as { setExpanded?: unknown }).setExpanded === "function";

const isAssistantLike = (component: unknown): component is AssistantLike =>
	typeof component === "object" &&
	component !== null &&
	"hideThinkingBlock" in component &&
	(component as AssistantLike).thinkingVisibilityOverrides instanceof Map &&
	typeof (component as AssistantLike).lastMessage === "object" &&
	(component as AssistantLike).lastMessage !== null &&
	(component as AssistantLike).lastMessage!.role === "assistant" &&
	Array.isArray((component as AssistantLike).lastMessage!.content);

const mcpNamesOf = (toolName: string, args: unknown): { serverName: string | undefined; displayLabel: string | undefined } => ({
	serverName: mcpServerName(toolName, args) ?? undefined,
	displayLabel: mcpDisplayName(toolName, args) ?? undefined,
});

const packedSitesOf = (value: unknown): readonly PackedEventSite[] | undefined => {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	for (const site of value) {
		if (site === null || typeof site !== "object") return undefined;
		const candidate = site as { tool?: unknown; id?: unknown; avoidedTokens?: unknown };
		if (typeof candidate.tool !== "string" || typeof candidate.id !== "string" || typeof candidate.avoidedTokens !== "number") return undefined;
	}
	return value as readonly PackedEventSite[];
};

const observationPackNodeOf = (child: unknown): CompactInputItem<unknown> | undefined => {
	const entry = (child as { entry?: { id?: unknown; customType?: unknown; data?: unknown } } | null | undefined)?.entry;
	if (entry?.customType !== "cc-tui/observation-packed") return undefined;
	const sites = packedSitesOf((entry.data as { sites?: unknown } | null | undefined)?.sites);
	if (sites === undefined) return { item: child, kind: "transparent", thinkingLike: false };
	const lastId = sites[sites.length - 1]!.id;
	const toolCallId = typeof entry.id === "string" && entry.id !== "" ? `obs-pack:${entry.id}` : `obs-pack:${lastId}`;
	const info: CompactToolInfo = {
		toolCallId,
		toolName: "observation_pack",
		args: { summary: packedEventSummary(sites) },
		category: "pack",
		isPartial: false,
		isError: false,
	};
	return { item: child, kind: "collapsible", category: "pack", info };
};

const isSpacerLike = (child: unknown): boolean => {
	if (child instanceof Spacer) return true;
	const ctor = (child as { constructor?: { name?: unknown } } | null | undefined)?.constructor;
	return ctor?.name === "Spacer";
};

type LayoutEntry = { start: number; height: number; child: unknown } | { start: number; height: number; groupKey: string; collapsed: boolean };

interface ProjectionState {
	container: Container;
	host: { ui?: { requestRender?: () => void }; toolOutputExpanded?: boolean };
	tracker: GroupExpansionTracker;
	hints: HintStabilizer;
	runningSince: Map<string, number>;
	groupCache: Map<string, { sig: string; lines: string[]; theme: CCTheme }>;
	lastGlobal: boolean | undefined;
	lastLayout: LayoutEntry[] | null;
	lastWidth: number;
	render: (width: number) => readonly string[];
	handleMouse: (event: TuiMouseEvent) => unknown;
}

const looksLikeContainer = (value: unknown): value is Container =>
	typeof value === "object" &&
	value !== null &&
	Array.isArray((value as { children?: unknown }).children) &&
	typeof (value as { addChild?: unknown }).addChild === "function" &&
	typeof (value as { render?: unknown }).render === "function";

const safeChildLines = (child: unknown, width: number): readonly string[] => {
	try {
		const lines = (child as { render?: (w: number) => unknown }).render?.(width);
		return Array.isArray(lines) ? (lines as string[]).filter((line) => typeof line === "string") : [];
	} catch {
		return [];
	}
};

// pi-tui's dispatchMouseEvent is not exported from the package root (pi-root-imports rule), so the
// forwarding keeps its observable contract: a handled/capture/focus answer gains the dispatch target.
const dispatchToChild = (child: unknown, event: TuiMouseEvent): unknown => {
	let result: unknown;
	try {
		const handler = (child as { handleMouse?: unknown }).handleMouse;
		result = typeof handler === "function" ? handler.call(child, event) : undefined;
	} catch {
		return undefined;
	}
	if (result === undefined || result === null || typeof result !== "object") return undefined;
	const record = result as Record<string, unknown>;
	if ("target" in record) return result;
	if (record.handled !== true && record.capture !== true && record.focus !== true) return undefined;
	return {
		...record,
		handled: true,
		target: {
			component: child,
			originX: event.screenX - event.x,
			originY: event.screenY - event.y,
			width: event.width,
			height: event.height,
		},
	};
};

const nodeOf = (child: unknown, runningSince: Map<string, number>, now: number): CompactInputItem<unknown> => {
	try {
		if (isSpacerLike(child)) return { item: child, kind: "transparent", thinkingLike: false };
		const packNode = observationPackNodeOf(child);
		if (packNode !== undefined) return packNode;
		// The host wraps entry renderers in CustomEntryComponent; the mirror annotates the inner one.
		const meta = readMirrorMeta((child as { customComponent?: unknown }).customComponent) ?? readMirrorMeta(child);
		if (meta !== undefined) return mirrorNodeOf(meta, child, runningSince, now);

		if (!isToolExecutionLike(child)) {
			if (isAssistantLike(child)) {
				const view = assistantVisibility(child);
				const transparent = assistantTransparency(view);
				return { item: child, kind: transparent ? "transparent" : "breaker", thinkingLike: transparent && view.thinkingHidden.length > 0 };
			}
			return { item: child, kind: "breaker" };
		}
		if (child.hideComponent === true) return { item: child, kind: "transparent", thinkingLike: false };
		const definition = child.toolDefinition as Record<PropertyKey, unknown> | undefined;
		const taken = definition !== undefined && definition !== null && definition[CC_TAKEN_OVER] === true;
		const isError = child.result?.isError === true;
		const isPartial = child.isPartial !== false;
		const classification = classifyToolForCompact({ toolName: child.toolName, args: child.args, isPartial, isError, isTakenOverByCc: taken });
		if (classification.kind !== "collapsible") return { item: child, kind: "breaker" };
		if (isPartial && !runningSince.has(child.toolCallId)) runningSince.set(child.toolCallId, now);
		const mcpNames = mcpNamesOf(child.toolName, child.args);
		const info: CompactToolInfo = {
			toolCallId: child.toolCallId,
			toolName: child.toolName,
			args: child.args,
			category: classification.category,
			isPartial,
			isError,
			metric: isPartial ? undefined : compactResultMetric(child.toolName, child.result, child.result?.durationMs, child.args),
			runningSince: runningSince.get(child.toolCallId),
			serverName: mcpNames.serverName,
			displayLabel: mcpNames.displayLabel,
		};
		return { item: child, kind: "collapsible", category: classification.category, info };
	} catch {
		return { item: child, kind: "breaker" };
	}
};

const mirrorNodeOf = (meta: MirrorItemMeta, child: unknown, runningSince: Map<string, number>, now: number): CompactInputItem<unknown> => {
	if (meta.kind === "thinking") return meta.expanded ? { item: child, kind: "breaker" } : { item: child, kind: "transparent", thinkingLike: true };
	const isError = meta.isError === true || meta.result?.isError === true;
	const isPartial = meta.isPartial === true;
	const classification = classifyToolForCompact({ toolName: meta.toolName, args: meta.args, isPartial, isError, isTakenOverByCc: true });
	if (classification.kind !== "collapsible") return { item: child, kind: "breaker" };
	if (isPartial && !runningSince.has(meta.toolCallId)) runningSince.set(meta.toolCallId, now);
	const mcpNames = mcpNamesOf(meta.toolName, meta.args);
	const info: CompactToolInfo = {
		toolCallId: meta.toolCallId,
		toolName: meta.toolName,
		args: meta.args,
		category: classification.category,
		isPartial,
		isError,
		metric: isPartial ? undefined : compactResultMetric(meta.toolName, meta.result, undefined, meta.args),
		runningSince: runningSince.get(meta.toolCallId),
		serverName: mcpNames.serverName,
		displayLabel: mcpNames.displayLabel,
	};
	return { item: child, kind: "collapsible", category: classification.category, info };
};

export const createChatCompactPatch = (proto: object, deps: ChatCompactDeps): ChatCompactPatch | null => {
	const methods = ["setHiddenThinkingLabel", "addMessageToChat", "showLoadedResources", "setToolsExpanded"] as const;
	for (const method of methods) {
		if (typeof (proto as Record<string, unknown>)[method] !== "function") return null;
	}
	const attached = new Map<Container, ProjectionState>();

	const globalOf = (host: ProjectionState["host"]): boolean => host.toolOutputExpanded === true;

	const attach = (host: ProjectionState["host"]): void => {
		try {
			const container = (host as { chatContainer?: unknown }).chatContainer;
			if (!looksLikeContainer(container)) return;
			if (attached.has(container)) return;
			attached.set(container, createState(host, container));
		} catch {
		}
	};

	const createState = (host: ProjectionState["host"], container: Container): ProjectionState => {
		const state: ProjectionState = {
			container,
			host,
			tracker: createGroupExpansionTracker(),
			hints: createHintStabilizer(),
			runningSince: new Map(),
			groupCache: new Map(),
			lastGlobal: undefined,
			lastLayout: null,
			lastWidth: 0,
			render: (width: number): readonly string[] => renderOf(state, width),
			handleMouse: (event: TuiMouseEvent): unknown => mouseOf(state, event),
		};
		Object.defineProperty(container, "render", { value: state.render, configurable: true, writable: true });
		Object.defineProperty(container, "handleMouse", { value: state.handleMouse, configurable: true, writable: true });
		return state;
	};

	const nativeRender = (state: ProjectionState, width: number): readonly string[] => {
		try {
			return Container.prototype.render.call(state.container, width);
		} catch {
			return [];
		}
	};

	const nativeMouse = (state: ProjectionState, event: TuiMouseEvent): unknown => {
		try {
			return Container.prototype.handleMouse.call(state.container, event);
		} catch {
			return undefined;
		}
	};

	const renderOf = (state: ProjectionState, width: number): readonly string[] => {
		if (deps.viewMode() !== "compact") return nativeRender(state, width);
		try {
			return projectRender(state, width);
		} catch {
			return nativeRender(state, width);
		}
	};

	const boundedSignaturePart = (value: string): string => {
		if (value.length <= 96) return `${value.length}:${value}`;
		let hash = 2166136261;
		for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619) >>> 0;
		return `${value.length}:${hash.toString(36)}:${value.slice(0, 48)}…${value.slice(-32)}`;
	};

	const infoSignature = (info: CompactToolInfo): string => {
		const target = compactTarget(info);
		return [
			info.toolCallId,
			info.toolName,
			info.category,
			info.isPartial ? "1" : "0",
			info.isError ? "1" : "0",
			info.metric ?? "",
			info.serverName ?? "",
			info.displayLabel ?? "",
			compactLabel(info),
			target.bare ? "bare" : "paren",
			target.text,
		]
			.map(boundedSignaturePart)
			.join("\u001f");
	};

	const collapsedLines = (state: ProjectionState, theme: CCTheme, seg: CompactSegment<unknown> & { kind: "group" }, width: number, now: number): string[] => {
		const infos: CompactToolInfo[] = seg.tools.map((tool) => tool.info);
		if (infos.length === 0) return [];
		const active = infos.some((info) => info.isPartial);
		let hint: string | undefined;
		if (active) {
			if (infos.length >= 2) {
				const latest = [...infos].reverse().find((info) => info.isPartial) ?? infos[infos.length - 1]!;
				hint = state.hints.hint(seg.groupKey, compactHintText(latest, now), false, now);
			}
		} else {
			state.hints.hint(seg.groupKey, undefined, true, now);
		}
		const partialBits = infos.map((info) => (info.isPartial ? "1" : "0")).join("");
		const blink = active ? Math.floor(now / 600) : 0;
		const inputSig = infos.map(infoSignature).join("\u001e");
		const sig = [String(width), partialBits, String(blink), hint ?? "", inputSig].map(boundedSignaturePart).join("\u001f");
		const cached = state.groupCache.get(seg.groupKey);
		if (cached !== undefined && cached.theme === theme && cached.sig === sig) return cached.lines;
		const body = infos.length === 1 ? [formatSingleCompactRow(theme, infos[0]!, width, now)] : formatGroupSummaryRows(theme, { items: infos, hint }, width, now);
		const groupLines = ["", ...body];
		state.groupCache.set(seg.groupKey, { sig, lines: groupLines, theme });
		return groupLines;
	};

	const projectRender = (state: ProjectionState, width: number): readonly string[] => {
		const theme = deps.theme();
		if (theme === null) return nativeRender(state, width);
		const global = globalOf(state.host);
		if (state.lastGlobal !== undefined && global !== state.lastGlobal) state.tracker.clearAll();
		state.lastGlobal = global;
		const now = deps.now();
		const children: readonly unknown[] = state.container.children;
		const items: CompactInputItem<unknown>[] = [];
		for (const child of children) items.push(nodeOf(child, state.runningSince, now));
		const segments = partitionCompactItems(items);
		const lines: string[] = [];
		const layout: LayoutEntry[] = [];
		const liveToolKeys = new Set<string>();
		const liveGroupKeys = new Set<string>();
		for (const seg of segments) {
			if (seg.kind === "pass") {
				const childLines = safeChildLines(seg.item, width);
				layout.push({ start: lines.length, height: childLines.length, child: seg.item });
				for (const line of childLines) lines.push(line);
				continue;
			}
			liveGroupKeys.add(seg.groupKey);
			for (const tool of seg.tools) liveToolKeys.add(tool.info.toolCallId);
			if (state.tracker.effective(seg.groupKey, global)) {
				if (!global) {
					const infos: CompactToolInfo[] = seg.tools.map((tool) => tool.info);
					const heading = (() => {
						if (infos.length !== 1) return compactGroupPhrase(infos);
						const info = infos[0]!;
						const target = compactTarget(info);
						return `${compactLabel(info)}${target.bare ? ` ${target.text}` : `(${target.text})`}`;
					})();
					const header = truncateToWidth(`${theme.fg("dim", "▾ ")}${CC_WHITE}${heading}${theme.fg("dim", " (click to collapse)")}${RESET}`, Math.max(1, width), "…");
					layout.push({ start: lines.length, height: 2, groupKey: seg.groupKey, collapsed: false });
					lines.push("");
					lines.push(header);
				}
				for (const member of seg.members) {
					const childLines = safeChildLines(member.item, width);
					layout.push({ start: lines.length, height: childLines.length, child: member.item });
					for (const line of childLines) lines.push(line);
				}
				continue;
			}
			const groupLines = collapsedLines(state, theme, seg, width, now);
			if (groupLines.length === 0) continue;
			layout.push({ start: lines.length, height: groupLines.length, groupKey: seg.groupKey, collapsed: true });
			for (const line of groupLines) lines.push(line);
		}
		if (state.runningSince.size > liveToolKeys.size) {
			for (const key of Array.from(state.runningSince.keys())) if (!liveToolKeys.has(key)) state.runningSince.delete(key);
		}
		if (state.groupCache.size > liveGroupKeys.size) {
			for (const key of Array.from(state.groupCache.keys())) if (!liveGroupKeys.has(key)) state.groupCache.delete(key);
		}
		state.hints.prune(liveGroupKeys);
		state.lastLayout = layout;
		state.lastWidth = width;
		return lines;
	};

	const requestFrame = (state: ProjectionState): void => {
		try {
			const ui = state.host.ui;
			if (ui && typeof ui.requestRender === "function") {
				ui.requestRender();
				return;
			}
		} catch {
		}
		deps.requestRender();
	};

	const mouseOf = (state: ProjectionState, event: TuiMouseEvent): unknown => {
		if (deps.viewMode() !== "compact") return nativeMouse(state, event);
		try {
			return projectMouse(state, event);
		} catch {
			return nativeMouse(state, event);
		}
	};

	const projectMouse = (state: ProjectionState, event: TuiMouseEvent): unknown => {
		if (event.width !== state.lastWidth || state.lastLayout === null) renderOf(state, event.width);
		const layout = state.lastLayout;
		if (layout === null) return nativeMouse(state, event);
		const global = globalOf(state.host);
		const click = event.type === "click" && event.button === "left";
		for (const entry of layout) {
			if (event.y < entry.start || event.y >= entry.start + entry.height) continue;
			if ("groupKey" in entry) {
				if (!click) return undefined;
				if (entry.collapsed || !global) void state.tracker.toggle(entry.groupKey, global);
				requestFrame(state);
				return { handled: true };
			}
			const child = entry.child as ToolExecutionLike | AssistantLike;
			if (typeof child?.handleMouse !== "function") return undefined;
			return dispatchToChild(child, { ...event, y: event.y - entry.start, height: entry.height });
		}
		return undefined;
	};

	const adapters = methods.map(
		(method) =>
			new PrototypeMethodAdapter({
				proto,
				method,
				marker: `__ccChatCompact.${method}`,
				hostMatches: (host): boolean => typeof host === "object" && host !== null && "chatContainer" in host,
				body: (host, _fg, original, args) => {
					attach(host as ProjectionState["host"]);
					original?.apply(host, [...args]);
				},
			}),
	);

	return {
		apply() {
			for (const adapter of adapters) adapter.apply(() => null);
		},
		restore() {
			for (const [container, state] of attached) {
				try {
					const record = container as unknown as Record<string, unknown>;
					if (record.render === state.render) delete record.render;
					if (record.handleMouse === state.handleMouse) delete record.handleMouse;
				} catch {
				}
				state.groupCache.clear();
				state.runningSince.clear();
				state.lastLayout = null;
			}
			attached.clear();
			for (const adapter of adapters) adapter.restore();
		},
	};
};
