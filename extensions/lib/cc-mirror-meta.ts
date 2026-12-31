export const MIRROR_ITEM_META = Symbol.for("cc-tui.mirror.itemMeta");

export interface MirrorToolMeta {
	kind: "tool";
	toolCallId: string;
	toolName: string;
	args: unknown;
	isPartial: boolean;
	isError: boolean;
	result: { content: unknown; isError: boolean } | undefined;
	hasImage: boolean;
	expanded: boolean;
}

export interface MirrorThinkingMeta {
	kind: "thinking";
	expanded: boolean;
}

export type MirrorItemMeta = MirrorToolMeta | MirrorThinkingMeta;

/** Attaches the read-only reader the compact projection duck-types on a mirror renderer component. */
export const attachMirrorMeta = <T extends object>(component: T, read: () => MirrorItemMeta | undefined): T => {
	Object.defineProperty(component, MIRROR_ITEM_META, { value: read, configurable: true, enumerable: false });
	return component;
};

export const readMirrorMeta = (component: unknown): MirrorItemMeta | undefined => {
	try {
		const reader = (component as Record<PropertyKey, unknown> | null | undefined)?.[MIRROR_ITEM_META];
		if (typeof reader !== "function") return undefined;
		return (reader as () => MirrorItemMeta | undefined)();
	} catch {
		return undefined;
	}
};
