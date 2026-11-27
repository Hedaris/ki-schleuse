/** A value that survives `JSON.stringify` unchanged. */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type JsonObject = Readonly<Record<string, JsonValue>>;

/** One message of the prompt. The system message holds instructions, the user message holds data. */
export interface Message {
  readonly role: "system" | "user";
  readonly content: string;
}

/** An option the model may propose. The id is sent verbatim; the label is redacted. */
export interface RedactedOption {
  readonly id: string;
  readonly label: string;
  /** `false` marks an option the model must not propose. */
  readonly selectable: boolean;
}

/** A source the model may cite. The id is sent verbatim; title and text are redacted. */
export interface RedactedSource {
  readonly id: string;
  readonly title: string;
  readonly text?: string;
}

/**
 * The material a model gets to see: declared fields only, redacted, within the size limit.
 * Only the gate builds this type; the marker property makes that visible at run time.
 */
export interface RedactedData {
  readonly "~redacted": true;
  readonly fields: JsonObject;
  readonly options: readonly RedactedOption[];
  /** Sources that made it into the prompt. After truncation these can be fewer than supplied. */
  readonly sources: readonly RedactedSource[];
  /** `true` if sources were dropped to stay within the size limit. */
  readonly truncated: boolean;
}

/** What an adapter receives. It contains redacted material only. */
export interface LlmRequest {
  readonly task: { readonly id: string; readonly version: string };
  /** The complete prompt. Real providers get exactly these messages. */
  readonly messages: readonly Message[];
  /** The same data in structured form, e.g. for a simulator. */
  readonly data: RedactedData;
  /** JSON Schema of the expected answer, derived from the task's zod schema. */
  readonly responseSchema: JsonObject;
  readonly maxOutputTokens: number;
}

/** The model's answer as text, unchecked. Checking is the gate's job, not the adapter's. */
export interface LlmResponse {
  readonly text: string;
}

/**
 * The port to a language model. Adapters implement it; applications never call it directly but
 * go through the gate, which checks the policy, redacts, sets the time limit and validates the
 * answer.
 *
 * Rules for adapters (checked by the contract in `@hedaris/ki-schleuse/contract`):
 * - reject with an {@link LlmError} that carries only a neutral kind, never the provider's text,
 * - stop as soon as the signal aborts,
 * - return the answer text untouched.
 */
export interface LlmPort {
  /** Provider name as it appears in results and the audit log, e.g. "anthropic". */
  readonly provider: string;
  /** Model name as it appears in results and the audit log. */
  readonly model: string;
  /** `true` for adapters that do not call a real model. Shown in every result. */
  readonly simulated?: boolean;
  complete(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse>;
}

/** Which model produced (or failed to produce) an answer. */
export interface LlmInfo {
  readonly provider: string;
  readonly model: string;
  /** `true` means: no real AI model was called. */
  readonly simulated: boolean;
}
