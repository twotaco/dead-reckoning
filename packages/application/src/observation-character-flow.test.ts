import { describe, expect, it } from "vitest";
import {
  SEED_MATE_IDS,
  createFactualObservation,
  createSeededMates,
  environmentId,
  interpretationId,
  observationId,
  organizationId,
  providerId,
  type CharacterTurnInput,
} from "@dead-reckoning/domain";
import {
  DeterministicCharacterModel,
  type CharacterModel,
} from "./character-model.js";
import {
  InMemoryObservationCharacterFlowRepository,
  ObservationCharacterFlow,
} from "./observation-character-flow.js";

const ORGANIZATION_ID = organizationId("70adca9e-1562-4f58-bc85-d810278f33c1");
const OTHER_ORGANIZATION_ID = organizationId("d5a71380-d405-4fdd-9d2f-37332f52a117");
const ENVIRONMENT_ID = environmentId("f6f357b8-490c-437a-83ea-f0fb88a421de");
const PROVIDER_ID = providerId("21ec5ef1-f00d-4dad-b45d-acf5a740214d");
const OBSERVATION_ID = observationId("12544f1d-8df2-49ef-a4cc-9f33fd021290");

function localObservation(organization = ORGANIZATION_ID) {
  return createFactualObservation({
    schemaVersion: 1,
    id: OBSERVATION_ID,
    organizationId: organization,
    environmentId: ENVIRONMENT_ID,
    provider: {
      id: PROVIDER_ID,
      kind: "installed_device",
      displayAlias: "Workshop camera",
    },
    sourceIdentity: "manual.local-observation",
    sourceTime: { status: "available", sourceTime: "2026-10-31T09:00:00.000Z" },
    receivedAt: "2026-10-31T09:00:01.000Z",
    observationType: "frame_change",
    summary: "A bright object appeared near the west wall.",
    facts: [{ name: "changedPixels", value: 418 }],
  });
}

class RecordingCharacterModel implements CharacterModel {
  readonly calls: CharacterTurnInput[] = [];
  readonly #delegate = new DeterministicCharacterModel();

  async interpret(input: CharacterTurnInput): Promise<unknown> {
    this.calls.push(input);
    return this.#delegate.interpret(input);
  }
}

