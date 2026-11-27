# ADR 0003: Contract tests for adapters

- Status: accepted
- Date: 2026-11-26

## Context

The gate follows the ports-and-adapters pattern. All checks – policy, redaction, time limit, response check, audit – are in the gate. The port to the model is deliberately small: it is _only_ the model of a provider.

```ts
interface LlmPort {
  readonly provider: string;
  readonly model: string;
  readonly simulated?: boolean;
  complete(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse>;
}
```

This split keeps provider-specific code out of the rules, and the rules out of provider-specific code. But a TypeScript interface describes only shapes. The guarantees of the gate depend on behaviour that no type can express:

- An adapter that puts the provider's error message into its own error carries text past the gate that may contain a key, an address or part of the request.
- An adapter that "helpfully" repairs an answer – extracts JSON from prose, retries until something parses – undermines the rule that invalid answers are discarded as a whole (ADR 0002).
- An adapter that ignores the abort signal keeps a connection, and possibly billing, alive after the gate has given up.

Adapters are also the part most likely to be written by someone else: for another provider, a gateway, a self-hosted model. A sentence in the documentation is not enough to keep these properties alive across authors and years.

A simulated model raises the same question from the other side. If the simulator is a test double that lives beside the tests, it drifts away from what real adapters do, and tests written against it prove little.

## Decision

1. **The contract is code, and it ships with the package.** `@hedaris/ki-schleuse/contract` exports `llmPortContract(setup)`, a list of cases. An adapter complies if every case passes.
2. **Every adapter must pass it** – the ones in this package and foreign ones. The same collection runs against the simulator, the Anthropic adapter and the Mistral adapter in this repository's test suite.
3. **The contract runs through the gate,** the way adapters are used in operation, and additionally calls the adapter directly where the gate would mask its behaviour (error objects, abort).
4. **It never uses the network.** The adapter's author supplies the adapter wired to a fake backend that behaves in three ways: answer with a given text, fail with a given provider message, hang until aborted. Tests against real providers are a separate, manual matter.
5. **It does not depend on a test runner.** A case is a name and an async function that throws a `ContractViolation`. It can be registered with any runner in one line.
6. **The simulator is a real adapter.** It implements the same port, passes the same contract, and is part of the product: for tests, for demonstrations, as a fallback without network. It is marked `simulated`, and the gate carries that mark into every result and audit record – a simulated answer is never presented as the output of a model.
7. **The contract is tested itself.** The repository contains deliberately faulty adapters – one that passes on provider text, one that ignores the signal, one that repairs answers – and checks that the contract catches each.

What the contract checks: the adapter names its provider and model; it is not called when the policy blocks; a valid answer arrives unchanged; the request contains redacted material only; each kind of invalid answer is discarded as a whole; provider failures surface as a neutral `LlmError` without cause or provider text; the call stops on abort; the time limit cuts off a hanging call; the audit record matches what was sent.

## Consequences

- Writing an adapter means writing a fake backend for it. That is a small, one-time cost, and it yields a test setup the author needs anyway.
- The contract is part of the public API. Tightening it is a breaking change for adapter authors and is versioned as such.
- The contract cannot look behind the port. It does not notice an adapter that sends data to a second destination or logs the request. Review remains necessary; the contract narrows what has to be reviewed.
- Behaviour that only shows against a real provider – a changed response format, a new stop reason – is not covered. The optional live tests exist for that and are never part of CI.
