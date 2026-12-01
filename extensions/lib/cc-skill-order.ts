import { UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Spacer } from "@earendil-works/pi-tui";
import { PrototypeMethodAdapter } from "./pi-proto-adapter.ts";

// Duck-typed: jiti's moduleCache:false can hand over a second module instance, so instanceof fails.
interface SkillInvocationNode {
	skillBlock: { name: string; userMessage?: string };
	setExpanded?: unknown;

	__ccSkillOrderApplied?: boolean;
}

interface UserMessageNode {
	text: string;
	rebuild(): void;
}

export function isSkillInvocationNode(node: unknown): node is SkillInvocationNode {
	if (node === null || typeof node !== "object") return false;
	const block = (node as { skillBlock?: unknown }).skillBlock;
	return (
		typeof block === "object"
		&& block !== null
		&& typeof (block as { name?: unknown }).name === "string"
		&& typeof (node as { setExpanded?: unknown }).setExpanded === "function"
	);
}

export function isUserMessageNode(node: unknown): node is UserMessageNode {
	if (node === null || typeof node !== "object") return false;
	return (
		typeof (node as { text?: unknown }).text === "string"
		&& typeof (node as { rebuild?: unknown }).rebuild === "function"
	);
}

export type UserBubbleFactory = (text: string) => UserMessageNode | null;

interface SkillOrderDeps {
	makeUserBubble?: UserBubbleFactory;
}

// pi renders an expanded skill as [skill row, args-only user bubble]; with no args there is no bubble, so one is synthesized.
function rewriteSkillSlice(slice: unknown[], deps: SkillOrderDeps): unknown[] | null {
	const n = slice.length;

	if (n >= 3) {
		const user = slice[n - 1];
		const skill = slice[n - 3];
		if (isUserMessageNode(user) && isSkillInvocationNode(skill)) {
			const userMessage = skill.skillBlock.userMessage;
			if (typeof userMessage === "string" && userMessage.length > 0 && user.text === userMessage) {
				const previous = user.text;
				user.text = `/skill:${skill.skillBlock.name} ${user.text}`;
				try {
					user.rebuild();
				} catch {
					user.text = previous;
				}
				skill.__ccSkillOrderApplied = true;
				return [...slice.slice(0, n - 3), user, slice[n - 2], skill];
			}
		}
	}

	if (n >= 1) {
		const skill = slice[n - 1];
		if (
			isSkillInvocationNode(skill)
			&& !skill.__ccSkillOrderApplied
			&& (skill.skillBlock.userMessage ?? "") === ""
		) {
			const bubble = deps.makeUserBubble?.(`/skill:${skill.skillBlock.name}`) ?? null;
			if (bubble === null) return null;
			skill.__ccSkillOrderApplied = true;
			return [...slice.slice(0, n - 1), bubble, new Spacer(1), skill];
		}
	}
	return null;
}

export function reorderAppendedSkillBlock(
	children: unknown[],
	before: number,
	deps: SkillOrderDeps = {},
): boolean {
	try {
		const after = children.length;
		if (after <= before) return false;
		const slice = children.slice(before, after);
		const rewritten = rewriteSkillSlice(slice, deps);
		if (rewritten === null) return false;
		children.splice(before, after - before, ...rewritten);
		return true;
	} catch {
		return false;
	}
}

export interface SkillOrderPatch {
	apply(): void;
	restore(): void;
}

export function createSkillOrderPatch(proto: object): SkillOrderPatch {
	const adapter = new PrototypeMethodAdapter({
		proto,
		method: "addMessageToChat",
		marker: "__ccSkillOrder",
		hostMatches: (host): boolean =>
			Array.isArray((host as { chatContainer?: { children?: unknown } }).chatContainer?.children),
		body: (host, _fg, original, args) => {
			const children = (host as { chatContainer: { children: unknown[] } }).chatContainer.children;
			const before = children.length;
			try {
				original?.apply(host, [...args]);
			} catch {

				return;
			}

			reorderAppendedSkillBlock(children, before, {
				makeUserBubble: (text) => {
					const host_ = host as {
						getMarkdownThemeWithSettings?: () => unknown;
						outputPad?: unknown;
						getMarkdownTransformers?: () => unknown;
					};
					try {
						return new UserMessageComponent(
							text,
							host_.getMarkdownThemeWithSettings?.() as ConstructorParameters<
								typeof UserMessageComponent
							>[1],
							typeof host_.outputPad === "number" ? host_.outputPad : 1,
							(host_.getMarkdownTransformers?.() ?? []) as ConstructorParameters<
								typeof UserMessageComponent
							>[3],
						) as unknown as UserMessageNode;
					} catch {
						return null;
					}
				},
			});
		},
	});
	return {
		apply(): void {
			adapter.apply(() => null);
		},
		restore(): void {
			adapter.restore();
		},
	};
}
