import { LlmError } from "../errors.js";
import type { LlmPort, LlmRequest, LlmResponse } from "../types.js";
import { checkedBaseUrl, isRecord, postJson, requiredString, type FetchLike } from "./http.js";
import { toProviderSchema } from "./json-schema.js";

export const MISTRAL_BASE_URL = "https://api.mistral.ai";

export interface MistralAdapterOptions {
  /** The API key. It is kept in a closure and never appears in errors, results or logs. */
  readonly apiKey: string;
  /** The model id, e.g. "mistral-large-latest". There is no default – models change. */
  readonly model: string;
  readonly baseUrl?: string;
  /**
   * Asks the API to keep the answer to the JSON Schema of the task (`response_format` of type
   * `json_schema`). Default: `true`. The gate checks the answer in any case.
   */
  readonly structuredOutput?: boolean;
  /** Replacement for the global `fetch`, e.g. in tests. */
  readonly fetch?: FetchLike;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  // Content can come as chunks; only text chunks are part of the answer.
  return (content as readonly unknown[])
    .map((chunk) =>
      isRecord(chunk) &&
      (chunk["type"] === "text" || chunk["type"] === undefined) &&
      typeof chunk["text"] === "string"
        ? chunk["text"]
        : "",
    )
    .join("");
}

/**
 * LLM adapter for the Mistral chat completions API, using nothing but `fetch`.
 *
 * One call: no tools, no streaming, no retries. The adapter receives only the redacted messages
 * and returns the answer text unchecked; checking is the gate's job.
 */
export function mistralAdapter(options: MistralAdapterOptions): LlmPort {
  const name = "mistralAdapter";
  const apiKey = requiredString(options.apiKey, "apiKey", name);
  const model = requiredString(options.model, "model", name);
  const url = `${checkedBaseUrl(options.baseUrl ?? MISTRAL_BASE_URL, name)}/v1/chat/completions`;
  const structuredOutput = options.structuredOutput ?? true;
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  return {
    provider: "mistral",
    model,
    async complete(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse> {
      const payload = await postJson(
        fetchImpl,
        url,
        { authorization: `Bearer ${apiKey}` },
        {
          model,
          max_tokens: request.maxOutputTokens,
          messages: request.messages.map((message) => ({
            role: message.role,
            content: message.content,
          })),
          ...(structuredOutput && {
            response_format: {
              type: "json_schema",
              json_schema: {
                name: request.task.id.replace(/[^A-Za-z0-9_-]/g, "_"),
                schema: toProviderSchema(request.responseSchema),
                strict: true,
              },
            },
          }),
        },
        signal,
      );

      const choices: readonly unknown[] =
        isRecord(payload) && Array.isArray(payload["choices"]) ? payload["choices"] : [];
      const choice = choices[0];
      if (!isRecord(choice)) throw new LlmError("unknown");
      const finish = choice["finish_reason"];
      if (finish === "length" || finish === "model_length") throw new LlmError("incomplete");
      if (finish === "error") throw new LlmError("unknown");
      const message = choice["message"];
      const text = isRecord(message) ? textOf(message["content"]) : "";
      if (text.trim() === "") throw new LlmError("empty");
      return { text };
    },
  };
}
