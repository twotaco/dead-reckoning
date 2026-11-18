import fc from "fast-check";
import type { ChannelMessageRecord, TenantRepositories } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { deliver, deliverMessage, perceptionOfMessage, readingsTheLinesCover, receiversOf, untoldReadings } from "./perceptions.js";

const crewIds = ["moulder", "deep-focus", "scullery"];
const line = (over: Partial<ChannelMessageRecord> = {}): ChannelMessageRecord => ({
  id: "m1", sequence: 1, senderKind: "member", senderMateId: null, senderLabel: "Owner", addresseeMateIds: [], wakeReason: "member",
  body: "Anyone awake?", observationIds: [], mediaIds: [], request: null, createdAt: "2026-11-07T01:01:00.000Z", ...over,
});

describe("who receives a Perception", () => {
  // Property 2: A reading reaches only the Mate whose Body sensed it, and a Channel line reaches every Mate except its sender
  it("sends a reading only to the Mate whose Body sensed it, and a line to everyone but its sender", () => {
    fc.assert(fc.property(
      fc.subarray(crewIds, { minLength: 1 }), fc.constantFrom(...crewIds), fc.constantFrom("mate", "member", "card"),
      (crew, who, senderKind) => {
        const reading = receiversOf({ kind: "reading", mateId: who }, crew);
        expect(reading).toEqual(crew.includes(who) ? [who] : []);
        const said = receiversOf({ kind: "message", message: { senderKind: senderKind as "mate", senderMateId: senderKind === "mate" ? who : null, addresseeMateIds: [], request: null } }, crew);
        expect(said).toEqual(crew.filter((id) => senderKind !== "mate" || id !== who));
      },
    ));
  });

  it("gives a reading from a Shared Tool to no one, since its card is what the Mates perceive", () => {
    expect(receiversOf({ kind: "reading", mateId: null }, crewIds)).toEqual([]);
  });

  it("sends a Mate's own action result, and a note that it didn't go ahead, only to the Mate it names", () => {
    const refused = { senderKind: "director" as const, senderMateId: null, addresseeMateIds: ["moulder"], request: { refused: { what: "a run", reason: "busy" } } };
    expect(receiversOf({ kind: "message", message: refused }, crewIds)).toEqual(["moulder"]);
    expect(perceptionOfMessage(line({ ...refused, senderLabel: "Director", id: "d1" }))).toMatchObject({ kind: "result", from: "director" });
  });

  it("sends a Direction line to no one", () => {
    const direction = { senderKind: "director" as const, senderMateId: null, addresseeMateIds: ["moulder"], request: null };
    expect(receiversOf({ kind: "message", message: direction }, crewIds)).toEqual([]);
  });

  it("gives a Mate with no Body every Channel line like the others", () => {
    expect(receiversOf({ kind: "message", message: { senderKind: "member", senderMateId: null, addresseeMateIds: [], request: null } }, crewIds)).toContain("scullery");
  });
});

describe("delivering a Perception", () => {
  const queue = () => {
    const queued: Record<string, unknown>[] = [];
    const repositories = {
      pendingWork: { enqueue: async (work: Record<string, unknown>) => { queued.push(work); return "job"; } },
      channel: { crew: async () => crewIds.map((id) => ({ id })) },
    } as unknown as TenantRepositories;
    return { queued, repositories };
  };

  it("queues one job for the Perception, with a dedupe key of its own, starting a new Moment", async () => {
    const { queued, repositories } = queue();
    await deliverMessage(repositories, "env", line());
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      environmentId: "env", kind: "perceive", dedupeKey: "perceive:m1",
      payload: { perception: { id: "m1", kind: "told", from: "member" }, receiverMateIds: crewIds, mateLines: 0 },
    });
  });

  it("keeps a Mate's line in the Moment it came from, and queues nothing without receivers", async () => {
    const { queued, repositories } = queue();
    await deliverMessage(repositories, "env", line({ id: "m2", senderKind: "mate", senderMateId: "moulder" }), { momentId: "moment-1", mateLines: 2 });
    expect(queued[0]).toMatchObject({ payload: { receiverMateIds: ["deep-focus", "scullery"], momentId: "moment-1", mateLines: 2 } });
    await deliver(repositories, "env", perceptionOfMessage(line({ id: "m3" })), []);
    expect(queued).toHaveLength(1);
  });
});

describe("what a member has not been told", () => {
  it("judges only the readings the newest lines can cover, and all of them when the Channel was seen whole", () => {
    const readings = [{ at: "2026-11-01T09:00:00Z" }, { at: "2026-11-01T10:00:00Z" }, { at: "2026-11-01T11:00:00Z" }];
    const lines = [{ createdAt: "2026-11-01T10:00:00Z" }, { createdAt: "2026-11-01T10:30:00Z" }];
    expect(readingsTheLinesCover(readings, lines, 2)).toEqual([readings[1], readings[2]]);
    expect(readingsTheLinesCover(readings, lines, 3)).toEqual(readings);
    expect(readingsTheLinesCover(readings, [], 200)).toEqual(readings);
  });

  it("drops a reading that a later line cites, whoever said it, and keeps the order of the rest", () => {
    const readings = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(untoldReadings(readings, [{ observationIds: ["b"] }, { observationIds: [] }, {}])).toEqual([{ id: "a" }, { id: "c" }]);
    expect(untoldReadings(readings, [])).toEqual(readings);
    expect(untoldReadings(readings, [{ observationIds: ["a", "b", "c", "z"] }])).toEqual([]);
  });

  // Property 5: A Mate's "perceived since" list contains only readings its own Body reported and no reading the member has been told
  it("lists only readings its own Body reported and none the member has been told", () => {
    const reading = fc.record({ id: fc.uuid(), providerId: fc.constantFrom("p-cam", "p-roomba", "p-humidity") });
    fc.assert(fc.property(
      fc.uniqueArray(reading, { selector: (item) => item.id, maxLength: 12 }), fc.constantFrom("p-cam", "p-roomba"), fc.nat(),
      (all, body, citedCount) => {
        // The repository reads one device's readings; the Mate is given them without the ones a line cites.
        const own = all.filter((item) => item.providerId === body);
        const cited = own.slice(0, citedCount % (own.length + 1)).map((item) => item.id);
        const given = untoldReadings(own, [{ observationIds: [...cited, ...all.filter((item) => item.providerId !== body).map((item) => item.id)] }]);
        expect(given.every((item) => item.providerId === body)).toBe(true);
        expect(given.some((item) => cited.includes(item.id))).toBe(false);
        expect(given.map((item) => item.id)).toEqual(own.filter((item) => !cited.includes(item.id)).map((item) => item.id));
      },
    ));
  });
});
