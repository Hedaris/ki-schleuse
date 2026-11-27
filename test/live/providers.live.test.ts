/**
 * Tests against real providers. They are skipped unless you ask for them, because they cost
 * money and send data over the network:
 *
 *   KI_SCHLEUSE_LIVE=1 ANTHROPIC_API_KEY=… ANTHROPIC_MODEL=… npm run test:live
 *   KI_SCHLEUSE_LIVE=1 MISTRAL_API_KEY=…   MISTRAL_MODEL=…   npm run test:live
 *
 * They are never part of `npm test` or of CI. The data sent is the invented fixture below.
 */
import { describe, expect, it } from "vitest";
import {
  allowlistPolicy,
  anthropicAdapter,
  createGate,
  defineProposalTask,
  memoryAuditLog,
  mistralAdapter,
  type LlmPort,
} from "../../src/index.js";

const live = process.env["KI_SCHLEUSE_LIVE"] === "1";
const env = (name: string): string | undefined => process.env[name] ?? undefined;

const providers: [name: string, create: () => LlmPort | undefined][] = [
  [
    "anthropic",
    () => {
      const apiKey = env("ANTHROPIC_API_KEY");
      const model = env("ANTHROPIC_MODEL");
      return apiKey && model ? anthropicAdapter({ apiKey, model, effort: "low" }) : undefined;
    },
  ],
  [
    "mistral",
    () => {
      const apiKey = env("MISTRAL_API_KEY");
      const model = env("MISTRAL_MODEL");
      return apiKey && model ? mistralAdapter({ apiKey, model }) : undefined;
    },
  ],
];

describe.skipIf(!live).each(providers)("live: %s", (_, create) => {
  const llm = create();

  it.skipIf(!llm)("answers the fixture with a valid proposal", async () => {
    const audit = memoryAuditLog();
    const gate = createGate({
      policy: allowlistPolicy({ allow: ["internal"] }),
      task: defineProposalTask({
        id: "live-check",
        version: "1",
        instructions:
          "Summarise the situation in at most two sentences and propose at most one option.",
        fields: ["what"],
      }),
      llm: llm!,
      audit,
      timeoutMs: 45_000,
    });

    const result = await gate.run({
      subject: "internal",
      data: { what: "The certificate of shop.example.org expires in three days." },
      options: [
        { id: "A", label: "Check the renewal job" },
        { id: "B", label: "Wait", selectable: false },
      ],
      sources: [{ id: "S1", title: "Monitoring", text: "Renewal failed with 401 from 192.0.2.10" }],
    });

    // If this fails, the audit record says why – without any unredacted value.
    expect(result.status, JSON.stringify(audit.entries()[0], null, 2)).toBe("proposal");
    expect(JSON.stringify(audit.entries())).not.toMatch(/shop\.example\.org|192\.0\.2\.10/);
  });
});
