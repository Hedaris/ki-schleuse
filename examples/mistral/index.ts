/**
 * The same pipeline with a real model from Mistral, and an answer schema of your own.
 * This makes one paid API call.
 *
 *   npm run build
 *   MISTRAL_API_KEY=… node examples/mistral/index.ts
 *
 * Without a key the example stops before anything is sent.
 */
import {
  allowlistPolicy,
  createGate,
  defineTask,
  memoryAuditLog,
  mistralAdapter,
} from "@hedaris/ki-schleuse";
import { z } from "zod";

/** Your own answer form. Unknown fields are a violation; so is anything over the limits. */
const classification = z.strictObject({
  category: z.enum(["outage", "degradation", "maintenance", "unclear"]),
  reason: z.string().trim().min(1).max(400),
  sources: z.array(z.string()).min(1),
});

export async function main(print: (line: string) => void = console.log): Promise<void> {
  const apiKey = process.env["MISTRAL_API_KEY"];
  if (!apiKey) {
    print("Set MISTRAL_API_KEY to run this example. Nothing was sent.");
    return;
  }

  const gate = createGate({
    policy: allowlistPolicy<{ classification: string }>({
      allow: ["internal"],
      labelOf: (subject) => subject.classification,
    }),
    task: defineTask({
      id: "incident-classification",
      version: "1",
      instructions: "Classify the incident. Name the sources you rely on.",
      fields: ["title"],
      schema: classification,
      // Tells the gate where the cited sources are, so that it can check them.
      references: { sources: (answer) => answer.sources },
    }),
    llm: mistralAdapter({
      apiKey,
      model: process.env["MISTRAL_MODEL"] ?? "mistral-large-latest",
    }),
    audit: memoryAuditLog(),
  });

  const result = await gate.run({
    subject: { classification: "internal" },
    data: { title: "Shop answers slowly since 09:00" },
    sources: [
      { id: "S1", title: "Monitoring", text: "p95 latency 4.2 s on shop.example.org since 09:00" },
    ],
  });

  print(
    result.status === "proposal"
      ? `${result.proposal.category}: ${result.proposal.reason}`
      : `${result.status} (${result.reason}): ${result.message}`,
  );
}

if (import.meta.main) await main();
