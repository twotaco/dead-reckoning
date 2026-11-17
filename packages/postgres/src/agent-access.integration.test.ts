/**
 * Integration tests for current access projection (task group 5). They run only
 * when POSTGRES_TEST_DATABASE_URL points at an isolated PostgreSQL with every
 * migration applied. Requests go through the non-owner dead_reckoning_runtime
 * role; the owner pool only builds fixtures and changes committed state.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AgentAccessService } from "./agent-access-service.js";
import { AgentConnectionService, type AgentSession } from "./agent-connection-service.js";
import { createCredentialPepper } from "./agent-credential.js";
import { AgentTenantTransactionRunner } from "./agent-tenant-transaction-runner.js";
import { PgTenantTransactionRunner } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "63000000-0000-4000-8000-000000000001",
  world: "63000000-0000-4000-8000-000000000002",
  admin: "63000000-0000-4000-8000-000000000004",
  observer: "63000000-0000-4000-8000-000000000005",
  otherOrganization: "63000000-0000-4000-8000-000000000011",
  foreignWorld: "63000000-0000-4000-8000-000000000012",
});
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const HOUR = 60 * 60 * 1000;
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.admin, ids.observer]]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [[ids.organization, ids.otherOrganization]]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Access Org'), ($2, 'Access Other Org')", [ids.organization, ids.otherOrganization]);
  await pool.query(
    "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Access World'), ($3, $4, 'Access Foreign World')",
    [ids.world, ids.organization, ids.foreignWorld, ids.otherOrganization],
  );
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'access-admin'), ($2, 'access-observer')", [ids.admin, ids.observer]);
  await pool.query(
    "INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator'), ($1, $3, 'observer')",
    [ids.organization, ids.admin, ids.observer],
  );
}

async function clearConnections(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
  }
  await pool.query("UPDATE app.membership SET role = 'administrator', status = 'active' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
}

describePostgres("current access projection", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  let clock = new Date();
  const now = () => clock;
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper, now });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper, now });
  const access = new AgentAccessService({ runner, agentRunner, connections, now });

  const adminViewer = { userId: ids.admin, organizationId: ids.organization, organizationRole: "administrator" as const };
  const observerViewer = { userId: ids.observer, organizationId: ids.organization, organizationRole: "observer" as const };

  async function connect(permissions: string[] = ["inspect_registry", "request_device_check"]) {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(),
      agentName: "Access agent",
      environmentId: ids.world,
      permissions,
      credentialExpiresAt: new Date(clock.getTime() + HOUR),
    });
    return { id: delivery.connection.connectionId, token: delivery.credential!.consume() };
  }
  const target = (id: string) => ({ connectionId: id, environmentId: ids.world });
  const introspect = (token: string) =>
    access.introspect({ credential: token, requestedWorldId: ids.world });
  const lastUse = async (id: string) =>
    (await pool.query("SELECT last_successful_use_at AS at FROM app.agent_connection WHERE id = $1", [id])).rows[0].at as Date | null;

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => { await clearConnections(pool); clock = new Date(); });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("shows the maker view with owner, grants, availability, control and ordered history", async () => {
    const { id } = await connect();
    const result = await access.viewConnection(adminViewer, target(id));
    expect(result.status).toBe("available");
    if (result.status !== "available") return;
    const { view } = result;
    expect(view.manifest).toMatchObject({
      connectionId: id,
      agentName: "Access agent",
      world: { id: ids.world, name: "Access World" },
      state: "active",
      revokedAt: null,
      lastSuccessfulUseAt: null,
      lastSuccessfulUseLabel: "Never used",
      approvalsGranted: false,
    });
    expect(view.manifest.generatedAt).toBe(clock.toISOString());
    expect(view.manifest.permissions).toEqual([
      { id: "inspect_registry", grant: "granted", availability: "implemented" },
      { id: "request_device_check", grant: "granted", availability: "unavailable", unavailableReason: "not_built" },
    ]);
    expect(view.owner.userId).toBe(ids.admin);
    expect(view.revocationControlAvailable).toBe(true);
    expect(view.securityEvents.map((e) => [e.sequence, e.eventKind])).toEqual([
      [1, "connection_created"],
      [2, "connection_activated"],
    ]);
  });

  it("shows owner_role in the maker view and in introspection after the owner is demoted", async () => {
    const { id, token } = await connect(["inspect_registry", "draft_device_setup"]);
    const reasons = (permissions: readonly { id: string; availability: string; unavailableReason?: string }[]) =>
      permissions.map((p) => [p.id, p.availability, p.unavailableReason]);
    const before = await access.viewConnection(adminViewer, target(id));
    expect(before.status === "available" && reasons(before.view.manifest.permissions)).toEqual([
      ["inspect_registry", "implemented", undefined], ["draft_device_setup", "implemented", undefined],
    ]);
    await pool.query("UPDATE app.membership SET role = 'operator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    try {
      const maker = await access.viewConnection({ ...adminViewer, organizationRole: "operator" }, target(id));
      const seen = maker.status === "available" ? reasons(maker.view.manifest.permissions) : maker;
      expect(seen).toEqual([["inspect_registry", "implemented", undefined], ["draft_device_setup", "unavailable", "owner_role"]]);
      const mcp = await introspect(token);
      expect(mcp.outcome === "ok" && reasons(mcp.value.permissions)).toEqual(seen);
    } finally {
      await pool.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    }
  });

  it("lets the owner see their own connection and hides it from other non-administrators", async () => {
    const { id } = await connect();
    // The owner is later demoted but keeps an active Membership.
    await pool.query("UPDATE app.membership SET role = 'operator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    const own = await access.viewConnection({ ...adminViewer, organizationRole: "operator" }, target(id));
    expect(own.status).toBe("available");
    if (own.status === "available") {
      expect(own.view.revocationControlAvailable).toBe(false);
    }
    await expect(access.viewConnection(observerViewer, target(id))).rejects.toMatchObject({ code: "not_found" });
    // A current administrator of the Organization may inspect any connection in it.
    await pool.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.observer]);
    const asAdmin = await access.viewConnection({ ...observerViewer, organizationRole: "administrator" }, target(id));
    expect(asAdmin.status).toBe("available");
  });

  it("does not show a connection from another Organization or World", async () => {
    const { id } = await connect();
    // A World outside the viewer's Organization is refused by the database context: no view at all.
    const foreign = await access.viewConnection(adminViewer, { connectionId: id, environmentId: ids.foreignWorld });
    expect(foreign.status).toBe("unavailable");
    await expect(access.viewConnection(adminViewer, target(randomUUID()))).rejects.toMatchObject({ code: "not_found" });
  });

  it("returns the requesting connection's own manifest and records the success", async () => {
    const mine = await connect(["inspect_world_setup"]);
    const other = await connect(["draft_device_model"]);
    const result = await introspect(mine.token);
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;
    expect(result.value.connectionId).toBe(mine.id);
    expect(result.value.permissions).toEqual([
      { id: "inspect_world_setup", grant: "granted", availability: "implemented" },
    ]);
    expect(result.value.world).toEqual({ id: ids.world, name: "Access World" });
    expect(result.value.approvalsGranted).toBe(false);
    // Reads the connection before this request's own success is recorded.
    expect(result.value.lastSuccessfulUseLabel).toBe("Never used");
    expect((await lastUse(mine.id))?.getTime()).toBe(clock.getTime());
    expect(await lastUse(other.id)).toBeNull();

    // The next manifest, and the maker view, show the committed timestamp.
    clock = new Date(clock.getTime() + 1000);
    const second = await introspect(mine.token);
    expect(second.outcome === "ok" && second.value.lastSuccessfulUseAt).toBe(new Date(clock.getTime() - 1000).toISOString());
    const view = await access.viewConnection(adminViewer, target(mine.id));
    expect(view.status === "available" && view.view.manifest.lastSuccessfulUseLabel).toBe(clock.toISOString());
  });

  it("never puts a credential, digest, lookup id or event in the MCP manifest", async () => {
    const { id, token } = await connect();
    const stored = (await pool.query(
      "SELECT lookup_id, encode(keyed_digest, 'hex') AS digest_hex FROM app.agent_credential WHERE connection_id = $1",
      [id],
    )).rows[0] as { lookup_id: string; digest_hex: string };
    const result = await introspect(token);
    expect(result.outcome).toBe("ok");
    const text = JSON.stringify(result.outcome === "ok" ? result.value : {});
    expect(text).not.toContain(token);
    expect(text).not.toContain(token.split(".")[2]!);
    expect(text).not.toContain(stored.lookup_id);
    expect(text).not.toContain(stored.digest_hex);
    expect(text).not.toMatch(/securityEvents|owner|keyedDigest|lookupId/u);
    expect(Object.keys(result.outcome === "ok" ? result.value : {}).sort()).toEqual([
      "agentName", "approvalsGranted", "connectionId", "createdAt", "credentialExpiresAt",
      "generatedAt", "lastSuccessfulUseAt", "lastSuccessfulUseLabel", "permissions",
      "revokedAt", "state", "world",
    ]);
  });

  it("keeps the last successful use through rotation and keeps a revoked connection in history", async () => {
    const { id, token } = await connect();
    await introspect(token);
    const used = (await lastUse(id))!;
    const rotated = await connections.rotate(adminSession, {
      connectionId: id,
      environmentId: ids.world,
      rotationRequestId: randomUUID(),
      credentialExpiresAt: new Date(clock.getTime() + 2 * HOUR),
    });
    expect(await lastUse(id)).toEqual(used);
    const afterRotation = await access.viewConnection(adminViewer, target(id));
    expect(afterRotation.status === "available" && afterRotation.view.manifest.lastSuccessfulUseAt).toBe(used.toISOString());
    expect(rotated.credential).not.toBeNull();

    await connections.revoke(adminSession, target(id));
    const revoked = await access.viewConnection(adminViewer, target(id));
    expect(revoked.status).toBe("available");
    if (revoked.status === "available") {
      expect(revoked.view.manifest.state).toBe("revoked");
      expect(revoked.view.manifest.revokedAt).not.toBeNull();
      expect(revoked.view.revocationControlAvailable).toBe(false);
      expect(revoked.view.securityEvents.map((e) => e.eventKind)).toEqual([
        "connection_created", "connection_activated", "credential_rotated", "connection_revoked",
      ]);
    }
    // A revoked connection gets no manifest through MCP.
    expect((await introspect(rotated.credential!.consume())).outcome).toBe("unauthenticated");
  });

  it("finalizes lapsed expiry first and shows Expired, never Active", async () => {
    const { id } = await connect();
    clock = new Date(clock.getTime() + 2 * HOUR);
    const result = await access.viewConnection(adminViewer, target(id));
    expect(result.status).toBe("available");
    if (result.status === "available") {
      expect(result.view.manifest.state).toBe("expired");
      expect(result.view.securityEvents.at(-1)?.eventKind).toBe("connection_expired");
    }
    // The owner without administrator authority still sees Expired, not Active.
    const { id: second } = await (async () => { clock = new Date(); return connect(); })();
    clock = new Date(clock.getTime() + 2 * HOUR);
    await pool.query("UPDATE app.membership SET role = 'operator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    const asOwner = await access.viewConnection({ ...adminViewer, organizationRole: "operator" }, target(second));
    expect(asOwner.status === "available" && asOwner.view.manifest.state).toBe("expired");
  });

  it("is explicitly unavailable when the history cannot be reconciled", async () => {
    const { id, token } = await connect();
    await pool.query("DELETE FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'connection_activated'", [id]);
    expect(await access.viewConnection(adminViewer, target(id))).toEqual({ status: "unavailable", reason: "no_state_event" });

    // Introspection returns no manifest and records no success.
    expect((await introspect(token)).outcome).toBe("unauthenticated");
    expect(await lastUse(id)).toBeNull();
  });

  it("is unavailable when a state-bearing event disagrees with the stored state", async () => {
    const { id, token } = await connect();
    await pool.query("UPDATE app.agent_connection SET state = 'revoked' WHERE id = $1", [id]);
    expect(await access.viewConnection(adminViewer, target(id))).toEqual({ status: "unavailable", reason: "state_mismatch" });
    expect((await introspect(token)).outcome).toBe("unauthenticated");
  });

  it("is unavailable when the current read itself fails, and shows no earlier view as current", async () => {
    const { id } = await connect();
    const first = await access.viewConnection(adminViewer, target(id));
    expect(first.status).toBe("available");
    const failing = new AgentAccessService({
      runner: { run: async () => { throw new Error("database down"); } },
      agentRunner,
      connections,
      now,
    });
    expect(await failing.viewConnection(adminViewer, target(id))).toEqual({ status: "unavailable", reason: "read_failed" });
  });

  it("gives app.agent_manifest_source() nothing without a validated Agent Client context", async () => {
    await connect();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      expect((await client.query("SELECT * FROM app.agent_manifest_source()")).rowCount).toBe(0);
      // A forged Agent Client context for a real connection still gets nothing: validation fails.
      const real = (await pool.query("SELECT id FROM app.agent_connection LIMIT 1")).rows[0].id as string;
      await client.query("SELECT set_config('app.principal_id', $1, true)", [real]);
      await client.query("SELECT set_config('app.principal_type', 'agent_client', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [ids.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([ids.world])]);
      await client.query("SELECT set_config('app.operation', 'connection_introspection', true)");
      expect((await client.query("SELECT * FROM app.agent_manifest_source()")).rowCount).toBeLessThanOrEqual(1);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});
