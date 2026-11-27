import type { JsonValue } from "./types.js";

export const MAX_DEPTH = 16;

export type Selection =
  | {
      readonly ok: true;
      readonly selected: Record<string, JsonValue>;
      /** How many supplied fields were left out because the task does not declare them. */
      readonly omitted: number;
    }
  | { readonly ok: false };

/**
 * Converts a value into plain JSON data. Returns `undefined` for anything that is not plain data
 * (functions, symbols, class instances, cycles, non-finite numbers) – the caller then refuses the
 * whole input instead of guessing.
 */
export function toJsonValue(value: unknown, depth = 0): JsonValue | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (value === null) return null;
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : undefined;
    case "object":
      break;
    default:
      return undefined;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value as readonly unknown[]) {
      const converted = toJsonValue(item, depth + 1);
      if (converted === undefined) return undefined;
      items.push(converted);
    }
    return items;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    const converted = toJsonValue(entry, depth + 1);
    if (converted === undefined) return undefined;
    result[key] = converted;
  }
  return result;
}

/**
 * Step 2 of the pipeline: omission. Only the fields a task declares are passed on; everything
 * else is dropped before redaction even looks at it. A declared field that is missing is simply
 * absent. A declared field that is not plain data makes the whole selection fail.
 */
export function selectDeclared(data: unknown, declared: readonly string[]): Selection {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { ok: false };
  const record = data as Record<string, unknown>;
  const selected: Record<string, JsonValue> = {};
  for (const field of declared) {
    if (!Object.hasOwn(record, field) || record[field] === undefined) continue;
    const converted = toJsonValue(record[field]);
    if (converted === undefined) return { ok: false };
    selected[field] = converted;
  }
  const wanted = new Set(declared);
  const omitted = Object.keys(record).filter((key) => !wanted.has(key)).length;
  return { ok: true, selected, omitted };
}
