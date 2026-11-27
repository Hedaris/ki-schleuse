# ADR 0005: No vendor SDKs

- Status: accepted
- Date: 2026-11-26

## Context

The adapters for Anthropic and Mistral have to make one HTTP request each: a POST with a JSON body, an API key in a header, a JSON answer. The providers offer official SDKs that do this and much more: retries, streaming, tool use, file uploads, helpers for structured output, logging.

For an application, using the SDK is usually the right call. For this library, the question is different. Its purpose is to make a narrow, checkable promise about what leaves the process and what comes back. Everything in the dependency tree is part of that promise:

- **Supply chain.** Each SDK brings its own dependencies and its own release cadence into every application that installs this package – including applications that never use that provider. A compromised release anywhere in that tree runs with the API key in reach.
- **Behaviour the gate must control.** SDKs retry failed requests on their own. Each retry sends the data again, takes time the gate's limit does not know about, and can turn one audited call into several unaudited ones. SDK errors carry the provider's message and often the request; an adapter has to strip them reliably for every error class of every SDK version.
- **Reviewability.** "What exactly is sent?" should be answerable by reading one short file, not by reading an SDK.
- **Drift.** Several SDKs mean several major-version lines to follow, each able to break the build of every user.

The cost of going without is real, too. The wire formats have to be tracked by hand. Helpers are missing – notably the conversion of a schema into the subset that a provider's structured-output mode accepts. And there is no streaming, no automatic retry, no support for provider features beyond a single text answer.

## Decision

1. **Adapters use `fetch` and nothing else.** Node.js 22 and later provide it. No provider SDK is a dependency, a peer dependency or an optional dependency.
2. **The only runtime dependency is `zod`,** as a peer dependency, because the application writes its answer schema with it.
3. **One request per call.** No retries, no redirects (`redirect: "error"`, so that a key is never sent to another address), no streaming.
4. **Errors are mapped by HTTP status alone.** The response body of a failed request is not read. Network errors and aborts are mapped without attaching the original error.
5. **The base URL must use HTTPS;** plain HTTP is accepted for the local machine only.
6. **The schema for structured output is derived from the single zod schema of the task** and reduced by a small, tested function to what providers accept. This only loosens what the provider enforces; the gate checks every answer against the full schema afterwards. There is no second schema to keep in sync.
7. **No default model.** Model ids change faster than this library. The application names the model; the audit log records it.
8. **`fetch` can be replaced** through an option, which is how the adapters are tested without a network.

## Consequences

- The installed footprint is this package and zod. Dependency review and SBOM stay short.
- When a provider changes its API – a new version header, a new stop reason, a new response shape – the adapter has to be updated by hand. Unknown shapes are treated as "no usable answer", so a change degrades to `failed`, not to wrong results. The optional live tests detect such changes; they are run manually before a release.
- Transient provider errors are not retried. The application decides whether to run again; each run is audited on its own.
- Users who want SDK features can wrap the SDK in an adapter of their own. The port is small, and the contract tests (ADR 0003) say whether the wrapper behaves – in particular that retries are off or bounded and that error texts are not passed on.
- Authentication schemes other than an API key (cloud platform credentials, for example) are not covered by the built-in adapters.
