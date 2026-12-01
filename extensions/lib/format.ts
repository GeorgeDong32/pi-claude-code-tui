export function formatCwd(cwd: string, home = process.env.HOME): string {
	return home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;
}

export function formatDuration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	return `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function formatTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1_000_000).toFixed(1)}M`;
}

// Mirrors CC's formatFileSize (no space, trailing ".0" dropped); pi's own formatSize is a different shape.
export function formatCcFileSize(bytes: number): string {
	const kb = bytes / 1024;
	if (kb < 1) return `${bytes} bytes`;
	const fixed = (v: number, unit: string): string => `${v.toFixed(1).replace(/\.0$/, "")}${unit}`;
	if (kb < 1024) return fixed(kb, "KB");
	const mb = kb / 1024;
	if (mb < 1024) return fixed(mb, "MB");
	return fixed(mb / 1024, "GB");
}

export function formatCost(cost: number): string {
	return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toFixed(4)}`;
}

export function buildCompletionLine(verb: string, elapsedMs: number, endTs: number): string {
	const end = new Date(endTs);
	const hh = String(end.getHours()).padStart(2, "0");
	const mm = String(end.getMinutes()).padStart(2, "0");
	return `✻ ${verb} for ${formatDuration(elapsedMs)} · ${hh}:${mm}`;
}

export function formatModelLabel(model: { provider?: string; id?: string } | null | undefined): string {
	if (!model?.id) return "Default model";
	return model.provider ? `${model.provider}/${model.id}` : model.id;
}

// CC has four effort glyphs; pi's seven thinking levels collapse onto the nearest rung.
export function effortBadgeSymbol(level: string): string {
	switch (level) {
		case "minimal":
		case "low":
			return "○";
		case "medium":
			return "◐";
		case "max":
			return "◉";
		default:
			return "●";
	}
}
