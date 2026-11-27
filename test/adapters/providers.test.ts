import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_API_VERSION,
  anthropicAdapter,
  errorKindForStatus,
  GateConfigError,
  LlmError,
  mistralAdapter,
  type FetchLike,
  type LlmErrorKind,
  type LlmPort,
  type LlmRequest,
} from "../../src/index.js";
import { INPUT, setup } from "../helpers.js";
import { fakeFetch } from "./fake-fetch.js";

// An invented key. No test ever talks to a provider.
const KEY = "test-key-invented-0000";

async function sampleRequest(): Promise<LlmRequest> {
  const { gate, calls } = setup();
  await gate.run(INPUT);
  return calls[0]!.request;
}

const signal = (): AbortSignal => new AbortController().signal;

async function kindOf(call: Promise<unknown>): Promise<LlmErrorKind | "no error"> {
  try {
    await call;
    return "no error";
  } catch (error) {
    expect(error).toBeInstanceOf(LlmError);
    const llmError = error as LlmError;
    expect(llmError.cause).toBeUndefined();
    expect(`${llmError.message} ${llmError.stack ?? ""} ${JSON.stringify(llmError)}`).not.toContain(
      KEY,
    );
    return llmError.kind;
  }
}

interface Provider {
  readonly name: string;
  create(options: { fetch: FetchLike; structuredOutput?: boolean; baseUrl?: string }): LlmPort;
  /** The provider's body for an answer with this text. */
  answer(text: string): unknown;
  /** Bodies that mean "no usable answer", with the expected kind. */
  readonly unusable: readonly (readonly [string, unknown, LlmErrorKind])[];
}

const anthropic: Provider = {
  name: "anthropic",
  create: (options) => anthropicAdapter({ apiKey: KEY, model: "claude-test", ...options }),
  answer: (text) => ({ content: [{ type: "text", text }], stop_reason: "end_turn" }),
  unusable: [
    ["a refusal", { content: [], stop_reason: "refusal" }, "content"],
    [
      "a cut-off answer",
      { content: [{ type: "text", text: '{"summ' }], stop_reason: "max_tokens" },
      "incomplete",
    ],
    ["no text block", { content: [{ type: "thinking", thinking: "…" }] }, "empty"],
    ["blank text", { content: [{ type: "text", text: "  " }] }, "empty"],
    ["no content at all", { stop_reason: "end_turn" }, "empty"],
    ["a body that is not an object", "nope", "unknown"],
  ],
};

const mistral: Provider = {
  name: "mistral",
  create: (options) => mistralAdapter({ apiKey: KEY, model: "mistral-test", ...options }),
  answer: (text) => ({ choices: [{ message: { content: text }, finish_reason: "stop" }] }),
  unusable: [
    [
      "a cut-off answer",
      { choices: [{ message: { content: "{" }, finish_reason: "length" }] },
      "incomplete",
    ],
    [
      "an answer cut off by the model",
      { choices: [{ message: { content: "{" }, finish_reason: "model_length" }] },
      "incomplete",
    ],
    ["an error as finish reason", { choices: [{ finish_reason: "error" }] }, "unknown"],
    ["blank text", { choices: [{ message: { content: " " }, finish_reason: "stop" }] }, "empty"],
    ["no message", { choices: [{ finish_reason: "stop" }] }, "empty"],
    ["content of an unknown kind", { choices: [{ message: { content: 7 } }] }, "empty"],
    ["no choices", { choices: [] }, "unknown"],
    ["a body that is not an object", null, "unknown"],
  ],
};

