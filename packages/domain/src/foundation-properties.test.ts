import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  assertDistinctEntityIds,
  assertModelFacingShapeIsSafe,
  createFactualObservation,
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
  type Citation,
  type ContentLabel,
  type EntityIdentitySet,
  type FactualObservation,
  type FactualRecordId,
  type InterpretationValidationContext,
  type LabeledContent,
  type MateId,
  type MemoryId,
} from "./character-schemas.js";
import {
  evaluatePhysicalActionProposal,
  type PhysicalActionPolicyContext,
  type PhysicalActionProposalInput,
} from "./physical-action.js";

// Property-based tests for the correctness properties in
// .kiro/specs/dead-reckoning/design.md that the pure domain code can check
// without a database. Each test names its property so the evidence reporter
// can record what it catches.

const RUNS = { numRuns: 200 } as const;

const uuid = fc.uuid({ version: 4 });
const distinctUuids = (count: number) => fc.uniqueArray(uuid, { minLength: count, maxLength: count });
const nonBlank = fc.string({ minLength: 1, maxLength: 40 }).filter((text) => text.trim().length > 0);
const blank = fc.constantFrom("", " ", "\t", " \n ");
const isoTimestamp = fc
  .date({ min: new Date("2000-01-01T00:00:00.000Z"), max: new Date("2100-01-01T00:00:00.000Z"), noInvalidDate: true })
  .map((date) => date.toISOString());

describe("Property 1: model-facing shapes exclude private installation data", () => {
  const safeKey = fc.constantFrom("summary", "facts", "name", "value", "unit", "id", "provider", "kind", "items", "label");
  const privateWord = fc.constantFrom(
    "credential", "password", "secret", "token", "privateAddress", "private_address", "ip-address",
    "installationDetail", "configuration_reference", "presignedUrl", "presigned-url", "objectKey",
  );
  const mixedCase = (word: string) =>
    fc.array(fc.boolean(), { minLength: word.length, maxLength: word.length })
      .map((flags) => [...word].map((char, index) => (flags[index] ? char.toUpperCase() : char.toLowerCase())).join(""));
  const privateKey = fc
    .tuple(fc.constantFrom("", "device", "gateway_", "wifi-"), privateWord.chain(mixedCase), fc.constantFrom("", "Value", "_ref", "2"))
    .map(([prefix, word, suffix]) => `${prefix}${word}${suffix}`);
  const safeLeaf = fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean(), fc.constant(null));
  const safeTree = fc.letrec<{ node: unknown }>((tie) => ({
    node: fc.oneof(
      { depthSize: "small" },
      safeLeaf,
      fc.array(tie("node"), { maxLength: 3 }),
      fc.dictionary(safeKey, tie("node"), { maxKeys: 4 }),
    ),
  })).node;
  // Wrap a value in a random stack of arrays and safely named objects.
  const wrappers = fc.array(fc.oneof(fc.constant<"array">("array"), safeKey), { maxLength: 5 });
  const nest = (inner: unknown, stack: readonly string[]): unknown =>
    stack.reduce<unknown>((value, wrapper) => (wrapper === "array" ? [value] : { [wrapper]: value }), inner);

  it("rejects a private field name at any depth, in any casing or separator style", () => {
    // Feature: dead-reckoning, Property 1: Public and model-facing projections exclude private installation data
    // **Validates: Requirements 1.2, 1.4, 17.18**
    fc.assert(fc.property(privateKey, safeTree, safeTree, wrappers, (key, canary, sibling, stack) => {
      const shape = nest({ note: sibling, [key]: canary }, stack);
      expect(() => assertModelFacingShapeIsSafe(shape)).toThrow(/private field/u);
    }), RUNS);
  });

  it("accepts any shape built only from safe field names", () => {
    // Feature: dead-reckoning, Property 1: Public and model-facing projections exclude private installation data
    // **Validates: Requirements 1.2, 1.4, 17.18**
    fc.assert(fc.property(safeTree, wrappers, (tree, stack) => {
      expect(() => assertModelFacingShapeIsSafe(nest(tree, stack))).not.toThrow();
    }), RUNS);
  });
});

