# Security policy

## Supported versions

| Version | Supported           |
| ------- | ------------------- |
| 0.1.x   | yes, once published |
| < 0.1   | no                  |

Before 1.0, security fixes are released for the latest minor version only.

## Reporting a vulnerability

Please report vulnerabilities **privately**, through GitHub's private vulnerability reporting. This is the only channel for security reports:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe what you found, how to reproduce it and what you think the impact is.

Please do not open a public issue, a discussion or a pull request for a vulnerability, and do not send reports by e-mail – the contact address in the Code of Conduct is for conduct matters only. Do not include real personal data, real credentials or real customer data in a report. A minimal example with invented values is enough.

What you can expect:

- an acknowledgement within 5 working days,
- a first assessment within 15 working days,
- credit in the release notes and the advisory, if you wish.

We make no commitment about how long a fix will take. That depends on the severity of the problem and on how complex the fix is.

## What counts as a vulnerability here

This library makes specific promises (see "Guarantees" in the [README](README.md)). A way to break one of them is a vulnerability. Examples:

- input that makes the gate call an adapter although the policy did not release the subject,
- a field the task does not declare ending up in a request,
- the mapping from placeholder to value, an API key or a provider's error text appearing in a request, a result or an audit record,
- data that changes the system message or closes the data block,
- an answer that violates the schema, proposes an option that was not offered or cites a source that was not sent, and is still returned as a proposal,
- a proposal that is returned although its audit record was not written,
- input that makes redaction or the response check take unreasonably long (for example a regular expression with catastrophic backtracking),
- an entry in the JSON Lines audit log that can be forged through content of the data.

## What does not

- **A value that the default redaction rules do not recognise.** Redaction is pattern-based and documented as incomplete. We are glad to hear about gaps and to improve the patterns: please open a normal issue, with an invented example.
- A model that lets itself be influenced by text in the data within the answer space the application defined. See the [threat model](docs/threat-model.md), T1.
- Problems in applications that use the library, in adapters that are not part of this repository, or on the side of a model provider.
