export type JsonPrimitive = string | number | boolean | null;

export type ProviderKind = "installed_device" | "external_source";
export type ContentLabel = "fact" | "character_interpretation" | "speculation";
export type BeliefDisposition = "suspected" | "supported" | "disputed" | "rejected" | "unresolved";
export type GoalStatus = "active" | "completed" | "abandoned";

declare const organizationIdBrand: unique symbol;
declare const environmentIdBrand: unique symbol;
declare const providerIdBrand: unique symbol;
declare const actionIdBrand: unique symbol;
declare const mateIdBrand: unique symbol;
declare const factualRecordIdBrand: unique symbol;
declare const observationIdBrand: unique symbol;
declare const interpretationIdBrand: unique symbol;
declare const beliefIdBrand: unique symbol;
declare const goalIdBrand: unique symbol;
declare const relationshipIdBrand: unique symbol;
declare const memoryIdBrand: unique symbol;

export type OrganizationId = string & { readonly [organizationIdBrand]: true };
export type EnvironmentId = string & { readonly [environmentIdBrand]: true };
export type ProviderId = string & { readonly [providerIdBrand]: true };
export type ActionId = string & { readonly [actionIdBrand]: true };
export type MateId = string & { readonly [mateIdBrand]: true };
export type FactualRecordId = string & { readonly [factualRecordIdBrand]: true };
export type ObservationId = FactualRecordId & { readonly [observationIdBrand]: true };
export type InterpretationId = string & { readonly [interpretationIdBrand]: true };
export type BeliefId = string & { readonly [beliefIdBrand]: true };
export type GoalId = string & { readonly [goalIdBrand]: true };
export type RelationshipId = string & { readonly [relationshipIdBrand]: true };
export type MemoryId = string & { readonly [memoryIdBrand]: true };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function stableId<T extends string>(value: string, kind: string): T {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`${kind} must be a UUID`);
  }
  return value as T;
}

export const organizationId = (value: string): OrganizationId => stableId(value, "OrganizationId");
export const environmentId = (value: string): EnvironmentId => stableId(value, "EnvironmentId");
export const providerId = (value: string): ProviderId => stableId(value, "ProviderId");
export const actionId = (value: string): ActionId => stableId(value, "ActionId");
export const mateId = (value: string): MateId => stableId(value, "MateId");
export const factualRecordId = (value: string): FactualRecordId => stableId(value, "FactualRecordId");
export const observationId = (value: string): ObservationId => stableId(value, "ObservationId");
export const interpretationId = (value: string): InterpretationId => stableId(value, "InterpretationId");
export const beliefId = (value: string): BeliefId => stableId(value, "BeliefId");
export const goalId = (value: string): GoalId => stableId(value, "GoalId");
export const relationshipId = (value: string): RelationshipId => stableId(value, "RelationshipId");
export const memoryId = (value: string): MemoryId => stableId(value, "MemoryId");

export type FactualRecordCitation = Readonly<{
  kind: "factual_record";
  factualRecordId: FactualRecordId;
}>;

export type MemoryCitation = Readonly<{
  kind: "memory";
  memoryId: MemoryId;
}>;

export type Citation = FactualRecordCitation | MemoryCitation;

export type LabeledContent = Readonly<{
  text: string;
  label: ContentLabel;
  citations: readonly Citation[];
}>;

export type CharacterProfile = Readonly<{
  schemaVersion: 1;
  mateId: MateId;
  displayName: string;
  identitySummary: string;
  personalityTraits: readonly string[];
  recurringConcerns: readonly string[];
  establishedFacts: readonly string[];
  /** How the Mate talks: rhythm, register, habits. */
  voice?: string;
  /** How its kind of device makes sense of the world, which shapes its theories. */
  lens?: string;
  /** A few lines in its voice, as examples, never to be repeated word for word. */
  sampleLines?: readonly string[];
  /**
   * Everything else about the character in the owner's own words: its history, how it sees things, running jokes,
   * what is often on its mind. Written by the Mate page, which folds `lens`, `recurringConcerns` and `establishedFacts` into it.
   */
  background?: string;
}>;

/** The longest each part of a character may be, wherever it is set: the Mate page, the API and the agent setup tools. */
export const CHARACTER_LIMITS = Object.freeze({
  name: 40, identitySummary: 2_000, traits: 10, trait: 60, voice: 1_500, background: 4_000, sampleLines: 6, sampleLine: 300,
});

/** The parts of a character the Mate page shows beyond who they are and their traits. */
export type CharacterDetail = Readonly<{ voice: string; background: string; sampleLines: readonly string[] }>;

