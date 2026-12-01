import { spawn } from "node:child_process";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { UsageSnapshot } from "./status-snapshot.ts";

export interface StatuslineModelInfo {
	displayName: string;
	id: string;
	provider?: string;
}

export interface StatuslineExtras {
	cwd?: string;
	effort?: string;

	usedPercent?: number;
}

// Field names mirror what the CC reference script reads; extra keys are ignored via jq's `//` fallbacks.
export function buildStatuslineJson(
	snapshot: UsageSnapshot,
	model: StatuslineModelInfo,
	contextWindow: number,
	extras: StatuslineExtras = {},
): string {
	const cwd = extras.cwd ?? process.cwd();

	const usedPct = extras.usedPercent ?? (contextWindow > 0 ? Math.min(100, Math.round((snapshot.used / contextWindow) * 100)) : 0);
	return JSON.stringify({
		model: {
			display_name: model.displayName,
			id: model.id,
		},
		workspace: {
			current_dir: cwd,
			project_dir: cwd,
		},
		context_window: {
			context_window_size: contextWindow,
			current_usage: {
				input_tokens: snapshot.lastInput,
				output_tokens: snapshot.lastOutput,
			},
			total_input_tokens: snapshot.totalInput,
			total_output_tokens: snapshot.totalOutput,
			used_percentage: usedPct,
			remaining_percentage: 100 - usedPct,
		},
		pi: {
			cost_usd: snapshot.cost,
			effort: extras.effort ?? "",
			provider: model.provider ?? "",
		},
	});
}

export function appendBadge(line: string, badge: string, width: number): string | null {
	if (!badge || width <= 0) return null;
	const lineW = visibleWidth(line);
	const badgeW = visibleWidth(badge);
	if (lineW + 2 + badgeW > width) return null;
	const pad = " ".repeat(width - lineW - badgeW);
	return `${line}${pad}${badge}`;
}

export interface FooterComposeInput {

	statuslineOn: boolean;

	badgeOn: boolean;

	lines: string[];

	badgeText: string;

	badgePaint: (s: string) => string;

	hints: string;

	coreFooter?: readonly string[];
	width: number;
}

export function composeFooterLines(input: FooterComposeInput): string[] {
	const out: string[] = [];
	if (input.statuslineOn && input.lines.length > 0) {
		const first = input.lines[0]!;
		let line0 = first;
		if (input.badgeOn && input.badgeText) {
			line0 = appendBadge(first, input.badgePaint(input.badgeText), input.width) ?? first;
		}
		out.push(line0, ...input.lines.slice(1));
	}
	if (input.coreFooter && input.coreFooter.length > 0) {
		for (const line of input.coreFooter) out.push(truncateToWidth(line, input.width, "…"));
	}
	if (input.hints !== "") out.push(input.hints);
	return out.length > 0 ? out : [""];
}

export interface ChildLike {
	stdout: { on(event: "data", listener: (chunk: string | Buffer) => void): void } | null;
	stdin: { write(data: string): void; end(data?: string): void } | null;
	on(event: "exit", listener: (code: number | null, signal: string | null) => void): void;
	on(event: "error", listener: (err: Error) => void): void;
	kill(signal?: string): void;
}

export type SpawnFn = (
	command: string,
	args: string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv },
) => ChildLike;

const realSpawn: SpawnFn = (command, args, options) =>
	spawn(command, args, { ...options, stdio: ["pipe", "pipe", "ignore"] }) as unknown as ChildLike;

export interface RunnerTimerHandle {
	unref?(): void;
}

export interface RunnerScheduler {
	setTimeout(fn: () => void, ms: number): RunnerTimerHandle;
	clearTimeout(handle: RunnerTimerHandle | null): void;
}

const realScheduler: RunnerScheduler = {
	setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as RunnerTimerHandle,
	clearTimeout: (handle) => {
		if (handle) clearTimeout(handle as NodeJS.Timeout);
	},
};