describe("ObservationCharacterFlow", () => {
  it("persists one factual Observation, separate Mate responses, and a grounded belief update", async () => {
    const seededMates = createSeededMates(ORGANIZATION_ID);
    const moulderBelief = seededMates[0].continuity.beliefs[0];
    if (moulderBelief === undefined) throw new Error("Seeded Moulder belief is missing");
    const repository = new InMemoryObservationCharacterFlowRepository(seededMates);
    const model = new RecordingCharacterModel();
    const flow = new ObservationCharacterFlow(repository, model);

    const result = await flow.run({
      organizationId: ORGANIZATION_ID,
      observation: localObservation(),
      beliefUpdate: {
        mateId: SEED_MATE_IDS.moulder,
        beliefId: moulderBelief.id,
        disposition: "suspected",
        reason: "The attributed frame change relates to Moulder's concern, but does not establish a cause.",
      },
    });

    expect(model.calls.map((call) => call.mate.id)).toEqual([
      SEED_MATE_IDS.moulder,
      SEED_MATE_IDS.scullery,
    ]);
    expect(model.calls.every((call) => call.observations[0]?.id === OBSERVATION_ID)).toBe(true);
    expect(result.record.interpretations.map((item) => item.mateId)).toEqual([
      SEED_MATE_IDS.moulder,
      SEED_MATE_IDS.scullery,
    ]);
    expect(result.record.interpretations.flatMap((item) => item.content.map((claim) => claim.label)))
      .toContain("character_interpretation");
    expect(result.record.continuityDecisions).toEqual([
      expect.objectContaining({
        kind: "belief_updated",
        mateId: SEED_MATE_IDS.moulder,
        beliefId: moulderBelief.id,
        previousDisposition: "unresolved",
        disposition: "suspected",
        factualRecordIds: [OBSERVATION_ID],
      }),
      expect.objectContaining({
        kind: "unchanged",
        mateId: SEED_MATE_IDS.scullery,
        factualRecordIds: [OBSERVATION_ID],
      }),
    ]);
    expect(result.mates[0].continuity.beliefs[0]).toMatchObject({
      disposition: "suspected",
      citations: [{ kind: "factual_record", factualRecordId: OBSERVATION_ID }],
    });
    expect(result.mates[0].version).toBe(2);
    expect(result.mates[1]).toEqual(seededMates[1]);

    const persisted = repository.getPersistedTurn(OBSERVATION_ID);
    expect(persisted).toEqual(result.record);
    expect(persisted?.observation.summary).toBe("A bright object appeared near the west wall.");
  });

  it("persists explicit unchanged continuity when no grounded update is supplied", async () => {
    const seededMates = createSeededMates(ORGANIZATION_ID);
    const repository = new InMemoryObservationCharacterFlowRepository(seededMates);
    const flow = new ObservationCharacterFlow(repository, new DeterministicCharacterModel());

    const result = await flow.run({
      organizationId: ORGANIZATION_ID,
      observation: localObservation(),
    });

    expect(result.record.continuityDecisions.map((decision) => decision.kind)).toEqual([
      "unchanged",
      "unchanged",
    ]);
    expect(result.record.continuityDecisions.every((decision) =>
      decision.reason.includes("uncertainty is preserved"))).toBe(true);
    expect(result.mates).toEqual(seededMates);
    expect(result.record.mateVersions).toEqual({ moulder: 1, scullery: 1 });
  });

  it("rejects cross-Organization Observations before invoking either character", async () => {
    const model = new RecordingCharacterModel();
    const repository = new InMemoryObservationCharacterFlowRepository(
      createSeededMates(ORGANIZATION_ID),
    );
    const flow = new ObservationCharacterFlow(repository, model);

    await expect(flow.run({
      organizationId: ORGANIZATION_ID,
      observation: localObservation(OTHER_ORGANIZATION_ID),
    })).rejects.toThrow("Observation organization does not match");

    expect(model.calls).toHaveLength(0);
    expect(repository.getPersistedTurn(OBSERVATION_ID)).toBeUndefined();
  });

  it("rejects an unsupported continuity target without persisting partial model output", async () => {
    const seededMates = createSeededMates(ORGANIZATION_ID);
    const repository = new InMemoryObservationCharacterFlowRepository(seededMates);
    const flow = new ObservationCharacterFlow(repository, new DeterministicCharacterModel());

    await expect(flow.run({
      organizationId: ORGANIZATION_ID,
      observation: localObservation(),
      beliefUpdate: {
        mateId: SEED_MATE_IDS.scullery,
        beliefId: seededMates[0].continuity.beliefs[0]!.id,
        disposition: "rejected",
        reason: "This targets another Mate's belief and must be rejected.",
      },
    })).rejects.toThrow("unknown belief for the Mate");

    expect(repository.getPersistedTurn(OBSERVATION_ID)).toBeUndefined();
    expect(await repository.loadSeededMates(ORGANIZATION_ID)).toEqual(seededMates);
  });

  it("persists nothing when either model response fails deterministic validation", async () => {
    const seededMates = createSeededMates(ORGANIZATION_ID);
    const repository = new InMemoryObservationCharacterFlowRepository(seededMates);
    const invalidModel: CharacterModel = {
      interpret: async (input) => ({
        schemaVersion: 1,
        id: interpretationId("98be5980-a4ba-4493-b419-7d1469b0a13e"),
        mateId: input.mate.id,
        observationIds: [OBSERVATION_ID],
        content: [{
          text: "An uncited claim must not persist.",
          label: "character_interpretation",
          citations: [],
        }],
      }),
    };
    const flow = new ObservationCharacterFlow(repository, invalidModel);

    await expect(flow.run({
      organizationId: ORGANIZATION_ID,
      observation: localObservation(),
    })).rejects.toMatchObject({ code: "invalid_output" });

    expect(repository.getPersistedTurn(OBSERVATION_ID)).toBeUndefined();
    expect(await repository.loadSeededMates(ORGANIZATION_ID)).toEqual(seededMates);
  });
});
