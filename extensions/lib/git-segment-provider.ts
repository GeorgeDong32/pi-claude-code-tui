import { execFile } from "node:child_process";
import { readFileSync, statSync, watchFile, unwatchFile, type Stats } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { StatuslineGitSegment } from "./statusline-renderer.ts";

export interface GitSegmentProvider {

	segment(cwd: string): StatuslineGitSegment | null;

	poke(cwd: string): void;

	dispose(): void;
}

interface GitSegmentProviderDeps {
	now?: () => number;

	ttlMs?: number;

	watchIntervalMs?: number;

	spawnGit?: (cwd: string) => Promise<string>;

	onSegmentChange?: (cwd: string) => void;
}

export const DETACHED_BRANCH_DISPLAY = "HEAD (no branch)";

interface RepoEntry {
	gitDir: string;
	commonDir: string;
	cwd: string;
	branch: string | null;
	dirty: number;
	dirtyAt: number;

	dirtyStale: boolean;
	inFlight: boolean;
	watchedHeadPath: string;
	watchedIndexPath: string;
	watchedRefPath: string | null;
	headMtimeMs: number | null;

	// fs.unwatchFile(path) without its listener removes every watcher of that path in the process.
	headListener: WatchListener;
	indexListener: WatchListener;
	refListener: WatchListener | null;
}

type WatchListener = (cur: Stats, prev: Stats) => void;

const unwatch = (path: string, listener: WatchListener | null): void => {
	if (listener) unwatchFile(path, listener);
};

const defaultSpawnGit = (cwd: string): Promise<string> =>
	new Promise<string>((resolvePromise, reject) => {
		execFile(
			"git",
			["--no-optional-locks", "status", "-b", "--porcelain"],
			{ cwd, timeout: 2000, maxBuffer: 1024 * 1024 },
			(err, stdout) => (err ? reject(err) : resolvePromise(stdout as string)),
		);
	});

export function countDirty(statusOut: string): number {
	let dirty = 0;
	for (const line of statusOut.split(/\r?\n/)) {
		if (line === "" || line.startsWith("## ")) continue;
		dirty += 1;
	}
	return dirty;
}

export function branchFromHead(headBody: string): string | null {
	const trimmed = headBody.trim();
	if (trimmed.startsWith("ref:")) {
		const ref = trimmed.slice(4).trim();
		const prefix = "refs/heads/";
		return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
	}
	return DETACHED_BRANCH_DISPLAY;
}