describe("Property 4: identities stay stable and distinct", () => {
  const kinds = ["organizationId", "environmentId", "providerId", "observationId", "actionId", "mateId"] as const;

  it("accepts any set of distinct identities and rejects any reuse across kinds", () => {
    // Feature: dead-reckoning, Property 4: Persistence and substitutions preserve identity, attribution, and continuity
    // **Validates: Requirements 1.1, 1.5, 1.6, 1.7, 1.8**
    fc.assert(fc.property(
      distinctUuids(kinds.length),
      fc.subarray([...kinds], { minLength: 2 }),
      fc.nat(),
      fc.nat(),
      (ids, chosen, firstPick, secondPick) => {
        const identities = Object.fromEntries(chosen.map((kind, index) => [kind, ids[index]])) as EntityIdentitySet;
        expect(() => assertDistinctEntityIds(identities)).not.toThrow();

        const first = chosen[firstPick % chosen.length]!;
        const others = chosen.filter((kind) => kind !== first);
        const second = others[secondPick % others.length]!;
        const reused = { ...identities, [second]: (identities as Record<string, string>)[first] } as EntityIdentitySet;
        expect(() => assertDistinctEntityIds(reused)).toThrow(/must be distinct/u);
      },
    ), RUNS);
  });
});

describe("Property 5: Observations keep their source identity", () => {
  const fact = fc.record({
    name: nonBlank,
    value: fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean(), fc.constant(null)),
    unit: fc.option(nonBlank, { nil: undefined }),
  }).map(({ name, value, unit }) => (unit === undefined ? { name, value } : { name, value, unit }));

  const observationInput = fc.record({
    ids: distinctUuids(4),
    kind: fc.constantFrom<"installed_device" | "external_source">("installed_device", "external_source"),
    displayAlias: nonBlank,
    sourceIdentity: nonBlank,
    sourceTime: fc.option(isoTimestamp, { nil: undefined }),
    receivedAt: isoTimestamp,
    observationType: nonBlank,
    summary: nonBlank,
    facts: fc.array(fact, { minLength: 1, maxLength: 4 }),
  }).map((raw): FactualObservation => ({
    schemaVersion: 1,
    id: observationId(raw.ids[0]!),
    organizationId: organizationId(raw.ids[1]!),
    environmentId: environmentId(raw.ids[2]!),
    provider: { id: providerId(raw.ids[3]!), kind: raw.kind, displayAlias: raw.displayAlias },
    sourceIdentity: raw.sourceIdentity,
    sourceTime: raw.sourceTime === undefined
      ? { status: "unavailable" }
      : { status: "available", sourceTime: raw.sourceTime },
    receivedAt: raw.receivedAt,
    observationType: raw.observationType,
    summary: raw.summary,
    facts: raw.facts,
  }));

  it("normalizes without changing owner, Provider, provider kind, or source time", () => {
    // Feature: dead-reckoning, Property 5: Provider data normalizes without conflating source identity
    // **Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.7, 19.8, 19.9, 19.13**
    fc.assert(fc.property(observationInput, (input) => {
      const before = structuredClone(input);
      const observation = createFactualObservation(input);

      expect(observation).toEqual(before);
      expect(input).toEqual(before);
      expect(observation).not.toBe(input);
      expect(Object.isFrozen(observation)).toBe(true);
      expect(Object.isFrozen(observation.provider)).toBe(true);
      if (observation.sourceTime.status === "unavailable") {
        expect(observation.sourceTime).toEqual({ status: "unavailable" });
      }
    }), RUNS);
  });

  it("never lets a Provider stand in for its own Observation or its owner", () => {
    // Feature: dead-reckoning, Property 5: Provider data normalizes without conflating source identity
    // **Validates: Requirements 19.4, 19.9, 19.13**
    fc.assert(fc.property(
      observationInput,
      fc.constantFrom<"observation" | "organization" | "environment">("observation", "organization", "environment"),
      (input, confusedWith) => {
        const providerAs = input.provider.id as string;
        const conflated: FactualObservation = {
          ...input,
          ...(confusedWith === "observation" ? { id: observationId(providerAs) } : {}),
          ...(confusedWith === "organization" ? { organizationId: organizationId(providerAs) } : {}),
          ...(confusedWith === "environment" ? { environmentId: environmentId(providerAs) } : {}),
        };
        expect(() => createFactualObservation(conflated)).toThrow(/must be distinct/u);
      },
    ), RUNS);
  });

  it("rejects an Observation with no source identity, no facts, or a malformed time", () => {
    // Feature: dead-reckoning, Property 5: Provider data normalizes without conflating source identity
    // **Validates: Requirements 19.7, 19.8**
    const breakage = fc.oneof(
      blank.map((text) => (input: FactualObservation): FactualObservation => ({ ...input, sourceIdentity: text })),
      fc.constant((input: FactualObservation): FactualObservation => ({ ...input, facts: [] })),
      fc.constantFrom("yesterday", "2026-11-13", "2026-11-13 10:00:00", "2026-13-45T99:00:00Z")
        .map((time) => (input: FactualObservation): FactualObservation => ({ ...input, receivedAt: time })),
      fc.constantFrom("soon", "2026-11-13T10:00:00+09:00")
        .map((time) => (input: FactualObservation): FactualObservation => ({
          ...input,
          sourceTime: { status: "available", sourceTime: time },
        })),
    );
    fc.assert(fc.property(observationInput, breakage, (input, breakIt) => {
      expect(() => createFactualObservation(breakIt(input))).toThrow();
    }), RUNS);
  });
});

