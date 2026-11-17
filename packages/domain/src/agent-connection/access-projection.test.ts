import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  AGENT_UNAVAILABLE_CONTROLS,
  NEVER_USED_LABEL,
  OPERATION_REGISTRY,
  ProjectionRejectedError,
  SETUP_PERMISSION_CATALOG,
  accessManifestProjector,
  assertCanRegisterImplemented,
  buildMakerAccessView,
  buildMcpAccessManifest,
  createSafeProjector,
  evaluateApproval,
  guardAgentControl,
  isSafeProjector,
  lifecycleIdempotencyKey,
  nextEventSequence,
  orderSecurityEvents,
  planResubmission,
  restoreConnectionState,
  restoreFromHistory,
  validateDeviceCheckRequest,
  validateMateOnboardingDraft,
  validateSecurityHistory,
  type ApprovalBinding,
  type ConnectionState,
  type LifecycleEventKind,
  type ManifestSource,
  type ReviewRequestRecord,
  type SecurityEvent,
  type SetupPermission,
} from "../index.js";

const NOW = new Date("2026-11-14T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const CANARY = "CANARY-9f3a-secret";

const scope = Object.freeze({
  connectionId: "c0000000-0000-4000-8000-000000000001",
  organizationId: "c0000000-0000-4000-8000-000000000002",
  environmentId: "c0000000-0000-4000-8000-000000000003",
});

function source(overrides: Partial<ManifestSource> = {}): ManifestSource {
  return {
    connectionId: scope.connectionId,
    agentName: "Test agent",
    worldId: scope.environmentId,
    worldName: "Cottage",
    storedState: "active",
    latestStateEvent: "connection_activated",
    createdAt: new Date(NOW.getTime() - HOUR),
    credentialExpiresAt: new Date(NOW.getTime() + HOUR),
    revokedAt: null,
    lastSuccessfulUseAt: null,
    permissions: ["inspect_registry"],
    ownerRole: "administrator",
    ...overrides,
  };
}

function event(
  sequence: number,
  eventKind: LifecycleEventKind,
  eventTime: Date,
  overrides: Partial<SecurityEvent> = {},
): SecurityEvent {
  return {
    id: `e0000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    ...scope,
    sequence,
    eventTime: eventTime.toISOString(),
    eventKind,
    actorKind: "interactive_user",
    actorId: null,
    outcomeCategory: "ok",
    lifecycleVersion: 1,
    idempotencyKey: `k${sequence}`,
    ...overrides,
  };
}

const MANIFEST_KEYS = [
  "approvalsGranted", "agentName", "connectionId", "createdAt", "credentialExpiresAt",
  "generatedAt", "lastSuccessfulUseAt", "lastSuccessfulUseLabel", "permissions",
  "revokedAt", "state", "world",
].sort();

describe("Access Manifest examples", () => {
  it("says Never used only when there is no last successful use, and keeps the timestamp otherwise", () => {
    const never = buildMcpAccessManifest(source(), NOW);
    expect(never.status === "available" && never.value.lastSuccessfulUseLabel).toBe(NEVER_USED_LABEL);
    const used = new Date(NOW.getTime() - 5_000);
    const after = buildMcpAccessManifest(source({ lastSuccessfulUseAt: used }), NOW);
    expect(after.status === "available" && after.value.lastSuccessfulUseAt).toBe(used.toISOString());
    expect(after.status === "available" && after.value.lastSuccessfulUseLabel).not.toBe(NEVER_USED_LABEL);
  });

  it("reports every grant as granted, four setup ones available, two not built and the read ones available, and approves nothing", () => {
    const result = buildMcpAccessManifest(source({ permissions: [...SETUP_PERMISSION_CATALOG] }), NOW);
    expect(result.status).toBe("available");
    if (result.status === "available") {
      expect(Object.fromEntries(result.value.permissions.map((p) => [p.id, p.availability]))).toEqual({
        inspect_world_setup: "implemented", inspect_registry: "implemented", draft_device_model: "unavailable",
        draft_device_setup: "implemented", draft_mate_onboarding: "implemented", request_device_check: "unavailable",
        read_channel: "implemented", read_diagnostics: "implemented", see_pictures: "implemented",
      });
      expect(result.value.permissions.every((p) => p.grant === "granted")).toBe(true);
      expect(result.value.approvalsGranted).toBe(false);
    }
  });

  it("is unavailable, not Active, when the state cannot be reconciled or a permission is unknown", () => {
    expect(buildMcpAccessManifest(source({ latestStateEvent: "connection_revoked" }), NOW))
      .toEqual({ status: "unavailable", reason: "state_mismatch" });
    expect(buildMcpAccessManifest(source({ storedState: "paused" }), NOW))
      .toEqual({ status: "unavailable", reason: "unknown_state" });
    expect(buildMcpAccessManifest(source({ permissions: ["inspect_registry", "*"] }), NOW))
      .toEqual({ status: "unavailable", reason: "unknown_permission" });
  });

  it("shows an Active connection past its expiry as Expired", () => {
    const result = buildMcpAccessManifest(
      source({ credentialExpiresAt: new Date(NOW.getTime()) }),
      NOW,
    );
    expect(result.status === "available" && result.value.state).toBe("expired");
  });

  it("adds owner, control and ordered history to the maker view only", () => {
    const events = [
      event(2, "connection_activated", new Date(NOW.getTime() - 1000)),
      event(1, "connection_created", new Date(NOW.getTime() - 1000)),
    ];
    const view = buildMakerAccessView(
      {
        source: source(),
        events,
        organizationId: scope.organizationId,
        ownerUserId: "u1",
        ownerDisplayName: null,
        viewerIsAdministrator: true,
      },
      NOW,
    );
    expect(view.status).toBe("available");
    if (view.status === "available") {
      expect(view.value.securityEvents.map((e) => e.sequence)).toEqual([1, 2]);
      expect(view.value.revocationControlAvailable).toBe(true);
      expect(view.value.owner.userId).toBe("u1");
    }
    const mcp = buildMcpAccessManifest(source(), NOW);
    expect(mcp.status === "available" && Object.keys(mcp.value).sort()).toEqual(MANIFEST_KEYS);
  });

  it("offers no revocation control to a non-administrator or on an inactive connection", () => {
    const base = {
      source: source(),
      events: [event(1, "connection_created", NOW), event(2, "connection_activated", NOW)],
      organizationId: scope.organizationId,
      ownerUserId: "u1",
      ownerDisplayName: null,
    };
    const asOwner = buildMakerAccessView({ ...base, viewerIsAdministrator: false }, NOW);
    expect(asOwner.status === "available" && asOwner.value.revocationControlAvailable).toBe(false);
    const revoked = buildMakerAccessView(
      {
        ...base,
        source: source({ storedState: "revoked", latestStateEvent: "connection_revoked", revokedAt: NOW }),
        events: [...base.events, event(3, "connection_revoked", NOW)],
        viewerIsAdministrator: true,
      },
      NOW,
    );
    expect(revoked.status === "available" && revoked.value.revocationControlAvailable).toBe(false);
  });
});

describe("Access Manifest properties", () => {
  const permissionsArb = fc.subarray([...SETUP_PERMISSION_CATALOG], { minLength: 1 });
  const availabilityArb = fc.dictionary(
    fc.constantFrom(...SETUP_PERMISSION_CATALOG),
    fc.constantFrom("implemented" as const, "unavailable" as const),
  );
  const lastUseArb = fc.option(
    fc.integer({ min: 1, max: 10 * HOUR }).map((ms) => new Date(NOW.getTime() - ms)),
    { nil: null },
  );
  const canaryFields = fc.record({
    credential: fc.constant(CANARY),
    lookupId: fc.constant(`${CANARY}-lookup`),
    keyedDigest: fc.constant(`${CANARY}-digest`),
    unrelatedWorld: fc.constant({ name: CANARY }),
    membership: fc.constant([{ user: CANARY }]),
  });

  // Feature: agent-world-permissions, Property 5: Access Manifests are current, connection-local, and authority-neutral
  // Validates: Requirements 2.30, 2.31, 2.40, 2.41, 4.2, 4.3, 4.6, 4.7, 4.8, 4.9, 4.10, 4.12
  it("projects the latest state for exactly this connection, with grants apart from availability and no canary", () => {
    fc.assert(
      fc.property(permissionsArb, availabilityArb, lastUseArb, canaryFields, fc.boolean(), (granted, available, lastUse, extras, expired) => {
        const expiresAt = new Date(NOW.getTime() + (expired ? -1000 : HOUR));
        const withExtras = { ...source({ permissions: granted, lastSuccessfulUseAt: lastUse, credentialExpiresAt: expiresAt }), ...extras };
        const result = buildMcpAccessManifest(
          withExtras,
          NOW,
          (permission) => available[permission] ?? "unavailable",
        );
        expect(result.status).toBe("available");
        if (result.status !== "available") return;
        const manifest = result.value;

        expect(Object.keys(manifest).sort()).toEqual(MANIFEST_KEYS);
        expect(manifest.connectionId).toBe(scope.connectionId);
        expect(manifest.generatedAt).toBe(NOW.toISOString());
        expect(manifest.state).toBe(expired ? "expired" : "active");
        expect(manifest.approvalsGranted).toBe(false);
        expect(manifest.lastSuccessfulUseLabel === NEVER_USED_LABEL).toBe(lastUse === null);
        expect(manifest.lastSuccessfulUseAt).toBe(lastUse === null ? null : lastUse.toISOString());
        expect(manifest.permissions.map((p) => p.id)).toEqual(
          SETUP_PERMISSION_CATALOG.filter((id) => granted.includes(id)),
        );
        for (const grant of manifest.permissions) {
          expect(grant.grant).toBe("granted");
          expect(grant.availability).toBe(available[grant.id] ?? "unavailable");
        }
        expect(JSON.stringify(manifest)).not.toContain(CANARY);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: agent-world-permissions, Property 5: Access Manifests are current, connection-local, and authority-neutral
  // Validates: Requirements 2.30, 2.31, 2.40, 2.41, 4.2, 4.3, 4.6, 4.7, 4.8, 4.9, 4.10, 4.12
  it("keeps the maker view's history for this connection only and in time-then-sequence order", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        (offsets, admin) => {
          const events = [
            event(1, "connection_created", new Date(NOW.getTime() - 10_000)),
            event(2, "connection_activated", new Date(NOW.getTime() - 10_000)),
            ...offsets.map((offset, index) =>
              event(3 + index, "request_denied", new Date(NOW.getTime() - 9_000 + offset * 1000))),
          ];
          const shuffled = [...events].reverse();
          const view = buildMakerAccessView(
            {
              source: source(),
              events: shuffled,
              organizationId: scope.organizationId,
              ownerUserId: "u1",
              ownerDisplayName: null,
              viewerIsAdministrator: admin,
            },
            NOW,
          );
          expect(view.status).toBe("available");
          if (view.status !== "available") return;
          const ordered = view.value.securityEvents;
          expect(ordered).toHaveLength(events.length);
          for (let i = 1; i < ordered.length; i += 1) {
            const a = ordered[i - 1]!;
            const b = ordered[i]!;
            const dt = Date.parse(a.eventTime) - Date.parse(b.eventTime);
            expect(dt < 0 || (dt === 0 && a.sequence < b.sequence)).toBe(true);
          }
          expect(view.value.revocationControlAvailable).toBe(admin);
          expect(ordered.every((e) => e.connectionId === scope.connectionId)).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("Review Request contract", () => {
  const record: ReviewRequestRecord = {
    id: "r1",
    connectionId: "c1",
    environmentId: "w1",
    originatingOperation: "draft_device_setup",
    affectedTargets: [{ kind: "device", id: "d1" }],
    currentValues: { name: "old", nested: { a: 1 } },
    proposedValues: { name: "new", nested: { a: 2 } },
    revision: 3,
    digest: "digest-3",
    status: "awaiting_decision",
  };
  const binding = (r: ReviewRequestRecord): ApprovalBinding => ({
    reviewRequestId: r.id,
    connectionId: r.connectionId,
    environmentId: r.environmentId,
    originatingOperation: r.originatingOperation,
    affectedTargets: r.affectedTargets,
    currentValues: r.currentValues,
    proposedValues: r.proposedValues,
    revision: r.revision,
    digest: r.digest,
  });

  it("applies an approval only when everything shown still matches, whatever the key order", () => {
    expect(evaluateApproval(binding(record), record)).toEqual({ effect: "apply" });
    const reordered = { ...binding(record), proposedValues: { nested: { a: 2 }, name: "new" } };
    expect(evaluateApproval(reordered, record)).toEqual({ effect: "apply" });
  });

  it("applies nothing for a missing, superseded, approved or declined request", () => {
    expect(evaluateApproval(binding(record), null)).toEqual({ effect: "none", reason: "not_found" });
    for (const status of ["superseded", "approved", "declined"] as const) {
      expect(evaluateApproval(binding(record), { ...record, status }))
        .toEqual({ effect: "none", reason: "not_awaiting_decision" });
    }
  });

  it("accepts exactly one new Mate with the web form's fields, and one device with one capability", () => {
    const good = { name: "  Pip ", identitySummary: "A porch light.", traits: ["dry", "patient"], deviceId: "65000000-0000-4000-8000-000000000021" };
    const parsed = validateMateOnboardingDraft(good);
    expect(parsed.ok && parsed.value).toEqual({ name: "Pip", identitySummary: "A porch light.", traits: ["dry", "patient"], deviceId: good.deviceId });
    const bare = validateMateOnboardingDraft({ name: "Pip", identitySummary: "A porch light." });
    expect(bare.ok && bare.value).toMatchObject({ traits: [], deviceId: null });
    for (const bad of [
      null,
      [],
      { name: "Pip" },
      { ...good, mateId: "existing" },
      { ...good, continuity: {} },
      { ...good, memories: [] },
      { ...good, name: "" },
      { ...good, name: "x".repeat(41) },
      { ...good, identitySummary: "x".repeat(301) },
      { ...good, traits: ["a", "b", "c", "d", "e", "f", "g"] },
      { ...good, traits: ["x".repeat(31)] },
      { ...good, traits: "dry" },
      { ...good, deviceId: "not-a-uuid" },
      { newMates: [{ displayName: "Pip", profile: {} }] },
    ]) {
      expect(validateMateOnboardingDraft(bad).ok).toBe(false);
    }
    expect(validateDeviceCheckRequest({ installedDeviceId: "d1", capabilityId: "c1" }).ok).toBe(true);
    for (const bad of [
      null,
      { installedDeviceId: "d1" },
      { installedDeviceId: ["d1", "d2"], capabilityId: "c1" },
      { installedDeviceId: "d1", capabilityId: ["c1", "c2"] },
      { installedDeviceId: "d1", capabilityId: "c1", approve: true },
      { installedDeviceId: "d1", capabilityId: "c1", execute: true },
      { installedDeviceId: "", capabilityId: "c1" },
    ]) {
      expect(validateDeviceCheckRequest(bad).ok).toBe(false);
    }
  });

  // Feature: agent-world-permissions, Property 6: Agent proposals cannot approve themselves and stale approval has no effect
  // Validates: Requirements 6.1, 6.2, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.11, 6.13, 6.14
  it("rejects every bound-field mutation, creates no replacement, and denies every agent control", () => {
    const mutations: Array<(b: ApprovalBinding) => ApprovalBinding> = [
      (b) => ({ ...b, reviewRequestId: `${b.reviewRequestId}x` }),
      (b) => ({ ...b, connectionId: `${b.connectionId}x` }),
      (b) => ({ ...b, environmentId: `${b.environmentId}x` }),
      (b) => ({ ...b, originatingOperation: "request_device_check" }),
      (b) => ({ ...b, affectedTargets: [...b.affectedTargets, { kind: "device", id: "d2" }] }),
      (b) => ({ ...b, currentValues: { name: "other" } }),
      (b) => ({ ...b, proposedValues: { name: "other" } }),
      (b) => ({ ...b, revision: b.revision + 1 }),
      (b) => ({ ...b, digest: `${b.digest}x` }),
    ];
    fc.assert(
      fc.property(
        fc.constantFrom(...mutations),
        fc.constantFrom(...AGENT_UNAVAILABLE_CONTROLS, "unknown_control", ""),
        fc.boolean(),
        (mutate, control, viaOrigin) => {
          // Protected state, and a count of replacement requests, must not move.
          const protectedState = { setup: { name: "old" }, mates: ["Moulder"], checks: 0, replacements: 0 };
          const before = structuredClone(protectedState);

          const stale = evaluateApproval(mutate(binding(record)), record);
          expect(stale.effect).toBe("none");

          let effectRan = false;
          const denial = guardAgentControl(control, () => {
            effectRan = true;
            protectedState.setup.name = "changed";
            protectedState.checks += 1;
          });
          expect(denial).toEqual({ allowed: false, code: "control_unavailable" });
          expect(effectRan).toBe(false);

          // A replacement is possible only through a fresh submission by the originating operation.
          const plan = planResubmission(record, {
            connectionId: record.connectionId,
            environmentId: record.environmentId,
            originatingOperation: record.originatingOperation,
            viaOriginatingOperation: viaOrigin,
          });
          expect(plan !== null).toBe(viaOrigin);
          expect(planResubmission(record, {
            connectionId: record.connectionId,
            environmentId: record.environmentId,
            originatingOperation: "draft_device_model",
            viaOriginatingOperation: true,
          })).toBeNull();

          expect(protectedState).toEqual(before);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("Setup Safe Projection", () => {
  const projector = createSafeProjector<{ id: string; devices: readonly { name: string }[] }>("inspect_world_setup", {
    id: "string",
    devices: { array: { object: { name: "string" } }, maxItems: 20 },
  });
  const sensitiveKeys = fc.constantFrom(
    "password", "secretRef", "rtspUrl", "privateAddress", "signedUrl", "installDetails",
    "providerConfig", "credential", "txContext", "alias_name", "ref",
  );
  const junk = fc.letrec((tie) => ({
    value: fc.oneof(
      { depthSize: "small" },
      fc.constant(CANARY),
      fc.constant({ nested: CANARY }),
      fc.array(tie("value"), { maxLength: 2 }),
      fc.dictionary(sensitiveKeys, tie("value"), { maxKeys: 3 }),
    ),
  })).value;

  // Feature: agent-world-permissions, Property 8: Setup-safe projections contain only operation-allowlisted fields
  // Validates: Requirements 4.10, 7.16, 7.17, 8.9
  it("returns only declared fields whatever sensitive aliases the source carries", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ name: fc.string({ maxLength: 12 }), extras: fc.dictionary(sensitiveKeys, junk, { maxKeys: 4 }) }),
          { maxLength: 6 },
        ),
        fc.dictionary(sensitiveKeys, junk, { maxKeys: 5 }),
        (devices, topExtras) => {
          const aggregate = {
            ...topExtras,
            id: "world-1",
            devices: devices.map((d) => ({ ...d.extras, name: d.name })),
          };
          const out = projector(aggregate);
          expect(Object.keys(out).sort()).toEqual(["devices", "id"]);
          for (const device of out.devices) {
            expect(Object.keys(device)).toEqual(["name"]);
          }
          expect(JSON.stringify(out)).not.toContain(CANARY);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("rejects a source of the wrong shape whole, without echoing its values", () => {
    const bad: unknown[] = [
      null,
      "text",
      [],
      { id: "w", devices: "nope" },
      { id: 5, devices: [] },
      { id: "w" },
      { id: "w", devices: [{ name: 1 }] },
      { id: "w", devices: Array.from({ length: 21 }, () => ({ name: "x" })) },
      Object.create({ id: "w", devices: [] }),
      new (class Box { id = "w"; devices = []; })(),
      Object.defineProperty({ devices: [] }, "id", { get: () => CANARY, enumerable: true }),
    ];
    for (const source of bad) {
      let error: unknown;
      try {
        projector(source);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ProjectionRejectedError);
      expect(String((error as Error).message)).not.toContain(CANARY);
    }
  });

  it("builds the introspection manifest only from its own allowlist", () => {
    const built = buildMcpAccessManifest(source(), NOW);
    expect(built.status).toBe("available");
    expect(() => accessManifestProjector({ ...(built as { value: object }).value, credential: CANARY }))
      .not.toThrow();
    expect(JSON.stringify(accessManifestProjector({ ...(built as { value: object }).value, credential: CANARY })))
      .not.toContain(CANARY);
  });

  it("refuses to mark an operation Implemented without its own projector", () => {
    // inspect_registry now has its own projector, so give the copy a stub to stand for an operation without one.
    const stub = () => { throw new Error("no projector yet"); };
    const definition = { ...OPERATION_REGISTRY.get("inspect_registry")!, availability: "unavailable" as const, projectSafeResponse: stub };
    expect(() => assertCanRegisterImplemented(definition)).not.toThrow();
    expect(() => assertCanRegisterImplemented({ ...definition, availability: "implemented" })).toThrow(/projector/u);
    const own = createSafeProjector("inspect_registry", { id: "string" });
    expect(isSafeProjector(own)).toBe(true);
    expect(isSafeProjector(() => ({}))).toBe(false);
    expect(() => assertCanRegisterImplemented({ ...definition, availability: "implemented", projectSafeResponse: own })).not.toThrow();
    const otherOperation = createSafeProjector("inspect_world_setup", { id: "string" });
    expect(() => assertCanRegisterImplemented({ ...definition, availability: "implemented", projectSafeResponse: otherOperation })).toThrow(/projector/u);
  });
});

describe("Security history", () => {
  type Command = "rotate" | "deny" | "revoke" | "expire" | "revoke_again";

  /** A reference reducer, written apart from the code under test. */
  function reference(commands: readonly { command: Command; offset: number }[]) {
    const events: SecurityEvent[] = [
      event(1, "connection_created", new Date(NOW.getTime() - 10 * HOUR)),
      event(2, "connection_activated", new Date(NOW.getTime() - 10 * HOUR)),
    ];
    let state: ConnectionState = "active";
    let sequence = 2;
    for (const { command, offset } of commands) {
      const time = new Date(NOW.getTime() - 9 * HOUR + offset * 1000);
      const add = (kind: LifecycleEventKind) => {
        sequence += 1;
        events.push(event(sequence, kind, time, { idempotencyKey: lifecycleIdempotencyKey(sequence, kind) }));
      };
      if (state !== "active") {
        // Revoked and Expired are absorbing: later lifecycle commands change nothing.
        continue;
      }
      if (command === "rotate") add("credential_rotated");
      if (command === "deny") add("request_denied");
      if (command === "revoke") { add("connection_revoked"); state = "revoked"; }
      if (command === "expire") { add("connection_expired"); state = "expired"; }
    }
    return { events, state };
  }

  const commandsArb = fc.array(
    fc.record({
      command: fc.constantFrom<Command>("rotate", "deny", "revoke", "expire", "revoke_again"),
      offset: fc.integer({ min: 0, max: 3 }),
    }),
    { maxLength: 12 },
  );

  // Feature: agent-world-permissions, Property 9: Security history and restored lifecycle are ordered, scope-bound, and fail-closed
  // Validates: Requirements 5.4, 5.5, 5.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.16, 8.17, 8.18, 8.19, 8.20, 8.21
  it("restores the reference state from any order of events, applies the expiry guard, and fails closed", () => {
    fc.assert(
      fc.property(commandsArb, fc.boolean(), fc.integer({ min: 0, max: 100 }), (commands, pastExpiry, seed) => {
        const { events, state } = reference(commands);
        const expiresAt = new Date(NOW.getTime() + (pastExpiry ? -1 : HOUR));
        const shuffled = [...events].sort((a, b) => ((a.sequence * 7 + seed) % 13) - ((b.sequence * 7 + seed) % 13));

        // Restoration agrees with the reference, with the expiry guard on top.
        const expected = state === "active" && pastExpiry ? "expired" : state;
        expect(restoreFromHistory(scope, shuffled, state, expiresAt, NOW)).toEqual({ ok: true, value: expected });

        // Presentation order: time, then sequence; sequences strictly unique and increasing.
        const ordered = orderSecurityEvents(events);
        for (let i = 1; i < ordered.length; i += 1) {
          const a = ordered[i - 1]!;
          const b = ordered[i]!;
          const dt = Date.parse(a.eventTime) - Date.parse(b.eventTime);
          expect(dt < 0 || (dt === 0 && a.sequence < b.sequence)).toBe(true);
        }
        expect(nextEventSequence(events)).toBe(events.length + 1);
        expect(new Set(events.map((e) => e.idempotencyKey)).size).toBe(events.length);

        // Exactly one event per lifecycle transition, however often a command repeats.
        expect(events.filter((e) => e.eventKind === "connection_revoked").length).toBeLessThanOrEqual(1);
        expect(events.filter((e) => e.eventKind === "connection_expired").length).toBeLessThanOrEqual(1);

        // Every way the history or state can be wrong denies.
        const otherState: ConnectionState = state === "active" ? "revoked" : "active";
        expect(restoreFromHistory(scope, events, otherState, expiresAt, NOW)).toMatchObject({ ok: false, reason: "state_mismatch" });
        for (const unknown of ["paused", "", null, 7, "ACTIVE"]) {
          expect(restoreFromHistory(scope, events, unknown, expiresAt, NOW)).toMatchObject({ ok: false, reason: "unknown_state" });
        }
        expect(restoreFromHistory({ ...scope, environmentId: "other" }, events, state, expiresAt, NOW))
          .toMatchObject({ ok: false, reason: "wrong_scope" });
        expect(validateSecurityHistory(scope, [...events, { ...events[0]!, idempotencyKey: "different" }]))
          .toMatchObject({ ok: false, reason: "duplicate_sequence" });
        expect(validateSecurityHistory(scope, [...events, { ...events[0]!, sequence: 999 }]))
          .toMatchObject({ ok: false, reason: "duplicate_idempotency_key" });
        expect(validateSecurityHistory(scope, [{ ...events[0]!, eventKind: "mystery" as LifecycleEventKind }]))
          .toMatchObject({ ok: false, reason: "unknown_event_kind" });
        expect(restoreFromHistory(scope, [], state, expiresAt, NOW)).toMatchObject({ ok: false, reason: "no_state_event" });
      }),
      { numRuns: 200 },
    );
  });

  it("refuses a history where Active follows Revoked, and an event kind outside the state-bearing three", () => {
    const history = [
      event(1, "connection_created", NOW),
      event(2, "connection_activated", NOW),
      event(3, "connection_revoked", NOW),
      event(4, "connection_activated", NOW),
    ];
    expect(restoreFromHistory(scope, history, "active", new Date(NOW.getTime() + HOUR), NOW))
      .toMatchObject({ ok: false, reason: "revoked_not_absorbing" });
    expect(restoreConnectionState({
      storedState: "active",
      expiresAt: new Date(NOW.getTime() + HOUR),
      latestStateEvent: "credential_rotated",
      now: NOW,
    })).toMatchObject({ ok: false, reason: "unknown_event_kind" });
    expect(() => nextEventSequence([{ sequence: 0 }])).toThrow(RangeError);
  });
});

describe("Unavailable permissions in the registry", () => {
  it("reports only the four built setup permissions as implemented, plus the read ones", () => {
    const result = buildMcpAccessManifest(
      source({ permissions: [...SETUP_PERMISSION_CATALOG] as SetupPermission[] }),
      NOW,
    );
    expect(result.status === "available" && result.value.permissions.filter((p) => p.availability === "implemented").map((p) => p.id))
      .toEqual(["inspect_world_setup", "inspect_registry", "draft_device_setup", "draft_mate_onboarding", "read_channel", "read_diagnostics", "see_pictures"]);
  });
});
