import { z } from "zod";
import {
  REJECTED_RESPONSE_MAX_CHARS,
  type AuditEntry,
  type AuditLog,
  type DecisionRecord,
  type RunRecord,
} from "./audit/types.js";
import { buildEnvelope, ENVELOPE_VERSION, messagesAsText, renderData } from "./envelope.js";
import {
  DecisionError,
  DeviationNotJustifiedError,
  GateConfigError,
  LLM_ERROR_MESSAGES,
  LlmError,
  type LlmErrorKind,
} from "./errors.js";
import { NOT_RELEASED, type Policy } from "./policy.js";
import {
  createRedactor,
  type RedactionCounts,
  type Redactor,
  type RedactorOptions,
} from "./redaction/redactor.js";
import { selectDeclared } from "./select.js";
import type { TaskDefinition } from "./task.js";
import type {
  JsonObject,
  JsonValue,
  LlmInfo,
  LlmPort,
  LlmResponse,
  Message,
  RedactedData,
  RedactedOption,
  RedactedSource,
} from "./types.js";
import { validateResponse, type Violation } from "./validate.js";

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_DATA_CHARS = 6_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1_024;
const MAX_REASON_CHARS = 300;
const REFERENCE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

/** An option as the application supplies it. The id is sent verbatim; use neutral ids. */
export interface OptionInput {
  readonly id: string;
  readonly label: string;
  /** `false` shows the option to the model but forbids proposing it. Default: `true`. */
  readonly selectable?: boolean;
}

/** A source as the application supplies it. The id is sent verbatim; use neutral ids. */
export interface SourceInput {
  readonly id: string;
  readonly title: string;
  readonly text?: string;
}

export interface GateInput<TSubject> {
  /** What the policy decides on, e.g. an object with a protection class. */
  readonly subject: TSubject;
  /** The data. Only the fields the task declares are used. */
  readonly data: Readonly<Record<string, unknown>>;
  readonly options?: readonly OptionInput[];
  /** Sources in order of importance: if the data is too large, sources are dropped from the end. */
  readonly sources?: readonly SourceInput[];
  /** Additional terms that never go to the model in this run, e.g. the customer's name. */
  readonly denylist?: readonly string[];
}

export interface GateConfig<TSubject, TSchema extends z.ZodType> {
  readonly policy: Policy<TSubject>;
  readonly task: TaskDefinition<TSchema>;
  readonly llm: LlmPort;
  readonly audit: AuditLog;
  readonly redaction?: RedactorOptions;
  /** Time limit for the model call in milliseconds. Default: 20,000. */
  readonly timeoutMs?: number;
  /** Upper limit for the data block in characters. Default: 6,000. */
  readonly maxDataChars?: number;
  /** Upper limit for the answer in tokens, passed to the adapter. Default: 1,024. */
  readonly maxOutputTokens?: number;
  /** Source of the current time. Default: the system clock. */
  readonly clock?: () => Date;
  /** Source of run ids. Default: `crypto.randomUUID()`. */
  readonly newId?: () => string;
  /**
   * Hook "justify the deviation": called by `decide` when a human chooses something other than
   * the proposal and has not given a reason yet. Return the reason, e.g. after asking for it.
   */
  readonly justifyDeviation?: (
    deviation: Deviation,
  ) => string | undefined | Promise<string | undefined>;
}

export interface Deviation {
  readonly runId: string;
  readonly proposedOptionId: string | null;
  readonly chosenOptionId: string | null;
}

export type BlockReason = "policy" | "policy_error" | "invalid_input" | "input_too_large";
export type FailureReason =
  "timeout" | "aborted" | "provider_error" | "invalid_response" | "audit_failed" | "internal_error";

interface ResultBase {
  readonly runId: string;
  readonly task: { readonly id: string; readonly version: string };
  /** `true` if the run is in the audit log. A proposal is only handed out if it is. */
  readonly audited: boolean;
}