/**
 * A Mate's voice, background and sample lines as its page shows them. A profile written before the page had a
 * background field keeps its lens, recurring concerns and established facts; they are shown in the background, so
 * nothing a Mate is given is hidden from its owner, and saving from the page writes them there.
 */
export function characterDetail(profile: Readonly<Record<string, unknown>>): CharacterDetail {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim()) : []);
  const background = text(profile.background) || [
    text(profile.lens),
    ...(list(profile.recurringConcerns).length > 0 ? [`Often on their mind: ${list(profile.recurringConcerns).join("; ")}.`] : []),
    ...(list(profile.establishedFacts).length > 0 ? [`Known about them: ${list(profile.establishedFacts).join(" ")}`] : []),
  ].filter(Boolean).join("\n\n");
  return { voice: text(profile.voice), background, sampleLines: list(profile.sampleLines) };
}

export type Belief = Readonly<{
  id: BeliefId;
  summary: string;
  disposition: BeliefDisposition;
  reason: string;
  citations: readonly FactualRecordCitation[];
}>;

export type Goal = Readonly<{
  id: GoalId;
  summary: string;
  status: GoalStatus;
  reason: string;
  citations: readonly Citation[];
}>;

export type RelationshipState = Readonly<{
  id: RelationshipId;
  otherMateId: MateId;
  summary: string;
  reason: string;
  citations: readonly Citation[];
}>;

export type Memory = Readonly<{
  id: MemoryId;
  organizationId: OrganizationId;
  environmentId?: EnvironmentId;
  title: string;
  recollection: readonly LabeledContent[];
  createdAt: string;
}>;

export type CharacterContinuity = Readonly<{
  beliefs: readonly Belief[];
  goals: readonly Goal[];
  relationships: readonly RelationshipState[];
  memories: readonly Memory[];
}>;

export type Mate = Readonly<{
  id: MateId;
  organizationId: OrganizationId;
  profile: CharacterProfile;
  continuity: CharacterContinuity;
  version: number;
}>;

export type ProviderReference = Readonly<{
  id: ProviderId;
  kind: ProviderKind;
  displayAlias: string;
}>;

export type AvailableSourceTime = Readonly<{
  status: "available";
  sourceTime: string;
}>;

export type UnavailableSourceTime = Readonly<{
  status: "unavailable";
}>;

export type SourceTime = AvailableSourceTime | UnavailableSourceTime;

export type FactField = Readonly<{
  name: string;
  value: JsonPrimitive;
  unit?: string;
}>;

export type FactualObservation = Readonly<{
  schemaVersion: 1;
  id: ObservationId;
  organizationId: OrganizationId;
  environmentId: EnvironmentId;
  provider: ProviderReference;
  sourceIdentity: string;
  sourceObservationId?: string;
  sourceTime: SourceTime;
  receivedAt: string;
  observationType: string;
  summary: string;
  facts: readonly FactField[];
}>;

export type CreateFactualObservationInput = FactualObservation;

export function createFactualObservation(input: CreateFactualObservationInput): FactualObservation {
  assertDistinctEntityIds({
    organizationId: input.organizationId,
    environmentId: input.environmentId,
    providerId: input.provider.id,
    observationId: input.id,
  });
  assertNonBlank(input.provider.displayAlias, "provider display alias");
  assertNonBlank(input.sourceIdentity, "source identity");
  assertNonBlank(input.observationType, "observation type");
  assertNonBlank(input.summary, "observation summary");
  assertIsoTimestamp(input.receivedAt, "receive time");
  if (input.sourceTime.status === "available") {
    assertIsoTimestamp(input.sourceTime.sourceTime, "source time");
  }
  if (input.facts.length === 0) {
    throw new Error("A factual Observation must contain at least one fact field");
  }
  for (const fact of input.facts) {
    assertNonBlank(fact.name, "fact field name");
    if (fact.unit !== undefined) assertNonBlank(fact.unit, "fact field unit");
  }
  return freezeDeep(copyObservation(input));
}

export type CharacterInterpretation = Readonly<{
  schemaVersion: 1;
  id: InterpretationId;
  mateId: MateId;
  observationIds: readonly ObservationId[];
  content: readonly LabeledContent[];
}>;

export type InterpretationValidationContext = Readonly<{
  participatingMateIds: ReadonlySet<MateId>;
  factualRecordIds: ReadonlySet<FactualRecordId>;
  memoryIds: ReadonlySet<MemoryId>;
}>;

