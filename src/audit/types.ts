import type { RedactionCounts } from "../redaction/redactor.js";
import type { LlmInfo, Message } from "../types.js";

/**
 * The record of one run. It holds what the model saw, never more: no unredacted data, no keys,
 * no mapping from placeholder to original value. The model's answer is stored only when it was
 * discarded – redacted again and shortened.
 */
export interface RunRecord {
  readonly kind: "run";
  readonly runId: string;
  /** Start of the run, ISO 8601. */
  readonly time: string;
  readonly durationMs: number;
  readonly task: { readonly id: string; readonly version: string; readonly envelope: string };
  readonly status: "proposal" | "blocked" | "failed";
  /** For "blocked" and "failed": the reason as a fixed code. */
  readonly reason?: string;
  /** More precise code, e.g. the kind of provider error or the violation found. */
  readonly detail?: string;
  /** Fixed, neutral text for the reason. Never contains a redacted value. */
  readonly message?: string;
  /** `null` if no model was called. */
  readonly llm: LlmInfo | null;
  /** Exactly the text the model saw; `null` if nothing was sent. */
  readonly sentText: string | null;
  /** The same, message by message; `null` if nothing was sent. */
  readonly sentMessages: readonly Message[] | null;
  /** Number of redactions per category; `null` if nothing was redacted because nothing was sent. */
  readonly redactions: RedactionCounts | null;
  /** How many supplied fields were left out because the task does not declare them. */
  readonly omittedFields: number;
  /** `true` if sources were dropped to stay within the size limit. */
  readonly truncated: boolean;
  /** Result of the response check; `null` if there was no answer to check. */
  readonly validation: {
    readonly ok: boolean;
    readonly violation?: string;
    readonly issues?: readonly string[];
  } | null;
  /**
   * Only for a discarded answer: the answer, passed through the same redaction as the data and
   * cut to {@link REJECTED_RESPONSE_MAX_CHARS} characters.
   */
  readonly rejectedResponseRedacted?: string;
}

/** The record of a human decision that follows a run. */
export interface DecisionRecord {
  readonly kind: "decision";
  readonly runId: string;
  /** ISO 8601. */
  readonly time: string;
  readonly task: { readonly id: string; readonly version: string; readonly envelope: string };
  /** What the model proposed; `undefined` if the run produced no proposal. */
  readonly proposedOptionId?: string | null;
  /** What the human chose; `null` for "none of the options". */
  readonly chosenOptionId: string | null;
  /** `true` if there was a proposal and the human chose something else. */
  readonly deviates: boolean;
  /** The human's reason for deviating, passed through the redaction of the run. */
  readonly justificationRedacted?: string;
  /** Who decided, as supplied by the application. Use a pseudonymous id. */
  readonly decidedBy?: string;
}

export type AuditEntry = RunRecord | DecisionRecord;

/**
 * Where audit entries go. Implement this interface to store them in a database. If `append`
 * throws or rejects, the gate does not hand out a proposal.
 */
export interface AuditLog {
  append(entry: AuditEntry): void | Promise<void>;
}

export const REJECTED_RESPONSE_MAX_CHARS = 2000;
