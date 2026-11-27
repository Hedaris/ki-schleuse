import { describe, expect, it } from "vitest";
import { ContractViolation, llmPortContract, type ContractSetup } from "../src/contract/index.js";
import {
  anthropicAdapter,
  LlmError,
  mistralAdapter,
  simulatorAdapter,
  type LlmPort,
} from "../src/index.js";
import { fakeFetch } from "./adapters/fake-fetch.js";

const KEY = "test-key-invented-0000";

const simulator: ContractSetup = {
  respondingWith: (text) => simulatorAdapter({ respond: () => text }),
  failingWith: () => simulatorAdapter({ fault: "provider_error" }),
  hanging: () => simulatorAdapter({ fault: "hang" }),
};

const anthropic: ContractSetup = {
  respondingWith: (text) =>
    anthropicAdapter({
      apiKey: KEY,
      model: "claude-test",
      fetch: fakeFetch({ status: 200, body: { content: [{ type: "text", text }] } }).fetch,
    }),
  failingWith: (message) =>
    anthropicAdapter({
      apiKey: KEY,
      model: "claude-test",
      fetch: fakeFetch({ status: 401, body: { error: { message } } }).fetch,
    }),
  hanging: () =>
    anthropicAdapter({
      apiKey: KEY,
      model: "claude-test",
      fetch: fakeFetch({ hangs: true }).fetch,
    }),
};

const mistral: ContractSetup = {
  respondingWith: (text) =>
    mistralAdapter({
      apiKey: KEY,
      model: "mistral-test",
      fetch: fakeFetch({ status: 200, body: { choices: [{ message: { content: text } }] } }).fetch,
    }),
  failingWith: (message) =>
    mistralAdapter({
      apiKey: KEY,
      model: "mistral-test",
      fetch: fakeFetch({ throws: new TypeError(message) }).fetch,
    }),
  hanging: () =>
    mistralAdapter({ apiKey: KEY, model: "mistral-test", fetch: fakeFetch({ hangs: true }).fetch }),
};

describe.each([
  ["simulator", simulator],
  ["anthropic", anthropic],
  ["mistral", mistral],
])("contract of the LLM port: %s adapter", (_, setup) => {
  for (const testCase of llmPortContract(setup)) it(testCase.name, testCase.run);
});

describe("the contract itself", () => {
  const good = (text: string): LlmPort => simulatorAdapter({ respond: () => text });

  /** Runs the contract against a faulty setup and returns the names of the cases that fail. */
  async function failures(overrides: Partial<ContractSetup>): Promise<string[]> {
    const failed: string[] = [];
    for (const testCase of llmPortContract({ ...simulator, timeoutMs: 200, ...overrides })) {
      try {
        await testCase.run();
      } catch (error) {
        expect(error).toBeInstanceOf(ContractViolation);
        failed.push(testCase.name);
      }
    }
    return failed;
  }

  it("has a stable list of cases with unique names", () => {
    const names = llmPortContract(simulator).map((testCase) => testCase.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toHaveLength(14);
  });

  it("catches an adapter without a name", async () => {
    expect(
      await failures({ respondingWith: (text) => ({ ...good(text), provider: "" }) }),
    ).toContain("names its provider and model");
    expect(await failures({ respondingWith: (text) => ({ ...good(text), model: "" }) })).toContain(
      "names its provider and model",
    );
  });

  it("catches an adapter that changes the answer", async () => {
    const meddling = (text: string): LlmPort => ({
      ...good(text),
      complete: () => Promise.resolve({ text: text.replace("expires soon", "is fine") }),
    });
    expect(await failures({ respondingWith: meddling })).toEqual([
      "turns a valid answer into a proposal",
    ]);
  });

  it("catches an adapter that lets the provider's message through", async () => {
    const leaky = (message: string): LlmPort => ({
      ...good(""),
      complete: () => Promise.reject(new Error(message)),
    });
    expect(await failures({ failingWith: leaky })).toEqual([
      "reports provider failures as a neutral LlmError",
    ]);

    const attached = (message: string): LlmPort => ({
      ...good(""),
      complete: () => {
        const error = new LlmError("unavailable");
        error.cause = new Error(message);
        return Promise.reject(error);
      },
    });
    expect(await failures({ failingWith: attached })).toEqual([
      "reports provider failures as a neutral LlmError",
    ]);

    const inMessage = (message: string): LlmPort => ({
      ...good(""),
      complete: () => {
        const error = new LlmError("unavailable");
        error.message = message;
        return Promise.reject(error);
      },
    });
    expect(await failures({ failingWith: inMessage })).toEqual([
      "reports provider failures as a neutral LlmError",
    ]);
  });

  it("catches an adapter that answers although its backend failed", async () => {
    expect(await failures({ failingWith: () => good("{}") })).toEqual([
      "reports provider failures as a neutral LlmError",
    ]);
  });

  it("catches an adapter that ignores the abort signal", async () => {
    const deaf = (): LlmPort => ({
      ...good(""),
      complete: () => new Promise(() => undefined),
    });
    expect(await failures({ hanging: deaf })).toEqual(["stops when the signal aborts"]);
  }, 10_000);

  it("catches an adapter that answers instead of hanging or rejects with a plain error", async () => {
    expect(await failures({ hanging: () => good("{}") })).toEqual(
      expect.arrayContaining(["stops when the signal aborts", "is cut off by the time limit"]),
    );
    const rude = (): LlmPort => ({
      ...good(""),
      complete: (_, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    });
    expect(await failures({ hanging: rude })).toEqual(["stops when the signal aborts"]);
  });

  it("catches an adapter that swallows an invalid answer", async () => {
    const VALID = JSON.stringify({
      summary: "All fine.",
      proposal: { optionId: "A", rationale: "Because." },
      sources: ["S1"],
    });
    // "Repairs" everything that is not the expected JSON – the gate must never see a repair.
    const repairing = (text: string): LlmPort =>
      good(text.startsWith("{") && !text.includes("measure") ? text : VALID);
    expect(await failures({ respondingWith: repairing })).toEqual([
      "has an invalid answer discarded as a whole (not_json)",
      "has an invalid answer discarded as a whole (schema)",
    ]);
  });
});
