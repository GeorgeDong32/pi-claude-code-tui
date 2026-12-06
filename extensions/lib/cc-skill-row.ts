import { SkillInvocationMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { createWidthCache, gutterWrapRows } from "./cc-rows.ts";
import { PrototypeMethodAdapter } from "./pi-proto-adapter.ts";

export type { ThemeFg } from "./cc-style.ts";
import { BOLD, BOLD_OFF, expandKeyHint, GUTTER, RESET, CC_WHITE as WHITE, type ThemeFg } from "./cc-style.ts";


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
		const expandHint = expandKeyHint();
		const row = {
			invalidate() {},
			render(width: number): string[] {
				if (!expanded) {
					const hint = ` ${fg("dim", `(${expandHint} to expand)`)}`;
					const avail = Math.max(1, width - visibleWidth(head) - 1 - visibleWidth(hint));
					return [truncateToWidth(`${head}${truncateToWidth(name, avail, "…")})${hint}`, width, "…")];
				}
				return [truncateToWidth(`${head}${name})${RESET}`, width, "…")];
			},
		};
		const content = new Container();
		content.addChild(row);
		if (expanded) {
			const bodyCache = createWidthCache();
			content.addChild({
				invalidate() {
					bodyCache.clear();
				},
				// The split lines live only while a width is rendered: skillBlock.content is pi's own copy.
				render(width: number): string[] {
					return bodyCache.serve(width, (w) =>
						gutterWrapRows((self.skillBlock?.content ?? "").replace(/\n+$/, "").split("\n").map((l) => fg("toolOutput", l)), w, fg("dim", GUTTER)).map((row) => truncateToWidth(row, w, "…")));
				},
			});
		}
		self.addChild(new MouseRegion(content, (event) => {
			if (event.type !== "click" || event.button !== "left") return undefined;
			self.setExpanded(!self.expanded);
			return { handled: true };
		}));
	},
});

// CC renders a skill use as the plain ⏺ Skill(name) row; expansion stays native (the ctrl+o walk calls setExpanded).
export function patchSkillRow(getFg: () => ThemeFg | null): void {
	skillRowAdapter.apply(getFg);
}

export function restoreSkillRow(): void {
	skillRowAdapter.restore();
}
