import { GateConfigError } from "../errors.js";
import {
  DEFAULT_RULES,
  DENYLIST_CATEGORY,
  DENYLIST_PLACEHOLDER,
  type RedactionRule,
} from "./rules.js";

/** Number of replacements per category. */
export type RedactionCounts = Readonly<Record<string, number>>;

export interface RedactorOptions {
  /** Replaces the default rules. Use `[...DEFAULT_RULES, myRule]` to extend them instead. */
  readonly rules?: readonly RedactionRule[];
  /** Rules applied after `rules`. */
  readonly extraRules?: readonly RedactionRule[];
  /** Terms that never go to a model, e.g. customer names. Matched regardless of case. */
  readonly denylist?: readonly string[];
}

/**
 * A redactor with a memory. Placeholders are numbered per label (`[IP-1]`, `[IP-2]`,
 * `[EMAIL-1]`); the same value always gets the same placeholder, across all texts of one run.
 *
 * The mapping from placeholder to original value lives only inside this object. It is never
 * part of a request, a result or an audit record.
 */
export interface Redactor {
  /** Redacts a text. */
  redact(text: string): string;
  /**
   * Redacts a text and additionally replaces every value this redactor has already replaced
   * elsewhere, even where it stands without its telling context – e.g. a password that was
   * recognised as `password=…` and now appears on its own in a model's answer.
   */
  redactKnown(text: string): string;
  /** Number of replacements per category so far. */
  counts(): RedactionCounts;
  /**
   * The original values that were replaced. Local use only – e.g. to check that an answer does
   * not contain one. Never log them, never send them anywhere.
   */
  originals(): readonly string[];
  /**
   * Puts the original values back in place of this redactor's placeholders, e.g. to show a
   * validated answer to the human who is allowed to see the data. Local use only.
   */
  restore(text: string): string;
}

/** Values shorter than this are not searched for on their own; they would match everywhere. */
export const MIN_KNOWN_VALUE_LENGTH = 4;

/** Known values up to this length are searched for regardless of case; longer ones literally. */
const MAX_PATTERN_VALUE_LENGTH = 1_000;

const PLACEHOLDER = /\[[A-Z][A-Z0-9_]*-\d+\]/g;
const LABEL = /^[A-Z][A-Z0-9_]*$/;
/** Characters that are invisible but would split a value so that no pattern matches it. */
const INVISIBLE = /[\xAD\u{200B}-\u{200D}\u{2060}\u{FEFF}]/gu;

/**
 * Brings text into a canonical form before patterns are applied: compatibility characters such
 * as full-width digits become their plain form, invisible characters are removed.
 */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE, "");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface CompiledRule {
  readonly category: string;
  readonly label: string;
  readonly patterns: readonly RegExp[];
  readonly ignoreCase: boolean;
  readonly accept: ((value: string) => boolean) | undefined;
}

function compile(rule: RedactionRule): CompiledRule {
  if (!LABEL.test(rule.placeholder)) {
    throw new GateConfigError(
      `Redaction rule "${rule.category}": the placeholder label must match ${LABEL.source}.`,
    );
  }
  if (rule.category === "") {
    throw new GateConfigError("Redaction rule: the category must not be empty.");
  }
  const patterns = (rule.pattern instanceof RegExp ? [rule.pattern] : rule.pattern).map(
    (pattern) => {
      const flags = new Set(pattern.flags);
      flags.add("g");
      flags.add("d");
      flags.delete("y");
      return new RegExp(pattern.source, [...flags].join(""));
    },
  );
  return {
    category: rule.category,
    label: rule.placeholder,
    patterns,
    ignoreCase: rule.ignoreCase ?? false,
    accept: rule.accept,
  };
}

function denylistRule(denylist: readonly string[]): CompiledRule | undefined {
  const terms = denylist
    .map((term) => normalizeText(term).trim())
    .filter((term) => term.length > 0)
    .sort((a, b) => b.length - a.length)
    .map((term) => escapeRegExp(term).replace(/\s+/g, "\\s+"));
  if (terms.length === 0) return undefined;
  return {
    category: DENYLIST_CATEGORY,
    label: DENYLIST_PLACEHOLDER,
    patterns: [new RegExp(terms.join("|"), "dgiu")],
    ignoreCase: true,
    accept: undefined,
  };
}

