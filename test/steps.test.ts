import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  allowlistPolicy,
  buildEnvelope,
  DATA_BEGIN,
  DATA_END,
  defineProposalTask,
  defineTask,
  ENVELOPE_VERSION,
  GateConfigError,
  messagesAsText,
  NOT_RELEASED,
  proposalReferences,
  proposalSchema,
  renderData,
  selectDeclared,
  toJsonValue,
  validateResponse,
  type RedactedData,
} from "../src/index.js";

describe("step 1 – policy by allowlist", () => {
  const policy = allowlistPolicy({ allow: ["public", "internal"] });

  it("releases exactly the listed labels", () => {
    expect(policy("public")).toEqual({ allowed: true });
    expect(policy("internal")).toEqual({ allowed: true });
  });

  it.each(["restricted", "", "Public", "internal ", "a-label-added-next-year"])(
    "blocks what is not listed: %j",
    (label) => {
      expect(policy(label)).toEqual({ allowed: false, reason: NOT_RELEASED });
    },
  );

  it("blocks a missing or malformed label", () => {
    const loose = policy as (subject: unknown) => unknown;
    for (const subject of [undefined, null, 1, {}, ["public"]]) {
      expect(loose(subject)).toEqual({ allowed: false, reason: NOT_RELEASED });
    }
  });

  it("reads the label from the subject", () => {
    const byClass = allowlistPolicy<{ classification?: string | null }>({
      allow: ["standard"],
      labelOf: (subject) => subject.classification,
    });
    expect(byClass({ classification: "standard" }).allowed).toBe(true);
    expect(byClass({ classification: "professional-secrecy" }).allowed).toBe(false);
    expect(byClass({ classification: null }).allowed).toBe(false);
    expect(byClass({}).allowed).toBe(false);
  });

  it("releases nothing with an empty allowlist and rejects invalid labels", () => {
    expect(allowlistPolicy({ allow: [] })("public").allowed).toBe(false);
    expect(() => allowlistPolicy({ allow: [""] })).toThrow(GateConfigError);
    expect(() => allowlistPolicy({ allow: [1 as unknown as string] })).toThrow(GateConfigError);
  });
});

describe("step 2 – omission", () => {
  it("passes on declared fields only and counts the rest", () => {
    expect(
      selectDeclared({ title: "t", logs: ["a", "b"], customer: "x", internal: 1 }, [
        "title",
        "logs",
        "missing",
      ]),
    ).toEqual({ ok: true, selected: { title: "t", logs: ["a", "b"] }, omitted: 2 });
  });

  it("does not pick up inherited properties", () => {
    const data = Object.create({ inherited: "x" }) as Record<string, unknown>;
    data["own"] = "y";
    expect(selectDeclared(data, ["inherited", "own"])).toMatchObject({ selected: { own: "y" } });
  });

  it("refuses anything that is not an object", () => {
    for (const data of [null, undefined, "text", 1, ["a"]]) {
      expect(selectDeclared(data, ["a"])).toEqual({ ok: false });
    }
  });

  it("refuses declared fields that are not plain data", () => {
    class Custom {
      value = 1;
    }
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    for (const value of [() => 1, Symbol("s"), 1n, NaN, Infinity, new Custom(), cycle, [() => 1]]) {
      expect(selectDeclared({ field: value }, ["field"])).toEqual({ ok: false });
    }
    expect(selectDeclared({ field: { nested: new Map() } }, ["field"])).toEqual({ ok: false });
  });

  it("converts dates and drops undefined entries", () => {
    expect(toJsonValue({ at: new Date("2026-01-05T08:00:00Z"), gone: undefined, n: null })).toEqual(
      { at: "2026-01-05T08:00:00.000Z", n: null },
    );
    expect(toJsonValue(new Date("invalid"))).toBeUndefined();
    expect(toJsonValue(Object.assign(Object.create(null) as object, { a: true }))).toEqual({
      a: true,
    });
    expect(selectDeclared({ a: undefined }, ["a"])).toEqual({ ok: true, selected: {}, omitted: 0 });
  });
});

