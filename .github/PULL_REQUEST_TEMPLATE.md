## What changes, and why

<!-- What is different for users of the library after this change? -->

## Checklist

- [ ] `npm run lint`, `npm run typecheck`, `npm run test:coverage` and `npm run build` pass.
- [ ] New behaviour has a test that fails without the change.
- [ ] Test data and examples are invented (documentation address ranges, `example.org`, fake tokens).
- [ ] An entry is added under "Unreleased" in `CHANGELOG.md`.

## Effect on the guarantees

<!-- Tick what applies and explain. See "Guarantees" in the README. -->

- [ ] No effect on the guarantees.
- [ ] Touches the policy, omission, redaction, the envelope, the response check or the audit record.
- [ ] Changes the fixed rules or layout of the prompt (`ENVELOPE_VERSION` raised).
- [ ] Changes the format of an audit record.
- [ ] Adds a dependency (which one, and why is it needed at run time or for development?).
- [ ] Adds or changes an adapter (it passes the contract tests against a fake backend).
