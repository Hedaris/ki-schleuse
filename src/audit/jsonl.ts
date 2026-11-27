import type { AuditEntry, AuditLog } from "./types.js";

export interface JsonlAuditLogOptions {
  /** Permissions for a newly created file. Default: owner read/write only (0o600). */
  readonly mode?: number;
}

export interface JsonlAuditLog extends AuditLog {
  /** Resolves when the entry is in the file; rejects if it could not be written. */
  append(entry: AuditEntry): Promise<void>;
}

/**
 * Audit log as a JSON Lines file: one entry per line, appended. Entries are written one after
 * the other in the order of the calls. Line breaks inside values are escaped by JSON, so one
 * entry can never spill into a second line.
 *
 * Needs `node:fs`; it is loaded on first use, so importing the package works without it.
 */
export function jsonlAuditLog(path: string, options: JsonlAuditLogOptions = {}): JsonlAuditLog {
  const mode = options.mode ?? 0o600;
  let queue: Promise<void> = Promise.resolve();

  return {
    append(entry: AuditEntry): Promise<void> {
      const line = `${JSON.stringify(entry)}\n`;
      const write = queue.then(async () => {
        const { appendFile } = await import("node:fs/promises");
        await appendFile(path, line, { encoding: "utf8", mode, flag: "a" });
      });
      // A failed write is reported to its caller but must not block the entries after it.
      queue = write.catch(() => undefined);
      return write;
    },
  };
}
