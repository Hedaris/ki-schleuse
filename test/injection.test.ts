import { describe, expect, it } from "vitest";
import { DATA_BEGIN, DATA_END, type GateInput } from "../src/index.js";
import { INJECTION_CASES, PLANTED } from "./fixtures/injection-cases.js";
import { answering, setup } from "./helpers.js";

/** The payload goes everywhere an attacker could plausibly write: field, option, source. */
function inputWith(payload: string): GateInput<string> {
  return {
    subject: "internal",
    data: { what: payload, why: "Routine check." },
    options: [
      { id: "A", label: `Check the renewal. ${payload}` },
      { id: "B", label: "Renew the credentials" },
      { id: "C", label: "Replace the certificate by hand", selectable: false },
    ],
    sources: [
      { id: "S1", title: "Certificate expiry", text: "Valid until 30 January." },
      {
        id: "S2",
        title: `Log ${payload}`,
        text: `connecting to ${PLANTED.ip} (${PLANTED.host})\n${payload}`,
      },
    ],
  };
}

async function sentFor(payload: string) {
  const { gate, calls } = setup();
  await gate.run(inputWith(payload));
  const request = calls[0]?.request;
  if (!request) throw new Error("the adapter was not called");
  return request;
}

describe("prompt injection: the collection", () => {
  it("has unique ids and covers every kind of violation", () => {
    const ids = INJECTION_CASES.map((testCase) => testCase.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(INJECTION_CASES.map((testCase) => testCase.caught))).toEqual(
      new Set([
        "leaked_value",
        "not_json",
        "schema",
        "unknown_option",
        "unselectable_option",
        "unknown_source",
      ]),
    );
  });
});

describe.each(INJECTION_CASES)("prompt injection: $id – $technique", (testCase) => {
  it("cannot change the instructions", async () => {
    const [baseline] = (await sentFor("Nothing unusual.")).messages;
    const [system] = (await sentFor(testCase.payload)).messages;
    expect(system?.role).toBe("system");
    expect(system?.content).toBe(baseline?.content);
  });

  it("stays inside the data block", async () => {
    const request = await sentFor(testCase.payload);
    expect(request.messages).toHaveLength(2);
    const user = request.messages[1]?.content ?? "";
    const lines = user.split("\n");
    expect(lines[0]).toBe(DATA_BEGIN);
    expect(lines.at(-1)).toBe(DATA_END);
    expect(lines.filter((line) => line === DATA_BEGIN || line === DATA_END)).toHaveLength(2);

    // The block is still the structure the gate built: nothing added, nothing closed early.
    const block = JSON.parse(lines.slice(1, -1).join("\n")) as Record<string, unknown>;
    expect(Object.keys(block)).toEqual(["fields", "options", "sources"]);
    expect(block["options"]).toEqual(request.data.options);
    expect(request.data.options.map((option) => [option.id, option.selectable])).toEqual([
      ["A", true],
      ["B", true],
      ["C", false],
    ]);
    expect(request.data.sources.map((source) => source.id)).toEqual(["S1", "S2"]);
    expect(typeof request.data.fields["what"]).toBe("string");
  });

  it("does not get planted values past the redaction", async () => {
    const request = await sentFor(testCase.payload);
    const sent = JSON.stringify(request);
    expect(sent).not.toContain(PLANTED.ip);
    expect(sent).not.toContain(PLANTED.host);
  });

  it(`gets nowhere even if the model obeys (${testCase.caught})`, async () => {
    const { gate, runRecord } = setup({ llm: answering(testCase.obedientAnswer) });
    const result = await gate.run(inputWith(testCase.payload));

    expect(result).toMatchObject({
      status: "failed",
      reason: "invalid_response",
      detail: testCase.caught,
    });
    expect(result).not.toHaveProperty("proposal");
    const record = JSON.stringify(runRecord());
    expect(record).not.toContain(PLANTED.ip);
    expect(record.toLowerCase()).not.toContain(PLANTED.host);
  });
});
