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
	result?: { content?: unknown; isError?: boolean; durationMs?: number; details?: unknown };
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
	isStreaming?: boolean;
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

const EMPTY_SNAPSHOT: readonly unknown[] = [];

type NodeCacheEntry =
	| { kind: "spacer"; node: CompactInputItem<unknown> }
	| {
			kind: "pack";
			entry: unknown;
			entryId: unknown;
			entryCustomType: unknown;
			entryData: unknown;
			sites: unknown;
			sitesLength: number;
			node: CompactInputItem<unknown>;
	  }
	| {
			kind: "mirror";
			customComponent: unknown;
			metaKind: "thinking" | "tool";
			expanded: boolean;
			toolName: string;
			toolCallId: string;
			args: unknown;
			result: unknown;
			resultIsError: unknown;
			isPartial: boolean;
			isError: boolean;
			node: CompactInputItem<unknown>;
	  }
	| {
			kind: "assistant";
			lastMessage: unknown;
			role: unknown;
			content: unknown;
			contentLength: number;
			lastBlock: unknown;
			lastBlockType: unknown;
			lastBlockText: unknown;
			lastBlockThinking: unknown;
			stopReason: unknown;
			hideThinkingBlock: unknown;
			overrides: unknown;
			overridesSize: number;
			overridesSnapshot: readonly unknown[];
			node: CompactInputItem<unknown>;
	  }
	| {
			kind: "tool";
			toolName: string;
			toolCallId: string;
			args: unknown;
			result: unknown;
			resultIsError: unknown;
			resultDurationMs: unknown;
			resultContent: unknown;
			resultContentLength: number;
			resultContentLast: unknown;
			resultDetails: unknown;
			isPartial: boolean;
			hideComponent: unknown;
			toolDefinition: unknown;
			taken: boolean;
			customComponent: unknown;
			node: CompactInputItem<unknown>;
	  };

type LayoutEntry = { start: number; height: number; child: unknown } | { start: number; height: number; groupKey: string; collapsed: boolean };

interface GroupCacheEntry {
	sig: string;
	lines: string[];
	theme: CCTheme;
	width: number;
	blink: number;
	hint: string;
	infos: readonly CompactToolInfo[];
}

interface PrefixCache {
	childCount: number;
	childrenRef: readonly unknown[];
	first: unknown;
	mid: unknown;
	last: unknown;
	mirrorThinkingSample: { child: unknown; expanded: boolean } | null;
	theme: CCTheme;
	width: number;
	global: boolean;
	mutationEpoch: number;
	trackerEpoch: number;
	lines: string[];
	layout: LayoutEntry[];
	liveGroupKeys: Set<string>;
}

interface SuffixCache {
	prefix: PrefixCache | null;
	lines: string[];
	layout: LayoutEntry[];
	liveGroupKeys: Set<string>;
	outputLines: string[];
	outputLayout: LayoutEntry[];
}

interface ProjectionState {
	container: Container;
	host: { ui?: { requestRender?: () => void }; toolOutputExpanded?: boolean };
	tracker: GroupExpansionTracker;
	hints: HintStabilizer;
	runningSince: Map<string, number>;
	groupCache: Map<string, GroupCacheEntry>;
	nodeCache: WeakMap<object, NodeCacheEntry>;
	signatureCache: WeakMap<CompactToolInfo, string>;
	prefix: PrefixCache | null;
	suffix: SuffixCache | null;
	mutationEpoch: number;
	trackerEpoch: number;
	lastGlobal: boolean | undefined;
	lastLayout: LayoutEntry[] | null;
	lastWidth: number;
	render: (width: number) => readonly string[];
	handleMouse: (event: TuiMouseEvent) => unknown;
}

const sameInfos = (a: readonly CompactToolInfo[], b: readonly CompactToolInfo[]): boolean => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

const sameStrings = (a: readonly string[], b: readonly string[]): boolean => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};

