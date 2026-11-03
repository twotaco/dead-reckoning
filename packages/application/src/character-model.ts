import { createHash } from "node:crypto";
import {
  SEED_MATE_IDS,
  assertModelFacingShapeIsSafe,
  factualRecordId,
  interpretationId,
  mateId,
  memoryId,
  observationId,
  validateCharacterInterpretation,
  type CharacterInterpretation,
  type CharacterTurnInput,
  type Citation,
  type ContentLabel,
  type FactualRecordId,
  type LabeledContent,
  type MateId,
  type MemoryId,
  type ObservationId,
} from "@dead-reckoning/domain";

export interface CharacterModel {
  interpret(input: CharacterTurnInput): Promise<unknown>;
}

export type CharacterModelFailureCode =
  | "timeout"
  | "provider_unavailable"
  | "invalid_response"
  | "invalid_output";

export class CharacterModelError extends Error {
  readonly code: CharacterModelFailureCode;
  readonly retryable: boolean;

  constructor(
    code: CharacterModelFailureCode,
    message: string,
    options: Readonly<{ retryable: boolean; cause?: unknown }>,
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CharacterModelError";
    this.code = code;
    this.retryable = options.retryable;
  }
}

export type SeededCharacterTurnInputs = Readonly<{
  moulder: CharacterTurnInput;
  scullery: CharacterTurnInput;
}>;

export type SeededCharacterInterpretations = Readonly<{
  moulder: CharacterInterpretation;
  scullery: CharacterInterpretation;
}>;

/**
 * Invokes each seeded Mate independently and validates provider output before it
 * can cross into application state.
 */
export async function interpretSeededMatesSeparately(
  model: CharacterModel,
  inputs: SeededCharacterTurnInputs,
): Promise<SeededCharacterInterpretations> {
  assertExpectedMate(inputs.moulder, SEED_MATE_IDS.moulder, "Moulder");
  assertExpectedMate(inputs.scullery, SEED_MATE_IDS.scullery, "Scullery");

  const [moulderOutput, sculleryOutput] = await Promise.all([
    model.interpret(inputs.moulder),
    model.interpret(inputs.scullery),
  ]);

  return Object.freeze({
    moulder: validateInterpretationOutput(moulderOutput, inputs.moulder),
    scullery: validateInterpretationOutput(sculleryOutput, inputs.scullery),
  });
}

export function validateInterpretationOutput(
  output: unknown,
  input: CharacterTurnInput,
): CharacterInterpretation {
  try {
    const parsed = parseCharacterInterpretation(output);
    if (parsed.mateId !== input.mate.id) {
      throw new Error("Interpretation attribution does not match the requested Mate");
    }

    const factualRecordIds = new Set<FactualRecordId>(
      input.observations.map((observation) => factualRecordId(observation.id)),
    );
    const memoryIds = new Set<MemoryId>(
      input.mate.relevantMemories.map((memory) => memoryId(memory.id)),
    );

    return validateCharacterInterpretation(parsed, {
      participatingMateIds: new Set<MateId>([input.mate.id]),
      factualRecordIds,
      memoryIds,
    });
  } catch (error) {
    if (error instanceof CharacterModelError) throw error;
    throw new CharacterModelError(
      "invalid_output",
      "Character model output failed schema or citation validation",
      { retryable: false, cause: error },
    );
  }
}

export class DeterministicCharacterModel implements CharacterModel {
  async interpret(input: CharacterTurnInput): Promise<CharacterInterpretation> {
    assertModelFacingShapeIsSafe(input);
    const observation = input.observations[0];
    if (observation === undefined) {
      throw new CharacterModelError(
        "invalid_output",
        "Character interpretation requires at least one Observation",
        { retryable: false },
      );
    }

    const factualCitation = Object.freeze({
      kind: "factual_record" as const,
      factualRecordId: factualRecordId(observation.id),
    });
    const trait = input.mate.profile.personalityTraits[0] ?? "attentive";
    const concern = input.mate.profile.recurringConcerns[0] ?? "the available evidence";
    const output: CharacterInterpretation = {
      schemaVersion: 1,
      id: deterministicInterpretationId(input),
      mateId: input.mate.id,
      observationIds: input.observations.map((item) => observationId(item.id)),
      content: [
        {
          text: observation.summary,
          label: "fact",
          citations: [factualCitation],
        },
        {
          text: `${input.mate.profile.displayName}'s ${trait} reading focuses on ${concern}.`,
          label: "character_interpretation",
          citations: [factualCitation],
        },
      ],
    };

    return validateInterpretationOutput(output, input);
  }
}

function assertExpectedMate(input: CharacterTurnInput, expected: MateId, displayName: string): void {
  if (input.mate.id !== expected) {
    throw new CharacterModelError(
      "invalid_output",
      `${displayName} input does not identify the seeded ${displayName} Mate`,
      { retryable: false },
    );
  }
}

function parseCharacterInterpretation(value: unknown): CharacterInterpretation {
  const record = exactRecord(value, ["schemaVersion", "id", "mateId", "observationIds", "content"], "interpretation");
  if (record.schemaVersion !== 1) throw new Error("Interpretation schemaVersion must be 1");

  return {
    schemaVersion: 1,
    id: interpretationId(requiredString(record.id, "interpretation id")),
    mateId: mateId(requiredString(record.mateId, "interpretation Mate id")),
    observationIds: requiredArray(record.observationIds, "interpretation observationIds").map((id) =>
      observationId(requiredString(id, "interpretation Observation id")),
    ),
    content: requiredArray(record.content, "interpretation content").map(parseLabeledContent),
  };
}

function parseLabeledContent(value: unknown): LabeledContent {
  const record = exactRecord(value, ["text", "label", "citations"], "interpretation content");
  const label = requiredString(record.label, "content label");
  if (!(["fact", "character_interpretation", "speculation"] as const).includes(label as ContentLabel)) {
    throw new Error("Interpretation content label is invalid");
  }
  return {
    text: requiredString(record.text, "content text"),
    label: label as ContentLabel,
    citations: requiredArray(record.citations, "content citations").map(parseCitation),
  };
}

function parseCitation(value: unknown): Citation {
  if (!isRecord(value)) throw new Error("Citation must be an object");
  if (value.kind === "factual_record") {
    const record = exactRecord(value, ["kind", "factualRecordId"], "factual-record citation");
    return {
      kind: "factual_record",
      factualRecordId: factualRecordId(requiredString(record.factualRecordId, "factual record citation id")),
    };
  }
  if (value.kind === "memory") {
    const record = exactRecord(value, ["kind", "memoryId"], "Memory citation");
    return {
      kind: "memory",
      memoryId: memoryId(requiredString(record.memoryId, "Memory citation id")),
    };
  }
  throw new Error("Citation kind is invalid");
}

function exactRecord(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  const allowed = new Set(keys);
  const unexpected = Object.keys(value).find((key) => !allowed.has(key));
  if (unexpected !== undefined) throw new Error(`${label} contains unexpected field: ${unexpected}`);
  const missing = keys.find((key) => !(key in value));
  if (missing !== undefined) throw new Error(`${label} is missing field: ${missing}`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requiredArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function deterministicInterpretationId(input: CharacterTurnInput): ReturnType<typeof interpretationId> {
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const uuid = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  return interpretationId(uuid);
}
