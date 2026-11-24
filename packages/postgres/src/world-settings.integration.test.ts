import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { readSpendAlarm, readTalkativeness, WorldSetupError, type DirectorSettings } from "./world-setup-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const MARK = "settings-test:";
const people = { operator: "7f200000-0000-4000-8000-000000000001", observer: "7f200000-0000-4000-8000-000000000002" } as const;

const member = (organizationRole: "administrator" | "operator" | "observer", operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: organizationRole === "administrator" ? seed.owner : people[organizationRole], principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

const base: DirectorSettings = { scenario: "Rounds.", heartbeatMinutes: null, mode: "setup", hours: null };

describe("reading Talkativeness and the Spend_Alarm", () => {
  it("reads 1.0 when a profile has no valid Talkativeness", () => {
    expect(readTalkativeness({})).toBe(1);
    expect(readTalkativeness(null)).toBe(1);
    expect(readTalkativeness({ talkativeness: "chatty" })).toBe(1);
    expect(readTalkativeness({ talkativeness: 3 })).toBe(1);
    expect(readTalkativeness({ talkativeness: 0.2 })).toBe(1);
    expect(readTalkativeness({ talkativeness: 0.5 })).toBe(0.5);
    expect(readTalkativeness({ talkativeness: 1.5 })).toBe(1.5);
  });

  it("reads no alarm unless the World holds a whole number from 1", () => {
    expect(readSpendAlarm({})).toBeNull();
    expect(readSpendAlarm(undefined)).toBeNull();
    expect(readSpendAlarm({ spendAlarmTokens: 0 })).toBeNull();
    expect(readSpendAlarm({ spendAlarmTokens: 2.5 })).toBeNull();
    expect(readSpendAlarm({ spendAlarmTokens: "9" })).toBeNull();
    expect(readSpendAlarm({ spendAlarmTokens: 200_000 })).toBe(200_000);
  });
});

describeDatabase("World settings: Talkativeness and the Spend_Alarm", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let originalDirector: unknown;

  const profileOf = async (mateId: string) =>
    (await pool.query("SELECT profile FROM app.mate WHERE id = $1", [mateId])).rows[0].profile as Record<string, unknown>;
  const directorOf = async () =>
    (await pool.query("SELECT director FROM app.environment WHERE id = $1", [seed.environment])).rows[0].director as Record<string, unknown>;
  const newMate = (name: string, talkativeness?: number, context = member("administrator")) =>
    runner.run(context, (repositories) => repositories.worldSetup.createMate(seed.environment, {
      name: `${MARK}${name}`, identitySummary: "Tests settings.", traits: ["calm"], ...(talkativeness === undefined ? {} : { talkativeness }),
    }));
  const saveDirector = (settings: Partial<DirectorSettings>, context = member("administrator")) =>
    runner.run(context, (repositories) => repositories.worldSetup.setDirector(seed.environment, { ...base, ...settings }));

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    originalDirector = (await pool.query("SELECT director FROM app.environment WHERE id = $1", [seed.environment])).rows[0].director;
    await pool.query("DELETE FROM app.mate WHERE display_name LIKE $1", [`${MARK}%`]);
    for (const role of ["operator", "observer"] as const) {
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2) ON CONFLICT DO NOTHING", [people[role], `${MARK}${role}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, $3, 'active') ON CONFLICT DO NOTHING",
        [seed.organization, people[role], role]);
    }
  });

  afterAll(async () => {
    await pool.query("DELETE FROM app.mate WHERE display_name LIKE $1", [`${MARK}%`]);
    for (const role of ["operator", "observer"] as const) {
      await pool.query("DELETE FROM app.membership WHERE user_id = $1", [people[role]]);
      await pool.query("DELETE FROM app.app_user WHERE id = $1", [people[role]]);
    }
    await pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(originalDirector)]);
    await pool.end();
  });

  it("starts a new Mate at 1.0 and keeps a chosen value", async () => {
    expect((await profileOf(await newMate("plain"))).talkativeness).toBe(1);
    expect((await profileOf(await newMate("quiet", 0.5))).talkativeness).toBe(0.5);
    expect((await profileOf(await newMate("chatty", 1.5))).talkativeness).toBe(1.5);
  });

  it("refuses a Talkativeness outside 0.5 to 1.5, on a new Mate and on an edit", async () => {
    for (const bad of [0.49, 1.51, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(newMate(`bad-${bad}`, bad)).rejects.toMatchObject({ code: "invalid_input" });
    }
    const id = await newMate("edited");
    for (const bad of [0.1, 2, Number.NaN]) {
      await expect(runner.run(member("administrator"), (repositories) => repositories.worldSetup.updateMate(seed.environment, id, {
        name: `${MARK}edited`, identitySummary: "Tests settings.", traits: [], talkativeness: bad,
      }))).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect((await profileOf(id)).talkativeness).toBe(1);
  });

  it("changes Talkativeness on an edit that gives it, and leaves it alone on one that does not", async () => {
    const id = await newMate("changes", 0.7);
    const edit = (talkativeness?: number) => runner.run(member("administrator"), (repositories) => repositories.worldSetup.updateMate(seed.environment, id, {
      name: `${MARK}changes`, identitySummary: "Edited.", traits: ["calm"], ...(talkativeness === undefined ? {} : { talkativeness }),
    }));
    await edit();
    expect(await profileOf(id)).toMatchObject({ identitySummary: "Edited.", talkativeness: 0.7 });
    await edit(1.3);
    expect((await profileOf(id)).talkativeness).toBe(1.3);
  });

  it("saves a voice, background and sample lines, replacing the older fields the page showed folded into the background", async () => {
    const id = await newMate("character");
    await pool.query(`UPDATE app.mate SET profile = profile || '{"voice":"Old voice.","lens":"Old lens.","recurringConcerns":["the couch"],"establishedFacts":["A Roomba."],"sampleLines":["Old line."]}'::jsonb WHERE id = $1`, [id]);
    const snapshot = await runner.run(member("administrator", "tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(snapshot!.mates.find((mate) => mate.id === id)?.character).toEqual({
      voice: "Old voice.", background: "Old lens.\n\nOften on their mind: the couch.\n\nKnown about them: A Roomba.", sampleLines: ["Old line."],
    });

    const edit = (character?: Record<string, unknown>) => runner.run(member("administrator"), (repositories) => repositories.worldSetup.updateMate(seed.environment, id, {
      name: `${MARK}character`, identitySummary: "x".repeat(2_000), traits: ["calm"], ...(character === undefined ? {} : { character }),
    }));
    // An edit without the character, such as the voice and hearing panel's, leaves it all as it was.
    await edit();
    expect(await profileOf(id)).toMatchObject({ lens: "Old lens.", voice: "Old voice." });

    await edit({ voice: "New voice.", background: "New background.", sampleLines: ["New line."] });
    const saved = await profileOf(id);
    expect(saved).toMatchObject({ voice: "New voice.", background: "New background.", sampleLines: ["New line."], recurringConcerns: [], establishedFacts: [] });
    expect(saved.lens).toBeUndefined();

    // Emptied on the page, each part is removed.
    await edit({ voice: "", background: "", sampleLines: [] });
    const cleared = await profileOf(id);
    expect([cleared.voice, cleared.background, cleared.sampleLines]).toEqual([undefined, undefined, undefined]);
  });

  it("reads a Mate with no value in its profile as 1.0", async () => {
    const id = await newMate("legacy");
    await pool.query("UPDATE app.mate SET profile = profile - 'talkativeness' WHERE id = $1", [id]);
    const snapshot = await runner.run(member("administrator", "tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(snapshot!.mates.find((mate) => mate.id === id)?.talkativeness).toBe(1);
  });

  it("lets only a member who may edit the setup change Talkativeness or the alarm", async () => {
    const id = await newMate("guarded", 0.9);
    for (const role of ["operator", "observer"] as const) {
      await expect(newMate(`denied-${role}`, 1, member(role, "tenant_read"))).rejects.toBeInstanceOf(WorldSetupError);
      await expect(runner.run(member(role, "tenant_read"), (repositories) => repositories.worldSetup.updateMate(seed.environment, id, {
        name: `${MARK}guarded`, identitySummary: "x", traits: [], talkativeness: 1.4,
      }))).rejects.toMatchObject({ code: "not_authorized" });
      await expect(saveDirector({ spendAlarm: 1000 }, member(role, "tenant_read"))).rejects.toMatchObject({ code: "not_authorized" });
    }
    expect((await profileOf(id)).talkativeness).toBe(0.9);
    expect((await directorOf()).spendAlarmTokens).toBeUndefined();
  });

  it("refuses an alarm that is not a positive whole number", async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000_000_000]) {
      await expect(saveDirector({ spendAlarm: bad })).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect((await directorOf()).spendAlarmTokens).toBeUndefined();
  });

  it("keeps the alarm when a save leaves it out, removes it on null, and never touches the day it warned", async () => {
    await saveDirector({ spendAlarm: 250_000 });
    expect((await directorOf()).spendAlarmTokens).toBe(250_000);
    const warned = "2026-11-18";
    await pool.query("UPDATE app.environment SET director = director || jsonb_build_object('spendAlarmWarnedOn', $2::text) WHERE id = $1",
      [seed.environment, warned]);

    await saveDirector({ scenario: "Changed." });
    expect(await directorOf()).toMatchObject({ scenario: "Changed.", spendAlarmTokens: 250_000, spendAlarmWarnedOn: warned });

    await saveDirector({ spendAlarm: 300_000 });
    expect(await directorOf()).toMatchObject({ spendAlarmTokens: 300_000, spendAlarmWarnedOn: warned });

    await saveDirector({ spendAlarm: null });
    const cleared = await directorOf();
    expect(cleared.spendAlarmTokens).toBeUndefined();
    expect(cleared.spendAlarmWarnedOn).toBe(warned);
    const snapshot = await runner.run(member("administrator", "tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(snapshot!.environment.spendAlarm).toBeNull();
    await saveDirector({ spendAlarm: 5 });
    const again = await runner.run(member("administrator", "tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(again!.environment.spendAlarm).toBe(5);
  });

  it("tells a World that has no alarm from one that has", async () => {
    await pool.query("UPDATE app.environment SET director = director - 'spendAlarmTokens' WHERE id = $1", [seed.environment]);
    const snapshot = await runner.run(member("administrator", "tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(snapshot!.environment.spendAlarm).toBeNull();
  });
});