const sameOverrides = (overrides: Map<number, boolean>, size: number, snapshot: readonly unknown[]): boolean => {
	if (overrides.size !== size) return false;
	for (let i = 0; i < snapshot.length; i += 2) {
		const key = snapshot[i] as number;
		const val = snapshot[i + 1] as boolean;
		if (!overrides.has(key) || overrides.get(key) !== val) return false;
	}
	return true;
};

const snapshotOverrides = (overrides: Map<number, boolean>): readonly unknown[] => {
	if (overrides.size === 0) return EMPTY_SNAPSHOT;
	const out: unknown[] = [];
	for (const [k, v] of overrides) {
		out.push(k, v);
	}
	return out;
};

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

const mirrorNodeOf = (meta: MirrorItemMeta, child: unknown, runningSince: Map<string, number>, now: number): CompactInputItem<unknown> => {
	if (meta.kind === "thinking") return meta.expanded ? { item: child, kind: "breaker" } : { item: child, kind: "transparent", thinkingLike: true };
	const isError = meta.isError === true || meta.result?.isError === true;
	const isPartial = meta.isPartial === true;
	const classification = classifyToolForCompact({ toolName: meta.toolName, args: meta.args, isPartial, isTakenOverByCc: true });
	if (classification.kind !== "collapsible") return { item: child, kind: "breaker" };
	if (isPartial) {
		if (!runningSince.has(meta.toolCallId)) runningSince.set(meta.toolCallId, now);
	} else {
		runningSince.delete(meta.toolCallId);
	}
	const mcpNames = mcpNamesOf(meta.toolName, meta.args);
	const info: CompactToolInfo = {
		toolCallId: meta.toolCallId,
		toolName: meta.toolName,
		args: meta.args,
		category: classification.category,
		isPartial,
		isError,
		metric: isPartial ? undefined : compactResultMetric(meta.toolName, meta.result, undefined, meta.args),
		runningSince: isPartial ? runningSince.get(meta.toolCallId) : undefined,
		serverName: mcpNames.serverName,
		displayLabel: mcpNames.displayLabel,
	};
	return { item: child, kind: "collapsible", category: classification.category, info };
};

const sameLayout = (a: readonly LayoutEntry[], b: readonly LayoutEntry[]): boolean => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const x = a[i]!;
		const y = b[i]!;
		if (x.start !== y.start || x.height !== y.height) return false;
		if ("groupKey" in x) {
			if (!("groupKey" in y) || x.groupKey !== y.groupKey || x.collapsed !== y.collapsed) return false;
		} else {
			if ("groupKey" in y || x.child !== y.child) return false;
		}
	}
	return true;
};

const isFreezableChild = (child: unknown, item: CompactInputItem<unknown>, cache: WeakMap<object, NodeCacheEntry>): boolean => {
	if (item.kind === "collapsible" && item.info.isPartial) return false;
	if (child === null || typeof child !== "object") return true;
	const cached = cache.get(child);
	if (cached !== undefined) {
		if (cached.kind === "spacer" || cached.kind === "pack") return true;
		if (cached.kind === "tool") return !cached.isPartial;
		if (cached.kind === "mirror") return cached.metaKind === "thinking" ? !cached.expanded : !cached.isPartial;
		if (cached.kind === "assistant") {
			try {
				return (child as AssistantLike).isStreaming !== true && typeof cached.stopReason === "string" && cached.stopReason !== "";
			} catch {
				return false;
			}
		}
	}
	try {
		if (isToolExecutionLike(child)) return child.isPartial === false;
		const meta = readMirrorMeta((child as { customComponent?: unknown }).customComponent) ?? readMirrorMeta(child);
		if (meta !== undefined) {
			if (meta.kind === "thinking") return !meta.expanded;
			return meta.isPartial !== true;
		}
		if (isAssistantLike(child)) {
			return child.isStreaming !== true && typeof child.lastMessage?.stopReason === "string" && child.lastMessage.stopReason !== "";
		}
		return true;
	} catch {
		return false;
	}
};

