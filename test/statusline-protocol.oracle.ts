/*
This oracle owns the statusline protocol: the JSON the package hands a statusline script and the
runner that feeds it, built the way the session builds it, from a command, a cwd and a shellPath. It owns
`extensions/lib/statusline.ts#buildStatuslineJson` and
`extensions/lib/statusline.ts#StatuslineRunner.constructor` — with the constructor, the defaults it
falls back to, the real scheduler and the real spawn.

Laws:
- statusline-json: For every usage snapshot, model, context window and extras, the input handed to
  the script is a JSON document with exactly `model.display_name`, `model.id`;
  `workspace.current_dir` and `workspace.project_dir`, both the cwd (the process cwd when none is
  given); `context_window.context_window_size`, `current_usage.input_tokens` and
  `current_usage.output_tokens`, `total_input_tokens`, `total_output_tokens`;
  `used_percentage`, the given percentage when there is one, else `min(100, round(used / window))`
  when the window is positive, else 0; `remaining_percentage`, its complement to 100; and
  `pi.cost_usd`, `pi.effort` ("" when none) and `pi.provider` ("" when none).
- runner-defaults: For every request to a runner built from a command and a cwd, the script runs
  once, 250 ms after the request, under the shell pi resolves for its own shell tool (the
  session's `shellPath`, else the platform's bash) with `-c`, in that cwd with the JSON on stdin;
  a Windows bash takes the command from `PI_BASH_COMMAND` as pi's runner hands it one, the WSL
  launcher takes it by argument (stdin is the script's input), and a shell that cannot be resolved
  fails the run like a spawn error, starting nothing;
  `OVERRIDE_TERM_WIDTH` set to the row width and stderr dropped; its stdout, cut to four lines and
  64 KiB, becomes the lines; a script still running 2 s after launch is stopped and the lines stay
  as they were; a request that repeats what is already displayed withdraws a respawn scheduled
  for another input.
- runner-timers: For every runner the session builds, a pending request never keeps the process
  alive, and a withdrawn respawn never runs: the timers it asks for are unref'd and cleared for real.
Authority: README › Status line (the field table; "Commands have a two-second timeout and output is
limited to four lines"); docs/ARCHITECTURE.md §5 (bash -c, stdin, OVERRIDE_TERM_WIDTH, debounce,
timeout and output cap; "数值以 statusline.ts 与其测试为准"); test/statusline.test.ts
(`runner: spawns in the cwd it was built for …`, `runner: spawns bash -c with JSON on stdin and
OVERRIDE_TERM_WIDTH`, the unref'd-timer clock); AGENTS.md › 代码约定 › 7.

```ts
JSON.parse(buildStatuslineJson({ used: 46_000, … }, { displayName: "m", id: "p/m" }, 200_000)) // → used_percentage 23, remaining_percentage 77
JSON.parse(buildStatuslineJson({ used: 46_000, … }, model, 0)) // → used_percentage 0, remaining_percentage 100, never NaN
runner.request(input, 100) // → 250 ms later: bash -c <command>, cwd as built, env OVERRIDE_TERM_WIDTH="100", stdin = input
```

The JSON histories vary the snapshot's counts over zero, small and large values and fractions,
the model over a present and an absent provider, the context window over zero and three sizes,
and the extras over an absent and a present cwd, effort and percentage; the percentage may exceed
100.

The runner histories pick a script and how the driver plays it: a script the driver voices through
a fake child (echoing its stdin; six lines; three lines of 30 kB; one that never ends) or a real
`bash -c` run (`pwd`, `$OVERRIDE_TERM_WIDTH` and `cat`; a script that floods stderr and prints one
line), a row width, a cwd of the runner's own or the process's, and whether the request is repeated
after a different one was queued. The driver hands the runner a scheduler it runs itself, so the
delays asked for are observed, never waited for; a real script's exit is waited for. It observes
the lines after the update, the delays, the clears, the spawn arguments and whether every timer was
unref'd. The timer law builds a runner with a pending request and counts the ref'd timers it adds
(a ref'd timer is an active resource, an unref'd one is not), then one that withdraws a queued
respawn and gives it time to run.

Limits: the real scheduler unrefs the handle it returns and `schedule()` unrefs every handle again;
the lint requires the first and test/statusline.test.ts the second, so a mutant that removes
either alone changes nothing a history can see, and the timer law judges only the pair.
The error line after three failures and the in-flight merging are
`test/statusline.test.ts`'s, not this oracle's. With the driven scheduler, withdrawing a timer is
seen as a clear; that the real `clearTimeout` cancels a real timer is seen in the timer law, where
the withdrawn respawn is given 40 ms to fire in. Chunk boundaries of a real pipe are the OS's: the output cap is judged on a fake child
whose chunks the driver sizes.
*/

