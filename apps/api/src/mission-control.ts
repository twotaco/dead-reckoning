import { randomUUID } from "node:crypto";

import {
  DeterministicCharacterModel,
  InMemoryObservationCharacterFlowRepository,
  isRetired,
  ObservationCharacterFlow,
  type CharacterModel,
  type GroundedContinuityDecision,
  type ObservationCharacterFlowRepository,
  type ObservationCharacterFlowResult,
  type PersistedObservationCharacterTurn,
} from "@dead-reckoning/application";
import {
  createSeededMates,
  environmentId,
  observationId,
  organizationId,
  providerId,
  type ContentLabel,
  type FactField,
  type FactualObservation,
  type EnvironmentId,
  type JsonPrimitive,
  type Mate,
  type OrganizationId,
} from "@dead-reckoning/domain";
import type { ObservationRecord } from "@dead-reckoning/postgres";

export type MissionControlScope = Readonly<{
  organizationId: OrganizationId;
  environmentId: EnvironmentId;
}>;

export const LOCAL_MISSION_CONTROL_SCOPE: MissionControlScope = Object.freeze({
  organizationId: organizationId("70adca9e-1562-4f58-bc85-d810278f33c1"),
  environmentId: environmentId("f6f357b8-490c-437a-83ea-f0fb88a421de"),
});

const LOCAL_FIXTURE_PROVIDER_ID = providerId("21ec5ef1-f00d-4dad-b45d-acf5a740214d");

/** True for an Observation typed into Mission Control rather than captured by a device. */
export function isManualObservation(observation: Readonly<{ provider: Readonly<{ id: string }>; sourceIdentity: string }>): boolean {
  return observation.provider.id === LOCAL_FIXTURE_PROVIDER_ID
    && observation.sourceIdentity === "manual.local-fixture";
}

export type LiveObservationStatus = Readonly<{
  status: "available" | "unavailable" | "unverified";
  label: "GENUINE PHYSICAL OBSERVATION" | "LIVE OBSERVATION UNAVAILABLE" | "LIVE OBSERVATION UNVERIFIED";
  reason: string;
  selectedCapability: Readonly<{
    installedDeviceId: string;
    capability: string;
    probe: string;
  }> | null;
}>;

export type DevelopmentObservationStatus = Readonly<{
  enabled: boolean;
  label: "DETERMINISTIC FAKE INPUT";
  countsAsGenuinePhysicalObservation: false;
}>;

export interface SelectedObservationSource {
  observe(signal?: AbortSignal): Promise<Readonly<{
    status: LiveObservationStatus["status"];
    reason: string;
    selectedCapability: LiveObservationStatus["selectedCapability"];
    fakeFallback: DevelopmentObservationStatus;
  }>>;
}

export type MissionControlContentLabel = "FACT" | "CHARACTER INTERPRETATION" | "SPECULATION";

export type MissionControlView = Readonly<{
  status: "ready" | "unavailable";
  authentication: "authenticated" | "local_fixture";
  message?: string;
  observationSources: Readonly<{
    live: LiveObservationStatus;
    development: DevelopmentObservationStatus;
  }>;
  mates: readonly MissionControlMate[];
  observation?: Readonly<{
    id: string;
    label: "FACT";
    inputKind: "genuine_physical" | "deterministic_fixture";
    inputLabel: "GENUINE PHYSICAL OBSERVATION" | "DETERMINISTIC FAKE INPUT";
    countsAsGenuinePhysicalObservation: boolean;
    summary: string;
    observationType: string;
    facts: readonly FactField[];
    source: Readonly<{
      providerId: string;
      providerKind: "installed_device" | "external_source";
      providerAlias: string;
      sourceIdentity: string;
      sourceTimeStatus: "available" | "unavailable";
      sourceTime?: string;
      receivedAt: string;
    }>;
  }>;
  responses: readonly Readonly<{
    mateId: string;
    mateName: string;
    content: readonly Readonly<{
      text: string;
      label: MissionControlContentLabel;
      citations: readonly string[];
    }>[];
  }>[];
  continuityDecisions: readonly Readonly<{
    mateId: string;
    mateName: string;
    kind: GroundedContinuityDecision["kind"];
    reason: string;
  }>[];
}>;

