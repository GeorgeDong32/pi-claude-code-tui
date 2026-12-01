import { CompactionSummaryMessageComponent } from "@earendil-works/pi-coding-agent";
import { keyText } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { PrototypeMethodAdapter } from "./pi-proto-adapter.ts";

export type ThemeFg = (color: string, text: string) => string;

interface CompactionProto {
	message: { summary: string; tokensBefore: number };
	expanded: boolean;
	paddingX: number;
	paddingY: number;
	setBgFn(bgFn: ((text: string) => string) | undefined): void;
	clear(): void;
	addChild(component: unknown): void;
	updateDisplay(): void;
	__ccRowsPatched?: boolean;
}

const compactionRowAdapter = new PrototypeMethodAdapter({
	proto: CompactionSummaryMessageComponent.prototype,
	method: "updateDisplay",
	marker: "__ccRowsPatched",
	hostMatches: (host): boolean =>
		typeof (host as CompactionProto)?.setBgFn === "function"
		&& typeof (host as CompactionProto)?.clear === "function"
		&& typeof (host as CompactionProto)?.addChild === "function"
		&& typeof (host as { message?: { tokensBefore?: unknown } })?.message?.tokensBefore === "number",
	body: (host, fg) => {
		const self = host as unknown as CompactionProto;
		self.setBgFn(undefined);
		self.paddingX = 0;
		self.paddingY = 0;
		self.clear();
		const tokens = self.message.tokensBefore.toLocaleString("en-US");
		const expandHint = keyText("app.tools.expand") || "ctrl+o";
		if (!self.expanded) {
			self.addChild(new Text(
				`${fg("dim", "\u23fa")} ${fg("toolOutput", `Context compacted from ${tokens} tokens`)} ${fg("dim", `(${expandHint} to expand)`)}`,
				0,
				0,
			));
			return;
		}
		self.addChild(new Text(
			`${fg("dim", "\u23fa")} ${fg("toolOutput", `Context compacted ${tokens} tokens`)}`,
			0,
			0,
		));
		for (const line of self.message.summary.split("\n")) {
			self.addChild(new Text(`${fg("dim", "  \u23bf  ")}${fg("toolOutput", line)}`, 0, 0));
		}
	},
});

export function patchCompactionRow(getFg: () => ThemeFg | null): void {
	compactionRowAdapter.apply(getFg);
}

export function restoreCompactionRow(): void {
	compactionRowAdapter.restore();
}

// The indicator class is not exported and a deep-path import would patch a second, unused jiti instance, so the live instance is located in the TUI tree; pi clears it itself when compaction ends.
export function silenceNativeCompactionIndicator(root: unknown): boolean {
	const stack: unknown[] = [root];
	while (stack.length > 0) {
		const node = stack.pop() as
			| { constructor?: { name?: string }; children?: unknown[]; render?: (width: number) => string[] }
			| null
			| undefined;
		if (!node || typeof node !== "object") continue;
		if (node.constructor?.name === "CompactionStatusIndicator" && typeof node.render === "function") {
			node.render = () => [];
			return true;
		}
		if (Array.isArray(node.children)) stack.push(...node.children);
	}
	return false;
}
