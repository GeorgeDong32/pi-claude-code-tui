import { obsSiteKey, obsSitesOf, type CoreBusAdapter, type CoreBusHandoff, type CoreSnapshotLike } from "./core-bus.ts";

export interface ObsSavingsSite {
	readonly tool: string;
	readonly id: string;
	readonly avoidedTokens: number;

	// Absent on old cores.
	readonly toolCallId?: string;
}

const PACKED_ENTRY_TYPE = "cc-tui/observation-packed";

export interface ObsAdapter {
	adapter: CoreBusAdapter;

	resetSeenFromBranch(branch: readonly unknown[]): void;
}

export function createObsAdapter(onSites: (sites: ObsSavingsSite[]) => void): ObsAdapter {

	let seen = new Set<string>();

	// The core bus re-delivers the latest observation.sites batch on unrelated publishes, so the dedupe baseline is captured at presence.
	const deliverNew = (sites: readonly ObsSavingsSite[]): void => {
		if (sites.length === 0) return;
		const fresh = sites.filter((site) => !seen.has(obsSiteKey(site)));
		if (fresh.length === 0) return;
		for (const site of fresh) seen.add(obsSiteKey(site));
		try {
			onSites(fresh);
		} catch {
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
			}
		},
	};
}
