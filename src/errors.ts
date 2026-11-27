/**
 * Neutral reasons why a model call can fail. Adapters map their provider's errors onto one of
 * these kinds. The provider's own message is never passed on, because it can contain addresses,
 * keys or parts of the request.
 */
export const LLM_ERROR_MESSAGES = {
  unavailable: "Provider unavailable",
  auth: "Provider rejected the call: access",
  quota: "Provider rejected the call: quota or rate limit",
  request: "Provider rejected the call: request",
  content: "Provider declined to answer: content",
  timeout: "Time limit exceeded",
  aborted: "Call aborted",
  incomplete: "Answer incomplete: output limit reached",
  empty: "Provider returned no text answer",
  unknown: "Provider call failed",
} as const;

export type LlmErrorKind = keyof typeof LLM_ERROR_MESSAGES;

/** Error of an LLM adapter. Carries only the kind, never the provider's message or a cause. */
export class LlmError extends Error {
  readonly kind: LlmErrorKind;

  constructor(kind: LlmErrorKind) {
    super(LLM_ERROR_MESSAGES[kind]);
    this.name = "LlmError";
    this.kind = kind;
  }
}

/** Thrown when a gate, task, rule or adapter is configured wrongly. Never thrown by `run`. */
export class GateConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GateConfigError";
  }
}

/** Thrown by `decide` when a human deviates from the proposal without giving a reason. */
export class DeviationNotJustifiedError extends Error {
  constructor() {
    super("The decision deviates from the proposal and no justification was given.");
    this.name = "DeviationNotJustifiedError";
  }
}

/** Thrown by `decide` when the decision is not valid for this run or could not be recorded. */
export class DecisionError extends Error {
  readonly reason: "unknown_result" | "unknown_option" | "audit_failed";

  constructor(reason: DecisionError["reason"]) {
    super(
      {
        unknown_result: "This result does not come from this gate.",
        unknown_option: "The chosen option is not a selectable option of this run.",
        audit_failed: "The decision could not be written to the audit log.",
      }[reason],
    );
    this.name = "DecisionError";
    this.reason = reason;
  }
}
