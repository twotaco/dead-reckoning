import {
  SEED_MATE_IDS,
  assertModelFacingShapeIsSafe,
  createCharacterTurnInput,
  createFactualObservation,
  factualRecordId,
  memoryId,
  type Belief,
  type BeliefDisposition,
  type BeliefId,
  type CharacterInterpretation,
  type CreateFactualObservationInput,
  type FactualObservation,
  type Mate,
  type MateId,
  type ObservationId,
  type OrganizationId,
} from "@dead-reckoning/domain";
import {
  interpretSeededMatesSeparately,
  type CharacterModel,
} from "./character-model.js";

export type GroundedBeliefUpdateRequest = Readonly<{
  mateId: MateId;
  beliefId: BeliefId;
  disposition: BeliefDisposition;
  reason: string;
}>;

export type ObservationCharacterFlowRequest = Readonly<{
  organizationId: OrganizationId;
  observation: CreateFactualObservationInput;
  beliefUpdate?: GroundedBeliefUpdateRequest;
}>;

export type BeliefUpdatedDecision = Readonly<{
  kind: "belief_updated";
  mateId: MateId;
  beliefId: BeliefId;
  previousDisposition: BeliefDisposition;
  disposition: BeliefDisposition;
  reason: string;
  factualRecordIds: readonly [ReturnType<typeof factualRecordId>];
}>;

export type UnchangedContinuityDecision = Readonly<{
  kind: "unchanged";
  mateId: MateId;
  reason: string;
  factualRecordIds: readonly [ReturnType<typeof factualRecordId>];
}>;

export type GroundedContinuityDecision =
  | BeliefUpdatedDecision
  | UnchangedContinuityDecision;

export type PersistedObservationCharacterTurn = Readonly<{
  schemaVersion: 1;
  observation: FactualObservation;
  interpretations: readonly [CharacterInterpretation, CharacterInterpretation];
  continuityDecisions: readonly [GroundedContinuityDecision, GroundedContinuityDecision];
  mateVersions: Readonly<{
    moulder: number;
    scullery: number;
  }>;
}>;

export interface ObservationCharacterFlowRepository {
  loadSeededMates(
    organizationId: OrganizationId,
  ): Promise<readonly [Mate, Mate]>;

  persistTurn(
    expectedMateVersions: Readonly<{ moulder: number; scullery: number }>,
    record: PersistedObservationCharacterTurn,
    mates: readonly [Mate, Mate],
  ): Promise<void>;
}

export type ObservationCharacterFlowResult = Readonly<{
  record: PersistedObservationCharacterTurn;
  mates: readonly [Mate, Mate];
}>;

/**
 * Runs the small local character experience as one application operation.
 * Model calls happen before the repository receives any state, so invalid or
 * failed output cannot leave a partially persisted turn.
 */
export class ObservationCharacterFlow {
  constructor(
    private readonly repository: ObservationCharacterFlowRepository,
    private readonly model: CharacterModel,
  ) {}

  async run(request: ObservationCharacterFlowRequest): Promise<ObservationCharacterFlowResult> {
    const observation = createFactualObservation(request.observation);
    if (observation.organizationId !== request.organizationId) {
      throw new Error("Observation organization does not match the requested character flow");
    }
    assertModelFacingShapeIsSafe(observation);

    const loadedMates = await this.repository.loadSeededMates(request.organizationId);
    const [moulder, scullery] = validateSeededMates(loadedMates, request.organizationId);
    const expectedMateVersions = Object.freeze({
      moulder: moulder.version,
      scullery: scullery.version,
    });

    const interpretations = await interpretSeededMatesSeparately(this.model, {
      moulder: createCharacterTurnInput(
        moulder,
        [observation],
        new Set(moulder.continuity.memories.map((memory) => memoryId(memory.id))),
      ),
      scullery: createCharacterTurnInput(
        scullery,
        [observation],
        new Set(scullery.continuity.memories.map((memory) => memoryId(memory.id))),
      ),
    });

    const { decisions, mates } = applyGroundedContinuityDecision(
      [moulder, scullery],
      observation,
      request.beliefUpdate,
    );

    const record = freezeDeep<PersistedObservationCharacterTurn>({
      schemaVersion: 1,
      observation,
      interpretations: [interpretations.moulder, interpretations.scullery],
      continuityDecisions: decisions,
      mateVersions: {
        moulder: mates[0].version,
        scullery: mates[1].version,
      },
    });

    await this.repository.persistTurn(expectedMateVersions, record, mates);
    return freezeDeep({ record, mates });
  }
}