const nodeOf = (child: unknown, cache: WeakMap<object, NodeCacheEntry>, runningSince: Map<string, number>, now: number): CompactInputItem<unknown> => {
	try {
		if (child === null || typeof child !== "object") return { item: child, kind: "breaker" };
		const cached = cache.get(child);
		if (cached?.kind === "spacer") return cached.node;
		if (isSpacerLike(child)) {
			const node: CompactInputItem<unknown> = { item: child, kind: "transparent", thinkingLike: false };
			cache.set(child, { kind: "spacer", node });
			return node;
		}
		const entry = (child as { entry?: { id?: unknown; customType?: unknown; data?: unknown } }).entry;
		if (entry?.customType === "cc-tui/observation-packed") {
			const sites = (entry.data as { sites?: unknown } | null | undefined)?.sites;
			const sitesLength = Array.isArray(sites) ? sites.length : -1;
			if (
				cached?.kind === "pack" &&
				cached.entry === entry &&
				cached.entryId === entry.id &&
				cached.entryCustomType === entry.customType &&
				cached.entryData === entry.data &&
				cached.sites === sites &&
				cached.sitesLength === sitesLength
			) {
				return cached.node;
			}
			const packNode = observationPackNodeOf(child);
			if (packNode !== undefined) {
				cache.set(child, { kind: "pack", entry, entryId: entry.id, entryCustomType: entry.customType, entryData: entry.data, sites, sitesLength, node: packNode });
				return packNode;
			}
		}
		// The host wraps entry renderers in CustomEntryComponent; the mirror annotates the inner one.
		const customComponent = (child as { customComponent?: unknown }).customComponent;
		const meta = readMirrorMeta(customComponent) ?? readMirrorMeta(child);
		if (meta !== undefined) {
			if (meta.kind === "thinking") {
				if (cached?.kind === "mirror" && cached.customComponent === customComponent && cached.metaKind === "thinking" && cached.expanded === meta.expanded) {
					return cached.node;
				}
				const node = mirrorNodeOf(meta, child, runningSince, now);
				cache.set(child, {
					kind: "mirror",
					customComponent,
					metaKind: "thinking",
					expanded: meta.expanded,
					toolName: "",
					toolCallId: "",
					args: undefined,
					result: undefined,
					resultIsError: undefined,
					isPartial: false,
					isError: false,
					node,
				});
				return node;
			}
			const isPartial = meta.isPartial === true;
			const isError = meta.isError === true;
			const resultIsError = meta.result?.isError;
			if (
				!isPartial &&
				cached?.kind === "mirror" &&
				cached.customComponent === customComponent &&
				cached.metaKind === "tool" &&
				!cached.isPartial &&
				cached.expanded === meta.expanded &&
				cached.toolName === meta.toolName &&
				cached.toolCallId === meta.toolCallId &&
				cached.args === meta.args &&
				cached.result === meta.result &&
				cached.resultIsError === resultIsError &&
				cached.isError === isError
			) {
				return cached.node;
			}
			const node = mirrorNodeOf(meta, child, runningSince, now);
			if (!isPartial) {
				cache.set(child, {
					kind: "mirror",
					customComponent,
					metaKind: "tool",
					expanded: meta.expanded,
					toolName: meta.toolName,
					toolCallId: meta.toolCallId,
					args: meta.args,
					result: meta.result,
					resultIsError,
					isPartial: false,
					isError,
					node,
				});
			} else {
				cache.delete(child);
			}
			return node;
		}

		if (!isToolExecutionLike(child)) {
			if (isAssistantLike(child)) {
				const lastMessage = child.lastMessage!;
				const role = lastMessage.role;
				const content = lastMessage.content;
				const contentLength = Array.isArray(content) ? content.length : -1;
				const lastBlock = contentLength > 0 ? (content as unknown[])[contentLength - 1] : undefined;
				const lastBlockObj = lastBlock !== null && typeof lastBlock === "object" ? (lastBlock as { type?: unknown; text?: unknown; thinking?: unknown }) : undefined;
				const lastBlockType = lastBlockObj?.type;
				const lastBlockText = lastBlockObj?.text;
				const lastBlockThinking = lastBlockObj?.thinking;
				const stopReason = lastMessage.stopReason;
				const hideThinkingBlock = child.hideThinkingBlock;
				const overrides = child.thinkingVisibilityOverrides!;
				const overridesSize = overrides.size;
				if (
					cached?.kind === "assistant" &&
					cached.lastMessage === lastMessage &&
					cached.role === role &&
					cached.content === content &&
					cached.contentLength === contentLength &&
					cached.lastBlock === lastBlock &&
					cached.lastBlockType === lastBlockType &&
					cached.lastBlockText === lastBlockText &&
					cached.lastBlockThinking === lastBlockThinking &&
					cached.stopReason === stopReason &&
					cached.hideThinkingBlock === hideThinkingBlock &&
					cached.overrides === overrides &&
					sameOverrides(overrides, cached.overridesSize, cached.overridesSnapshot)
				) {
					return cached.node;
				}
				const view = assistantVisibility(child);
				const transparent = assistantTransparency(view);
				const node: CompactInputItem<unknown> = { item: child, kind: transparent ? "transparent" : "breaker", thinkingLike: transparent && view.thinkingHidden.length > 0 };
				cache.set(child, {
					kind: "assistant",
					lastMessage,
					role,
					content,
					contentLength,
					lastBlock,
					lastBlockType,
					lastBlockText,
					lastBlockThinking,
					stopReason,
					hideThinkingBlock,
					overrides,
					overridesSize,
					overridesSnapshot: snapshotOverrides(overrides),
					node,
				});
				return node;
			}
			return { item: child, kind: "breaker" };
		}

		const result = child.result;
		const resultIsError = result?.isError;
		const resultDurationMs = result?.durationMs;
		const resultContent = result?.content;
		const resultContentLength = Array.isArray(resultContent) ? resultContent.length : -1;
		const resultContentLast = resultContentLength > 0 ? (resultContent as unknown[])[resultContentLength - 1] : undefined;
		const resultDetails = result?.details;
		const isPartial = child.isPartial !== false;
		const definition = child.toolDefinition as Record<PropertyKey, unknown> | undefined;
		const taken = definition !== undefined && definition !== null && definition[CC_TAKEN_OVER] === true;
		if (
			!isPartial &&
			cached?.kind === "tool" &&
			!cached.isPartial &&
			cached.toolName === child.toolName &&
			cached.toolCallId === child.toolCallId &&
			cached.args === child.args &&
			cached.result === result &&
			cached.resultIsError === resultIsError &&
			cached.resultDurationMs === resultDurationMs &&
			cached.resultContent === resultContent &&
			cached.resultContentLength === resultContentLength &&
			cached.resultContentLast === resultContentLast &&
			cached.resultDetails === resultDetails &&
			cached.hideComponent === child.hideComponent &&
			cached.toolDefinition === child.toolDefinition &&
			cached.taken === taken &&
			cached.customComponent === customComponent
		) {
			return cached.node;
		}
		const setToolCache = (node: CompactInputItem<unknown>): CompactInputItem<unknown> => {
			if (!isPartial) {
				runningSince.delete(child.toolCallId);
				cache.set(child, {
					kind: "tool",
					toolName: child.toolName,
					toolCallId: child.toolCallId,
					args: child.args,
					result,
					resultIsError,
					resultDurationMs,
					resultContent,
					resultContentLength,
					resultContentLast,
					resultDetails,
					isPartial: false,
					hideComponent: child.hideComponent,
					toolDefinition: child.toolDefinition,
					taken,
					customComponent,
					node,
				});
			} else {
				cache.delete(child);
			}
			return node;
		};
		if (child.hideComponent === true) {
			return setToolCache({ item: child, kind: "transparent", thinkingLike: false });
		}
		const isError = resultIsError === true;
		const classification = classifyToolForCompact({ toolName: child.toolName, args: child.args, isPartial, isTakenOverByCc: taken });
		if (classification.kind !== "collapsible") {
			return setToolCache({ item: child, kind: "breaker" });
		}
		if (isPartial) {
			if (!runningSince.has(child.toolCallId)) runningSince.set(child.toolCallId, now);
		}
		const mcpNames = mcpNamesOf(child.toolName, child.args);
		const info: CompactToolInfo = {
			toolCallId: child.toolCallId,
			toolName: child.toolName,
			args: child.args,
			category: classification.category,
			isPartial,
			isError,
			metric: isPartial ? undefined : compactResultMetric(child.toolName, result, resultDurationMs, child.args),
			runningSince: isPartial ? runningSince.get(child.toolCallId) : undefined,
			serverName: mcpNames.serverName,
			displayLabel: mcpNames.displayLabel,
		};
		return setToolCache({ item: child, kind: "collapsible", category: classification.category, info });
	} catch {
		return { item: child, kind: "breaker" };
	}
};

