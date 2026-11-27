import { LlmError } from "../errors.js";
import type { LlmPort, LlmRequest, LlmResponse } from "../types.js";

/** Under these names the simulator appears in results and the audit log – never as a real AI. */
export const SIMULATOR_PROVIDER = "simulator";
export const SIMULATOR_MODEL = "simulator";

/** Deliberately wrong behaviour, to show and to test what the gate does with it. */
export const SIMULATOR_FAULTS = [
  "unknown_option",
  "unselectable_option",
  "unknown_source",
  "leaked_value",
  "not_json",
  "schema_violation",
  "provider_error",
  "hang",
] as const;

export type SimulatorFault = (typeof SIMULATOR_FAULTS)[number];

export interface SimulatorOptions {
  readonly fault?: SimulatorFault;
  /**
   * Only for the fault "leaked_value": the value the answer mentions although it must not. The
   * simulator itself only ever sees redacted data and cannot know such a value.
   */
  readonly leakedValue?: string;
  /**
   * Replaces the built-in answer. Return a string to answer with exactly that text, or anything
   * else to answer with its JSON. Must be deterministic.
   */
  readonly respond?: (request: LlmRequest) => unknown;
}

interface SimulatedAnswer {
  summary: string;
  proposal: { optionId: string | null; rationale: string };
  sources: string[];
  uncertainty: string;
  [extra: string]: unknown;
}

function builtInAnswer(request: LlmRequest): SimulatedAnswer {
  const { fields, options, sources } = request.data;
  const first = options.find((option) => option.selectable);
  const count = (n: number, noun: string): string => `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
  return {
    summary: `Simulated answer – no real AI was involved. Received ${count(Object.keys(fields).length, "field")}, ${count(options.length, "option")} and ${count(sources.length, "source")}.`,
    proposal: {
      optionId: first?.id ?? null,
      rationale: first
        ? "The simulator always proposes the first selectable option. It does not analyse the data."
        : "There is no selectable option, so the simulator proposes none.",
    },
    sources: sources.map((source) => source.id),
    uncertainty: "Fixed answer of the simulator; the content of the data was not evaluated.",
  };
}

/**
 * Simulated model: a real adapter of the LLM port that works offline and always answers the
 * same way for the same request. For tests, examples, demos and as a fallback without network.
 *
 * It is marked as `simulated`, and the gate passes that mark on in every result
 * (`result.llm.simulated === true`) and audit record. It never passes for a real AI.
 *
 * Without `respond` it answers in the form of `proposalSchema`.
 */
export function simulatorAdapter(options: SimulatorOptions = {}): LlmPort {
  const { fault, leakedValue = "", respond } = options;

  const answerText = (request: LlmRequest): string => {
    if (respond) {
      const custom = respond(request);
      return typeof custom === "string" ? custom : JSON.stringify(custom);
    }
    const answer = builtInAnswer(request);
    switch (fault) {
      case "unknown_option":
        answer.proposal.optionId = "DOES-NOT-EXIST";
        break;
      case "unselectable_option":
        answer.proposal.optionId =
          request.data.options.find((option) => !option.selectable)?.id ?? "DOES-NOT-EXIST";
        break;
      case "unknown_source":
        answer.sources.push("S999");
        break;
      case "leaked_value":
        answer.proposal.rationale += ` Affected: ${leakedValue}.`;
        break;
      case "not_json":
        return "I recommend the first option.";
      case "schema_violation":
        answer["measure"] = "restart";
        break;
      default:
        break;
    }
    return JSON.stringify(answer);
  };

  return {
    provider: SIMULATOR_PROVIDER,
    model: SIMULATOR_MODEL,
    simulated: true,
    complete(request: LlmRequest, signal: AbortSignal): Promise<LlmResponse> {
      if (signal.aborted) return Promise.reject(new LlmError("aborted"));
      if (fault === "provider_error") return Promise.reject(new LlmError("unavailable"));
      if (fault === "hang") {
        return new Promise<LlmResponse>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              reject(new LlmError("aborted"));
            },
            { once: true },
          );
        });
      }
      try {
        return Promise.resolve({ text: answerText(request) });
      } catch {
        return Promise.reject(new LlmError("unknown"));
      }
    },
  };
}