export function validateCharacterInterpretation(
  interpretation: CharacterInterpretation,
  context: InterpretationValidationContext,
): CharacterInterpretation {
  if (!context.participatingMateIds.has(interpretation.mateId)) {
    throw new Error("Interpretation identifies an unknown or non-participating Mate");
  }
  if (interpretation.observationIds.length === 0) {
    throw new Error("Interpretation must identify at least one Observation");
  }
  for (const id of interpretation.observationIds) {
    if (!context.factualRecordIds.has(id)) {
      throw new Error("Interpretation identifies an unknown Observation");
    }
  }
  if (interpretation.content.length === 0) {
    throw new Error("Interpretation must contain labeled content");
  }
  for (const claim of interpretation.content) {
    assertNonBlank(claim.text, "interpretation text");
    if (!(["fact", "character_interpretation", "speculation"] as const).includes(claim.label)) {
      throw new Error("Interpretation content has an invalid fact/interpretation/speculation label");
    }
    if (claim.citations.length === 0) {
      throw new Error("Every interpretation claim must cite a factual record or Memory");
    }
    let hasFactualGrounding = false;
    for (const citation of claim.citations) {
      if (citation.kind === "factual_record") {
        if (!context.factualRecordIds.has(citation.factualRecordId)) {
          throw new Error("Interpretation cites an unknown factual record");
        }
        hasFactualGrounding = true;
      } else if (!context.memoryIds.has(citation.memoryId)) {
        throw new Error("Interpretation cites an unknown Memory");
      }
    }
    if (claim.label === "fact" && !hasFactualGrounding) {
      throw new Error("Content labeled as fact must cite a factual record");
    }
  }
  assertModelFacingShapeIsSafe(interpretation);
  return freezeDeep(copyInterpretation(interpretation));
}

export type CharacterModelMateContext = Readonly<{
  id: MateId;
  profile: CharacterProfile;
  beliefs: readonly Belief[];
  goals: readonly Goal[];
  relationships: readonly RelationshipState[];
  relevantMemories: readonly Memory[];
}>;

export type CharacterModelObservation = Readonly<{
  id: ObservationId;
  environmentId: EnvironmentId;
  provider: ProviderReference;
  sourceIdentity: string;
  sourceTime: SourceTime;
  receivedAt: string;
  observationType: string;
  summary: string;
  facts: readonly FactField[];
}>;

export type CharacterTurnInput = Readonly<{
  schemaVersion: 1;
  mate: CharacterModelMateContext;
  observations: readonly CharacterModelObservation[];
}>;

export function createCharacterTurnInput(
  mate: Mate,
  observations: readonly FactualObservation[],
  relevantMemoryIds: ReadonlySet<MemoryId> = new Set<MemoryId>(),
): CharacterTurnInput {
  if (mate.profile.mateId !== mate.id) {
    throw new Error("Mate profile identity does not match the owning Mate");
  }
  for (const observation of observations) {
    if (observation.organizationId !== mate.organizationId) {
      throw new Error("Character input cannot contain a cross-Organization Observation");
    }
  }

  const input: CharacterTurnInput = {
    schemaVersion: 1,
    mate: {
      id: mate.id,
      profile: copyProfile(mate.profile),
      beliefs: mate.continuity.beliefs.map(copyBelief),
      goals: mate.continuity.goals.map(copyGoal),
      relationships: mate.continuity.relationships.map(copyRelationship),
      relevantMemories: mate.continuity.memories.filter((memory) => relevantMemoryIds.has(memory.id)).map(copyMemory),
    },
    observations: observations.map((observation) => ({
      id: observation.id,
      environmentId: observation.environmentId,
      provider: {
        id: observation.provider.id,
        kind: observation.provider.kind,
        displayAlias: observation.provider.displayAlias,
      },
      sourceIdentity: observation.sourceIdentity,
      sourceTime: copySourceTime(observation.sourceTime),
      receivedAt: observation.receivedAt,
      observationType: observation.observationType,
      summary: observation.summary,
      facts: observation.facts.map((fact) => ({
        name: fact.name,
        value: fact.value,
        ...(fact.unit === undefined ? {} : { unit: fact.unit }),
      })),
    })),
  };

  assertModelFacingShapeIsSafe(input);
  return freezeDeep(input);
}

const PRIVATE_FIELD_PATTERN = /(?:credential|password|secret|token|privateaddress|ipaddress|installationdetail|configurationreference|presignedurl|objectkey)/iu;

export function assertModelFacingShapeIsSafe(value: unknown): void {
  inspectModelValue(value, new Set<object>());
}

