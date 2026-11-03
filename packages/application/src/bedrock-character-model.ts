import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandInput,
} from "@aws-sdk/client-bedrock-runtime";
import { assertModelFacingShapeIsSafe, type CharacterTurnInput } from "@dead-reckoning/domain";
import { CharacterModelError, type CharacterModel } from "./character-model.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_TOKENS = 1_200;
const MAX_TIMEOUT_MS = 120_000;

const INTERPRETATION_OUTPUT_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    schemaVersion: { const: 1 },
    id: { type: "string", format: "uuid" },
    mateId: { type: "string", format: "uuid" },
    observationIds: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", format: "uuid" },
    },
    content: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          text: { type: "string", minLength: 1 },
          label: { enum: ["fact", "character_interpretation", "speculation"] },
          citations: {
            type: "array",
            minItems: 1,
            items: {
              oneOf: [
                {
                  type: "object",
                  properties: {
                    kind: { const: "factual_record" },
                    factualRecordId: { type: "string", format: "uuid" },
                  },
                  required: ["kind", "factualRecordId"],
                  additionalProperties: false,
                },
                {
                  type: "object",
                  properties: {
                    kind: { const: "memory" },
                    memoryId: { type: "string", format: "uuid" },
                  },
                  required: ["kind", "memoryId"],
                  additionalProperties: false,
                },
              ],
            },
          },
        },
        required: ["text", "label", "citations"],
        additionalProperties: false,
      },
    },
  },
  required: ["schemaVersion", "id", "mateId", "observationIds", "content"],
  additionalProperties: false,
});

export type BedrockCharacterModelConfig = Readonly<{
  region: string;
  modelId: string;
  timeoutMs?: number;
  maxTokens?: number;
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

  constructor(config: BedrockCharacterModelConfig, dependencies: BedrockCharacterModelDependencies = {}) {
    this.#modelId = requiredConfiguration(config.modelId, "Bedrock model ID");
    const region = requiredConfiguration(config.region, "AWS region");
    this.#timeoutMs = boundedInteger(config.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1, MAX_TIMEOUT_MS, "Bedrock timeout");
    this.#maxTokens = boundedInteger(config.maxTokens ?? DEFAULT_MAX_TOKENS, 1, 8_192, "Bedrock max tokens");
    this.#client = dependencies.client ?? new BedrockRuntimeClient({ region });
  }

  async interpret(input: CharacterTurnInput): Promise<unknown> {
    assertModelFacingShapeIsSafe(input);
    const command = new ConverseCommand(buildInterpretationRequest(this.#modelId, this.#maxTokens, input));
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
        return JSON.parse(text) as unknown;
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
  return new BedrockCharacterModel(
    {
      region: environment.AWS_REGION ?? "",
      modelId: environment.BEDROCK_MODEL_ID ?? "",
      ...(timeout === undefined ? {} : { timeoutMs: timeout }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    },
    dependencies,
  );
}

function buildInterpretationRequest(
  modelId: string,
  maxTokens: number,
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
    inferenceConfig: {
      maxTokens,
      temperature: 0,
    },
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

function isRetryableBedrockFailure(error: unknown): boolean {
  if (!isRecord(error)) return true;
  const name = typeof error.name === "string" ? error.name : "";
  return !["AccessDeniedException", "ValidationException", "ResourceNotFoundException"].includes(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
