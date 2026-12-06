import { MouseRegion } from "@earendil-works/pi-tui";
import { AssistantMessageComponent } from "@earendil-works/pi-coding-agent";
import { ccResult, createWidthCache, gutterWrapRows, type CCTheme } from "./cc-rows.ts";
import { stripAnsi } from "./claude-tui-editor.ts";
import { PrototypeMethodAdapter, type ThemeFg } from "./pi-proto-adapter.ts";
import { BOLD, BOLD_OFF, GUTTER } from "./cc-style.ts";

export type TerminalKind = "error" | "aborted" | "length";

// pi's native plain text for a terminal row — the identification oracle.
export function nativeTerminalText(kind: TerminalKind, errorMessage: string | undefined): string {
	if (kind === "length") return "Response was truncated before completion.";
	if (kind === "aborted") {
		return errorMessage && errorMessage !== "Request was aborted" ? errorMessage : "Operation aborted";
	}
	return `Error: ${errorMessage || "Unknown error"}`;
}

const stripErrorPrefix = (s: string): string => s.replace(/^(?:API\s+)?Error(?::\s*|\s*$)/i, "");

export function ccTerminalText(kind: TerminalKind, errorMessage: string | undefined): string {
	if (kind === "length") return "Response was truncated before completion.";
	if (kind === "aborted") {
		const native = nativeTerminalText("aborted", errorMessage);
		return native === "Operation aborted"
			? "Interrupted · What should Pi do instead?"
			: `Interrupted · ${native}`;
	}
	const body = stripErrorPrefix(errorMessage ?? "");
	return `API Error: ${body || "Unknown error"}`;
}

export const classifyTerminal = (
	stopReason: unknown,
	hasToolCalls: unknown,
): TerminalKind | null => {
	if (stopReason === "length") return "length";
	if (hasToolCalls === true) return null;
	if (stopReason === "aborted") return "aborted";
	if (stopReason === "error") return "error";
	return null;
};


// pi-tui Spacer duck type; instanceof is unsafe across jiti module instances.
const isSpacerLike = (child: unknown): boolean => {
	const c = child as { lines?: unknown; render?: unknown; text?: unknown } | undefined;
	return c !== undefined
		&& typeof c.lines === "number"
		&& typeof c.render === "function"
		&& c.text === undefined;
};

export function ccTerminalRows(
	theme: CCTheme,
	kind: TerminalKind,
	errorMessage: string | undefined,
	width: number,
	expanded: boolean,
): string[] {
	const text = ccTerminalText(kind, errorMessage);
	if (kind === "error") {
		const comp = ccResult(theme, "api-error", { content: [{ type: "text", text }] }, { expanded }, true);
		return comp.render(width);
	}
	const color = kind === "aborted" ? "dim" : "error";
	return gutterWrapRows([theme.fg(color, text)], width, theme.fg("dim", GUTTER));
}

interface AssistantProtoLike {
	contentContainer?: {
		children?: Array<{ text?: unknown } | undefined>;
		removeChild?: (child: unknown) => void;
		addChild?: (child: unknown) => void;
	};
	lastMessage?: { stopReason?: string; errorMessage?: string } | undefined;
	hasToolCalls?: boolean;
	__ccApiErrorExpanded?: boolean;
	__ccApiErrorRowSetExpanded?: boolean;
}

const asHost = (host: unknown): AssistantProtoLike => host as AssistantProtoLike;

const ensureInstanceSetExpanded = (host: AssistantProtoLike): void => {
	try {
		const existing = (host as { setExpanded?: unknown }).setExpanded as
			| ((v: boolean) => void)
			| undefined;
		if (typeof existing === "function") return;
		const proto = Object.getPrototypeOf(host) as { setExpanded?: unknown } | null;
		if (proto && typeof proto.setExpanded === "function") return;
		const fn = (v: boolean): void => {
			try {
				if (host.__ccApiErrorExpanded === v) return;
				host.__ccApiErrorExpanded = v;
				const msg = host.lastMessage;
				if (msg) (host as unknown as { updateContent(m: unknown): void }).updateContent(msg);
			} catch {
			}
		};
		fn.__ccApiError = true;
		(host as unknown as { setExpanded?: unknown }).setExpanded = fn;
		host.__ccApiErrorRowSetExpanded = true;
	} catch {
	}
};

const adapter = new PrototypeMethodAdapter({
	proto: AssistantMessageComponent.prototype,
	method: "updateContent",
	marker: "__ccApiErrorRow",
	hostMatches: (host): boolean => {
		const c = asHost(host).contentContainer;
		return (
			c !== undefined
			&& Array.isArray(c.children)
			&& typeof c.removeChild === "function"
			&& typeof c.addChild === "function"
		);
	},
	body: (host, fg, original, args) => {
		original?.apply(host, [...args]);
		const msg = args[0] as { stopReason?: string; errorMessage?: string } | undefined;
		// hasToolCalls is read after the original ran: pi's updateContent sets it during replay.
		const kind = classifyTerminal(msg?.stopReason, asHost(host).hasToolCalls);
		if (kind === null) return;
		const container = asHost(host).contentContainer!;
		const children = container.children!;
		const last = children[children.length - 1];
		const expected = nativeTerminalText(kind, msg?.errorMessage);
		if (typeof last?.text !== "string") return;
		if (stripAnsi(last.text as string) !== stripAnsi(expected)) return;

		const theme: CCTheme = {
			fg: (c, s) => fg(c, s),
			bold: (s) => `${BOLD}${s}${BOLD_OFF}`,
		};
		const expanded = asHost(host).__ccApiErrorExpanded === true;
		const cache = createWidthCache();
		const row = {
			invalidate() {
				cache.clear();
			},
			render(width: number): string[] {
				try {
					return cache.serve(width, (w) => ccTerminalRows(theme, kind, msg?.errorMessage, w, expanded));
				} catch {
					return [];
				}
			},
		};
		let component: unknown = row;
		if (kind === "error") {
			component = new MouseRegion(row, (event) => {
				if (event.type !== "click" || event.button !== "left") return undefined;
				try {
					asHost(host).__ccApiErrorExpanded = !asHost(host).__ccApiErrorExpanded;
					const m = asHost(host).lastMessage;
					if (m) (host as unknown as { updateContent(m: unknown): void }).updateContent(m);
				} catch {
				}
				return { handled: true };
			});
		}
		try {
			container.removeChild!(last);

			// pi nests Spacer(1) before its native terminal text; CC's rows carry no top margin, so the dead separators are dropped.
			while (children.length > 0 && isSpacerLike(children[children.length - 1])) {
				container.removeChild!(children[children.length - 1]);
			}
			container.addChild!(component);
		} catch {
		}
		if (kind === "error") ensureInstanceSetExpanded(asHost(host));
	},
});

export function patchApiErrorRow(getFg: () => ThemeFg | null): void {
	adapter.apply(getFg);
}

export function restoreApiErrorRow(): void {
	adapter.restore();
}
