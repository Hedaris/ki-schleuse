# ADR 0004: What the audit log contains

- Status: accepted
- Date: 2026-11-26

## Context

Whoever acts on a model's proposal must be able to show later what happened: what the model was given, which model it was, under which instructions, what came of it, and what a human decided. That is the purpose of the audit log.

The same log is a risk. A log that records everything becomes a second copy of the sensitive data, kept longer and protected less than the original. A log that contains the mapping from placeholder to value undoes the redaction for anyone who can read it. Logs are also where error messages go, and provider error messages can contain keys, addresses and parts of the request.

There is a further tension concerning the model's answer. Discarded answers are valuable for analysis: they show why a prompt fails or that someone is attempting an injection. But a discarded answer is, by definition, text that did not pass the check, and one reason for failing is that it contains a value that had been redacted.

## Decision

1. **The log stores exactly the text the model saw** (`sentText`, and the same message by message), not a description of it and not the input it was built from. What the model saw is what has to be answered for.
2. **With it:** provider, model and whether it was simulated; task id, task version and envelope version; start time and duration; status, reason and the result of the response check; the number of redactions per category; the number of omitted fields; whether sources were dropped.
3. **Never in the log:** unredacted input, the mapping from placeholder to value, API keys, a provider's error text, the content of fields the task does not declare.
4. **Reasons are fixed texts.** They are chosen from a table by kind and never contain a value – not a redacted one and nothing a model wrote.
5. **A model's answer is stored only if it was discarded,** and then only after passing through the redaction of the same run – including the values that were recognised by their context (a password after `password=`) and now stand alone – and cut to 2,000 characters. The order matters: redact first, then cut. A value cut in half could escape the patterns.
6. **An accepted answer is not stored by the gate.** It is returned to the application as the result; whether and where it is kept is the application's decision, next to the data it belongs to.
7. **Blocked runs are recorded too,** with no text and no model: it must be possible to show that nothing was sent.
8. **A human decision is a separate entry** linked by the run id: proposed option, chosen option, whether it deviates, and the justification – redacted like everything else.
9. **Writing the record is part of the run.** If it fails, there is no proposal (ADR 0001).
10. **The storage is an interface.** The package provides a store in memory and a JSON Lines file (one entry per line, created with mode `0600`). Anything else – a database, a write-once store – is implemented by the application.

## Consequences

- The log can be handed to an auditor or used for debugging with far less risk than raw request logs. It is still not harmless: it contains the redacted prompt, and redaction is pattern-based. It needs access control and a retention period.
- Because the mapping is not stored, a record cannot be "un-redacted" later. An operator who needs the original values looks at the original data, under its own access rules.
- Because instructions are logged verbatim with every run, records are larger than strictly necessary. In return, each record is complete on its own, even after the task definition has changed.
- `decidedBy` is stored as supplied. Applications should pass a pseudonymous id.
- The JSON Lines store detects nothing if someone edits the file. Tamper evidence is a property of the storage and is out of scope for the built-in stores.
