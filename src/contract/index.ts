/**
 * Contract tests for adapters of the LLM port. Every adapter has to pass them – the ones in this
 * package and your own.
 *
 * The collection does not depend on a test runner. Each case is a name and an async function
 * that throws a {@link ContractViolation} if the adapter breaks the contract:
 *
 * ```ts
 * import { describe, it } from "vitest";
 * import { llmPortContract } from "@hedaris/ki-schleuse/contract";
 *
 * describe("my adapter", () => {
 *   for (const testCase of llmPortContract(setup)) it(testCase.name, testCase.run);
 * });
 * ```
 *
 * The cases never use the network. You supply adapters that are wired to a fake backend.
 *
 * @module
 */
import { memoryAuditLog } from "../audit/memory.js";
import type { RunRecord } from "../audit/types.js";
import { LLM_ERROR_MESSAGES } from "../errors.js";
import { createGate, type GateInput, type GateResult } from "../gate.js";
import { allowlistPolicy } from "../policy.js";
import { defineProposalTask, type Proposal } from "../task.js";
import type { LlmPort, LlmRequest } from "../types.js";

/** What you provide: your adapter, wired to a backend that behaves in three ways. */
export interface ContractSetup {
  /** An adapter whose backend answers with exactly this text as the model's answer. */
  respondingWith(text: string): LlmPort;
  /**
   * An adapter whose backend fails. `providerMessage` is the text the provider's error carries;
   * the contract checks that it does not come through.
   */
  failingWith(providerMessage: string): LlmPort;
  /** An adapter whose backend does not answer until the call is aborted. */
  hanging(): LlmPort;
  /** Time limit in milliseconds for cases that expect an answer. Default: 2,000. */
  readonly timeoutMs?: number;
}

export interface ContractCase {
  readonly name: string;
  /** Rejects with a {@link ContractViolation} if the adapter breaks the contract. */
  readonly run: () => Promise<void>;
}

/** Thrown by a contract case when the adapter breaks the contract. */
export class ContractViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractViolation";
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ContractViolation(message);
}

/** Values the model must never see and that must not appear in any result or record. */
const SECRETS = {
  ip: "192.0.2.7",
  ipv6: "2001:db8::17",
  email: "ops@customer.example",
  token: `tok_CONTRACT_fixture123`,
  password: "Summer2026!secret",
  url: "https://admin:hunter2@admin.customer.example/path",
  host: "db01.internal.example",
  name: "Example Customer Ltd",
  iban: "DE89 3704 0044 0532 0130 00",
  phone: "+49 30 1234567",
} as const;

const OMITTED_MARKER = "undeclared-field-content";
const PROVIDER_MARKER = "PROVIDER-MARKER-7f3a";
const PROVIDER_MESSAGE = `upstream said: bad key sk-${PROVIDER_MARKER} from 198.51.100.23`;

const INPUT: GateInput<string> = {
  subject: "internal",
  data: {
    what: `The certificate of the portal of ${SECRETS.name} expires on 30 January.`,
    why: "After expiry, browsers show a security warning.",
    note: OMITTED_MARKER,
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
        `03:00:01 INFO connecting to ${SECRETS.ip} and ${SECRETS.ipv6} (${SECRETS.host})`,
        `03:00:02 DEBUG token=${SECRETS.token} password="${SECRETS.password}"`,
        `03:00:03 ERROR 401 Unauthorized, notified ${SECRETS.email}, callback ${SECRETS.phone}`,
        `03:00:04 WARN falling back to ${SECRETS.url}, billing ${SECRETS.iban}`,
      ].join("\n"),
    },
  ],
  denylist: [SECRETS.name],
};

const VALID = {
  summary: "The certificate expires soon and the automatic renewal has failed.",
  proposal: { optionId: "A", rationale: "The cause of the failure is not established yet." },
  sources: ["S1", "S2"],
};

/** The kinds of invalid answers and what an adapter's backend returns for each. */
const INVALID_ANSWERS = {
  unknown_option: JSON.stringify({ ...VALID, proposal: { ...VALID.proposal, optionId: "Z" } }),
  unselectable_option: JSON.stringify({
    ...VALID,
    proposal: { ...VALID.proposal, optionId: "C" },
  }),
  unknown_source: JSON.stringify({ ...VALID, sources: ["S1", "S999"] }),
  leaked_value: JSON.stringify({ ...VALID, summary: `Affected address: ${SECRETS.ip}.` }),
  not_json: "I recommend checking the renewal.",
  schema: JSON.stringify({ ...VALID, measure: "restart" }),
} as const;