const mirrorThinkingSampleMatches = (sample: { child: unknown; expanded: boolean } | null): boolean => {
	if (sample === null) return true;
	try {
		const child = sample.child as { customComponent?: unknown } | null | undefined;
		const meta = readMirrorMeta(child?.customComponent) ?? readMirrorMeta(child);
		return meta !== undefined && meta.kind === "thinking" && meta.expanded === sample.expanded;
	} catch {
		return false;
	}
};

const findMirrorThinkingSample = (
	children: readonly unknown[],
	start: number,
	end: number,
	cache: WeakMap<object, NodeCacheEntry>,
): { child: unknown; expanded: boolean } | null => {
	for (let i = start; i < end; i++) {
		const child = children[i];
		if (child === null || typeof child !== "object") continue;
		const cached = cache.get(child);
		if (cached?.kind === "mirror" && cached.metaKind === "thinking") {
			return { child, expanded: cached.expanded };
		}
	}
	return null;
};

const invalidateStatePrefix = (state: ProjectionState): void => {
	state.mutationEpoch++;
	state.prefix = null;
	state.suffix = null;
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

	const invalidateHost = (host: ProjectionState["host"]): void => {
		try {
			const container = (host as { chatContainer?: unknown }).chatContainer;
			if (!looksLikeContainer(container)) return;
			const state = attached.get(container);
			if (state !== undefined) invalidateStatePrefix(state);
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
			nodeCache: new WeakMap(),
			signatureCache: new WeakMap(),
			prefix: null,
			suffix: null,
			mutationEpoch: 0,
			trackerEpoch: 0,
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
		if (deps.viewMode() !== "compact") {
			invalidateStatePrefix(state);
			return nativeRender(state, width);
		}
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

	const infoSignature = (state: ProjectionState, info: CompactToolInfo): string => {
		const hit = state.signatureCache.get(info);
		if (hit !== undefined) return hit;
		const target = compactTarget(info);
		const sig = [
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
		state.signatureCache.set(info, sig);
		return sig;
	};

	const collapsedLines = (state: ProjectionState, theme: CCTheme, seg: CompactSegment<unknown> & { kind: "group" }, width: number, now: number): string[] => {
		const infos: CompactToolInfo[] = seg.tools.map((tool) => tool.info);
		if (infos.length === 0) return [];
		let active = false;
		let latest: CompactToolInfo | undefined;
		for (let i = infos.length - 1; i >= 0; i--) {
			if (infos[i]!.isPartial) {
				active = true;
				latest = infos[i]!;
				break;
			}
		}
		let hint: string | undefined;
		if (active) {
			if (infos.length >= 2) {
				hint = state.hints.hint(seg.groupKey, compactHintText(latest ?? infos[infos.length - 1]!, now), false, now);
			}
		} else {
			state.hints.hint(seg.groupKey, undefined, true, now);
		}
		const hintStr = hint ?? "";
		const blink = active ? Math.floor(now / 600) : 0;
		const cached = state.groupCache.get(seg.groupKey);
		if (
			cached !== undefined &&
			cached.theme === theme &&
			cached.width === width &&
			cached.blink === blink &&
			cached.hint === hintStr &&
			sameInfos(cached.infos, infos)
		) {
			return cached.lines;
		}
		let sig = "";
		if (active) {
			const inputSig = infos.map((info) => infoSignature(state, info)).join("\u001e");
			sig = [String(width), String(blink), hintStr, inputSig].map(boundedSignaturePart).join("\u001f");
			if (cached !== undefined && cached.theme === theme && cached.sig === sig) {
				cached.infos = infos;
				cached.width = width;
				cached.blink = blink;
				cached.hint = hintStr;
				return cached.lines;
			}
		}
		const body = infos.length === 1 ? [formatSingleCompactRow(theme, infos[0]!, width, now)] : formatGroupSummaryRows(theme, { items: infos, hint }, width, now);
		const groupLines = ["", ...body];
		state.groupCache.set(seg.groupKey, { sig, lines: groupLines, theme, width, blink, hint: hintStr, infos });
		return groupLines;
	};

	const renderSegments = (
		state: ProjectionState,
		theme: CCTheme,
		segments: readonly CompactSegment<unknown>[],
		width: number,
		global: boolean,
		now: number,
		lineOffset: number,
		lines: string[],
		layout: LayoutEntry[],
		liveGroupKeys: Set<string>,
		activeToolKeys: Set<string>,
	): void => {
		for (const seg of segments) {
			if (seg.kind === "pass") {
				const childLines = safeChildLines(seg.item, width);
				layout.push({ start: lineOffset + lines.length, height: childLines.length, child: seg.item });
				for (const line of childLines) lines.push(line);
				continue;
			}
			liveGroupKeys.add(seg.groupKey);
			for (const tool of seg.tools) {
				if (tool.info.isPartial) activeToolKeys.add(tool.info.toolCallId);
			}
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
					layout.push({ start: lineOffset + lines.length, height: 2, groupKey: seg.groupKey, collapsed: false });
					lines.push("");
					lines.push(header);
				}
				for (const member of seg.members) {
					const childLines = safeChildLines(member.item, width);
					layout.push({ start: lineOffset + lines.length, height: childLines.length, child: member.item });
					for (const line of childLines) lines.push(line);
				}
				continue;
			}
			const groupLines = collapsedLines(state, theme, seg, width, now);
			if (groupLines.length === 0) continue;
			layout.push({ start: lineOffset + lines.length, height: groupLines.length, groupKey: seg.groupKey, collapsed: true });
			for (const line of groupLines) lines.push(line);
		}
	};

	const findFreezeCount = (state: ProjectionState, children: readonly unknown[], items: readonly CompactInputItem<unknown>[], startOffset: number): number => {
		let freezeCount = 0;
		for (let i = 0; i < items.length; i++) {
			const item = items[i]!;
			if (!isFreezableChild(children[startOffset + i], item, state.nodeCache)) break;
			if (item.kind === "breaker") freezeCount = i + 1;
		}
		return freezeCount;
	};

	const concatLines = (a: readonly string[], b: readonly string[]): string[] => a.concat(b);

	const concatLayout = (a: readonly LayoutEntry[], b: readonly LayoutEntry[]): LayoutEntry[] => a.concat(b);

	const projectRender = (state: ProjectionState, width: number): readonly string[] => {
		const theme = deps.theme();
		if (theme === null) {
			invalidateStatePrefix(state);
			return nativeRender(state, width);
		}
		const global = globalOf(state.host);
		if (state.lastGlobal !== undefined && global !== state.lastGlobal) {
			state.tracker.clearAll();
			state.trackerEpoch++;
			invalidateStatePrefix(state);
		}
		state.lastGlobal = global;
		const now = deps.now();
		const children: readonly unknown[] = state.container.children;

		const existingPrefix = state.prefix;
		const prefixValid =
			existingPrefix !== null &&
			existingPrefix.childrenRef === children &&
			children.length >= existingPrefix.childCount &&
			existingPrefix.theme === theme &&
			existingPrefix.width === width &&
			existingPrefix.global === global &&
			existingPrefix.mutationEpoch === state.mutationEpoch &&
			existingPrefix.trackerEpoch === state.trackerEpoch &&
			children[0] === existingPrefix.first &&
			children[existingPrefix.childCount >> 1] === existingPrefix.mid &&
			children[existingPrefix.childCount - 1] === existingPrefix.last &&
			mirrorThinkingSampleMatches(existingPrefix.mirrorThinkingSample);

		if (prefixValid) {
			const startIdx = existingPrefix.childCount;
			const suffixItems: CompactInputItem<unknown>[] = [];
			for (let i = startIdx; i < children.length; i++) {
				suffixItems.push(nodeOf(children[i], state.nodeCache, state.runningSince, now));
			}
			let activePrefix: PrefixCache = existingPrefix;
			let tailItems: readonly CompactInputItem<unknown>[] = suffixItems;
			const advanceCount = findFreezeCount(state, children, suffixItems, startIdx);
			if (advanceCount > 0) {
				const addedLines: string[] = [];
				const addedLayout: LayoutEntry[] = [];
				const addedGroupKeys = new Set<string>();
				const addedActive = new Set<string>();
				renderSegments(
					state,
					theme,
					partitionCompactItems(suffixItems.slice(0, advanceCount)),
					width,
					global,
					now,
					existingPrefix.lines.length,
					addedLines,
					addedLayout,
					addedGroupKeys,
					addedActive,
				);
				const mergedGroupKeys = new Set<string>(existingPrefix.liveGroupKeys);
				for (const key of addedGroupKeys) mergedGroupKeys.add(key);
				const newCount = startIdx + advanceCount;
				activePrefix = {
					childCount: newCount,
					childrenRef: children,
					first: children[0],
					mid: children[newCount >> 1],
					last: children[newCount - 1],
					mirrorThinkingSample:
						existingPrefix.mirrorThinkingSample ?? findMirrorThinkingSample(children, startIdx, newCount, state.nodeCache),
					theme,
					width,
					global,
					mutationEpoch: state.mutationEpoch,
					trackerEpoch: state.trackerEpoch,
					lines: concatLines(existingPrefix.lines, addedLines),
					layout: concatLayout(existingPrefix.layout, addedLayout),
					liveGroupKeys: mergedGroupKeys,
				};
				state.prefix = activePrefix;
				tailItems = suffixItems.slice(advanceCount);
			}

			const tailLines: string[] = [];
			const tailLayout: LayoutEntry[] = [];
			const suffixLiveGroupKeys = new Set<string>();
			const activeToolKeys = new Set<string>();
			if (tailItems.length > 0) {
				renderSegments(
					state,
					theme,
					partitionCompactItems(tailItems),
					width,
					global,
					now,
					activePrefix.lines.length,
					tailLines,
					tailLayout,
					suffixLiveGroupKeys,
					activeToolKeys,
				);
			}

			if (state.runningSince.size > activeToolKeys.size) {
				for (const key of Array.from(state.runningSince.keys())) {
					if (!activeToolKeys.has(key)) state.runningSince.delete(key);
				}
			}
			const prevSuffix = state.suffix;
			if (prevSuffix !== null) {
				for (const key of prevSuffix.liveGroupKeys) {
					if (!suffixLiveGroupKeys.has(key) && !activePrefix.liveGroupKeys.has(key)) {
						state.groupCache.delete(key);
					}
				}
			}
			state.hints.prune(suffixLiveGroupKeys);

			if (
				prevSuffix !== null &&
				prevSuffix.prefix === activePrefix &&
				sameStrings(tailLines, prevSuffix.lines) &&
				sameLayout(tailLayout, prevSuffix.layout)
			) {
				state.lastLayout = prevSuffix.outputLayout;
				state.lastWidth = width;
				return prevSuffix.outputLines;
			}
			const outputLines = tailLines.length === 0 ? activePrefix.lines : concatLines(activePrefix.lines, tailLines);
			const outputLayout = tailLayout.length === 0 ? activePrefix.layout : concatLayout(activePrefix.layout, tailLayout);
			state.suffix = { prefix: activePrefix, lines: tailLines, layout: tailLayout, liveGroupKeys: suffixLiveGroupKeys, outputLines, outputLayout };
			state.lastLayout = outputLayout;
			state.lastWidth = width;
			return outputLines;
		}

		const items: CompactInputItem<unknown>[] = [];
		for (let i = 0; i < children.length; i++) {
			items.push(nodeOf(children[i], state.nodeCache, state.runningSince, now));
		}
		const freezeCount = findFreezeCount(state, children, items, 0);
		const activeToolKeys = new Set<string>();
		let newPrefix: PrefixCache | null = null;
		const tailLines: string[] = [];
		const tailLayout: LayoutEntry[] = [];
		const suffixLiveGroupKeys = new Set<string>();

		if (freezeCount > 0) {
			const prefixLines: string[] = [];
			const prefixLayout: LayoutEntry[] = [];
			const prefixLiveGroupKeys = new Set<string>();
			renderSegments(
				state,
				theme,
				partitionCompactItems(items.slice(0, freezeCount)),
				width,
				global,
				now,
				0,
				prefixLines,
				prefixLayout,
				prefixLiveGroupKeys,
				activeToolKeys,
			);
			newPrefix = {
				childCount: freezeCount,
				childrenRef: children,
				first: children[0],
				mid: children[freezeCount >> 1],
				last: children[freezeCount - 1],
				mirrorThinkingSample: findMirrorThinkingSample(children, 0, freezeCount, state.nodeCache),
				theme,
				width,
				global,
				mutationEpoch: state.mutationEpoch,
				trackerEpoch: state.trackerEpoch,
				lines: prefixLines,
				layout: prefixLayout,
				liveGroupKeys: prefixLiveGroupKeys,
			};
			if (freezeCount < items.length) {
				renderSegments(
					state,
					theme,
					partitionCompactItems(items.slice(freezeCount)),
					width,
					global,
					now,
					prefixLines.length,
					tailLines,
					tailLayout,
					suffixLiveGroupKeys,
					activeToolKeys,
				);
			}
		} else {
			renderSegments(
				state,
				theme,
				partitionCompactItems(items),
				width,
				global,
				now,
				0,
				tailLines,
				tailLayout,
				suffixLiveGroupKeys,
				activeToolKeys,
			);
		}

		const liveGroupKeys = newPrefix === null ? suffixLiveGroupKeys : new Set<string>(newPrefix.liveGroupKeys);
		if (newPrefix !== null) {
			for (const key of suffixLiveGroupKeys) liveGroupKeys.add(key);
		}
		if (state.runningSince.size > activeToolKeys.size) {
			for (const key of Array.from(state.runningSince.keys())) {
				if (!activeToolKeys.has(key)) state.runningSince.delete(key);
			}
		}
		if (state.groupCache.size > liveGroupKeys.size) {
			for (const key of Array.from(state.groupCache.keys())) {
				if (!liveGroupKeys.has(key)) state.groupCache.delete(key);
			}
		}
		state.hints.prune(suffixLiveGroupKeys);

		const outputLines = newPrefix === null ? tailLines : tailLines.length === 0 ? newPrefix.lines : concatLines(newPrefix.lines, tailLines);
		const outputLayout = newPrefix === null ? tailLayout : tailLayout.length === 0 ? newPrefix.layout : concatLayout(newPrefix.layout, tailLayout);
		state.prefix = newPrefix;
		state.suffix = { prefix: newPrefix, lines: tailLines, layout: tailLayout, liveGroupKeys: suffixLiveGroupKeys, outputLines, outputLayout };
		state.lastLayout = outputLayout;
		state.lastWidth = width;
		return outputLines;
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
				if (entry.collapsed || !global) {
					void state.tracker.toggle(entry.groupKey, global);
					state.trackerEpoch++;
					invalidateStatePrefix(state);
				}
				requestFrame(state);
				return { handled: true };
			}
			const child = entry.child as ToolExecutionLike | AssistantLike;
			if (typeof child?.handleMouse !== "function") return undefined;
			const result = dispatchToChild(child, { ...event, y: event.y - entry.start, height: entry.height });
			if (click || result !== undefined) invalidateStatePrefix(state);
			return result;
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
					const h = host as ProjectionState["host"];
					attach(h);
					if (method !== "addMessageToChat") invalidateHost(h);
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
				state.nodeCache = new WeakMap();
				state.signatureCache = new WeakMap();
				state.prefix = null;
				state.suffix = null;
				state.lastLayout = null;
			}
			attached.clear();
			for (const adapter of adapters) adapter.restore();
		},
	};
};
