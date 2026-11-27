import { describe, expect, it } from "vitest";
import {
  createRedactor,
  DEFAULT_RULES,
  GateConfigError,
  normalizeText,
  redactText,
  totalRedactions,
} from "../src/index.js";

const text = (input: string, denylist?: string[]): string =>
  redactText(input, denylist ? { denylist } : {}).text;

// Built from parts so that secret scanners do not mistake test data for real credentials.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "abc"].join(".");
const PEM = [
  ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "),
  "MIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu",
  ["-----END RSA", "PRIVATE KEY-----"].join(" "),
].join("\n");
const AWS_KEY_ID = ["AKIA", "IOSFODNN7EXAMPLE"].join("");

describe("redaction: what is replaced", () => {
  it("replaces IPv4 addresses, also with port and netmask", () => {
    expect(text("connection to 192.0.2.10 refused")).toBe("connection to [IP-1] refused");
    expect(text("192.0.2.10:8443 and 198.51.100.0/24.")).toBe("[IP-1]:8443 and [IP-2]/24.");
  });

  it("replaces IPv6 addresses in short and full form", () => {
    expect(text("from 2001:db8::1 to ::1")).toBe("from [IP-1] to [IP-2]");
    expect(text("target 2001:0db8:0000:0000:0000:ff00:0042:8329 ok")).toBe("target [IP-1] ok");
    expect(text("via ::ffff:192.0.2.1 on")).toBe("via [IP-1] on");
    expect(text("via 2001:db8:0:0:0:0:192.0.2.1 on")).toBe("via [IP-1] on");
  });

  it("replaces MAC addresses", () => {
    expect(text("device 00:1A:2B:3C:4D:5E reports")).toBe("device [MAC-1] reports");
    expect(text("00-1a-2b-3c-4d-5e and 00:1A:2B:3C:4D:5E")).toBe("[MAC-1] and [MAC-2]");
  });

  it("replaces e-mail addresses", () => {
    expect(text("sent to erika.muster+test@example.org now")).toBe("sent to [EMAIL-1] now");
    expect(text("root@localhost")).toBe("[EMAIL-1]");
    expect(text("Ops@Example.org and ops@example.org")).toBe("[EMAIL-1] and [EMAIL-1]");
  });

  it("replaces tokens and keys in all the usual forms", () => {
    expect(text("use tok_DEMO_abc123 now")).toBe("use [SECRET-1] now");
    expect(text("Authorization: Bearer abc.def-123")).toBe("Authorization: Bearer [SECRET-1]");
    expect(text("authorization=abc123")).toBe("authorization=[SECRET-1]");
    expect(text("sent Bearer abcdefgh12345678 along")).toBe("sent Bearer [SECRET-1] along");
    expect(text("header Basic dXNlcjpwYXNzd29yZA== set")).toBe("header Basic [SECRET-1] set");
    expect(text("key=abc123 token=xyz789")).toBe("key=[SECRET-1] token=[SECRET-2]");
    expect(text("password=hunter2&secret=s3cr3t")).toBe("password=[SECRET-1]&secret=[SECRET-2]");
    expect(text('{"api_key": "abc-123", "db_password":"geheim"}')).toBe(
      '{"api_key": "[SECRET-1]", "db_password":"[SECRET-2]"}',
    );
    expect(text("pwd='two words'")).toBe("pwd='[SECRET-1]'");
    expect(text("PASSWORT: Sommer2026")).toBe("PASSWORT: [SECRET-1]");
    expect(text(`id ${AWS_KEY_ID} used`)).toBe("id [SECRET-1] used");
    expect(text(JWT)).toBe("[SECRET-1]");
  });

  it("replaces private key blocks as a whole, even without an end line", () => {
    expect(text(`key:\n${PEM}\ndone`)).toBe("key:\n[SECRET-1]\ndone");
    expect(text(PEM.split("\n").slice(0, 2).join("\n"))).toBe("[SECRET-1]");
  });

  it("replaces long Base64 and hex strings from 32 characters", () => {
    expect(text("sha 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b done")).toBe("sha [SECRET-1] done");
    expect(text("blob QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTA= end")).toBe("blob [SECRET-1] end");
    expect(text("short 9f86d081884c7d659a2feaa0c55ad01 stays")).toBe(
      "short 9f86d081884c7d659a2feaa0c55ad01 stays",
    );
  });

  it("replaces URLs with credentials as a whole", () => {
    expect(text("fetch https://user:password@git.example.org/repo.git now")).toBe(
      "fetch [URL-1] now",
    );
    expect(text("postgres://app@db.internal:5432/app")).toBe("[URL-1]");
  });

  it("replaces host names with a domain, also inside URLs without credentials", () => {
    expect(text("GET https://status.example.org/health fails")).toBe(
      "GET https://[HOST-1]/health fails",
    );
    expect(text("db01.internal.example does not answer.")).toBe("[HOST-1] does not answer.");
    expect(text("müller-söhne.example and MÜLLER-SÖHNE.EXAMPLE")).toBe("[HOST-1] and [HOST-1]");
    expect(text("see xn--mller-kva.xn--p1ai now")).toBe("see [HOST-1] now");
  });

  it("replaces IBANs, written together or in groups", () => {
    expect(text("pay to DE89 3704 0044 0532 0130 00 today")).toBe("pay to [IBAN-1] today");
    expect(text("IBAN DE89370400440532013000.")).toBe("IBAN [IBAN-1].");
    expect(text("GB82 WEST 1234 5698 7654 32 and NO9386011117947")).toBe("[IBAN-1] and [IBAN-2]");
  });

  it("replaces telephone numbers", () => {
    expect(text("call +49 170 1234567 or 030 12345678")).toBe("call [PHONE-1] or [PHONE-2]");
    expect(text("fax 0049 30 123456-78, mobile 0170/1234567")).toBe(
      "fax [PHONE-1], mobile [PHONE-2]",
    );
    expect(text("US office (202) 555-0123 or 202-555-0199")).toBe(
      "US office [PHONE-1] or [PHONE-2]",
    );
    expect(text("+1-202-555-0123")).toBe("[PHONE-1]");
  });

  it("replaces denylist terms regardless of case and spacing", () => {
    const denylist = ["Example Customer Ltd", "Example Customer"];
    expect(text("contract with Example Customer Ltd; example customer calls", denylist)).toBe(
      "contract with [NAME-1]; [NAME-2] calls",
    );
    expect(text("Example   Customer   Ltd", denylist)).toBe("[NAME-1]");
    expect(text("no match", ["", "  "])).toBe("no match");
  });

  it("sees through full-width digits and invisible characters", () => {
    expect(text("from １９２.０.２.１ now")).toBe("from [IP-1] now");
    expect(text("mail ops@exa\u{200B}mple.org now")).toBe("mail [EMAIL-1] now");
    expect(normalizeText("a\xADb\u{FEFF}c\u{2060}d")).toBe("abcd");
  });
});

