import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  allowlistPolicy,
  createGate,
  DATA_BEGIN,
  DecisionError,
  defineTask,
  DeviationNotJustifiedError,
  ENVELOPE_VERSION,
  GateConfigError,
  LlmError,
  memoryAuditLog,
  proposalReferences,
  proposalSchema,
  simulatorAdapter,
  type GateInput,
  type LlmPort,
} from "../src/index.js";
import {
  answering,
  expectNothingSecret,
  INPUT,
  NOW,
  SECRETS,
  setup,
  TASK,
  VALID_ANSWER,
} from "./helpers.js";

describe("gate: a run that succeeds", () => {
  it("returns the checked answer as a proposal", async () => {
    const { gate } = setup({ llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);

    expect(result).toMatchObject({
      status: "proposal",
      runId: "run-1",
      task: { id: "triage", version: "2" },
      proposal: VALID_ANSWER,
      proposedOptionId: "A",
      citedSourceIds: ["S1", "S2"],
      truncated: false,
      audited: true,
    });
  });

  it("shows in every result that the simulator is not a real AI", async () => {
    const { gate, runRecord } = setup();
    const result = await gate.run(INPUT);

    expect(result.status).toBe("proposal");
    if (result.status !== "proposal") return;
    expect(result.llm).toEqual({ provider: "simulator", model: "simulator", simulated: true });
    expect(result.proposal.summary).toMatch(/no real AI/);
    expect(runRecord().llm).toEqual(result.llm);
  });

  it("marks a real adapter as not simulated", async () => {
    const real: LlmPort = {
      provider: "acme",
      model: "acme-1",
      complete: () => Promise.resolve({ text: JSON.stringify(VALID_ANSWER) }),
    };
    const { gate } = setup({ llm: real });
    const result = await gate.run(INPUT);
    expect(result).toMatchObject({ llm: { provider: "acme", model: "acme-1", simulated: false } });
  });

  it("sends only declared fields, redacted", async () => {
    const { gate, calls } = setup();
    await gate.run(INPUT);

    expect(calls).toHaveLength(1);
    const { request } = calls[0]!;
    expectNothingSecret(request);
    expect(request.task).toEqual({ id: "triage", version: "2" });
    expect(request.data["~redacted"]).toBe(true);
    expect(Object.keys(request.data.fields)).toEqual(["what", "why"]);
    expect(request.data.fields["what"]).toBe(
      "The certificate of the portal of [NAME-1] expires soon.",
    );
    expect(request.data.options).toEqual([
      { id: "A", label: "Check the renewal and fix the cause", selectable: true },
      { id: "B", label: "Renew the credentials", selectable: true },
      { id: "C", label: "Replace the certificate by hand", selectable: false },
    ]);
    // Placeholders are numbered in the order of discovery: quoted values are found first.
    expect(request.data.sources[1]?.text).toBe(
      [
        "03:00:01 INFO connecting to [IP-1] ([HOST-1])",
        '03:00:02 DEBUG token=[SECRET-2] password="[SECRET-1]"',
        "03:00:03 ERROR 401 Unauthorized, notified [EMAIL-1]",
      ].join("\n"),
    );
    expect(request.responseSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(request.responseSchema).not.toHaveProperty("$schema");
    expect(request.maxOutputTokens).toBe(1024);
  });

  it("redacts nested values and nested keys of a field", async () => {
    const task = defineTask({ ...TASK, fields: ["details"] });
    const { gate, calls } = setup({ task });
    await gate.run({
      ...INPUT,
      data: { details: { hosts: [SECRETS.host, 3, true, null], [SECRETS.ip]: "reachable" } },
    });
    expect(calls[0]?.request.data.fields).toEqual({
      details: { hosts: ["[HOST-1]", 3, true, null], "[IP-1]": "reachable" },
    });
  });

  it("writes an audit record of exactly what the model saw", async () => {
    const { gate, calls, runRecord } = setup({ llm: answering(VALID_ANSWER) });
    await gate.run(INPUT);

    const { request } = calls[0]!;
    const record = runRecord();
    expect(record).toEqual({
      kind: "run",
      runId: "run-1",
      time: NOW.toISOString(),
      durationMs: 5,
      task: { id: "triage", version: "2", envelope: ENVELOPE_VERSION },
      status: "proposal",
      llm: { provider: "simulator", model: "simulator", simulated: true },
      sentText: `### system\n${request.messages[0]!.content}\n\n### user\n${request.messages[1]!.content}`,
      sentMessages: request.messages,
      redactions: { name: 1, ip: 1, host: 1, secret: 2, email: 1 },
      omittedFields: 1,
      truncated: false,
      validation: { ok: true },
    });
    expect(record.sentText).toContain(DATA_BEGIN);
    expectNothingSecret(record);
  });

  it("restores placeholders locally, without exposing the mapping", async () => {
    const { gate } = setup({
      llm: answering({ ...VALID_ANSWER, summary: "Host [HOST-1] at [IP-1] is affected." }),
    });
    const result = await gate.run(INPUT);

    expect(result.status).toBe("proposal");
    if (result.status !== "proposal") return;
    expect(result.restore(result.proposal.summary)).toBe(
      `Host ${SECRETS.host} at ${SECRETS.ip} is affected.`,
    );
    expectNothingSecret(result);
  });

  it("uses the system clock and random ids by default", async () => {
    const audit = memoryAuditLog();
    const gate = createGate({
      policy: allowlistPolicy({ allow: ["internal"] }),
      task: TASK,
      llm: simulatorAdapter(),
      audit,
    });
    const before = Date.now();
    const result = await gate.run(INPUT);
    expect(result.runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(audit.entries()[0]!.time)).toBeGreaterThanOrEqual(before);
  });

  it("works without options, sources and references", async () => {
    const task = defineTask({
      id: "classify",
      version: "1",
      instructions: "Classify.",
      fields: ["text"],
      schema: z.strictObject({ label: z.enum(["a", "b"]) }),
    });
    const { gate } = setup({ task, llm: answering({ label: "a" }) });
    const result = await gate.run({ subject: "internal", data: { text: "hello" } });
    expect(result).toMatchObject({
      status: "proposal",
      proposal: { label: "a" },
      proposedOptionId: null,
      citedSourceIds: [],
    });
  });
});

describe("gate: blocked – nothing is sent", () => {
  const expectBlocked = async (
    run: ReturnType<typeof setup>,
    input: GateInput<string>,
    reason: string,
  ) => {
    const result = await run.gate.run(input);
    expect(result).toMatchObject({ status: "blocked", reason, audited: true });
    expect(run.calls).toHaveLength(0);
    expect(run.runRecord()).toMatchObject({
      status: "blocked",
      reason,
      llm: null,
      sentText: null,
      sentMessages: null,
      redactions: null,
      validation: null,
    });
    expectNothingSecret({ result, record: run.runRecord() });
    return result;
  };

  it("blocks what the policy does not release", async () => {
    const result = await expectBlocked(setup(), { ...INPUT, subject: "restricted" }, "policy");
    expect(result).toMatchObject({ message: expect.stringMatching(/not on the allowlist/) });
  });

  it("blocks when the policy throws or answers nonsense", async () => {
    await expectBlocked(
      setup({
        policy: () => {
          throw new Error(`cannot classify ${SECRETS.host}`);
        },
      }),
      INPUT,
      "policy_error",
    );
    await expectBlocked(setup({ policy: () => null as never }), INPUT, "policy_error");
    await expectBlocked(setup({ policy: () => ({ allowed: "yes" }) as never }), INPUT, "policy");
  });

  it("redacts and shortens the reason a policy gives", async () => {
    const run = setup({
      policy: () => ({
        allowed: false,
        reason: `${SECRETS.host} is protected. ${"x".repeat(400)}`,
      }),
    });
    const result = await expectBlocked(run, INPUT, "policy");
    expect(result).toMatchObject({ message: expect.stringMatching(/^\[HOST-1\] is protected/) });
    expect(result.status === "blocked" && result.message.length).toBe(300);
  });

  it.each([
    ["data that is not an object", { data: "text" as never }],
    ["a field that is not plain data", { data: { what: () => 1 } }],
    ["an option id with unusual characters", { options: [{ id: "A B", label: "x" }] }],
    ["an option id that looks like data", { options: [{ id: SECRETS.host, label: "x" }] }],
    [
      "duplicate option ids",
      {
        options: [
          { id: "A", label: "x" },
          { id: "A", label: "y" },
        ],
      },
    ],
    ["an option without a label", { options: [{ id: "A" } as never] }],
    ["options that are not a list", { options: "A" as never }],
    ["an option that is not an object", { options: [null as never] }],
    [
      "duplicate source ids",
      {
        sources: [
          { id: "S1", title: "x" },
          { id: "S1", title: "y" },
        ],
      },
    ],
    ["a source without a title", { sources: [{ id: "S1" } as never] }],
    ["a source text that is not text", { sources: [{ id: "S1", title: "x", text: 1 as never }] }],
    ["a denylist entry that is not text", { denylist: [1 as never] }],
  ])("blocks %s", async (_, change) => {
    await expectBlocked(setup(), { ...INPUT, ...change }, "invalid_input");
  });

  it("blocks data that is too large even without sources", async () => {
    const run = setup({ maxDataChars: 400 });
    await expectBlocked(run, { ...INPUT, data: { what: "x".repeat(500) } }, "input_too_large");
    expect(run.runRecord().omittedFields).toBe(0);
  });

  it("reports a blocked run as not audited if the audit log fails", async () => {
    const { gate } = setup({
      audit: {
        append: () => {
          throw new Error("disk full");
        },
      },
    });
    expect(await gate.run({ ...INPUT, subject: "restricted" })).toMatchObject({
      status: "blocked",
      audited: false,
    });
  });
});

describe("gate: size limit", () => {
  const big: GateInput<string> = {
    ...INPUT,
    sources: [
      { id: "S1", title: "Short", text: "fits" },
      { id: "S2", title: "Long", text: `from ${SECRETS.ip}: ${"lorem ".repeat(200)}` },
      { id: "S3", title: "Also long", text: "ipsum ".repeat(200) },
    ],
  };

  it("drops sources from the end and says so", async () => {
    const { gate, calls, runRecord } = setup({
      maxDataChars: 900,
      llm: answering({ ...VALID_ANSWER, sources: ["S1"] }),
    });
    const result = await gate.run(big);

    expect(result).toMatchObject({ status: "proposal", truncated: true });
    const { data, messages } = calls[0]!.request;
    expect(data.truncated).toBe(true);
    expect(data.sources.map((source) => source.id)).toEqual(["S1"]);
    expect(messages[1]?.content).toContain('"truncated": true');
    expect(runRecord()).toMatchObject({ truncated: true, redactions: { ip: 1 } });
  });

  it("does not accept a citation of a dropped source", async () => {
    const { gate } = setup({ maxDataChars: 900, llm: answering(VALID_ANSWER) });
    expect(await gate.run(big)).toMatchObject({ status: "failed", detail: "unknown_source" });
  });
});

describe("gate: failed – nothing partial is kept", () => {
  it.each([
    ["unknown_option", { fault: "unknown_option" }],
    ["unselectable_option", { fault: "unselectable_option" }],
    ["unknown_source", { fault: "unknown_source" }],
    ["leaked_value", { fault: "leaked_value", leakedValue: SECRETS.ip }],
    ["not_json", { fault: "not_json" }],
    ["schema", { fault: "schema_violation" }],
  ] as const)("discards an answer with the violation %s as a whole", async (violation, fault) => {
    const { gate, runRecord } = setup({ llm: simulatorAdapter(fault) });
    const result = await gate.run(INPUT);

    expect(result).toMatchObject({
      status: "failed",
      reason: "invalid_response",
      detail: violation,
      audited: true,
      llm: { simulated: true },
    });
    expect(result).not.toHaveProperty("proposal");
    expect(result).not.toHaveProperty("restore");
    const record = runRecord();
    expect(record).toMatchObject({
      status: "failed",
      reason: "invalid_response",
      detail: violation,
      validation: { ok: false, violation },
    });
    expect(record.message).toBe(result.status === "failed" ? result.message : "");
    expect(record.rejectedResponseRedacted).toEqual(expect.any(String));
    expectNothingSecret({ result, record });
  });

  it("stores a discarded answer only redacted and shortened", async () => {
    const leak = `Password is ${SECRETS.password}, host ${SECRETS.host}. ${"x ".repeat(2000)}`;
    const { gate, runRecord } = setup({ llm: answering(leak) });
    await gate.run(INPUT);

    const stored = runRecord().rejectedResponseRedacted;
    expect(stored).toMatch(/^Password is \[SECRET-1\], host \[HOST-1\]\./);
    expect(stored).toHaveLength(2000);
    expect(runRecord().validation).toEqual({ ok: false, violation: "leaked_value" });
  });

  it("names the offending fields of a schema violation, never their content", async () => {
    const { gate, runRecord } = setup({ llm: answering({ ...VALID_ANSWER, summary: 42 }) });
    await gate.run(INPUT);
    expect(runRecord().validation).toEqual({ ok: false, violation: "schema", issues: ["summary"] });
  });

  it("reports the time limit and aborts the call", async () => {
    const { gate, calls, runRecord } = setup({
      llm: simulatorAdapter({ fault: "hang" }),
      timeoutMs: 20,
    });
    const result = await gate.run(INPUT);

    expect(result).toMatchObject({ status: "failed", reason: "timeout", detail: "timeout" });
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(runRecord()).toMatchObject({ reason: "timeout", validation: null });
    expect(runRecord()).not.toHaveProperty("rejectedResponseRedacted");
    expect(runRecord().sentText).toContain(DATA_BEGIN);
  });

  it("holds the time limit even if the adapter ignores the signal", async () => {
    const stubborn: LlmPort = {
      provider: "acme",
      model: "acme-1",
      complete: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ text: JSON.stringify(VALID_ANSWER) });
          }, 200);
        }),
    };
    const { gate } = setup({ llm: stubborn, timeoutMs: 20 });
    expect(await gate.run(INPUT)).toMatchObject({ status: "failed", reason: "timeout" });
  });

  it("stops when the caller aborts – before or during the call", async () => {
    const early = setup();
    expect(await early.gate.run(INPUT, { signal: AbortSignal.abort() })).toMatchObject({
      status: "failed",
      reason: "aborted",
    });
    expect(early.calls).toHaveLength(0);

    const late = setup({ llm: simulatorAdapter({ fault: "hang" }) });
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 10);
    expect(await late.gate.run(INPUT, { signal: controller.signal })).toMatchObject({
      status: "failed",
      reason: "aborted",
    });
    expect(late.calls[0]?.signal.aborted).toBe(true);
  });

  it("passes on only the kind of a provider error, never its text", async () => {
    const { gate, runRecord } = setup({ llm: simulatorAdapter({ fault: "provider_error" }) });
    expect(await gate.run(INPUT)).toMatchObject({
      status: "failed",
      reason: "provider_error",
      detail: "unavailable",
      message: "Provider unavailable",
    });
    expect(runRecord().validation).toBeNull();
  });

  it.each([
    ["an adapter that throws something else", () => Promise.reject(new Error(SECRETS.token))],
    [
      "an adapter that throws synchronously",
      () => {
        throw new TypeError(SECRETS.token);
      },
    ],
  ])("treats %s as an unknown failure", async (_, complete) => {
    const { gate, runRecord } = setup({ llm: { provider: "acme", model: "acme-1", complete } });
    const result = await gate.run(INPUT);
    expect(result).toMatchObject({ status: "failed", reason: "provider_error", detail: "unknown" });
    expectNothingSecret({ result, record: runRecord() });
  });

  it("treats an answer without text as empty", async () => {
    const { gate } = setup({
      llm: {
        provider: "acme",
        model: "acme-1",
        complete: () => Promise.resolve({ text: undefined as never }),
      },
    });
    expect(await gate.run(INPUT)).toMatchObject({ reason: "provider_error", detail: "empty" });
  });

  it("hands out no proposal without an audit record", async () => {
    const { gate } = setup({
      llm: answering(VALID_ANSWER),
      audit: { append: () => Promise.reject(new Error("database down")) },
    });
    const result = await gate.run(INPUT);
    expect(result).toMatchObject({ status: "failed", reason: "audit_failed", audited: false });
    expect(result).not.toHaveProperty("proposal");
  });

  it("keeps a failure a failure if the audit log fails too", async () => {
    const { gate } = setup({
      llm: simulatorAdapter({ fault: "not_json" }),
      audit: { append: () => Promise.reject(new Error("database down")) },
    });
    expect(await gate.run(INPUT)).toMatchObject({
      status: "failed",
      reason: "invalid_response",
      audited: false,
    });
  });

  it("fails closed on unexpected errors and still records what was sent", async () => {
    const task = defineTask({
      ...TASK,
      schema: proposalSchema,
      references: {
        ...proposalReferences,
        sources: () => {
          throw new Error(`boom ${SECRETS.token}`);
        },
      },
    });
    const { gate, runRecord } = setup({ task, llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);

    expect(result).toMatchObject({ status: "failed", reason: "internal_error", audited: true });
    expect(runRecord()).toMatchObject({ reason: "internal_error", llm: { model: "simulator" } });
    expect(runRecord().sentText).toContain(DATA_BEGIN);
    expectNothingSecret({ result, record: runRecord() });
  });

  it("fails closed if not even an id can be drawn", async () => {
    const { gate, runRecord } = setup({
      newId: () => {
        throw new Error("no entropy");
      },
    });
    expect(await gate.run(INPUT)).toMatchObject({
      status: "failed",
      reason: "internal_error",
      runId: "unknown",
    });
    expect(runRecord()).toMatchObject({ llm: null, sentText: null });
  });
});

