import { CORE_SNAPSHOT_KEY, readCoreUsage, type CoreUsageLike } from "./core-bus.ts";
import type { UsageSnapshot } from "./status-snapshot.ts";

export type EffortSource = { getThinkingLevel?: () => string | undefined };

// undefined when the host lacks the API, hides it, or throws (older hosts, non-TUI modes).
export const readEffortLevel = (pi: EffortSource): string | undefined => {
	try {
		return pi.getThinkingLevel?.();
	} catch {
		return undefined;
	}
};

// pm publishes a typed, versioned object on globalThis.__piPermissionModes; legacy untyped keys remain as fallbacks.
export interface PmCapabilityLike {
	version?: number;
	active?: boolean;
	mode?: string;
	workingStats?: string | null;

	meta?: Readonly<Record<string, { icon: string; label: string; role: string }>>;
}

export interface PmModeMeta {
	icon: string;
	label: string;
	role: string;
}

export interface PmStatus {

	workingStats: string;

	mode: string;

	// Absent on older cores.
	meta?: Readonly<Record<string, PmModeMeta>>;
}

const CAPABILITY_KEY = "__piPermissionModes";
const LEGACY_STATS_KEY = "__pmWorkingStats";
export const PM_MODE_ENV = "PERMISSION_MODES_INHERITED_MODE";

function isVersioned(value: PmCapabilityLike | undefined): value is PmCapabilityLike {
	return value?.version !== undefined && value.version >= 1;
}

interface SnapshotLike {
	version?: number;
	modes?: {
		mode?: string;
		workingStats?: string | null;
		meta?: Readonly<Record<string, { icon: string; label: string; role: string }>>;
	};
}

function readLegacyStats(globalStore: Record<string, unknown>): string {
	const legacy = globalStore[LEGACY_STATS_KEY];
	return typeof legacy === "string" && legacy.length > 0 ? legacy.replace(/^\(/, "").replace(/\)$/, "") : "";
}

export function readPmStatus(globalStore: Record<string, unknown> = globalThis as never): PmStatus {
	const snap = globalStore[CORE_SNAPSHOT_KEY] as SnapshotLike | undefined;
	if (snap?.version !== undefined && snap.version >= 1 && snap.modes) {
		const m = snap.modes;
		const workingStats =
			typeof m.workingStats === "string" && m.workingStats.length > 0
				? m.workingStats
				: readLegacyStats(globalStore);
		return {
			workingStats,
			mode: typeof m.mode === "string" ? m.mode : "",
			...(m.meta ? { meta: m.meta } : {}),
		};
	}
	const capability = globalStore[CAPABILITY_KEY] as PmCapabilityLike | undefined;
	if (isVersioned(capability)) {
		const legacy = globalStore[LEGACY_STATS_KEY];
		return {
			workingStats:
				typeof capability.workingStats === "string" && capability.workingStats.length > 0
					? capability.workingStats
					: typeof legacy === "string" && legacy.length > 0
						? legacy.replace(/^\(/, "").replace(/\)$/, "")
						: "",
			mode: typeof capability.mode === "string" ? capability.mode : "",
			...(capability.meta ? { meta: capability.meta } : {}),
		};
	}
	const legacy = globalStore[LEGACY_STATS_KEY];
	const workingStats =
		typeof legacy === "string" && legacy.length > 0 ? legacy.replace(/^\(/, "").replace(/\)$/, "") : "";
	return { workingStats, mode: process.env[PM_MODE_ENV]?.trim() ?? "" };
}

export interface BgShellRegistryLike {
	tasks?: Map<string, { state?: string }>;
}

const REGISTRY_KEY = Symbol.for("cc-core.bg-shell.registry");

// core bg-shell publishes its live task registry on a Symbol.for global that survives /reload; a missing core must not break the footer.
export function runningBgShells(): number {
	const holder = (globalThis as unknown as Record<symbol, unknown>)[REGISTRY_KEY] as
		| BgShellRegistryLike
		| undefined;
	if (holder === undefined || typeof holder !== "object") return 0;
	const tasks = holder.tasks;
	if (!(tasks instanceof Map)) return 0;
	let running = 0;
	for (const task of tasks.values()) if (task !== null && typeof task === "object" && task.state === "running")
		running++;
	return running;
}

