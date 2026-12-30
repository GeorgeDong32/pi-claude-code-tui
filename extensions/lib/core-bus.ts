export interface CoreSnapshotLike {
	version?: number;
	revision?: number;

	instance?: unknown;

	onChange?: (fn: () => void) => () => void;
	notifications?: readonly unknown[];
	observation?: { sites?: unknown };
	display?: { footer?: readonly unknown[] };

	modes?: { usage?: unknown };
	loop?: unknown;
}

export interface ObsSiteLike {
	readonly tool: string;
	readonly id: string;
	readonly avoidedTokens: number;
	readonly toolCallId?: string;
}

export const obsSiteKey = (site: ObsSiteLike): string =>
	JSON.stringify([site.tool, site.id, site.toolCallId ?? null, site.avoidedTokens]);

const SNAPSHOT_KEY = "__piClaudeCodeCore";
export const CORE_SNAPSHOT_KEY = SNAPSHOT_KEY;
const PRESENCE_KEY = "__piCcTui";

export const snapshotOf = (store: Record<string, unknown>): CoreSnapshotLike | undefined =>
	store[SNAPSHOT_KEY] as CoreSnapshotLike | undefined;

// core reuses one register closure per bus instance, so the closure identifies the bus.
const INSTANCE_TYPES = new Set(["string", "number", "bigint", "symbol"]);

export const busIdentityOf = (snapshot: CoreSnapshotLike | undefined): unknown => {
	if (!snapshot) return null;
	const instance = snapshot.instance;
	if (instance != null && (typeof instance === "object" || INSTANCE_TYPES.has(typeof instance))) {
		return instance;
	}
	return typeof snapshot.onChange === "function" ? snapshot.onChange : null;
};

export const maxNotificationIdOf = (snapshot: CoreSnapshotLike | undefined): number => {
	const queue = snapshot?.notifications;
	if (!Array.isArray(queue) || queue.length === 0) return 0;
	const last = queue[queue.length - 1] as { id?: unknown };
	return typeof last?.id === "number" && Number.isFinite(last.id) ? last.id : 0;
};

export const obsSitesOf = (snapshot: CoreSnapshotLike | undefined): ObsSiteLike[] => {
	const sites = snapshot?.observation?.sites;
	if (!Array.isArray(sites)) return [];
	const parsed: ObsSiteLike[] = [];
	for (const site of sites) {
		if (typeof site !== "object" || site === null) continue;
		const { tool, id, avoidedTokens, toolCallId } = site as Record<string, unknown>;
		if (typeof tool !== "string" || typeof id !== "string" || typeof avoidedTokens !== "number") continue;
		parsed.push(typeof toolCallId === "string" ? { tool, id, avoidedTokens, toolCallId } : { tool, id, avoidedTokens });
	}
	return parsed;
};

export interface CoreUsageLike {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	tps?: number;
	ctxTokens?: number;
	ctxPercent?: number;
	contextWindow?: number;
}

const finiteNonNeg = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

// Returns the snapshot's own object: core keeps it reference-stable per publish, which is how the session detects changes.
// A true 0 in any field is valid data, never "missing".
export function readCoreUsage(store: Record<string, unknown> = globalThis as never): CoreUsageLike | null {
	const usage = (store[CORE_SNAPSHOT_KEY] as CoreSnapshotLike | undefined)?.modes as
		| (Record<string, unknown> & { usage?: unknown })
		| undefined;
	const raw = usage?.usage;
	if (raw == null || typeof raw !== "object") return null;
	const u = raw as Record<string, unknown>;
	for (const field of ["input", "output", "cacheRead", "cacheWrite", "cost"] as const) {
		if (!finiteNonNeg(u[field])) return null;
	}
	const result = raw as CoreUsageLike;
	if (u.tps !== undefined && !(typeof u.tps === "number" && Number.isFinite(u.tps) && u.tps > 0)) return null;
	if (u.ctxTokens !== undefined && !finiteNonNeg(u.ctxTokens)) return null;
	if (u.ctxPercent !== undefined && !finiteNonNeg(u.ctxPercent)) return null;
	if (u.contextWindow !== undefined && !(typeof u.contextWindow === "number" && Number.isFinite(u.contextWindow) && u.contextWindow > 0)) {
		return null;
	}
	return result;
}

