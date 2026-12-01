export type TakeoverSlot = "call" | "result";

export interface TakeoverInput {

	enabled: boolean;

	toolRowsEnabled: boolean;

	forced: boolean;

	isMcp: boolean;

	isBuiltin: boolean;

	hasOrig: boolean;
	toolName: string;
	slot: TakeoverSlot;
}

export type TakeoverDecision = "orig" | "cc";

// pi-subagents' `subagent` result is a live workflow card; force mode must not flatten it into a 3-row preview.
export const FORCE_RESULT_EXEMPT = new Set(["subagent"]);

// pi's builtin renderer table also has "powershell"; leaving it out keeps that tool on its stock renderer.
export const BUILTIN_SEVEN = new Set(["read", "bash", "grep", "find", "ls", "write", "edit"]);

export const isBuiltinToolName = (name: string): boolean => BUILTIN_SEVEN.has(name);

export const decideTakeover = (input: TakeoverInput): TakeoverDecision => {
	const { enabled, toolRowsEnabled, forced, isMcp, isBuiltin, hasOrig, toolName, slot } = input;
	if (!enabled || !toolRowsEnabled) return "orig";
	if (isMcp) return "cc";
	if (isBuiltin) return "cc";
	if (!hasOrig) return "cc";
	if (!forced) return "orig";
	if (slot === "result" && FORCE_RESULT_EXEMPT.has(toolName)) return "orig";
	return "cc";
};

export type ChannelPhase = "never-active" | "active" | "window" | "user-off";

export interface ResolverTakeoverInput {

	// never-active also covers print/RPC: pi's exportToHtml consumes tool renderers outside the TUI.
	phase: ChannelPhase;

	toolRowsEnabled: boolean;

	forced: boolean;

	isMcp: boolean;

	isBuiltin: boolean;

	hasOrigCall: boolean;

	hasOrigResult: boolean;
	toolName: string;
}

export interface ResolverTakeoverPlan {
	call: TakeoverDecision;
	result: TakeoverDecision;

	shell: "self" | "orig";
}

// pi resolves per ToolExecutionComponent construction, with no caching.
export const planResolverTakeover = (i: ResolverTakeoverInput): ResolverTakeoverPlan | undefined => {

	if (!i.toolRowsEnabled) return undefined;
	if (i.phase !== "active" && !(i.phase === "window" && i.forced)) return undefined;
	const call = decideTakeover({
		enabled: true,
		toolRowsEnabled: true,
		forced: i.forced,
		isMcp: i.isMcp,
		isBuiltin: i.isBuiltin,
		hasOrig: i.hasOrigCall,
		toolName: i.toolName,
		slot: "call",
	});
	const result = decideTakeover({
		enabled: true,
		toolRowsEnabled: true,
		forced: i.forced,
		isMcp: i.isMcp,
		isBuiltin: i.isBuiltin,
		hasOrig: i.hasOrigResult,
		toolName: i.toolName,
		slot: "result",
	});
	const shell: "self" | "orig" = call === "cc" || !i.isBuiltin ? "self" : "orig";
	return { call, result, shell };
};