import { differs, oracleProperty, pass, violation, type FixedHistory, type GeneratedHistories, type Observation } from "@tanstack/oracles";
import { mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { getShellConfig, SHELL_COMMAND_ENV_VAR, type ShellConfig } from "@earendil-works/pi-coding-agent";
import { buildStatuslineJson, StatuslineRunner, type RunnerScheduler, type SpawnFn } from "../extensions/lib/statusline.ts";

const value = (obs: ReadonlyArray<Observation>, checkpoint: string): unknown => obs.find((o) => o.checkpoint === checkpoint)?.value;
const replace = (obs: ReadonlyArray<Observation>, checkpoint: string, value_: unknown): ReadonlyArray<Observation> => obs.map((o) => (o.checkpoint === checkpoint ? { checkpoint, value: value_ } : o));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// statusline-json ----------------------------------------------------------------------------------

interface JsonHistory {
	used: number;
	cost: number;
	lastInput: number;
	lastOutput: number;
	totalInput: number;
	totalOutput: number;
	provider: "none" | "given";
	window: number;
	cwd: "none" | "given";
	effort: "none" | "given";
	percent: "none" | "given";
	percentValue: number;
}

interface JsonPlan {
	h: JsonHistory;
	snapshot: Parameters<typeof buildStatuslineJson>[0];
	model: Parameters<typeof buildStatuslineJson>[1];
	window: number;
	extras: Parameters<typeof buildStatuslineJson>[3];
	states: string[];
}

interface JsonExpected {
	document: Record<string, unknown>;
}

const counts: fc.Arbitrary<number> = fc.oneof(fc.constantFrom(0, 1, 999, 1000, 46_000, 999_999, 1_000_000, 2_500_000), fc.double({ min: 0, max: 2_500_000, noNaN: true }));
const money: fc.Arbitrary<number> = fc.oneof(fc.constantFrom(0, 0.004, 0.02, 1.5), fc.double({ min: 0, max: 3, noNaN: true }));
const sizes: fc.Arbitrary<number> = fc.constantFrom(0, 1000, 200_000, 1_000_000);

const jsonArbitrary: fc.Arbitrary<JsonHistory> = fc.record({
	used: counts,
	cost: money,
	lastInput: counts,
	lastOutput: counts,
	totalInput: counts,
	totalOutput: counts,
	provider: fc.constantFrom<JsonHistory["provider"]>("none", "given"),
	window: sizes,
	cwd: fc.constantFrom<JsonHistory["cwd"]>("none", "given"),
	effort: fc.constantFrom<JsonHistory["effort"]>("none", "given"),
	percent: fc.constantFrom<JsonHistory["percent"]>("none", "given"),
	percentValue: fc.integer({ min: 0, max: 140 }),
});

const jsonBase: JsonHistory = { used: 46_000, cost: 0.042, lastInput: 1200, lastOutput: 300, totalInput: 9000, totalOutput: 2100, provider: "none", window: 200_000, cwd: "none", effort: "none", percent: "none", percentValue: 23 };
const GIVEN_CWD = "/tmp/cc-tui-statusline-cwd";

const jsonResolve = (h: JsonHistory): JsonPlan => {
	const states: string[] = [];
	if (h.window === 0) states.push("zero-window");
	if (h.percent === "given") states.push("given-percentage");
	else if (h.window > 0 && h.used > h.window) states.push("clamped-percentage");
	else if (h.window > 0 && h.used > 0) states.push("computed-percentage");
	if (h.provider === "given") states.push("provider");
	if (h.cwd === "given") states.push("cwd");
	if (h.effort === "given") states.push("effort");
	return {
		h,
		snapshot: { used: h.used, cost: h.cost, lastInput: h.lastInput, lastOutput: h.lastOutput, totalInput: h.totalInput, totalOutput: h.totalOutput },
		model: { displayName: "model", id: "provider/model", ...(h.provider === "given" ? { provider: "provider" } : {}) },
		window: h.window,
		extras: { ...(h.cwd === "given" ? { cwd: GIVEN_CWD } : {}), ...(h.effort === "given" ? { effort: "high" } : {}), ...(h.percent === "given" ? { usedPercent: h.percentValue } : {}) },
		states,
	};
};

const jsonModel = (plan: JsonPlan): JsonExpected => {
	const { h, snapshot } = plan;
	const usedPct = h.percent === "given" ? h.percentValue : plan.window > 0 ? Math.min(100, Math.round((snapshot.used / plan.window) * 100)) : 0;
	const cwd = h.cwd === "given" ? GIVEN_CWD : process.cwd();
	return {
		document: {
			model: { display_name: plan.model.displayName, id: plan.model.id },
			workspace: { current_dir: cwd, project_dir: cwd },
			context_window: {
				context_window_size: plan.window,
				current_usage: { input_tokens: snapshot.lastInput, output_tokens: snapshot.lastOutput },
				total_input_tokens: snapshot.totalInput,
				total_output_tokens: snapshot.totalOutput,
				used_percentage: usedPct,
				remaining_percentage: 100 - usedPct,
			},
			pi: { cost_usd: snapshot.cost, effort: h.effort === "given" ? "high" : "", provider: h.provider === "given" ? "provider" : "" },
		},
	};
};

const jsonDriver = (plan: JsonPlan, observe: (checkpoint: string, value: unknown) => void): void => {
	for (const s of plan.states) observe("reach", s);
	const text = buildStatuslineJson(plan.snapshot, plan.model, plan.window, plan.extras);
	let document: unknown;
	try {
		document = JSON.parse(text);
	} catch {
		document = { notJson: text };
	}
	observe("document", document);
};

const jsonHistories: GeneratedHistories<JsonHistory> = {
	arbitrary: jsonArbitrary,
	runs: 100,
	fixedSeeds: [2],
	states: ["zero-window", "given-percentage", "clamped-percentage", "computed-percentage", "provider", "cwd", "effort"],
	constructed: [
		{ name: "a computed percentage", enters: ["computed-percentage"], build: (): JsonHistory => jsonBase },
		{ name: "a zero window", enters: ["zero-window"], build: (): JsonHistory => ({ ...jsonBase, window: 0 }) },
		{ name: "the percentage given", enters: ["given-percentage"], build: (): JsonHistory => ({ ...jsonBase, percent: "given" }) },
		{ name: "a usage over the window", enters: ["clamped-percentage"], build: (): JsonHistory => ({ ...jsonBase, window: 1000 }) },
		{ name: "the provider, cwd and effort given", enters: ["provider", "cwd", "effort"], build: (): JsonHistory => ({ ...jsonBase, provider: "given", cwd: "given", effort: "given" }) },
	],
};

oracleProperty<JsonHistory, JsonExpected, JsonPlan>({
	id: "statusline-json",
	law: {
		statement:
			"For every usage snapshot, model, context window and extras, the input handed to the script is a JSON document with exactly `model.display_name`, `model.id`; `workspace.current_dir` and `workspace.project_dir`, both the cwd (the process cwd when none is given); `context_window.context_window_size`, `current_usage.input_tokens` and `current_usage.output_tokens`, `total_input_tokens`, `total_output_tokens`; `used_percentage`, the given percentage when there is one, else `min(100, round(used / window))` when the window is positive, else 0; `remaining_percentage`, its complement to 100; and `pi.cost_usd`, `pi.effort` (\"\" when none) and `pi.provider` (\"\" when none).",
		authority: "README › Status line (the field table); test/statusline.test.ts, `buildStatuslineJson: …`; docs/ARCHITECTURE.md §5.",
		limits: "Nothing is said about a script reading other Claude Code fields.",
	},
	histories: jsonHistories,
	owns: ["extensions/lib/statusline.ts#buildStatuslineJson"],
	resolve: jsonResolve,
	model: jsonModel,
	driver: jsonDriver,
	check: (_plan, obs, expected) => differs("document", "statusline-json", value(obs, "document"), expected.document, "the JSON document") ?? pass,
	calibrations: [
		{
			name: "a percentage turned NaN is rejected",
			law: "statusline-json",
			history: { constructed: "a zero window" },
			corrupt: (trace) => replace(trace, "document", { ...((value(trace, "document") as Record<string, unknown>) ?? {}), context_window: { used_percentage: NaN } }),
			driver: jsonDriver,
		},
	],
});
// `pwd` prints the physical path, whatever the checkout was reached through.
const PROCESS_CWD = realpathSync(process.cwd());

// runner-defaults ----------------------------------------------------------------------------------

type Script = "echo-stdin" | "six-lines" | "big-output" | "hangs" | "real-place" | "real-noisy";
type Listener = (...args: never[]) => void;
const fire = (l: Listener, ...args: unknown[]): void => (l as (...a: unknown[]) => void)(...args);

type Shell = "pi" | "own" | "missing" | "win-env" | "wsl-stdin";

interface History {
	script: Script;
	width: number;
	cwd: "own" | "process" | "none";
	withdraw: boolean;
	shell: Shell;
}

interface Timer {
	fn: () => void;
	ms: number;
	cancelled: boolean;
	fired: boolean;
	unrefd: boolean;
	unref(): void;
}

interface Plan {
	h: History;
	command: string;
	cwd: string | undefined;
	shellPath: string | undefined;
	shell: ShellConfig | undefined;
	states: string[];
}

interface Seen {
	lines: string[];
	persistentError: boolean;
	spawns: number;
	delays: number[];
	cleared: number;
	timersUnrefd: boolean;
	stdin: string | null;
	spawnCwd: string | null;
	spawnWidth: number | null;
	spawnArgs: string[] | null;
	shell: string | null;
	commandVar: string | null;
	killed: string[];
}

interface Expected {
	lines: string[];
	persistentError: boolean;
	spawns: number | null;
	delays: number[];
	clearedAtLeast: number;
	timersUnrefd: boolean;
	stdin: string | null;
	spawnCwd: string | null;
	spawnWidth: number | null;
	spawnArgs: string[] | null;
	shell: string | null;
	commandVar: string | null;
}

const isReal = (s: Script): boolean => s === "real-place" || s === "real-noisy";
const COMMANDS: Record<Script, string> = {
	"echo-stdin": "cat",
	"six-lines": "printf '1\\n2\\n3\\n4\\n5\\n6\\n'",
	"big-output": "printf '%s\\n' \"$(head -c 29999 /dev/zero | tr '\\0' x)\" \"$(head -c 29999 /dev/zero | tr '\\0' x)\" \"$(head -c 29999 /dev/zero | tr '\\0' x)\"",
	hangs: "sleep 5",
	"real-place": "printf '%s\\n' \"$OVERRIDE_TERM_WIDTH\" \"$(pwd)\"; cat",
	"real-noisy": "head -c 200000 /dev/zero >&2; echo out",
};
const LONG_LINE = "x".repeat(29999);

// A shell of the user's own: a link to the platform's bash under a fixed name, so the runner's choice is a value.
const OWN_SHELL_DIR = join(realpathSync(tmpdir()), "cc-tui-statusline-shell");
const OWN_SHELL = join(OWN_SHELL_DIR, "bash");
const MISSING_SHELL = join(OWN_SHELL_DIR, "missing");
const shellArbitrary = fc.constantFrom<Shell>("pi", "pi", "own", "missing", "win-env", "wsl-stdin");
// A real script runs in the platform's shell alone: the Windows shells here are names, not files.
const runnerArbitrary: fc.Arbitrary<History> = fc
	.record({
		script: fc.constantFrom<Script>("echo-stdin", "six-lines", "big-output", "hangs", "real-place", "real-noisy"),
		width: fc.integer({ min: 1, max: 400 }),
		cwd: fc.constantFrom<History["cwd"]>("own", "process", "none"),
		withdraw: fc.boolean(),
		shell: shellArbitrary,
	})
	.filter((h) => !isReal(h.script) || h.shell === "pi");

const runnerBase: History = { script: "echo-stdin", width: 80, cwd: "process", withdraw: false, shell: "pi" };

const runnerStates = (h: History): string[] => {
	const s: string[] = [h.script, h.cwd === "own" ? "own-cwd" : h.cwd === "process" ? "process-cwd" : "none"];
	if (h.withdraw && h.script === "echo-stdin") s.push("withdraw");
	if (h.shell !== "pi") s.push("shell-" + h.shell);
	return s;
};

const runnerResolve = (h: History): Plan => ({
	h,
	command: COMMANDS[h.script],
	shellPath: h.shell === "own" ? OWN_SHELL : h.shell === "missing" ? MISSING_SHELL : undefined,
	shell:
		h.shell === "win-env"
			? { shell: "C:/Git/bin/bash.exe", args: ["-c", "eval -- \"$PI_BASH_COMMAND\""], commandTransport: "env" }
			: h.shell === "wsl-stdin"
				? { shell: "C:/Windows/System32/bash.exe", args: ["-s"], commandTransport: "stdin" }
				: undefined,
	cwd: h.cwd === "own" ? join(realpathSync(tmpdir()), "cc-tui-statusline-" + h.script) : h.cwd === "none" ? undefined : PROCESS_CWD,
	states: runnerStates(h),
});

const inputOf = (h: History, tag = "input"): string => JSON.stringify({ [tag]: h.width });

const runnerModel = (plan: Plan): Expected => {
	const { h } = plan;
	const lines =
		h.shell === "missing"
			? []
			: h.script === "echo-stdin"
				? [inputOf(h)]
				: h.script === "six-lines"
					? ["1", "2", "3", "4"]
					: h.script === "big-output"
						? [LONG_LINE, LONG_LINE]
						: h.script === "real-place"
							? [String(h.width), plan.cwd ?? PROCESS_CWD, inputOf(h)]
							: h.script === "real-noisy"
								? ["out"]
								: [];
	const withdraw = h.withdraw && h.script === "echo-stdin";
	const real = isReal(h.script);
	// A shell that cannot be resolved starts nothing: one debounce per launch attempt, no script, no deadline.
	const unresolved = h.shell === "missing";
	return {
		lines,
		persistentError: false,
		spawns: real ? null : unresolved ? 0 : 1,
		delays: unresolved ? (withdraw ? [250, 250] : [250]) : h.script === "hangs" ? [250, 2000, 750] : withdraw ? [250, 2000, 250] : [250, 2000],
		clearedAtLeast: (withdraw ? 1 : 0) + (unresolved ? 0 : 1),
		timersUnrefd: true,
		stdin: real || unresolved ? null : inputOf(h),
		spawnCwd: real || unresolved ? null : (plan.cwd ?? PROCESS_CWD),
		spawnWidth: real || unresolved ? null : h.width,
		spawnArgs: real || unresolved ? null : h.shell === "win-env" ? plan.shell!.args : ["-c", plan.command],
		shell: real || unresolved ? null : h.shell === "own" ? OWN_SHELL : h.shell === "pi" ? getShellConfig().shell : plan.shell!.shell,
		commandVar: h.shell === "win-env" ? plan.command : null,
	};
};

const runnerDriver = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	try {
		await runRunner(plan, observe);
	} catch (thrown) {
		observe("error", String((thrown as Error)?.message ?? thrown));
	}
};

