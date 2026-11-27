/**
 * A redaction rule: what to look for and which placeholder to put in its place.
 *
 * If a pattern has a named group `value`, only that group is replaced and the rest of the match
 * stays (e.g. the key of `password=…`). Without the group, the whole match is replaced.
 */
export interface RedactionRule {
  /** Name under which replacements are counted, e.g. "email". */
  readonly category: string;
  /** Placeholder label, e.g. "IP" for `[IP-1]`. Upper-case letters, digits and "_" only. */
  readonly placeholder: string;
  /** One pattern or several that are applied in order. Flags `g` and `d` are added as needed. */
  readonly pattern: RegExp | readonly RegExp[];
  /** `true` if upper and lower case mean the same value (same placeholder for both). */
  readonly ignoreCase?: boolean;
  /** Optional second look: return `false` to leave a match alone. */
  readonly accept?: (value: string) => boolean;
}

/*
 * A note on running time. The patterns run on untrusted text of any length, so none of them may
 * take more than linear time. Two habits keep it that way: a pattern that starts with an open
 * run of characters is anchored by a lookbehind to the start of that run (otherwise every
 * position of a long run is tried, and each try walks the run), and runs in the middle of a
 * pattern are bounded. test/redaction.test.ts checks this with long, hostile input.
 */

const HEX = "[0-9A-Fa-f]{1,4}";
const IPV4 = "(?:\\d{1,3}\\.){3}\\d{1,3}";

/**
 * Words that mark a key whose value is a secret, as in `api_key=…` or `"password": "…"`. The
 * word may be followed by more of the key (`token_v2`, `key.id`); what precedes it does not
 * matter, because only the value is replaced.
 */
const SECRET_KEY =
  "(?:passwor[dt]|passwd|pwd|passphrase|kennwort|secret|geheimnis|token|schluessel|credential|key)[A-Za-z0-9_.-]{0,40}";

/** PEM blocks with private keys – the whole block, even if the end line is missing. */
const PRIVATE_KEY: RedactionRule = {
  category: "secret",
  placeholder: "SECRET",
  pattern:
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
};

/** URLs with credentials, e.g. `https://user:password@…` – the whole URL. */
const URL_WITH_CREDENTIALS: RedactionRule = {
  category: "url",
  placeholder: "URL",
  pattern: /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/@]+@[^\s"'<>)\]]+/gi,
};

/**
 * E-mail addresses. The local part covers the characters RFC 5322 allows, except those that
 * usually separate an address from its surroundings in logs and URLs (= ' / ? &): for
 * `to=user@example.org` only the address is replaced, not the key.
 */
