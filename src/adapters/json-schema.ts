import type { JsonObject, JsonValue } from "../types.js";

/** Constraints that providers' structured-output modes commonly reject. */
const UNSUPPORTED = new Set([
  "$schema",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
]);

const SUPPORTED_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "uri",
  "ipv4",
  "ipv6",
  "uuid",
]);

/** Keywords whose value is a schema, a list of schemas or a map of schemas. */
const SCHEMA = new Set(["items", "additionalItems", "contains", "if", "then", "else"]);
const SCHEMA_LIST = new Set(["anyOf", "allOf", "prefixItems"]);
const SCHEMA_MAP = new Set(["properties", "$defs", "definitions"]);

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isList = (value: JsonValue | undefined): value is readonly JsonValue[] =>
  Array.isArray(value);

/**
 * Reduces a JSON Schema to what structured-output modes accept: length and number constraints,
 * patterns and unknown formats are removed, `oneOf` becomes `anyOf`, objects are closed.
 *
 * This only loosens what the provider enforces. The gate checks every answer against the full
 * schema afterwards, so nothing is lost.
 */
export function toProviderSchema(schema: JsonObject): JsonObject {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED.has(key)) continue;
    if (key === "minItems") {
      if (value === 0 || value === 1) result[key] = value;
    } else if (key === "format") {
      if (typeof value === "string" && SUPPORTED_FORMATS.has(value)) result[key] = value;
    } else if (SCHEMA.has(key) && isObject(value)) {
      result[key] = toProviderSchema(value);
    } else if ((SCHEMA_LIST.has(key) || key === "oneOf") && isList(value)) {
      result[key === "oneOf" ? "anyOf" : key] = value.map((entry) =>
        isObject(entry) ? toProviderSchema(entry) : entry,
      );
    } else if (SCHEMA_MAP.has(key) && isObject(value)) {
      result[key] = Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [
          name,
          isObject(entry) ? toProviderSchema(entry) : entry,
        ]),
      );
    } else if (key !== "additionalProperties") {
      result[key] = value;
    }
  }
  if (schema["type"] === "object" || isObject(schema["properties"])) {
    result["additionalProperties"] = false;
  }
  return result;
}
