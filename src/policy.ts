import { GateConfigError } from "./errors.js";

export type PolicyDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

/**
 * Decides whether anything about a subject may be sent to a model. The gate calls the policy
 * before any other processing. Everything that is not an explicit `{ allowed: true }` blocks the
 * run – including a policy that throws.
 */
export type Policy<TSubject> = (subject: TSubject) => PolicyDecision;

export const NOT_RELEASED = "Not released for LLM processing: not on the allowlist.";

export interface AllowlistPolicyOptions<TSubject> {
  /** The labels that are released. Everything else is blocked, including labels added later. */
  readonly allow: readonly string[];
  /** Reads the label from the subject. Defaults to the subject itself if it is a string. */
  readonly labelOf?: (subject: TSubject) => string | null | undefined;
}

/**
 * Policy by allowlist: blocked unless released. A subject passes only if its label is exactly
 * one of the released labels. A missing label, an unknown label or a new label that nobody has
 * released yet is blocked.
 *
 * ```ts
 * const policy = allowlistPolicy<{ classification: string }>({
 *   allow: ["public", "internal"],
 *   labelOf: (subject) => subject.classification,
 * });
 * ```
 */
export function allowlistPolicy<TSubject = string>(
  options: AllowlistPolicyOptions<TSubject>,
): Policy<TSubject> {
  const released = new Set<string>();
  for (const label of options.allow) {
    if (typeof label !== "string" || label === "") {
      throw new GateConfigError(
        "allowlistPolicy: every released label must be a non-empty string.",
      );
    }
    released.add(label);
  }
  const labelOf =
    options.labelOf ??
    ((subject: TSubject): string | undefined =>
      typeof subject === "string" ? subject : undefined);

  return (subject) => {
    const label = labelOf(subject);
    return typeof label === "string" && released.has(label)
      ? { allowed: true }
      : { allowed: false, reason: NOT_RELEASED };
  };
}
