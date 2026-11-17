/**
 * Integration tests for current Effective Authorization (task group 4). They
 * run only when POSTGRES_TEST_DATABASE_URL points at an isolated PostgreSQL
 * with every migration applied. Requests go through the non-owner
 * dead_reckoning_runtime role; the owner pool only builds fixtures and checks
 * committed state.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  AgentRequestCancelledError,
  AgentTenantTransactionRunner,
  defaultAgentOperationRules,
  type AgentOperationRule,
  type AgentRunResult,
} from "./agent-tenant-transaction-runner.js";
import { AgentConnectionService, type AgentSession } from "./agent-connection-service.js";
import { createCredentialPepper } from "./agent-credential.js";
import { PgTenantTransactionRunner } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "62000000-0000-4000-8000-000000000001",
  world: "62000000-0000-4000-8000-000000000002",
  otherWorld: "62000000-0000-4000-8000-000000000003",
  admin: "62000000-0000-4000-8000-000000000004",
  otherOrganization: "62000000-0000-4000-8000-000000000011",
  foreignWorld: "62000000-0000-4000-8000-000000000012",
  nonexistentWorld: "62000000-0000-4000-8000-0000000000ff",
});
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const HOUR = 60 * 60 * 1000;
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));
const INTROSPECTION = "connection_introspection";

/** A rule set with one callable setup operation, so the permission and role paths can be exercised. */
const implementedRules: ReadonlyMap<string, AgentOperationRule> = (() => {
  const rules = new Map(defaultAgentOperationRules());
  rules.set("draft_device_model", {
    operation: "draft_device_model",
    requiredPermission: "draft_device_model",
    minimumOwnerRole: "administrator",
    availability: "implemented",
  });
  return rules;
})();

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [[ids.organization, ids.otherOrganization]]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Authz Org'), ($2, 'Authz Other Org')", [ids.organization, ids.otherOrganization]);
  await pool.query(
    "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Authz World'), ($3, $2, 'Authz Other World'), ($4, $5, 'Authz Foreign World')",
    [ids.world, ids.organization, ids.otherWorld, ids.foreignWorld, ids.otherOrganization],
  );
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'authz-admin')", [ids.admin]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);
}

