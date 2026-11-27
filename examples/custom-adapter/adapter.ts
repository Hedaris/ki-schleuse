/**
 * An adapter of your own: here for a model server on the local machine that speaks the widely
 * used "chat completions" protocol. Use it as a template for any other provider.
 *
 * The three rules for adapters, each checked by the contract (see adapter.test.ts):
 * 1. Reject with an LlmError that carries a neutral kind – never the provider's text.
 * 2. Stop when the signal aborts.
 * 3. Return the answer text untouched. Checking is the gate's job.
 */
import { LlmError, type LlmPort } from "@hedaris/ki-schleuse";

export interface LocalAdapterOptions {
  /** E.g. "http://127.0.0.1:8080". Plain HTTP is fine here: the data never leaves the machine. */
  readonly baseUrl: string;
  readonly model: string;
  /** Replacement for the global fetch, for tests. */
  readonly fetch?: typeof globalThis.fetch;
}

export function localAdapter(options: LocalAdapterOptions): LlmPort {
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    provider: "local",
    model: options.model,
    async complete(request, signal) {
      let status: number | undefined;
      let body: unknown;
      try {
        const response = await fetchImpl(`${options.baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: options.model,
            max_tokens: request.maxOutputTokens,
            // The gate has already built the complete prompt. Send exactly these messages.
            messages: request.messages,
          }),
          signal,
        });
        status = response.status;
        if (response.ok) body = await response.json();
      } catch {
        // Rule 1: do not look at the error, do not attach it. Rule 2: an abort ends here.
        status = undefined;
      }
      // Thrown outside the catch block, so that nothing of the original error travels along.
      if (status === undefined) throw new LlmError(signal.aborted ? "aborted" : "unavailable");
      if (status === 401 || status === 403) throw new LlmError("auth");
      if (status === 429) throw new LlmError("quota");
      if (status >= 500) throw new LlmError("unavailable");
      if (status >= 400) throw new LlmError("request");

      const text = (body as { choices?: { message?: { content?: unknown } }[] } | undefined)
        ?.choices?.[0]?.message?.content;
      if (typeof text !== "string" || text.trim() === "") throw new LlmError("empty");
      // Rule 3: no trimming, no repairing, no parsing.
      return { text };
    },
  };
}
