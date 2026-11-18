// Reading volatile host state from pi (thinking/effort level) must never
// throw — render callbacks run on stacks pi cannot catch, and a throw
// kills the whole TUI.

export type EffortSource = { getThinkingLevel?: () => string | undefined };

/** Read the thinking/effort level; undefined when the host lacks the API,
 * hides it, or throws (older hosts, non-TUI modes). Never throws. */
export const readEffortLevel = (pi: EffortSource): string | undefined => {
	try {
		return pi.getThinkingLevel?.();
	} catch {
		return undefined;
	}
};