export interface StatuslineRunnerOptions {

	command: string;

	debounceMs?: number;

	timeoutMs?: number;

	maxLines?: number;

	maxOutputBytes?: number;
	spawnFn?: SpawnFn;
	scheduler?: RunnerScheduler;
}

const DEFAULTS = { debounceMs: 250, timeoutMs: 2000, maxLines: 4, maxOutputBytes: 64 * 1024 };

export function splitStatuslineOutput(out: string, maxLines: number): string[] {
	const lines = out.replace(/\r\n/g, "\n").split("\n");
	while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
	return lines.slice(0, maxLines);
}

interface RunHandle {
	child: ChildLike;

	settled: boolean;

	termSent: boolean;

	timeout: RunnerTimerHandle | null;

	escalation: RunnerTimerHandle | null;
}

export interface StatuslineSource {

	request(input: string, width: number): void;

	getRenderLines(): string[];

	hasPersistentError(): boolean;

	setOnUpdate(callback: (() => void) | null): void;

	dispose(): void;
}

// Protocol: a CC-shaped JSON document on stdin; the script's stdout lines render verbatim, ANSI included.
export class StatuslineRunner {
	private readonly command: string;
	private readonly debounceMs: number;
	private readonly timeoutMs: number;
	private readonly maxLines: number;
	private readonly maxOutputBytes: number;
	private readonly spawnFn: SpawnFn;
	private readonly scheduler: RunnerScheduler;

	private onUpdate: (() => void) | null = null;
	private lines: string[] = [];
	private errorLine: string | null = null;
	private consecutiveFailures = 0;
	private timer: RunnerTimerHandle | null = null;
	private run: RunHandle | null = null;
	private pendingAfterInFlight = false;
	private lastInput = "";
	private lastWidth = 0;

	private activeInput = "";
	private activeWidth = 0;

	private servedInput = "";
	private servedWidth = 0;
	private disposed = false;

	constructor(options: StatuslineRunnerOptions) {
		this.command = options.command;
		this.debounceMs = options.debounceMs ?? DEFAULTS.debounceMs;
		this.timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
		this.maxLines = options.maxLines ?? DEFAULTS.maxLines;
		this.maxOutputBytes = options.maxOutputBytes ?? DEFAULTS.maxOutputBytes;
		this.spawnFn = options.spawnFn ?? realSpawn;
		this.scheduler = options.scheduler ?? realScheduler;
	}

	setOnUpdate(callback: (() => void) | null): void {
		this.onUpdate = callback;
	}

	request(input: string, width: number): void {
		if (this.disposed) return;
		this.lastInput = input;
		this.lastWidth = width;
		if (this.run) {
			this.pendingAfterInFlight = true;
			return;
		}
		if (input === this.servedInput && width === this.servedWidth && this.timer === null) return;
		if (this.timer) this.scheduler.clearTimeout(this.timer);
		this.timer = this.schedule(() => {
			this.timer = null;
			this.launch();
		}, this.debounceMs);
	}

	getRenderLines(): string[] {
		return this.errorLine ? [this.errorLine] : this.lines;
	}

