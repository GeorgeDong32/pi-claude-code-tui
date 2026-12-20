import { appendFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type DiagLevel = "warn" | "error";
export type DiagSink = (level: DiagLevel, message: string) => void;

export const DIAG_MAX_BYTES = 2 * 1024 * 1024;

let testSink: DiagSink | null = null;

export const defaultDiagLogPath = (): string =>
	join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "logs", "pi-claude-code-tui.log");

export function setDiagSinkForTest(sink: DiagSink | null): void {
	testSink = sink;
}

const oneLine = (message: string): string => message.replace(/\r\n|\r|\n/g, "\\n");

export function writeDiagToFile(logPath: string, level: DiagLevel, message: string, maxBytes = DIAG_MAX_BYTES): void {
	// pi runs extension code where nothing catches, and a log nobody reads is not worth a crash:
	// every step here may fail silently. It may not fall back to stdio — pi parks the terminal
	// cursor inside the editor between frames, so a line on stderr prints into the input box.
	try {
		const line = `${new Date().toISOString()} [pid=${process.pid}] [${level}] ${oneLine(message)}\n`;
		try {
			if (statSync(logPath).size >= maxBytes) {
				try {
					renameSync(logPath, `${logPath}.1`);
				} catch {
					// Windows may refuse to replace the previous rotation while something holds it: drop it and try once more.
					unlinkSync(`${logPath}.1`);
					renameSync(logPath, `${logPath}.1`);
				}
			}
		} catch {
		}
		try {
			appendFileSync(logPath, line, "utf8");
		} catch (error) {
			if ((error as { code?: unknown } | null)?.code !== "ENOENT") return;
			mkdirSync(dirname(logPath), { recursive: true });
			appendFileSync(logPath, line, "utf8");
		}
	} catch {
	}
}

const emit = (level: DiagLevel, message: string): void => {
	if (testSink === null) {
		writeDiagToFile(defaultDiagLogPath(), level, message);
		return;
	}
	try {
		testSink(level, message);
	} catch {
	}
};

export const diag = {
	warn: (message: string): void => emit("warn", message),
	error: (message: string): void => emit("error", message),
};
