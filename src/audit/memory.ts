import type { AuditEntry, AuditLog } from "./types.js";

export interface MemoryAuditLog extends AuditLog {
  /** All entries so far, oldest first. A copy – changing it does not change the log. */
  entries(): AuditEntry[];
  clear(): void;
}

/** Audit log in memory, for tests, examples and short-lived processes. Gone after a restart. */
export function memoryAuditLog(): MemoryAuditLog {
  const entries: AuditEntry[] = [];
  return {
    append(entry) {
      entries.push(structuredClone(entry));
    },
    entries: () => structuredClone(entries),
    clear() {
      entries.length = 0;
    },
  };
}
