// The core's observation pack publishes one `observation.sites` array per
// request on the capability bus; the channel PERSISTS the latest batch in
// the snapshot between publishes (unrelated publishes re-deliver it), and
// the dedupe baseline is captured at presence declaration (activate).

import { obsSiteKey, obsSitesOf, type CoreBusAdapter, type CoreBusHandoff, type CoreSnapshotLike } from "./core-bus.ts";

export interface ObsSavingsSite {
	readonly tool: string;
	readonly id: string;
	readonly avoidedTokens: number;
	/** The transcript toolResult this site packed (OBS-09-SITES v2; absent on old cores). */
	readonly toolCallId?: string;
}

const SNAPSHOT_KEY = "__piClaudeCodeCore";
const PACKED_ENTRY_TYPE = "cc-tui/observation-packed";

export function readObsSites(globalStore: Record<string, unknown> = globalThis as never): ObsSavingsSite[] {
	return obsSitesOf(globalStore[SNAPSHOT_KEY] as CoreSnapshotLike | undefined);
}

export interface ObsAdapter {
	adapter: CoreBusAdapter;
	/**
	 * Rebuild the seen-key set from a session branch's persisted packed
	 * entries (reload/resume) so already-shown sites are not re-delivered.
	 * Event-path only — never called from render.
	 */
	resetSeenFromBranch(branch: readonly unknown[]): void;
}

export function createObsAdapter(onSites: (sites: ObsSavingsSite[]) => void): ObsAdapter {
	let seen = new Set<string>();

	const deliverNew = (sites: readonly ObsSavingsSite[]): void => {
		if (sites.length === 0) return;
		const fresh = sites.filter((site) => !seen.has(obsSiteKey(site)));
		if (fresh.length === 0) return;
		// Mark attempted before the callback: a throwing display drops this
		// batch instead of replaying it on every publish.
		for (const site of fresh) seen.add(obsSiteKey(site));
		try {
			onSites(fresh);
		} catch {
			// drop this batch — display must never break the subscription
		}
	};

	return {
		adapter: {
			onAttach(snapshot: CoreSnapshotLike, handoff: CoreBusHandoff) {
				seen = new Set([...seen, ...handoff.obsBaselineKeys]);
				deliverNew(obsSitesOf(snapshot));
			},
			onSnapshot(snapshot) {
				deliverNew(obsSitesOf(snapshot));
			},
			onDetach() {
				seen = new Set();
			},
		},
		resetSeenFromBranch(branch: readonly unknown[]): void {
			try {
				for (const entry of branch) {
					if (entry == null || typeof entry !== "object") continue;
					const typed = entry as { customType?: unknown; data?: unknown };
					if (typed.customType !== PACKED_ENTRY_TYPE) continue;
					const sites = (typed.data as { sites?: unknown } | null | undefined)?.sites;
					if (!Array.isArray(sites)) continue;
					for (const site of obsSitesOf({ observation: { sites } })) seen.add(obsSiteKey(site));
				}
			} catch {
				// branch scan is best-effort resume hygiene
			}
		},
	};
}