describe("Property 6: a physical action is eligible only when everything matches", () => {
  const ORG = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e01";
  const ENV = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e02";
  const OTHER = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e99";
  const INVESTIGATION = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e03";
  const MATE = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e04";
  const PROVIDER = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e05";
  const CAPABILITY = "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e06";
  const HARD_MAXIMUM = 5;

  // Mostly the matching value, sometimes a different one, so that fully
  // eligible cases and every kind of mismatch both occur often.
  const mostly = <T>(match: T, ...others: T[]) =>
    fc.oneof({ weight: 12, arbitrary: fc.constant(match) }, { weight: 1, arbitrary: fc.constantFrom(...others) });

  const scenario = fc.record({
    proposalOrganization: mostly(ORG, OTHER),
    proposalEnvironment: mostly(ENV, OTHER),
    investigationId: mostly(INVESTIGATION, OTHER),
    investigationOrganization: mostly(ORG, OTHER),
    investigationEnvironment: mostly(ENV, OTHER),
    mateId: mostly(MATE, OTHER),
    mateOrganization: mostly(ORG, OTHER),
    providerId: mostly(PROVIDER, OTHER),
    providerOrganization: mostly(ORG, OTHER),
    providerEnvironment: mostly(ENV, OTHER),
    providerKind: mostly<"installed_device" | "external_source">("installed_device", "external_source"),
    providerStatus: mostly<"active" | "inactive" | "unavailable">("active", "inactive", "unavailable"),
    hasInstalledDevice: mostly(true, false),
    capabilityId: mostly(CAPABILITY, OTHER),
    capabilityOrganization: mostly(ORG, OTHER),
    capabilityEnvironment: mostly(ENV, OTHER),
    capabilityProvider: mostly(PROVIDER, OTHER),
    capabilityKind: mostly<"read" | "query" | "physical_action" | "external_write">("physical_action", "read", "query", "external_write"),
    capabilityStatus: mostly<"available" | "unavailable" | "unverified">("available", "unavailable", "unverified"),
    permission: mostly<"present" | "absent">("present", "absent"),
    permissionStatus: mostly<"active" | "inactive" | "revoked">("active", "inactive", "revoked"),
    permissionOperation: mostly<"read" | "query" | "request_action">("request_action", "read", "query"),
    permissionOrganization: mostly(ORG, OTHER),
    permissionEnvironment: mostly(ENV, OTHER),
    permissionMate: mostly(MATE, OTHER),
    permissionProvider: mostly(PROVIDER, OTHER),
    permissionCapability: mostly(CAPABILITY, OTHER),
    selected: mostly<"exact" | "none" | "other_provider" | "other_capability">("exact", "none", "other_provider", "other_capability"),
    durationSeconds: fc.oneof(
      { weight: 8, arbitrary: fc.integer({ min: 1, max: HARD_MAXIMUM }) },
      { weight: 1, arbitrary: fc.integer({ min: -100, max: 0 }) },
      { weight: 1, arbitrary: fc.integer({ min: HARD_MAXIMUM + 1, max: 300 }) },
    ),
    purpose: mostly("Check the sunroom floor.", "", "  "),
  });

  type Scenario = typeof scenario extends fc.Arbitrary<infer T> ? T : never;

  function build(s: Scenario): { proposal: PhysicalActionProposalInput; context: PhysicalActionPolicyContext } {
    const proposal: PhysicalActionProposalInput = {
      actionId: "5b2f6f0e-3a51-4c0e-9d1b-0f6f3c1a7e07",
      organizationId: s.proposalOrganization,
      environmentId: s.proposalEnvironment,
      investigationId: INVESTIGATION,
      mateId: MATE,
      providerId: PROVIDER,
      capabilityId: CAPABILITY,
      purpose: s.purpose,
      parameters: { durationSeconds: s.durationSeconds },
      stoppingCondition: { afterSeconds: s.durationSeconds },
      intendedObservableResult: { moved: true },
    };
    const context: PhysicalActionPolicyContext = {
      investigation: {
        id: s.investigationId,
        organizationId: s.investigationOrganization,
        environmentId: s.investigationEnvironment,
      },
      mate: { id: s.mateId, organizationId: s.mateOrganization },
      provider: {
        id: s.providerId,
        organizationId: s.providerOrganization,
        environmentId: s.providerEnvironment,
        kind: s.providerKind,
        status: s.providerStatus,
        displayAlias: "Sunroom robot",
        hasInstalledDevice: s.hasInstalledDevice,
      },
      capability: {
        id: s.capabilityId,
        organizationId: s.capabilityOrganization,
        environmentId: s.capabilityEnvironment,
        providerId: s.capabilityProvider,
        name: "bounded_run",
        kind: s.capabilityKind,
        status: s.capabilityStatus,
        limitations: [],
      },
      permission: s.permission === "absent" ? null : {
        organizationId: s.permissionOrganization,
        environmentId: s.permissionEnvironment,
        mateId: s.permissionMate,
        providerId: s.permissionProvider,
        capabilityId: s.permissionCapability,
        operation: s.permissionOperation,
        status: s.permissionStatus,
      },
      selectedAction: s.selected === "none" ? null : {
        providerId: s.selected === "other_provider" ? OTHER : PROVIDER,
        capabilityName: s.selected === "other_capability" ? "something_else" : "bounded_run",
      },
      parameterSchema: {
        required: ["durationSeconds"],
        additionalProperties: false,
        properties: { durationSeconds: { type: "integer", minimum: 1, maximum: 120 } },
      },
      hardLimits: { durationSeconds: { minimum: 1, maximum: HARD_MAXIMUM } },
    };
    return { proposal, context };
  }

  // The property, stated independently of the implementation.
  function everythingMatches(s: Scenario): boolean {
    const sameScope = [
      s.proposalOrganization, s.investigationOrganization, s.mateOrganization,
      s.providerOrganization, s.capabilityOrganization,
    ].every((id) => id === s.proposalOrganization)
      && [s.investigationEnvironment, s.providerEnvironment, s.capabilityEnvironment]
        .every((id) => id === s.proposalEnvironment)
      && s.investigationId === INVESTIGATION && s.mateId === MATE && s.providerId === PROVIDER;
    const physicalDevice = s.providerKind === "installed_device" && s.hasInstalledDevice && s.providerStatus === "active";
    const exactCapability = s.capabilityId === CAPABILITY && s.capabilityProvider === PROVIDER
      && s.capabilityKind === "physical_action" && s.capabilityStatus === "available";
    const exactPermission = s.permission === "present" && s.permissionStatus === "active"
      && s.permissionOperation === "request_action"
      && s.permissionOrganization === s.proposalOrganization && s.permissionEnvironment === s.proposalEnvironment
      && s.permissionMate === MATE && s.permissionProvider === PROVIDER && s.permissionCapability === CAPABILITY;
    const withinBounds = s.durationSeconds >= 1 && s.durationSeconds <= HARD_MAXIMUM;
    return sameScope && physicalDevice && exactCapability && exactPermission
      && s.selected === "exact" && withinBounds && s.purpose.trim().length > 0;
  }

  it("is eligible for approval exactly when every identity, status, permission and bound matches", () => {
    // Feature: dead-reckoning, Property 6: Physical authorization, approval binding, and single execution are inseparable
    // **Validates: Requirements 2.5, 5.5, 6.2, 6.3, 6.4, 19.10, 19.11**
    fc.assert(fc.property(scenario, (s) => {
      const { proposal, context } = build(s);
      const decision = evaluatePhysicalActionProposal(proposal, context);

      expect(decision.eligibleForApproval).toBe(everythingMatches(s));
      if (decision.eligibleForApproval) {
        expect(decision.blockedCode).toBeNull();
        expect(decision.blockedReason).toBeNull();
      } else {
        expect(decision.blockedCode).not.toBeNull();
        expect(decision.blockedReason?.trim().length ?? 0).toBeGreaterThan(0);
      }
    }), { numRuns: 2000 });
  });
});