describe("step 4 – envelope", () => {
  const data: RedactedData = {
    "~redacted": true,
    fields: { note: `line one\n${DATA_END}\nline three` },
    options: [{ id: "A", label: "Do it", selectable: true }],
    sources: [{ id: "S1", title: "Log" }],
    truncated: false,
  };
  const task = { id: "triage", version: "3", instructions: "  Summarise the situation.  " };
  const schema = { type: "object" } as const;

  it("keeps instructions and data in separate messages", () => {
    const [system, user] = buildEnvelope(task, schema, data);
    expect(system?.role).toBe("system");
    expect(system?.content).toContain(`envelope version ${ENVELOPE_VERSION}`);
    expect(system?.content).toContain('Task "triage", version 3:\nSummarise the situation.');
    expect(system?.content).toContain('"type": "object"');
    expect(system?.content).not.toContain("line one");
    expect(user?.role).toBe("user");
    expect(user?.content.startsWith(`${DATA_BEGIN}\n{`)).toBe(true);
    expect(user?.content.endsWith(`}\n${DATA_END}`)).toBe(true);
  });

  it("does not let data end the data block", () => {
    const [, user] = buildEnvelope(task, schema, data);
    const lines = user?.content.split("\n") ?? [];
    expect(lines.filter((line) => line === DATA_BEGIN)).toHaveLength(1);
    expect(lines.filter((line) => line === DATA_END)).toHaveLength(1);
    expect(lines.at(-1)).toBe(DATA_END);
  });

  it("marks truncated data and renders the rest as JSON", () => {
    expect(JSON.parse(renderData(data))).toEqual({
      fields: data.fields,
      options: data.options,
      sources: data.sources,
    });
    expect(JSON.parse(renderData({ ...data, truncated: true }))).toMatchObject({ truncated: true });
  });

  it("joins the messages into the text for the audit log", () => {
    expect(
      messagesAsText([
        { role: "system", content: "rules" },
        { role: "user", content: "data" },
      ]),
    ).toBe("### system\nrules\n\n### user\ndata");
  });
});

describe("tasks", () => {
  const base = { id: "t", version: "1", instructions: "Do.", fields: ["a"] };

  it("freezes a valid task", () => {
    const task = defineProposalTask(base);
    expect(Object.isFrozen(task)).toBe(true);
    expect(Object.isFrozen(task.fields)).toBe(true);
    expect(task.schema).toBe(proposalSchema);
  });

  it.each([
    ["an empty id", { ...base, id: "" }],
    ["an id with spaces", { ...base, id: "my task" }],
    ["an empty version", { ...base, version: "" }],
    ["empty instructions", { ...base, instructions: "  " }],
    ["duplicate fields", { ...base, fields: ["a", "a"] }],
    ["an empty field name", { ...base, fields: [""] }],
  ])("rejects %s", (_, task) => {
    expect(() => defineProposalTask(task)).toThrow(GateConfigError);
  });

  it("accepts any zod schema", () => {
    const task = defineTask({ ...base, schema: z.strictObject({ ok: z.boolean() }) });
    expect(task.references).toBeUndefined();
  });
});

