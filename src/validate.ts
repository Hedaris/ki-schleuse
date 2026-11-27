import type { z } from "zod";
import { MIN_KNOWN_VALUE_LENGTH, normalizeText } from "./redaction/redactor.js";
import type { AnswerReferences } from "./task.js";

/** The ways in which an answer can violate the rules. */
export const VIOLATION_MESSAGES = {
  leaked_value: "The answer contains a value that was redacted before sending.",
  not_json: "The answer is not valid JSON.",
  schema: "The answer does not match the schema.",
  unknown_option: "The proposed option is not one of the given options.",
  unselectable_option: "The proposed option is marked as not selectable.",
  unknown_source: "The answer cites a source that was not part of the data.",
} as const;

export type Violation = keyof typeof VIOLATION_MESSAGES;

export type ValidationResult<TAnswer> =
  | { readonly ok: true; readonly answer: TAnswer }
  | {
      readonly ok: false;
      readonly violation: Violation;
      /** Fixed text for the violation. Never contains anything from the answer. */
      readonly message: string;
      /** For `schema`: the paths of the offending fields, never their values. */
      readonly issues: readonly string[];
    };

export interface ValidationContext<TSchema extends z.ZodType> {
  readonly schema: TSchema;
  readonly references?: AnswerReferences<z.output<TSchema>> | undefined;
  readonly options: readonly { readonly id: string; readonly selectable: boolean }[];
  readonly sources: readonly { readonly id: string }[];
  /** The original values that were redacted. Used for comparison only. */
  readonly originals: readonly string[];
}

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9_$-]{1,64}$/;

function invalid(violation: Violation, issues: readonly string[] = []): ValidationResult<never> {
  return { ok: false, violation, message: VIOLATION_MESSAGES[violation], issues };
}

function withoutCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

/** All strings of a JSON value, keys included – as they read after JSON unescaping. */
function collectStrings(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value as readonly unknown[]) collectStrings(item, into);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      into.push(key);
      collectStrings(entry, into);
    }
  }
}

/** A path as text. Segments that could carry answer content are replaced by "?". */
function pathAsText(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "(answer)";
  return path
    .map((segment) => {
      if (typeof segment === "number") return String(segment);
      return typeof segment === "string" && SAFE_PATH_SEGMENT.test(segment) ? segment : "?";
    })
    .join(".");
}

/**
 * Step 6 of the pipeline: checks the model's answer – all or nothing. Any violation makes the
 * whole answer invalid; there is no such thing as a partly valid answer.
 *
 * Checked in this order:
 * 1. No redacted value appears in the answer (no placeholder was resolved).
 * 2. The answer is JSON – and still contains no redacted value after unescaping.
 * 3. The answer matches the schema.
 * 4. The proposed option exists and is selectable.
 * 5. Every cited source was part of the data.
 */
export function validateResponse<TSchema extends z.ZodType>(
  raw: string,
  context: ValidationContext<TSchema>,
): ValidationResult<z.output<TSchema>> {
  const needles = context.originals
    .filter((value) => value.length >= MIN_KNOWN_VALUE_LENGTH)
    .map((value) => normalizeText(value).toLowerCase());
  const containsOriginal = (text: string): boolean => {
    const haystack = normalizeText(text).toLowerCase();
    return needles.some((needle) => haystack.includes(needle));
  };

  if (containsOriginal(raw)) return invalid("leaked_value");

  let data: unknown;
  try {
    data = JSON.parse(withoutCodeFence(raw));
  } catch {
    return invalid("not_json");
  }
  // Once more after parsing: JSON can escape characters ("1" instead of "1").
  const strings: string[] = [];
  collectStrings(data, strings);
  if (containsOriginal(strings.join("\n"))) return invalid("leaked_value");

  const parsed = context.schema.safeParse(data);
  if (!parsed.success) {
    const issues = [...new Set(parsed.error.issues.map((issue) => pathAsText(issue.path)))];
    return invalid("schema", issues);
  }
  const answer: z.output<TSchema> = parsed.data;

  const optionId = context.references?.option?.(answer);
  if (optionId !== null && optionId !== undefined) {
    const option = context.options.find((candidate) => candidate.id === optionId);
    if (!option) return invalid("unknown_option");
    if (!option.selectable) return invalid("unselectable_option");
  }

  const known = new Set(context.sources.map((source) => source.id));
  const cited = context.references?.sources?.(answer) ?? [];
  if (cited.some((id) => !known.has(id))) return invalid("unknown_source");

  return { ok: true, answer };
}
