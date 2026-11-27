/**
 * The same pipeline with a real model from Anthropic. This makes one paid API call.
 *
 *   npm run build
 *   ANTHROPIC_API_KEY=… node examples/anthropic/index.ts
 *
 * Without a key the example stops before anything is sent.
 */
import {
  allowlistPolicy,
  anthropicAdapter,
  createGate,
  defineProposalTask,
  jsonlAuditLog,
} from "@hedaris/ki-schleuse";

export async function main(print: (line: string) => void = console.log): Promise<void> {
  const apiKey = process.env["ANTHROPIC_API_KEY"];
  if (!apiKey) {
    print("Set ANTHROPIC_API_KEY to run this example. Nothing was sent.");
    return;
  }

  const gate = createGate({
    policy: allowlistPolicy({ allow: ["internal"] }),
    task: defineProposalTask({
      id: "incident-triage",
      version: "1",
      instructions:
        "Summarise the incident in at most three sentences and propose at most one of the options.",
      fields: ["title"],
    }),
    // Any current model id works. There is no default in the library – models change.
    llm: anthropicAdapter({
      apiKey,
      model: process.env["ANTHROPIC_MODEL"] ?? "claude-opus-5-5",
      effort: "low",
    }),
    // One line per run, containing exactly what the model saw.
    audit: jsonlAuditLog("audit.jsonl"),
    timeoutMs: 30_000,
  });

  const result = await gate.run({
    subject: "internal",
    data: { title: "Certificate renewal failed three nights in a row" },
    options: [
      { id: "A", label: "Check the renewal job and fix the cause" },
      { id: "B", label: "Renew the credentials of the DNS provider" },
    ],
    sources: [
      {
        id: "S1",
        title: "Renewal log",
        text: "03:00:02 ERROR 401 Unauthorized from dns-api.example.org (192.0.2.10), token=tok_DEMO_1234",
      },
    ],
  });

  if (result.status === "proposal") {
    print(`Model: ${result.llm.provider}/${result.llm.model}`);
    print(`Summary: ${result.restore(result.proposal.summary)}`);
    print(`Proposed option: ${result.proposedOptionId ?? "none"}`);
  } else {
    // "blocked" or "failed": there is never a partial answer.
    print(`${result.status} (${result.reason}): ${result.message}`);
  }
}

if (import.meta.main) await main();
