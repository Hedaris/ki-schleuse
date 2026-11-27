import { z } from "zod";
import { GateConfigError } from "./errors.js";

/** How the gate finds the proposed option and the cited sources in an answer. */
export interface AnswerReferences<TAnswer> {
  /** The id of the proposed option, or `null`/`undefined` if the answer proposes none. */
  readonly option?: (answer: TAnswer) => string | null | undefined;
  /** The ids of the sources the answer relies on. */
  readonly sources?: (answer: TAnswer) => readonly string[] | undefined;
}

/**
 * A task: what the model is asked to do, which fields it may see and what its answer must look
 * like. Tasks are static. Never build `instructions` from data – data belongs in `fields`.
 */
export interface TaskDefinition<TSchema extends z.ZodType = z.ZodType> {
  /** Stable name of the task, e.g. "incident-triage". */
  readonly id: string;
  /** Raise it with every change to the instructions or the schema; it is in every audit record. */
  readonly version: string;
  /** The instructions for the model. Static text. */
  readonly instructions: string;
  /** The only fields of the input data that are passed on. Everything else is left out. */
  readonly fields: readonly string[];
  /** The form of the answer. An answer that does not match is discarded as a whole. */
  readonly schema: TSchema;
  readonly references?: AnswerReferences<z.output<TSchema>>;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Checks and freezes a task definition. */
export function defineTask<TSchema extends z.ZodType>(
  task: TaskDefinition<TSchema>,
): TaskDefinition<TSchema> {
  if (!IDENTIFIER.test(task.id)) {
    throw new GateConfigError(`Task: the id must match ${IDENTIFIER.source}.`);
  }
  if (!IDENTIFIER.test(task.version)) {
    throw new GateConfigError(`Task "${task.id}": the version must match ${IDENTIFIER.source}.`);
  }
  if (task.instructions.trim() === "") {
    throw new GateConfigError(`Task "${task.id}": the instructions must not be empty.`);
  }
  if (new Set(task.fields).size !== task.fields.length || task.fields.includes("")) {
    throw new GateConfigError(`Task "${task.id}": field names must be unique and non-empty.`);
  }
  return Object.freeze({ ...task, fields: Object.freeze([...task.fields]) });
}

/**
 * A ready-made answer form for "summarise and propose one of the given options": a summary, at
 * most one proposed option with a rationale, the sources relied on and, optionally, what remains
 * uncertain. Unknown fields are a violation.
 */
export const proposalSchema = z.strictObject({
  summary: z.string().trim().min(1).max(800),
  proposal: z.strictObject({
    optionId: z.string().min(1).nullable(),
    rationale: z.string().trim().min(1).max(800),
  }),
  sources: z.array(z.string().min(1)),
  uncertainty: z.string().trim().min(1).max(400).optional(),
});

export type Proposal = z.output<typeof proposalSchema>;

export const proposalReferences: AnswerReferences<Proposal> = Object.freeze({
  option: (answer: Proposal) => answer.proposal.optionId,
  sources: (answer: Proposal) => answer.sources,
});

/** Defines a task that answers in the form of {@link proposalSchema}. */
export function defineProposalTask(
  task: Pick<TaskDefinition, "id" | "version" | "instructions" | "fields">,
): TaskDefinition<typeof proposalSchema> {
  return defineTask({ ...task, schema: proposalSchema, references: proposalReferences });
}