const runRunner = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const { h } = plan;
	for (const s of plan.states) observe("reach", s);
	if (plan.cwd?.includes("cc-tui-statusline-")) mkdirSync(plan.cwd, { recursive: true });
	const timers: Timer[] = [];
	const seen: Seen = { lines: [], persistentError: false, spawns: 0, delays: [], cleared: 0, timersUnrefd: true, stdin: null, spawnCwd: null, spawnWidth: null, spawnArgs: null, shell: null, commandVar: null, killed: [] };
	const scheduler: RunnerScheduler = {
		setTimeout: (fn, ms) => {
			const t: Timer = { fn, ms, cancelled: false, fired: false, unrefd: false, unref: () => void (t.unrefd = true) };
			timers.push(t);
			seen.delays.push(ms);
			return t;
		},
		clearTimeout: (handle) => {
			seen.cleared++;
			const t = handle as unknown as Timer | null;
			if (t) t.cancelled = true;
		},
	};
	const spawnListeners: Record<string, Listener[]> = {};
	const spawnFn: SpawnFn = (command, args, options) => {
		seen.spawns++;
		seen.shell = command;
		seen.commandVar = options.env?.[SHELL_COMMAND_ENV_VAR] ?? null;
		seen.spawnArgs = args;
		seen.spawnCwd = options.cwd ?? null;
		seen.spawnWidth = Number(options.env?.OVERRIDE_TERM_WIDTH);
		return {
			pid: 4242,
			stdout: { on: (event, listener) => void ((spawnListeners[event] ??= []).push(listener)) },
			stdin: {
				write: (data) => void (seen.stdin = data),
				end: () => {},
				on: () => {},
			},
			on: (event, listener) => void ((spawnListeners[event] ??= []).push(listener)),
			kill: (signal) => {
				seen.killed.push(signal ?? "SIGTERM");
				return true;
			},
		};
	};
	const emit = (event: string, ...args: unknown[]): void => {
		for (const l of [...(spawnListeners[event] ?? [])]) fire(l, ...args);
	};
	if (h.shell === "own") {
		mkdirSync(OWN_SHELL_DIR, { recursive: true });
		rmSync(OWN_SHELL, { force: true });
		symlinkSync(getShellConfig().shell, OWN_SHELL);
	}
	const shellOptions = { shellPath: plan.shellPath, shell: plan.shell };
	const runner = new StatuslineRunner(isReal(h.script) ? { command: plan.command, cwd: plan.cwd, scheduler, ...shellOptions } : { command: plan.command, cwd: plan.cwd, scheduler, spawnFn, ...shellOptions });
	let updated: () => void = () => {};
	const settled = new Promise<void>((resolve) => {
		updated = resolve;
	});
	runner.setOnUpdate(() => {
		seen.lines = runner.getRenderLines();
		seen.persistentError = runner.hasPersistentError();
		updated();
	});
	const pending = (): Timer | undefined => timers.find((t) => !t.cancelled && !t.fired);
	const fireNext = (): boolean => {
		const t = pending();
		if (!t) return false;
		t.fired = true;
		t.fn();
		return true;
	};
	try {
		runner.request(inputOf(h), h.width);
		fireNext();
		if (isReal(h.script)) {
			await Promise.race([settled, sleep(5000)]);
		} else if (h.script === "hangs") {
			fireNext();
			emit("exit", null, "SIGTERM");
			fireNext();
		} else {
			if (h.script === "echo-stdin") emit("data", seen.stdin);
			if (h.script === "six-lines") emit("data", "1\n2\n3\n4\n5\n6\n");
			if (h.script === "big-output") for (let i = 0; i < 3; i++) emit("data", `${LONG_LINE}\n`);
			emit("exit", 0, null);
		}
		if (h.withdraw && h.script === "echo-stdin") {
			runner.request(inputOf(h, "other"), h.width);
			runner.request(inputOf(h), h.width);
			fireNext();
			emit("data", inputOf(h, "other"));
			emit("exit", 0, null);
		}
		seen.timersUnrefd = timers.every((t) => t.unrefd);
	} finally {
		runner.dispose();
		if (plan.cwd?.includes("cc-tui-statusline-")) rmSync(plan.cwd, { recursive: true, force: true });
	}
	observe("seen", seen);
};

