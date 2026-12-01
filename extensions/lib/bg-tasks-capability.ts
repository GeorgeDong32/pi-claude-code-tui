export interface BgShellRegistryLike {
	tasks?: Map<string, { state?: string }>;
}

const REGISTRY_KEY = Symbol.for("cc-core.bg-shell.registry");

// core bg-shell publishes its live task registry on a Symbol.for global that survives /reload; a missing core must not break the footer.
export function runningBgShells(): number {
	const holder = (globalThis as unknown as Record<symbol, unknown>)[REGISTRY_KEY] as
		| BgShellRegistryLike
		| undefined;
	if (holder === undefined || typeof holder !== "object") return 0;
	const tasks = holder.tasks;
	if (!(tasks instanceof Map)) return 0;
	let running = 0;
	for (const task of tasks.values()) if (task !== null && typeof task === "object" && task.state === "running")
		running++;
	return running;
}

// CC pillLabel parity: "1 shell" / "N shells", nothing at 0.
export function bgShellPillText(count: number): string {
	if (count <= 0) return "";
	return count === 1 ? "1 shell" : `${count} shells`;
}