export interface DisplayUsage {

	cost: number;

	usedPercent: number | null;

	usedTokens: number | null;

	contextWindow: number;

	totalInput: number;
	totalOutput: number;

	structured: { input: number; output: number; cacheRead: number; tps: number } | null;
}

export interface DisplayUsageInput {
	tracker: UsageSnapshot;
	core: CoreUsageLike | null;

	hostContextWindow: number;
}

const clampPercent = (v: number): number => Math.min(100, Math.max(0, Math.round(v)));

// core's structured channel: a true 0 is valid data, never "missing".
export const selectDisplayUsage = (input: DisplayUsageInput): DisplayUsage => {
	const { tracker, core, hostContextWindow } = input;
	if (core === null) {

		const basis = hostContextWindow > 0 && tracker.used > 0 ? tracker.used / hostContextWindow * 100 : null;
		return {
			cost: tracker.cost,
			usedPercent: basis !== null ? clampPercent(basis) : null,
			usedTokens: tracker.used > 0 ? tracker.used : null,
			contextWindow: hostContextWindow,
			totalInput: tracker.totalInput,
			totalOutput: tracker.totalOutput,
			structured: null,
		};
	}

	// A channel omitting both ctx fields must read the tracker's percentage: an absent ctxPercent never becomes 0%.
	const coreWindow = typeof core.contextWindow === "number" && core.contextWindow > 0 ? core.contextWindow : 0;
	let usedPercent: number | null;
	let usedTokens: number | null;
	let ctxWindow: number;
	if (typeof core.ctxPercent === "number") {
		usedPercent = clampPercent(core.ctxPercent);
		usedTokens = typeof core.ctxTokens === "number" ? core.ctxTokens : null;
		ctxWindow = coreWindow > 0 ? coreWindow : hostContextWindow;
	} else if (typeof core.ctxTokens === "number") {
		ctxWindow = coreWindow > 0 ? coreWindow : hostContextWindow;
		usedPercent = ctxWindow > 0 ? clampPercent((core.ctxTokens / ctxWindow) * 100) : null;
		usedTokens = core.ctxTokens;
	} else {

		usedPercent = hostContextWindow > 0 && tracker.used > 0 ? clampPercent((tracker.used / hostContextWindow) * 100) : null;
		usedTokens = tracker.used > 0 ? tracker.used : null;
		ctxWindow = hostContextWindow;
	}
	return {
		cost: core.cost,
		usedPercent,
		usedTokens,
		contextWindow: ctxWindow,
		totalInput: core.input,
		totalOutput: core.output,
		structured: { input: core.input, output: core.output, cacheRead: core.cacheRead, tps: core.tps ?? 0 },
	};
};

export interface HostStateInput {
	pi: EffortSource;
	tracker: UsageSnapshot;
	hostContextWindow: number;
	coreFooter: () => readonly string[];
	store?: Record<string, unknown>;
}

export interface HostState {
	effort: string | undefined;
	usage: DisplayUsage;
	usageCore: CoreUsageLike | null;
	pm: PmStatus;
	bgShells: number;
	coreFooter: readonly string[];
}

// The one render-time read of volatile host state. Every guard lives here: an
// empty pm mode falls back to the inherited-mode env var on every tier, the
// core usage object is returned by reference (callers detect change by identity).
export function readHostState(input: HostStateInput): HostState {
	const store = input.store ?? (globalThis as unknown as Record<string, unknown>);
	const pmBase = readPmStatus(store);
	const usageCore = readCoreUsage(store);
	let coreFooter: readonly string[] = [];
	try {
		coreFooter = input.coreFooter();
	} catch {
		coreFooter = [];
	}
	return {
		effort: readEffortLevel(input.pi),
		usage: selectDisplayUsage({ tracker: input.tracker, core: usageCore, hostContextWindow: input.hostContextWindow }),
		usageCore,
		pm: { ...pmBase, mode: pmBase.mode || process.env[PM_MODE_ENV]?.trim() || "" },
		bgShells: runningBgShells(),
		coreFooter,
	};
}