export type MissionControlMate = Readonly<{
  id: string;
  name: string;
  identitySummary: string;
  personalityTraits: readonly string[];
  recurringConcerns: readonly string[];
  embodiment: Readonly<{
    label: string;
    status: "available" | "unavailable" | "unverified";
    reason: string;
  }>;
  continuity: Readonly<{
    beliefs: readonly Readonly<{ summary: string; disposition: string; reason: string }>[];
    goals: readonly Readonly<{ summary: string; status: string; reason: string }>[];
    relationships: readonly Readonly<{ summary: string; reason: string }>[];
    memories: readonly Readonly<{ title: string; createdAt: string }>[];
  }>;
}>;

export type SubmitObservationInput = Readonly<{
  summary: string;
  observationType?: string;
  facts?: readonly Readonly<{
    name: string;
    value: JsonPrimitive;
    unit?: string;
  }>[];
}>;

export interface MissionControlService {
  getView(authentication: MissionControlView["authentication"]): Promise<MissionControlView>;
  submitObservation(
    input: SubmitObservationInput,
    authentication: MissionControlView["authentication"],
  ): Promise<MissionControlView>;
  acceptGenuineObservation?(
    observation: ObservationRecord,
    authentication: MissionControlView["authentication"],
  ): Promise<MissionControlView>;
}

export interface MissionControlStateStore {
  load(): Promise<ObservationCharacterFlowResult | undefined>;
  save(result: ObservationCharacterFlowResult): Promise<void>;
}

/**
 * Durable Mission Control state. When configured, every view reads the Mates
 * and the latest turn from it, so all instances agree and restarts lose nothing.
 */
export interface DurableMissionControlRepository extends ObservationCharacterFlowRepository {
  loadLatestTurn(): Promise<PersistedObservationCharacterTurn | undefined>;
}

const DEFAULT_LIVE_STATUS: LiveObservationStatus = Object.freeze({
  status: "unavailable",
  label: "LIVE OBSERVATION UNAVAILABLE",
  reason: "No selected live Observation adapter is configured. No genuine physical data is claimed.",
  selectedCapability: null,
});

const DEFAULT_DEVELOPMENT_STATUS: DevelopmentObservationStatus = Object.freeze({
  enabled: true,
  label: "DETERMINISTIC FAKE INPUT",
  countsAsGenuinePhysicalObservation: false,
});

const EPHEMERAL_MISSION_CONTROL_STATE_STORE: MissionControlStateStore = Object.freeze({
  load: async () => undefined,
  save: async () => undefined,
});

/** Local deterministic application boundary. The browser only receives this redacted projection. */
export class LocalMissionControlService implements MissionControlService {
  readonly #stateStore: MissionControlStateStore;
  readonly #now: () => Date;
  readonly #createId: () => string;
  readonly #liveObservationSource: SelectedObservationSource | undefined;
  readonly #characterModel: CharacterModel;
  readonly #durable: DurableMissionControlRepository | undefined;
  readonly #scope: MissionControlScope;
  #repository!: ObservationCharacterFlowRepository;
  #flow!: ObservationCharacterFlow;
  #latestResult: ObservationCharacterFlowResult | undefined;
  #liveStatus: LiveObservationStatus = DEFAULT_LIVE_STATUS;
  #developmentStatus: DevelopmentObservationStatus = DEFAULT_DEVELOPMENT_STATUS;
  #initialization: Promise<void> | undefined;

  constructor(input: Readonly<{
    now?: () => Date;
    createId?: () => string;
    stateStore?: MissionControlStateStore;
    liveObservationSource?: SelectedObservationSource;
    /** Defaults to the offline deterministic model. */
    characterModel?: CharacterModel;
    /** Persist Mates and turns here instead of in process memory. */
    durable?: DurableMissionControlRepository;
    scope?: MissionControlScope;
  }> = {}) {
    this.#stateStore = input.stateStore ?? EPHEMERAL_MISSION_CONTROL_STATE_STORE;
    this.#now = input.now ?? (() => new Date());
    this.#createId = input.createId ?? randomUUID;
    this.#liveObservationSource = input.liveObservationSource;
    this.#characterModel = input.characterModel ?? new DeterministicCharacterModel();
    this.#durable = input.durable;
    this.#scope = input.scope ?? LOCAL_MISSION_CONTROL_SCOPE;
  }

