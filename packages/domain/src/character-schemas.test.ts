import { describe, expect, it } from "vitest";
import {
  SEED_MATE_IDS,
  SEEDED_CHARACTER_PROFILES,
  actionId,
  assertDistinctEntityIds,
  assertModelFacingShapeIsSafe,
  createCharacterTurnInput,
  createFactualObservation,
  createSeededMates,
  environmentId,
  factualRecordId,
  interpretationId,
  mateId,
  memoryId,
  observationId,
  organizationId,
  providerId,
  validateCharacterInterpretation,
  type CharacterInterpretation,
  type FactualObservation,
  type Mate,
} from "./character-schemas.js";

const ORGANIZATION_ID = organizationId("b6fd59ca-0fe4-45e8-a618-155abea3c6d5");
const ENVIRONMENT_ID = environmentId("39f0063f-f39d-4476-b398-c480c1d57b6a");
const PROVIDER_ID = providerId("21ec5ef1-f00d-4dad-b45d-acf5a740214d");
const OBSERVATION_ID = observationId("12544f1d-8df2-49ef-a4cc-9f33fd021290");

function observation(overrides: Partial<FactualObservation> = {}): FactualObservation {
  return {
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
    ...overrides,
  };
}

describe("seeded character schemas", () => {
  it("uses stable, separate Mate identities and recognizable compact profiles", () => {
    const first = createSeededMates(ORGANIZATION_ID);
    const second = createSeededMates(ORGANIZATION_ID);

    expect(first.map((mate) => mate.id)).toEqual([SEED_MATE_IDS.moulder, SEED_MATE_IDS.scullery]);
    expect(second.map((mate) => mate.id)).toEqual(first.map((mate) => mate.id));
    expect(SEED_MATE_IDS.moulder).not.toBe(SEED_MATE_IDS.scullery);
    expect(SEEDED_CHARACTER_PROFILES.moulder.personalityTraits).toContain("imaginative");
    expect(SEEDED_CHARACTER_PROFILES.scullery.personalityTraits).toContain("forensic");

    const [moulder, scullery] = first;
    expect(moulder.profile.mateId).toBe(moulder.id);
    expect(scullery.profile.mateId).toBe(scullery.id);
    expect(moulder.continuity).toMatchObject({ beliefs: expect.any(Array), goals: expect.any(Array), memories: [] });
    expect(moulder.continuity.relationships[0]?.otherMateId).toBe(scullery.id);
    expect(scullery.continuity.relationships[0]?.otherMateId).toBe(moulder.id);
  });

  it("rejects malformed stable identifiers", () => {
    expect(() => mateId("moulder")).toThrow("MateId must be a UUID");
  });
});