const runnerHistories: GeneratedHistories<History> = {
	arbitrary: runnerArbitrary,
	runs: 8,
	fixedSeeds: [4],
	bases: 1,
	drawnBases: 0,
	states: ["echo-stdin", "six-lines", "big-output", "hangs", "real-place", "real-noisy", "own-cwd", "process-cwd", "none", "withdraw", "shell-own", "shell-missing", "shell-win-env", "shell-wsl-stdin"],
	constructed: [
		{ name: "stdin echoed", enters: ["echo-stdin", "process-cwd"], build: (): History => runnerBase },
		{ name: "a shellPath of the user's own", enters: ["echo-stdin", "process-cwd", "shell-own"], build: (): History => ({ ...runnerBase, shell: "own" }) },
		{ name: "a shell that cannot be resolved", enters: ["echo-stdin", "process-cwd", "shell-missing"], build: (): History => ({ ...runnerBase, shell: "missing" }) },
		{ name: "a shell that cannot be resolved, with a withdrawn respawn", enters: ["echo-stdin", "process-cwd", "shell-missing", "withdraw"], build: (): History => ({ ...runnerBase, shell: "missing", withdraw: true }) },
		{ name: "a Windows bash taking the command from the environment", enters: ["echo-stdin", "process-cwd", "shell-win-env"], build: (): History => ({ ...runnerBase, shell: "win-env" }) },
		{ name: "the WSL launcher fed on stdin", enters: ["echo-stdin", "process-cwd", "shell-wsl-stdin"], build: (): History => ({ ...runnerBase, shell: "wsl-stdin" }) },
		{ name: "no cwd given", enters: ["echo-stdin", "none"], build: (): History => ({ ...runnerBase, cwd: "none" }) },
		{ name: "six lines", enters: ["six-lines"], build: (): History => ({ ...runnerBase, script: "six-lines" }) },
		{ name: "three lines of 30 kB", enters: ["big-output"], build: (): History => ({ ...runnerBase, script: "big-output" }) },
		{ name: "a script that never ends", enters: ["hangs", "own-cwd"], build: (): History => ({ ...runnerBase, script: "hangs", cwd: "own" }) },
		{ name: "the real place, width and stdin", enters: ["real-place", "own-cwd"], build: (): History => ({ ...runnerBase, script: "real-place", cwd: "own" }) },
		{ name: "a real script flooding stderr", enters: ["real-noisy", "process-cwd"], build: (): History => ({ ...runnerBase, script: "real-noisy" }) },
		{ name: "a withdrawn respawn", enters: ["withdraw", "echo-stdin"], build: (): History => ({ ...runnerBase, withdraw: true }) },
	],
};

