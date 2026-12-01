export const SHIMMER_BAND = 2;

export const SHIMMER_LEAD_IN = 2;

export const SHIMMER_TRAIL_OUT = 4;

export const SPINNER_TICK_MS = 200;

export interface ShimmerSegments {
	before: string;
	shimmer: string;
	after: string;
}

export function shimmerSegments(text: string, glimmerIndex: number): ShimmerSegments {
	const width = text.length;
	const start = Math.max(0, glimmerIndex - 1);
	const end = Math.min(width, glimmerIndex - 1 + SHIMMER_BAND + 1);
	if (start >= width || end <= 0) return { before: text, shimmer: "", after: "" };
	return {
		before: text.slice(0, start),
		shimmer: text.slice(start, end),
		after: text.slice(end),
	};
}

export function glimmerIndexAt(elapsedMs: number, width: number): number {
	const cycle = width + SHIMMER_LEAD_IN + SHIMMER_TRAIL_OUT;
	const step = Math.floor(Math.max(0, elapsedMs) / SPINNER_TICK_MS) % cycle;
	return step - SHIMMER_LEAD_IN;
}
