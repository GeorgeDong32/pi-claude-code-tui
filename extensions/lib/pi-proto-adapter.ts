import type { ThemeFg } from "./cc-style.ts";
export type { ThemeFg } from "./cc-style.ts";

export interface PrototypeMethodAdapterOptions {

	proto: object;

	method: string;

	marker: string;

	hostMatches: (host: unknown) => boolean;

	body: (
		host: Record<string, unknown>,
		fg: ThemeFg,
		original: ((...args: unknown[]) => unknown) | undefined,
		args: readonly unknown[],
	) => void;
}

export class PrototypeMethodAdapter {
	private readonly options: PrototypeMethodAdapterOptions;
	private currentFg: (() => ThemeFg | null) | null = null;
	private wrapper: ((this: never, ...args: unknown[]) => void) | undefined;
	private original: ((...args: unknown[]) => unknown) | undefined;

	constructor(options: PrototypeMethodAdapterOptions) {
		this.options = options;
	}

	apply(getFg: () => ThemeFg | null): void {
		this.currentFg = getFg;
		const proto = this.options.proto as unknown as Record<string, unknown>;
		try {
			const incumbent = proto[this.options.marker];
			if (typeof incumbent === "function") {
				(incumbent as (getFg: () => ThemeFg | null) => void)(getFg);
				return;
			}
			if (incumbent !== undefined && incumbent !== false) return;
			const original = proto[this.options.method];
			this.original =
				typeof original === "function" ? (original as (...args: unknown[]) => unknown) : undefined;
			const adapter = this;
			const wrapper = function (this: unknown, ...args: unknown[]): void {
				const fg = (color: string, text: string): string => {
					const paint = adapter.currentFg !== null ? adapter.currentFg() : null;
					return paint !== null && paint !== undefined ? paint(color, text) : text;
				};
				try {
					if (!adapter.options.hostMatches(this)) throw new Error("host shape mismatch");
					adapter.options.body(this as Record<string, unknown>, fg, adapter.original, args);
				} catch {

					adapter.original?.apply(this, args);
				}
			} as (this: never, ...args: unknown[]) => void;
			this.wrapper = wrapper;
			proto[this.options.method] = wrapper;
			proto[this.options.marker] = (next: () => ThemeFg | null) => {
				adapter.currentFg = next;
			};
		} catch {

		}
	}

	restore(): void {
		try {
			const proto = this.options.proto as unknown as Record<string, unknown>;
			if (this.wrapper !== undefined && proto[this.options.method] === this.wrapper) {
				if (this.original !== undefined) proto[this.options.method] = this.original;
				else delete proto[this.options.method];
				delete proto[this.options.marker];
			}
		} catch {

		} finally {
			this.wrapper = undefined;
			this.original = undefined;
			this.currentFg = null;
		}
	}
}