const withSeen = (obs: ReadonlyArray<Observation>, f: (s: Seen) => Seen): ReadonlyArray<Observation> | undefined => {
	const s = value(obs, "seen") as Seen | undefined;
	return s && replace(obs, "seen", f(s));
};

oracleProperty<History, Expected, Plan>({
	id: "runner-defaults",
	law: {
		statement:
			"For every request to a runner built from a command and a cwd, the script runs once, 250 ms after the request, under the shell pi resolves for its own shell tool (the session's shellPath, else the platform's bash) with `-c`, in that cwd with the JSON on stdin, `OVERRIDE_TERM_WIDTH` set to the row width and stderr dropped; a Windows bash takes the command from PI_BASH_COMMAND as pi's runner hands it one, the WSL launcher takes it by argument (stdin is the script's input), and a shell that cannot be resolved fails the run like a spawn error, starting nothing; its stdout, cut to four lines and 64 KiB, becomes the lines; a script still running 2 s after launch is stopped and the lines stay as they were; a request that repeats what is already displayed withdraws a respawn scheduled for another input.",
		authority:
			"README › Status line (\"Commands have a two-second timeout and output is limited to four lines\"); docs/ARCHITECTURE.md §5; test/statusline.test.ts, `runner: spawns in the cwd it was built for …` and `runner: spawns bash -c with JSON on stdin and OVERRIDE_TERM_WIDTH`.",
		limits: "The error line after three failures and the in-flight merging are test/statusline.test.ts's. A fake child voices the fake scripts, so their output arrives in chunks the driver sizes; a real pipe's chunk boundaries are the OS's.",
	},
	histories: runnerHistories,
	owns: ["extensions/lib/statusline.ts#StatuslineRunner.constructor"],
	resolve: runnerResolve,
	model: runnerModel,
	driver: runnerDriver,
	check: (_plan, obs, expected) => {
		const seen = value(obs, "seen") as Seen | undefined;
		const error = value(obs, "error");
		if (error !== undefined) return violation("seen", `the runner threw: ${error}`, "runner-defaults");
		if (!seen) return violation("seen", "the driver did not report the run", "runner-defaults");
		return (
			differs("lines", "runner-defaults", seen.lines, expected.lines, "the lines") ??
			differs("persistentError", "runner-defaults", seen.persistentError, expected.persistentError, "the persistent error") ??
			(expected.spawns === null ? undefined : differs("spawns", "runner-defaults", seen.spawns, expected.spawns, "the spawns")) ??
			differs("delays", "runner-defaults", seen.delays, expected.delays, "the delays asked for") ??
			(seen.cleared >= expected.clearedAtLeast ? undefined : violation("cleared", `cleared ${seen.cleared} timers, fewer than ${expected.clearedAtLeast}`, "runner-defaults")) ??
			differs("timersUnrefd", "runner-defaults", seen.timersUnrefd, expected.timersUnrefd, "every timer unref'd") ??
			differs("stdin", "runner-defaults", seen.stdin, expected.stdin, "the script's stdin") ??
			(expected.spawnCwd === null ? undefined : differs("spawnCwd", "runner-defaults", seen.spawnCwd, expected.spawnCwd, "the script's cwd")) ??
			(expected.spawnWidth === null ? undefined : differs("spawnWidth", "runner-defaults", seen.spawnWidth, expected.spawnWidth, "OVERRIDE_TERM_WIDTH")) ??
			(expected.spawnArgs === null ? undefined : differs("spawnArgs", "runner-defaults", seen.spawnArgs, expected.spawnArgs, "the shell arguments")) ??
			differs("shell", "runner-defaults", seen.shell, expected.shell, "the shell") ??
			differs("commandVar", "runner-defaults", seen.commandVar, expected.commandVar, "the command in the environment") ??
			pass
		);
	},
	calibrations: [
		{
			name: "a fifth line kept is rejected",
			law: "runner-defaults",
			history: { constructed: "six lines" },
			corrupt: (trace) => withSeen(trace, (s) => ({ ...s, lines: [...s.lines, "5"] })),
			driver: runnerDriver,
		},
		{
			name: "a bare bash on PATH is rejected",
			law: "runner-defaults",
			history: { constructed: "a shellPath of the user's own" },
			corrupt: (trace) => withSeen(trace, (s) => ({ ...s, shell: "bash" })),
			driver: runnerDriver,
		},
		{
			name: "the command left in the arguments of a Windows bash is rejected",
			law: "runner-defaults",
			history: { constructed: "a Windows bash taking the command from the environment" },
			corrupt: (trace) => withSeen(trace, (s) => ({ ...s, spawnArgs: [...s.spawnArgs!, "cat"], commandVar: null })),
			driver: runnerDriver,
		},
		{
			name: "a script run at once is rejected",
			law: "runner-defaults",
			history: { constructed: "stdin echoed" },
			corrupt: (trace) => withSeen(trace, (s) => ({ ...s, delays: s.delays.map((d) => (d === 250 ? 0 : d)) })),
			driver: runnerDriver,
		},
	],
});

