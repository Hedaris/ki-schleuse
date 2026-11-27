import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  jsonlAuditLog,
  memoryAuditLog,
  type AuditEntry,
  type DecisionRecord,
} from "../src/index.js";
import { answering, expectNothingSecret, INPUT, setup, VALID_ANSWER } from "./helpers.js";

const decision = (runId: string, extra: Partial<DecisionRecord> = {}): DecisionRecord => ({
  kind: "decision",
  runId,
  time: "2026-01-05T08:00:00.000Z",
  task: { id: "t", version: "1", envelope: "1" },
  chosenOptionId: null,
  deviates: false,
  ...extra,
});

describe("audit log in memory", () => {
  it("keeps entries in order and hands out copies", async () => {
    const log = memoryAuditLog();
    const entry = decision("a");
    await log.append(entry);
    await log.append(decision("b"));

    (entry as { runId: string }).runId = "changed afterwards";
    const entries = log.entries();
    expect(entries.map((e) => e.runId)).toEqual(["a", "b"]);
    (entries[0] as { runId: string }).runId = "changed in the copy";
    expect(log.entries()[0]?.runId).toBe("a");

    log.clear();
    expect(log.entries()).toEqual([]);
  });
});

describe("audit log as JSON Lines", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ki-schleuse-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const read = async (path: string): Promise<AuditEntry[]> =>
    (await readFile(path, "utf8"))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as AuditEntry);

  it("appends one line per entry, in the order of the calls", async () => {
    const path = join(dir, "audit.jsonl");
    const log = jsonlAuditLog(path);
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => log.append(decision(String(index)))),
    );
    const again = jsonlAuditLog(path);
    await again.append(decision("after restart"));

    const entries = await read(path);
    expect(entries.map((entry) => entry.runId)).toEqual([
      ...Array.from({ length: 20 }, (_, index) => String(index)),
      "after restart",
    ]);
  });

  it("keeps one entry on one line, whatever the content", async () => {
    const path = join(dir, "audit.jsonl");
    // Line breaks of every kind, and something that looks like an entry of its own.
    const text = 'two\nlines\r\nand a forged entry:\n{"kind":"run"}\u{2028}\u{2029}';
    await jsonlAuditLog(path).append(decision("x", { justificationRedacted: text }));

    const raw = await readFile(path, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw.trimEnd().split(/\r?\n/)).toHaveLength(1);
    expect((await read(path))[0]).toMatchObject({ justificationRedacted: text });
  });

  it("creates the file for the owner only", async () => {
    const path = join(dir, "audit.jsonl");
    await jsonlAuditLog(path).append(decision("x"));
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    const shared = join(dir, "shared.jsonl");
    await jsonlAuditLog(shared, { mode: 0o640 }).append(decision("x"));
    expect((await stat(shared)).mode & 0o777).toBe(0o640);
  });

  it("reports a failed write and carries on with the next entry", async () => {
    const missing = join(dir, "no-such-directory", "audit.jsonl");
    const log = jsonlAuditLog(missing);
    await expect(log.append(decision("lost"))).rejects.toThrow();
    await expect(log.append(decision("lost too"))).rejects.toThrow();
  });

  it("serves a gate: what is written is what the model saw, and nothing secret", async () => {
    const path = join(dir, "audit.jsonl");
    const { gate, calls } = setup({ llm: answering(VALID_ANSWER), audit: jsonlAuditLog(path) });
    const result = await gate.run(INPUT);
    await gate.decide(result, { optionId: "A" });

    const entries = await read(path);
    expect(entries.map((entry) => entry.kind)).toEqual(["run", "decision"]);
    expect(entries[0]).toMatchObject({ sentMessages: calls[0]?.request.messages });
    expectNothingSecret(entries);
  });

  it("stops a proposal if the file cannot be written", async () => {
    const { gate } = setup({
      llm: answering(VALID_ANSWER),
      audit: jsonlAuditLog(join(dir, "no-such-directory", "audit.jsonl")),
    });
    expect(await gate.run(INPUT)).toMatchObject({ status: "failed", reason: "audit_failed" });
  });
});