/** A checked answer. It is a proposal: the decision is made by a human, in the application. */
export interface ProposalResult<TAnswer> extends ResultBase {
  readonly status: "proposal";
  readonly proposal: TAnswer;
  /** The proposed option, or `null` if the answer proposes none. */
  readonly proposedOptionId: string | null;
  readonly citedSourceIds: readonly string[];
  /** Which model answered. `llm.simulated === true` means: no real AI was involved. */
  readonly llm: LlmInfo;
  readonly redactions: RedactionCounts;
  readonly truncated: boolean;
  /**
   * Puts original values back in place of placeholders, for showing the answer to the human who
   * may see the data. The mapping stays in this process; the function is not serialisable.
   */
  restore(text: string): string;
}

/** Nothing was sent to a model. */
export interface BlockedResult extends ResultBase {
  readonly status: "blocked";
  readonly reason: BlockReason;
  readonly message: string;
}

/** A model was called (or about to be), but there is no usable answer. Nothing partial is kept. */
export interface FailedResult extends ResultBase {
  readonly status: "failed";
  readonly reason: FailureReason;
  /** More precise code: the kind of provider error or the violation found. */
  readonly detail?: LlmErrorKind | Violation;
  readonly message: string;
  readonly llm: LlmInfo;
}

export type GateResult<TAnswer> = ProposalResult<TAnswer> | BlockedResult | FailedResult;

export interface DecisionInput {
  /** The option the human chose; `null` for "none of the options". */
  readonly optionId: string | null;
  /** Who decided. Stored as given – use a pseudonymous id, not a name or an address. */
  readonly decidedBy?: string;
  /** Why the human deviates from the proposal. Required when they do. */
  readonly justification?: string;
}

export interface Gate<TSubject, TAnswer> {
  /**
   * Runs the pipeline once. Never throws: every outcome – including errors – is a result with a
   * status, and everything that is not a checked answer is "blocked" or "failed".
   */
  run(
    input: GateInput<TSubject>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<GateResult<TAnswer>>;
  /**
   * Records the human's decision for a run. If it deviates from the proposal, a justification is
   * required: from the input, or from the `justifyDeviation` hook.
   *
   * @throws DeviationNotJustifiedError if the decision deviates and no reason is given.
   * @throws DecisionError if the result or option is unknown or the audit log fails.
   */
  decide(result: GateResult<TAnswer>, decision: DecisionInput): Promise<DecisionRecord>;
}

const BLOCK_MESSAGES: Record<Exclude<BlockReason, "policy">, string> = {
  policy_error: "The policy check itself failed. Nothing was sent.",
  invalid_input:
    "The input is not plain data, or an option or source id is invalid. Nothing was sent.",
  input_too_large: "The data exceeds the size limit even without sources. Nothing was sent.",
};

const FAILURE_MESSAGES = {
  timeout: "The model did not answer within the time limit.",
  aborted: "The call was aborted.",
  audit_failed: "The run could not be written to the audit log; the answer was discarded.",
  internal_error: "The run failed unexpectedly; nothing is passed on.",
} as const;

class TimeLimitExceeded extends Error {}
class AbortedByCaller extends Error {}

/** Calls the model with a time limit. The limit also holds if the adapter ignores the signal. */
async function withTimeLimit(
  call: (signal: AbortSignal) => Promise<LlmResponse>,
  timeoutMs: number,
  external: AbortSignal | undefined,
): Promise<LlmResponse> {
  if (external?.aborted) throw new AbortedByCaller();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeLimitExceeded());
    }, timeoutMs);
    onAbort = () => {
      controller.abort();
      reject(new AbortedByCaller());
    };
    external?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const answer = Promise.resolve().then(() => call(controller.signal));
    // If the limit wins the race, a late rejection of the adapter must not go unhandled.
    answer.catch(() => undefined);
    return await Promise.race([answer, limit]);
  } finally {
    clearTimeout(timer);
    if (onAbort) external?.removeEventListener("abort", onAbort);
  }
}

