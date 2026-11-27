import { GateConfigError, LlmError, type LlmErrorKind } from "../errors.js";

/** The part of `fetch` the adapters use – so that tests can put a fake in its place. */
export type FetchLike = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
    redirect: "error";
  },
) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;

/** Maps an HTTP status onto a neutral kind. The response body is not even read. */
export function errorKindForStatus(status: number): LlmErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 402 || status === 429) return "quota";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "unavailable";
  return "request";
}

/**
 * Checks the base URL of a provider. Keys are only sent over HTTPS; plain HTTP is accepted for
 * the local machine only (test servers, local gateways).
 */
export function checkedBaseUrl(baseUrl: string, adapter: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new GateConfigError(`${adapter}: the base URL is not a valid URL.`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new GateConfigError(`${adapter}: the base URL must use https.`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new GateConfigError(`${adapter}: the base URL must not contain credentials.`);
  }
  return baseUrl.replace(/\/+$/, "");
}

export function requiredString(value: unknown, name: string, adapter: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new GateConfigError(`${adapter}: ${name} is required.`);
  }
  return value;
}

/**
 * One POST with a JSON body, no retries, no redirects. Every failure becomes an {@link LlmError}
 * with a neutral kind; the provider's message, the original error and the key never leave this
 * function.
 */
export async function postJson(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  // Read through a function: the state of the signal changes while the request is under way.
  const aborted = (): boolean => signal.aborted;
  if (aborted()) throw new LlmError("aborted");
  let kind: LlmErrorKind | undefined;
  let payload: unknown;
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
      // A redirect would send the key to another address.
      redirect: "error",
    });
    if (response.ok) {
      payload = await response.json();
    } else {
      kind = errorKindForStatus(response.status);
    }
  } catch {
    kind = aborted() ? "aborted" : "unavailable";
  }
  // Thrown outside the catch block, so that no original error is attached as a cause.
  if (kind !== undefined) throw new LlmError(kind);
  return payload;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
