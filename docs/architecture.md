# Architecture

ki-schleuse is one pipeline with eight steps, built as ports and adapters. This document describes the parts, the data that flows between them and the rules that hold the design together. The reasons for the main decisions are in the [ADRs](adr).

## The shape

```mermaid
flowchart LR
    app[Application] -->|"run(input)"| gate
    subgraph lib [ki-schleuse]
        gate[Gate<br/>the pipeline]
        gate --> policy[Policy]
        gate --> redactor[Redactor]
        gate --> envelope[Envelope]
        gate --> validate[Response check]
    end
    gate -->|LlmPort| adapters
    gate -->|AuditLog| stores
    subgraph adapters [Adapters]
        sim[Simulator]
        anth[Anthropic]
        mis[Mistral]
        own[your own]
    end
    subgraph stores [Audit stores]
        mem[memory]
        jsonl[JSON Lines]
        db[your own]
    end
    anth --> p1[(Provider)]
    mis --> p2[(Provider)]
```

The gate owns every rule. It knows two ports and nothing behind them:

- **`LlmPort`** – a language model. One method: `complete(request, signal)`. The port is _only_ the model of a provider; it checks nothing and decides nothing.
- **`AuditLog`** – a place for records. One method: `append(entry)`.

Everything specific to a provider (URLs, headers, response shapes, status codes) lives in its adapter and nowhere else. Everything that is a rule (who may be sent what, what counts as a valid answer) lives in the gate and never in an adapter. An adapter can therefore be replaced without touching a rule, and a rule cannot be weakened by choosing another adapter – as long as the adapter passes the [contract](adr/0003-vertragstests-fuer-adapter.md).

## The pipeline

| #   | Step           | Module        | In                              | Out                                       | Ends the run with                          |
| --- | -------------- | ------------- | ------------------------------- | ----------------------------------------- | ------------------------------------------ |
| 1   | Policy         | `policy.ts`   | subject                         | released or not                           | `blocked: policy, policy_error`            |
| 2   | Omission       | `select.ts`   | data, declared fields           | declared fields as plain JSON             | `blocked: invalid_input`                   |
| 3   | Redaction      | `redaction/`  | fields, options, sources        | the same with placeholders; local mapping | `blocked: input_too_large`                 |
| 4   | Envelope       | `envelope.ts` | task, redacted data             | system message, user message              | –                                          |
| 5   | Adapter        | `adapters/`   | messages, schema, abort signal  | answer text                               | `failed: timeout, aborted, provider_error` |
| 6   | Response check | `validate.ts` | answer text, schema, references | typed answer                              | `failed: invalid_response`                 |
| 7   | Audit          | `audit/`      | everything above                | one record                                | `failed: audit_failed`                     |
| 8   | Proposal       | `gate.ts`     | typed answer                    | result; later a decision record           | –                                          |

`gate.ts` strings the steps together. Each step is a function of its own that can be used and tested alone: `allowlistPolicy`, `selectDeclared`, `createRedactor`, `buildEnvelope`, `validateResponse`.

### 1 – Policy

A policy is a function from a subject to `{ allowed: true }` or `{ allowed: false, reason }`. `allowlistPolicy` is the provided implementation: it reads a label from the subject and passes it only if it is on the list. The gate treats anything that is not exactly `allowed: true` as blocked, and it runs the policy before any other step.

What the labels mean – which classifications exist, which are released – is the application's knowledge. The library provides the mechanism.

### 2 – Omission

The task declares the fields it needs. `selectDeclared` picks those from the input and converts them to plain JSON. This is a pick, not a filter: a field that appears in the input next year is not sent unless someone adds it to the task. The number of omitted fields goes into the audit record.

### 3 – Redaction

One redactor is created per run. It applies an ordered list of rules; each match becomes a placeholder such as `[IP-1]`. The same value gets the same placeholder for the whole run, across fields, options and sources.

