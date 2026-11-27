# ADR 0001: Fail closed

- Status: accepted
- Date: 2026-11-26

## Context

The gate sits between an application's data and a language model run by a third party. Some of that data must never reach a model – data under professional secrecy is the clearest case – and what reaches it must be reduced to what the task needs.

Every step of such a pipeline can end in a state nobody planned for: a record without a classification, a classification introduced after the code was written, a policy function that throws, input that is not plain data, a provider that hangs, an audit store that is down. The question is what happens then.

There are two ways to build the rule "protected data does not go to the model":

- **Denylist:** send everything except what is marked as protected. Anything unknown is sent.
- **Allowlist:** send only what is marked as released. Anything unknown is blocked.

With a denylist, the day someone adds a third protection class, that class is sent to the model until somebody remembers to extend the list. The failure is silent and its effect cannot be undone: data that has left cannot be called back.

The same reasoning applies beyond the policy. An unreachable or unknown state must never be reported as "fine". "Unknown" is its own state, and it is not green.

## Decision

The pipeline is fail-closed at every step. A run continues only on an explicit, positive result; everything else ends it.

1. **Policy by allowlist.** A subject passes only if the policy returns exactly `{ allowed: true }`. A missing label, an unknown label, a label nobody has released yet, a truthy value that is not `true`, a policy that throws: blocked.
2. **The policy runs first.** Before the check passes, no field is selected, nothing is redacted, no prompt is built and no adapter is called. There is no intermediate product that could leak.
3. **Declared fields only.** The task lists the fields it needs. Fields are not removed from the input; they are picked from it. A field added to the input later is not sent until the task declares it.
4. **Input that is not plain data blocks the run.** Functions, class instances, cycles, invalid ids: the gate does not guess.
5. **The size limit drops, it does not cut.** Whole sources are dropped from the end; if the fields alone are too large, the run is blocked. A value is never cut in half, because half a value can slip through a pattern.
6. **A time limit applies to every call** and holds even if the adapter ignores the abort signal.
7. **No audit record, no proposal.** If the record of a run cannot be written, a valid answer is discarded.
8. **`run` does not throw.** Unexpected errors become a `failed` result with a fixed text. Error details are not passed on, because they can contain data.

There is no configuration switch that turns any of this off.

## Consequences

- New kinds of data are safe by default. Releasing them is a deliberate change in one place: the allowlist.
- Availability is traded for safety. A broken audit store or an overcautious policy stops the feature. Applications must be built so that they work without a proposal – which they must anyway, since a provider can be down.
- Some inputs are refused that a more lenient pipeline would have handled, for example a field holding a class instance. The caller converts it to plain data first; that is the point at which someone looks at what is in it.
- "Blocked" and "failed" must be visible to users as what they are. An interface that shows a missing proposal the same way as "nothing to report" would undo this decision at the last step.