  async getView(authentication: MissionControlView["authentication"]): Promise<MissionControlView> {
    await this.#initialize();
    return this.#currentView(authentication);
  }

  async #currentView(authentication: MissionControlView["authentication"]): Promise<MissionControlView> {
    let mates: readonly [Mate, Mate];
    let latest: ObservationCharacterFlowResult | undefined;
    if (this.#durable !== undefined) {
      mates = await this.#durable.loadSeededMates(this.#scope.organizationId);
      const record = await this.#durable.loadLatestTurn();
      latest = record === undefined ? undefined : { record, mates };
    } else {
      mates = this.#latestResult?.mates
        ?? await this.#repository.loadSeededMates(this.#scope.organizationId);
      latest = this.#latestResult;
    }
    return projectMissionControl(
      mates,
      latest,
      authentication,
      this.#liveStatus,
      this.#developmentStatus,
    );
  }

  /** Durable turns are already stored by the flow; the local store keeps a copy. */
  async #commit(result: ObservationCharacterFlowResult): Promise<void> {
    if (this.#durable !== undefined) return;
    try {
      await this.#stateStore.save(result);
    } catch (error) {
      this.#resetRuntime(this.#latestResult);
      throw error;
    }
    this.#latestResult = result;
  }

  async submitObservation(
    input: SubmitObservationInput,
    authentication: MissionControlView["authentication"],
  ): Promise<MissionControlView> {
    await this.#initialize();
    const parsed = validateSubmission(input);
    const receivedAt = this.#now().toISOString();
    const result = await this.#flow.run({
      organizationId: this.#scope.organizationId,
      observation: {
        schemaVersion: 1,
        id: observationId(this.#createId()),
        organizationId: this.#scope.organizationId,
        environmentId: this.#scope.environmentId,
        provider: {
          id: LOCAL_FIXTURE_PROVIDER_ID,
          kind: "installed_device",
          displayAlias: "Local fixture source",
        },
        sourceIdentity: "manual.local-fixture",
        sourceTime: { status: "unavailable" },
        receivedAt,
        observationType: parsed.observationType,
        summary: parsed.summary,
        facts: parsed.facts,
      },
    });

    await this.#commit(result);
    return projectMissionControl(
      result.mates,
      result,
      authentication,
      this.#liveStatus,
      this.#developmentStatus,
    );
  }

  async acceptGenuineObservation(
    observation: ObservationRecord,
    authentication: MissionControlView["authentication"],
  ): Promise<MissionControlView> {
    await this.#initialize();
    if (
      this.#liveStatus.status !== "available"
      || this.#liveStatus.selectedCapability === null
    ) {
      return this.#currentView(authentication);
    }

    const factualObservation = toFactualObservation(observation, this.#scope);
    const result = await this.#flow.run({
      organizationId: this.#scope.organizationId,
      observation: factualObservation,
    });

    await this.#commit(result);
    this.#liveStatus = Object.freeze({
      status: "available",
      label: "GENUINE PHYSICAL OBSERVATION",
      reason: "A normalized Observation from the authenticated Environment Gateway was persisted and routed to both Mates.",
      selectedCapability: this.#liveStatus.selectedCapability,
    });
    return projectMissionControl(
      result.mates,
      result,
      authentication,
      this.#liveStatus,
      this.#developmentStatus,
    );
  }

  async #initialize(): Promise<void> {
    this.#initialization ??= this.#restoreRuntime();
    await this.#initialization;
  }

  async #restoreRuntime(): Promise<void> {
    const saved = this.#durable === undefined ? await this.#stateStore.load() : undefined;
    this.#resetRuntime(saved);
    if (this.#liveObservationSource === undefined) return;

    try {
      const availability = await this.#liveObservationSource.observe();
      this.#liveStatus = Object.freeze({
        status: availability.status,
        label: availability.status === "available"
          ? "GENUINE PHYSICAL OBSERVATION"
          : availability.status === "unverified"
            ? "LIVE OBSERVATION UNVERIFIED"
            : "LIVE OBSERVATION UNAVAILABLE",
        reason: availability.reason,
        selectedCapability: availability.selectedCapability,
      });
      this.#developmentStatus = availability.fakeFallback;
    } catch {
      this.#liveStatus = Object.freeze({
        status: "unavailable",
        label: "LIVE OBSERVATION UNAVAILABLE",
        reason: "The selected live Observation adapter could not report a safe availability state. No genuine physical data is claimed.",
        selectedCapability: null,
      });
    }
  }

  #resetRuntime(saved: ObservationCharacterFlowResult | undefined): void {
    this.#repository = this.#durable ?? new InMemoryObservationCharacterFlowRepository(
      saved?.mates ?? createSeededMates(this.#scope.organizationId),
    );
    this.#flow = new ObservationCharacterFlow(
      this.#repository,
      this.#characterModel,
    );
    this.#latestResult = saved;
  }
}

