# ADR 0002: Discard invalid answers as a whole

- Status: accepted
- Date: 2026-11-26

## Context

The gate checks every answer of a model: it must be JSON in the agreed form, propose only an option that was offered and marked selectable, cite only sources that were sent, and contain none of the values that were redacted before sending.

Answers that fail a check are often mostly fine. The summary reads well, but the proposed option does not exist. The proposal is sound, but one of three cited sources was never sent. There is one field too many. It is tempting to keep the good parts: show the summary without the proposal, drop the unknown source, strip the extra field, trim the text that is too long.

Three observations speak against that:

- **A violation says something about the whole answer.** A model that proposes an option nobody offered has not followed the instructions for this answer. Perhaps it followed instructions hidden in the data instead. There is no reason to trust the summary that came with it.
- **Repair hides the signal.** If the gate quietly removes what does not fit, nobody learns that the prompt is ambiguous, that a model version behaves differently, or that someone is feeding the system hostile text.
- **A partly shown answer looks like a full one.** The person in front of the screen cannot tell which parts passed a check and which were dropped or patched. Their trust attaches to the whole.

A related question is what to do when valid-looking answers of a real model keep failing the check. The convenient fix is to loosen the check.

## Decision

1. **All or nothing.** Any violation makes the whole answer invalid. The result is `failed`; it contains no part of the answer. There is no "partly valid" state anywhere in the types.
2. **No repair.** The gate does not trim, complete, re-parse or correct an answer, with one exception: a Markdown code fence around the JSON is removed, because it changes nothing about the content. Adapters do not repair either; they return the text as it came (see ADR 0003).
3. **The model can choose, not invent.** It may propose one of the given, selectable options or none. A new action is a violation by construction, not something to be filtered out.
4. **Reasons do not quote the answer.** The reason for a rejection is a fixed text per kind of violation; for schema violations, the paths of the offending fields are added, never their values. What a model wrote does not reach a user interface through an error message.
5. **The discarded answer is kept for analysis** – in the audit record only, passed through the same redaction as the data and cut to 2,000 characters (see ADR 0004).
6. **If real answers fail the check, the check stays.** What changes is the task: clearer instructions, a new task version. The check is the specification; the prompt is the attempt to meet it.

## Consequences

- Users sometimes get no proposal where a lenient system would have shown something. The application must present that state clearly, with the neutral reason.
- A stricter schema means more rejections. Limits that models tend to overrun, such as a maximum length, are best stated in the instructions as well; the first real runs of a new task version show whether they hold.
- Every rejection is visible in the audit log with its kind. A rising rate is an early sign that a prompt, a model or the input has changed.
- The check for leaked values can reject an honest answer: if a redacted value happens to be an ordinary word, an answer using that word is discarded. This is accepted; the alternative is to let a resolved placeholder through.