// Worktrees (and gitbutler) keep `.git` as a FILE whose `gitdir:` pointer may contain spaces.
function resolveGitDir(cwd: string): string | null {
	let current = resolve(cwd);
	for (;;) {
		const dotGit = join(current, ".git");
		let st: Stats | undefined;
		try {
			st = statSync(dotGit);
		} catch {
			st = undefined;
		}
		if (st?.isDirectory()) return dotGit;
		if (st?.isFile()) {
			try {
				const body = readFileSync(dotGit, "utf8").trim();
				const match = /^gitdir:\s*(.+)$/m.exec(body);
				if (match) return resolve(current, match[1]!.trim());
			} catch {
				// unreadable pointer → treat as non-repo
			}
			return null;
		}
		const parent = dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

// Worktrees keep shared refs in the common dir named by the `commondir` file; without it the layout is a plain repo.
function resolveCommonDir(gitDir: string): string {
	try {
		const body = readFileSync(join(gitDir, "commondir"), "utf8").trim();
		if (body !== "") return resolve(gitDir, body);
	} catch {
		// no commondir file → plain repo or older worktree layout
	}
	const worktreeMatch = /(?:^|\/)(?:\.git|git)\/worktrees\/[^/]+\/?$/.exec(gitDir.split(sep).join("/"));
	return worktreeMatch ? resolve(gitDir, "../..") : gitDir;
}

function refExists(commonDir: string, branch: string): boolean {
	const refPath = join(commonDir, "refs", "heads", ...branch.split("/"));
	try {
		statSync(refPath);
		return true;
	} catch {
		// fall through to packed-refs
	}
	try {
		const packed = readFileSync(join(commonDir, "packed-refs"), "utf8");
		return new RegExp(`^[0-9a-f]{40,64} refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").test(packed);
	} catch {
		return false;
	}
}

function readHeadBranch(gitDir: string, commonDir: string): string | null {
	try {
		const body = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
		if (body.startsWith("ref:")) {
			const ref = body.slice(4).trim();
			const prefix = "refs/heads/";

			// A symref outside refs/heads renders as detached in `git status -b`; match it.
			if (!ref.startsWith(prefix)) return DETACHED_BRANCH_DISPLAY;
			const name = ref.slice(prefix.length);

			// An unborn branch renders as "No commits yet on <name>" in `git status -b`.
			return refExists(commonDir, name) ? name : `No commits yet on ${name}`;
		}
		return DETACHED_BRANCH_DISPLAY;
	} catch {
		return null;
	}
}

function mtimeOf(path: string): number | null {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return null;
	}
}

export function createGitSegmentProvider(deps: GitSegmentProviderDeps = {}): GitSegmentProvider {
	const now = deps.now ?? Date.now;
	// Untracked files never touch .git/index, so for them this TTL is the staleness ceiling.
	const ttlMs = deps.ttlMs ?? 10_000;
	const watchIntervalMs = deps.watchIntervalMs ?? 1_000;
	const spawnGit = deps.spawnGit ?? defaultSpawnGit;
	const entries = new Map<string, RepoEntry>();

	const bootstrap = (cwd: string): RepoEntry | null => {
		const key = resolve(cwd);
		const existing = entries.get(key);
		if (existing) return existing;
		const gitDir = resolveGitDir(key);
		if (!gitDir) return null;
		const commonDir = resolveCommonDir(gitDir);
		const entry: RepoEntry = {
			gitDir,
			commonDir,
			cwd: key,
			branch: readHeadBranch(gitDir, commonDir),
			dirty: 0,
			dirtyAt: 0,
			dirtyStale: true, // cold → first poke spawns immediately
			inFlight: false,
			watchedHeadPath: join(gitDir, "HEAD"),

			// Worktrees keep their index inside the worktree gitDir, plain repos in .git: join(gitDir, "index") fits both.
			watchedIndexPath: join(gitDir, "index"),
			watchedRefPath: null,
			headMtimeMs: null,
			headListener: () => {},
			indexListener: () => {},
			refListener: null,
		};
		entry.headMtimeMs = mtimeOf(entry.watchedHeadPath);
		entries.set(key, entry);
		watchEntry(entry);
		return entry;
	};

	const watchBranchRef = (entry: RepoEntry, branch: string | null): void => {

		if (entry.watchedRefPath) {
			unwatch(entry.watchedRefPath, entry.refListener);
			entry.watchedRefPath = null;
			entry.refListener = null;
		}
		if (!branch || branch === DETACHED_BRANCH_DISPLAY) {

			return;
		}

		const name = branch.startsWith("No commits yet on ") ? branch.slice("No commits yet on ".length) : branch;
		const refPath = join(entry.commonDir, "refs", "heads", ...name.split("/"));
		entry.watchedRefPath = refPath;

		// On an unborn branch the first commit creates the ref while HEAD stays byte-identical, so the ref file is watched too.
		// watchFile with persistent:false never holds the host's event loop open.
		entry.refListener = () => {
			const next = readHeadBranch(entry.gitDir, entry.commonDir);
			if (next !== entry.branch) {
				entry.branch = next;
				deps.onSegmentChange?.(entry.cwd);
			}
		};
		watchFile(refPath, { interval: watchIntervalMs, persistent: false }, entry.refListener);
	};

	const watchEntry = (entry: RepoEntry): void => {
		entry.headListener = (cur) => {
			const mtime = cur.mtimeMs;
			if (mtime === entry.headMtimeMs) return;
			entry.headMtimeMs = mtime;

			const next = readHeadBranch(entry.gitDir, entry.commonDir);
			if (next !== entry.branch) {
				entry.branch = next;
				watchBranchRef(entry, next);
				deps.onSegmentChange?.(entry.cwd);
			} else {
				watchBranchRef(entry, next);
			}
		};
		watchFile(entry.watchedHeadPath, { interval: watchIntervalMs, persistent: false }, entry.headListener);
		entry.indexListener = () => {
			entry.dirtyStale = true;
		};
		watchFile(entry.watchedIndexPath, { interval: watchIntervalMs, persistent: false }, entry.indexListener);
		watchBranchRef(entry, entry.branch);
	};

	const launchDirty = (entry: RepoEntry): void => {
		entry.inFlight = true;
		entry.dirtyStale = false;
		const prevDirty = entry.dirty;
		Promise.resolve(spawnGit(entry.cwd))
			.then((out) => {
				entry.dirty = countDirty(out);
			})
			.catch(() => {
				// silent: keep the last dirty value (bash 2>/dev/null parity);
				// backing off via dirtyAt below prevents a hot retry loop
			})
			.finally(() => {
				entry.inFlight = false;
				entry.dirtyAt = now();

				if (entries.get(entry.cwd) !== entry) return;
				if (entry.dirty !== prevDirty) deps.onSegmentChange?.(entry.cwd);
			});
	};

	let providerDisposed = false;

	return {
		segment(cwd: string): StatuslineGitSegment | null {
			if (providerDisposed) return null;
			const entry = bootstrap(cwd);
			if (!entry || entry.branch === null) return null;
			return { branch: entry.branch, dirty: entry.dirty };
		},
		poke(cwd: string): void {
			if (providerDisposed) return;
			const entry = bootstrap(cwd);
			if (!entry) return;
			const expired = now() - entry.dirtyAt >= ttlMs;
			if (entry.inFlight) return;
			if (expired || entry.dirtyStale) launchDirty(entry);
		},
		dispose(): void {
			providerDisposed = true;
			for (const entry of entries.values()) {
				unwatchFile(entry.watchedHeadPath, entry.headListener);
				unwatchFile(entry.watchedIndexPath, entry.indexListener);
				if (entry.watchedRefPath) unwatch(entry.watchedRefPath, entry.refListener);
			}
			entries.clear();
		},
	};
}
