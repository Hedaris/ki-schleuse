/**
 * Every adapter has to pass the contract – yours too. The contract needs your adapter wired to
 * a backend that behaves in three ways; here that is a fake `fetch`. No network involved.
 */
import { llmPortContract } from "@hedaris/ki-schleuse/contract";
import { describe, it } from "vitest";
import { localAdapter } from "./adapter.js";

const adapterWith = (fetch: typeof globalThis.fetch) =>
  localAdapter({ baseUrl: "http://127.0.0.1:8080", model: "local-test", fetch });

describe("local adapter fulfils the contract of the LLM port", () => {
  const cases = llmPortContract({
    respondingWith: (text) =>
      adapterWith(() =>
        Promise.resolve(Response.json({ choices: [{ message: { content: text } }] })),
      ),
    failingWith: (providerMessage) =>
      adapterWith(() =>
        Promise.resolve(Response.json({ error: { message: providerMessage } }, { status: 500 })),
      ),
    hanging: () =>
      adapterWith(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      ),
  });

  for (const testCase of cases) it(testCase.name, testCase.run);
});
