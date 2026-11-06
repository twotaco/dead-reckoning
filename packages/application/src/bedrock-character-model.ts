import { randomUUID } from "node:crypto";

import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandInput,
} from "@aws-sdk/client-bedrock-runtime";
import { assertModelFacingShapeIsSafe, type CharacterTurnInput } from "@dead-reckoning/domain";
import { CharacterModelError, type CharacterModel } from "./character-model.js";

// Bedrock advises at least 120s: the first call with a new schema compiles it.
const DEFAULT_TIMEOUT_MS = 130_000;
const DEFAULT_MAX_TOKENS = 4_000;
const MAX_TIMEOUT_MS = 180_000;

// Only keywords Bedrock structured output accepts across models: no minLength,
// uniqueItems, oneOf, const, or format. The adapter adds the record id and
// schema version, and maps citations to the domain shape; the domain
// validator still checks attribution, UUIDs, and citations afterwards.
const INTERPRETATION_OUTPUT_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    mateId: { type: "string", description: "Exactly the requiredMateId." },
    observationIds: {
      type: "array",
      minItems: 1,
      items: { type: "string", description: "One of allowedObservationIds." },
    },
    content: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          label: { type: "string", enum: ["fact", "character_interpretation", "speculation"] },
          citations: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["factual_record", "memory"] },
                recordId: {
                  type: "string",
                  description: "An allowedObservationIds value for factual_record, or an allowedMemoryIds value for memory.",
                },
              },
              required: ["kind", "recordId"],
              additionalProperties: false,
            },
          },
        },
        required: ["text", "label", "citations"],
        additionalProperties: false,
      },
    },
  },
  required: ["mateId", "observationIds", "content"],
  additionalProperties: false,
});

export type BedrockCharacterModelConfig = Readonly<{
  region: string;
  modelId: string;
  timeoutMs?: number;
  maxTokens?: number;
  /** Omitted by default: some models (Kimi K3) reject the field. */
  temperature?: number;
}>;

export interface BedrockRuntimeTransport {
  send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export type BedrockCharacterModelDependencies = Readonly<{
  client?: BedrockRuntimeTransport;
}>;

export class BedrockCharacterModel implements CharacterModel {
  readonly #client: BedrockRuntimeTransport;
  readonly #modelId: string;
  readonly #timeoutMs: number;
  readonly #maxTokens: number;
  readonly #temperature: number | undefined;

  constructor(config: BedrockCharacterModelConfig, dependencies: BedrockCharacterModelDependencies = {}) {
    this.#modelId = requiredConfiguration(config.modelId, "Bedrock model ID");
    const region = requiredConfiguration(config.region, "AWS region");
    this.#timeoutMs = boundedInteger(config.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1, MAX_TIMEOUT_MS, "Bedrock timeout");
    this.#maxTokens = boundedInteger(config.maxTokens ?? DEFAULT_MAX_TOKENS, 1, 8_192, "Bedrock max tokens");
    this.#temperature = config.temperature;
    this.#client = dependencies.client ?? new BedrockRuntimeClient({ region });
  }

  async interpret(input: CharacterTurnInput): Promise<unknown> {
    assertModelFacingShapeIsSafe(input);
    const command = new ConverseCommand(buildInterpretationRequest(this.#modelId, this.#maxTokens, this.#temperature, input));
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new CharacterModelError(
          "timeout",
          "Character model request timed out",
          { retryable: true },
        ));
      }, this.#timeoutMs);
    });

