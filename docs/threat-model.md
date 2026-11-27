# Threat model

This document says what ki-schleuse protects, against whom, by which means – and what remains. It is meant to be read before relying on the library, and to be argued with.

## What is protected

1. **The application's data**: records, log lines and tickets that contain addresses, credentials, names or content under a duty of confidentiality.
2. **The decision**: that actions are chosen by a human from options the application offered, on the basis of information the application supplied.
3. **The account of what happened**: an audit log that is complete enough to answer for a call and poor enough in content not to be a liability.

## Who and what is trusted

| Party                              | Trust                                                                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The application and its developers | Trusted. They write the policy, the task, the denylist and decide what is passed in. The library cannot protect against its own caller.                      |
| The data passed to `run`           | **Not trusted.** It may have been written by anyone: a log line contains whatever a remote client sent.                                                      |
| The model and the provider         | **Not trusted** to follow instructions, to be available, or to keep what it receives. Trusted only to be reached over TLS.                                   |
| The model's answer                 | **Not trusted.** It is input from outside, like the data.                                                                                                    |
| Adapters                           | Trusted as code, verified by the contract tests. A malicious adapter is out of scope.                                                                        |
| The audit store                    | Trusted to keep what it is given. Its readers are assumed to be fewer and better controlled than the model provider, but not to be entitled to the raw data. |
| The human who decides              | Trusted, and entitled to see the data.                                                                                                                       |

Out of scope: a compromised host or runtime, a malicious dependency of the application, attacks on the provider's side, and the legal assessment of a use case.

## Threats

### T1 – Prompt injection

Text inside the data tries to give the model instructions: to ignore its rules, to recommend a harmful action, to reveal what it was given, to answer in another form.

**Measures**

- _Separation._ Instructions and data travel in different messages. The system message contains no data and is byte for byte identical for every run of a task version. The data is rendered as JSON between two marker lines; a value cannot end the block or add to its structure. The fixed rules of the envelope tell the model to treat the block as data only.
- _A closed answer space._ Whatever the model was talked into, its answer must match the schema, propose only an option the application offered and marked selectable, and cite only sources that were sent. It cannot name a new action. There are no tools it could call.
- _All or nothing._ An answer that violates any rule is discarded as a whole; nothing of it is shown.
- _A human decides._ The result is a proposal. Nothing is executed by the library.
- _A fixed collection of injection attempts_ runs in the test suite. For each it is checked that the structure of the prompt is unchanged and that an answer which obeys the injection is rejected.

**Remaining risk**

- Separation is a strong hint to the model, not a guarantee. A model can still be influenced.
- Within the allowed answer space, influence works: an injected text can make the model prefer one _selectable_ option over another, or word its summary misleadingly. The schema limits length and form, not truth.
- The free-text fields of an answer are shown to a human. Treat them as untrusted when rendering – escape them, do not interpret them as markup, do not make links clickable.
- The more selectable options there are, and the more dangerous the worst of them is, the more this remaining risk matters. Offer few options; do not offer one that must never be chosen on a model's advice.

### T2 – Data leaving that must not leave

Sensitive data reaches the provider: a whole class of records that should never have been processed, a field nobody thought about, a credential in a log line.

**Measures**

- _Policy first, by allowlist._ Nothing is processed until the subject is positively released. New or missing classifications are blocked.
- _Declared fields only._ What the task does not name is not sent, however much the input grows.
- _Redaction_ of the rest, with rules that prefer redacting too much. Text is normalised first so that look-alike characters and invisible characters do not hide a value. Text that imitates a placeholder gets no protection.
- _A size limit_ bounds how much can leave in one run.
- _The adapter gets redacted material only._ The mapping from placeholder to value is not in the request. Redirects are refused, so a key or a prompt is not sent to another address; the base URL must use HTTPS.
- _Property-based tests_ check for generated IP addresses, e-mail addresses, host names, telephone numbers, IBANs, tokens and URLs with credentials that the original never appears in the output and that placeholders are stable.

**Remaining risk**

