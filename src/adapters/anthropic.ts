import { LlmError } from "../errors.js";
import type { LlmPort, LlmRequest, LlmResponse } from "../types.js";
import { checkedBaseUrl, isRecord, postJson, requiredString, type FetchLike } from "./http.js";
import { toProviderSchema } from "./json-schema.js";

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
export const ANTHROPIC_API_VERSION = "2026-10-21";

export interface AnthropicAdapterOptions {
  /** The API key. It is kept in a closure and never appears in errors, results or logs. */
  readonly apiKey: string;
  /** The model id, e.g. "claude-opus-5-5". There is no default – models change. */
  readonly model: string;
  readonly baseUrl?: string;
  /** Value of the `anthropic-version` header. */
  readonly apiVersion?: string;
  /** How much effort the model spends, e.g. "low". Left out if not set. */
  readonly effort?: string;
  /**
   * Asks the API to keep the answer to the JSON Schema of the task (structured outputs).
   * Default: `true`. The gate checks the answer in any case.
   */
  readonly structuredOutput?: boolean;
  /** Replacement for the global `fetch`, e.g. in tests. */
  readonly fetch?: FetchLike;
}

/**
 * LLM adapter for the Anthropic Messages API, using nothing but `fetch`.
 *
 * One call: no tools, no streaming, no retries, no temperature. The adapter receives only the
 * redacted messages and returns the answer text unchecked; checking is the gate's job.
 */
export function anthropicAdapter(options: AnthropicAdapterOptions): LlmPort {
  const name = "anthropicAdapter";
  const apiKey = requiredString(options.apiKey, "apiKey", name);
  const model = requiredString(options.model, "model", name);
  const url = `${checkedBaseUrl(options.baseUrl ?? ANTHROPIC_BASE_URL, name)}/v1/messages`;
  const apiVersion = options.apiVersion ?? ANTHROPIC_API_VERSION;
  const structuredOutput = options.structuredOutput ?? true;
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  return {
    provider: "anthropic",
    model,
    async complete(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse> {
      const system = request.messages
        .filter((message) => message.role === "system")
        .map((message) => message.content)
        .join("\n\n");
      const messages = request.messages
        .filter((message) => message.role === "user")
        .map((message) => ({ role: "user", content: message.content }));
      const outputConfig = {
        ...(options.effort !== undefined && { effort: options.effort }),
        ...(structuredOutput && {
          // Length limits cannot be enforced by the API; they and all checks of content
          // (option, sources, redacted values) remain with the gate's response check.
          format: { type: "json_schema", schema: toProviderSchema(request.responseSchema) },
        }),
      };

      const payload = await postJson(
        fetchImpl,
        url,
        { "x-api-key": apiKey, "anthropic-version": apiVersion },
        {
          model,
          max_tokens: request.maxOutputTokens,
          system,
          messages,
          ...(Object.keys(outputConfig).length > 0 && { output_config: outputConfig }),
        },
        signal,
      );

      if (!isRecord(payload)) throw new LlmError("unknown");
      if (payload["stop_reason"] === "refusal") throw new LlmError("content");
      if (payload["stop_reason"] === "max_tokens") throw new LlmError("incomplete");
      const blocks: readonly unknown[] = Array.isArray(payload["content"])
        ? payload["content"]
        : [];
      const text = blocks
        .map((block) =>
          isRecord(block) && block["type"] === "text" && typeof block["text"] === "string"
            ? block["text"]
            : "",
        )
        .join("");
      if (text.trim() === "") throw new LlmError("empty");
      return { text };
    },
  };
}