	hasPersistentError(): boolean {
		return this.errorLine !== null;
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.timer) {
			this.scheduler.clearTimeout(this.timer);
			this.timer = null;
		}
		this.pendingAfterInFlight = false;
		this.onUpdate = null;
		const run = this.run;
		this.run = null;
		if (!run || run.settled) return;
		if (run.escalation) return;
		if (!run.termSent) {
			run.termSent = true;
			try {
				run.child.kill();
			} catch {
				// kill() throwing must never escape dispose; the escalation
				// below is still scheduled — do not treat the child as reaped.
			}
		}
		run.escalation = this.schedule(() => {
			run.escalation = null;
			try {
				run.child.kill("SIGKILL");
			} catch {
				// already gone
			}
		}, 750);
	}

	private schedule(fn: () => void, ms: number): RunnerTimerHandle {
		const handle = this.scheduler.setTimeout(fn, ms);
		handle.unref?.();
		return handle;
	}

	private launch(): void {
		if (this.disposed) return;
		this.activeInput = this.lastInput;
		this.activeWidth = this.lastWidth;
		let child: ChildLike;
		try {
			child = this.spawnFn("bash", ["-c", this.command], {
				cwd: process.cwd(),
				env: { ...process.env, OVERRIDE_TERM_WIDTH: String(this.lastWidth) },
			});
		} catch (err) {
			this.settle(`spawn: ${(err as Error).message}`);
			return;
		}
		const run: RunHandle = { child, settled: false, termSent: false, timeout: null, escalation: null };
		this.run = run;

		// Decode once at settle: streamed chunks can split a UTF-8 sequence.
		const chunks: Buffer[] = [];
		let bytes = 0;
		let timedOut = false;
		const clearRunTimers = (): void => {
			if (run.timeout) {
				this.scheduler.clearTimeout(run.timeout);
				run.timeout = null;
			}
			if (run.escalation) {
				this.scheduler.clearTimeout(run.escalation);
				run.escalation = null;
			}
		};
		const finish = (reason: string) => {

			clearRunTimers();
			if (run.settled) return;
			run.settled = true;
			if (this.run === run) this.run = null;
			this.settle(timedOut ? "timeout" : reason, Buffer.concat(chunks).toString("utf8"));
		};

		run.timeout = this.schedule(() => {
			timedOut = true;
			run.timeout = null;

			// Schedule the escalation before SIGTERM: a synchronously exiting child must already find its deadline.
			run.escalation = this.schedule(() => {
				run.escalation = null;
				if (run.settled) return;
				try {
					child.kill("SIGKILL");
				} catch {
					// already gone
				}
			}, 750);
			if (!run.termSent) {
				run.termSent = true;
				try {
					child.kill();
				} catch {
					// already gone — exit/error settles the run
				}
			}
		}, this.timeoutMs);

		child.stdout?.on("data", (chunk) => {
			if (this.disposed || run.settled) return;
			const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			bytes += buf.length;
			if (bytes > this.maxOutputBytes) return;
			chunks.push(buf);
		});
		child.on("exit", (code) => {
			finish(code === 0 ? "ok" : `exit ${code ?? "?"}`);
		});
		child.on("error", (err) => {

			// A Node 'error' event is not an exit: the process may never have spawned (ENOENT) or may still be alive.
			const settledBefore = run.settled;
			finish(`error: ${err.message}`);
			if (settledBefore) return;
			if (!run.termSent) {
				run.termSent = true;
				try {
					child.kill();
				} catch {
					// already gone
				}
			}
			if (run.escalation === null) {
				run.escalation = this.schedule(() => {
					run.escalation = null;
					try {
						child.kill("SIGKILL");
					} catch {
						// already gone
					}
				}, 750);
			}
		});

		try {
			child.stdin?.write(this.activeInput);
			child.stdin?.end();
		} catch {
			// EPIPE racing a fast-exiting script — the exit event still settles
		}
	}

	private settle(reason: string, out = ""): void {
		if (this.disposed) return;

		this.servedInput = this.activeInput;
		this.servedWidth = this.activeWidth;

		if (reason === "ok") {
			this.consecutiveFailures = 0;
			this.errorLine = null;
			this.lines = splitStatuslineOutput(out, this.maxLines);
		} else {
			this.consecutiveFailures++;
			if (this.consecutiveFailures >= 3) {
				this.errorLine = `<statusline> cmd failed (${reason}) — /claude-statusline off`;
			}
		}
		this.onUpdate?.();

		if (this.pendingAfterInFlight) {
			this.pendingAfterInFlight = false;

			this.request(this.lastInput, this.lastWidth);
		}
	}
}
