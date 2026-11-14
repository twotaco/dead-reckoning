/**
 * Loopback check of the equalized World denial (task 4.7). Runs only when
 * POSTGRES_TEST_DATABASE_URL points at an isolated PostgreSQL with every
 * migration applied. A small HTTP server answers each request through the real
 * Agent runner, the fixed denial response and the response gate, and matched
 * inaccessible/nonexistent requests are compared byte for byte.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
} from "@dead-reckoning/postgres";

import {
  SCOPE_DENIED_RESPONSE,
  UNAUTHENTICATED_RESPONSE,
  createResponseGate,
  denialResponseFor,
  type FixedResponse,
} from "./agent-denial.js";
import { parseBearerCredential } from "./authorization-header.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "63000000-0000-4000-8000-000000000001",
  world: "63000000-0000-4000-8000-000000000002",
  otherWorld: "63000000-0000-4000-8000-000000000003",
  admin: "63000000-0000-4000-8000-000000000004",
});
const BUCKET_MS = 25;

describePostgres("equalized World denial over loopback", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  const pepper = createCredentialPepper(randomBytes(32).toString("base64"));
  let server: Server;
  let port = 0;
  let token = "";
  let floorMs = 100;
  const deadlines: number[] = [];
  let overFloor = 0;

  async function cleanup(): Promise<void> {
    for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
      await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
    }
    await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
    await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
  }

  beforeAll(async () => {
    await cleanup();
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Loopback Org')", [ids.organization]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $3, 'Loopback World'), ($2, $3, 'Loopback Other')", [ids.world, ids.otherWorld, ids.organization]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'loopback-admin')", [ids.admin]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);
    const service = new AgentConnectionService({ runner: new PgTenantTransactionRunner(pool), pepper });
    const delivery = await service.create(
      { userId: ids.admin, organizationId: ids.organization },
      {
        setupSubmissionId: randomUUID(),
        agentName: "Loopback agent",
        environmentId: ids.world,
        permissions: ["inspect_registry"],
        credentialExpiresAt: new Date(Date.now() + 3_600_000),
      },
    );
    token = delivery.credential!.consume();
    const runner = new AgentTenantTransactionRunner({ pool, pepper });

    // Calibrate the floor above the measured local p99 of the fixed query path.
    const samples: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const started = performance.now();
      await runner.run({ credential: token, requestedWorldId: randomUUID(), operation: "connection_introspection" }, async () => 0);
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const p99 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))]!;
    floorMs = Math.max(100, Math.ceil((p99 * 3) / BUCKET_MS) * BUCKET_MS);

    const gate = createResponseGate({
      floorMs,
      bucketMs: BUCKET_MS,
      now: () => performance.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    server = createServer((req, res) => {
      const started = performance.now();
      void (async () => {
        const credential = parseBearerCredential(req.rawHeaders.flatMap((v, i, all) => (i % 2 === 0 && v.toLowerCase() === "authorization" ? [all[i + 1]!] : [])));
        const world = new URL(req.url ?? "/", "http://x").searchParams.get("world") ?? "";
        let response: FixedResponse = UNAUTHENTICATED_RESPONSE;
        if (credential !== null) {
          const result = await runner.run({ credential, requestedWorldId: world, operation: "connection_introspection" }, async () => 0);
          if (result.outcome === "denied") response = denialResponseFor(result.category);
          else if (result.outcome === "ok") response = Object.freeze({ status: 200, headers: Object.freeze({ "content-length": "2" }), body: Buffer.from("ok") });
        }
        if (performance.now() - started > floorMs) overFloor += 1;
        deadlines.push(await gate.release(started));
        res.writeHead(response.status, { ...response.headers });
        res.end(response.body);
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await cleanup();
    await pool.end();
  });

  function ask(world: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; ms: number }> {
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const req = httpRequest({ host: "127.0.0.1", port, path: `/mcp?world=${encodeURIComponent(world)}`, method: "POST", headers: { authorization: `Bearer ${token}` } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), ms: performance.now() - started }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("answers inaccessible and nonexistent Worlds with identical bytes and the same release bucket, under load", async () => {
    const pairs = 24;
    const inaccessible: Awaited<ReturnType<typeof ask>>[] = [];
    const nonexistent: Awaited<ReturnType<typeof ask>>[] = [];
    // Eight at a time: controlled load on the pool and the event loop.
    for (let i = 0; i < pairs; i += 8) {
      const batch = await Promise.all(Array.from({ length: 8 }, (_, j) => (j % 2 === 0 ? ask(ids.otherWorld) : ask(randomUUID()))));
      batch.forEach((r, j) => (j % 2 === 0 ? inaccessible : nonexistent).push(r));
    }

    for (const r of [...inaccessible, ...nonexistent]) {
      expect(r.status).toBe(SCOPE_DENIED_RESPONSE.status);
      expect(r.body.equals(SCOPE_DENIED_RESPONSE.body)).toBe(true);
      expect(r.headers["content-length"]).toBe(SCOPE_DENIED_RESPONSE.headers["content-length"]);
      expect(r.headers["content-type"]).toBe("application/json");
      expect(r.headers["server-timing"]).toBeUndefined();
    }
    const withoutDynamic = (h: Record<string, string | string[] | undefined>) => {
      const copy = { ...h };
      delete copy.date; // added by Node's HTTP server, outside application control
      delete copy.connection;
      delete copy["keep-alive"];
      return copy;
    };
    expect(withoutDynamic(inaccessible[0]!.headers)).toEqual(withoutDynamic(nonexistent[0]!.headers));

    // Every release deadline is a whole bucket at or above the floor, and the two groups land in the same bucket.
    expect(deadlines.length).toBeGreaterThan(0);
    for (const deadline of deadlines) {
      expect(deadline % BUCKET_MS).toBe(0);
      expect(deadline).toBeGreaterThanOrEqual(floorMs);
    }
    const mean = (rs: { ms: number }[]) => rs.reduce((sum, r) => sum + r.ms, 0) / rs.length;
    // Predeclared tolerance: the groups' mean latencies differ by less than one bucket.
    expect(Math.abs(mean(inaccessible) - mean(nonexistent))).toBeLessThan(BUCKET_MS);
    // Aggregate only: requests whose work ran past the floor.
    expect(overFloor).toBe(0);
  });
});