/** Creates a redactor. One redactor serves exactly one run; a new run starts counting at 1. */
export function createRedactor(options: RedactorOptions = {}): Redactor {
  const rules = [...(options.rules ?? DEFAULT_RULES), ...(options.extraRules ?? [])].map(compile);
  const names = denylistRule(options.denylist ?? []);
  if (names) rules.push(names);

  const placeholderByValue = new Map<string, string>();
  const valueByPlaceholder = new Map<string, string>();
  const nextNumber = new Map<string, number>();
  const counts: Record<string, number> = {};

  const replace = (rule: CompiledRule, value: string): string => {
    const key = `${rule.label}\u0000${rule.ignoreCase ? value.toLowerCase() : value}`;
    let placeholder = placeholderByValue.get(key);
    if (placeholder === undefined) {
      const number = (nextNumber.get(rule.label) ?? 0) + 1;
      nextNumber.set(rule.label, number);
      placeholder = `[${rule.label}-${String(number)}]`;
      placeholderByValue.set(key, placeholder);
      valueByPlaceholder.set(placeholder, value);
    }
    counts[rule.category] = (counts[rule.category] ?? 0) + 1;
    return placeholder;
  };

  /**
   * Applies `transform` to everything except placeholders this redactor has issued. Text that
   * merely looks like a placeholder is ordinary text and gets no protection.
   */
  const outsidePlaceholders = (text: string, transform: (part: string) => string): string => {
    let result = "";
    let last = 0;
    for (const match of text.matchAll(PLACEHOLDER)) {
      if (!valueByPlaceholder.has(match[0])) continue;
      result += transform(text.slice(last, match.index)) + match[0];
      last = match.index + match[0].length;
    }
    return result + transform(text.slice(last));
  };

  const applyPattern = (text: string, rule: CompiledRule, pattern: RegExp): string => {
    let result = "";
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      const span = match.indices?.groups?.["value"] ?? match.indices?.[0];
      if (!span) continue;
      const [start, end] = span;
      if (end <= start || start < last) continue;
      const value = text.slice(start, end);
      if (rule.accept && !rule.accept(value)) continue;
      result += text.slice(last, start) + replace(rule, value);
      last = end;
    }
    return result + text.slice(last);
  };

  const redact = (text: string): string => {
    let current = normalizeText(text);
    for (const rule of rules) {
      for (const pattern of rule.patterns) {
        current = outsidePlaceholders(current, (part) => applyPattern(part, rule, pattern));
      }
    }
    return current;
  };

  const redactKnown = (text: string): string => {
    const known = [...valueByPlaceholder.entries()]
      .filter(([, value]) => value.length >= MIN_KNOWN_VALUE_LENGTH)
      .sort(([, a], [, b]) => b.length - a.length);
    let current = normalizeText(text);
    for (const [placeholder, value] of known) {
      // Regardless of case where that is affordable. A very long value cannot be compiled into
      // a pattern; it is searched for literally instead.
      const replaceIn =
        value.length <= MAX_PATTERN_VALUE_LENGTH
          ? (part: string) => part.replace(new RegExp(escapeRegExp(value), "giu"), placeholder)
          : (part: string) => part.split(value).join(placeholder);
      current = outsidePlaceholders(current, replaceIn);
    }
    return redact(current);
  };

  return {
    redact,
    redactKnown,
    counts: () => ({ ...counts }),
    originals: () => [...valueByPlaceholder.values()],
    restore: (text) => text.replace(PLACEHOLDER, (match) => valueByPlaceholder.get(match) ?? match),
  };
}

/** Pure function: text in, redacted text and counts out. */
export function redactText(
  text: string,
  options: RedactorOptions = {},
): { text: string; counts: RedactionCounts } {
  const redactor = createRedactor(options);
  return { text: redactor.redact(text), counts: redactor.counts() };
}

export function totalRedactions(counts: RedactionCounts): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}