export function applyGroundedContinuityDecision(
  mates: readonly [Mate, Mate],
  observation: FactualObservation,
  requestedUpdate?: GroundedBeliefUpdateRequest,
): Readonly<{
  decisions: readonly [GroundedContinuityDecision, GroundedContinuityDecision];
  mates: readonly [Mate, Mate];
}> {
  const parsedUpdate = requestedUpdate === undefined
    ? undefined
    : validateBeliefUpdateRequest(requestedUpdate);
  const factualRecordIds = [factualRecordId(observation.id)] as const;

  let updateApplied = false;
  const nextMates = mates.map((mate): Mate => {
    if (parsedUpdate === undefined || mate.id !== parsedUpdate.mateId) return mate;
    if (mate.organizationId !== observation.organizationId) {
      throw new Error("A continuity update cannot be grounded by a cross-Organization Observation");
    }

    const beliefIndex = mate.continuity.beliefs.findIndex(
      (belief) => belief.id === parsedUpdate.beliefId,
    );
    if (beliefIndex < 0) {
      throw new Error("Grounded continuity update identifies an unknown belief for the Mate");
    }
    const priorBelief = mate.continuity.beliefs[beliefIndex];
    if (priorBelief === undefined) throw new Error("Grounded belief is unavailable");
    if (priorBelief.disposition === parsedUpdate.disposition) {
      throw new Error("A belief update must change the prior disposition");
    }

    const updatedBelief: Belief = {
      ...priorBelief,
      disposition: parsedUpdate.disposition,
      reason: parsedUpdate.reason,
      citations: [{ kind: "factual_record", factualRecordId: factualRecordIds[0] }],
    };
    const beliefs = mate.continuity.beliefs.map((belief, index) =>
      index === beliefIndex ? updatedBelief : belief,
    );
    updateApplied = true;
    return freezeDeep({
      ...mate,
      continuity: { ...mate.continuity, beliefs },
      version: mate.version + 1,
    });
  }) as [Mate, Mate];

  if (parsedUpdate !== undefined && !updateApplied) {
    throw new Error("Grounded continuity update identifies an unknown seeded Mate");
  }

  const decisions = mates.map((mate): GroundedContinuityDecision => {
    if (parsedUpdate !== undefined && mate.id === parsedUpdate.mateId) {
      const belief = mate.continuity.beliefs.find((item) => item.id === parsedUpdate.beliefId);
      if (belief === undefined) throw new Error("Grounded belief is unavailable");
      return {
        kind: "belief_updated",
        mateId: mate.id,
        beliefId: belief.id,
        previousDisposition: belief.disposition,
        disposition: parsedUpdate.disposition,
        reason: parsedUpdate.reason,
        factualRecordIds,
      };
    }
    return {
      kind: "unchanged",
      mateId: mate.id,
      reason: "The single Observation does not justify a belief, goal, or relationship change; uncertainty is preserved.",
      factualRecordIds,
    };
  }) as [GroundedContinuityDecision, GroundedContinuityDecision];

  return freezeDeep({ decisions, mates: nextMates });
}

