import { describe, expect, it } from "vitest";
import type { CharacterTurnInput } from "@dead-reckoning/domain";
import {
  SEED_MATE_IDS,
  createCharacterTurnInput,
  createFactualObservation,
  createSeededMates,
  environmentId,
  interpretationId,
  observationId,
  organizationId,
  providerId,
} from "@dead-reckoning/domain";
import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
  BedrockCharacterModel,
  createBedrockCharacterModelFromEnvironment,
  type BedrockRuntimeTransport,
} from "./bedrock-character-model.js";
import {
  CharacterModelError,
  DeterministicCharacterModel,
  interpretSeededMatesSeparately,
  validateInterpretationOutput,
  type CharacterModel,
} from "./character-model.js";

const ORGANIZATION_ID = organizationId("b6fd59ca-0fe4-45e8-a618-155abea3c6d5");
const ENVIRONMENT_ID = environmentId("39f0063f-f39d-4476-b398-c480c1d57b6a");
const PROVIDER_ID = providerId("21ec5ef1-f00d-4dad-b45d-acf5a740214d");
const OBSERVATION_ID = observationId("12544f1d-8df2-49ef-a4cc-9f33fd021290");
const INTERPRETATION_ID = interpretationId("98be5980-a4ba-4493-b419-7d1469b0a13e");

function characterInputs(): Readonly<{ moulder: CharacterTurnInput; scullery: CharacterTurnInput }> {
  const [moulder, scullery] = createSeededMates(ORGANIZATION_ID);
  const observation = createFactualObservation({
    schemaVersion: 1,
    id: OBSERVATION_ID,
    organizationId: ORGANIZATION_ID,
    environmentId: ENVIRONMENT_ID,
    provider: {
      id: PROVIDER_ID,
      kind: "installed_device",
      displayAlias: "Workshop camera",
    },
    sourceIdentity: "camera.frame",
    sourceTime: { status: "available", sourceTime: "2026-10-31T09:00:00.000Z" },
    receivedAt: "2026-10-31T09:00:01.000Z",
    observationType: "frame_change",
    summary: "A bright object appeared near the west wall.",
    facts: [{ name: "changedPixels", value: 418 }],
  });
  return {
    moulder: createCharacterTurnInput(moulder, [observation]),
    scullery: createCharacterTurnInput(scullery, [observation]),
  };
}

function validOutput(mateId: string = SEED_MATE_IDS.moulder): unknown {
  return {
    schemaVersion: 1,
    id: INTERPRETATION_ID,
    mateId,
    observationIds: [OBSERVATION_ID],
    content: [
      {
        text: "The frame records a changed region.",
        label: "fact",
        citations: [{ kind: "factual_record", factualRecordId: OBSERVATION_ID }],
      },
      {
        text: "The change deserves a closer look.",
        label: "character_interpretation",
        citations: [{ kind: "factual_record", factualRecordId: OBSERVATION_ID }],
      },
    ],
  };
}

/** The provider-facing shape: no id or schema version, flat citations. */
function wireOutput(mateId: string = SEED_MATE_IDS.moulder): unknown {
  return {
    mateId,
    observationIds: [OBSERVATION_ID],
    content: [
      {
        text: "The frame records a changed region.",
        label: "fact",
        citations: [{ kind: "factual_record", recordId: OBSERVATION_ID }],
      },
      {
        text: "The change deserves a closer look.",
        label: "character_interpretation",
        citations: [{ kind: "factual_record", recordId: OBSERVATION_ID }],
      },
    ],
  };
}

function responseWith(output: unknown): unknown {
  return {
    output: {
      message: {
        content: [{ text: JSON.stringify(output) }],
      },
    },
  };
}

class RecordingModel implements CharacterModel {
  readonly calls: CharacterTurnInput[] = [];
  readonly #delegate = new DeterministicCharacterModel();

  async interpret(input: CharacterTurnInput): Promise<unknown> {
    this.calls.push(input);
    return this.#delegate.interpret(input);
  }
}

describe("portable CharacterModel orchestration", () => {
  it("makes separate, attributed calls for Moulder and Scullery", async () => {
    const inputs = characterInputs();
    const model = new RecordingModel();

    const result = await interpretSeededMatesSeparately(model, inputs);

    expect(model.calls.map((input) => input.mate.id)).toEqual([
      SEED_MATE_IDS.moulder,
      SEED_MATE_IDS.scullery,
    ]);
    expect(result.moulder.mateId).toBe(SEED_MATE_IDS.moulder);
    expect(result.scullery.mateId).toBe(SEED_MATE_IDS.scullery);
    expect(result.moulder.content[1]?.text).not.toBe(result.scullery.content[1]?.text);
  });

  it("produces stable deterministic local responses", async () => {
    const input = characterInputs().moulder;
    const model = new DeterministicCharacterModel();

    const first = await model.interpret(input);
    const second = await model.interpret(input);

    expect(first).toEqual(second);
    expect(first.content.map((claim) => claim.label)).toEqual(["fact", "character_interpretation"]);
    expect(first.content.every((claim) => claim.citations.length > 0)).toBe(true);
  });

  it("rejects wrong attribution, unknown citations, and extra output fields", () => {
    const input = characterInputs().moulder;

    expect(() => validateInterpretationOutput(validOutput(SEED_MATE_IDS.scullery), input)).toThrowError(
      expect.objectContaining({ code: "invalid_output" }),
    );
    expect(() => validateInterpretationOutput({
      ...(validOutput() as Record<string, unknown>),
      content: [{
        text: "An unsupported factual claim.",
        label: "fact",
        citations: [{
          kind: "factual_record",
          factualRecordId: "649261c4-a7f0-4922-8669-a5f515655914",
        }],
      }],
    }, input)).toThrowError(expect.objectContaining({ code: "invalid_output" }));
    expect(() => validateInterpretationOutput({
      ...(validOutput() as Record<string, unknown>),
      privateAddress: "192.0.2.1",
    }, input)).toThrowError(expect.objectContaining({ code: "invalid_output" }));
  });
});

