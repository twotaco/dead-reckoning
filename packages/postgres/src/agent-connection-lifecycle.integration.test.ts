/**
 * Integration tests for direct Agent Connection creation and the credential
 * lifecycle (task group 3). They run only when POSTGRES_TEST_DATABASE_URL points
 * at an isolated PostgreSQL with every migration applied. All writes go through
 * the non-owner dead_reckoning_runtime role.
 */

import { randomBytes, randomUUID } from "node:crypto";
import fc from "fast-check";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  AgentConnectionService,
  type AgentSession,
} from "./agent-connection-service.js";
import {
  createCredentialPepper,
  generateCredential,
  parseCredential,
  verifyCredentialDigest,
  type GeneratedCredential,
} from "./agent-credential.js";
import { PgTenantTransactionRunner, type TenantTransactionRunner } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "61000000-0000-4000-8000-000000000001",
  environment: "61000000-0000-4000-8000-000000000002",
  admin: "61000000-0000-4000-8000-000000000003",
  observer: "61000000-0000-4000-8000-000000000004",
  organization2: "61000000-0000-4000-8000-000000000011",
  environment2: "61000000-0000-4000-8000-000000000012",
  admin2: "61000000-0000-4000-8000-000000000013",
});

const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const HOUR = 60 * 60 * 1000;
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

async function removeFixture(pool: Pool): Promise<void> {
  for (const org of [ids.organization, ids.organization2]) {
    for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
      await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [org]);
    }
  }
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.admin, ids.observer, ids.admin2]]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [[ids.organization, ids.organization2]]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Lifecycle Org 1'), ($2, 'Lifecycle Org 2')", [ids.organization, ids.organization2]);
  await pool.query(
    "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Lifecycle World 1'), ($3, $4, 'Lifecycle World 2')",
    [ids.environment, ids.organization, ids.environment2, ids.organization2],
  );
  await pool.query(
    "INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'lifecycle-admin'), ($2, 'lifecycle-observer'), ($3, 'lifecycle-admin-2')",
    [ids.admin, ids.observer, ids.admin2],
  );
  await pool.query(
    `INSERT INTO app.membership (organization_id, user_id, role) VALUES
       ($1, $2, 'administrator'), ($1, $3, 'observer'), ($4, $5, 'administrator')`,
    [ids.organization, ids.admin, ids.observer, ids.organization2, ids.admin2],
  );
}

async function clearConnections(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.organization2]]);
  }
}

/** Fails the nth call to one repository method, to test all-or-nothing writes. */
function failingRunner(real: TenantTransactionRunner, method: string, nth = 1): TenantTransactionRunner {
  return {
    run: (context, operation) => real.run(context, (repositories) => {
      let calls = 0;
      const target = repositories.agentConnections as unknown as Record<string, unknown>;
      const proxy = new Proxy(target, {
        get(object, property) {
          const value = object[property as string];
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (property === method && ++calls === nth) {
              return Promise.reject(new Error(`injected failure in ${method}`));
            }
            return (value as (...a: unknown[]) => unknown).apply(object, args);
          };
        },
      });
      return operation({ ...repositories, agentConnections: proxy as never });
    }),
  };
}