describe.each([anthropic, mistral])("$name adapter", (provider) => {
  it("returns the answer text untouched", async () => {
    const backend = fakeFetch({ status: 200, body: provider.answer('  {"a": 1}\n') });
    const adapter = provider.create({ fetch: backend.fetch });
    expect(await adapter.complete(await sampleRequest(), signal())).toEqual({
      text: '  {"a": 1}\n',
    });
    expect(adapter.provider).toBe(provider.name);
    expect(adapter.simulated).toBeUndefined();
  });

  it("sends exactly one request, without following redirects", async () => {
    const backend = fakeFetch({ status: 200, body: provider.answer("{}") });
    await provider.create({ fetch: backend.fetch }).complete(await sampleRequest(), signal());
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0]?.redirect).toBe("error");
    expect(backend.calls[0]?.headers["content-type"]).toBe("application/json");
  });

  it.each([
    [400, "request"],
    [401, "auth"],
    [402, "quota"],
    [403, "auth"],
    [404, "request"],
    [408, "timeout"],
    [413, "request"],
    [422, "request"],
    [429, "quota"],
    [500, "unavailable"],
    [503, "unavailable"],
    [504, "timeout"],
    [529, "unavailable"],
  ] as const)("maps HTTP %i onto the neutral kind %s", async (status, kind) => {
    const backend = fakeFetch({
      status,
      body: { error: { message: `key ${KEY} is wrong for 192.0.2.99` } },
    });
    const adapter = provider.create({ fetch: backend.fetch });
    expect(await kindOf(adapter.complete(await sampleRequest(), signal()))).toBe(kind);
    expect(backend.calls).toHaveLength(1);
    expect(errorKindForStatus(status)).toBe(kind);
  });

  it.each(provider.unusable)("treats %s as no answer", async (_, body, kind) => {
    const backend = fakeFetch({ status: 200, body });
    const adapter = provider.create({ fetch: backend.fetch });
    expect(await kindOf(adapter.complete(await sampleRequest(), signal()))).toBe(kind);
  });

  it("reports a network failure as unavailable, without the original error", async () => {
    const backend = fakeFetch({ throws: new TypeError(`fetch failed for key ${KEY}`) });
    const adapter = provider.create({ fetch: backend.fetch });
    expect(await kindOf(adapter.complete(await sampleRequest(), signal()))).toBe("unavailable");
  });

  it("reports an unreadable body as unavailable", async () => {
    const adapter = provider.create({ fetch: fakeFetch({ brokenJson: true }).fetch });
    expect(await kindOf(adapter.complete(await sampleRequest(), signal()))).toBe("unavailable");
  });

  it("stops when the signal aborts, and does not start after an abort", async () => {
    const backend = fakeFetch({ hangs: true });
    const adapter = provider.create({ fetch: backend.fetch });
    const controller = new AbortController();
    const pending = kindOf(adapter.complete(await sampleRequest(), controller.signal));
    controller.abort();
    expect(await pending).toBe("aborted");

    expect(await kindOf(adapter.complete(await sampleRequest(), AbortSignal.abort()))).toBe(
      "aborted",
    );
    expect(backend.calls).toHaveLength(1);
  });

  it("does not show the key when the adapter is printed or serialised", () => {
    const adapter = provider.create({ fetch: fakeFetch({ hangs: true }).fetch });
    expect(inspect(adapter, { depth: 5, showHidden: true })).not.toContain(KEY);
    expect(JSON.stringify(adapter)).not.toContain(KEY);
  });

  it("accepts https and local http as base URL, nothing else", async () => {
    const backend = fakeFetch({ status: 200, body: provider.answer("{}") });
    const local = provider.create({ fetch: backend.fetch, baseUrl: "http://127.0.0.1:8080/" });
    await local.complete(await sampleRequest(), signal());
    expect(backend.calls[0]?.url).toMatch(/^http:\/\/127\.0\.0\.1:8080\/v1\//);

    for (const baseUrl of [
      "http://api.example.org",
      "ftp://api.example.org",
      "not a url",
      "https://user:pw@api.example.org",
    ]) {
      expect(() => provider.create({ fetch: backend.fetch, baseUrl })).toThrow(GateConfigError);
    }
  });
});