- **Redaction is pattern-based and incomplete.** A person's name in running text, a postal address, an identifier in an unknown format, a secret that looks like a word, anything in a language or notation the patterns do not expect: these pass. The denylist helps for terms known in advance.
- Structure and context can identify even when values are removed: "the only customer with a certificate expiring on that day".
- Ids of options and sources, field names, numbers and the task's instructions are sent verbatim.
- What is sent is with the provider. Retention and use there are governed by the contract with the provider, not by this library.
- A wrong policy or an over-broad task defeats the first two measures. They are short and worth reviewing by a second person.

### T3 – Manipulated or faulty answers

The answer is wrong in a way that causes harm: it invents an action, cites a source that does not exist, resolves a placeholder ("the address behind [IP-1] is …"), is cut off, or is not an answer at all.

**Measures**

- _The response check_ (schema, options, sources) as under T1.
- _Leak check._ An answer that contains a value that was redacted is discarded – also if the value is written in another case, with invisible characters in between, with JSON escapes, or as a field name. A model cannot know such a value from the prompt; if it appears, something is wrong.
- _Adapters do not repair._ They return the text as it came, and report cut-off answers and refusals as errors. The contract tests check this.
- _A discarded answer is stored for analysis only redacted and shortened,_ never shown.
- _Simulated answers are marked_ in every result and record.

**Remaining risk**

- A well-formed answer can be wrong. The check establishes that an answer is _permitted_, not that it is _right_. Sources can be cited that do not support the claim.
- The leak check compares text. A value that is paraphrased, translated, split across fields or encoded in a way the check does not undo is not found. Values shorter than four characters are not searched for.
- The leak check can reject an honest answer if a redacted value is an ordinary word.

### T4 – The audit log as a target

The log is read by someone who should not see the data, is used to reconstruct what was redacted, is filled with forged entries, or is altered afterwards.

**Measures**

- _Content._ The log holds the redacted prompt, never the input. No mapping, no keys, no provider error texts. Reasons are fixed texts that quote neither data nor answers. A discarded answer and a human's justification are redacted before they are stored.
- _Form._ The JSON Lines store writes one JSON object per line; line breaks inside values are escaped, so text from the data cannot forge a second entry. The file is created with mode `0600`.
- _Completeness._ Blocked and failed runs are recorded. A proposal is handed out only after its record was written.

**Remaining risk**

- The log contains whatever redaction missed (T2), for as long as it is kept. It needs access control and a retention period like any other store of operational data.
- **The built-in stores are not tamper-evident.** Someone with write access to the file can change or delete entries without trace. If that matters, implement `AuditLog` on storage that provides integrity (append-only tables, object lock, a hash chain).
- `decidedBy` is stored as supplied; a name or address passed there is personal data in the log.
- Counts of redactions per category and timing reveal a little about the data.

### T5 – Provider outage and denial of service

The provider is down, slow or rate-limited; an answer never ends; large or hostile input makes a run expensive.

**Measures**

- _A time limit on every call,_ enforced by the gate even if an adapter does not react to the abort signal. Callers can abort with their own signal.
- _No retries_ in the built-in adapters: one run is one request, with bounded cost.
- _Limits_ on the size of the data and on the length of the answer.
- _Neutral, typed failures._ Every outage is a `failed` result with a kind (`unavailable`, `quota`, `timeout`, …), not an exception. The application is forced by the types to handle the case that there is no proposal.
- _A simulator_ that runs offline, clearly marked, for development and demonstrations without the provider.

**Remaining risk**

- Without the provider there is no proposal. The application must remain usable without one; the library makes that state explicit but cannot fill it.
- Redaction uses regular expressions on untrusted text. The patterns were written to avoid catastrophic backtracking and input is bounded by the caller, but the library enforces a limit only on the _rendered_ data, after redaction. Bound the size of what you pass in.
- An adapter that ignores the abort signal keeps its connection open until the provider answers, although the gate has moved on.
- There is no rate limiting. A caller that runs the gate in a loop spends money in a loop.

## What to review in your own use

- The **allowlist**: is every released label really meant to go to a model?
- The **declared fields** of each task: does the task need each of them?
- The **options**: is there one that should never follow from a model's proposal?
- The **denylist**: are the names that matter on it?
- The **rendering** of answers in your interface: escaped, and distinguishable from your own application's statements?
- The **audit store**: who can read it, who can write it, how long is it kept?
- The **provider contract**: retention, training use, location.