describePostgres("Agent Connection creation and credential lifecycle", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const runner = new PgTenantTransactionRunner(pool);
  let clock = new Date();
  const now = () => clock;
  const service = new AgentConnectionService({ runner, pepper, now });

  const counts = async (connectionId: string) => {
    const [credentials, events, grants] = await Promise.all([
      pool.query("SELECT count(*)::int AS n FROM app.agent_credential WHERE connection_id = $1", [connectionId]),
      pool.query("SELECT count(*)::int AS n FROM app.agent_security_event WHERE connection_id = $1", [connectionId]),
      pool.query("SELECT count(*)::int AS n FROM app.agent_connection_permission WHERE connection_id = $1", [connectionId]),
    ]);
    return { credentials: credentials.rows[0].n, events: events.rows[0].n, grants: grants.rows[0].n };
  };
  const totalConnections = async () =>
    (await pool.query("SELECT count(*)::int AS n FROM app.agent_connection WHERE organization_id = ANY($1::uuid[])", [[ids.organization, ids.organization2]])).rows[0].n as number;

  const newInput = (overrides: Record<string, unknown> = {}) => ({
    setupSubmissionId: randomUUID(),
    agentName: "  Kiro helper  ",
    environmentId: ids.environment,
    permissions: ["inspect_registry", "inspect_world_setup", "inspect_registry"],
    credentialExpiresAt: new Date(clock.getTime() + HOUR),
    ...overrides,
  });

  beforeAll(async () => {
    await createFixture(pool);
  });
  beforeEach(async () => {
    await clearConnections(pool);
    clock = new Date();
  });
  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  it("creates one Active connection with exact grants, one credential row and two ordered events", async () => {
    const input = newInput();
    const delivery = await service.create(adminSession, input);
    const raw = delivery.credential!.consume();

    expect(delivery.connection).toMatchObject({
      name: "Kiro helper",
      state: "active",
      ownerUserId: ids.admin,
      organizationId: ids.organization,
      environmentId: ids.environment,
      permissions: ["inspect_registry", "inspect_world_setup"],
      credentialGeneration: 1,
      lastSuccessfulUseAt: null,
    });
    expect(delivery.connection.credentialExpiresAt).toBe(input.credentialExpiresAt.toISOString());

    const id = delivery.connection.connectionId;
    expect(await counts(id)).toEqual({ credentials: 1, events: 2, grants: 2 });
    const events = await pool.query("SELECT sequence, event_kind, actor_kind, actor_id FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id]);
    expect(events.rows).toEqual([
      { sequence: 1, event_kind: "connection_created", actor_kind: "interactive_user", actor_id: ids.admin },
      { sequence: 2, event_kind: "connection_activated", actor_kind: "interactive_user", actor_id: ids.admin },
    ]);

    // The stored digest matches the raw credential, and the raw secret is stored nowhere.
    const stored = await pool.query("SELECT lookup_id, keyed_digest, route_binding FROM app.agent_credential WHERE connection_id = $1", [id]);
    const parsed = parseCredential(raw)!;
    expect(stored.rows[0].route_binding).toBe("/mcp");
    expect(stored.rows[0].lookup_id).toBe(parsed.lookupId);
    expect(verifyCredentialDigest(pepper, parsed, stored.rows[0].keyed_digest)).toBe(true);
    for (const table of ["agent_connection", "agent_connection_permission", "agent_credential", "agent_security_event"]) {
      const dump = await pool.query(`SELECT t::text AS row FROM app.${table} t WHERE organization_id = $1`, [ids.organization]);
      expect(JSON.stringify(dump.rows)).not.toContain(parsed.secret);
    }
    expect(() => delivery.credential!.consume()).toThrow();
  });

  it("returns committed metadata without a secret on retry and creates nothing more", async () => {
    const input = newInput();
    const first = await service.create(adminSession, input);
    const retry = await service.create(adminSession, input);
    expect(retry.credential).toBeNull();
    expect(retry.connection.connectionId).toBe(first.connection.connectionId);
    expect(await totalConnections()).toBe(1);
    expect(await counts(first.connection.connectionId)).toEqual({ credentials: 1, events: 2, grants: 2 });
  });

  it("denies a non-administrator, a foreign Organization and a foreign World, and persists nothing", async () => {
    await expect(service.create({ userId: ids.observer, organizationId: ids.organization }, newInput())).rejects.toMatchObject({ code: "authority_denied" });
    await expect(service.create({ userId: ids.admin2, organizationId: ids.organization }, newInput())).rejects.toMatchObject({ code: "authority_denied" });
    await expect(service.create(adminSession, newInput({ environmentId: ids.environment2 }))).rejects.toMatchObject({ code: "authority_denied" });
    await expect(service.create(adminSession, newInput({ environmentId: randomUUID() }))).rejects.toMatchObject({ code: "authority_denied" });
    expect(await totalConnections()).toBe(0);
  });

  it("does not let another Organization's submission id reveal or return a connection", async () => {
    const input = newInput();
    await service.create(adminSession, input);
    await expect(
      service.create({ userId: ids.admin2, organizationId: ids.organization2 }, { ...input, environmentId: ids.environment2 }),
    ).rejects.toMatchObject({ code: "submission_conflict" });
    expect(await totalConnections()).toBe(1);
  });

  it.each([
    ["insertConnection", 1],
    ["insertPermissions", 1],
    ["insertCredential", 1],
    ["insertSecurityEvent", 1],
    ["insertSecurityEvent", 2],
    ["readMetadata", 1],
  ])("rolls back everything and reveals nothing when %s #%i fails during creation", async (method, nth) => {
    const captured: GeneratedCredential[] = [];
    const failing = new AgentConnectionService({
      runner: failingRunner(runner, method, nth),
      pepper,
      now,
      generate: (p) => {
        const generated = generateCredential(p);
        captured.push(generated);
        return generated;
      },
    });
    await expect(failing.create(adminSession, newInput())).rejects.toThrow(/injected failure/);
    expect(await totalConnections()).toBe(0);
    expect((await pool.query("SELECT count(*)::int AS n FROM app.agent_credential WHERE organization_id = $1", [ids.organization])).rows[0].n).toBe(0);
    expect((await pool.query("SELECT count(*)::int AS n FROM app.agent_security_event WHERE organization_id = $1", [ids.organization])).rows[0].n).toBe(0);
    expect(captured[0]!.holder.available).toBe(false);
  });

  describe("rotation", () => {
    const rotateInput = (connectionId: string, overrides: Record<string, unknown> = {}) => ({
      connectionId,
      environmentId: ids.environment,
      rotationRequestId: randomUUID(),
      credentialExpiresAt: new Date(clock.getTime() + 2 * HOUR),
      ...overrides,
    });

    it("invalidates every prior generation, keeps identity, grants and last use, and writes one event", async () => {
      const created = await service.create(adminSession, newInput());
      const oldRaw = created.credential!.consume();
      const id = created.connection.connectionId;
      const lastUse = new Date(clock.getTime() + 1000);
      await pool.query("UPDATE app.agent_connection SET last_successful_use_at = $2 WHERE id = $1", [id, lastUse]);

      clock = new Date(clock.getTime() + 5000);
      const input = rotateInput(id);
      const rotated = await service.rotate(adminSession, input);
      const newRaw = rotated.credential!.consume();

      expect(rotated.connection).toMatchObject({
        connectionId: id,
        name: "Kiro helper",
        ownerUserId: ids.admin,
        environmentId: ids.environment,
        permissions: ["inspect_registry", "inspect_world_setup"],
        credentialGeneration: 2,
        lastSuccessfulUseAt: lastUse.toISOString(),
        state: "active",
      });
      expect(rotated.connection.credentialExpiresAt).toBe(input.credentialExpiresAt.toISOString());

      const rows = await pool.query("SELECT generation, lookup_id, keyed_digest, invalidated_at FROM app.agent_credential WHERE connection_id = $1 ORDER BY generation", [id]);
      expect(rows.rows).toHaveLength(2);
      expect(rows.rows[0].invalidated_at).not.toBeNull();
      expect(rows.rows[1].invalidated_at).toBeNull();
      expect(verifyCredentialDigest(pepper, parseCredential(newRaw)!, rows.rows[1].keyed_digest)).toBe(true);
      expect(verifyCredentialDigest(pepper, parseCredential(oldRaw)!, rows.rows[1].keyed_digest)).toBe(false);
      const events = await pool.query("SELECT sequence, event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id]);
      expect(events.rows.map((r) => r.event_kind)).toEqual(["connection_created", "connection_activated", "credential_rotated"]);

      // A retry of the same request returns metadata only and changes nothing.
      const retry = await service.rotate(adminSession, input);
      expect(retry.credential).toBeNull();
      expect(retry.connection.credentialGeneration).toBe(2);
      expect((await counts(id)).credentials).toBe(2);
      expect((await counts(id)).events).toBe(3);
    });

    it.each([
      ["invalidateCredentials", 1],
      ["insertCredential", 1],
      ["setConnectionAfterRotation", 1],
      ["insertSecurityEvent", 1],
    ])("keeps the prior credential and reveals nothing when %s fails during rotation", async (method, nth) => {
      const created = await service.create(adminSession, newInput());
      created.credential!.consume();
      const id = created.connection.connectionId;
      const before = await pool.query("SELECT expires_at, lifecycle_version FROM app.agent_connection WHERE id = $1", [id]);
      const beforeCounts = await counts(id);
      const captured: GeneratedCredential[] = [];
      const failing = new AgentConnectionService({
        runner: failingRunner(runner, method, nth),
        pepper,
        now,
        generate: (p) => {
          const generated = generateCredential(p);
          captured.push(generated);
          return generated;
        },
      });
      await expect(failing.rotate(adminSession, rotateInput(id))).rejects.toThrow(/injected failure/);
      expect(await counts(id)).toEqual(beforeCounts);
      const current = await pool.query("SELECT invalidated_at FROM app.agent_credential WHERE connection_id = $1", [id]);
      expect(current.rows).toEqual([{ invalidated_at: null }]);
      const after = await pool.query("SELECT expires_at, lifecycle_version FROM app.agent_connection WHERE id = $1", [id]);
      expect(after.rows[0]).toEqual(before.rows[0]);
      expect(captured[0]!.holder.available).toBe(false);
    });

    it("denies a non-administrator and a connection in another World", async () => {
      const created = await service.create(adminSession, newInput());
      created.credential!.consume();
      const id = created.connection.connectionId;
      await expect(service.rotate({ userId: ids.observer, organizationId: ids.organization }, rotateInput(id))).rejects.toMatchObject({ code: "authority_denied" });
      await expect(service.rotate({ userId: ids.admin2, organizationId: ids.organization2 }, rotateInput(id, { environmentId: ids.environment2 }))).rejects.toMatchObject({ code: "not_found" });
      expect((await counts(id)).credentials).toBe(1);
    });
  });

  describe("revocation and expiry", () => {
    it("revokes atomically, is idempotent, and then refuses rotation; reconnecting needs a new id", async () => {
      const created = await service.create(adminSession, newInput());
      created.credential!.consume();
      const id = created.connection.connectionId;
      const target = { connectionId: id, environmentId: ids.environment };

      const revoked = await service.revoke(adminSession, target);
      expect(revoked.state).toBe("revoked");
      expect(revoked.revokedAt).not.toBeNull();
      expect((await pool.query("SELECT count(*)::int AS n FROM app.agent_credential WHERE connection_id = $1 AND invalidated_at IS NULL", [id])).rows[0].n).toBe(0);
      expect((await counts(id)).events).toBe(3);

      await service.revoke(adminSession, target);
      expect((await counts(id)).events).toBe(3);

      await expect(
        service.rotate(adminSession, { ...target, rotationRequestId: randomUUID(), credentialExpiresAt: new Date(clock.getTime() + HOUR) }),
      ).rejects.toMatchObject({ code: "revoked" });
      expect((await counts(id)).credentials).toBe(1);

      const again = await service.create(adminSession, newInput());
      expect(again.connection.connectionId).not.toBe(id);
    });

    it("rolls back a revocation whose event write fails", async () => {
      const created = await service.create(adminSession, newInput());
      created.credential!.consume();
      const id = created.connection.connectionId;
      const failing = new AgentConnectionService({ runner: failingRunner(runner, "insertSecurityEvent"), pepper, now });
      await expect(failing.revoke(adminSession, { connectionId: id, environmentId: ids.environment })).rejects.toThrow(/injected failure/);
      const row = await pool.query("SELECT state, revoked_at FROM app.agent_connection WHERE id = $1", [id]);
      expect(row.rows[0]).toEqual({ state: "active", revoked_at: null });
      expect((await pool.query("SELECT count(*)::int AS n FROM app.agent_credential WHERE connection_id = $1 AND invalidated_at IS NULL", [id])).rows[0].n).toBe(1);
    });

    it("only an administrator can revoke", async () => {
      const created = await service.create(adminSession, newInput());
      created.credential!.consume();
      await expect(
        service.revoke({ userId: ids.observer, organizationId: ids.organization }, { connectionId: created.connection.connectionId, environmentId: ids.environment }),
      ).rejects.toMatchObject({ code: "authority_denied" });
    });

    it("finalizes expiry at equality with one system event, idempotently, and refuses rotation", async () => {
      const input = newInput({ credentialExpiresAt: new Date(clock.getTime() + 2 * 60_000) });
      const created = await service.create(adminSession, input);
      created.credential!.consume();
      const id = created.connection.connectionId;
      const target = { connectionId: id, environmentId: ids.environment };

      clock = new Date(input.credentialExpiresAt.getTime() - 1);
      expect((await service.finalizeExpiry(adminSession, target)).state).toBe("active");

      clock = new Date(input.credentialExpiresAt.getTime());
      const expired = await service.finalizeExpiry(adminSession, target);
      expect(expired.state).toBe("expired");
      await service.finalizeExpiry(adminSession, target);
      const events = await pool.query("SELECT event_kind, actor_kind, actor_id FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'connection_expired'", [id]);
      expect(events.rows).toEqual([{ event_kind: "connection_expired", actor_kind: "system", actor_id: null }]);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.agent_credential WHERE connection_id = $1 AND invalidated_at IS NULL", [id])).rows[0].n).toBe(0);

      await expect(
        service.rotate(adminSession, { ...target, rotationRequestId: randomUUID(), credentialExpiresAt: new Date(clock.getTime() + HOUR) }),
      ).rejects.toMatchObject({ code: "expired" });
    });

    it("finalizes a lapsed Active connection when a rotation is attempted, and does not rotate it", async () => {
      const input = newInput({ credentialExpiresAt: new Date(clock.getTime() + 2 * 60_000) });
      const created = await service.create(adminSession, input);
      created.credential!.consume();
      const id = created.connection.connectionId;
      clock = new Date(clock.getTime() + 3 * 60_000);
      await expect(
        service.rotate(adminSession, { connectionId: id, environmentId: ids.environment, rotationRequestId: randomUUID(), credentialExpiresAt: new Date(clock.getTime() + HOUR) }),
      ).rejects.toMatchObject({ code: "expired" });
      const row = await pool.query("SELECT state FROM app.agent_connection WHERE id = $1", [id]);
      expect(row.rows[0].state).toBe("expired");
      expect((await counts(id)).credentials).toBe(1);
    });

    it("leaves state unchanged when the expiry event cannot be written", async () => {
      const input = newInput({ credentialExpiresAt: new Date(clock.getTime() + 2 * 60_000) });
      const created = await service.create(adminSession, input);
      created.credential!.consume();
      const id = created.connection.connectionId;
      clock = new Date(clock.getTime() + 3 * 60_000);
      const failing = new AgentConnectionService({ runner: failingRunner(runner, "insertSecurityEvent"), pepper, now });
      await expect(failing.finalizeExpiry(adminSession, { connectionId: id, environmentId: ids.environment })).rejects.toThrow(/injected failure/);
      expect((await pool.query("SELECT state FROM app.agent_connection WHERE id = $1", [id])).rows[0].state).toBe("active");
    });
  });

  it("takes authority only from committed PostgreSQL state after services and pools are recreated", async () => {
    const created = await service.create(adminSession, newInput());
    created.credential!.consume();
    const id = created.connection.connectionId;
    const target = { connectionId: id, environmentId: ids.environment };

    const freshPool = new Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const fresh = new AgentConnectionService({ runner: new PgTenantTransactionRunner(freshPool), pepper, now });
      const rotated = await fresh.rotate(adminSession, {
        ...target,
        rotationRequestId: randomUUID(),
        credentialExpiresAt: new Date(clock.getTime() + HOUR),
      });
      expect(rotated.connection.credentialGeneration).toBe(2);
      rotated.credential!.clear();
      expect((await fresh.revoke(adminSession, target)).state).toBe("revoked");
    } finally {
      await freshPool.end();
    }
    const after = new Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const again = new AgentConnectionService({ runner: new PgTenantTransactionRunner(after), pepper, now });
      expect((await again.revoke(adminSession, target)).state).toBe("revoked");
      expect((await counts(id)).events).toBe(4);
    } finally {
      await after.end();
    }
  });

  it("does not let the runtime role change credential metadata other than invalidating it", async () => {
    const created = await service.create(adminSession, newInput());
    created.credential!.consume();
    const id = created.connection.connectionId;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query(
        `SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', 'interactive_user', true),
                set_config('app.organization_id', $2, true), set_config('app.environment_ids', $3, true),
                set_config('app.organization_role', 'administrator', true), set_config('app.operation', 'agent_connection_manage', true)`,
        [ids.admin, ids.organization, JSON.stringify([ids.environment])],
      );
      await expect(client.query("UPDATE app.agent_credential SET keyed_digest = '\\x00'::bytea WHERE connection_id = $1", [id])).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  // Feature: agent-world-permissions, Property 2: Credential lifecycle and one-time delivery are finite, atomic, and monotonic
  // Validates: Requirements 1.16, 1.17, 2.2, 2.10, 2.11, 2.14, 2.16, 2.19, 2.21, 2.23, 2.24, 2.25, 2.26, 2.31, 2.32, 2.40, 2.41, 5.4, 5.5, 5.6
  it("follows the reference model across rotation, retry, failure, time and revocation sequences", async () => {
    const commandArb = fc.oneof(
      fc.constant({ kind: "rotate" as const }),
      fc.constant({ kind: "retry" as const }),
      fc.constant({ kind: "failedRotate" as const }),
      fc.constant({ kind: "revoke" as const }),
      fc.integer({ min: 1, max: 40 }).map((minutes) => ({ kind: "advance" as const, minutes })),
      fc.constant({ kind: "use" as const }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(commandArb, { minLength: 1, maxLength: 8 }), async (commands) => {
        await clearConnections(pool);
        clock = new Date();
        const ttl = 20 * 60_000;
        const created = await service.create(adminSession, newInput({ credentialExpiresAt: new Date(clock.getTime() + ttl) }));
        const id = created.connection.connectionId;
        const target = { connectionId: id, environmentId: ids.environment };
        const raws: string[] = [created.credential!.consume()]; // index = generation - 1
        let current = 1;
        let expiresAt = created.connection.credentialExpiresAt;
        let revoked = false;
        let expired = false;
        let lastRotationRequest: { id: string; expires: Date } | null = null;
        let lastUse: string | null = null;
        let lastDelivered = false;

        for (const command of commands) {
          const lapsed = clock.getTime() >= new Date(expiresAt).getTime();
          switch (command.kind) {
            case "advance":
              clock = new Date(clock.getTime() + command.minutes * 60_000);
              break;
            case "use": {
              if (!revoked && !expired && clock.getTime() < new Date(expiresAt).getTime()) {
                lastUse = new Date(clock.getTime()).toISOString();
                await pool.query("UPDATE app.agent_connection SET last_successful_use_at = $2 WHERE id = $1", [id, lastUse]);
              }
              break;
            }
            case "rotate": {
              const request = { id: randomUUID(), expires: new Date(clock.getTime() + ttl) };
              const attempt = service.rotate(adminSession, { ...target, rotationRequestId: request.id, credentialExpiresAt: request.expires });
              if (revoked) {
                await expect(attempt).rejects.toMatchObject({ code: "revoked" });
              } else if (expired || lapsed) {
                await expect(attempt).rejects.toMatchObject({ code: "expired" });
                expired = true;
              } else {
                const delivery = await attempt;
                raws.push(delivery.credential!.consume());
                current += 1;
                expiresAt = request.expires.toISOString();
                lastRotationRequest = request;
                lastDelivered = true;
              }
              break;
            }
            case "retry": {
              if (lastRotationRequest !== null && lastDelivered) {
                const delivery = await service.rotate(adminSession, { ...target, rotationRequestId: lastRotationRequest.id, credentialExpiresAt: lastRotationRequest.expires });
                expect(delivery.credential).toBeNull();
              }
              break;
            }
            case "failedRotate": {
              const failing = new AgentConnectionService({ runner: failingRunner(runner, "insertSecurityEvent"), pepper, now });
              if (!revoked && !expired && !lapsed) {
                await expect(
                  failing.rotate(adminSession, { ...target, rotationRequestId: randomUUID(), credentialExpiresAt: new Date(clock.getTime() + ttl) }),
                ).rejects.toThrow(/injected failure/);
              }
              break;
            }
            case "revoke": {
              const metadata = await service.revoke(adminSession, target);
              if (!revoked && !expired) revoked = true;
              expect(metadata.state).toBe(revoked ? "revoked" : "expired");
              break;
            }
          }

          // Invariants after every command.
          const rows = await pool.query("SELECT generation, keyed_digest, invalidated_at FROM app.agent_credential WHERE connection_id = $1 ORDER BY generation", [id]);
          const open = rows.rows.filter((r) => r.invalidated_at === null);
          const state = (await pool.query("SELECT state, last_successful_use_at FROM app.agent_connection WHERE id = $1", [id])).rows[0];
          expect(open.length).toBeLessThanOrEqual(1);
          expect(rows.rows).toHaveLength(current);
          if (revoked) {
            expect(state.state).toBe("revoked");
            expect(open).toHaveLength(0);
          }
          if (state.state === "active") {
            expect(open.map((r) => r.generation)).toEqual([current]);
            for (let generation = 1; generation < current; generation += 1) {
              expect(verifyCredentialDigest(pepper, parseCredential(raws[generation - 1]!)!, open[0].keyed_digest)).toBe(false);
            }
            expect(verifyCredentialDigest(pepper, parseCredential(raws[current - 1]!)!, open[0].keyed_digest)).toBe(true);
          }
          const reportedUse = state.last_successful_use_at === null ? null : (state.last_successful_use_at as Date).toISOString();
          expect(reportedUse).toBe(lastUse);
        }
      }),
      { numRuns: 100 },
    );
  }, 300_000);
});