- Rules are data (`RedactionRule`): a category, a placeholder label, one or more patterns. The defaults cover private key blocks, URLs with credentials, e-mail addresses, MAC and IP addresses, authorization headers, `key=value` secrets, tokens with known prefixes and JWTs, IBANs, long Base64/hex strings, telephone numbers, host names, and denylist terms. Applications add their own.
- Text is normalised first (Unicode NFKC, invisible characters removed), so that full-width digits or a zero-width space do not hide a value from the patterns.
- Placeholders the redactor has issued are protected from later rules. Text in the input that merely _looks_ like a placeholder gets no such protection.
- The mapping from placeholder to value lives in the redactor, in memory. It is used for three things only, all local: checking that an answer does not contain an original value, redacting a discarded answer or a justification consistently, and `result.restore()`.

Option and source **ids** are structural and sent verbatim; they must match `[A-Za-z0-9_-]{1,32}`. Labels, titles and texts are redacted.

If the rendered data exceeds `maxDataChars`, whole sources are dropped from the end and the data is marked `truncated`. Only sources that were actually sent can be cited.

### 4 – Envelope

Two messages:

- **system:** fixed rules (versioned as `ENVELOPE_VERSION`), then the task's instructions with its id and version, then the answer schema as JSON Schema.
- **user:** nothing but the data block.

```text
-----BEGIN DATA-----
{ "fields": { … }, "options": [ … ], "sources": [ … ] }
-----END DATA-----
```

The data is rendered as JSON. Every value is therefore inside a string literal with line breaks escaped: no value can produce a line that equals the end marker, and no value can add a key next to `options`. The system message never contains data, so it is identical for every run of a task version.

The fixed rules tell the model that the block is data and not instruction, that placeholders must not be resolved, that only listed, selectable options may be proposed and only listed sources cited. These rules are a request to the model. The enforcement is step 6.

### 5 – Adapter

The gate calls `complete` with the messages, the redacted data in structured form, the JSON Schema and an abort signal. It races the call against a timer, so the limit holds even if an adapter ignores the signal. Any rejection becomes a `failed` result; from an `LlmError` only the `kind` is used.

### 6 – Response check

In this order: no redacted value in the raw text; valid JSON; no redacted value after JSON unescaping (keys included); the task's zod schema; the proposed option exists and is selectable; every cited source was sent. The first violation ends the check. See [ADR 0002](adr/0002-ungueltige-antworten-ganz-verwerfen.md).

The schema is the application's. To let the gate find the proposed option and the cited sources in an arbitrary schema, the task supplies two small accessor functions (`references`).

### 7 – Audit

One `RunRecord` per run, whatever the outcome; see [ADR 0004](adr/0004-protokollinhalt.md).

### 8 – Proposal and decision

`run` returns a discriminated union: `proposal`, `blocked` or `failed`. The gate remembers, per result object and only in memory, what it needs for `decide`: the run id, the proposed option, the selectable options and the run's redactor. `decide` validates the chosen option, requires a justification for a deviation, redacts it and appends a `DecisionRecord`.

The library never acts on a proposal. Acting is the application's job, after a human has decided.

## Design rules

- **Time and ids come from outside.** `clock` and `newId` are injected; the defaults are the system clock and `crypto.randomUUID()`. Tests are deterministic.
- **The library does not read the environment and does not write to the console.** Keys are passed in by the application.
- **One source for the answer's form.** The zod schema of the task is used for the check; the JSON Schema for the prompt and for providers' structured-output modes is derived from it.
- **No state between runs.** A gate holds configuration; a run holds everything else and drops it when the result is garbage-collected.
- **Errors carry kinds, not stories.** Fixed texts are chosen from tables. Nothing a provider or a model wrote is copied into a message.

## Module map

```text
src/
  gate.ts               the pipeline, run() and decide()
  policy.ts             step 1
  select.ts             step 2
  redaction/rules.ts    default rules
  redaction/redactor.ts step 3
  envelope.ts           step 4
  adapters/             step 5: simulator, anthropic, mistral; http and schema helpers
  validate.ts           step 6
  audit/                step 7: record types, memory store, JSON Lines store
  task.ts               task definitions and the ready-made proposal schema
  contract/             contract tests for adapters (separate entry point)
  errors.ts, types.ts
```