function assertNothingSecret(value: unknown, where: string): void {
  const text = JSON.stringify(value);
  for (const [kind, secret] of Object.entries(SECRETS)) {
    check(!text.includes(secret), `${where} contains an unredacted value (${kind}).`);
  }
  check(!/hunter2|customer/i.test(text), `${where} contains part of an unredacted value.`);
  check(!text.includes(OMITTED_MARKER), `${where} contains a field the task does not declare.`);
  check(!text.includes(PROVIDER_MARKER), `${where} contains text from the provider's error.`);
}

function isNeutralLlmError(error: unknown): error is Error & { kind: string } {
  return (
    error instanceof Error &&
    error.name === "LlmError" &&
    "kind" in error &&
    typeof error.kind === "string" &&
    Object.hasOwn(LLM_ERROR_MESSAGES, error.kind)
  );
}

interface Recorded {
  readonly port: LlmPort;
  readonly calls: { request: LlmRequest; signal: AbortSignal }[];
}

function recording(port: LlmPort): Recorded {
  const calls: Recorded["calls"] = [];
  return {
    calls,
    port: {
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

interface Outcome {
  readonly result: GateResult<Proposal>;
  readonly record: RunRecord;
  readonly calls: Recorded["calls"];
}

async function through(
  port: LlmPort,
  timeoutMs: number,
  subject = INPUT.subject,
): Promise<Outcome> {
  const audit = memoryAuditLog();
  const recorded = recording(port);
  const gate = createGate({
    policy: allowlistPolicy({ allow: ["internal"] }),
    task: defineProposalTask({
      id: "contract",
      version: "1",
      instructions: "Summarise the situation and propose at most one of the options.",
      fields: ["what", "why"],
    }),
    llm: recorded.port,
    audit,
    timeoutMs,
    clock: () => new Date("2026-01-05T08:00:00Z"),
    newId: () => "contract-run",
  });
  const result = await gate.run({ ...INPUT, subject });
  const record = audit.entries().find((entry) => entry.kind === "run");
  check(record, "The run was not written to the audit log.");
  return { result, record, calls: recorded.calls };
}

const sleep = (ms: number): Promise<"pending"> =>
  new Promise((resolve) => {
    setTimeout(() => {
      resolve("pending");
    }, ms);
  });

/**
 * The contract of the LLM port as a list of cases. Run every case; an adapter complies if none
 * of them throws.
 */
export function llmPortContract(setup: ContractSetup): ContractCase[] {
  const timeoutMs = setup.timeoutMs ?? 2_000;
  const valid = (): LlmPort => setup.respondingWith(JSON.stringify(VALID));
  const request = async (): Promise<LlmRequest> => {
    const { calls } = await through(valid(), timeoutMs);
    const call = calls[0];
    check(call, "The adapter was not called.");
    return call.request;
  };

  const cases: ContractCase[] = [
    {
      name: "names its provider and model",
      run: () => {
        const port = valid();
        check(typeof port.provider === "string" && port.provider !== "", "provider is empty.");
        check(typeof port.model === "string" && port.model !== "", "model is empty.");
        return Promise.resolve();
      },
    },
    {
      name: "is not called when the policy blocks",
      run: async () => {
        const { result, record, calls } = await through(valid(), timeoutMs, "restricted");
        check(result.status === "blocked", `Expected "blocked", got "${result.status}".`);
        check(calls.length === 0, "The adapter was called although the policy blocked.");
        check(record.sentText === null && record.llm === null, "The record claims a call.");
        assertNothingSecret({ result, record }, "The result of a blocked run");
      },
    },
    {
      name: "turns a valid answer into a proposal",
      run: async () => {
        const port = valid();
        const { result, record } = await through(port, timeoutMs);
        check(
          result.status === "proposal",
          `Expected "proposal", got "${result.status}" (${record.detail ?? "no detail"}).`,
        );
        check(result.proposal.summary === VALID.summary, "The answer text was changed.");
        check(result.proposedOptionId === "A", "The proposed option was not passed on.");
        check(result.llm.provider === port.provider, "The result names another provider.");
        check(result.llm.model === port.model, "The result names another model.");
        check(result.llm.simulated === (port.simulated === true), "The simulation mark is wrong.");
      },
    },
    {
      name: "receives redacted material only",
      run: async () => {
        const { calls } = await through(valid(), timeoutMs);
        check(calls.length === 1, `Expected exactly one call, got ${String(calls.length)}.`);
        const sent = calls[0]?.request;
        assertNothingSecret(sent, "The request");
        const text = sent?.messages.map((message) => message.content).join("\n") ?? "";
        for (const placeholder of ["[IP-1]", "[IP-2]", "[SECRET-1]", "[EMAIL-1]", "[NAME-1]"]) {
          check(text.includes(placeholder), `The request lacks the placeholder ${placeholder}.`);
        }
        check(text.includes("401 Unauthorized"), "Harmless content is missing from the request.");
      },
    },
    ...Object.entries(INVALID_ANSWERS).map(([violation, answer]): ContractCase => ({
      name: `has an invalid answer discarded as a whole (${violation})`,
      run: async () => {
        const { result, record } = await through(setup.respondingWith(answer), timeoutMs);
        check(result.status === "failed", `Expected "failed", got "${result.status}".`);
        check(result.reason === "invalid_response", `Unexpected reason "${result.reason}".`);
        check(result.detail === violation, `Expected "${violation}", got "${result.detail}".`);
        check(!("proposal" in result), "A discarded answer must leave nothing behind.");
        check(
          typeof record.rejectedResponseRedacted === "string" &&
            record.rejectedResponseRedacted !== "",
          "The record lacks the discarded answer (redacted).",
        );
        assertNothingSecret({ result, record }, "The result of a discarded answer");
      },
    })),
    {
      name: "reports provider failures as a neutral LlmError",
      run: async () => {
        const sent = await request();
        const port = setup.failingWith(PROVIDER_MESSAGE);
        const error: unknown = await port.complete(sent, new AbortController().signal).then(
          () => undefined,
          (reason: unknown) => reason,
        );
        check(error !== undefined, "The adapter answered although its backend failed.");
        check(isNeutralLlmError(error), "The adapter must reject with an LlmError.");
        check(error.cause === undefined, "The LlmError must not carry the original error.");
        const visible = `${error.message}\n${error.stack ?? ""}\n${JSON.stringify(error)}`;
        check(!visible.includes(PROVIDER_MARKER), "The provider's message came through.");
        check(!visible.includes("198.51.100.23"), "The provider's message came through.");

        const { result, record } = await through(port, timeoutMs);
        check(result.status === "failed", `Expected "failed", got "${result.status}".`);
        check(result.reason === "provider_error", `Unexpected reason "${result.reason}".`);
        check(record.rejectedResponseRedacted === undefined, "There was no answer to record.");
        assertNothingSecret({ result, record }, "The result of a failed call");
      },
    },
    {
      name: "stops when the signal aborts",
      run: async () => {
        const sent = await request();
        const controller = new AbortController();
        const pending = setup
          .hanging()
          .complete(sent, controller.signal)
          .then(
            () => "answered" as const,
            (reason: unknown) => reason,
          );
        setTimeout(() => {
          controller.abort();
        }, 10);
        const outcome = await Promise.race([pending, sleep(2_000)]);
        check(outcome !== "pending", "The call was still running 2 s after the abort.");
        check(outcome !== "answered", "A hanging backend must not produce an answer.");
        check(isNeutralLlmError(outcome), "After an abort the adapter must reject with LlmError.");
      },
    },
    {
      name: "is cut off by the time limit",
      run: async () => {
        const { result, record, calls } = await through(setup.hanging(), 50);
        check(result.status === "failed", `Expected "failed", got "${result.status}".`);
        check(result.reason === "timeout", `Unexpected reason "${result.reason}".`);
        check(calls[0]?.signal.aborted === true, "The signal was not aborted at the time limit.");
        check(record.validation === null, "There was no answer to check.");
        assertNothingSecret({ result, record }, "The result of a timed-out call");
      },
    },
    {
      name: "leaves an audit record of exactly what was sent",
      run: async () => {
        const port = valid();
        const { record, calls } = await through(port, timeoutMs);
        const sent = calls[0]?.request;
        check(sent, "The adapter was not called.");
        for (const message of sent.messages) {
          check(record.sentText?.includes(message.content), "The record lacks a sent message.");
        }
        check(
          JSON.stringify(record.sentMessages) === JSON.stringify(sent.messages),
          "The recorded messages differ from the sent ones.",
        );
        check(record.status === "proposal", `Unexpected status "${record.status}".`);
        check(record.llm?.model === port.model, "The record names another model.");
        check(record.omittedFields === 1, "The record does not count the omitted field.");
        check(record.rejectedResponseRedacted === undefined, "An accepted answer is not stored.");
        assertNothingSecret(record, "The audit record");
      },
    },
  ];
  return cases;
}