const EMAIL: RedactionRule = {
  category: "email",
  placeholder: "EMAIL",
  pattern:
    /(?<![\p{L}\p{N}.!#$%*+^_`{|}~-])[\p{L}\p{N}.!#$%*+^_`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/gu,
  ignoreCase: true,
};

const MAC: RedactionRule = {
  category: "mac",
  placeholder: "MAC",
  pattern: /(?<![0-9A-Za-z:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![0-9A-Za-z:-])/g,
  ignoreCase: true,
};

/**
 * IP addresses in one pass, so that placeholders are numbered in reading order:
 * - IPv6 in short form (with "::"), also with an embedded IPv4 address,
 * - IPv6 in full length, also with an embedded IPv4 address; times of day (three groups) stay,
 * - IPv4 with exactly four groups of digits; three-part version numbers such as 2.4.1 stay.
 */
const IP: RedactionRule = {
  category: "ip",
  placeholder: "IP",
  pattern: new RegExp(
    [
      // No valid address is longer than 39 characters without the embedded IPv4 part.
      `(?<![0-9A-Za-z:.])[0-9A-Fa-f:]{0,39}::[0-9A-Fa-f:]{0,39}(?:${IPV4})?(?![0-9A-Za-z:]|\\.\\d)`,
      `(?<![0-9A-Za-z:])(?:${HEX}:){6}${IPV4}(?![0-9A-Za-z:]|\\.\\d)`,
      `(?<![0-9A-Za-z:])(?:${HEX}:){5,7}${HEX}(?![0-9A-Za-z:])`,
      `(?<![\\d.])${IPV4}(?!\\.?\\d)`,
    ].join("|"),
    "g",
  ),
  ignoreCase: true,
  // "::" alone (e.g. in prose about C++ or Rust) is not an address worth hiding.
  accept: (value) => /[0-9A-Fa-f]/.test(value),
};

/** `Authorization: …` headers, `Bearer …` and `Basic …` credentials – only the credential. */
const AUTHORIZATION: RedactionRule = {
  category: "secret",
  placeholder: "SECRET",
  pattern: [
    /\b(?:Proxy-)?Authorization\s*[:=]\s*(?:(?:Bearer|Basic|Digest|Token)\s+)?(?<value>[^\s,;"']+)/gi,
    /\bBearer\s+(?<value>[A-Za-z0-9._~+/=-]{8,})/gi,
    // "Basic" is also an ordinary word; require something that looks like Base64.
    /\bBasic\s+(?<value>(?=[A-Za-z0-9+/]*(?:\d|[a-z][A-Z]))[A-Za-z0-9+/]{8,}={0,2})/g,
  ],
};

/** `token=…`, `password: …`, `"api_key": "…"` and relatives – only the value. */
const KEY_VALUE: RedactionRule = {
  category: "secret",
  placeholder: "SECRET",
  pattern: [
    new RegExp(`${SECRET_KEY}["']?\\s*[=:]\\s*"(?<value>[^"]+)"`, "gi"),
    new RegExp(`${SECRET_KEY}["']?\\s*[=:]\\s*'(?<value>[^']+)'`, "gi"),
    new RegExp(`${SECRET_KEY}\\s*[=:]\\s*(?<value>[^\\s,;&"'\\])}]+)`, "gi"),
  ],
};

/** Tokens that are recognisable by their prefix, plus JSON Web Tokens. */
const KNOWN_TOKENS: RedactionRule = {
  category: "secret",
  placeholder: "SECRET",
  pattern: [
    /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|glpat-[A-Za-z0-9_-]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|npm_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|tok_[A-Za-z0-9_-]+)/g,
    /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
  ],
};

/** IBANs, written together or in groups of four. The check digits are not verified. */
const IBAN: RedactionRule = {
  category: "iban",
  placeholder: "IBAN",
  pattern:
    /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Za-z0-9])/g,
  ignoreCase: true,
};

/** Long Base64 or hex strings from 32 characters; with a digit, so that rulers and words stay. */
const LONG_STRING: RedactionRule = {
  category: "secret",
  placeholder: "SECRET",
  pattern: /(?<![A-Za-z0-9+/_=-])(?=[A-Za-z+/_=-]*\d)[A-Za-z0-9+/_=-]{32,}(?![A-Za-z0-9+/_=-])/g,
};

/**
 * Telephone numbers: international (+49 …, 0049 …), national with a leading zero and a
 * separator (030 1234567, 0170/1234567), and the North American 3-3-4 form.
 */
const PHONE: RedactionRule = {
  category: "phone",
  placeholder: "PHONE",
  pattern: [
    /(?<![\w+])\+(?:[\s\-./()]{0,2}\d){7,15}(?!\d)/g,
    /(?<![\w.])00[1-9](?:[\s\-./()]{0,2}\d){6,14}(?!\d)/g,
    /(?<![\w.:+-])\(?0[1-9]\d{1,4}\)?[\s/-]{1,3}\d{3,}(?:[\s-]?\d{2,}){0,3}(?!\d)/g,
    /(?<![\w.:+-])\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g,
  ],
};

/**
 * Host names with a domain: at least two labels, the last one letters only (or punycode). A host
 * directly after "@" counts too – that is what is left of an address whose local part no e-mail
 * pattern recognised.
 */
const HOST: RedactionRule = {
  category: "host",
  placeholder: "HOST",
  pattern:
    /(?<![\p{L}\p{N}._-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[A-Za-z0-9-]+)(?![\p{L}\p{N}_-])/gu,
  ignoreCase: true,
};

/**
 * The default rules, in the order in which they are applied. The order matters: more specific
 * rules (a URL with credentials) run before more general ones (a host name).
 *
 * The rules are deliberately generous. When in doubt they redact – also file names such as
 * `config.yaml`, which look like a host name, or four-part version numbers, which look like an
 * IPv4 address.
 */
export const DEFAULT_RULES: readonly RedactionRule[] = Object.freeze([
  PRIVATE_KEY,
  URL_WITH_CREDENTIALS,
  EMAIL,
  MAC,
  IP,
  AUTHORIZATION,
  KEY_VALUE,
  KNOWN_TOKENS,
  IBAN,
  LONG_STRING,
  PHONE,
  HOST,
]);

/** Category and placeholder label of denylist terms. */
export const DENYLIST_CATEGORY = "name";
export const DENYLIST_PLACEHOLDER = "NAME";