describe("gate: configuration", () => {
  const base = {
    policy: allowlistPolicy({ allow: ["internal"] }),
    task: TASK,
    llm: simulatorAdapter(),
    audit: memoryAuditLog(),
  };

  it.each([
    ["timeoutMs", { timeoutMs: 0 }],
    ["timeoutMs", { timeoutMs: Number.NaN }],
    ["maxDataChars", { maxDataChars: -1 }],
    ["maxOutputTokens", { maxOutputTokens: Infinity }],
  ])("rejects an invalid %s", (name, change) => {
    expect(() => createGate({ ...base, ...change })).toThrow(new RegExp(name));
  });

  it("rejects invalid redaction rules when the gate is created", () => {
    const rule = { category: "x", placeholder: "bad label", pattern: /x/ };
    expect(() => createGate({ ...base, redaction: { extraRules: [rule] } })).toThrow(
      GateConfigError,
    );
  });

  it("rejects a schema that cannot be expressed as JSON Schema", () => {
    const task = defineTask({
      id: "length",
      version: "1",
      instructions: "Count.",
      fields: [],
      schema: z.string().transform((value) => value.length),
    });
    expect(() => createGate({ ...base, task })).toThrow(/JSON Schema/);
  });

  it("applies the gate's own redaction rules and denylist", async () => {
    const { gate, calls } = setup({
      redaction: {
        extraRules: [{ category: "ticket", placeholder: "TICKET", pattern: /\bTCK-\d+\b/ }],
        denylist: ["Project Falcon"],
      },
    });
    await gate.run({ ...INPUT, data: { what: "TCK-4711 for project falcon", why: "-" } });
    expect(calls[0]?.request.data.fields["what"]).toBe("[TICKET-1] for [NAME-1]");
  });

  it("passes limits on to the adapter", async () => {
    const { gate, calls } = setup({ maxOutputTokens: 256 });
    await gate.run(INPUT);
    expect(calls[0]?.request.maxOutputTokens).toBe(256);
  });
});