function toFactualObservation(observation: ObservationRecord, scope: MissionControlScope): FactualObservation {
  if (
    observation.organizationId !== scope.organizationId
    || observation.environmentId !== scope.environmentId
  ) {
    throw new MissionControlInputError("Gateway Observation is outside the Mission Control scope");
  }
  if (observation.providerKind !== "installed_device") {
    throw new MissionControlInputError("Only a physical Installed Device Observation can enter the genuine physical character path");
  }

  const factRecord = isRecord(observation.fact) ? observation.fact : {};
  const suppliedSummary = typeof factRecord.summary === "string"
    ? factRecord.summary.trim()
    : "";
  const summary = suppliedSummary.length > 0 && suppliedSummary.length <= 500
    ? suppliedSummary
    : `${observation.observationType} observation received from ${observation.sourceIdentity}.`;
  const facts = Object.entries(factRecord)
    .flatMap(([name, value]): FactField[] => {
      if (
        name === "summary"
        || PRIVATE_FACT_KEY_PATTERN.test(name)
        || name.length === 0
        || name.length > 80
        || !isJsonPrimitive(value)
      ) {
        return [];
      }
      return [{ name, value }];
    })
    .slice(0, 20);

  return {
    schemaVersion: 1,
    id: observationId(observation.id),
    organizationId: organizationId(observation.organizationId),
    environmentId: environmentId(observation.environmentId),
    provider: {
      id: providerId(observation.providerId),
      kind: observation.providerKind,
      displayAlias: "Authenticated physical Provider",
    },
    sourceIdentity: observation.sourceIdentity,
    ...(observation.sourceObservationId === undefined
      ? {}
      : { sourceObservationId: observation.sourceObservationId }),
    sourceTime: observation.sourceTimeStatus === "available" && observation.sourceTime !== undefined
      ? { status: "available", sourceTime: observation.sourceTime }
      : { status: "unavailable" },
    receivedAt: observation.receivedAt,
    observationType: observation.observationType,
    summary,
    facts: facts.length > 0 ? facts : [{ name: "evidenceRecorded", value: true }],
  };
}

const PRIVATE_FACT_KEY_PATTERN = /credential|password|secret|token|private.?address|installation|presigned|url/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateSubmission(input: SubmitObservationInput): Required<SubmitObservationInput> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new MissionControlInputError("Observation submission must be an object");
  }
  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  if (summary.length === 0 || summary.length > 500) {
    throw new MissionControlInputError("Observation summary must contain 1 to 500 characters");
  }
  const observationType = input.observationType?.trim() || "manual_observation";
  if (observationType.length > 80) {
    throw new MissionControlInputError("Observation type must contain at most 80 characters");
  }
  const facts = input.facts ?? [{ name: "reported", value: true }];
  if (facts.length === 0 || facts.length > 20) {
    throw new MissionControlInputError("Observation must contain 1 to 20 fact fields");
  }
  const parsedFacts = facts.map((fact): FactField => {
    if (typeof fact !== "object" || fact === null || Array.isArray(fact)) {
      throw new MissionControlInputError("Every fact field must be an object");
    }
    const name = typeof fact.name === "string" ? fact.name.trim() : "";
    if (name.length === 0 || name.length > 80 || !isJsonPrimitive(fact.value)) {
      throw new MissionControlInputError("Every fact requires a short name and primitive value");
    }
    const unit = fact.unit?.trim();
    if (unit !== undefined && (unit.length === 0 || unit.length > 30)) {
      throw new MissionControlInputError("Fact units must contain 1 to 30 characters");
    }
    return unit === undefined ? { name, value: fact.value } : { name, value: fact.value, unit };
  });
  return Object.freeze({ summary, observationType, facts: Object.freeze(parsedFacts) });
}

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

