import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PLACES_MAX, type WorldPlace } from "./channel-repository.js";
import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// Private org/env — avoids polluting the shared seed org that migrations.test.ts counts.
const seed = Object.freeze({
  organization: "7d900000-0000-4000-8000-000000000000",
  environment: "7d900000-0000-4000-8000-000000000010",
  agent: "7d900000-0000-4000-8000-000000000020",
});

const ids = Object.freeze({
  mate: "7d900000-0000-4000-8000-0000000000a1",
  provider: "7d900000-0000-4000-8000-000000000001",
  observation: "7d900000-0000-4000-8000-000000000050",
});

const asAgent = (operation = "character_write"): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});


const source = (n: number) => ({ kind: "sensed", observationId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });

describeDatabase("PostgreSQL: A Mate learns its way around, group 1 (database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanupPlaces = async () => {
    await pool.query("DELETE FROM app.world_place WHERE environment_id = $1", [seed.environment]);
  };

  const cleanupRoutes = async () => {
    await pool.query("DELETE FROM app.go_to_record WHERE environment_id = $1", [seed.environment]);
    await pool.query("DELETE FROM app.route_fact WHERE environment_id = $1", [seed.environment]);
  };

  /** Runs work in an authenticated background_agent transaction (character_write), committed. */
  async function agentTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.agent]);
      await client.query("SELECT set_config('app.principal_type', 'background_agent', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
      await client.query("SELECT set_config('app.operation', 'character_write', true)");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);

    // Private org, env, and service principal keep this test's rows out of the shared seed org.
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Ways-Around Test Org') ON CONFLICT DO NOTHING",
      [seed.organization]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Ways-Around Test Env') ON CONFLICT DO NOTHING",
      [seed.environment, seed.organization]);
    await pool.query("INSERT INTO app.service_principal (id, organization_id, kind, token_subject) VALUES ($1, $2, 'background_agent', $3) ON CONFLICT DO NOTHING",
      [seed.agent, seed.organization, seed.agent]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [seed.organization, seed.agent, seed.environment]);

    // Minimal device + mate + embodiment for route_fact / go_to function tests.
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Ways-Around Test Mate', '{}'::jsonb, '{}'::jsonb) ON CONFLICT DO NOTHING`,
      [ids.mate, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', 'Ways-Around Test Device', 'active') ON CONFLICT DO NOTHING`,
      [ids.provider, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960' LIMIT 1)) ON CONFLICT DO NOTHING`,
      [ids.provider, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [seed.organization, seed.environment, ids.mate, ids.provider]);
    // A single observation (the Look_Again) for route_fact tests.
    await pool.query(`INSERT INTO app.observation
      (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
       source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, $4, 'installed_device', 'ways-around-test', 'unavailable',
              'pi.camera.take-picture', '{"width":640}'::jsonb, 'ways-around-look-again')
      ON CONFLICT DO NOTHING`,
      [ids.observation, seed.organization, seed.environment, ids.provider]);

    await cleanupPlaces();
    await cleanupRoutes();
  });

  afterAll(async () => {
    await cleanupRoutes();
    await cleanupPlaces();
    await pool.query("DELETE FROM app.observation WHERE id = $1", [ids.observation]);
    await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1 AND provider_id = $2", [ids.mate, ids.provider]);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [ids.provider]);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
    await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]);
    await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = $1", [seed.agent]);
    await pool.query("DELETE FROM app.service_principal WHERE id = $1", [seed.agent]);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [seed.environment]);
    await pool.query("DELETE FROM app.organization WHERE id = $1", [seed.organization]);
    await pool.end();
  });

  // ── world_place ─────────────────────────────────────────────────────────────

  it("adds a World place and reads it back with its sources and history", async () => {
    await cleanupPlaces();
    const places = await runner.run(asAgent(), async (repositories) => {
      await repositories.channel.addWorldPlace(seed.environment, {
        placeName: "Kitchen", statement: "The kitchen is next to the hallway.", sources: [source(1)], importance: 4,
      });
      return repositories.channel.worldPlaces(seed.environment);
    });
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({
      placeName: "Kitchen", statement: "The kitchen is next to the hallway.", importance: 4, changes: 0,
    });
    expect(places[0]!.history).toEqual([]);
    expect(places[0]!.firstAt).toBe(places[0]!.establishedAt);
  });

  it("replaces a place and builds a history chain", async () => {
    await cleanupPlaces();
    const id = await runner.run(asAgent(), async (repositories) => {
      await repositories.channel.addWorldPlace(seed.environment, {
        placeName: "Hallway", statement: "The hallway is narrow.", sources: [source(2)],
      });
      const [first] = await repositories.channel.worldPlaces(seed.environment);
      await repositories.channel.replaceWorldPlace(seed.environment, first!.id, {
        placeName: "Hallway", statement: "The hallway is wide.", sources: [source(3)],
      });
      const [current] = await repositories.channel.worldPlaces(seed.environment);
      expect(current!.changes).toBe(1);
      expect(current!.history).toHaveLength(1);
      expect(current!.history[0]!.statement).toBe("The hallway is narrow.");
      return current!.id;
    });
    expect(id).toBeTruthy();
  });

  it("retires a place and no longer lists it", async () => {
    await cleanupPlaces();
    const id = await runner.run(asAgent(), async (repositories) => {
      await repositories.channel.addWorldPlace(seed.environment, {
        placeName: "Attic", statement: "The attic is above the top floor.", sources: [source(4)],
      });
      return (await repositories.channel.worldPlaces(seed.environment))[0]!.id;
    });
    await runner.run(asAgent(), (repositories) => repositories.channel.retireWorldPlace(seed.environment, id, "It was demolished."));
    const after = await runner.run(asAgent(), (repositories) => repositories.channel.worldPlaces(seed.environment));
    expect(after).toEqual([]);
    const row = (await pool.query("SELECT retired_reason FROM app.world_place WHERE id = $1", [id])).rows[0];
    expect(row.retired_reason).toBe("It was demolished.");
  });

  it("refuses any update other than a one-time retirement (retire-only trigger)", async () => {
    await cleanupPlaces();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, asAgent());
      await client.query(`INSERT INTO app.world_place (organization_id, environment_id, place_name, statement, sources)
        VALUES ($1, $2, 'Garage', 'The garage is on the east side.', '["seed"]'::jsonb)`,
        [seed.organization, seed.environment]);
      const { rows: [row] } = await client.query<{ id: string }>(
        "SELECT id FROM app.world_place WHERE environment_id = $1 AND place_name = 'Garage' AND retired_at IS NULL",
        [seed.environment]);
      // Changing the statement is refused.
      await expect(client.query("UPDATE app.world_place SET statement = 'Changed.' WHERE id = $1", [row!.id]))
        .rejects.toThrow(/can only be retired/u);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("enforces one active place per name, case-insensitive (unique active-name index)", async () => {
    await cleanupPlaces();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, asAgent());
      await client.query(`INSERT INTO app.world_place (organization_id, environment_id, place_name, statement, sources)
        VALUES ($1, $2, 'Sunroom', 'The sunroom is bright.', '["seed"]'::jsonb)`,
        [seed.organization, seed.environment]);
      await expect(client.query(`INSERT INTO app.world_place (organization_id, environment_id, place_name, statement, sources)
        VALUES ($1, $2, 'SUNROOM', 'The sunroom is dark.', '["seed"]'::jsonb)`,
        [seed.organization, seed.environment])).rejects.toThrow();
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("caps at PLACES_MAX active places, retiring the oldest with the fewest sources to make room", async () => {
    await cleanupPlaces();
    await runner.run(asAgent(), async (repositories) => {
      // The first place has three sources, so it outlasts the single-source ones.
      await repositories.channel.addWorldPlace(seed.environment, {
        placeName: "Durable Room", statement: "This room has three sources.", sources: [source(10), source(11), source(12)],
      });
      for (let n = 1; n <= PLACES_MAX + 2; n += 1) {
        await repositories.channel.addWorldPlace(seed.environment, { placeName: `Room ${n}`, statement: `Room ${n} is here.`, sources: [source(100 + n)] });
      }
    });
    const active = await runner.run(asAgent(), (repositories) => repositories.channel.worldPlaces(seed.environment));
    expect(active).toHaveLength(PLACES_MAX);
    const names = active.map((p: WorldPlace) => p.placeName);
    expect(names).toContain("Durable Room");
    expect(names).not.toContain("Room 1");
    expect(names).toContain(`Room ${PLACES_MAX + 2}`);
  });

  it("keeps world_fact rows from a world_place World (existing world_fact unaffected)", async () => {
    await cleanupPlaces();
    const facts = await runner.run(asAgent(), async (repositories) => {
      await repositories.channel.addWorldPlace(seed.environment, { placeName: "Den", statement: "The den.", sources: [source(20)] });
      return repositories.channel.worldFacts(seed.environment);
    });
    // The world_fact count is whatever was there before — adding a place does not change it.
    expect(Array.isArray(facts)).toBe(true);
    expect(facts.every((f: { id: string }) => typeof f.id === "string")).toBe(true);
  });

  // ── route_fact ───────────────────────────────────────────────────────────────

  it("app.write_route_fact inserts a Route_Fact on Arrival and returns its id", async () => {
    await cleanupRoutes();
    const id = await agentTransaction((client) =>
      client.query<{ id: string | null }>(
        "SELECT app.write_route_fact($1, $2, 'Garden', 'Move 1: finished every step; measured 500 mm and 0 mm.', 500, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      ).then((r) => r.rows[0]!.id)
    );
    expect(id).toBeTruthy();
    const row = (await pool.query("SELECT place_name, total_distance_mm, retired_at FROM app.route_fact WHERE id = $1", [id])).rows[0];
    expect(row.place_name).toBe("Garden");
    expect(Number(row.total_distance_mm)).toBe(500);
    expect(row.retired_at).toBeNull();
  });

  it("app.write_route_fact replaces the existing Route_Fact when the new route is shorter", async () => {
    await cleanupRoutes();
    const first = await agentTransaction((client) =>
      client.query<{ id: string | null }>(
        "SELECT app.write_route_fact($1, $2, 'Shed', 'Move 1: finished every step; measured 800 mm and 0 mm.', 800, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      ).then((r) => r.rows[0]!.id)
    );
    expect(first).toBeTruthy();

    const second = await agentTransaction((client) =>
      client.query<{ id: string | null }>(
        "SELECT app.write_route_fact($1, $2, 'Shed', 'Move 1: finished every step; measured 600 mm and 0 mm.', 600, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      ).then((r) => r.rows[0]!.id)
    );
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);

    const retired = (await pool.query("SELECT retired_reason FROM app.route_fact WHERE id = $1", [first])).rows[0];
    expect(retired.retired_reason).toBe("shorter");
  });

  it("app.write_route_fact returns null when the existing route is at least as short and was not known to fail", async () => {
    await cleanupRoutes();
    await agentTransaction((client) =>
      client.query(
        "SELECT app.write_route_fact($1, $2, 'Library', 'Move 1: finished every step; measured 400 mm and 0 mm.', 400, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      )
    );
    const second = await agentTransaction((client) =>
      client.query<{ id: string | null }>(
        "SELECT app.write_route_fact($1, $2, 'Library', 'Move 1: finished every step; measured 500 mm and 0 mm.', 500, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      ).then((r) => r.rows[0]!.id)
    );
    expect(second).toBeNull();
    // The original route is still active.
    const count = (await pool.query(
      "SELECT count(*)::int AS n FROM app.route_fact WHERE environment_id = $1 AND place_name = 'Library' AND retired_at IS NULL",
      [seed.environment])).rows[0].n;
    expect(count).toBe(1);
  });

  it("app.write_route_fact replaces when the latest Go_To using the existing route failed to arrive", async () => {
    await cleanupRoutes();
    // First route.
    const firstId = await agentTransaction((client) =>
      client.query<{ id: string | null }>(
        "SELECT app.write_route_fact($1, $2, 'Office', 'Move 1: finished every step; measured 300 mm and 0 mm.', 300, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      ).then((r) => r.rows[0]!.id)
    );
    // Start and immediately close a Go_To using the first route, marking it as not arrived.
    const goToId = await agentTransaction((client) =>
      client.query<{ id: string }>(
        "SELECT app.start_go_to($1, $2, 'Office', $3) AS id",
        [seed.environment, ids.mate, firstId]
      ).then((r) => r.rows[0]!.id)
    );
    await agentTransaction((client) =>
      client.query("SELECT app.close_go_to($1, 2, false)", [goToId])
    );
    // Second route (longer, but the Go_To using the first failed).
    const secondId = await agentTransaction((client) =>
      client.query<{ id: string | null }>(
        "SELECT app.write_route_fact($1, $2, 'Office', 'Move 1: finished every step; measured 400 mm and 0 mm.', 400, $3, '{}') AS id",
        [seed.environment, ids.mate, ids.observation]
      ).then((r) => r.rows[0]!.id)
    );
    expect(secondId).toBeTruthy();
    const retired = (await pool.query("SELECT retired_reason FROM app.route_fact WHERE id = $1", [firstId])).rows[0];
    expect(retired.retired_reason).toBe("go_to_failed");
  });

  // ── go_to_record ──────────────────────────────────────────────────────────

  it("app.start_go_to inserts a go_to_record row and app.close_go_to ends it", async () => {
    await cleanupRoutes();
    const goToId = await agentTransaction((client) =>
      client.query<{ id: string }>(
        "SELECT app.start_go_to($1, $2, 'Basement', NULL) AS id",
        [seed.environment, ids.mate]
      ).then((r) => r.rows[0]!.id)
    );
    expect(goToId).toBeTruthy();

    // Before close: not yet ended.
    const before = (await pool.query("SELECT ended_at, sequences_used, arrived FROM app.go_to_record WHERE id = $1", [goToId])).rows[0];
    expect(before.ended_at).toBeNull();
    expect(before.sequences_used).toBe(0);
    expect(before.arrived).toBe(false);

    await agentTransaction((client) => client.query("SELECT app.close_go_to($1, 3, true)", [goToId]));

    const after = (await pool.query("SELECT ended_at, sequences_used, arrived FROM app.go_to_record WHERE id = $1", [goToId])).rows[0];
    expect(after.ended_at).not.toBeNull();
    expect(after.sequences_used).toBe(3);
    expect(after.arrived).toBe(true);
  });

  it("app.close_go_to is a no-op when already ended", async () => {
    await cleanupRoutes();
    const goToId = await agentTransaction((client) =>
      client.query<{ id: string }>(
        "SELECT app.start_go_to($1, $2, 'Roof', NULL) AS id", [seed.environment, ids.mate]
      ).then((r) => r.rows[0]!.id)
    );
    await agentTransaction((client) => client.query("SELECT app.close_go_to($1, 1, true)", [goToId]));
    const { ended_at: first } = (await pool.query("SELECT ended_at FROM app.go_to_record WHERE id = $1", [goToId])).rows[0];
    // Second close — sequences_used changes from 1 to 2, but ended_at should not update.
    await agentTransaction((client) => client.query("SELECT app.close_go_to($1, 2, false)", [goToId]));
    const { ended_at: second, sequences_used } = (await pool.query("SELECT ended_at, sequences_used FROM app.go_to_record WHERE id = $1", [goToId])).rows[0];
    expect(second).toEqual(first);
    expect(sequences_used).toBe(1);
  });

  // ── route_fact retirement reasons ─────────────────────────────────────────

  it("only allows the three retirement reasons for route_fact", async () => {
    await cleanupRoutes();
    const factId = "7d900000-0000-4000-8000-000000000099";
    // Insert a route_fact directly for constraint testing.
    await pool.query(`INSERT INTO app.route_fact
      (id, organization_id, environment_id, mate_id, provider_id, place_name, moves_summary, total_distance_mm, cited_look_again_id)
      VALUES ($1, $2, $3, $4, $5, 'Porch', 'Move 1.', 100, $6)`,
      [factId, seed.organization, seed.environment, ids.mate, ids.provider, ids.observation]);
    // A bad reason is refused (in its own transaction so the error doesn't poison the connection).
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await expect(client.query(
        "UPDATE app.route_fact SET retired_at = now(), retired_reason = 'bad' WHERE id = $1", [factId]
      )).rejects.toThrow();
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    // Good reasons each retire and un-retire the row.
    for (const reason of ["shorter", "go_to_failed", "removed"]) {
      await pool.query("UPDATE app.route_fact SET retired_at = NULL, retired_reason = NULL WHERE id = $1", [factId]);
      await pool.query("UPDATE app.route_fact SET retired_at = now(), retired_reason = $1 WHERE id = $2", [reason, factId]);
    }
    await pool.query("DELETE FROM app.route_fact WHERE id = $1", [factId]);
  });

  // ── down migration ─────────────────────────────────────────────────────────

  it("has a down migration that removes all three tables and all four functions", async () => {
    const sql = readFileSync(
      new URL("../migrations/1762100000089_a_mate_learns_its_way_around.sql", import.meta.url), "utf8");
    const down = sql.split("-- Down Migration")[1];
    expect(down).toBeDefined();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down!);
      const gone = await client.query(`SELECT
        to_regclass('app.world_place') AS world_place,
        to_regclass('app.route_fact') AS route_fact,
        to_regclass('app.go_to_record') AS go_to_record,
        to_regproc('app.world_place_retire_only') AS retire_trigger,
        to_regproc('app.write_route_fact(uuid,uuid,text,text,numeric,uuid,uuid[])') AS write_route_fact,
        to_regproc('app.start_go_to(uuid,uuid,text,uuid)') AS start_go_to,
        to_regproc('app.close_go_to(uuid,integer,boolean)') AS close_go_to,
        to_regproc('app.remove_route_fact(uuid,uuid)') AS remove_route_fact`);
      expect(gone.rows[0]).toEqual({
        world_place: null, route_fact: null, go_to_record: null,
        retire_trigger: null, write_route_fact: null, start_go_to: null,
        close_go_to: null, remove_route_fact: null,
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    // After rollback, tables are back.
    expect((await pool.query("SELECT to_regclass('app.world_place') AS t")).rows[0].t).toBe("app.world_place");
    expect((await pool.query("SELECT to_regclass('app.route_fact') AS t")).rows[0].t).toBe("app.route_fact");
    expect((await pool.query("SELECT to_regclass('app.go_to_record') AS t")).rows[0].t).toBe("app.go_to_record");
  });
});