    try {
      const response = await Promise.race([
        this.#client.send(command, { abortSignal: controller.signal }),
        timeout,
      ]);
      const text = extractBedrockText(response);
      if (text === undefined) {
        throw new CharacterModelError(
          "invalid_response",
          "Character model provider returned no text output",
          { retryable: true },
        );
      }
      try {
        return toDomainInterpretation(JSON.parse(text) as unknown);
      } catch (error) {
        throw new CharacterModelError(
          "invalid_response",
          "Character model provider returned malformed structured output",
          { retryable: true, cause: error },
        );
      }
    } catch (error) {
      if (error instanceof CharacterModelError) throw error;
      throw new CharacterModelError(
        "provider_unavailable",
        "Character model provider request failed",
        { retryable: isRetryableBedrockFailure(error), cause: error },
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

export function createBedrockCharacterModelFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  dependencies: BedrockCharacterModelDependencies = {},
): BedrockCharacterModel {
  const timeout = optionalPositiveInteger(environment.BEDROCK_CHARACTER_TIMEOUT_MS, "BEDROCK_CHARACTER_TIMEOUT_MS");
  const maxTokens = optionalPositiveInteger(environment.BEDROCK_CHARACTER_MAX_TOKENS, "BEDROCK_CHARACTER_MAX_TOKENS");
  const temperature = optionalTemperature(environment.BEDROCK_CHARACTER_TEMPERATURE);
  return new BedrockCharacterModel(
    {
      region: environment.AWS_REGION ?? "",
      modelId: environment.BEDROCK_MODEL_ID ?? "",
      ...(timeout === undefined ? {} : { timeoutMs: timeout }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(temperature === undefined ? {} : { temperature }),
    },
    dependencies,
  );
}

function buildInterpretationRequest(
  modelId: string,
  maxTokens: number,
  temperature: number | undefined,
  input: CharacterTurnInput,
): ConverseCommandInput {
  return {
    modelId,
    system: [{
      text: [
        "You write one evidence-grounded character interpretation.",
        "Keep the requested Mate identity and established profile facts unchanged.",
        "Use only supplied Observation and Memory identifiers in citations.",
        "Label measured claims as fact, character perspective as character_interpretation, and unsupported possibilities as speculation.",
        "Every claim needs at least one supplied citation, and every fact claim needs a factual_record citation.",
        "Write fact claims plainly. Write character_interpretation claims in the Mate's own voice, shaped by its profile, worldview, and memories: specific, surprising, and funny where the character would be, never generic.",
      ].join(" "),
    }],
    messages: [{
      role: "user",
      content: [{
        text: JSON.stringify({
          task: "interpret_observations",
          requiredMateId: input.mate.id,
          allowedObservationIds: input.observations.map((observation) => observation.id),
          allowedMemoryIds: input.mate.relevantMemories.map((memory) => memory.id),
          input,
        }),
      }],
    }],
    inferenceConfig: temperature === undefined ? { maxTokens } : { maxTokens, temperature },
    outputConfig: {
      textFormat: {
        type: "json_schema",
        structure: {
          jsonSchema: {
            name: "character_interpretation",
            description: "A separately attributed, cited character interpretation",
            schema: INTERPRETATION_OUTPUT_SCHEMA,
          },
        },
      },
    },
  };
}

/** Adds the fields the adapter owns and restores the domain citation shape. */
function toDomainInterpretation(wire: unknown): unknown {
  if (!isRecord(wire) || !Array.isArray(wire.content)) return wire;
  return {
    schemaVersion: 1,
    id: randomUUID(),
    mateId: wire.mateId,
    observationIds: wire.observationIds,
    content: wire.content.map((claim: unknown) => {
      if (!isRecord(claim) || !Array.isArray(claim.citations)) return claim;
      return {
        ...claim,
        citations: claim.citations.map((citation: unknown) => {
          if (!isRecord(citation)) return citation;
          if (citation.kind === "factual_record") {
            return { kind: "factual_record", factualRecordId: citation.recordId };
          }
          if (citation.kind === "memory") return { kind: "memory", memoryId: citation.recordId };
          return citation;
        }),
      };
    }),
  };
}

function extractBedrockText(response: unknown): string | undefined {
  if (!isRecord(response)) return undefined;
  const output = response.output;
  if (!isRecord(output)) return undefined;
  const message = output.message;
  if (!isRecord(message) || !Array.isArray(message.content)) return undefined;
  const block = message.content.find((value: unknown) => isRecord(value) && typeof value.text === "string");
  return isRecord(block) && typeof block.text === "string" && block.text.trim().length > 0
    ? block.text
    : undefined;
}

function requiredConfiguration(value: string, label: string): string {
  if (value.trim().length === 0) {
    throw new CharacterModelError(
      "provider_unavailable",
      `${label} is required before Bedrock can be used`,
      { retryable: false },
    );
  }
  return value;
}

function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new CharacterModelError(
      "provider_unavailable",
      `${label} must be an integer from ${minimum} through ${maximum}`,
      { retryable: false },
    );
  }
  return value;
}

function optionalPositiveInteger(value: string | undefined, label: string): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new CharacterModelError(
      "provider_unavailable",
      `${label} must be a positive integer`,
      { retryable: false },
    );
  }
  return parsed;
}

function optionalTemperature(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new CharacterModelError(
      "provider_unavailable",
      "BEDROCK_CHARACTER_TEMPERATURE must be a number from 0 through 1",
      { retryable: false },
    );
  }
  return parsed;
}

function isRetryableBedrockFailure(error: unknown): boolean {
  if (!isRecord(error)) return true;
  const name = typeof error.name === "string" ? error.name : "";
  return !["AccessDeniedException", "ValidationException", "ResourceNotFoundException"].includes(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