export class MissionControlInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissionControlInputError";
  }
}

function projectMissionControl(
  mates: readonly [Mate, Mate],
  result: ObservationCharacterFlowResult | undefined,
  authentication: MissionControlView["authentication"],
  liveStatus: LiveObservationStatus,
  developmentStatus: DevelopmentObservationStatus,
): MissionControlView {
  const names = new Map(mates.map((mate) => [mate.id, mate.profile.displayName]));
  const base = {
    authentication,
    observationSources: {
      live: liveStatus,
      development: developmentStatus,
    },
    mates: mates.map(projectMate),
  } as const;
  if (result === undefined) {
    return Object.freeze({
      ...base,
      status: "unavailable",
      message: "No Observation has been submitted. Verified factual evidence and Mate responses are unavailable.",
      responses: [],
      continuityDecisions: [],
    });
  }

  const observation = result.record.observation;
  const isDevelopmentFixture = isManualObservation(observation);
  return Object.freeze({
    ...base,
    status: "ready",
    observation: {
      id: observation.id,
      label: "FACT" as const,
      inputKind: isDevelopmentFixture ? "deterministic_fixture" as const : "genuine_physical" as const,
      inputLabel: isDevelopmentFixture ? "DETERMINISTIC FAKE INPUT" as const : "GENUINE PHYSICAL OBSERVATION" as const,
      countsAsGenuinePhysicalObservation: !isDevelopmentFixture,
      summary: observation.summary,
      observationType: observation.observationType,
      facts: observation.facts,
      source: {
        providerId: observation.provider.id,
        providerKind: observation.provider.kind,
        providerAlias: observation.provider.displayAlias,
        sourceIdentity: observation.sourceIdentity,
        sourceTimeStatus: observation.sourceTime.status,
        ...(observation.sourceTime.status === "available"
          ? { sourceTime: observation.sourceTime.sourceTime }
          : {}),
        receivedAt: observation.receivedAt,
      },
    },
    responses: result.record.interpretations.map((interpretation) => ({
      mateId: interpretation.mateId,
      mateName: names.get(interpretation.mateId) ?? "Unknown Mate",
      content: interpretation.content.map((claim) => ({
        text: claim.text,
        label: projectLabel(claim.label),
        citations: claim.citations.map((citation) =>
          citation.kind === "factual_record" ? citation.factualRecordId : citation.memoryId),
      })),
    })),
    continuityDecisions: result.record.continuityDecisions.map((decision) => ({
      mateId: decision.mateId,
      mateName: names.get(decision.mateId) ?? "Unknown Mate",
      kind: decision.kind,
      reason: decision.reason,
    })),
  });
}

export function projectMate(mate: Mate): MissionControlMate {
  const isMoulder = mate.profile.displayName === "Moulder";
  return {
    id: mate.id,
    name: mate.profile.displayName,
    identitySummary: mate.profile.identitySummary,
    personalityTraits: mate.profile.personalityTraits,
    recurringConcerns: mate.profile.recurringConcerns,
    embodiment: isMoulder
      ? {
          label: "Retired Roomba 960",
          status: "unverified",
          reason: "This local character fixture does not claim a live device connection.",
        }
      : {
          label: "Virtual counterpart",
          status: "available",
          reason: "Scullery is currently represented without a physical embodiment.",
        },
    continuity: {
      // Retired beliefs and memories are kept on record but are not shown.
      beliefs: mate.continuity.beliefs.filter((belief) => !isRetired(belief)).map(({ summary, disposition, reason }) => ({ summary, disposition, reason })),
      goals: mate.continuity.goals.map(({ summary, status, reason }) => ({ summary, status, reason })),
      relationships: mate.continuity.relationships.map(({ summary, reason }) => ({ summary, reason })),
      memories: mate.continuity.memories.filter((memory) => !isRetired(memory)).map(({ title, createdAt }) => ({ title, createdAt })),
    },
  };
}

function projectLabel(label: ContentLabel): MissionControlContentLabel {
  if (label === "fact") return "FACT";
  if (label === "character_interpretation") return "CHARACTER INTERPRETATION";
  return "SPECULATION";
}
