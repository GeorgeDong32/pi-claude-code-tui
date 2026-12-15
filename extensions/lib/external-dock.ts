import type { StatusTheme } from "./cc-status-line.ts";

/**
 * Another extension drawing this session's status and footer rows, the way the subagent mirror does.
 * pi loads every extension as its own module instance (jiti `moduleCache: false`), so globalThis is the only object they share.
 */
export interface ExternalDock {
	/** The only thing the session checks: a dock of another version is ignored. */
	readonly version: 1;
	/** What `clearExternalDock` compares, so a later publisher keeps the slot. */
	readonly instance: object;
	renderStatus?(width: number, theme: StatusTheme, host: ExternalDockHost): string[];
	renderFooter?(width: number, theme: StatusTheme, host: ExternalDockHost): string[];
}

export interface ExternalDockHost {
	requestRender(): void;
}

/** What the session needs from a dock: the rows it can ask it for. */
export interface ExternalDockRenderers {
	renderStatus?: ExternalDock["renderStatus"];
	renderFooter?: ExternalDock["renderFooter"];
}

type DockStore = Record<PropertyKey, unknown>;

export const EXTERNAL_DOCK_KEY = Symbol.for("pi-cc-tui.external-dock.v1");

/** The renderers of the published dock when it speaks version 1; anything else under the key is as good as none. */
export const readExternalDock = (store: DockStore = globalThis as DockStore): ExternalDockRenderers | undefined => {
	const published = store[EXTERNAL_DOCK_KEY] as Partial<ExternalDock> | undefined;
	if (published?.version !== 1) return undefined;
	return {
		renderStatus: typeof published.renderStatus === "function" ? published.renderStatus : undefined,
		renderFooter: typeof published.renderFooter === "function" ? published.renderFooter : undefined,
	};
};

export const publishExternalDock = (dock: ExternalDock, store: DockStore = globalThis as DockStore): void => {
	store[EXTERNAL_DOCK_KEY] = dock;
};

/** Withdraws the dock `instance` published — `undefined` for a publisher that named no instance — only while it is still the published one: a later publisher keeps the slot. */
export const clearExternalDock = (instance: object | undefined, store: DockStore = globalThis as DockStore): void => {
	const published = store[EXTERNAL_DOCK_KEY] as Partial<ExternalDock> | undefined;
	if (published?.instance === instance) delete store[EXTERNAL_DOCK_KEY];
};
