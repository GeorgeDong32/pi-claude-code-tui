// CC SkillTool UI renders a skill use as the plain tool row "⏺ Skill(name)";
// this patch reshapes pi's [skill] box into that family. Expansion stays
// native — the global ctrl+o walk calls setExpanded(bool) untouched.
import { keyText, SkillInvocationMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { createWidthCache, gutterWrapRows } from "./cc-rows.ts";
import { PrototypeMethodAdapter } from "./pi-proto-adapter.ts";

export type ThemeFg = (color: string, text: string) => string;

const WHITE = "\x1b[38;2;255;255;255m";
const BOLD = "\x1b[1m";
const BOLD_OFF = "\x1b[22m";
const RESET = "\x1b[39m";
const GUTTER = "  ⎿  ";

interface SkillInvocationProto {
	skillBlock: { name: string; location: string; content: string; userMessage?: string };
	expanded: boolean;
	paddingX: number;
	paddingY: number;
	setBgFn(bgFn: ((text: string) => string) | undefined): void;
	clear(): void;
	addChild(component: unknown): void;
	updateDisplay(): void;
	setExpanded(expanded: boolean): void;
	__ccSkillRowPatched?: boolean;
}

/** Centralized lifecycle (spec 8.3): same rules as the compaction row. */
const skillRowAdapter = new PrototypeMethodAdapter({
	proto: SkillInvocationMessageComponent.prototype,
	method: "updateDisplay",
	marker: "__ccSkillRowPatched",
	hostMatches: (host): boolean =>
		typeof (host as SkillInvocationProto)?.setBgFn === "function"
		&& typeof (host as SkillInvocationProto)?.clear === "function"
		&& typeof (host as SkillInvocationProto)?.addChild === "function"
		&& typeof (host as SkillInvocationProto)?.setExpanded === "function",
	body: (host, fg) => {
		const self = host as unknown as SkillInvocationProto;
		self.setBgFn(undefined);
		self.paddingX = 0;
		self.paddingY = 0;
		self.clear();
		const name = self.skillBlock?.name ?? "";
		const expanded = !!self.expanded;
		const head = `${fg("success", "⏺")} ${WHITE}${BOLD}Skill${BOLD_OFF}(`;
		const expandHint = keyText("app.tools.expand") || "ctrl+o";
		const row = {
			invalidate() {},
			render(width: number): string[] {
				if (!expanded) {
					const hint = ` ${fg("dim", `(${expandHint} to expand)`)}`;
					const avail = Math.max(1, width - visibleWidth(head) - 1 - visibleWidth(hint));
					return [`${head}${truncateToWidth(name, avail, "…")})${hint}`];
				}
				return [`${head}${name})${RESET}`];
			},
		};
		const content = new Container();
		content.addChild(row);
		if (expanded) {
			const lines = (self.skillBlock?.content ?? "").replace(/\n+$/, "").split("\n");
			const bodyCache = createWidthCache();
			content.addChild({
				invalidate() {
					bodyCache.clear();
				},
				render(width: number): string[] {
					return bodyCache.serve(width, (w) =>
						gutterWrapRows(lines.map((l) => fg("toolOutput", l)), w, fg("dim", GUTTER)));
				},
			});
		}
		// Native structure: the content is added ONCE, wrapped in the region.
		self.addChild(new MouseRegion(content, (event) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			self.setExpanded(!self.expanded);
			return { handled: true };
		}));
	},
});

/** Apply (first call) or refresh the getter (re-enable / reload). */
export function patchSkillRow(getFg: () => ThemeFg | null): void {
	skillRowAdapter.apply(getFg);
}

/** Withdraw — only while our wrapper is still the installed method. */
export function restoreSkillRow(): void {
	skillRowAdapter.restore();
}