describe("redaction: what stays", () => {
  it.each([
    ["version numbers", "nginx 2.4.1 and module v10.2.33 loaded"],
    ["timestamps", "2026-11-17T03:12:04+01:00 INFO start at 03:12:04.123"],
    ["dates", "valid until 30.11.2026, 13:00 (2026-11-30 06:00)"],
    ["status codes", "provider answers 401 Unauthorized, then 503"],
    ["numbers with units", "13 days left, next attempt in 24h, 99.5 % used"],
    ["system names without a domain", "SRV01 and web-02 reachable"],
    ["abbreviations", "e.g. a restart, i.e. briefly down, z.B. nachts, etc."],
    ["keywords without a value", "credentials rejected, token expired"],
    ["ordinary assignments", 'app=portal attempt=3 reason="DNS check not possible"'],
    ["rulers", "=".repeat(40)],
    ["namespaces in code", "error in Foo::bar() at std::vector"],
    ["the word basic", "Basic configuration is missing, basic setup failed"],
    ["source and option ids", "see [S1] and option A"],
  ])("leaves %s unchanged", (_, input) => {
    expect(text(input)).toBe(input);
  });

  it("redacts when in doubt: four-part numbers and file names with an extension", () => {
    expect(text("build 1.2.3.4 with config.yaml")).toBe("build [IP-1] with [HOST-1]");
  });
});

