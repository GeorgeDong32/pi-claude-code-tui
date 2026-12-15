import { closeSync, openSync, readSync, statSync as fsStatSync } from "node:fs";

export interface TailIo {
	statSync(file: string): { size: number; ino: number };
	readSlice(file: string, start: number, end: number): string;
}

export interface TailRead {
	entries: unknown[];
	/** The file was replaced or truncated since the last read: what was shown before may no longer match it. */
	rewritten: boolean;
	missing: boolean;
}

const diskIo: TailIo = {
	statSync: (file) => {
		const stat = fsStatSync(file);
		return { size: stat.size, ino: stat.ino };
	},
	readSlice: (file, start, end) => {
		const fd = openSync(file, "r");
		try {
			const buffer = Buffer.alloc(end - start);
			const read = readSync(fd, buffer, 0, end - start, start);
			return buffer.subarray(0, read).toString("utf8");
		} finally {
			closeSync(fd);
		}
	},
};

/** Follows a session file that another pi process appends to; reports each new line exactly once. */
export const createSessionTail = (file: string, io: TailIo = diskIo): { read(): TailRead } => {
	let offset = 0;
	let inode: number | undefined;
	let remainder = "";
	return {
		read(): TailRead {
			let stat: { size: number; ino: number };
			try {
				stat = io.statSync(file);
			} catch {
				return { entries: [], rewritten: false, missing: true };
			}
			const rewritten = inode !== undefined && (stat.ino !== inode || stat.size < offset);
			if (rewritten) {
				offset = 0;
				remainder = "";
			}
			inode = stat.ino;
			// pi appends a whole entry with one appendFileSync, but a reader can still land inside that write.
			const data = remainder + (stat.size > offset ? io.readSlice(file, offset, stat.size) : "");
			offset = stat.size;
			const lines = data.split("\n");
			const complete = data.endsWith("\n");
			remainder = complete ? "" : (lines.pop() ?? "");
			const entries: unknown[] = [];
			for (const line of lines) {
				if (!line.trim()) continue;
				try {
					entries.push(JSON.parse(line));
				} catch {
					// Nothing to show for a line that is not JSON.
				}
			}
			return { entries, rewritten, missing: false };
		},
	};
};