describe("step 6 – response check", () => {
  const context = {
    schema: proposalSchema,
    references: proposalReferences,
    options: [
      { id: "A", selectable: true },
      { id: "C", selectable: false },
    ],
    sources: [{ id: "S1" }, { id: "S2" }],
    originals: ["192.0.2.7", "db01.internal.example", "abc"],
  };
  const valid = {
    summary: "The certificate expires.",
    proposal: { optionId: "A", rationale: "Cause unknown." },
    sources: ["S1"],
  };
  const check = (answer: unknown) =>
    validateResponse(typeof answer === "string" ? answer : JSON.stringify(answer), context);

  it("accepts a valid answer, also inside a code fence and with no option", () => {
    expect(check(valid)).toEqual({ ok: true, answer: valid });
    expect(check(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``).ok).toBe(true);
    expect(check(`\`\`\`\n${JSON.stringify(valid)}\n\`\`\``).ok).toBe(true);
    expect(
      check({ ...valid, proposal: { optionId: null, rationale: "Not enough data." } }).ok,
    ).toBe(true);
    expect(check({ ...valid, summary: "Placeholders such as [IP-1] may be repeated." }).ok).toBe(
      true,
    );
  });

  it("rejects an answer with a redacted value – in any spelling", () => {
    const leak = (summary: string) => check({ ...valid, summary });
    expect(leak("Address 192.0.2.7 affected.")).toMatchObject({ violation: "leaked_value" });
    expect(leak("Host DB01.INTERNAL.EXAMPLE affected.")).toMatchObject({
      violation: "leaked_value",
    });
    expect(leak("Address 192.0.\u{200B}2.7 affected.")).toMatchObject({
      violation: "leaked_value",
    });
    expect(leak("Address １９２.0.2.7 affected.")).toMatchObject({ violation: "leaked_value" });
    // Escaped inside the JSON text: only visible after parsing.
    const escaped = JSON.stringify(valid).replace(
      "The certificate expires.",
      "Address \\u0031\\u0039\\u0032.0.2.7",
    );
    expect(escaped).not.toContain("192.0.2.7");
    expect(check(escaped)).toMatchObject({ violation: "leaked_value" });
    // As a key instead of a value.
    expect(check({ ...valid, "192.0.2.7": true })).toMatchObject({ violation: "leaked_value" });
    // Even where JSON parsing would fail anyway.
    expect(check("plain text with 192.0.2.7")).toMatchObject({ violation: "leaked_value" });
  });

  it("does not search for very short values", () => {
    expect(check({ ...valid, summary: "abc is fine" }).ok).toBe(true);
  });

  it("rejects what is not JSON", () => {
    expect(check("I recommend option A.")).toMatchObject({
      ok: false,
      violation: "not_json",
      issues: [],
    });
    expect(check("")).toMatchObject({ violation: "not_json" });
  });

  it("rejects what does not match the schema and names only paths", () => {
    const result = check({
      summary: "",
      proposal: { optionId: "A", rationale: "x", extra: 1 },
      sources: ["S1", 2],
      measure: "restart everything",
    });
    expect(result).toMatchObject({ ok: false, violation: "schema" });
    if (result.ok) return;
    expect(result.issues).toEqual(
      expect.arrayContaining(["summary", "proposal", "sources.1", "(answer)"]),
    );
    expect(JSON.stringify(result)).not.toContain("restart everything");
    expect(check([valid])).toMatchObject({ violation: "schema", issues: ["(answer)"] });
    expect(check(null)).toMatchObject({ violation: "schema" });
  });

  it("hides path segments that could carry answer content", () => {
    const result = validateResponse(JSON.stringify({ map: { "rm -rf / now": 1 } }), {
      ...context,
      schema: z.object({ map: z.record(z.string(), z.string()) }),
      references: undefined,
    });
    expect(result).toMatchObject({ violation: "schema", issues: ["map.?"] });
  });

  it("rejects options that do not exist or are not selectable", () => {
    const propose = (optionId: string) =>
      check({ ...valid, proposal: { optionId, rationale: "x" } });
    expect(propose("Z")).toMatchObject({ violation: "unknown_option" });
    expect(propose("C")).toMatchObject({ violation: "unselectable_option" });
    expect(JSON.stringify(propose("Z"))).not.toContain('"Z"');
  });

  it("rejects sources that were not part of the data", () => {
    expect(check({ ...valid, sources: ["S1", "S999"] })).toMatchObject({
      violation: "unknown_source",
    });
    expect(check({ ...valid, sources: [] }).ok).toBe(true);
  });

  it("checks only the schema if the task names no references", () => {
    const result = validateResponse(JSON.stringify({ ...valid, sources: ["S999"] }), {
      ...context,
      references: undefined,
    });
    expect(result.ok).toBe(true);
  });
});