describe("redaction: placeholders", () => {
  it("gives the same value the same placeholder and counts per category", () => {
    const result = redactText("192.0.2.1 192.0.2.2 192.0.2.1 a@example.org tok_a tok_b tok_a");
    expect(result.text).toBe("[IP-1] [IP-2] [IP-1] [EMAIL-1] [SECRET-1] [SECRET-2] [SECRET-1]");
    expect(result.counts).toEqual({ ip: 3, email: 1, secret: 3 });
    expect(totalRedactions(result.counts)).toBe(7);
    expect(totalRedactions({})).toBe(0);
  });

  it("numbers IPv4 and IPv6 together", () => {
    expect(text("192.0.2.1 and 2001:db8::1")).toBe("[IP-1] and [IP-2]");
  });

  it("keeps the mapping across several texts of one run", () => {
    const redactor = createRedactor();
    expect(redactor.redact("first 192.0.2.1")).toBe("first [IP-1]");
    expect(redactor.redact("then 192.0.2.9 and again 192.0.2.1")).toBe(
      "then [IP-2] and again [IP-1]",
    );
    expect(redactor.originals()).toEqual(["192.0.2.1", "192.0.2.9"]);
  });

  it("starts counting anew for every redactor", () => {
    expect(text("192.0.2.50")).toBe("[IP-1]");
    expect(text("192.0.2.51")).toBe("[IP-1]");
  });

  it("does not redact its own placeholders again", () => {
    const redactor = createRedactor();
    const once = redactor.redact("token=tok_DEMO_abc from 192.0.2.1 to a@example.org");
    expect(once).toBe("token=[SECRET-1] from [IP-1] to [EMAIL-1]");
    const counts = redactor.counts();
    expect(redactor.redact(once)).toBe(once);
    expect(redactor.counts()).toEqual(counts);
  });

  it("gives no protection to text that merely looks like a placeholder", () => {
    const result = text(`see [${AWS_KEY_ID}-1] and token=[X-1]`);
    expect(result).not.toContain(AWS_KEY_ID);
    // Numbered in the order of the rules: the key=value rule runs before the token rule.
    expect(result).toBe("see [[SECRET-2]-1] and token=[SECRET-1]]");
  });

  it("restores its own placeholders and leaves unknown ones alone", () => {
    const redactor = createRedactor();
    redactor.redact("192.0.2.1 writes to a@example.org");
    expect(redactor.restore("[IP-1] wrote to [EMAIL-1], not [IP-9]")).toBe(
      "192.0.2.1 wrote to a@example.org, not [IP-9]",
    );
  });

  it("finds known values again where they stand without their context", () => {
    const redactor = createRedactor();
    redactor.redact('password="Summer2026!x" pin=12');
    expect(redactor.redactKnown("the password is summer2026!X, pin 12, from 192.0.2.5")).toBe(
      "the password is [SECRET-1], pin 12, from [IP-1]",
    );
  });
});

describe("redaction: running time", () => {
  // Shapes that make a careless pattern try every position of a long run, and walk the run each
  // time. With linear patterns each takes milliseconds; a quadratic one would take minutes.
  const LENGTH = 200_000;
  const shapes: Record<string, string> = {
    "one long word": "a",
    "dotted labels": "a.",
    "hyphenated run": "a-",
    "colons only": ":",
    "hex and double colons": "a::",
    "repeated key word": "key",
    "key words with separators": "key_",
    "assignments without value": "password=",
    "token prefix with separators": "eyJ-",
    "scheme characters": "a+",
    "scheme separators": "://",
    "at signs": "a@",
    "digits and dots": "1.",
    "digits only": "0",
    "plus and digits": "+1 ",
    "leading zeros": "012 ",
    "IBAN-like groups": "DE00 ",
    "private key headers": "-----BEGIN ",
    "authorization words": "Authorization: ",
    "basic words": "Basic a",
    "placeholder look-alikes": "[IP-1]",
    "open brackets": "[",
    "equals signs": "=",
    blanks: " ",
    "full-width digits": "１",
  };

  it.each(Object.entries(shapes))("stays linear for %s", (_, unit) => {
    const input = unit.repeat(Math.ceil(LENGTH / unit.length));
    const started = performance.now();
    const redactor = createRedactor({ denylist: ["Example Customer"] });
    redactor.redact(`${input}!`);
    redactor.redactKnown(input);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe("redaction: own rules", () => {
  it("applies extra rules after the default rules", () => {
    const redactor = createRedactor({
      extraRules: [{ category: "ticket", placeholder: "TICKET", pattern: /\bTCK-\d+\b/ }],
    });
    expect(redactor.redact("TCK-4711 from 192.0.2.1, again TCK-4711")).toBe(
      "[TICKET-1] from [IP-1], again [TICKET-1]",
    );
    expect(redactor.counts()).toEqual({ ticket: 2, ip: 1 });
  });

  it("can replace the default rules and honours accept and the value group", () => {
    const redactor = createRedactor({
      rules: [
        {
          category: "order",
          placeholder: "ORDER",
          pattern: /order (?<value>\d+)/y,
          accept: (value) => value !== "0",
        },
      ],
    });
    expect(redactor.redact("order 17, order 0, from 192.0.2.1")).toBe(
      "order [ORDER-1], order 0, from 192.0.2.1",
    );
  });

  it("ignores empty matches", () => {
    const redactor = createRedactor({
      rules: [{ category: "nothing", placeholder: "N", pattern: /x*/ }],
    });
    expect(redactor.redact("abc")).toBe("abc");
  });

  it("rejects invalid rules", () => {
    const rule = { category: "a", placeholder: "lower", pattern: /a/ };
    expect(() => createRedactor({ rules: [rule] })).toThrow(GateConfigError);
    expect(() =>
      createRedactor({ rules: [{ category: "", placeholder: "A", pattern: /a/ }] }),
    ).toThrow(GateConfigError);
  });

  it("exports the default rules read-only", () => {
    expect(Object.isFrozen(DEFAULT_RULES)).toBe(true);
    expect(DEFAULT_RULES.map((rule) => rule.category)).toContain("iban");
  });
});