describe("Property 8: character content stays grounded in cited facts", () => {
  type World = {
    mates: MateId[];
    facts: FactualRecordId[];
    memories: MemoryId[];
    strangers: string[];
  };

  const world = distinctUuids(12).map((ids): World => ({
    mates: ids.slice(0, 2).map(mateId),
    facts: ids.slice(2, 6).map(factualRecordId),
    memories: ids.slice(6, 9).map(memoryId),
    strangers: ids.slice(9, 12),
  }));

  const contextOf = (w: World): InterpretationValidationContext => ({
    participatingMateIds: new Set(w.mates),
    factualRecordIds: new Set(w.facts),
    memoryIds: new Set(w.memories),
  });

  const claim = (w: World): fc.Arbitrary<LabeledContent> => {
    const factCitation = fc.constantFrom(...w.facts).map((id): Citation => ({ kind: "factual_record", factualRecordId: id }));
    const memoryCitation = fc.constantFrom(...w.memories).map((id): Citation => ({ kind: "memory", memoryId: id }));
    return fc.record({
      text: nonBlank,
      label: fc.constantFrom<ContentLabel>("fact", "character_interpretation", "speculation"),
      facts: fc.array(factCitation, { maxLength: 3 }),
      memories: fc.array(memoryCitation, { maxLength: 2 }),
      extraFact: factCitation,
    }).map(({ text, label, facts, memories, extraFact }) => {
      const citations = [...facts, ...memories];
      // A fact must rest on a factual record; any claim needs at least one citation.
      const grounded = label === "fact" && facts.length === 0 ? [extraFact, ...citations] : citations;
      return { text, label, citations: grounded.length === 0 ? [extraFact] : grounded };
    });
  };

  const validCase = world.chain((w) => fc.record({
    world: fc.constant(w),
    id: uuid,
    mate: fc.constantFrom(...w.mates),
    observations: fc.subarray(w.facts, { minLength: 1 }),
    content: fc.array(claim(w), { minLength: 1, maxLength: 4 }),
  })).map(({ world: w, id, mate, observations, content }) => ({
    world: w,
    interpretation: {
      schemaVersion: 1,
      id: interpretationId(id),
      mateId: mate,
      observationIds: observations.map((fact) => observationId(fact)),
      content,
    } satisfies CharacterInterpretation,
  }));

  it("accepts grounded content unchanged and leaves the factual record set untouched", () => {
    // Feature: dead-reckoning, Property 8: Character changes remain grounded while facts remain immutable
    // **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**
    fc.assert(fc.property(validCase, ({ world: w, interpretation }) => {
      const context = contextOf(w);
      const factsBefore = [...context.factualRecordIds];
      const before = structuredClone(interpretation);

      const accepted = validateCharacterInterpretation(interpretation, context);

      expect(accepted).toEqual(before);
      expect(interpretation).toEqual(before);
      expect(Object.isFrozen(accepted)).toBe(true);
      expect([...context.factualRecordIds]).toEqual(factsBefore);
      for (const item of accepted.content) {
        expect(item.citations.length).toBeGreaterThan(0);
        if (item.label === "fact") {
          expect(item.citations.some((citation) => citation.kind === "factual_record")).toBe(true);
        }
      }
    }), RUNS);
  });

  it("rejects content from an unknown Mate or with missing, unknown or insufficient grounding", () => {
    // Feature: dead-reckoning, Property 8: Character changes remain grounded while facts remain immutable
    // **Validates: Requirements 4.1, 4.2, 4.3, 4.13, 4.14, 8.1, 8.2, 8.3**
    type Break = (interpretation: CharacterInterpretation, w: World) => CharacterInterpretation;
    const firstClaim = (interpretation: CharacterInterpretation, change: (claim: LabeledContent) => LabeledContent) => ({
      ...interpretation,
      content: [change(interpretation.content[0]!), ...interpretation.content.slice(1)],
    });
    const breakage = fc.constantFrom<Break>(
      (interpretation, w) => ({ ...interpretation, mateId: mateId(w.strangers[0]!) }),
      (interpretation) => ({ ...interpretation, observationIds: [] }),
      (interpretation, w) => ({ ...interpretation, observationIds: [observationId(w.strangers[1]!)] }),
      (interpretation) => ({ ...interpretation, content: [] }),
      (interpretation) => firstClaim(interpretation, (item) => ({ ...item, citations: [] })),
      (interpretation) => firstClaim(interpretation, (item) => ({ ...item, text: "   " })),
      (interpretation, w) => firstClaim(interpretation, (item) => ({
        ...item,
        citations: [{ kind: "factual_record", factualRecordId: factualRecordId(w.strangers[2]!) }],
      })),
      (interpretation, w) => firstClaim(interpretation, (item) => ({
        ...item,
        citations: [{ kind: "memory", memoryId: memoryId(w.strangers[2]!) }],
      })),
      (interpretation, w) => firstClaim(interpretation, (item) => ({
        ...item,
        label: "fact",
        citations: [{ kind: "memory", memoryId: w.memories[0]! }],
      })),
    );
    fc.assert(fc.property(validCase, breakage, ({ world: w, interpretation }, breakIt) => {
      expect(() => validateCharacterInterpretation(breakIt(interpretation, w), contextOf(w))).toThrow();
    }), RUNS);
  });
});