function inspectModelValue(value: unknown, visited: Set<object>): void {
  if (value === null || typeof value !== "object") return;
  if (visited.has(value)) return;
  visited.add(value);
  if (Array.isArray(value)) {
    for (const item of value) inspectModelValue(item, visited);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = key.replaceAll(/[_-]/gu, "");
    if (PRIVATE_FIELD_PATTERN.test(normalizedKey)) {
      throw new Error(`Model-facing shape contains private field: ${key}`);
    }
    inspectModelValue(child, visited);
  }
}

export type EntityIdentitySet = Readonly<{
  organizationId?: OrganizationId;
  environmentId?: EnvironmentId;
  providerId?: ProviderId;
  observationId?: ObservationId;
  actionId?: ActionId;
  mateId?: MateId;
}>;

export function assertDistinctEntityIds(identities: EntityIdentitySet): void {
  const seen = new Map<string, string>();
  for (const [kind, id] of Object.entries(identities)) {
    if (id === undefined) continue;
    const priorKind = seen.get(id);
    if (priorKind !== undefined) {
      throw new Error(`${kind} must be distinct from ${priorKind}`);
    }
    seen.set(id, kind);
  }
}

export const SEED_MATE_IDS = Object.freeze({
  moulder: mateId("4a628c44-4a90-4b74-85a6-77078332bdbd"),
  scullery: mateId("f23d1f68-14ac-4fb4-a778-36b8e88b8682"),
});

const SEED_CONTINUITY_IDS = Object.freeze({
  moulderBelief: beliefId("f3545dbc-9c0c-4c19-b716-52f98de3c082"),
  sculleryBelief: beliefId("41ca1aa7-e8ae-4070-976d-19ca614e7a0f"),
  moulderGoal: goalId("44116380-cf3c-4f79-9892-921cab8d2fba"),
  sculleryGoal: goalId("c174c67d-c3b7-4190-b318-685792218c18"),
  moulderRelationship: relationshipId("45149044-742c-4fc1-89d8-df87c3b0d1be"),
  sculleryRelationship: relationshipId("0ee624af-b3f4-47a5-aaca-560370562a1e"),
});

export const SEEDED_CHARACTER_PROFILES: Readonly<Record<"moulder" | "scullery", CharacterProfile>> = freezeDeep({
  moulder: {
    schemaVersion: 1,
    mateId: SEED_MATE_IDS.moulder,
    displayName: "Moulder",
    identitySummary: "An imaginative, suspicious explorer who looks for meaningful patterns in ordinary disturbances.",
    personalityTraits: ["imaginative", "suspicious", "exploratory"],
    recurringConcerns: ["unexplained movement", "overlooked evidence", "protecting the household"],
    establishedFacts: ["Moulder is primarily associated with the retired Roomba 960."],
  },
  scullery: {
    schemaVersion: 1,
    mateId: SEED_MATE_IDS.scullery,
    displayName: "Scullery",
    identitySummary: "A skeptical forensic counterpart who separates measured evidence from attractive theories.",
    personalityTraits: ["skeptical", "forensic", "evidence-driven"],
    recurringConcerns: ["source quality", "alternative explanations", "unsupported certainty"],
    establishedFacts: ["Scullery begins as a virtual Mate."],
  },
});

export function createSeededMates(owningOrganizationId: OrganizationId): readonly [Mate, Mate] {
  const moulder: Mate = {
    id: SEED_MATE_IDS.moulder,
    organizationId: owningOrganizationId,
    profile: copyProfile(SEEDED_CHARACTER_PROFILES.moulder),
    continuity: {
      beliefs: [{
        id: SEED_CONTINUITY_IDS.moulderBelief,
        summary: "Ordinary disturbances may conceal a pattern worth investigating.",
        disposition: "unresolved",
        reason: "This is Moulder's established starting position, not a claim about current evidence.",
        citations: [],
      }],
      goals: [{
        id: SEED_CONTINUITY_IDS.moulderGoal,
        summary: "Investigate unusual household events without overstating what the evidence proves.",
        status: "active",
        reason: "Seeded recurring concern.",
        citations: [],
      }],
      relationships: [{
        id: SEED_CONTINUITY_IDS.moulderRelationship,
        otherMateId: SEED_MATE_IDS.scullery,
        summary: "Values Scullery's scrutiny, even when it frustrates his theories.",
        reason: "Seeded relationship state before the first shared case.",
        citations: [],
      }],
      memories: [],
    },
    version: 1,
  };

  const scullery: Mate = {
    id: SEED_MATE_IDS.scullery,
    organizationId: owningOrganizationId,
    profile: copyProfile(SEEDED_CHARACTER_PROFILES.scullery),
    continuity: {
      beliefs: [{
        id: SEED_CONTINUITY_IDS.sculleryBelief,
        summary: "A conclusion should remain unresolved until its source and timing are known.",
        disposition: "supported",
        reason: "This is Scullery's established investigative principle.",
        citations: [],
      }],
      goals: [{
        id: SEED_CONTINUITY_IDS.sculleryGoal,
        summary: "Test Moulder's theories against attributable factual observations.",
        status: "active",
        reason: "Seeded recurring concern.",
        citations: [],
      }],
      relationships: [{
        id: SEED_CONTINUITY_IDS.sculleryRelationship,
        otherMateId: SEED_MATE_IDS.moulder,
        summary: "Respects Moulder's curiosity while challenging unsupported leaps.",
        reason: "Seeded relationship state before the first shared case.",
        citations: [],
      }],
      memories: [],
    },
    version: 1,
  };

  if (moulder.id === scullery.id) throw new Error("Seeded Mate identifiers must be distinct");
  return freezeDeep([moulder, scullery]);
}

