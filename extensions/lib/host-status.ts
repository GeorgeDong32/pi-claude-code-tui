export type EffortSource = { getThinkingLevel?: () => string | undefined };

// undefined when the host lacks the API, hides it, or throws (older hosts, non-TUI modes).
export const readEffortLevel = (pi: EffortSource): string | undefined => {
	try {
		return pi.getThinkingLevel?.();
	} catch {
		return undefined;
	}
};
