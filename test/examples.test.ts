import { afterEach, describe, expect, it, vi } from "vitest";
import { main as anthropicExample } from "../examples/anthropic/index.js";
import { main as basicExample } from "../examples/basic/index.js";
import { main as mistralExample } from "../examples/mistral/index.js";

async function outputOf(example: (print: (line: string) => void) => Promise<void>) {
  const lines: string[] = [];
  await example((line) => lines.push(line));
  return lines.join("\n");
}

describe("examples", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("basic: runs offline and shows the whole pipeline", async () => {
    const output = await outputOf(basicExample);
    expect(output).toContain("Proposal: option A");
    expect(output).toContain("Real AI involved: no (simulator)");
    expect(output).toContain('Redactions: {"ip":1,"secret":1,"host":1}');
    expect(output).toContain("renewal for [HOST-1] from [IP-1] failed, token=[SECRET-1]");
    expect(output).toContain("Decision recorded: option A, deviates: false");
    expect(output).not.toMatch(/shop\.example\.org|192\.0\.2\.10|tok_DEMO|never sent/);
  });

  it("anthropic and mistral: send nothing without a key", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("MISTRAL_API_KEY", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    expect(await outputOf(anthropicExample)).toMatch(/Nothing was sent/);
    expect(await outputOf(mistralExample)).toMatch(/Nothing was sent/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
