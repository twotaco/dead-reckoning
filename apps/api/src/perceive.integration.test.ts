/**
 * The speaking loop against PostgreSQL, with a stub model. Runs only when POSTGRES_TEST_DATABASE_URL is set
 * (a throwaway database with the migrations applied).
 */
import type { ChannelModel, MateThought, ThoughtInput } from "@dead-reckoning/application";
import { PgTenantTransactionRunner, type ClaimedWork, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { channelWorkHandlers } from "./channel-work.js";
import { deliverMessage } from "./perceptions.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const world = "7f100000-0000-4000-8000-000000000f01";
const mates = { first: "7f100000-0000-4000-8000-000000000f02", second: "7f100000-0000-4000-8000-000000000f03", third: "7f100000-0000-4000-8000-000000000f04" };

const as = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds: [world], operation,
});

/** The step whose number an Urge reaches, for stubs that think in numbers. */
const stepAt = (urge: number): MateThought["urgeStep"] => (urge >= 0.9 ? "new_and_matters_now" : urge >= 0.7 ? "new" : urge >= 0.4 ? "small" : "nothing");

describeDatabase("PostgreSQL perceive work", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.mate_thought WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.channel_message WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.model_usage_record WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.turn_input_record WHERE environment_id = $1", [world]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Perceive test world') ON CONFLICT DO NOTHING", [world, seed.organization]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [seed.organization, seed.agent, world]);
    await cleanup();
    await pool.query("DELETE FROM app.mate WHERE environment_id = $1", [world]);
    for (const [id, name] of [[mates.first, "Ash"], [mates.second, "Birch"], [mates.third, "Cedar"]] as const) {
      await pool.query(
        "INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)",
        [id, seed.organization, world, name]);
    }
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.mate WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [world]);
    await pool.end();
  });

  const job = (kind: ClaimedWork["kind"], payload: Record<string, unknown>, attempts = 1): ClaimedWork => ({
    id: "job", organizationId: seed.organization, environmentId: world, kind, payload, attempts, agentPrincipalId: seed.agent,
  });
  const thought = (urge: number) => async (input: ThoughtInput): Promise<MateThought> =>
    ({ urgeStep: input.mate.name === "Birch" ? stepAt(urge) : "nothing", urge: input.mate.name === "Birch" ? urge : 0.1, importance: 3, reason: "Because.", text: `${input.mate.name} thinks.`, cites: [] });

  it("delivers a card to every Mate, keeps every Thought, and lets only the highest Urge speak, once", async () => {
    const model = {
      think: vi.fn(thought(0.9)),
      speak: vi.fn(async () => ({ say: "I'm here.", addressMateIds: [], showImage: false, picture: null, propose: null })),
      summarize: vi.fn(async () => "Quiet."),
    } as unknown as ChannelModel;
    const handlers = channelWorkHandlers({ runner, model });

    // A Shared Tool's card, which every Mate perceives (a member's line takes the same path).
    await runner.run(as("character_write"), async (repositories) => {
      const card = await repositories.channel.post({ environmentId: world, senderKind: "card", senderLabel: "Humidity sensor", body: "Reading 86%." });
      await deliverMessage(repositories, world, card);
    });
    const queued = await pool.query("SELECT payload, dedupe_key FROM app.pending_work WHERE environment_id = $1 AND kind = 'perceive'", [world]);
    expect(queued.rows).toHaveLength(1);
    const payload = queued.rows[0].payload as { receiverMateIds: string[] };
    expect([...payload.receiverMateIds].sort()).toEqual(Object.values(mates).sort());

    await handlers.perceive!(job("perceive", payload as unknown as Record<string, unknown>), as);
    const thoughts = await pool.query("SELECT mate_id, spoke, channel_message_id FROM app.mate_thought WHERE environment_id = $1", [world]);
    expect(thoughts.rows).toHaveLength(3);
    const spoke = thoughts.rows.filter((row) => row.spoke);
    expect(spoke).toHaveLength(1);
    expect(spoke[0].mate_id).toBe(mates.second);
    const line = await pool.query("SELECT id, sender_mate_id, body FROM app.channel_message WHERE environment_id = $1 AND sender_kind = 'mate'", [world]);
    expect(line.rows).toEqual([expect.objectContaining({ sender_mate_id: mates.second, body: "I'm here.", id: spoke[0].channel_message_id })]);
    // Its line is the next Perception, for the other two, in the same Moment.
    const next = await pool.query("SELECT payload FROM app.pending_work WHERE environment_id = $1 AND kind = 'perceive' AND dedupe_key = $2", [world, `perceive:${line.rows[0].id}`]);
    expect(next.rows[0].payload).toMatchObject({ mateLines: 1, momentId: expect.any(String) });
    expect([...next.rows[0].payload.receiverMateIds].sort()).toEqual([mates.first, mates.third].sort());

    // A retry of the same job finds the Thought spoke: no second line, and no new Thoughts.
    await handlers.perceive!(job("perceive", payload as unknown as Record<string, unknown>, 2), as);
    expect((await pool.query("SELECT 1 FROM app.channel_message WHERE environment_id = $1 AND sender_kind = 'mate'", [world])).rows).toHaveLength(1);
    expect((await pool.query("SELECT 1 FROM app.mate_thought WHERE environment_id = $1", [world])).rows).toHaveLength(3);
  });

  it("leaves a retried job with one Thought per Mate when one think failed the first time", async () => {
    await cleanup();
    let failures = 1;
    const model = {
      think: vi.fn(async (input: ThoughtInput) => {
        if (input.mate.name === "Cedar" && failures-- > 0) throw new Error("timed out");
        return { urgeStep: "nothing", urge: 0.2, importance: 2, reason: "Quiet.", text: `${input.mate.name} thinks.`, cites: [] } satisfies MateThought;
      }),
      speak: vi.fn(),
    } as unknown as ChannelModel;
    const handlers = channelWorkHandlers({ runner, model });
    const payload = {
      perception: { id: "7f100000-0000-4000-8000-0000000000a1", kind: "told", source: "Owner", summary: "Hello.", at: new Date().toISOString(), from: "card" },
      receiverMateIds: Object.values(mates), momentId: "7f100000-0000-4000-8000-0000000000a2", mateLines: 0,
    };
    await expect(handlers.perceive!(job("perceive", payload, 1), as)).rejects.toThrow("Cedar could not think");
    expect((await pool.query("SELECT 1 FROM app.mate_thought WHERE environment_id = $1", [world])).rows).toHaveLength(2);
    await handlers.perceive!(job("perceive", payload, 2), as);
    expect((await pool.query("SELECT 1 FROM app.mate_thought WHERE environment_id = $1", [world])).rows).toHaveLength(3);
    expect(model.speak).not.toHaveBeenCalled();
  });
});