// runner-timers ------------------------------------------------------------------------------------

interface TimerHistory {
	width: number;
}

interface TimerPlan {
	h: TimerHistory;
}

interface TimerExpected {
	refdTimersAdded: number;
	lines: string[];
	spawns: number;
}

// A ref'd timer is an active resource; an unref'd one is not (process.getActiveResourcesInfo).
const refdTimers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;

const timerResolve = (h: TimerHistory): TimerPlan => ({ h });
const timerModel = (): TimerExpected => ({ refdTimersAdded: 0, lines: ["X"], spawns: 1 });

const timerDriver = async (plan: TimerPlan, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	try {
		await runTimers(plan, observe);
	} catch (thrown) {
		observe("error", String((thrown as Error)?.message ?? thrown));
	}
};

const runTimers = async (plan: TimerPlan, observe: (checkpoint: string, value: unknown) => void): Promise<void> => {
	const exit: Listener[] = [];
	const data: Listener[] = [];
	let spawns = 0;
	const spawnFn: SpawnFn = () => {
		spawns++;
		return { pid: 4242, stdout: { on: (_e, l) => void data.push(l) }, stdin: { write: () => {}, end: () => {}, on: () => {} }, on: (_e, l) => void exit.push(l), kill: () => true };
	};
	// A pending request's debounce must not be what keeps pi alive.
	const pending = new StatuslineRunner({ command: "cat", spawnFn });
	const before = refdTimers();
	pending.request("{}", plan.h.width);
	const added = refdTimers() - before;
	pending.dispose();
	// A withdrawn respawn never runs: the real clear cancels the real timer.
	const live = new StatuslineRunner({ command: "cat", debounceMs: 1, spawnFn });
	live.request("X", 40);
	await sleep(15);
	for (const l of [...data]) fire(l, "X");
	for (const l of [...exit]) fire(l, 0, null);
	live.request("Y", 40);
	live.request("X", 40);
	await sleep(40);
	const lines = live.getRenderLines();
	live.dispose();
	observe("run", { added, lines, spawns });
};

