import { describe, expect, it } from "vitest";
import {
  LlmError,
  proposalSchema,
  simulatorAdapter,
  SIMULATOR_FAULTS,
  SIMULATOR_MODEL,
  SIMULATOR_PROVIDER,
  toProviderSchema,
  type LlmRequest,
} from "../../src/index.js";
import { INPUT, setup } from "../helpers.js";

async function sampleRequest(input = INPUT): Promise<LlmRequest> {
  const { gate, calls } = setup();
  await gate.run(input);
  return calls[0]!.request;
}

const signal = (): AbortSignal => new AbortController().signal;

describe("simulator adapter", () => {
  it("never passes for a real AI", () => {
    const adapter = simulatorAdapter();
    expect(adapter).toMatchObject({
      provider: SIMULATOR_PROVIDER,
      model: SIMULATOR_MODEL,
      simulated: true,
    });
  });

  it("answers the same request the same way, in the form of the proposal schema", async () => {
    const request = await sampleRequest();
    const first = await simulatorAdapter().complete(request, signal());
    const second = await simulatorAdapter().complete(request, signal());
    expect(second).toEqual(first);

    const answer = proposalSchema.parse(JSON.parse(first.text));
    expect(answer.summary).toBe(
      "Simulated answer – no real AI was involved. Received 2 fields, 3 options and 2 sources.",
    );
    expect(answer.proposal.optionId).toBe("A");
    expect(answer.sources).toEqual(["S1", "S2"]);
    expect(answer.uncertainty).toMatch(/simulator/);
  });

  it("proposes nothing if nothing is selectable", async () => {
    const request = await sampleRequest({
      subject: "internal",
      data: { what: "x" },
      options: [{ id: "A", label: "x", selectable: false }],
      sources: [{ id: "S1", title: "only one" }],
    });
    const answer = proposalSchema.parse(
      JSON.parse((await simulatorAdapter().complete(request, signal())).text),
    );
    expect(answer.proposal.optionId).toBeNull();
    expect(answer.summary).toMatch(/1 field, 1 option and 1 source\./);
  });

  it("falls back to an unknown option if there is no unselectable one", async () => {
    const request = await sampleRequest({ subject: "internal", data: { what: "x" } });
    const { text } = await simulatorAdapter({ fault: "unselectable_option" }).complete(
      request,
      signal(),
    );
    expect(JSON.parse(text)).toMatchObject({ proposal: { optionId: "DOES-NOT-EXIST" } });
  });

  it("lets a custom responder answer with text or data", async () => {
    const request = await sampleRequest();
    expect(
      await simulatorAdapter({ respond: () => "plain text" }).complete(request, signal()),
    ).toEqual({ text: "plain text" });
    expect(
      await simulatorAdapter({ respond: (r) => ({ task: r.task.id }) }).complete(request, signal()),
    ).toEqual({ text: '{"task":"triage"}' });
  });

  it("turns a responder that throws into a neutral error", async () => {
    const adapter = simulatorAdapter({
      respond: () => {
        throw new Error("secret detail");
      },
    });
    await expect(adapter.complete(await sampleRequest(), signal())).rejects.toMatchObject({
      name: "LlmError",
      kind: "unknown",
      message: "Provider call failed",
    });
  });

  it("rejects at once if the call is already aborted", async () => {
    await expect(
      simulatorAdapter().complete(await sampleRequest(), AbortSignal.abort()),
    ).rejects.toBeInstanceOf(LlmError);
  });

  it("knows every fault it lists", async () => {
    const request = await sampleRequest();
    for (const fault of SIMULATOR_FAULTS) {
      const controller = new AbortController();
      const pending = simulatorAdapter({ fault }).complete(request, controller.signal);
      controller.abort();
      const outcome = await pending.then(
        (response) => response.text,
        (error: unknown) => error,
      );
      if (fault === "hang" || fault === "provider_error") {
        expect(outcome).toBeInstanceOf(LlmError);
      } else {
        expect(typeof outcome).toBe("string");
      }
    }
  });
});

describe("schema for providers", () => {
  it("removes what structured-output modes reject and closes objects", () => {
    expect(
      toProviderSchema({
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 5, pattern: "^a", format: "email" },
          nick: { type: "string", format: "color" },
          age: { type: "integer", minimum: 0, maximum: 150, multipleOf: 1 },
          tags: {
            type: "array",
            items: { type: "string", maxLength: 3 },
            minItems: 1,
            maxItems: 9,
          },
          pair: {
            type: "array",
            prefixItems: [{ type: "number", exclusiveMinimum: 0 }],
            minItems: 2,
          },
          free: { type: "object", additionalProperties: { type: "string" } },
          either: { oneOf: [{ type: "string", minLength: 2 }, { $ref: "#/$defs/id" }, true] },
          kind: { enum: ["minimum", "pattern"], default: "minimum" },
        },
        required: ["name"],
        additionalProperties: true,
        $defs: { id: { type: "string", pattern: "^[a-z]+$" }, any: true },
      }),
    ).toEqual({
      type: "object",
      properties: {
        name: { type: "string", format: "email" },
        nick: { type: "string" },
        age: { type: "integer" },
        tags: { type: "array", items: { type: "string" }, minItems: 1 },
        pair: { type: "array", prefixItems: [{ type: "number" }] },
        free: { type: "object", additionalProperties: false },
        either: { anyOf: [{ type: "string" }, { $ref: "#/$defs/id" }, true] },
        kind: { enum: ["minimum", "pattern"], default: "minimum" },
      },
      required: ["name"],
      additionalProperties: false,
      $defs: { id: { type: "string" }, any: true },
    });
  });

  it("closes objects that only list properties and keeps minItems 0", () => {
    expect(toProviderSchema({ properties: { a: { type: "array", minItems: 0 } } })).toEqual({
      properties: { a: { type: "array", minItems: 0 } },
      additionalProperties: false,
    });
  });
});
