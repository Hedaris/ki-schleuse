# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- README (English and German): install from source with `npm pack` until the first npm release; npm badge removed. Links to the not yet existing tag `v0.1.0` removed.

## 0.1.0 - unreleased

First version. Not yet published.

### Added

- `createGate`: a fail-closed pipeline in front of LLM calls with the steps policy, omission, redaction, envelope, adapter, response check, audit and proposal. `run` never throws; every outcome is `proposal`, `blocked` or `failed`.
- `allowlistPolicy`: blocked unless released.
- `defineTask` and `defineProposalTask`: versioned tasks with declared fields and a zod schema for the answer; `proposalSchema` as a ready-made answer form.
- Redaction with default rules for private key blocks, URLs with credentials, e-mail addresses, MAC, IPv4 and IPv6 addresses, authorization headers, `key=value` secrets, tokens with known prefixes, JSON Web Tokens, IBANs, long Base64 and hex strings, telephone numbers and host names; denylist; custom rules; Unicode normalisation before matching.
- Versioned prompt envelope that keeps instructions and data in separate messages, with the data as JSON in a marked block.
- Response check: schema, offered and selectable options only, sent sources only, no redacted value in the answer; any violation discards the whole answer.
- `gate.decide` with the hook `justifyDeviation`: records the human decision and requires a justification for a deviation from the proposal.
- Audit log interface with stores in memory (`memoryAuditLog`) and as JSON Lines (`jsonlAuditLog`).
- Adapters without vendor SDKs: `anthropicAdapter`, `mistralAdapter`, and the deterministic, offline `simulatorAdapter`, which is marked as simulated in every result.
- `@hedaris/ki-schleuse/contract`: contract tests for adapters, independent of the test runner.

[Unreleased]: https://github.com/Hedaris/ki-schleuse/commits/main
