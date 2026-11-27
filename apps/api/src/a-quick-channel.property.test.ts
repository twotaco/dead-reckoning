import type { ChannelMessageRecord, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

// A made-up World with one Mate and a member who has a name, held in memory as in a-quick-channel.test.ts.
const ORG = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WORLD = "8b1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const OWNER = "8c1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const LINES = 5;

function line(sequence: number, extra: Partial<ChannelMessageRecord> = {}): ChannelMessageRecord {
  return {
    id: `line-${sequence}`, sequence, senderKind: "mate", senderMateId: "mate-a", senderLabel: "Pebble", addresseeMateIds: [], wakeReason: "none",
    body: `Line ${sequence}`, observationIds: [], mediaIds: [], createdAt: new Date(Date.UTC(2026, 10, 24, 9, sequence)).toISOString(), ...extra,
  };
}

function harness() {
  const channel = Array.from({ length: LINES }, (_, index) => line(index + 1));
  const read: string[] = [];
  const queued: string[] = [];
  const posted: string[] = [];
  const repositories = {
    world: { loadWorkspace: async () => { read.push("whole world"); return null; } },
    people: { own: async () => ({ displayName: "Sam" }), repeatedLine: async () => false },
    deviceActions: { savedViews: async () => [], proposals: async () => [] },
    pendingWork: { enqueue: async (work: { kind: string }) => { queued.push(work.kind); } },
    channel: {
      crew: async () => [{ id: "mate-a", name: "Pebble" }],
      channelAfter: async (_world: string, after: number, limit: number) => {
        const newer = channel.filter((item) => item.sequence > after);
        return { lines: newer.slice(0, limit), more: newer.length > limit };
      },
      post: async (input: { body: string; senderUserId?: string; senderLabel: string; request?: Record<string, unknown> }) => {
        posted.push(input.body);
        const stored = line(channel.length + 1, {
          senderKind: "member", senderMateId: null, senderUserId: input.senderUserId ?? null, senderLabel: input.senderLabel,
          body: input.body, wakeReason: "member", request: input.request ?? null,
        } as Partial<ChannelMessageRecord>);
        channel.push(stored);
        return stored;
      },
      clipIds: async () => new Set<string>(),
    },
  } as unknown as TenantRepositories;
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const membership: MemberWorld = { userId: OWNER, organizationId: ORG, environmentId: WORLD, slug: "attic", name: "Attic", description: null,
    experience: null, role: "administrator", personal: false } as MemberWorld;
  const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
  const directory: WorldDirectory = {
    listWorlds: async (subject) => (subject === "owner-token" ? [membership] : []),
    createWorld: async () => { throw new Error("not used"); },
  };
  const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
  return { api, read, queued, posted };
}

const auth = { authorization: "Bearer owner-token" };

// Positions a page can really hold: the newest line it has, 0 for none, sent as a number or as its digits.
const wholeAfter = fc.integer({ min: 0, max: LINES }).chain((position) => fc.constantFrom<unknown>(position, String(position)));
// Anything that is not a whole number: fractions, negatives, words, and values of other kinds.
const notWholeAfter = fc.oneof(
  fc.double({ noNaN: true, noDefaultInfinity: true }).filter((value) => !Number.isInteger(value)),
  fc.integer({ min: -1_000_000, max: -1 }),
  fc.integer({ min: -1_000_000, max: -1 }).map(String),
  fc.string().filter((text) => !/^\s*\d+\s*$/u.test(text)),
  fc.constantFrom<unknown>(null, true, false, [], [1], {}, { after: 1 }),
);

describe("A quick Channel: properties", () => {
  // Feature: a-quick-channel, Property 2: A post with a position that is not a whole number posts nothing
  it("refuses a post whose after is not a whole number and posts or queues nothing, and answers a whole one with the new lines, the member line among them (Requirements 4.1, 4.2)", async () => {
    await fc.assert(fc.asyncProperty(fc.oneof(wholeAfter.map((after) => ({ after, whole: true })), notWholeAfter.map((after) => ({ after, whole: false }))),
      async ({ after, whole }) => {
        const { api, read, queued, posted } = harness();
        try {
          const response = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth,
            payload: { text: "Anyone home?", clientId: "sending-1", after } });
          if (!whole) {
            expect(response.statusCode).toBe(400);
            expect(posted).toEqual([]);
            expect(queued).toEqual([]);
            return;
          }
          expect(response.statusCode).toBe(200);
          const page = response.json() as { entries: { sequence: number; text: string; clientId?: string }[] };
          const position = Number(after);
          expect(page.entries.map((entry) => entry.sequence)).toEqual(Array.from({ length: LINES + 1 - position }, (_, index) => position + 1 + index));
          expect(page.entries.at(-1)).toMatchObject({ text: "Anyone home?", clientId: "sending-1" });
          expect(posted).toEqual(["Anyone home?"]);
          expect(queued).toEqual(["perceive"]);
          expect(read).not.toContain("whole world");
        } finally {
          await api.close();
        }
      }), { numRuns: 200 });
  });
});