/** A deterministic local repository used by the fixed/manual development flow. */
export class InMemoryObservationCharacterFlowRepository
implements ObservationCharacterFlowRepository {
  readonly #mates = new Map<MateId, Mate>();
  readonly #turns = new Map<ObservationId, PersistedObservationCharacterTurn>();

  constructor(initialMates: readonly Mate[]) {
    for (const mate of initialMates) this.#mates.set(mate.id, cloneFrozen(mate));
  }

  async loadSeededMates(organizationId: OrganizationId): Promise<readonly [Mate, Mate]> {
    const moulder = this.#mates.get(SEED_MATE_IDS.moulder);
    const scullery = this.#mates.get(SEED_MATE_IDS.scullery);
    if (
      moulder === undefined
      || scullery === undefined
      || moulder.organizationId !== organizationId
      || scullery.organizationId !== organizationId
    ) {
      throw new Error("Seeded Moulder and Scullery are unavailable for the Organization");
    }
    return freezeDeep([cloneFrozen(moulder), cloneFrozen(scullery)]);
  }

  async persistTurn(
    expectedMateVersions: Readonly<{ moulder: number; scullery: number }>,
    record: PersistedObservationCharacterTurn,
    mates: readonly [Mate, Mate],
  ): Promise<void> {
    const currentMoulder = this.#mates.get(SEED_MATE_IDS.moulder);
    const currentScullery = this.#mates.get(SEED_MATE_IDS.scullery);
    if (
      currentMoulder?.version !== expectedMateVersions.moulder
      || currentScullery?.version !== expectedMateVersions.scullery
    ) {
      throw new Error("Seeded Mate continuity changed before the character turn could persist");
    }
    if (this.#turns.has(record.observation.id)) {
      throw new Error("The Observation already has a persisted character turn");
    }
    validatePersistedTurn(record, mates);

    const stagedMates = mates.map(cloneFrozen) as [Mate, Mate];
    const stagedRecord = cloneFrozen(record);
    this.#mates.set(stagedMates[0].id, stagedMates[0]);
    this.#mates.set(stagedMates[1].id, stagedMates[1]);
    this.#turns.set(stagedRecord.observation.id, stagedRecord);
  }

  getPersistedTurn(observationId: ObservationId): PersistedObservationCharacterTurn | undefined {
    const turn = this.#turns.get(observationId);
    return turn === undefined ? undefined : cloneFrozen(turn);
  }
}

function validateSeededMates(
  mates: readonly [Mate, Mate],
  organizationId: OrganizationId,
): readonly [Mate, Mate] {
  const [moulder, scullery] = mates;
  if (moulder.id !== SEED_MATE_IDS.moulder || scullery.id !== SEED_MATE_IDS.scullery) {
    throw new Error("Repository did not return Moulder and Scullery in the seeded order");
  }
  if (moulder.organizationId !== organizationId || scullery.organizationId !== organizationId) {
    throw new Error("Repository returned a seeded Mate from another Organization");
  }
  return mates;
}

function validateBeliefUpdateRequest(value: GroundedBeliefUpdateRequest): GroundedBeliefUpdateRequest {
  if (!isRecord(value)) throw new Error("Belief update must be an object");
  const expectedKeys = new Set(["mateId", "beliefId", "disposition", "reason"]);
  for (const key of Object.keys(value)) {
    if (!expectedKeys.has(key)) throw new Error(`Belief update contains unexpected field: ${key}`);
  }
  for (const key of expectedKeys) {
    if (!(key in value)) throw new Error(`Belief update is missing field: ${key}`);
  }
  const dispositions: readonly BeliefDisposition[] = [
    "suspected",
    "supported",
    "disputed",
    "rejected",
    "unresolved",
  ];
  if (!dispositions.includes(value.disposition)) {
    throw new Error("Belief update disposition is invalid");
  }
  if (typeof value.reason !== "string" || value.reason.trim().length === 0) {
    throw new Error("Belief update reason must not be blank");
  }
  return freezeDeep({ ...value, reason: value.reason.trim() });
}

function validatePersistedTurn(
  record: PersistedObservationCharacterTurn,
  mates: readonly [Mate, Mate],
): void {
  if (record.interpretations[0].mateId !== SEED_MATE_IDS.moulder) {
    throw new Error("Persisted Moulder interpretation has invalid attribution");
  }
  if (record.interpretations[1].mateId !== SEED_MATE_IDS.scullery) {
    throw new Error("Persisted Scullery interpretation has invalid attribution");
  }
  for (const interpretation of record.interpretations) {
    if (
      interpretation.observationIds.length !== 1
      || interpretation.observationIds[0] !== record.observation.id
    ) {
      throw new Error("Persisted interpretation does not identify the flow Observation");
    }
  }
  if (
    record.continuityDecisions[0].mateId !== SEED_MATE_IDS.moulder
    || record.continuityDecisions[1].mateId !== SEED_MATE_IDS.scullery
  ) {
    throw new Error("Persisted continuity decisions must be separately attributed to both seeded Mates");
  }
  if (
    mates[0].version !== record.mateVersions.moulder
    || mates[1].version !== record.mateVersions.scullery
  ) {
    throw new Error("Persisted Mate versions do not match the continuity aggregate");
  }
  assertModelFacingShapeIsSafe(record);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneFrozen<T>(value: T): T {
  return freezeDeep(structuredClone(value));
}

function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}