function assertNonBlank(value: string, field: string): void {
  if (value.trim().length === 0) throw new Error(`${field} must not be blank`);
}

function assertIsoTimestamp(value: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be a UTC ISO-8601 timestamp`);
  }
}

function copyProfile(profile: CharacterProfile): CharacterProfile {
  return {
    schemaVersion: 1,
    mateId: profile.mateId,
    displayName: profile.displayName,
    identitySummary: profile.identitySummary,
    personalityTraits: [...profile.personalityTraits],
    recurringConcerns: [...profile.recurringConcerns],
    establishedFacts: [...profile.establishedFacts],
  };
}

function copyCitation(citation: Citation): Citation {
  return citation.kind === "factual_record"
    ? { kind: "factual_record", factualRecordId: citation.factualRecordId }
    : { kind: "memory", memoryId: citation.memoryId };
}

function copyContent(content: LabeledContent): LabeledContent {
  return { text: content.text, label: content.label, citations: content.citations.map(copyCitation) };
}

function copyBelief(belief: Belief): Belief {
  return {
    id: belief.id,
    summary: belief.summary,
    disposition: belief.disposition,
    reason: belief.reason,
    citations: belief.citations.map((citation) => ({
      kind: "factual_record",
      factualRecordId: citation.factualRecordId,
    })),
  };
}

function copyGoal(goal: Goal): Goal {
  return {
    id: goal.id,
    summary: goal.summary,
    status: goal.status,
    reason: goal.reason,
    citations: goal.citations.map(copyCitation),
  };
}

function copyRelationship(relationship: RelationshipState): RelationshipState {
  return {
    id: relationship.id,
    otherMateId: relationship.otherMateId,
    summary: relationship.summary,
    reason: relationship.reason,
    citations: relationship.citations.map(copyCitation),
  };
}

function copyMemory(memory: Memory): Memory {
  return {
    id: memory.id,
    organizationId: memory.organizationId,
    ...(memory.environmentId === undefined ? {} : { environmentId: memory.environmentId }),
    title: memory.title,
    recollection: memory.recollection.map(copyContent),
    createdAt: memory.createdAt,
  };
}

function copySourceTime(sourceTime: SourceTime): SourceTime {
  return sourceTime.status === "available"
    ? { status: "available", sourceTime: sourceTime.sourceTime }
    : { status: "unavailable" };
}

function copyObservation(observation: FactualObservation): FactualObservation {
  return {
    schemaVersion: 1,
    id: observation.id,
    organizationId: observation.organizationId,
    environmentId: observation.environmentId,
    provider: {
      id: observation.provider.id,
      kind: observation.provider.kind,
      displayAlias: observation.provider.displayAlias,
    },
    sourceIdentity: observation.sourceIdentity,
    ...(observation.sourceObservationId === undefined ? {} : { sourceObservationId: observation.sourceObservationId }),
    sourceTime: copySourceTime(observation.sourceTime),
    receivedAt: observation.receivedAt,
    observationType: observation.observationType,
    summary: observation.summary,
    facts: observation.facts.map((fact) => ({
      name: fact.name,
      value: fact.value,
      ...(fact.unit === undefined ? {} : { unit: fact.unit }),
    })),
  };
}

function copyInterpretation(interpretation: CharacterInterpretation): CharacterInterpretation {
  return {
    schemaVersion: 1,
    id: interpretation.id,
    mateId: interpretation.mateId,
    observationIds: [...interpretation.observationIds],
    content: interpretation.content.map(copyContent),
  };
}

function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}