describe("BedrockCharacterModel", () => {
  it("keeps model selection, structured request formatting, and response extraction in the adapter", async () => {
    const commands: ConverseCommand[] = [];
    const transport: BedrockRuntimeTransport = {
      send: async (command) => {
        commands.push(command);
        return responseWith(wireOutput());
      },
    };
    const model: CharacterModel = new BedrockCharacterModel(
      { region: "ap-northeast-1", modelId: "example.model-v1", timeoutMs: 1_000 },
      { client: transport },
    );

    const raw = await model.interpret(characterInputs().moulder);
    const validated = validateInterpretationOutput(raw, characterInputs().moulder);

    expect(validated.mateId).toBe(SEED_MATE_IDS.moulder);
    expect(validated.content[0]?.citations[0]).toEqual({
      kind: "factual_record",
      factualRecordId: OBSERVATION_ID,
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.input.modelId).toBe("example.model-v1");
    expect(commands[0]?.input.inferenceConfig).not.toHaveProperty("temperature");
    const schema = String(commands[0]?.input.outputConfig?.textFormat?.structure?.jsonSchema?.schema);
    for (const unsupported of ["minLength", "uniqueItems", "oneOf", "\"const\"", "\"format\""]) {
      expect(schema).not.toContain(unsupported);
    }
    expect(commands[0]?.input.outputConfig?.textFormat?.type).toBe("json_schema");
    const requestText = commands[0]?.input.messages?.[0]?.content?.[0]?.text;
    expect(requestText).toContain(SEED_MATE_IDS.moulder);
    expect(requestText).toContain(OBSERVATION_ID);
    expect(requestText).not.toContain("credential");
  });

  it("enforces a timeout even when a transport ignores the abort signal", async () => {
    const transport: BedrockRuntimeTransport = {
      send: async () => new Promise<never>(() => undefined),
    };
    const model = new BedrockCharacterModel(
      { region: "ap-northeast-1", modelId: "example.model-v1", timeoutMs: 5 },
      { client: transport },
    );

    await expect(model.interpret(characterInputs().moulder)).rejects.toMatchObject({
      name: "CharacterModelError",
      code: "timeout",
      retryable: true,
    });
  });

  it("translates malformed and provider failures into stable, redacted errors", async () => {
    const malformed = new BedrockCharacterModel(
      { region: "ap-northeast-1", modelId: "example.model-v1" },
      { client: { send: async () => ({ output: { message: { content: [{ text: "not-json" }] } } }) } },
    );
    const denied = new BedrockCharacterModel(
      { region: "ap-northeast-1", modelId: "example.model-v1" },
      {
        client: {
          send: async () => {
            throw Object.assign(new Error("secret provider detail"), { name: "AccessDeniedException" });
          },
        },
      },
    );

    await expect(malformed.interpret(characterInputs().moulder)).rejects.toMatchObject({
      code: "invalid_response",
      retryable: true,
    });
    const deniedError = await denied.interpret(characterInputs().moulder).catch((error: unknown) => error);
    expect(deniedError).toBeInstanceOf(CharacterModelError);
    expect(deniedError).toMatchObject({ code: "provider_unavailable", retryable: false });
    expect((deniedError as Error).message).not.toContain("secret provider detail");
  });

  it("sends a temperature only when one is configured", async () => {
    const commands: ConverseCommand[] = [];
    const model = createBedrockCharacterModelFromEnvironment(
      { AWS_REGION: "us-east-1", BEDROCK_MODEL_ID: "example.model-v1", BEDROCK_CHARACTER_TEMPERATURE: "0.7" },
      { client: { send: async (command) => { commands.push(command); return responseWith(wireOutput()); } } },
    );
    await model.interpret(characterInputs().moulder);
    expect(commands[0]?.input.inferenceConfig).toMatchObject({ temperature: 0.7 });
  });

  it("fails closed without configuration and performs no live Bedrock request", () => {
    expect(() => createBedrockCharacterModelFromEnvironment({}, {
      client: { send: async () => responseWith(wireOutput()) },
    })).toThrowError(expect.objectContaining({
      code: "provider_unavailable",
      retryable: false,
    }));
  });
});
