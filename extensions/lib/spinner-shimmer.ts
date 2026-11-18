// CC Spinner.tsx `computeShimmerSegments`: before/shimmer/after split with a
// narrow band sweeping the verb; the native interval is 120ms.

/** Light band width in columns (CC: shimmerStart = index-1 .. index+1). */
export const SHIMMER_BAND = 2;
/** Lead-in columns before column 0 (band fades in from offscreen). */
export const SHIMMER_LEAD_IN = 2;
/** Trail columns after the last column (band fades out offscreen). */
export const SHIMMER_TRAIL_OUT = 4;
/** Shared spinner tick (ms): drives BOTH the blossom frame advance and the
 * shimmer band step — single source so they can never drift apart. */
export const SPINNER_TICK_MS = 200;

export interface ShimmerSegments {
	before: string;
	shimmer: string;
	after: string;
}

/** Split `text` (ASCII-safe spinner verbs + "…") into three segments around
 * the light band at `glimmerIndex` (start column, may be negative). */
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

/** Band position for an elapsed run: advances one column per
 * SPINNER_TICK_MS, wraps after width + lead-in + trail-out. */
export function glimmerIndexAt(elapsedMs: number, width: number): number {
	const cycle = width + SHIMMER_LEAD_IN + SHIMMER_TRAIL_OUT;
	const step = Math.floor(Math.max(0, elapsedMs) / SPINNER_TICK_MS) % cycle;
	return step - SHIMMER_LEAD_IN;
}
