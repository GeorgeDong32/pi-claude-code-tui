import { renderDefaultStatusline } from "./statusline-renderer.ts";
import { createGitSegmentProvider, type GitSegmentProvider } from "./git-segment-provider.ts";
import type { StatuslineSource } from "./statusline.ts";

export interface InProcessStatuslineOptions {

	cwd?: string;

	home?: string;

	gitProvider?: GitSegmentProvider;
}

export class InProcessStatusline implements StatuslineSource {
	private lines: string[] = [];
	private lastInput = "";
	private lastWidth = 100;
	private onUpdate: (() => void) | null = null;
	private disposed = false;
	private readonly home: string | undefined;
	private readonly cwd: string;
	private readonly git: GitSegmentProvider;

	constructor(options: InProcessStatuslineOptions = {}) {
		this.cwd = options.cwd ?? process.cwd();
		this.home = options.home;
		this.git =
			options.gitProvider ??
			createGitSegmentProvider({
				onSegmentChange: () => {
					if (this.disposed) return;
					this.rerender();
					// pi-tui requestRender is idempotent and deferred: firing it inside a render path coalesces into the same frame.
					this.onUpdate?.();
				},
			});
	}

	request(input: string, width: number): void {
		if (this.disposed) return;
		this.lastInput = input;
		this.lastWidth = width;
		this.git.poke(this.cwd);
		this.rerender();

		this.onUpdate?.();
	}

	getRenderLines(): string[] {
		return this.lines;
	}

	hasPersistentError(): boolean {
		return false;
	}

	setOnUpdate(callback: (() => void) | null): void {
		this.onUpdate = callback;
	}

	dispose(): void {
		this.disposed = true;
		this.onUpdate = null;
		this.git.dispose();
	}

	private rerender(): void {
		if (this.disposed || this.lastInput === "") return;
		try {
			const line = renderDefaultStatusline(JSON.parse(this.lastInput), this.lastWidth, {
				cwd: this.cwd,
				home: this.home,
				git: this.git.segment(this.cwd),
			});
			this.lines = [line];
		} catch {
		}
	}
}
