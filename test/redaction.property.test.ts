import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createRedactor, normalizeText, redactText, totalRedactions } from "../src/index.js";

const RUNS = { numRuns: 300 };

/** Ordinary words around the values – nothing in them is worth redacting. */
const word = fc.constantFrom(
  "error",
  "connecting to",
  "from",
  "user",
  "at",
  "failed:",
  "retry after",
  "Unauthorized",
  "ok",
);
const before = fc.constantFrom(" ", "\n", "\t", ", ", "; ", " (", ' "', " - ", ": ");
const after = fc.constantFrom(" ", "\n", "\t", ", ", "; ", ") ", '" ', " - ", ". ");

const ipv4 = fc.ipV4();
// "::" alone names no host; the rules leave it alone on purpose.
const ipv6 = fc.ipV6().filter((value) => /[0-9a-f]/i.test(value));
const email = fc
  .tuple(fc.stringMatching(/^[a-z0-9]{1,12}([._+-][a-z0-9]{1,8}){0,2}$/), fc.domain())
  .map(([local, domain]) => `${local}@${domain}`);
const host = fc.domain();
const phone = fc
  .tuple(
    fc.integer({ min: 1, max: 998 }),
    fc.stringMatching(/^[1-9][0-9]{2}$/),
    fc.stringMatching(/^[0-9]{4,7}$/),
  )
  .map(([country, area, number]) => `+${String(country)} ${area} ${number}`);
const iban = fc
  .tuple(
    fc.stringMatching(/^[A-Z]{2}[0-9]{2}$/),
    fc.stringMatching(/^[A-Z0-9]{11,30}$/),
    fc.boolean(),
  )
  .map(([head, body, grouped]) => {
    const compact = head + body;
    return grouped ? (compact.match(/.{1,4}/g) ?? []).join(" ") : compact;
  });
const token = fc
  .tuple(
    fc.constantFrom("tok_", "sk-", "ghp_", "xoxb-", "npm_"),
    fc.stringMatching(/^[A-Za-z0-9]{12,40}$/),
  )
  .map(([prefix, body]) => prefix + body);
const urlWithCredentials = fc
  .tuple(fc.stringMatching(/^[a-z]{1,8}$/), fc.stringMatching(/^[A-Za-z0-9]{1,12}$/), fc.domain())
  .map(([user, password, domain]) => `https://${user}:${password}@${domain}/path`);

const sensitive = fc.oneof(ipv4, ipv6, email, host, phone, iban, token, urlWithCredentials);

/** A text like a log line: words and sensitive values, separated by ordinary punctuation. */
const logText = fc
  .array(fc.tuple(word, before, sensitive, after), { minLength: 1, maxLength: 6 })
  .map((parts) => ({
    text: parts.map(([w, b, value, a]) => `${w}${b}${value}${a}`).join("") + "end",
    values: parts.map(([, , value]) => value),
  }));

const PLACEHOLDER = /\[[A-Z]+-\d+\]/g;

describe("redaction: properties", () => {
  it("never lets an original value through", () => {
    fc.assert(
      fc.property(logText, ({ text, values }) => {
        const output = redactText(text).text.toLowerCase();
        for (const value of values) {
          expect(output).not.toContain(normalizeText(value).toLowerCase());
        }
      }),
      RUNS,
    );
  });

  it("never lets an e-mail address of any legal form through", () => {
    fc.assert(
      fc.property(fc.emailAddress(), word, (address, w) => {
        const output = redactText(`${w} ${address} ${w}`).text.toLowerCase();
        expect(output).not.toContain(normalizeText(address).toLowerCase());
      }),
      RUNS,
    );
  });

  it("gives the same value the same placeholder, within a text and across texts", () => {
    fc.assert(
      fc.property(sensitive, sensitive, word, (first, second, w) => {
        const redactor = createRedactor();
        const once = redactor.redact(`${w} ${first} ${w}`);
        const again = redactor.redact(`${w} ${second} ${w} ${first} ${w} ${first} ${w}`);
        const placeholders = once.match(PLACEHOLDER) ?? [];
        expect(placeholders.length).toBeGreaterThan(0);
        for (const placeholder of placeholders) {
          expect(again.split(placeholder).length - 1).toBeGreaterThanOrEqual(2);
        }
      }),
      RUNS,
    );
  });

  it("is stable: redacting redacted text changes nothing", () => {
    fc.assert(
      fc.property(logText, ({ text }) => {
        const redactor = createRedactor();
        const once = redactor.redact(text);
        const counts = redactor.counts();
        expect(redactor.redact(once)).toBe(once);
        expect(redactor.counts()).toEqual(counts);
      }),
      RUNS,
    );
  });

  it("counts exactly the placeholders it has put in", () => {
    fc.assert(
      fc.property(logText, ({ text }) => {
        const { text: output, counts } = redactText(text);
        expect(totalRedactions(counts)).toBe((output.match(PLACEHOLDER) ?? []).length);
      }),
      RUNS,
    );
  });

  it("restores locally what it has replaced", () => {
    fc.assert(
      fc.property(logText, ({ text }) => {
        const redactor = createRedactor();
        const restored = redactor.restore(redactor.redact(text));
        expect(restored.toLowerCase()).toBe(normalizeText(text).toLowerCase());
      }),
      RUNS,
    );
  });

  it("copes with arbitrary text: no exception, and restoring gives the input back", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 200 }), (text) => {
        const redactor = createRedactor({ denylist: ["Example Customer"] });
        const restored = redactor.restore(redactor.redact(text));
        expect(restored.toLowerCase()).toBe(normalizeText(text).toLowerCase());
      }),
      RUNS,
    );
  });

  it("keeps known values out of later text, with or without their context", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9!$%]{6,20}$/), word, (password, w) => {
        const redactor = createRedactor();
        redactor.redact(`${w} password="${password}"`);
        const later = redactor.redactKnown(`${w} ${password} ${w}`);
        expect(later.toLowerCase()).not.toContain(password.toLowerCase());
      }),
      RUNS,
    );
  });
});
