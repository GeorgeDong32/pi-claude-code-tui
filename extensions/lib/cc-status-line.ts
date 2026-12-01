import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatCost, formatTokens } from "./format.ts";

export interface StatusRightInput {
	model: string;

	effort?: string;
	used: number;
	contextWindow: number;
	cost: number;

	pct?: number | null;
	muted: (s: string) => string;
	dim: (s: string) => string;
	sep: string;
}

export const buildStatusRightGroup = (i: StatusRightInput): string => {
	const modelLabel = i.effort ? `${i.model}·${i.effort}` : i.model;
	const rightParts = [i.muted(modelLabel)];
	const pct = typeof i.pct === "number" ? i.pct : i.contextWindow > 0 && i.used > 0 ? Math.min(100, Math.round((i.used / i.contextWindow) * 100)) : null;
	if (pct !== null && (i.contextWindow > 0 && i.used > 0)) {
		rightParts.push(
			`${i.dim("Ctx ")}${i.muted(`${pct}%`)}${i.dim(`(${formatTokens(i.used)}/${formatTokens(i.contextWindow)})`)}`,
		);
	} else if (pct !== null) {
		rightParts.push(`${i.dim("Ctx ")}${i.muted(`${pct}%`)}`);
	}
	if (i.cost > 0) {
		rightParts.push(i.muted(formatCost(i.cost)));
	}
	return rightParts.join(i.sep);
};

export const statusRowLayout = (left: string, right: string, width: number): string[] => {
	const leftW = visibleWidth(left);
	if (right === "") return [truncateToWidth(left, width)];
	const rightW = visibleWidth(right);
	if (leftW + rightW + 2 <= width) {
		const pad = " ".repeat(Math.max(2, width - leftW - rightW));
		return [truncateToWidth(`${left}${pad}${right}`, width)];
	}
	return [truncateToWidth(`${left}  ${right}`, width)];
};

export const pinnedRightLayout = (left: string, right: string, width: number): string => {
	const rightW = visibleWidth(right);
	if (right === "") return truncateToWidth(left, width);
	if (width < rightW) return truncateToWidth(right, width);
	const leftBudget = width - rightW - 2;
	const leftOut = leftBudget > 0 ? truncateToWidth(left, leftBudget, "…") : "";
	const pad = leftOut === "" ? "" : " ".repeat(width - visibleWidth(leftOut) - rightW);
	return truncateToWidth(`${leftOut}${pad}${right}`, width);
};

export interface PmModeMetaLike {
	icon: string;
	label: string;
}

export const permissionModeLabel = (
	mode: string | undefined,
	meta: Readonly<Record<string, PmModeMetaLike>> | undefined,
	paintFor: (mode: string) => (s: string) => string,
	gray: (s: string) => string,
): string => {
	if (!mode) return "";
	const paint = paintFor(mode);
	const m = meta?.[mode];
	const icon = m?.icon ?? "●";
	const label = m ? `${m.label.toLowerCase()} mode` : `${mode} mode`;
	return `${paint(`${icon} ${label} on`)}${gray(" (shift+tab to cycle)")}`;
};

const MONEY_SEGMENT = /^\$\d+(?:\.\d+)?$/;

const CTX_SEGMENT = /^\d+(?:\.\d+)?% ctx$/;

export const stripDuplicateStats = (pmStats: string): string =>
	pmStats
		.split(" · ")
		.filter((segment) => segment.length > 0 && !MONEY_SEGMENT.test(segment) && !CTX_SEGMENT.test(segment))
		.join(" · ");
