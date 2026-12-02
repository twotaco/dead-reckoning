import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000073_people_in_the_channel.sql", import.meta.url);

// A made-up Organization with two Worlds and three people, used by no other test file.
const ids = Object.freeze({
  organization: "7e700000-0000-4000-8000-000000000001",
  world: "7e700000-0000-4000-8000-000000000002",
  otherWorld: "7e700000-0000-4000-8000-000000000003",
  owner: "7e700000-0000-4000-8000-000000000011",
  operator: "7e700000-0000-4000-8000-000000000012",
  observer: "7e700000-0000-4000-8000-000000000013",
});
type Person = "owner" | "operator" | "observer";
const ROLES: Record<Person, "administrator" | "operator" | "observer"> = { owner: "administrator", operator: "operator", observer: "observer" };

const as = (person: Person, operation: string, world: string = ids.world): VerifiedPrincipalContext => ({
  principalId: ids[person], principalType: "interactive_user", organizationRole: ROLES[person],
  organizationId: ids.organization, environmentIds: [world], operation,
});

describeDatabase("People in the Channel: the database", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  /** Runs statements as a runtime principal in a transaction that is always rolled back. */
  const asRuntime = async <T>(context: VerifiedPrincipalContext, callback: (client: PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query(`SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', $2, true),
        set_config('app.organization_id', $3, true), set_config('app.environment_ids', $4, true),
        set_config('app.organization_role', $5, true), set_config('app.operation', $6, true)`,
      [context.principalId, context.principalType, context.organizationId, JSON.stringify(context.environmentIds),
        context.organizationRole ?? "", context.operation]);
      return await callback(client);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  };

  const still = (person: Person, world = ids.world) => {
    const mediaId = randomUUID();
    return runner.run(as(person, "channel_speak", world), (repositories) => repositories.people.addMemberStill({
      environmentId: world, mediaId, objectKey: `org/${ids.organization}/env/${world}/stills/${mediaId}.jpg`, byteSize: 1_000, sha256: "a".repeat(64),
    })).then(() => mediaId);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'People test')", [ids.organization]);
    for (const [world, slug] of [[ids.world, "people-test-one"], [ids.otherWorld, "people-test-two"]] as const) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name, slug) VALUES ($1, $2, $3, $3)", [world, ids.organization, slug]);
    }
    for (const person of ["owner", "operator", "observer"] as const) {
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids[person], `people-test-${person}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, $3)",
        [ids.organization, ids[person], ROLES[person]]);
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("lets a member save and change their own profile, and anyone who can read the World see it", async () => {
    const saved = await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, "  Sam  "));
    expect(saved).toEqual({ userId: ids.owner, displayName: "Sam", portraitImageId: null });
    const portrait = randomUUID();
    expect(await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.setPortrait(ids.world, portrait))).toBeNull();
    await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, "Captain"));
    const replaced = randomUUID();
    expect(await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.setPortrait(ids.world, replaced))).toBe(portrait);

    const seen = await runner.run(as("observer", "tenant_read"), (repositories) => repositories.people.profiles(ids.world));
    expect(seen).toEqual([{ userId: ids.owner, displayName: "Captain", portraitImageId: replaced }]);
    const snapshot = await runner.run(as("observer", "tenant_read"), (repositories) => repositories.world.loadWorkspace(ids.world));
    expect(snapshot?.people).toEqual(seen);

    expect(await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.setPortrait(ids.world, null))).toBe(replaced);
    expect(await runner.run(as("owner", "tenant_read"), (repositories) => repositories.people.own(ids.world)))
      .toEqual({ userId: ids.owner, displayName: "Captain", portraitImageId: null });
    // The same person is someone else in another World, and has no profile there until they choose one.
    expect(await runner.run(as("owner", "tenant_read", ids.otherWorld), (repositories) => repositories.people.own(ids.otherWorld))).toBeNull();
  });

  it("keeps a member from writing another member's profile, or one in another World", async () => {
    await runner.run(as("operator", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, "Robin"));
    // Another member's row: insert and update are refused or touch nothing.
    await asRuntime(as("operator", "member_profile"), async (client) => {
      await expect(client.query(`INSERT INTO app.member_profile (organization_id, environment_id, user_id, display_name)
        VALUES ($1, $2, $3, 'Not me')`, [ids.organization, ids.world, ids.observer])).rejects.toThrow(/row-level security/u);
    });
    await asRuntime(as("observer", "member_profile"), async (client) => {
      const updated = await client.query("UPDATE app.member_profile SET display_name = 'Taken' WHERE user_id = $1", [ids.operator]);
      expect(updated.rowCount).toBe(0);
    });
    // Another World: the World is outside the session, so the repository refuses before asking.
    await expect(runner.run(as("operator", "member_profile"), (repositories) => repositories.people.saveProfile(ids.otherWorld, "Robin")))
      .rejects.toThrow(/outside/u);
    await asRuntime(as("operator", "member_profile"), async (client) => {
      await expect(client.query(`INSERT INTO app.member_profile (organization_id, environment_id, user_id, display_name)
        VALUES ($1, $2, $3, 'Robin')`, [ids.organization, ids.otherWorld, ids.operator])).rejects.toThrow(/row-level security/u);
    });
    // The wrong operation writes nothing either.
    await expect(runner.run(as("operator", "tenant_read"), (repositories) => repositories.people.saveProfile(ids.world, "Robin two")))
      .rejects.toThrow(/row-level security/u);
    const names = await runner.run(as("owner", "tenant_read"), (repositories) => repositories.people.profiles(ids.world));
    expect(names.map((profile) => profile.displayName)).toEqual(["Captain", "Robin"]);
  });

  it("lets an observer name themselves and speak, as themselves only", async () => {
    const saved = await runner.run(as("observer", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, "Kit"));
    expect(saved.displayName).toBe("Kit");
    // Every member may speak, an observer too (World Management, Judges' account).
    await runner.run(as("observer", "channel_speak"), (repositories) => repositories.channel.post({
      environmentId: ids.world, senderKind: "member", senderUserId: ids.observer, senderLabel: "Kit", wakeReason: "member", body: "Hello?",
    }));
    // Never as someone else.
    await expect(runner.run(as("observer", "channel_speak"), (repositories) => repositories.channel.post({
      environmentId: ids.world, senderKind: "member", senderUserId: ids.owner, senderLabel: "Kit", wakeReason: "member", body: "Hello?",
    }))).rejects.toThrow();
  });

  it("holds the name checks in the repository and in the table", async () => {
    for (const bad of ["", "   ", "x".repeat(41)]) {
      await expect(runner.run(as("owner", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, bad)))
        .rejects.toMatchObject({ code: "invalid_input" });
    }
    expect((await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, "y".repeat(40)))).displayName)
      .toHaveLength(40);
    for (const bad of ["", "   ", "z".repeat(41)]) {
      await asRuntime(as("owner", "member_profile"), async (client) => {
        await expect(client.query("UPDATE app.member_profile SET display_name = $2 WHERE user_id = $1", [ids.owner, bad]))
          .rejects.toThrow(/check constraint/u);
      });
    }
    await runner.run(as("owner", "member_profile"), (repositories) => repositories.people.saveProfile(ids.world, "Captain"));
    // A portrait needs a profile first.
    await expect(runner.run(as("owner", "member_profile", ids.otherWorld), (repositories) => repositories.people.setPortrait(ids.otherWorld, null)))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("stores a line with a picture and no words, and refuses a line with neither", async () => {
    const mediaId = await still("owner");
    const line = await runner.run(as("owner", "channel_speak"), (repositories) => repositories.channel.post({
      environmentId: ids.world, senderKind: "member", senderUserId: ids.owner, senderLabel: "Captain", wakeReason: "member", body: "",
      mediaIds: [mediaId],
    }));
    expect(line).toMatchObject({ body: "", mediaIds: [mediaId], senderLabel: "Captain" });
    await expect(runner.run(as("owner", "channel_speak"), (repositories) => repositories.channel.post({
      environmentId: ids.world, senderKind: "member", senderUserId: ids.owner, senderLabel: "Captain", wakeReason: "member", body: "  ",
    }))).rejects.toThrow(/channel_message_body_check/u);
  });

  it("stores a member's still, an observer's too, refuses one in another World, and keeps who showed it", async () => {
    const mediaId = await still("operator");
    const row = await pool.query("SELECT uploaded_by_user_id, media_kind, status FROM app.media_object WHERE id = $1", [mediaId]);
    expect(row.rows).toEqual([{ uploaded_by_user_id: ids.operator, media_kind: "still", status: "available" }]);
    // Every member may show a picture, an observer too (World Management, Judges' account).
    const observed = await still("observer");
    expect((await pool.query("SELECT uploaded_by_user_id FROM app.media_object WHERE id = $1", [observed])).rows).toEqual([{ uploaded_by_user_id: ids.observer }]);
    // In another World: outside the session, and refused by row security when asked directly.
    await asRuntime(as("owner", "channel_speak"), async (client) => {
      await expect(client.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status, uploaded_by_user_id)
        VALUES ($1, $2, $3, 'people-test/elsewhere.jpg', 'still', 'image/jpeg', 'available', $4)`,
      [randomUUID(), ids.organization, ids.otherWorld, ids.owner])).rejects.toThrow(/row-level security/u);
    });
    await asRuntime(as("owner", "channel_speak"), async (client) => {
      // Nor may a member say someone else showed it.
      await expect(client.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status, uploaded_by_user_id)
        VALUES ($1, $2, $3, 'people-test/forged.jpg', 'still', 'image/jpeg', 'available', $4)`,
      [randomUUID(), ids.organization, ids.world, ids.operator])).rejects.toThrow(/row-level security/u);
    });
    // Who showed it never changes, even for the database owner.
    await expect(pool.query("UPDATE app.media_object SET uploaded_by_user_id = $2 WHERE id = $1", [mediaId, ids.owner]))
      .rejects.toThrow(/never changes/u);
  });

  it("says whether a picture can go on the member's next line", async () => {
    const standing = (person: Person, mediaId: string, now?: Date) =>
      runner.run(as(person, "channel_speak"), (repositories) => repositories.people.memberStill(ids.world, mediaId, now));
    const mine = await still("owner");
    expect(await standing("owner", mine)).toBe("usable");
    expect(await standing("operator", mine)).toBe("not_found");
    expect(await standing("owner", mine, new Date(Date.now() + 61 * 60_000))).toBe("old");
    expect(await standing("owner", randomUUID())).toBe("not_found");
    expect(await standing("owner", "not-an-id")).toBe("not_found");
    // The owner's own picture, kept in another World, is not this World's.
    expect(await standing("owner", await still("owner", ids.otherWorld))).toBe("not_found");
    await runner.run(as("owner", "channel_speak"), (repositories) => repositories.channel.post({
      environmentId: ids.world, senderKind: "member", senderUserId: ids.owner, senderLabel: "Captain", wakeReason: "member", body: "Look.",
      mediaIds: [mine],
    }));
    expect(await standing("owner", mine)).toBe("used");
  });

  it("reads the lines before a sequence a page at a time, oldest first", async () => {
    const posted: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      const line = await runner.run(as("owner", "channel_speak", ids.otherWorld), (repositories) => repositories.channel.post({
        environmentId: ids.otherWorld, senderKind: "member", senderUserId: ids.owner, senderLabel: "Owner", wakeReason: "member", body: `Line ${index}`,
      }));
      posted.push(line.sequence);
    }
    const page = (before: number, limit: number) =>
      runner.run(as("observer", "tenant_read", ids.otherWorld), (repositories) => repositories.channel.channelBefore(ids.otherWorld, before, limit));
    const first = await page(posted[4]!, 2);
    expect(first.lines.map((line) => line.body)).toEqual(["Line 2", "Line 3"]);
    expect(first.more).toBe(true);
    const last = await page(first.lines[0]!.sequence, 2);
    expect(last.lines.map((line) => line.body)).toEqual(["Line 0", "Line 1"]);
    expect(last.more).toBe(false);
    expect(await page(posted[0]!, 60)).toEqual({ lines: [], more: false });
  });

  it("finds a member's line by the id their browser gave it, for ten minutes, and only theirs", async () => {
    const repeated = (person: Person, clientId: string, now?: Date) =>
      runner.run(as(person, "channel_speak"), (repositories) => repositories.people.repeatedLine(ids.world, clientId, now));
    const clientId = `pending-${randomUUID()}`;
    expect(await repeated("owner", clientId)).toBe(false);
    await runner.run(as("owner", "channel_speak"), (repositories) => repositories.channel.post({
      environmentId: ids.world, senderKind: "member", senderUserId: ids.owner, senderLabel: "Captain", wakeReason: "member", body: "Once.",
      request: { clientId },
    }));
    expect(await repeated("owner", clientId)).toBe(true);
    expect(await repeated("operator", clientId)).toBe(false);
    expect(await repeated("owner", `${clientId}-other`)).toBe(false);
    expect(await repeated("owner", clientId, new Date(Date.now() + 11 * 60_000))).toBe(false);
    expect(await repeated("owner", "x".repeat(65))).toBe(false);
  });

  it("reads proposals for some lines only, and every device's Saved_Views, under a member's read", async () => {
    const read = as("observer", "tenant_read");
    expect(await runner.run(read, (repositories) => repositories.deviceActions.proposals(ids.world, [randomUUID()]))).toEqual([]);
    expect(await runner.run(read, (repositories) => repositories.deviceActions.proposals(ids.world, ["not-an-id"]))).toEqual([]);
    expect(await runner.run(read, (repositories) => repositories.deviceActions.proposals(ids.world))).toEqual([]);
    expect(await runner.run(read, (repositories) => repositories.deviceActions.savedViews(ids.world))).toEqual([]);
  });

  it("has a Down Migration that restores the body check, and refuses while a picture-only line exists", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const client = await pool.connect();
    const state = async () => ({
      table: (await client.query("SELECT to_regclass('app.member_profile') IS NOT NULL AS present")).rows[0].present as boolean,
      column: (await client.query(`SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = 'app' AND table_name = 'media_object' AND column_name = 'uploaded_by_user_id'`)).rows[0].n as number,
      policies: (await client.query(`SELECT count(*)::int AS n FROM pg_policy
        WHERE polname IN ('media_object_insert_member', 'media_object_insert_uploader')`)).rows[0].n as number,
      index: (await client.query("SELECT to_regclass('app.channel_message_member_client_idx') IS NOT NULL AS present")).rows[0].present as boolean,
      bodyCheck: (await client.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'app.channel_message'::regclass AND conname = 'channel_message_body_check'`)).rows[0].def as string,
    });
    try {
      // Picture-only lines exist from the tests above: the Down refuses and changes nothing.
      await client.query("BEGIN");
      await expect(client.query(down)).rejects.toThrow(/picture and no words/u);
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await client.query("DELETE FROM app.channel_message WHERE btrim(body) = ''");
      await client.query(down);
      const after = await state();
      await client.query("ROLLBACK");
      expect(after).toEqual({ table: false, column: 0, policies: 0, index: false, bodyCheck: "CHECK (((btrim(body) <> ''::text) AND (length(body) <= 2000)))" });
      const before = await state();
      expect(before).toMatchObject({ table: true, column: 1, policies: 2, index: true });
      expect(before.bodyCheck).toContain("cardinality(media_ids) > 0");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const worlds = [ids.world, ids.otherWorld];
  await pool.query("DELETE FROM app.member_profile WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.channel_message WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.media_object WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.environment WHERE id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.owner, ids.operator, ids.observer]]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}
