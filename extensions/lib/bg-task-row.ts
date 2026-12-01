import { truncateToWidth } from "@earendil-works/pi-tui";

import { ccCall, type CCTheme } from "./cc-rows.ts";
import { GUTTER } from "./cc-style.ts";

export interface BgTaskEventData {
	id: string;
	command: string;

	description?: string;
	state: string;
	exitCode?: number;
	runtimeMs: number;
}

function formatRuntime(ms: number): string {
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

function oneLine(command: string): string {
	const line = command.replace(/\s*\n\s*/g, " ⏎ ");
	return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}

function wording(data: BgTaskEventData): string {
	if (data.state === "killed") return "stopped";
	if (data.state === "exited")
		return data.exitCode === 0 ? "completed in background" : `failed in background (exit ${data.exitCode})`;
	return "ended in background";
}

export const bgTaskRows = (theme: CCTheme, data: BgTaskEventData, width: number): string[] => {
	const status = data.state === "exited" ? (data.exitCode === 0 ? "success" : "error") : "running";
	const now = status === "running" ? 0 : undefined;

	// CC shows only the description for labelled tasks and the command for label-less ones.
	const args = data.description === undefined || data.description === "" ? oneLine(data.command) : data.description;
	const call = ccCall(theme, "Background Task", args, status, now).render(width)[0] ?? "";
	const tail = args === oneLine(data.command) ? "" : ` · ${oneLine(data.command)}`;
	const detail = `${theme.fg("dim", GUTTER)}${theme.fg("toolOutput", `${wording(data)} · ran ${formatRuntime(data.runtimeMs)}${tail}`)}`;
	return [truncateToWidth(call, width, "…"), truncateToWidth(detail, width, "…")];
};
