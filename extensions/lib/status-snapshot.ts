export interface UsageSnapshot {
	used: number;
	cost: number;

	lastInput: number;
	lastOutput: number;

	totalInput: number;
	totalOutput: number;
}

export interface BranchEntryLike {
	type?: string;
	customType?: string;
	message?: {
		role?: string;
		content?: unknown;
		usage?: {
			input?: number;
			output?: number;
			cacheRead?: number;
			cacheWrite?: number;
			cost?: { total?: number };
		};
	};
}

export class UsageTracker {
	private snapshot: UsageSnapshot = { used: 0, cost: 0, lastInput: 0, lastOutput: 0, totalInput: 0, totalOutput: 0 };

	observe(branch: BranchEntryLike[]): UsageSnapshot {
		let used = 0;
		let cost = 0;
		let lastInput = 0;
		let lastOutput = 0;
		let totalInput = 0;
		let totalOutput = 0;
		for (const entry of branch) {
			if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
			const usage = entry.message.usage;
			if (!usage) continue;
			used = (usage.input || 0) + (usage.output || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
			lastInput = usage.input || 0;
			lastOutput = usage.output || 0;
			totalInput += usage.input || 0;
			totalOutput += usage.output || 0;
			cost += usage.cost?.total || 0;
		}
		this.snapshot = { used, cost, lastInput, lastOutput, totalInput, totalOutput };
		return this.snapshot;
	}

	get(): UsageSnapshot {
		return this.snapshot;
	}
}

// pi event ordering (agent-session.js): message_end reaches extensions BEFORE sessionManager.appendMessage persists the message, so a branch scan there lags one assistant message; agent_settled fires after the final append. session_tree / session_compact invalidate the snapshot.
export const USAGE_OBSERVATION_POINTS = [
	"message_end", // tool-turn timeliness (lags one message by design)
	"agent_settled", // post-append: guarantees the final value
	"session_start", // branch (re)load
	"session_tree", // branch switch / resume
	"session_compact", // compaction rewrote the branch
] as const;

export type UsageObservationPoint = (typeof USAGE_OBSERVATION_POINTS)[number];
