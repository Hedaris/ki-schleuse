# Contributing

Thank you for considering a contribution. This is a small library with a narrow promise, and most of the work is keeping that promise true. The notes below say how.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are reported privately – see [SECURITY.md](SECURITY.md) – not as issues or pull requests.

## Getting started

You need Node.js 22 or 24.

```sh
npm ci
npm run lint          # eslint and prettier
npm run typecheck
npm test              # offline; no test talks to a provider
npm run test:coverage # fails below 90 % lines or branches
npm run build
npm run lint:package  # publint and "are the types wrong"
```

All of these run in CI on every pull request and must pass.

## Ground rules

- **A guarantee needs a test.** If a change adds or touches one of the guarantees in the README, it comes with a test that fails without the change.
- **Fail closed.** When a new case can go wrong, the run ends as `blocked` or `failed`. See [ADR 0001](docs/adr/0001-fail-closed.md).
- **Do not loosen a check to make something pass.** If a real model's answers fail the response check, the task changes, not the check. See [ADR 0002](docs/adr/0002-ungueltige-antworten-ganz-verwerfen.md).
- **Redaction: rather too much than too little.** A new pattern comes with examples of what it replaces and of what it must leave alone, and the property-based tests must still pass. Mind the cost of a pattern on long input: no nested quantifiers that can backtrack catastrophically.
- **No new runtime dependencies** and no vendor SDKs. See [ADR 0005](docs/adr/0005-keine-hersteller-sdks.md). Development dependencies are fine if they earn their place.
- **Nothing from a provider or a model in messages.** Errors and reasons are fixed texts chosen by kind.
- **The library does not read the environment, the clock or the console on its own.** Time and ids are injected; keys are passed in.
- **Test data is invented.** Use the documentation ranges for addresses (192.0.2.0/24, 198.51.100.0/24, 2001:db8::/32), `example.org` and similar reserved names, and obviously fake tokens. Never real names, hosts, keys or customer data – also not in issues.

## Adapters

A new adapter must pass the contract in `@hedaris/ki-schleuse/contract`, wired to a fake backend; see [examples/custom-adapter](examples/custom-adapter). Adapters make one request, do not retry, do not repair answers and map failures to a neutral `LlmError`.

Tests against real providers (`*.live.test.ts`) are run by hand with your own key, never in CI:

```sh
KI_SCHLEUSE_LIVE=1 ANTHROPIC_API_KEY=… ANTHROPIC_MODEL=… npm run test:live
```

## Changing the envelope or the audit record

- A change to the fixed rules or the layout of the prompt raises `ENVELOPE_VERSION`.
- A change to the fields of an audit record is a change to a public format: describe it in the changelog, and treat removals and changes of meaning as breaking.

## Pull requests

- One topic per pull request. Small is good.
- Describe what changes for users, and why.
- Add an entry under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).
- For a decision that others will have to live with, add or update an ADR in `docs/adr` (Context, Decision, Consequences).
- By submitting a contribution you agree that it is licensed under the [Apache-2.0 licence](LICENSE) of the project, as section 5 of that licence provides.

## Releases

Maintainers release by pushing a version tag; the release workflow publishes to npm with provenance. Versions follow [Semantic Versioning](https://semver.org/). Before 1.0, a minor version may contain breaking changes; they are marked in the changelog.