export interface CoreLoopLike {
	activeCount: number;
	pausedCount: number;
	nextFireAt: number | null;
}

const nonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

// Loop channel mirror of core's CoreSnapshot.loop (LOOP-BUS-01): absent on old cores,
// so anything malformed reads as null and the footer pill stays off.
export function readCoreLoop(store: Record<string, unknown> = globalThis as never): CoreLoopLike | null {
	const raw = (store[CORE_SNAPSHOT_KEY] as CoreSnapshotLike | undefined)?.loop;
	if (raw == null || typeof raw !== "object") return null;
	const loop = raw as Record<string, unknown>;
	if (!nonNegInt(loop.activeCount) || !nonNegInt(loop.pausedCount)) return null;
	if (loop.nextFireAt !== null && typeof loop.nextFireAt !== "number") return null;
	const nextFireAt = loop.nextFireAt === null ? null : (Number.isFinite(loop.nextFireAt) ? loop.nextFireAt : null);
	return { activeCount: loop.activeCount, pausedCount: loop.pausedCount, nextFireAt };
}

export interface CoreBusHandoff {

	busId: unknown;

	sameBusAsPresence: boolean;

	presenceMaxNotifyId: number;

	obsBaselineKeys: ReadonlySet<string>;
}

export interface CoreBusAdapter {

	onAttach?(snapshot: CoreSnapshotLike, handoff: CoreBusHandoff): void;

	onSnapshot?(snapshot: CoreSnapshotLike): void;

	onDetach?(): void;
}

export interface CoreBusClient {
	activate(): void;
	retry(): boolean;
	close(): void;
}

export interface CoreBusClientOptions {

	store?: Record<string, unknown>;
	adapters?: CoreBusAdapter[];
}

// Core limits we cannot reshape: the notification tail queue is capped at 20 with no
// acknowledgement — items pushed out before attach are gone; the observation channel
// keeps only the LATEST batch.
export function createCoreBusClient(options: CoreBusClientOptions = {}): CoreBusClient {
	const store = options.store ?? (globalThis as unknown as Record<string, unknown>);
	const adapters = [...(options.adapters ?? [])];

	const safe = (fn: () => void): void => {
		try {
			fn();
		} catch {
			/* contained per step */
		}
	};

	let generation = 0;
	let active = false;
	let unsubscribe: (() => void) | null = null;
	let attachedBusId: unknown = null;
	let presenceBusId: unknown;
	let presenceMaxNotifyId = 0;
	let obsBaselineKeys: ReadonlySet<string> = new Set();
	let presenceObject: Record<string, unknown> | null = null;

	const declarePresence = (): void => {

		// core negotiates on this capability shape: active + notificationsConsumer stop its direct forward and fallback display.
		presenceObject = { version: 1, active: true, notificationsConsumer: true };
		store[PRESENCE_KEY] = presenceObject;
	};

	const detach = (): void => {
		generation++;
		const stop = unsubscribe;
		unsubscribe = null;
		attachedBusId = null;
		if (stop) safe(stop);
		for (const adapter of adapters) safe(() => adapter.onDetach?.());
	};

	const client: CoreBusClient = {
		activate(): void {
			if (active) return;
			active = true;

			const snapshot = snapshotOf(store);
			presenceBusId = busIdentityOf(snapshot);
			presenceMaxNotifyId = maxNotificationIdOf(snapshot);
			obsBaselineKeys = new Set(obsSitesOf(snapshot).map(obsSiteKey));
			declarePresence();
			client.retry();
		},

		retry(): boolean {
			if (!active) return false;
			const snapshot = snapshotOf(store);
			const id = busIdentityOf(snapshot);
			if (id === null || !snapshot) return false;
			if (unsubscribe && id === attachedBusId) return true;
			if (unsubscribe) detach();
			const register = snapshot.onChange;
			if (typeof register !== "function") return false;
			const gen = ++generation;
			const listener = (): void => {

				if (gen !== generation || !active) return;
				const live = snapshotOf(store);
				if (!live || busIdentityOf(live) !== attachedBusId) {
					client.retry();
					return;
				}
				for (const adapter of adapters) safe(() => adapter.onSnapshot?.(live));
			};
			attachedBusId = id;

			try {
				unsubscribe = register(listener);
			} catch {
				unsubscribe = null;
				attachedBusId = null;
				generation++;
				return false;
			}

			// onChange does not replay the current state.
			const handoff: CoreBusHandoff = {
				busId: attachedBusId,
				sameBusAsPresence: presenceBusId !== undefined && presenceBusId !== null && id === presenceBusId,
				presenceMaxNotifyId,
				obsBaselineKeys,
			};
			for (const adapter of adapters) safe(() => adapter.onAttach?.(snapshot, handoff));
			return true;
		},

		close(): void {
			if (!active && !unsubscribe && !presenceObject) return;
			active = false;
			detach();
			if (presenceObject !== null && store[PRESENCE_KEY] === presenceObject) {
				delete store[PRESENCE_KEY];
			}
			presenceObject = null;
			presenceBusId = undefined;
			presenceMaxNotifyId = 0;
			obsBaselineKeys = new Set();
		},
	};
	return client;
}