const isArray = (value: unknown): value is readonly JsonValue[] => Array.isArray(value);

/** Redacts every string of a JSON value, keys of nested objects included. */
function redactJson(value: JsonValue, redactor: Redactor): JsonValue {
  if (typeof value === "string") return redactor.redact(value);
  if (value === null || typeof value !== "object") return value;
  if (isArray(value)) return value.map((item) => redactJson(item, redactor));
  const result: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[redactor.redact(key)] = redactJson(entry, redactor);
  }
  return result;
}

/** An absent list is an empty list; anything that is not a list of objects is `undefined`. */
function asList<T extends object>(value: readonly T[] | undefined): readonly T[] | undefined {
  if (value === undefined) return [];
  const list: unknown = value;
  if (!Array.isArray(list)) return undefined;
  return list.every((item: unknown) => typeof item === "object" && item !== null)
    ? value
    : undefined;
}

function validIds(items: readonly { readonly id: unknown }[]): boolean {
  const ids = items.map((item) => item.id);
  return (
    ids.every((id) => typeof id === "string" && REFERENCE_ID.test(id)) &&
    new Set(ids).size === ids.length
  );
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new GateConfigError(`createGate: ${name} must be a positive number.`);
  }
  return value;
}

/** What a run had already built when it failed unexpectedly – for the audit record. */
interface Trace {
  sentText: string | null;
  sentMessages: readonly Message[] | null;
}

interface RunState {
  readonly runId: string;
  /** `undefined`: the run produced no proposal, so no decision can deviate from one. */
  readonly proposedOptionId: string | null | undefined;
  readonly selectableOptionIds: ReadonlySet<string>;
  redactKnown(text: string): string;
}

/**
 * Creates a gate: the only way an application should talk to a model.
 *
 * The pipeline is fail-closed. Each step either succeeds or ends the run:
 * 1. policy – released by allowlist, otherwise blocked,
 * 2. omission – only declared fields are passed on,
 * 3. redaction – values become placeholders; the mapping stays local,
 * 4. envelope – versioned instructions and a marked data block, kept apart,
 * 5. adapter – with a time limit, abortable, neutral errors,
 * 6. response check – all or nothing,
 * 7. audit log – exactly what the model saw,
 * 8. the result is a proposal; a human decides.
 *
 * @throws GateConfigError if the configuration is invalid.
 */