const timerHistories: GeneratedHistories<TimerHistory> = {
	arbitrary: fc.record({ width: fc.integer({ min: 1, max: 200 }) }),
	runs: 1,
	fixedSeeds: [],
	states: [],
	constructed: [],
	fixed: [{ name: "pending and withdrawn", history: { width: 40 } } satisfies FixedHistory<TimerHistory>],
};

oracleProperty<TimerHistory, TimerExpected, TimerPlan>({
	id: "runner-timers",
	law: {
		statement:
			"For every runner the session builds, a pending request never keeps the process alive, and a withdrawn respawn never runs: the timers it asks for are unref'd and cleared for real.",
		authority:
			"AGENTS.md › 代码约定 › 7; test/statusline.test.ts, the unref'd-timer clock (\"Every timer that was actually created got unref()'d\") and the request that clears a scheduled respawn.",
		limits: "Judged in this process on the real scheduler: a ref'd timer is an active resource and an unref'd one is not (process.getActiveResourcesInfo), and the withdrawn respawn is given 40 ms to fire in. The child is fake: the timer law says nothing about the spawn.",
	},
	histories: timerHistories,
	owns: ["extensions/lib/statusline.ts#StatuslineRunner.constructor"],
	resolve: timerResolve,
	model: timerModel,
	driver: timerDriver,
	check: (_plan, obs, expected) => {
		const error = value(obs, "error");
		if (error !== undefined) return violation("run", `the runner threw: ${error}`, "runner-timers");
		const run = value(obs, "run") as { added: number; lines: string[]; spawns: number } | undefined;
		if (!run) return violation("run", "the driver did not report the run", "runner-timers");
		return (
			differs("added", "runner-timers", run.added, expected.refdTimersAdded, "the ref'd timers a pending request adds") ??
			differs("spawns", "runner-timers", run.spawns, expected.spawns, "the spawns after a withdrawn respawn") ??
			differs("lines", "runner-timers", run.lines, expected.lines, "the lines after the withdrawn respawn") ??
			pass
		);
	},
	calibrations: [
		{
			name: "a withdrawn respawn that ran is rejected",
			law: "runner-timers",
			history: { fixed: "pending and withdrawn" },
			corrupt: (trace) => replace(trace, "run", { ...(value(trace, "run") as object), lines: ["Y"], spawns: 2 }),
			driver: timerDriver,
		},
	],
});