describe("gate: the human decides", () => {
  it("records a decision that follows the proposal, without a justification", async () => {
    const { gate, audit } = setup({ llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);
    const record = await gate.decide(result, { optionId: "A", decidedBy: "operator-7" });

    expect(record).toEqual({
      kind: "decision",
      runId: "run-1",
      time: expect.any(String) as string,
      task: { id: "triage", version: "2", envelope: ENVELOPE_VERSION },
      proposedOptionId: "A",
      chosenOptionId: "A",
      deviates: false,
      decidedBy: "operator-7",
    });
    expect(audit.entries().map((entry) => entry.kind)).toEqual(["run", "decision"]);
  });

  it("demands a justification for a deviation", async () => {
    const { gate, audit } = setup({ llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);

    await expect(gate.decide(result, { optionId: "B" })).rejects.toThrow(
      DeviationNotJustifiedError,
    );
    await expect(gate.decide(result, { optionId: null, justification: "  " })).rejects.toThrow(
      DeviationNotJustifiedError,
    );
    expect(audit.entries()).toHaveLength(1);
  });

  it("records the justification redacted – also values without their context", async () => {
    const { gate } = setup({ llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);
    const record = await gate.decide(result, {
      optionId: "B",
      justification: `The password ${SECRETS.password} on ${SECRETS.host} was already rotated.`,
    });

    expect(record).toMatchObject({
      proposedOptionId: "A",
      chosenOptionId: "B",
      deviates: true,
      justificationRedacted: "The password [SECRET-1] on [HOST-1] was already rotated.",
    });
    expect(record).not.toHaveProperty("decidedBy");
    expectNothingSecret(record);
  });

  it("asks the hook for the justification if none was given", async () => {
    const justifyDeviation = vi.fn(() => Promise.resolve("Renewal is already running."));
    const { gate } = setup({ llm: answering(VALID_ANSWER), justifyDeviation });
    const result = await gate.run(INPUT);

    const record = await gate.decide(result, { optionId: null });
    expect(justifyDeviation).toHaveBeenCalledWith({
      runId: "run-1",
      proposedOptionId: "A",
      chosenOptionId: null,
    });
    expect(record).toMatchObject({ deviates: true, justificationRedacted: expect.any(String) });

    justifyDeviation.mockClear();
    await gate.decide(result, { optionId: "A" });
    await gate.decide(result, { optionId: "B", justification: "Given directly." });
    expect(justifyDeviation).not.toHaveBeenCalled();
  });

  it("does not accept a hook that gives no reason", async () => {
    const { gate } = setup({ llm: answering(VALID_ANSWER), justifyDeviation: () => undefined });
    const result = await gate.run(INPUT);
    await expect(gate.decide(result, { optionId: "B" })).rejects.toThrow(
      DeviationNotJustifiedError,
    );
  });

  it("counts choosing an option as a deviation when the model proposed none", async () => {
    const none = { ...VALID_ANSWER, proposal: { optionId: null, rationale: "Not enough data." } };
    const { gate } = setup({ llm: answering(none) });
    const result = await gate.run(INPUT);
    await expect(gate.decide(result, { optionId: "A" })).rejects.toThrow(
      DeviationNotJustifiedError,
    );
    expect(await gate.decide(result, { optionId: null })).toMatchObject({ deviates: false });
  });

  it("accepts only selectable options of this run", async () => {
    const { gate } = setup({ llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);
    await expect(gate.decide(result, { optionId: "C" })).rejects.toMatchObject({
      name: "DecisionError",
      reason: "unknown_option",
    });
    await expect(gate.decide(result, { optionId: "Z" })).rejects.toThrow(DecisionError);
  });

  it("does not accept results it has not produced", async () => {
    const { gate } = setup({ llm: answering(VALID_ANSWER) });
    const result = await gate.run(INPUT);
    const copy = structuredClone({ ...result, restore: undefined }) as unknown as typeof result;
    await expect(gate.decide(copy, { optionId: "A" })).rejects.toMatchObject({
      reason: "unknown_result",
    });
    const other = setup({ llm: answering(VALID_ANSWER) });
    await expect(other.gate.decide(result, { optionId: "A" })).rejects.toThrow(DecisionError);
  });

  it("records decisions after failed and blocked runs, where nothing can deviate", async () => {
    const failed = setup({ llm: simulatorAdapter({ fault: "not_json" }) });
    const failedResult = await failed.gate.run(INPUT);
    const record = await failed.gate.decide(failedResult, {
      optionId: "B",
      justification: `seen on ${SECRETS.host}`,
    });
    expect(record).toMatchObject({ deviates: false, justificationRedacted: "seen on [HOST-1]" });
    expect(record).not.toHaveProperty("proposedOptionId");

    const blocked = setup();
    const blockedResult = await blocked.gate.run({ ...INPUT, subject: "restricted" });
    expect(
      await blocked.gate.decide(blockedResult, {
        optionId: "A",
        justification: `call ${SECRETS.email}`,
      }),
    ).toMatchObject({ deviates: false, justificationRedacted: "call [EMAIL-1]" });
    await expect(blocked.gate.decide(blockedResult, { optionId: "C" })).rejects.toThrow(
      DecisionError,
    );
  });

  it("reports a decision that could not be recorded", async () => {
    let calls = 0;
    const { gate } = setup({
      llm: answering(VALID_ANSWER),
      audit: {
        append: () => {
          calls += 1;
          if (calls > 1) throw new Error("database down");
        },
      },
    });
    const result = await gate.run(INPUT);
    await expect(gate.decide(result, { optionId: "A" })).rejects.toMatchObject({
      reason: "audit_failed",
    });
  });

  it("knows no deviation for tasks without options", async () => {
    const task = defineTask({
      id: "classify",
      version: "1",
      instructions: "Classify.",
      fields: ["text"],
      schema: z.strictObject({ label: z.string() }),
    });
    const { gate } = setup({ task, llm: answering({ label: "a" }) });
    const result = await gate.run({ subject: "internal", data: { text: "hello" } });
    expect(await gate.decide(result, { optionId: null })).toMatchObject({ deviates: false });
  });
});

describe("gate: errors of adapters", () => {
  it("accepts LlmError from any copy of the package by its kind", async () => {
    const { gate } = setup({
      llm: {
        provider: "acme",
        model: "acme-1",
        complete: () => Promise.reject(new LlmError("quota")),
      },
    });
    expect(await gate.run(INPUT)).toMatchObject({
      detail: "quota",
      message: "Provider rejected the call: quota or rate limit",
    });
  });
});