export function createGate<TSubject, TSchema extends z.ZodType>(
  config: GateConfig<TSubject, TSchema>,
): Gate<TSubject, z.output<TSchema>> {
  type Answer = z.output<TSchema>;
  const { policy, task, llm, audit } = config;
  const timeoutMs = positive(config.timeoutMs ?? DEFAULT_TIMEOUT_MS, "timeoutMs");
  const maxDataChars = positive(config.maxDataChars ?? DEFAULT_MAX_DATA_CHARS, "maxDataChars");
  const maxOutputTokens = positive(
    config.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    "maxOutputTokens",
  );
  const clock = config.clock ?? (() => new Date());
  const newId = config.newId ?? (() => globalThis.crypto.randomUUID());
  const redaction = config.redaction ?? {};
  // Fails early if a rule is invalid.
  createRedactor(redaction);

  let responseSchema: JsonObject;
  try {
    const { $schema: _dialect, ...schema } = JSON.parse(
      JSON.stringify(z.toJSONSchema(task.schema)),
    ) as Record<string, JsonValue>;
    responseSchema = schema;
  } catch {
    throw new GateConfigError(
      `Task "${task.id}": the schema cannot be expressed as JSON Schema (e.g. because of a transform).`,
    );
  }

  const taskRef = { id: task.id, version: task.version, envelope: ENVELOPE_VERSION };
  const llmInfo: LlmInfo = {
    provider: llm.provider,
    model: llm.model,
    simulated: llm.simulated === true,
  };
  const states = new WeakMap<object, RunState>();

  const write = async (entry: AuditEntry): Promise<boolean> => {
    try {
      await audit.append(entry);
      return true;
    } catch {
      return false;
    }
  };

  const runOnce = async (
    input: GateInput<TSubject>,
    signal: AbortSignal | undefined,
    runId: string,
    startedAt: Date,
    trace: Trace,
  ): Promise<GateResult<Answer>> => {
    const base = { runId, task: { id: task.id, version: task.version } };
    const elapsed = (): number => Math.max(0, clock().getTime() - startedAt.getTime());
    const recordBase = {
      kind: "run",
      runId,
      time: startedAt.toISOString(),
      task: taskRef,
    } as const;

    const blocked = async (
      reason: BlockReason,
      message: string,
      omittedFields = 0,
    ): Promise<GateResult<Answer>> => {
      const audited = await write({
        ...recordBase,
        durationMs: elapsed(),
        status: "blocked",
        reason,
        message,
        llm: null,
        sentText: null,
        sentMessages: null,
        redactions: null,
        omittedFields,
        truncated: false,
        validation: null,
      });
      const result: BlockedResult = { ...base, status: "blocked", reason, message, audited };
      const fresh = createRedactor(redaction);
      states.set(result, {
        runId,
        proposedOptionId: undefined,
        selectableOptionIds: new Set(
          (asList(input.options) ?? []).filter((o) => o.selectable !== false).map((o) => o.id),
        ),
        redactKnown: (text) => fresh.redactKnown(text),
      });
      return result;
    };

    // 1 – policy. Before anything else looks at the data.
    let released = false;
    let policyReason = BLOCK_MESSAGES.policy_error;
    let policyFailed = false;
    try {
      const decision = policy(input.subject);
      // Strictly `true`: a policy written in plain JavaScript might return something truthy.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare
      if (decision.allowed === true) {
        released = true;
      } else {
        const reason: unknown = decision.reason;
        policyReason = createRedactor(redaction)
          .redact(typeof reason === "string" && reason !== "" ? reason : NOT_RELEASED)
          .slice(0, MAX_REASON_CHARS);
      }
    } catch {
      policyFailed = true;
    }
    if (!released) return blocked(policyFailed ? "policy_error" : "policy", policyReason);

    // 2 – omission.
    const selection = selectDeclared(input.data, task.fields);
    const options = asList(input.options);
    const sources = asList(input.sources);
    if (
      !selection.ok ||
      !options ||
      !sources ||
      !validIds(options) ||
      !validIds(sources) ||
      !options.every((o) => typeof o.label === "string") ||
      !sources.every(
        (s) => typeof s.title === "string" && (s.text === undefined || typeof s.text === "string"),
      ) ||
      !(input.denylist ?? []).every((term) => typeof term === "string")
    ) {
      return blocked("invalid_input", BLOCK_MESSAGES.invalid_input);
    }

    // 3 – redaction. One redactor per run: the same value gets the same placeholder everywhere.
    const redactor = createRedactor({
      ...redaction,
      denylist: [...(redaction.denylist ?? []), ...(input.denylist ?? [])],
    });
    const fields = redactJson(selection.selected, redactor) as JsonObject;
    const redactedOptions: RedactedOption[] = options.map((option) => ({
      id: option.id,
      label: redactor.redact(option.label),
      selectable: option.selectable !== false,
    }));
    const redactedSources: RedactedSource[] = sources.map((source) => ({
      id: source.id,
      title: redactor.redact(source.title),
      ...(source.text !== undefined && { text: redactor.redact(source.text) }),
    }));
    const redactions = redactor.counts();

    // Size limit: drop sources from the end until the block fits. Fields are never cut.
    let included = redactedSources;
    const build = (): RedactedData => ({
      "~redacted": true,
      fields,
      options: redactedOptions,
      sources: included,
      truncated: included.length < redactedSources.length,
    });
    let data = build();
    while (renderData(data).length > maxDataChars && included.length > 0) {
      included = included.slice(0, -1);
      data = build();
    }
    if (renderData(data).length > maxDataChars) {
      return blocked("input_too_large", BLOCK_MESSAGES.input_too_large, selection.omitted);
    }

    // 4 – envelope.
    const messages: Message[] = buildEnvelope(task, responseSchema, data);
    const sentText = messagesAsText(messages);
    trace.sentText = sentText;
    trace.sentMessages = messages;

    const finish = async (
      outcome:
        | { readonly ok: true; readonly answer: Answer }
        | {
            readonly ok: false;
            readonly reason: FailureReason;
            readonly detail?: LlmErrorKind | Violation;
            readonly message: string;
            readonly issues?: readonly string[];
            readonly rejected?: string;
          },
      answered: boolean,
    ): Promise<GateResult<Answer>> => {
      const state = {
        runId,
        selectableOptionIds: new Set(redactedOptions.filter((o) => o.selectable).map((o) => o.id)),
        redactKnown: (text: string) => redactor.redactKnown(text),
      };
      const failure = (
        reason: FailureReason,
        message: string,
        detail: LlmErrorKind | Violation | undefined,
        audited: boolean,
      ): FailedResult => {
        const result: FailedResult = {
          ...base,
          status: "failed",
          reason,
          ...(detail !== undefined && { detail }),
          message,
          llm: llmInfo,
          audited,
        };
        states.set(result, { ...state, proposedOptionId: undefined });
        return result;
      };

      const record: RunRecord = {
        ...recordBase,
        durationMs: elapsed(),
        status: outcome.ok ? "proposal" : "failed",
        ...(!outcome.ok && {
          reason: outcome.reason,
          ...(outcome.detail !== undefined && { detail: outcome.detail }),
          message: outcome.message,
        }),
        llm: llmInfo,
        sentText,
        sentMessages: messages,
        redactions,
        omittedFields: selection.omitted,
        truncated: data.truncated,
        validation: !answered
          ? null
          : outcome.ok
            ? { ok: true }
            : {
                ok: false,
                ...(outcome.detail !== undefined && { violation: outcome.detail }),
                ...(outcome.issues !== undefined &&
                  outcome.issues.length > 0 && { issues: outcome.issues }),
              },
        // Redact first, then cut – otherwise a value cut in half could escape the redaction.
        ...(!outcome.ok &&
          outcome.rejected !== undefined && {
            rejectedResponseRedacted: redactor
              .redactKnown(outcome.rejected)
              .slice(0, REJECTED_RESPONSE_MAX_CHARS),
          }),
      };
      const audited = await write(record);

      if (!outcome.ok) return failure(outcome.reason, outcome.message, outcome.detail, audited);
      // 7 – no audit record, no proposal.
      if (!audited) return failure("audit_failed", FAILURE_MESSAGES.audit_failed, undefined, false);

      const proposedOptionId = task.references?.option?.(outcome.answer) ?? null;
      const result: ProposalResult<Answer> = {
        ...base,
        status: "proposal",
        proposal: outcome.answer,
        proposedOptionId,
        citedSourceIds: [...new Set(task.references?.sources?.(outcome.answer) ?? [])],
        llm: llmInfo,
        redactions,
        truncated: data.truncated,
        audited: true,
        restore: (text: string) => redactor.restore(text),
      };
      states.set(result, {
        ...state,
        proposedOptionId: task.references?.option ? proposedOptionId : undefined,
      });
      return result;
    };

    // 5 – adapter.
    let raw: string;
    try {
      const response = await withTimeLimit(
        (limit) =>
          llm.complete(
            {
              task: { id: task.id, version: task.version },
              messages,
              data,
              responseSchema,
              maxOutputTokens,
            },
            limit,
          ),
        timeoutMs,
        signal,
      );
      if (typeof response.text !== "string") throw new LlmError("empty");
      raw = response.text;
    } catch (error) {
      // The adapter's message is deliberately not passed on: it could contain addresses or
      // credentials. Only the kind of an LlmError is used – as fixed text from a table.
      if (error instanceof TimeLimitExceeded) {
        return finish(
          { ok: false, reason: "timeout", detail: "timeout", message: FAILURE_MESSAGES.timeout },
          false,
        );
      }
      if (error instanceof AbortedByCaller) {
        return finish(
          { ok: false, reason: "aborted", detail: "aborted", message: FAILURE_MESSAGES.aborted },
          false,
        );
      }
      const kind: LlmErrorKind = error instanceof LlmError ? error.kind : "unknown";
      return finish(
        { ok: false, reason: "provider_error", detail: kind, message: LLM_ERROR_MESSAGES[kind] },
        false,
      );
    }

    // 6 – response check: all or nothing.
    const checked = validateResponse(raw, {
      schema: task.schema,
      references: task.references,
      options: redactedOptions,
      sources: included,
      originals: redactor.originals(),
    });
    if (!checked.ok) {
      return finish(
        {
          ok: false,
          reason: "invalid_response",
          detail: checked.violation,
          message: checked.message,
          issues: checked.issues,
          rejected: raw,
        },
        true,
      );
    }
    return finish({ ok: true, answer: checked.answer }, true);
  };

  const run: Gate<TSubject, Answer>["run"] = async (input, options = {}) => {
    let runId = "unknown";
    let startedAt = new Date(0);
    const trace: Trace = { sentText: null, sentMessages: null };
    try {
      runId = newId();
      startedAt = clock();
      return await runOnce(input, options.signal, runId, startedAt, trace);
    } catch {
      // Whatever went wrong: nothing is passed on. No details – they could contain data.
      const audited = await write({
        kind: "run",
        runId,
        time: startedAt.toISOString(),
        durationMs: 0,
        task: taskRef,
        status: "failed",
        reason: "internal_error",
        message: FAILURE_MESSAGES.internal_error,
        llm: trace.sentText === null ? null : llmInfo,
        sentText: trace.sentText,
        sentMessages: trace.sentMessages,
        redactions: null,
        omittedFields: 0,
        truncated: false,
        validation: null,
      });
      const result: FailedResult = {
        runId,
        task: { id: task.id, version: task.version },
        status: "failed",
        reason: "internal_error",
        message: FAILURE_MESSAGES.internal_error,
        llm: llmInfo,
        audited,
      };
      return result;
    }
  };

  const decide: Gate<TSubject, Answer>["decide"] = async (result, decision) => {
    const state = states.get(result);
    if (!state) throw new DecisionError("unknown_result");
    const chosen = decision.optionId;
    if (chosen !== null && !state.selectableOptionIds.has(chosen)) {
      throw new DecisionError("unknown_option");
    }
    const proposed = state.proposedOptionId;
    const deviates = proposed !== undefined && proposed !== chosen;

    let justification = decision.justification?.trim();
    if (deviates && !justification && config.justifyDeviation) {
      const asked = await config.justifyDeviation({
        runId: state.runId,
        proposedOptionId: proposed,
        chosenOptionId: chosen,
      });
      justification = asked?.trim();
    }
    if (deviates && !justification) throw new DeviationNotJustifiedError();

    const record: DecisionRecord = {
      kind: "decision",
      runId: state.runId,
      time: clock().toISOString(),
      task: taskRef,
      ...(proposed !== undefined && { proposedOptionId: proposed }),
      chosenOptionId: chosen,
      deviates,
      ...(justification && { justificationRedacted: state.redactKnown(justification) }),
      ...(decision.decidedBy !== undefined && { decidedBy: decision.decidedBy }),
    };
    if (!(await write(record))) throw new DecisionError("audit_failed");
    return record;
  };

  return { run, decide };
}
