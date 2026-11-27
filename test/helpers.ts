import {
  allowlistPolicy,
  createGate,
  defineProposalTask,
  memoryAuditLog,
  simulatorAdapter,
  type GateConfig,
  type GateInput,
  type LlmPort,
  type LlmRequest,
  type MemoryAuditLog,
  type proposalSchema,
  type RunRecord,
  type TaskDefinition,
} from "../src/index.js";
import type { z } from "zod";

/** Values the model must never see. Addresses are from the documentation ranges of RFC 5737. */
export const SECRETS = {
  ip: "192.0.2.7",
  email: "ops@customer.example",
  token: ["tok", "TEST", "fixture123"].join("_"),
  password: "Summer2026!secret",
  host: "db01.internal.example",
  name: "Example Customer Ltd",
} as const;

export const TASK = defineProposalTask({
  id: "triage",
  version: "2",
  instructions: "Summarise the situation and propose at most one of the options.",
  fields: ["what", "why"],
});

export const INPUT: GateInput<string> = {
  subject: "internal",
  data: {
    what: `The certificate of the portal of ${SECRETS.name} expires soon.`,
    why: "After expiry, browsers show a security warning.",
    undeclared: "never-sent",
  },
  options: [
    { id: "A", label: "Check the renewal and fix the cause" },
    { id: "B", label: "Renew the credentials" },
    { id: "C", label: "Replace the certificate by hand", selectable: false },
  ],
  sources: [
    { id: "S1", title: "Certificate expiry", text: "Valid until 30 January, 12:00." },
    {
      id: "S2",
      title: "Automatic renewal failed",
      text: [
        `03:00:01 INFO connecting to ${SECRETS.ip} (${SECRETS.host})`,
        `03:00:02 DEBUG token=${SECRETS.token} password="${SECRETS.password}"`,
        `03:00:03 ERROR 401 Unauthorized, notified ${SECRETS.email}`,
      ].join("\n"),
    },
  ],
  denylist: [SECRETS.name],
};

export const VALID_ANSWER = {
  summary: "The certificate expires soon and the automatic renewal has failed.",
  proposal: { optionId: "A", rationale: "The cause of the failure is not established yet." },
  sources: ["S1", "S2"],
};

export const NOW = new Date("2026-01-05T08:00:00.000Z");

export interface Recording {
  readonly llm: LlmPort;
  readonly calls: { request: LlmRequest; signal: AbortSignal }[];
}

/** Wraps an adapter and notes every call. */
export function recording(port: LlmPort = simulatorAdapter()): Recording {
  const calls: Recording["calls"] = [];
  return {
    calls,
    llm: {
      provider: port.provider,
      model: port.model,
      ...(port.simulated !== undefined && { simulated: port.simulated }),
      complete(request, signal) {
        calls.push({ request, signal });
        return port.complete(request, signal);
      },
    },
  };
}

/** An adapter that answers with a fixed text. */
export const answering = (answer: unknown): LlmPort => simulatorAdapter({ respond: () => answer });

/** A gate with test defaults. Pass a `task` to use another schema than the proposal schema. */
export function setup<TSchema extends z.ZodType = typeof proposalSchema>(
  overrides: Partial<GateConfig<string, TSchema>> = {},
) {
  const audit: MemoryAuditLog = memoryAuditLog();
  const recorded = recording(overrides.llm);
  let tick = 0;
  const gate = createGate<string, TSchema>({
    policy: allowlistPolicy({ allow: ["internal"] }),
    // Without an override, TSchema is the proposal schema – the default of the type parameter.
    task: TASK as unknown as TaskDefinition<TSchema>,
    audit,
    // Every reading of the clock is 5 ms later than the one before.
    clock: () => new Date(NOW.getTime() + 5 * tick++),
    newId: () => "run-1",
    ...overrides,
    llm: recorded.llm,
  });
  const runRecord = (): RunRecord => {
    const record = audit.entries().find((entry) => entry.kind === "run");
    if (!record) throw new Error("no run record");
    return record;
  };
  return { gate, audit, calls: recorded.calls, runRecord };
}

export function expectNothingSecret(value: unknown): void {
  const text = JSON.stringify(value);
  for (const secret of Object.values(SECRETS)) {
    if (text.includes(secret)) throw new Error(`unredacted value: ${secret}`);
  }
  if (/customer|never-sent/i.test(text)) throw new Error("part of an unredacted value");
}