describe("factual Observation schema", () => {
  it("preserves factual provenance while keeping Provider and Observation identities separate", () => {
    const result = createFactualObservation(observation());

    expect(result.id).toBe(OBSERVATION_ID);
    expect(result.provider.id).toBe(PROVIDER_ID);
    expect(result.id).not.toBe(result.provider.id);
    expect(result.sourceTime).toEqual({ status: "available", sourceTime: "2026-10-31T09:00:00.000Z" });
    expect(result.facts).toEqual([{ name: "changedPixels", value: 418 }]);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("represents unavailable source time without substituting receive time", () => {
    const result = createFactualObservation(observation({ sourceTime: { status: "unavailable" } }));

    expect(result.sourceTime).toEqual({ status: "unavailable" });
    expect(result.receivedAt).toBe("2026-10-31T09:00:01.000Z");
  });

  it("rejects empty facts, invalid timestamps, and conflated entity identities", () => {
    expect(() => createFactualObservation(observation({ facts: [] }))).toThrow("at least one fact");
    expect(() => createFactualObservation(observation({ receivedAt: "yesterday" }))).toThrow("UTC ISO-8601");
    expect(() =>
      assertDistinctEntityIds({
        observationId: OBSERVATION_ID,
        actionId: actionId(OBSERVATION_ID),
      }),
    ).toThrow("must be distinct");
  });
});

describe("character interpretation schema", () => {
  const validInterpretation = (): CharacterInterpretation => ({
    schemaVersion: 1,
    id: interpretationId("98be5980-a4ba-4493-b419-7d1469b0a13e"),
    mateId: SEED_MATE_IDS.moulder,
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
      {
        text: "It may be an intruder's signal.",
        label: "speculation",
        citations: [{ kind: "factual_record", factualRecordId: OBSERVATION_ID }],
      },
    ],
  });

  const context = {
    participatingMateIds: new Set([SEED_MATE_IDS.moulder, SEED_MATE_IDS.scullery]),
    factualRecordIds: new Set([factualRecordId(OBSERVATION_ID)]),
    memoryIds: new Set([memoryId("f7e7cf1f-76d4-4f20-a146-c4057d517859")]),
  };

  it("accepts separately attributed and explicitly labeled content with known citations", () => {
    const result = validateCharacterInterpretation(validInterpretation(), context);

    expect(result.mateId).toBe(SEED_MATE_IDS.moulder);
    expect(result.content.map((claim) => claim.label)).toEqual([
      "fact",
      "character_interpretation",
      "speculation",
    ]);
  });

  it("rejects an unknown Mate, unknown citation, or ungrounded factual claim", () => {
    expect(() =>
      validateCharacterInterpretation(
        { ...validInterpretation(), mateId: mateId("6c2fbdcf-793e-4c02-a074-78f452ef8846") },
        context,
      ),
    ).toThrow("unknown or non-participating Mate");

    const unknownCitation = factualRecordId("649261c4-a7f0-4922-8669-a5f515655914");
    expect(() =>
      validateCharacterInterpretation(
        {
          ...validInterpretation(),
          content: [{ text: "Unknown fact", label: "fact", citations: [{ kind: "factual_record", factualRecordId: unknownCitation }] }],
        },
        context,
      ),
    ).toThrow("unknown factual record");

    expect(() =>
      validateCharacterInterpretation(
        {
          ...validInterpretation(),
          content: [{
            text: "A remembered claim",
            label: "fact",
            citations: [{ kind: "memory", memoryId: memoryId("f7e7cf1f-76d4-4f20-a146-c4057d517859") }],
          }],
        },
        context,
      ),
    ).toThrow("must cite a factual record");
  });
});

describe("model-facing character input", () => {
  it("projects only safe fields and excludes private Provider and character configuration", () => {
    const [seededMoulder] = createSeededMates(ORGANIZATION_ID);
    const mateWithPrivateExtras = {
      ...seededMoulder,
      gatewayToken: "mate-secret-canary",
      profile: { ...seededMoulder.profile, credentials: "profile-secret-canary" },
    } as Mate;
    const observationWithPrivateExtras = {
      ...observation(),
      privateAddress: "192.168.1.77",
      provider: { ...observation().provider, password: "provider-secret-canary" },
      facts: [{ ...observation().facts[0], objectKey: "private/object/key" }],
    } as unknown as FactualObservation;

    const input = createCharacterTurnInput(mateWithPrivateExtras, [observationWithPrivateExtras]);
    const serialized = JSON.stringify(input);

    expect(serialized).not.toContain("mate-secret-canary");
    expect(serialized).not.toContain("profile-secret-canary");
    expect(serialized).not.toContain("provider-secret-canary");
    expect(serialized).not.toContain("192.168.1.77");
    expect(serialized).not.toContain("private/object/key");
    expect(input.mate.id).toBe(SEED_MATE_IDS.moulder);
    expect(input.observations[0]?.id).toBe(OBSERVATION_ID);
    expect(input.observations[0]?.provider.id).toBe(PROVIDER_ID);
  });

  it("fails closed when a private-only field appears in any model-facing shape", () => {
    expect(() => assertModelFacingShapeIsSafe({ nested: { presignedUrl: "https://private.example" } })).toThrow(
      "private field",
    );
  });

  it("rejects a cross-Organization Observation", () => {
    const [moulder] = createSeededMates(ORGANIZATION_ID);
    const foreignOrganizationId = organizationId("a24df987-c5aa-4d0f-9613-b132980ba4a5");

    expect(() => createCharacterTurnInput(moulder, [observation({ organizationId: foreignOrganizationId })])).toThrow(
      "cross-Organization",
    );
  });
});
