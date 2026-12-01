export interface TimerLike {
	// opaque handle — the entry injects setInterval/clearInterval
}

export interface RunStateDeps {

	now(): number;
	setTick(fn: () => void, ms: number): TimerLike;
	clearTick(handle: TimerLike): void;

	tickMs: number;

	requestRender(): void;

	isEnabled(): boolean;

	pickRunVerb(): string;

	pickCompletionVerb(): string;

	completionLine(verb: string, elapsedMs: number, endTs: number): string;
}

export interface RunView {
	running: boolean;
	compacting: boolean;
	spinnerIdx: number;
	runStart: number;
	verb: string;
	lastWorkedLine: string;
}

export class RunStateMachine {
	private readonly d: RunStateDeps;
	private tickTimer: TimerLike | null = null;
	private running_ = false;
	private compacting_ = false;
	private spinnerIdx_ = 0;
	private runStart_ = 0;
	private verb_: string;
	private lastWorkedLine_ = "";

	constructor(deps: RunStateDeps) {
		this.d = deps;
		this.verb_ = deps.pickRunVerb();
	}

	view(): RunView {
		return {
			running: this.running_,
			compacting: this.compacting_,
			spinnerIdx: this.spinnerIdx_,
			runStart: this.runStart_,
			verb: this.verb_,
			lastWorkedLine: this.lastWorkedLine_,
		};
	}

	startRun(): void {
		this.lastWorkedLine_ = "";
		this.running_ = true;
		this.runStart_ = this.d.now();
		this.verb_ = this.d.pickRunVerb();
		this.stopTick();
		this.startTick();
	}

	endRun(): void {
		this.stopTick();
		this.running_ = false;
		if (!this.d.isEnabled() || this.runStart_ === 0) return;
		const endTs = this.d.now();
		const elapsed = endTs - this.runStart_;
		this.runStart_ = 0;
		if (elapsed >= 1000) {
			this.lastWorkedLine_ = this.d.completionLine(this.d.pickCompletionVerb(), elapsed, endTs);
			this.d.requestRender();
		}
	}

	startCompaction(): void {
		this.compacting_ = true;
		if (!this.tickTimer) this.startTick();
	}

	stopCompaction(): void {
		this.compacting_ = false;
		if (!this.running_) this.stopTick();
		this.d.requestRender();
	}

	halt(): void {
		this.stopTick();
		this.running_ = false;
	}

	rerollVerb(): string {
		this.verb_ = this.d.pickRunVerb();
		return this.verb_;
	}

	private startTick(): void {
		this.tickTimer = this.d.setTick(() => {
			try {
				this.spinnerIdx_++;
				this.d.requestRender();
			} catch {

				this.stopTick();
			}
		}, this.d.tickMs);
	}

	private stopTick(): void {
		if (this.tickTimer) {
			this.d.clearTick(this.tickTimer);
			this.tickTimer = null;
		}
	}
}
