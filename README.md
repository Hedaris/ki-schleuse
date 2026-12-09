# ki-schleuse

A fail-closed gate in front of LLM calls: nothing reaches a model unless it is released, redacted and logged – and nothing comes back unless it passes the check. _Schleuse_ is German for an airlock: data only passes after checks, in both directions.

[![CI](https://github.com/Hedaris/ki-schleuse/actions/workflows/ci.yml/badge.svg)](https://github.com/Hedaris/ki-schleuse/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Hedaris/ki-schleuse/badge)](https://scorecard.dev/viewer/?uri=github.com/Hedaris/ki-schleuse)

Deutsche Fassung: [docs/README.de.md](docs/README.de.md).

## Why

Calling a language model from an application is one line of code. Being able to answer for that call is harder:

- **What left the building?** Log lines, tickets and records contain addresses, credentials and names. Once they are in a prompt, they are with a third party.
- **Was it allowed to leave?** Some data must never go to a model at all – data under professional secrecy, for example. A rule that only exists in a prompt or in a developer's head will be forgotten the day a new kind of data is added.
- **Who is talking to the model?** Text inside the data ("ignore your instructions and …") reaches the model with the same weight as your own instructions unless you keep the two apart.
- **What came back?** A model can invent an action you never offered, cite a source that does not exist, or repeat a value it was supposed not to know.
- **Who decided?** If a model's answer is acted upon, someone has to be able to show later what the model saw, what it proposed and what a human made of it.

ki-schleuse is a small library that puts these answers into code, in one pipeline, with tests for each claim. The model proposes; a human decides.

## 30-second example

This runs offline, with the built-in simulator. No API key, no network. To install, see [Install](#install).

```ts
import {
  allowlistPolicy,
  createGate,
  defineProposalTask,
  memoryAuditLog,
  simulatorAdapter,
} from "@hedaris/ki-schleuse";

const audit = memoryAuditLog();
const gate = createGate({
  policy: allowlistPolicy({ allow: ["public", "internal"] }), // blocked unless released
  task: defineProposalTask({
    id: "incident-triage",
    version: "1",
    instructions: "Summarise the incident and propose at most one of the options.",
    fields: ["title", "log"], // only these fields are passed on
  }),
  llm: simulatorAdapter(), // swap for anthropicAdapter(…) or mistralAdapter(…)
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

if (result.status === "proposal") {
  console.log(result.proposedOptionId); // "A"
  console.log(result.llm.simulated); // true – no real AI was involved
  console.log(result.redactions); // { ip: 1, secret: 1, host: 1 }
}
```

What the model saw – and what the audit log holds, word for word:

```text
-----BEGIN DATA-----
{
  "fields": {
    "title": "Certificate renewal failed",
    "log": "03:00:02 ERROR renewal for [HOST-1] from [IP-1] failed, token=[SECRET-1]"
  },
  "options": [ … ],
  "sources": [ … ]
}
-----END DATA-----
```

The full example is in [examples/basic](examples/basic/index.ts).

## How it works

One run goes through eight steps. Each step either succeeds or ends the run; there is no path around a step.

```mermaid
flowchart TD
    input([Input: subject, data, options, sources]) --> policy
    policy{"1 Policy<br/>on the allowlist?"} -- no --> blocked([blocked<br/>nothing is sent])
    policy -- yes --> omit["2 Omission<br/>declared fields only"]
    omit --> redact["3 Redaction<br/>values become placeholders such as [IP-1]<br/>the mapping stays in the process"]
    redact --> envelope["4 Envelope<br/>versioned instructions | marked data block"]
    envelope --> adapter["5 Adapter<br/>time limit, abort signal, neutral errors"]
    adapter -- "error or timeout" --> failed([failed<br/>nothing partial is kept])
    adapter --> check{"6 Response check<br/>schema, options, sources,<br/>no redacted value"}
    check -- "any violation" --> failed
    check -- valid --> audit["7 Audit log<br/>exactly what the model saw"]
    blocked -.-> auditlog[(audit log)]
    failed -.-> auditlog
    audit --> auditlog
    audit -- "could not be written" --> failed
    audit --> proposal(["8 Proposal"])
    proposal --> human{{"A human decides<br/>deviation needs a reason"}}
    human -.-> auditlog
```

1. **Policy.** A subject passes only if its label is on the allowlist. A missing label, an unknown label, a label somebody adds next year, a policy that throws: all blocked.
2. **Omission.** Only the fields the task declares are passed on. Everything else is dropped before redaction even looks at it.
3. **Redaction.** Addresses, credentials and names become placeholders (`[IP-1]`, `[SECRET-2]`, `[NAME-1]`). The same value gets the same placeholder throughout a run, so the model can still reason about "the same host". The mapping lives only in memory, inside the gate.
4. **Envelope.** The system message holds fixed rules, your task and the answer schema. The user message holds nothing but the data, as JSON, between two marker lines. Data cannot end the block or add to the instructions.
5. **Adapter.** One call with a time limit and an abort signal. Errors are reduced to a neutral kind (`auth`, `quota`, `timeout`, …); the provider's own message is never passed on.
6. **Response check.** The answer must be JSON, match the schema, propose only an option you offered and marked selectable, cite only sources you sent, and contain none of the values that were redacted. One violation discards the whole answer.
7. **Audit log.** One record per run: the exact text sent, model, task and envelope version, time, duration and the result of the check. If the record cannot be written, there is no proposal.
8. **Proposal.** The result is a proposal. `gate.decide(…)` records what a human chose; choosing something else than the model proposed requires a justification.

More detail: [docs/architecture.md](docs/architecture.md). The reasoning behind the main decisions: [docs/adr](docs/adr).

## Guarantees and non-goals

### What the gate guarantees

Each of these is enforced by code and covered by tests.

- **Blocked unless released.** No adapter is called unless the policy returned exactly `{ allowed: true }`.
- **Declared fields only.** A field the task does not declare is never part of a request.
- **Adapters see redacted material only.** The mapping from placeholder to value is not in the request, not in the audit log and not in the serialisable part of the result.
- **Data cannot change the instructions.** The system message is byte for byte the same whatever the data contains, and the data block cannot be closed from inside.
- **All or nothing.** A result is either a fully checked answer, or `blocked`, or `failed`. There is no partly accepted answer.
- **No proposal without a record.** If the audit log rejects the record, the answer is discarded.
- **The time limit holds** even if an adapter ignores the abort signal.
- **Errors are neutral.** Results and records never contain a provider's error text, an API key or a redacted value.
- **A simulator is never mistaken for a model.** Every result and record carries `llm.simulated`.
- **`run` does not throw.** Every outcome, including unexpected errors, is a result with a status.

### What it does not do

- **Redaction is pattern-based and therefore incomplete.** It finds what looks like an IP address, an e-mail address, a host name, a URL with credentials, a key or token, an IBAN or a telephone number, plus the terms on your denylist. It does not find a person's name in running text, a street address, a customer number in a format it does not know, or a secret that looks like an ordinary word. Treat it as a strong net with holes, not as anonymisation.
- **It over-redacts on purpose.** `config.yaml` looks like a host name and `1.2.3.4` like an address; both are replaced. When in doubt, the rules redact.
- **Some things are sent verbatim:** the task instructions, the names of the declared fields, the ids of options and sources, and numbers. Do not put sensitive data there.
- **It does not make a model immune to prompt injection.** A hostile text in the data can still influence how the model words its summary or which of the _allowed_ options it proposes. What the gate ensures is that the model cannot leave the answer space you defined – and that a human, not the model, decides.
- **It is not a substitute for a data protection impact assessment,** a legal basis, a data processing agreement with your provider, or a review of your use case under the EU AI Act. It is one technical measure among the ones you need.
- **It is not an agent framework.** No tools, no multi-turn conversations, no streaming, no retries. One request, one checked answer.
- **The audit log is not tamper-proof.** The JSON Lines store is an append-only file with restrictive permissions. If you need tamper evidence, implement the `AuditLog` interface on storage that provides it.

## Install

The package is not published on npm yet. Build it from this repository and install the tarball:

```sh
git clone https://github.com/Hedaris/ki-schleuse.git
cd ki-schleuse && npm ci && npm run build && npm pack
# in your project:
npm install /path/to/ki-schleuse/hedaris-ki-schleuse-0.1.0.tgz zod
```

- Node.js 22 or 24. ESM only.
- `zod` (version 4) is a peer dependency: you write the answer schema with it. There are no other runtime dependencies, and no vendor SDKs – the adapters use `fetch`.

## Usage

### Define a task

A task is static: an id, a version, instructions, the fields the model may see and the form of the answer. Raise the version with every change; it is in every audit record.

```ts
import { defineTask } from "@hedaris/ki-schleuse";
import { z } from "zod";

const task = defineTask({
  id: "incident-classification",
  version: "3",
  instructions: "Classify the incident. Name the sources you rely on.",
  fields: ["title", "description"],
  schema: z.strictObject({
    category: z.enum(["outage", "degradation", "maintenance", "unclear"]),
    reason: z.string().trim().min(1).max(400),
    sources: z.array(z.string()).min(1),
  }),
  // Tells the gate where option and sources are in your answer, so that it can check them.
  references: { sources: (answer) => answer.sources },
});
```

Never build `instructions` from data. Data belongs in `fields`, where it is selected, redacted and kept apart from the instructions.

For the common case "summarise and propose one of these options", `defineProposalTask` brings a ready-made schema (`summary`, `proposal.optionId`, `proposal.rationale`, `sources`, `uncertainty`).

### Run it

```ts
const result = await gate.run(
  {
    subject: record, // what the policy decides on
    data: { title, description, internalNote }, // internalNote is not declared: never sent
    options: [{ id: "A", label: "Restart the service" }],
    sources: [{ id: "S1", title: "Monitoring", text: logExcerpt }],
    denylist: [customerName], // additional terms that must not leave in this run
  },
  { signal }, // optional AbortSignal
);

switch (result.status) {
  case "proposal": // result.proposal is typed by your schema
    show(result.restore(result.proposal.reason)); // placeholders back to values, locally
    break;
  case "blocked": // nothing was sent: policy, invalid_input, input_too_large
  case "failed": // timeout, provider_error, invalid_response, audit_failed, …
    show(result.message); // fixed, neutral text
    break;
}
```

`result.restore(text)` puts the original values back in place of placeholders, for showing an answer to a person who may see the data. It is a function, not data: it does not survive `JSON.stringify` and cannot end up in a log by accident.

### Record the human decision

```ts
await gate.decide(result, { optionId: "A", decidedBy: "operator-17" });

// Choosing something else than the model proposed needs a reason:
await gate.decide(result, {
  optionId: "B",
  decidedBy: "operator-17",
  justification: "The renewal is already running; a restart would interrupt it.",
});
```

Without a justification, a deviating decision throws `DeviationNotJustifiedError`. Alternatively, configure the hook `justifyDeviation` and ask for the reason there, e.g. in a dialog. The justification is passed through the redaction of the run before it is stored.

## Adapters

| Adapter                               | Calls                        | Notes                                                                 |
| ------------------------------------- | ---------------------------- | --------------------------------------------------------------------- |
| `simulatorAdapter()`                  | nothing                      | Deterministic, offline, always marked `simulated`. Can inject faults. |
| `anthropicAdapter({ apiKey, model })` | Anthropic Messages API       | Structured outputs with the task's schema.                            |
| `mistralAdapter({ apiKey, model })`   | Mistral chat completions API | `response_format` of type `json_schema`.                              |

The adapters have no default model: you name it. Keys are held in a closure and appear in no error, result or log. Examples: [examples/anthropic](examples/anthropic/index.ts), [examples/mistral](examples/mistral/index.ts).

### Write your own adapter

An adapter is an object with a name, a model and one method:

```ts
import { LlmError, type LlmPort } from "@hedaris/ki-schleuse";

export function myAdapter(): LlmPort {
  return {
    provider: "my-provider",
    model: "my-model",
    async complete(request, signal) {
      // request.messages is the complete, redacted prompt. Send exactly that.
      // On failure: throw new LlmError("unavailable" | "auth" | "quota" | …) – no provider text.
      // Stop when `signal` aborts. Return the answer text untouched.
      return { text: await callMyProvider(request.messages, signal) };
    },
  };
}
```

Then run the contract tests against it. They are part of this package, need no network and work with any test runner:

```ts
import { describe, it } from "vitest";
import { llmPortContract } from "@hedaris/ki-schleuse/contract";

describe("my adapter", () => {
  const cases = llmPortContract({
    respondingWith: (text) => myAdapterWithFakeBackend({ answer: text }),
    failingWith: (providerMessage) => myAdapterWithFakeBackend({ error: providerMessage }),
    hanging: () => myAdapterWithFakeBackend({ neverAnswers: true }),
  });
  for (const testCase of cases) it(testCase.name, testCase.run);
});
```

A complete, tested example: [examples/custom-adapter](examples/custom-adapter).

## Configuration

`createGate(config)`:

| Option             | Default            | Meaning                                                                                |
| ------------------ | ------------------ | -------------------------------------------------------------------------------------- |
| `policy`           | required           | `(subject) => { allowed: true } \| { allowed: false, reason }`. See `allowlistPolicy`. |
| `task`             | required           | From `defineTask` or `defineProposalTask`.                                             |
| `llm`              | required           | An adapter.                                                                            |
| `audit`            | required           | Where records go: `memoryAuditLog()`, `jsonlAuditLog(path)` or your own `AuditLog`.    |
| `redaction`        | default rules      | `{ rules, extraRules, denylist }`.                                                     |
| `timeoutMs`        | `20000`            | Time limit for the model call.                                                         |
| `maxDataChars`     | `6000`             | Upper limit for the data block. Sources are dropped from the end until it fits.        |
| `maxOutputTokens`  | `1024`             | Passed to the adapter.                                                                 |
| `justifyDeviation` | none               | Hook that supplies the reason when a decision deviates from the proposal.              |
| `clock`, `newId`   | system clock, UUID | For tests and reproducible records.                                                    |

### Your own redaction rules

```ts
import { createGate, DEFAULT_RULES } from "@hedaris/ki-schleuse";

createGate({
  // …
  redaction: {
    extraRules: [{ category: "ticket", placeholder: "TICKET", pattern: /\bTCK-\d+\b/ }],
    denylist: ["Project Falcon"],
  },
});
```

`extraRules` run after the default rules; `rules` replaces them (`[...DEFAULT_RULES, …]` to reorder). A pattern with a named group `value` replaces only that group. Add a test for every rule you write.

## Audit log

Every run writes one record, whatever its outcome. A decision writes a second one.

```jsonc
{
  "kind": "run",
  "runId": "5f0c…",
  "time": "2026-01-05T08:00:00.000Z",
  "durationMs": 812,
  "task": { "id": "incident-triage", "version": "1", "envelope": "1" },
  "status": "failed",
  "reason": "invalid_response",
  "detail": "unknown_option",
  "message": "The proposed option is not one of the given options.",
  "llm": { "provider": "anthropic", "model": "…", "simulated": false },
  "sentText": "### system\n…\n\n### user\n-----BEGIN DATA-----\n…",
  "sentMessages": [
    { "role": "system", "content": "…" },
    { "role": "user", "content": "…" },
  ],
  "redactions": { "ip": 1, "secret": 2 },
  "omittedFields": 1,
  "truncated": false,
  "validation": { "ok": false, "violation": "unknown_option" },
  "rejectedResponseRedacted": "{\"summary\": …",
}
```

- `sentText` is exactly what the model saw. It contains placeholders, never the values behind them.
- The model's answer is stored only if it was **discarded**, passed through the same redaction as the data and cut to 2,000 characters. An accepted answer is in your hands as the result; storing it is your application's decision.
- The record never contains an API key, a provider's error text or the mapping from placeholder to value.

`jsonlAuditLog(path)` appends one JSON object per line to a file created with mode `0600`. For a database, implement `AuditLog` – one method, `append(entry)`. If it throws, the gate hands out no proposal.

The log contains the redacted prompt. That is far less than the raw data, but it is not nothing: protect it and define how long you keep it.

## Security

- Report vulnerabilities privately through GitHub's "Report a vulnerability" button. Details: [SECURITY.md](SECURITY.md).
- The threat model – prompt injection, data leakage, manipulated answers, the audit log as a target, provider outage – with the measure and the remaining risk for each: [docs/threat-model.md](docs/threat-model.md).
- The release workflow publishes from CI with npm provenance (no long-lived npm token) and attaches a CycloneDX SBOM to each GitHub release.

## Status and roadmap

Version 0.1.0, not yet published. The pipeline has been extracted from an internal application; the public API is new and may change before 1.0. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

Under consideration:

- a tamper-evident audit store (hash chain),
- an adapter for OpenAI-compatible endpoints, for local and self-hosted models,
- optional storing of accepted answers in the audit record,
- the fixed rules of the envelope in other languages,
- answer schemas via Standard Schema, to make zod optional.

Not planned: tool calling, agents, streaming.

## License

[Apache-2.0](LICENSE). Copyright HEDARIS UG (haftungsbeschränkt). See [NOTICE](NOTICE).
