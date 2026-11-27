/**
 * The 30-second example: the whole pipeline with the simulator. No API key, no network.
 *
 *   npm run build && node examples/basic/index.ts
 */
import {
  allowlistPolicy,
  createGate,
  defineProposalTask,
  memoryAuditLog,
  simulatorAdapter,
} from "@hedaris/ki-schleuse";

export async function main(print: (line: string) => void = console.log): Promise<void> {
  const audit = memoryAuditLog();
  const gate = createGate({
    // 1 – blocked unless released: only these classifications may go to a model.
    policy: allowlistPolicy({ allow: ["public", "internal"] }),
    // 2 – only the declared fields are passed on. 4 – instructions are versioned.
    task: defineProposalTask({
      id: "incident-triage",
      version: "1",
      instructions: "Summarise the incident and propose at most one of the options.",
      fields: ["title", "log"],
    }),
    llm: simulatorAdapter(),
    audit,
  });

  const result = await gate.run({
    subject: "internal",
    data: {
      title: "Certificate renewal failed",
      log: "03:00:02 ERROR renewal for shop.example.org from 192.0.2.10 failed, token=tok_DEMO_1234",
      customer: "never sent – the task does not declare this field",
    },
    options: [
      { id: "A", label: "Check the renewal job" },
      { id: "B", label: "Replace the certificate by hand", selectable: false },
    ],
    sources: [{ id: "S1", title: "Renewal log" }],
  });

  if (result.status !== "proposal") {
    print(`${result.status}: ${result.message}`);
    return;
  }
  print(`Proposal: option ${result.proposedOptionId ?? "none"} – ${result.proposal.summary}`);
  print(`Real AI involved: ${result.llm.simulated ? "no (simulator)" : "yes"}`);
  print(`Redactions: ${JSON.stringify(result.redactions)}`);
  // 7 – the audit log holds exactly what the model saw: placeholders, never the values.
  const [record] = audit.entries();
  if (record?.kind === "run") {
    print("What the model saw:");
    print(record.sentMessages?.[1]?.content ?? "");
  }

  // 8 – a human decides. Deviating from the proposal needs a reason.
  const decision = await gate.decide(result, { optionId: "A", decidedBy: "operator-1" });
  print(
    `Decision recorded: option ${decision.chosenOptionId ?? "none"}, deviates: ${String(decision.deviates)}`,
  );
}

if (import.meta.main) await main();