async function clearConnections(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
  }
  await pool.query("UPDATE app.membership SET role = 'administrator', status = 'active' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
  await pool.query("UPDATE app.environment SET status = 'active'");
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describePostgres("current Effective Authorization", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  let clock = new Date();
  const now = () => clock;
  const service = new AgentConnectionService({ runner: new PgTenantTransactionRunner(pool), pepper, now });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper, now });
  const setupRunner = new AgentTenantTransactionRunner({ pool, pepper, now, rules: implementedRules });

  async function connect(permissions: string[] = ["inspect_registry"], world = ids.world) {
    const delivery = await service.create(adminSession, {
      setupSubmissionId: randomUUID(),
      agentName: "Authz agent",
      environmentId: world,
      permissions,
      credentialExpiresAt: new Date(clock.getTime() + HOUR),
    });
    return { id: delivery.connection.connectionId, token: delivery.credential!.consume() };
  }

  const introspect = (token: string, world = ids.world, runner = agentRunner) =>
    runner.run({ credential: token, requestedWorldId: world, operation: INTROSPECTION }, async () => "reached");

  const lastUse = async (id: string) =>
    (await pool.query("SELECT last_successful_use_at AS at FROM app.agent_connection WHERE id = $1", [id])).rows[0].at as Date | null;
  const denialEvents = async (id: string) =>
    (await pool.query("SELECT sequence, event_kind, actor_kind, actor_id, outcome_category FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'request_denied' ORDER BY sequence", [id])).rows;

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => { await clearConnections(pool); clock = new Date(); });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("authorizes introspection, runs under the Agent Client context and records the success before returning", async () => {
    const { id, token } = await connect();
    expect(await lastUse(id)).toBeNull();

    let seen: unknown;
    const result = await agentRunner.run(
      { credential: token, requestedWorldId: ids.world, operation: INTROSPECTION },
      async (repositories) => {
        seen = repositories;
        return "ok";
      },
    );
    expect(result).toMatchObject({
      outcome: "ok",
      value: "ok",
      authorization: { connectionId: id, organizationId: ids.organization, environmentId: ids.world, operation: INTROSPECTION, requiredPermission: null },
    });
    expect(seen).toBeDefined();
    expect((await lastUse(id))?.getTime()).toBe(clock.getTime());
  });

  it("runs the operation under RLS: the Agent Client sees its own connection and nothing else", async () => {
    const mine = await connect();
    const other = await connect(["inspect_registry"], ids.otherWorld);
    let checkedOut: PoolClient | undefined;
    const tracer = new AgentTenantTransactionRunner({
      pool: { connect: async () => { checkedOut = await pool.connect(); return checkedOut; } },
      pepper,
      now,
    });
    const result = await tracer.run(
      { credential: mine.token, requestedWorldId: ids.world, operation: INTROSPECTION },
      async () => {
        const client = checkedOut!;
        const connections = await client.query("SELECT id FROM app.agent_connection");
        const credentials = await client.query("SELECT id FROM app.agent_credential");
        const events = await client.query("SELECT id FROM app.agent_security_event");
        return { connections: connections.rows.map((r) => r.id as string), credentials: credentials.rowCount, events: events.rowCount };
      },
    );
    expect(result.outcome).toBe("ok");
    if (result.outcome === "ok") {
      expect(result.value.connections).toEqual([mine.id]);
      expect(result.value.connections).not.toContain(other.id);
      // No policy gives an Agent Client any credential or security event row.
      expect(result.value.credentials).toBe(0);
      expect(result.value.events).toBe(0);
    }
  });

  it("gives a missing, wrong, revoked, rotated, expired and unknown credential the same result and no event", async () => {
    const live = await connect();
    const revoked = await connect();
    await service.revoke(adminSession, { connectionId: revoked.id, environmentId: ids.world });
    const rotatedFrom = await connect();
    await service.rotate(adminSession, {
      connectionId: rotatedFrom.id,
      environmentId: ids.world,
      rotationRequestId: randomUUID(),
      credentialExpiresAt: new Date(clock.getTime() + HOUR),
    });
    const parts = live.token.split(".");
    const wrongSecret = `${parts[0]}.${parts[1]}.${"A".repeat(parts[2]!.length)}`;
    const unknownLookup = `anm1.${"B".repeat(parts[1]!.length)}.${parts[2]}`;

    const unauthenticated = [
      await introspect(""),
      await introspect("not-a-credential"),
      await introspect(wrongSecret),
      await introspect(unknownLookup),
      await introspect(revoked.token),
      await introspect(rotatedFrom.token),
    ];
    for (const result of unauthenticated) {
      expect(result).toEqual({ outcome: "unauthenticated" });
    }

    // Expiry is derived from the clock: equality and later both fail.
    const expiry = (await pool.query("SELECT expires_at FROM app.agent_credential WHERE connection_id = $1", [live.id])).rows[0].expires_at as Date;
    clock = new Date(expiry.getTime() - 1);
    expect((await introspect(live.token)).outcome).toBe("ok");
    clock = new Date(expiry.getTime());
    expect(await introspect(live.token)).toEqual({ outcome: "unauthenticated" });
    clock = new Date(expiry.getTime() + 1000);
    expect(await introspect(live.token)).toEqual({ outcome: "unauthenticated" });

    expect(await denialEvents(live.id)).toEqual([]);
    expect(await denialEvents(revoked.id)).toEqual([]);
  });

  it("denies an inaccessible and a nonexistent World identically and records only scope_denied", async () => {
    const { id, token } = await connect();
    const results: AgentRunResult<string>[] = [];
    let handlerRuns = 0;
    for (const world of [ids.otherWorld, ids.foreignWorld, ids.nonexistentWorld, "not-a-uuid", "*", "", `${ids.world},${ids.otherWorld}`]) {
      results.push(await agentRunner.run({ credential: token, requestedWorldId: world, operation: INTROSPECTION }, async () => {
        handlerRuns += 1;
        return "reached";
      }));
    }
    for (const result of results) {
      expect(result).toEqual({ outcome: "denied", category: "scope_denied" });
    }
    expect(handlerRuns).toBe(0);
    expect(await lastUse(id)).toBeNull();

    const events = await denialEvents(id);
    expect(events.map((e) => e.outcome_category)).toEqual(Array(results.length).fill("scope_denied"));
    expect(events.map((e) => e.sequence)).toEqual(events.map((_, i) => i + 3));
    expect(events.every((e) => e.actor_kind === "agent_client" && e.actor_id === id)).toBe(true);
    // No requested World identifier is stored anywhere in the event rows.
    const dump = JSON.stringify((await pool.query("SELECT t::text AS row FROM app.agent_security_event t WHERE connection_id = $1", [id])).rows);
    for (const world of [ids.otherWorld, ids.foreignWorld, ids.nonexistentWorld]) {
      expect(dump).not.toContain(world);
    }
  });

  it("gives caller-supplied owner, Organization and scope values no authority", async () => {
    const { token } = await connect();
    const result = await agentRunner.run(
      // Extra properties are not part of the request type and are never read.
      { credential: token, requestedWorldId: ids.world, operation: INTROSPECTION, ownerUserId: randomUUID(), organizationId: ids.otherOrganization, worlds: "*" } as never,
      async (_repositories, authorization) => authorization,
    );
    expect(result).toMatchObject({ outcome: "ok" });
    if (result.outcome === "ok") {
      expect(result.value.organizationId).toBe(ids.organization);
      expect(result.value.ownerUserId).toBe(ids.admin);
      expect(result.value.environmentId).toBe(ids.world);
    }
  });

  it("denies unknown, ungranted and unavailable operations without running the handler", async () => {
    const { id, token } = await connect(["request_device_check"]);
    let handlerRuns = 0;
    const call = (runner: AgentTenantTransactionRunner, operation: string) =>
      runner.run({ credential: token, requestedWorldId: ids.world, operation }, async () => { handlerRuns += 1; return 1; });

    expect(await call(agentRunner, "delete_everything")).toEqual({ outcome: "denied", category: "operation_unknown" });
    expect(await call(agentRunner, "*")).toEqual({ outcome: "denied", category: "operation_unknown" });
    expect(await call(agentRunner, "draft_device_model")).toEqual({ outcome: "denied", category: "permission_denied" });
    expect(await call(agentRunner, "request_device_check")).toEqual({ outcome: "denied", category: "operation_unavailable" });
    expect(await call(setupRunner, "draft_device_model")).toEqual({ outcome: "denied", category: "permission_denied" });
    expect(handlerRuns).toBe(0);
    expect((await denialEvents(id)).map((e) => e.outcome_category)).toEqual([
      "operation_unknown", "operation_unknown", "permission_denied", "operation_unavailable", "permission_denied",
    ]);
  });

  it("authorizes a granted, implemented operation only while the owner's role still allows it", async () => {
    const { id, token } = await connect(["draft_device_model"]);
    const call = () => setupRunner.run({ credential: token, requestedWorldId: ids.world, operation: "draft_device_model" }, async () => "drafted");

    expect(await call()).toMatchObject({ outcome: "ok", value: "drafted" });

    await pool.query("UPDATE app.membership SET role = 'operator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    expect(await call()).toEqual({ outcome: "denied", category: "owner_authority_denied" });
    // Introspection needs only a current active Membership, not a role.
    expect((await introspect(token)).outcome).toBe("ok");

    await pool.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    expect(await call()).toMatchObject({ outcome: "ok" });

    await pool.query("UPDATE app.membership SET status = 'inactive' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    expect(await introspect(token)).toEqual({ outcome: "denied", category: "owner_authority_denied" });

    await pool.query("DELETE FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'request_denied'", [id]);
  });

  it("denies when the World is inactive", async () => {
    const { token } = await connect();
    await pool.query("UPDATE app.environment SET status = 'inactive' WHERE id = $1", [ids.world]);
    expect(await introspect(token)).toEqual({ outcome: "denied", category: "scope_denied" });
  });

  it("applies a revocation that commits before the linearization point and one that commits after a request", async () => {
    const { id, token } = await connect();
    expect((await introspect(token)).outcome).toBe("ok");
    await service.revoke(adminSession, { connectionId: id, environmentId: ids.world });
    expect(await introspect(token)).toEqual({ outcome: "unauthenticated" });
  });

  it("makes a concurrent revocation wait for an already-linearized request, then applies it to the next", async () => {
    const { id, token } = await connect();
    const inside = deferred();
    const release = deferred();

    const request = agentRunner.run({ credential: token, requestedWorldId: ids.world, operation: INTROSPECTION }, async () => {
      inside.resolve();
      await release.promise;
      return "finished";
    });
    await inside.promise;

    let revoked = false;
    const revocation = service.revoke(adminSession, { connectionId: id, environmentId: ids.world }).then(() => { revoked = true; });
    await wait(400);
    expect(revoked).toBe(false);

    release.resolve();
    expect(await request).toMatchObject({ outcome: "ok", value: "finished" });
    await revocation;
    expect(revoked).toBe(true);
    expect(await introspect(token)).toEqual({ outcome: "unauthenticated" });
  });

  it("makes a concurrent rotation wait for a linearized request and rejects the prior token afterwards", async () => {
    const { id, token } = await connect();
    const inside = deferred();
    const release = deferred();
    const request = agentRunner.run({ credential: token, requestedWorldId: ids.world, operation: INTROSPECTION }, async () => {
      inside.resolve();
      await release.promise;
      return "finished";
    });
    await inside.promise;

    let rotated = false;
    const rotation = service.rotate(adminSession, {
      connectionId: id, environmentId: ids.world, rotationRequestId: randomUUID(), credentialExpiresAt: new Date(clock.getTime() + HOUR),
    }).then((delivery) => { rotated = true; return delivery; });
    await wait(400);
    expect(rotated).toBe(false);

    release.resolve();
    expect((await request).outcome).toBe("ok");
    const delivery = await rotation;
    expect(await introspect(token)).toEqual({ outcome: "unauthenticated" });
    expect((await introspect(delivery.credential!.consume())).outcome).toBe("ok");
  });

  it("holds the owner's Membership steady for a linearized request, then applies the change to the next", async () => {
    const { token } = await connect(["draft_device_model"]);
    const inside = deferred();
    const release = deferred();
    const request = setupRunner.run({ credential: token, requestedWorldId: ids.world, operation: "draft_device_model" }, async () => {
      inside.resolve();
      await release.promise;
      return "finished";
    });
    await inside.promise;

    let downgraded = false;
    const downgrade = pool.query("UPDATE app.membership SET role = 'observer' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin])
      .then(() => { downgraded = true; });
    await wait(400);
    expect(downgraded).toBe(false);

    release.resolve();
    expect((await request).outcome).toBe("ok");
    await downgrade;
    expect(await setupRunner.run({ credential: token, requestedWorldId: ids.world, operation: "draft_device_model" }, async () => "x"))
      .toEqual({ outcome: "denied", category: "owner_authority_denied" });
  });

  it("gives concurrent denials distinct, increasing event sequences", async () => {
    const { id, token } = await connect();
    const results = await Promise.all(Array.from({ length: 8 }, () => introspect(token, ids.otherWorld)));
    expect(results.every((r) => r.outcome === "denied")).toBe(true);
    const sequences = (await denialEvents(id)).map((e) => e.sequence);
    expect(sequences).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("does not report a denial when its event cannot be written, and writes nothing", async () => {
    const { id, token } = await connect();
    const failing = new AgentTenantTransactionRunner({ pool: failingPool("record_agent_request_denial"), pepper, now });
    await expect(introspect(token, ids.otherWorld, failing)).rejects.toThrow(/injected/u);
    expect(await denialEvents(id)).toEqual([]);
  });

  it("does not report success when last-use cannot be written, and commits nothing", async () => {
    const { id, token } = await connect();
    const failing = new AgentTenantTransactionRunner({ pool: failingPool("record_agent_request_success"), pepper, now });
    await expect(introspect(token, ids.world, failing)).rejects.toThrow(/injected/u);
    expect(await lastUse(id)).toBeNull();
  });

  it("rolls back and rejects when the operation fails or the request is cancelled", async () => {
    const { id, token } = await connect();
    await expect(agentRunner.run({ credential: token, requestedWorldId: ids.world, operation: INTROSPECTION }, async () => {
      throw new Error("handler failed");
    })).rejects.toThrow("handler failed");
    expect(await lastUse(id)).toBeNull();

    const controller = new AbortController();
    await expect(agentRunner.run(
      { credential: token, requestedWorldId: ids.world, operation: INTROSPECTION, signal: controller.signal },
      async () => { controller.abort(); return "late"; },
    )).rejects.toBeInstanceOf(AgentRequestCancelledError);
    expect(await lastUse(id)).toBeNull();
  });

  it("leaves no Agent Client context on a pooled connection", async () => {
    const { token } = await connect();
    const single = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      await new AgentTenantTransactionRunner({ pool: single, pepper, now }).run(
        { credential: token, requestedWorldId: ids.world, operation: INTROSPECTION }, async () => 1);
      const row = await single.query("SELECT current_user AS u, current_setting('app.principal_id', true) AS p, current_setting('app.environment_ids', true) AS e, current_setting('app.operation', true) AS o");
      expect(row.rows[0].u).not.toBe("dead_reckoning_runtime");
      expect([null, ""]).toContain(row.rows[0].p);
      expect([null, ""]).toContain(row.rows[0].e);
      expect([null, ""]).toContain(row.rows[0].o);
    } finally {
      await single.end();
    }
  });

  it("does not let the runtime role record a denial for a connection it did not lock, or read credentials directly", async () => {
    const { id } = await connect();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await expect(client.query("SELECT app.record_agent_request_denial($1, 'scope_denied', now())", [id])).rejects.toThrow(/not recorded/u);
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      const credentials = await client.query("SELECT id FROM app.agent_credential");
      expect(credentials.rowCount).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  /** Wraps the pool so one named database function fails, to test all-or-nothing bookkeeping. */
  function failingPool(functionName: string): Pick<Pool, "connect"> {
    return {
      connect: async () => {
        const client = await pool.connect();
        return new Proxy(client, {
          get(target, property) {
            if (property === "query") {
              return (text: unknown, ...rest: unknown[]) =>
                typeof text === "string" && text.includes(functionName)
                  ? Promise.reject(new Error(`injected failure in ${functionName}`))
                  : (target.query as (...args: unknown[]) => unknown)(text, ...rest);
            }
            const value = (target as unknown as Record<string | symbol, unknown>)[property];
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    } as unknown as Pick<Pool, "connect">;
  }
});
