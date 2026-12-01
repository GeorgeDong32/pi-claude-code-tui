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
const SNAPSHOT_KEY = "__piClaudeCodeCore";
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
	const snap = globalStore[SNAPSHOT_KEY] as SnapshotLike | undefined;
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

// With notificationsConsumer set, core stops its direct ctx.ui.notify forward (older cores keep the forward).
export function publishCcTuiCapability(globalStore: Record<string, unknown> = globalThis as never): void {

	globalStore.__piCcTui = { version: 1, active: true, notificationsConsumer: true };
	globalStore.__ccTuiActive = true;
}

import type { CoreBusAdapter, CoreBusHandoff, CoreSnapshotLike } from "./core-bus.ts";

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