describe("anthropic adapter: the request", () => {
  it("sends system text, data and the schema in the documented form", async () => {
    const backend = fakeFetch({ status: 200, body: anthropic.answer("{}") });
    const request = await sampleRequest();
    await anthropicAdapter({
      apiKey: KEY,
      model: "claude-test",
      effort: "low",
      fetch: backend.fetch,
    }).complete(request, signal());

    const call = backend.calls[0]!;
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    expect(call.headers).toMatchObject({
      "x-api-key": KEY,
      "anthropic-version": ANTHROPIC_API_VERSION,
    });
    expect(call.body).toEqual({
      model: "claude-test",
      max_tokens: 1024,
      system: request.messages[0]!.content,
      messages: [{ role: "user", content: request.messages[1]!.content }],
      output_config: {
        effort: "low",
        format: { type: "json_schema", schema: expect.any(Object) as unknown },
      },
    });
    expect(call.body).not.toHaveProperty("temperature");
    // What the API cannot enforce is removed from the schema sent to it.
    const schema = JSON.stringify(call.body["output_config"]);
    expect(schema).not.toMatch(/maxLength|minLength/);
    expect(schema).toContain('"additionalProperties":false');
  });

  it("can do without structured output and joins several text blocks", async () => {
    const backend = fakeFetch({
      status: 200,
      body: {
        content: [
          { type: "thinking", thinking: "…" },
          { type: "text", text: '{"a":' },
          { type: "text", text: " 1}" },
        ],
        stop_reason: "end_turn",
      },
    });
    const adapter = anthropicAdapter({
      apiKey: KEY,
      model: "claude-test",
      structuredOutput: false,
      apiVersion: "2023-06-01",
      fetch: backend.fetch,
    });
    expect(await adapter.complete(await sampleRequest(), signal())).toEqual({ text: '{"a": 1}' });
    expect(backend.calls[0]?.body).not.toHaveProperty("output_config");
    expect(backend.calls[0]?.headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("requires a key and a model", () => {
    expect(() => anthropicAdapter({ apiKey: "", model: "m" })).toThrow(/apiKey is required/);
    expect(() => anthropicAdapter({ apiKey: KEY, model: " " })).toThrow(/model is required/);
    expect(() => anthropicAdapter({ apiKey: undefined as never, model: "m" })).toThrow(
      GateConfigError,
    );
  });
});

describe("mistral adapter: the request", () => {
  it("sends both messages and the schema in the documented form", async () => {
    const backend = fakeFetch({ status: 200, body: mistral.answer("{}") });
    const request = await sampleRequest();
    await mistralAdapter({ apiKey: KEY, model: "mistral-test", fetch: backend.fetch }).complete(
      { ...request, task: { id: "my.task", version: "1" } },
      signal(),
    );

    const call = backend.calls[0]!;
    expect(call.url).toBe("https://api.mistral.ai/v1/chat/completions");
    expect(call.headers).toMatchObject({ authorization: `Bearer ${KEY}` });
    expect(call.body).toEqual({
      model: "mistral-test",
      max_tokens: 1024,
      messages: [
        { role: "system", content: request.messages[0]!.content },
        { role: "user", content: request.messages[1]!.content },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "my_task", schema: expect.any(Object) as unknown, strict: true },
      },
    });
  });

  it("can do without structured output and reads content given as chunks", async () => {
    const backend = fakeFetch({
      status: 200,
      body: {
        choices: [
          {
            message: {
              content: [
                { type: "thinking", thinking: [] },
                { type: "text", text: '{"a":' },
                { text: " 1}" },
                "stray",
              ],
            },
            finish_reason: "stop",
          },
        ],
      },
    });
    const adapter = mistralAdapter({
      apiKey: KEY,
      model: "mistral-test",
      structuredOutput: false,
      fetch: backend.fetch,
    });
    expect(await adapter.complete(await sampleRequest(), signal())).toEqual({ text: '{"a": 1}' });
    expect(backend.calls[0]?.body).not.toHaveProperty("response_format");
  });

  it("requires a key and a model", () => {
    expect(() => mistralAdapter({ apiKey: "", model: "m" })).toThrow(/apiKey is required/);
    expect(() => mistralAdapter({ apiKey: KEY, model: "" })).toThrow(/model is required/);
  });
});

describe("adapters: the global fetch", () => {
  it("is used when no replacement is given", async () => {
    const original = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = ((input: string) => {
      seen.push(input);
      return Promise.resolve(new Response("{}", { status: 503 }));
    }) as typeof fetch;
    try {
      const request = await sampleRequest();
      const adapters = [
        anthropicAdapter({ apiKey: KEY, model: "m" }),
        mistralAdapter({ apiKey: KEY, model: "m" }),
      ];
      for (const adapter of adapters) {
        expect(await kindOf(adapter.complete(request, signal()))).toBe("unavailable");
      }
    } finally {
      globalThis.fetch = original;
    }
    expect(seen).toEqual([
      "https://api.anthropic.com/v1/messages",
      "https://api.mistral.ai/v1/chat/completions",
    ]);
  });
});