export interface CoreFooterChannel {
	adapter: CoreBusAdapter;

	lines(): string[];
}

export function createFooterChannel(requestRender: () => void): CoreFooterChannel {
	let lines: string[] = [];
	const update = (raw: unknown): void => {
		const next = Array.isArray(raw)
			? raw.filter((line): line is string => typeof line === "string" && line.length > 0)
			: [];
		if (next.length === lines.length && next.every((line, i) => line === lines[i])) return;
		lines = next;
		safeRender();
	};
	const safeRender = (): void => {
		try {
			requestRender();
		} catch {
			/* render requests must never throw into the bus path */
		}
	};
	return {
		adapter: {
			onAttach(snapshot) {
				update(snapshot.display?.footer);
			},
			onSnapshot(snapshot) {
				update(snapshot.display?.footer);
			},
			onDetach() {
				if (lines.length > 0) {
					lines = [];
					safeRender();
				}
			},
		},
		lines: () => lines,
	};
}

type NotificationItem = { id: number; level: string; msg: string };

// core's queue has no ACK: a display attempt is final and failures are not replayed.
export function createNotificationAdapter(display: (msg: string, level: string) => void): CoreBusAdapter {
	let cursor = 0;
	const consume = (snapshot: CoreSnapshotLike | undefined): void => {
		const queue = snapshot?.notifications;
		if (!Array.isArray(queue)) return;
		for (const raw of queue) {
			if (raw == null || typeof raw !== "object") continue;
			const item = raw as Partial<NotificationItem>;
			if (typeof item.id !== "number" || !Number.isFinite(item.id)) continue;
			if (typeof item.msg !== "string" || typeof item.level !== "string") continue;
			if (item.id <= cursor) continue;
			cursor = item.id;
			try {
				display(item.msg, item.level);
			} catch {
			}
		}
	};
	return {
		onAttach(snapshot: CoreSnapshotLike, handoff: CoreBusHandoff) {
			cursor = handoff.sameBusAsPresence ? handoff.presenceMaxNotifyId : 0;
			consume(snapshot);
		},
		onSnapshot(snapshot) {
			consume(snapshot);
		},
		onDetach() {
			cursor = 0;
		},
	};
}
