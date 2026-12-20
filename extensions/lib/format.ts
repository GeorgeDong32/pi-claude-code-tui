import { homedir } from "node:os";

const WINDOWS_PATH = /^[A-Za-z]:[\\/]/;

// Windows sets no HOME, and Git Bash exports a POSIX one (`/c/Users/x`) that never prefixes a
// Windows cwd: the OS's home directory stands in for both.
function homeFor(cwd: string, home: string | undefined, osHome: string): string {
	if (home && (!WINDOWS_PATH.test(cwd) || WINDOWS_PATH.test(home))) return home;
	return osHome;
}

export function formatCwd(cwd: string, home: string | undefined = process.env.HOME, osHome = homedir()): string {
	const base = homeFor(cwd, home, osHome);
	// A root keeps its separator; any other trailing one would not be followed by one in the cwd.
	const root = base === "/" || /^[A-Za-z]:[\\/]$/.test(base);
	const trimmed = /[\\/]$/.test(base) && !root ? base.replace(/[\\/]+$/, "") : base;
	if (!trimmed) return cwd;
	const windows = WINDOWS_PATH.test(cwd);
	// Either separator stands for the other on Windows; the replaced characters keep their count, so the slice is still the cwd's.
	const target = windows ? cwd.toLowerCase().replaceAll("\\", "/") : cwd;
	const prefix = windows ? trimmed.toLowerCase().replaceAll("\\", "/") : trimmed;
	if (!target.startsWith(prefix)) return cwd;
	if (target.length === prefix.length) return "~";
	return /[\\/]/.test(cwd[prefix.length] ?? "") ? `~${cwd.slice(prefix.length)}` : cwd;
}

export function formatDuration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s}s`;
	return `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function formatCcTokens(n: number): string {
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

export function formatCcCost(cost: number): string {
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

// Four token/cost compaction rules, each pinned to a different external contract —
// deliberately not merged: CC's UI numbers, the statusline bash script's jq numbers
// (byte parity), and two decimal-k variants (packed-event rows stop at k; fleet rows go to M).
export function formatStatuslineTokens(n: number): string {
	if (n >= 1_000_000) {
		return `${Math.round((n / 1_000_000) * 10) / 10}M`;
	}
	if (n >= 1000) {
		return `${Math.round(n / 1000)}k`;
	}
	return `${n}`;
}

export function formatStatuslineCost(usd: number): string {
	if (usd >= 0.01) {
		return `$${Math.round(usd * 100) / 100}`;
	}
	return `$${usd}`;
}

export function formatPackedTokens(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
}

export function formatFleetTokenCount(value: number): string {
	return value >= 1_000_000
		? `${(value / 1_000_000).toFixed(1)}M`
		: value >= 1_000
			? `${(value / 1_000).toFixed(1)}k`
			: `${Math.max(0, Math.round(value))}`;
}
