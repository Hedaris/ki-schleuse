/**
 * ki-schleuse – a fail-closed gate in front of LLM calls.
 *
 * Start with {@link createGate}. The contract tests for adapters are a separate entry point:
 * `@hedaris/ki-schleuse/contract`.
 *
 * @module
 */
export {
  createGate,
  DEFAULT_MAX_DATA_CHARS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_TIMEOUT_MS,
  type BlockedResult,
  type BlockReason,
  type DecisionInput,
  type Deviation,
  type FailedResult,
  type FailureReason,
  type Gate,
  type GateConfig,
  type GateInput,
  type GateResult,
  type OptionInput,
  type ProposalResult,
  type SourceInput,
} from "./gate.js";

export {
  allowlistPolicy,
  NOT_RELEASED,
  type AllowlistPolicyOptions,
  type Policy,
  type PolicyDecision,
} from "./policy.js";

export { selectDeclared, toJsonValue, type Selection } from "./select.js";

export {
  createRedactor,
  normalizeText,
  redactText,
  totalRedactions,
  type RedactionCounts,
  type Redactor,
  type RedactorOptions,
} from "./redaction/redactor.js";
export { DEFAULT_RULES, type RedactionRule } from "./redaction/rules.js";

export {
  defineProposalTask,
  defineTask,
  proposalReferences,
  proposalSchema,
  type AnswerReferences,
  type Proposal,
  type TaskDefinition,
} from "./task.js";

export {
  buildEnvelope,
  DATA_BEGIN,
  DATA_END,
  ENVELOPE_VERSION,
  messagesAsText,
  renderData,
} from "./envelope.js";

export {
  validateResponse,
  VIOLATION_MESSAGES,
  type ValidationContext,
  type ValidationResult,
  type Violation,
} from "./validate.js";

export {
  REJECTED_RESPONSE_MAX_CHARS,
  type AuditEntry,
  type AuditLog,
  type DecisionRecord,
  type RunRecord,
} from "./audit/types.js";
export { memoryAuditLog, type MemoryAuditLog } from "./audit/memory.js";
export { jsonlAuditLog, type JsonlAuditLog, type JsonlAuditLogOptions } from "./audit/jsonl.js";

export {
  DecisionError,
  DeviationNotJustifiedError,
  GateConfigError,
  LLM_ERROR_MESSAGES,
  LlmError,
  type LlmErrorKind,
} from "./errors.js";

export {
  simulatorAdapter,
  SIMULATOR_FAULTS,
  SIMULATOR_MODEL,
  SIMULATOR_PROVIDER,
  type SimulatorFault,
  type SimulatorOptions,
} from "./adapters/simulator.js";
export {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_BASE_URL,
  anthropicAdapter,
  type AnthropicAdapterOptions,
} from "./adapters/anthropic.js";
export {
  MISTRAL_BASE_URL,
  mistralAdapter,
  type MistralAdapterOptions,
} from "./adapters/mistral.js";
export { errorKindForStatus, type FetchLike } from "./adapters/http.js";
export { toProviderSchema } from "./adapters/json-schema.js";

export type {
  JsonObject,
  JsonValue,
  LlmInfo,
  LlmPort,
  LlmRequest,
  LlmResponse,
  Message,
  RedactedData,
  RedactedOption,
  RedactedSource,
} from "./types.js";
