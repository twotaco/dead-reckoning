import type {
  ChannelMessageRecord,
  MemberProfileRecord,
  MemberStillStanding,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
} from "@dead-reckoning/postgres";
import { PeopleError } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { PgWorldService, channelCursor } from "./animates-world.js";
import { createApi } from "./app.js";
import { MAX_STILL_BYTES } from "./controllers.js";
import { LocalMissionControlService } from "./mission-control.js";
import type { SkinImageAddress, SkinImageStore } from "./skin-images.js";
import type { DeviceActionSummary } from "@dead-reckoning/postgres";
import { NAME_FIRST, UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

// Made-up people, World and Mates.
const ORG = "6e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WORLD = "0e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const OTHER = "1e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
const OWNER = "2e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const OBSERVER = "3e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const OPERATOR = "4e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";
const auth = (who: "owner" | "observer" | "operator" = "owner") => ({ authorization: `Bearer ${who}-token` });

/** A JPEG as far as the server checks one: the start-of-image marker and some bytes. */
const jpeg = (size = 2_000) => {
  const bytes = Buffer.alloc(size, 7);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  return bytes;
};

/** A skin whose backdrop is the given picture. */
const skinWith = (imageId: string) => ({
  schemaVersion: 2, name: "Porch at dusk",
  colors: {
    background: "#0b1024", surface: "#151a33", field: "#1b2140", text: "#f4efe6", textSoft: "#c9c2dc",
    muted: "#a8a0c2", border: "#394065", rule: "#232944", accent: "#ff9f1c", accentText: "#241100",
    positive: "#7ee787", caution: "#ff5d7a",
  },
  headingFont: "Creepster", bodyFont: "Nunito", headingCase: "normal", radius: 14, backdrop: { imageId },
});

function snapshot(channel: ChannelMessageRecord[], people: readonly MemberProfileRecord[],
  pictures: Readonly<{ matePortrait?: string | null; backdrop?: string | null }> = {}): WorkspaceSnapshot {
  return {
    environment: { id: WORLD, slug: "porch", name: "Porch", description: null, experience: null, timeZone: "Europe/Lisbon",
      theme: pictures.backdrop == null ? null : skinWith(pictures.backdrop), themePrompt: null,
      scenario: "", heartbeatMinutes: null, moveBudget: 10, spendAlarm: null, mode: "live", hours: null,
      // Replaced by Choose when the Channel is public, Requirement 3: the World is public from its creation, before line 1.
      createdAt: "2026-11-21T09:00:00.000Z", channelPublicFrom: "2026-11-21T09:00:00.000Z" },
    channel,
    people,
    mates: [{ id: "mate-a", name: "Pip", identitySummary: "", traits: [], talkativeness: 1, bodyProviderId: null,
      portraitImageId: pictures.matePortrait ?? null }],
    devices: [], capabilities: [], registry: [], deviceReports: [], timeline: [],
  } as unknown as WorkspaceSnapshot;
}

function line(sequence: number, extra: Partial<ChannelMessageRecord> = {}): ChannelMessageRecord {
  return {
    id: `line-${sequence}`, sequence, senderKind: "mate", senderMateId: "mate-a", senderLabel: "Pip", addresseeMateIds: [], wakeReason: "none",
    body: `Line ${sequence}`, observationIds: [], mediaIds: [], createdAt: new Date(Date.UTC(2026, 10, 21, 9, sequence)).toISOString(), ...extra,
  };
}

function harness() {
  const profiles = new Map<string, MemberProfileRecord>();
  const stills = new Map<string, Readonly<{ by: string; world: string; standing: MemberStillStanding }>>();
  const channel: ChannelMessageRecord[] = [line(1), line(2)];
  const contexts: VerifiedPrincipalContext[] = [];
  const queued: unknown[] = [];
  const stored: { key: string; bytes: number }[] = [];
  const pictures: { matePortrait: string | null; backdrop: string | null } = { matePortrait: null, backdrop: null };
  const proposals: DeviceActionSummary[] = [];
  const views: { providerId: string; name: string; stillMediaId: string | null }[] = [];
  const proposalsAsked: (readonly string[] | undefined)[] = [];

  const repositoriesFor = (context: VerifiedPrincipalContext) => ({
    world: { loadWorkspace: async () => snapshot(channel, [...profiles.values()], pictures) },
    deviceActions: {
      latest: async () => [],
      proposals: async (_world: string, messageIds?: readonly string[]) => {
        proposalsAsked.push(messageIds);
        return proposals.filter((item) => messageIds === undefined || messageIds.includes(item.channelMessageId ?? ""));
      },
      savedViews: async () => views,
    },
    people: {
      own: async () => profiles.get(context.principalId) ?? null,
      profiles: async () => [...profiles.values()],
      saveProfile: async (_world: string, displayName: string) => {
        const saved = { userId: context.principalId, displayName, portraitImageId: profiles.get(context.principalId)?.portraitImageId ?? null };
        profiles.set(context.principalId, saved);
        return saved;
      },
      setPortrait: async (_world: string, imageId: string | null) => {
        const mine = profiles.get(context.principalId);
        if (mine === undefined) throw new PeopleError("not_found", NAME_FIRST);
        profiles.set(context.principalId, { ...mine, portraitImageId: imageId });
        return mine.portraitImageId;
      },
      addMemberStill: async (input: { environmentId: string; mediaId: string }) => {
        stills.set(input.mediaId, { by: context.principalId, world: input.environmentId, standing: "usable" });
      },
      memberStill: async (environmentId: string, mediaId: string) => {
        const found = stills.get(mediaId);
        return found === undefined || found.by !== context.principalId || found.world !== environmentId ? "not_found" : found.standing;
      },
      repeatedLine: async (_world: string, clientId: string) => channel.some((item) =>
        item.senderUserId === context.principalId && item.request?.clientId === clientId),
    },
    channel: {
      crew: async () => [{ id: "mate-a", name: "Pip", profile: {}, continuity: {}, body: null }],
      post: async (message: Record<string, unknown>) => {
        const record = line(channel.length + 1, {
          senderKind: "member", senderMateId: null, senderUserId: String(message.senderUserId), senderLabel: String(message.senderLabel),
          body: String(message.body), mediaIds: (message.mediaIds as string[] | undefined) ?? [], wakeReason: "member",
          addresseeMateIds: message.addresseeMateIds as string[],
          request: (message.request as ChannelMessageRecord["request"] | undefined) ?? null,
        });
        channel.push(record);
        return record;
      },
      channelBefore: async (_world: string, before: number, limit: number) => {
        const earlier = channel.filter((item) => item.sequence < before);
        return { lines: earlier.slice(-limit), more: earlier.length > limit };
      },
      // Camera detections with clips: a member's picture is never a clip.
      clipIds: async () => new Set<string>(),
      detectionClips: async () => new Map(),
    },
    pendingWork: { enqueue: async (work: unknown) => { queued.push(work); return "job"; } },
  }) as unknown as TenantRepositories;

  const runner: TenantTransactionRunner = {
    run: async (context, operation) => {
      contexts.push(context);
      return operation(repositoriesFor(context));
    },
  };
  const membership = (userId: string, role: MemberWorld["role"]): MemberWorld =>
    ({ userId, organizationId: ORG, environmentId: WORLD, slug: "porch", name: "Porch", description: null, experience: null, role, personal: false });
  const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
  const directory: WorldDirectory = {
    listWorlds: async (subject) => (subject === "owner-token" ? [membership(OWNER, "administrator")]
      : subject === "observer-token" ? [membership(OBSERVER, "observer")]
        : subject === "operator-token" ? [membership(OPERATOR, "operator")] : []),
    createWorld: async () => { throw new Error("not used"); },
  };
  const drafts = new Map<string, Readonly<{ bytes: Uint8Array; paintedBy: string | undefined }>>();
  const kept = new Map<string, Uint8Array>();
  const keyOf = (address: SkinImageAddress) => `${address.organizationId}/${address.environmentId}/${address.imageId}`;
  const images: SkinImageStore = {
    putDraft: async (address, bytes, paintedBy) => { drafts.set(keyOf(address), { bytes, paintedBy }); },
    keep: async (address) => {
      const draft = drafts.get(keyOf(address));
      if (kept.has(keyOf(address))) return "kept";
      if (draft === undefined) return null;
      kept.set(keyOf(address), draft.bytes);
      drafts.delete(keyOf(address));
      return "moved";
    },
    // As S3SkinImageStore: only a fresh draft painted for this member, never a picture already kept.
    keepDraft: async (address, paintedBy) => {
      const draft = drafts.get(keyOf(address));
      if (draft === undefined || draft.paintedBy !== paintedBy || kept.has(keyOf(address))) return false;
      kept.set(keyOf(address), draft.bytes);
      drafts.delete(keyOf(address));
      return true;
    },
    read: async (address, { includeDraft, draftPaintedBy }) => {
      const draft = drafts.get(keyOf(address));
      const body = kept.get(keyOf(address))
        ?? (draft !== undefined && (includeDraft || (draftPaintedBy !== undefined && draft.paintedBy === draftPaintedBy)) ? draft.bytes : undefined);
      return body === undefined ? null : { body };
    },
    remove: vi.fn(async (address: SkinImageAddress) => { kept.delete(keyOf(address)); }),
    putStill: async (key, bytes) => { stored.push({ key, bytes: bytes.length }); },
    readStill: async () => ({ body: new Uint8Array([0xff, 0xd8]) }),
  };
  const painter = { paint: vi.fn(async (prompt: string) => new Uint8Array([0xff, 0xd8, prompt.length % 256])) };
  const users = new UserWorldsService(verifier, directory, runner, {}, {
    design: async () => { throw new Error("not used"); }, paint: async () => new Uint8Array(), images,
    portraits: { painter, styleReferences: async () => [] },
  });
  const api = createApi({ missionControl: new LocalMissionControlService(), users });
  const keepPicture = (imageId: string) => kept.set(keyOf({ organizationId: ORG, environmentId: WORLD, imageId }), new Uint8Array([0xff, 0xd8]));
  const isKept = (imageId: string) => kept.has(keyOf({ organizationId: ORG, environmentId: WORLD, imageId }));
  return {
    api, profiles, stills, channel, contexts, queued, stored, kept, images, painter, pictures, keepPicture, isKept, proposals, views, proposalsAsked,
  };
}

describe("People in the Channel: the API", () => {
  it("needs a name before a member speaks, then sends each line under it", async () => {
    const { api, channel, queued, contexts } = harness();
    const before = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(), payload: { text: "Hello" } });
    expect(before.statusCode).toBe(400);
    expect(before.json().message).toBe("Choose what the Mates call you first.");
    expect(channel).toHaveLength(2);

    const named = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "  Sam " } });
    expect(named.statusCode).toBe(200);
    expect(named.json().me).toEqual({ userId: OWNER, displayName: "Sam", portraitUrl: null });
    expect(contexts.some((context) => context.operation === "member_profile")).toBe(true);

    const spoken = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(), payload: { text: "Pip, look at this." } });
    expect(spoken.statusCode).toBe(200);
    expect(channel.at(-1)).toMatchObject({ senderKind: "member", senderUserId: OWNER, senderLabel: "Sam", body: "Pip, look at this." });
    expect(queued.at(-1)).toMatchObject({ kind: "perceive", payload: { perception: { from: "member", source: "Sam" } } });
  });

  it("refuses a name that is empty or over 40 characters, and lets an observer name themselves", async () => {
    const { api, profiles } = harness();
    for (const displayName of ["", "   ", "x".repeat(41), 7]) {
      const refused = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName } });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().message).toBe("A name is 1 to 40 characters.");
    }
    expect(profiles.size).toBe(0);
    const observer = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth("observer"), payload: { displayName: "Kit" } });
    expect(observer.statusCode).toBe(200);
    expect(observer.json().me).toMatchObject({ userId: OBSERVER, displayName: "Kit" });
  });

  it("keeps a member's picture as a still and sends it on a line, with or without words", async () => {
    const { api, channel, stored, contexts } = harness();
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "Sam" } });
    const upload = await api.inject({
      method: "POST", url: `/api/worlds/${WORLD}/channel/pictures`, headers: { ...auth(), "content-type": "image/jpeg" }, payload: jpeg(),
    });
    expect(upload.statusCode).toBe(200);
    const { mediaId } = upload.json() as { mediaId: string };
    expect(stored).toEqual([{ key: `org/${ORG}/env/${WORLD}/stills/${mediaId}.jpg`, bytes: 2_000 }]);
    expect(contexts.at(-1)?.operation).toBe("channel_speak");

    const shown = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(), payload: { text: "", mediaId } });
    expect(shown.statusCode).toBe(200);
    expect(channel.at(-1)).toMatchObject({ body: "", mediaIds: [mediaId], senderLabel: "Sam" });
    const entry = (shown.json().smallWorld.channel as Record<string, unknown>[]).at(-1);
    expect(entry).toMatchObject({
      kind: "member", text: "", senderUserId: OWNER, speaker: "Sam", showedPicture: true,
      pictureUrl: `/api/worlds/${WORLD}/stills/${mediaId}.jpg`, sequence: channel.length,
    });

    const neither = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(), payload: { text: "  " } });
    expect(neither.statusCode).toBe(400);
  });

  it("refuses a picture that is another member's, from another World, already on a line, or over an hour old", async () => {
    const { api, stills, channel } = harness();
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "Sam" } });
    stills.set("1f000000-0000-4000-8000-000000000001", { by: OBSERVER, world: WORLD, standing: "usable" });
    stills.set("1f000000-0000-4000-8000-000000000002", { by: OWNER, world: OTHER, standing: "usable" });
    stills.set("1f000000-0000-4000-8000-000000000003", { by: OWNER, world: WORLD, standing: "used" });
    stills.set("1f000000-0000-4000-8000-000000000004", { by: OWNER, world: WORLD, standing: "old" });
    const lines = channel.length;
    const messages: string[] = [];
    for (const mediaId of [...stills.keys(), "not-a-picture", 42]) {
      const refused = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(), payload: { text: "Look", mediaId } });
      expect(refused.statusCode).toBe(400);
      messages.push(refused.json().message as string);
    }
    expect(messages).toEqual([
      "That picture isn't one you showed in this World. Choose it again.",
      "That picture isn't one you showed in this World. Choose it again.",
      "That picture is already on a line. Choose it again to show it once more.",
      "That picture was chosen over an hour ago. Choose it again.",
      "That picture isn't one you showed in this World. Choose it again.",
      "That picture isn't one you showed in this World. Choose it again.",
    ]);
    expect(channel).toHaveLength(lines);
  });

  it("refuses an upload that is not a JPEG or is over the limit for stills, and one from an observer", async () => {
    const { api, stored } = harness();
    const url = `/api/worlds/${WORLD}/channel/pictures`;
    const png = await api.inject({ method: "POST", url, headers: { ...auth(), "content-type": "image/png" }, payload: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
    expect(png.statusCode).toBe(400);
    expect(png.json().message).toBe("That picture isn't a JPEG. Try a photo or a screenshot.");
    const notJpeg = await api.inject({ method: "POST", url, headers: { ...auth(), "content-type": "image/jpeg" }, payload: Buffer.alloc(500, 1) });
    expect(notJpeg.statusCode).toBe(400);
    expect(notJpeg.json().message).toBe("That picture isn't a JPEG. Try a photo or a screenshot.");
    const large = await api.inject({ method: "POST", url, headers: { ...auth(), "content-type": "image/jpeg" }, payload: jpeg(MAX_STILL_BYTES + 1) });
    expect(large.statusCode).toBe(400);
    expect(large.json().message).toBe("That picture is too large. Pictures are at most 1.5 MB.");
    expect(stored).toEqual([]);
    // An observer may show a picture too (World Management, Judges' account: every member may speak).
    const observer = await api.inject({ method: "POST", url, headers: { ...auth("observer"), "content-type": "image/jpeg" }, payload: jpeg() });
    expect(observer.statusCode).toBe(200);
    expect(stored).toHaveLength(1);
  });

  it("paints a portrait draft, saves it, replaces it with a photo, and removes it", async () => {
    const { api, painter, kept, images } = harness();
    const unnamed = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/me/portrait/design`, headers: auth(), payload: { description: "Curly hair" } });
    expect(unnamed.statusCode).toBe(400);
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "Sam" } });
    const draft = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/me/portrait/design`, headers: auth(), payload: { description: "Curly hair, round glasses" } });
    expect(draft.statusCode).toBe(200);
    const { imageId, url } = draft.json() as { imageId: string; url: string };
    expect(url).toBe(`/api/worlds/${WORLD}/skin/${imageId}.jpg`);
    expect(painter.paint.mock.calls[0]![0]).toContain('"Curly hair, round glasses"');
    expect(painter.paint.mock.calls[0]![0]).toContain('named "Sam"');

    const saved = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(), payload: { imageId } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().me.portraitUrl).toBe(url);
    expect(saved.json().smallWorld.people).toEqual([{ userId: OWNER, displayName: "Sam", portraitUrl: url }]);

    const photo = await api.inject({
      method: "PUT", url: `/api/worlds/${WORLD}/me/portrait/photo`, headers: { ...auth(), "content-type": "image/jpeg" }, payload: jpeg(3_000),
    });
    expect(photo.statusCode).toBe(200);
    const photoUrl = photo.json().me.portraitUrl as string;
    expect(photoUrl).not.toBe(url);
    // The painted one it replaced is gone; the photo is kept.
    expect(images.remove).toHaveBeenCalledWith({ organizationId: ORG, environmentId: WORLD, imageId });
    expect(kept.size).toBe(1);

    const removed = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(), payload: { imageId: null } });
    expect(removed.json().me.portraitUrl).toBeNull();
    expect(kept.size).toBe(0);

    const someoneElses = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(), payload: { imageId: "4f000000-0000-4000-8000-000000000009" } });
    expect(someoneElses.statusCode).toBe(400);
    const notJpeg = await api.inject({
      method: "PUT", url: `/api/worlds/${WORLD}/me/portrait/photo`, headers: { ...auth(), "content-type": "image/jpeg" }, payload: Buffer.alloc(500, 1),
    });
    expect(notJpeg.statusCode).toBe(400);
  });

  it("gives the snapshot its people, the member's own entry, and each line's sequence and sender", async () => {
    const { api, channel } = harness();
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth("observer"), payload: { displayName: "Kit" } });
    const view = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: auth() })).json();
    expect(view.me).toEqual({ userId: OWNER, displayName: null, portraitUrl: null });
    expect(view.smallWorld.people).toEqual([{ userId: OBSERVER, displayName: "Kit", portraitUrl: null }]);
    expect(view.smallWorld.channel.map((entry: { sequence: number; senderUserId: string | null }) => [entry.sequence, entry.senderUserId]))
      .toEqual(channel.map((item) => [item.sequence, null]));
  });

  it("keeps the name an existing line was sent under", async () => {
    const { api, channel } = harness();
    channel.push(line(3, { senderKind: "member", senderMateId: null, senderUserId: OWNER, senderLabel: "Owner", body: "Before names." }));
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "Sam" } });
    const view = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: auth() })).json();
    expect(view.smallWorld.channel.at(-1)).toMatchObject({ speaker: "Owner", senderUserId: OWNER, kind: "member" });
  });

  it("pages through the Channel with before, oldest first", async () => {
    const { api, channel } = harness();
    for (let sequence = 3; sequence <= 130; sequence += 1) channel.push(line(sequence));
    const first = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=101`, headers: auth() });
    expect(first.statusCode).toBe(200);
    const page = first.json() as { entries: { sequence: number }[]; more: boolean };
    expect(page.entries.map((entry) => entry.sequence)).toEqual(Array.from({ length: 60 }, (_, index) => 41 + index));
    expect(page.more).toBe(true);
    const last = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=41`, headers: auth() })).json();
    expect(last.entries).toHaveLength(40);
    expect(last.more).toBe(false);
    expect(last.entries[0]).toMatchObject({ sequence: 1, speaker: "Pip", proposal: null });
    for (const before of ["", "0", "-3", "1.5", "abc"]) {
      expect((await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=${before}`, headers: auth() })).statusCode).toBe(400);
    }
    expect((await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=10` })).statusCode).toBe(401);
  });

  it("never lets an observer or an operator take over or delete a Mate's portrait, the backdrop or another member's portrait", async () => {
    const { api, profiles, pictures, keepPicture, isKept, images } = harness();
    const matePortrait = "6f000000-0000-4000-8000-000000000001";
    const backdrop = "6f000000-0000-4000-8000-000000000002";
    keepPicture(matePortrait);
    keepPicture(backdrop);
    pictures.matePortrait = matePortrait;
    pictures.backdrop = backdrop;
    // The owner saves a painted portrait of their own.
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "Sam" } });
    const draft = (await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/me/portrait/design`, headers: auth(), payload: { description: "Glasses" } })).json();
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(), payload: { imageId: draft.imageId } });
    const ownerPortrait = draft.imageId as string;
    expect(isKept(ownerPortrait)).toBe(true);

    for (const who of ["observer", "operator"] as const) {
      await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(who), payload: { displayName: who } });
      const id = who === "observer" ? OBSERVER : OPERATOR;
      for (const target of [matePortrait, backdrop, ownerPortrait]) {
        const taken = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(who), payload: { imageId: target } });
        expect(taken.statusCode).toBe(400);
        expect(profiles.get(id)?.portraitImageId).toBeNull();
      }
      // Then removing or replacing their own portrait deletes nothing of anyone else's.
      await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(who), payload: { imageId: null } });
      await api.inject({
        method: "PUT", url: `/api/worlds/${WORLD}/me/portrait/photo`, headers: { ...auth(who), "content-type": "image/jpeg" }, payload: jpeg(),
      });
    }
    // A draft painted for the owner can't be claimed by anyone else.
    const ownersDraft = (await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/me/portrait/design`, headers: auth(), payload: { description: "Hat" } })).json();
    for (const who of ["observer", "operator"] as const) {
      expect((await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth(who), payload: { imageId: ownersDraft.imageId } })).statusCode).toBe(400);
    }
    for (const target of [matePortrait, backdrop, ownerPortrait]) {
      expect(isKept(target)).toBe(true);
      expect(images.remove).not.toHaveBeenCalledWith({ organizationId: ORG, environmentId: WORLD, imageId: target });
    }
    expect(profiles.get(OWNER)?.portraitImageId).toBe(ownerPortrait);
  });

  it("deletes a replaced portrait only when nothing else in the World shows it", async () => {
    const { api, profiles, pictures, keepPicture, isKept, images } = harness();
    const matePortrait = "6f000000-0000-4000-8000-000000000003";
    keepPicture(matePortrait);
    pictures.matePortrait = matePortrait;
    // A profile that somehow already points at the Mate's portrait (from before this check, say).
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth("observer"), payload: { displayName: "Kit" } });
    profiles.set(OBSERVER, { userId: OBSERVER, displayName: "Kit", portraitImageId: matePortrait });
    const removed = await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me/portrait`, headers: auth("observer"), payload: { imageId: null } });
    expect(removed.statusCode).toBe(200);
    expect(profiles.get(OBSERVER)?.portraitImageId).toBeNull();
    expect(isKept(matePortrait)).toBe(true);
    expect(images.remove).not.toHaveBeenCalled();
  });

  it("does not post a line twice when the browser sends it again with the same id", async () => {
    const { api, channel, queued } = harness();
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(), payload: { displayName: "Sam" } });
    const send = (clientId: unknown, who: "owner" | "operator" = "owner") =>
      api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(who), payload: { text: "Pip, hello.", clientId } });
    const first = await send("pending-1");
    expect(first.statusCode).toBe(200);
    const lines = channel.length;
    const jobs = queued.length;
    expect(channel.at(-1)).toMatchObject({ body: "Pip, hello.", request: { clientId: "pending-1" } });
    const again = await send("pending-1");
    expect(again.statusCode).toBe(200);
    expect(again.json().smallWorld.channel).toHaveLength(lines);
    expect(channel).toHaveLength(lines);
    expect(queued).toHaveLength(jobs);
    // Another id is another line, and another member's same id is theirs.
    expect((await send("pending-2")).statusCode).toBe(200);
    expect(channel).toHaveLength(lines + 1);
    await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth("operator"), payload: { displayName: "Ola" } });
    expect((await send("pending-1", "operator")).statusCode).toBe(200);
    expect(channel).toHaveLength(lines + 2);
    // No id still posts; an id that isn't a short string is refused.
    expect((await send(undefined)).statusCode).toBe(200);
    expect(channel).toHaveLength(lines + 3);
    for (const clientId of ["", "x".repeat(65), 7, { id: 1 }]) expect((await send(clientId)).statusCode).toBe(400);
    expect(channel).toHaveLength(lines + 3);
  });

  it("gives a member the id their browser gave each of their own lines, and no one else's", async () => {
    const { api } = harness();
    for (const who of ["owner", "operator"] as const) {
      await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(who), payload: { displayName: who === "owner" ? "Sam" : "Ola" } });
    }
    const send = (who: "owner" | "operator", clientId?: string) => api.inject({
      method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth(who), payload: { text: "ok", ...(clientId === undefined ? {} : { clientId }) },
    });
    await send("owner", "sending-a");
    await send("owner");
    await send("operator", "sending-b");
    type Entry = { kind: string; senderUserId: string | null; clientId?: string | null };
    const idsOf = (entries: Entry[]) => entries.map((entry) => ("clientId" in entry ? entry.clientId : "absent"));
    const mine = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: auth("owner") })).json().smallWorld.channel as Entry[];
    // Mates' lines, the owner's two (one sent with no id), and the operator's, which is not the owner's to read.
    expect(idsOf(mine)).toEqual(["absent", "absent", "sending-a", null, "absent"]);
    const theirs = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: auth("operator") })).json().smallWorld.channel as Entry[];
    expect(idsOf(theirs)).toEqual(["absent", "absent", "absent", "absent", "sending-b"]);
    // Earlier pages carry it the same way.
    const page = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=6`, headers: auth("owner") })).json().entries as Entry[];
    expect(idsOf(page)).toEqual(["absent", "absent", "sending-a", null, "absent"]);
  });

  it("gives earlier pages their proposals, with the still of the view a look asks for, reading only that page's", async () => {
    const { api, channel, proposals, views, proposalsAsked } = harness();
    for (let sequence = 3; sequence <= 70; sequence += 1) channel.push(line(sequence));
    const still = "7f000000-0000-4000-8000-000000000001";
    views.push({ providerId: "cam-1", name: "Front door", stillMediaId: still });
    proposals.push({
      id: "act-1", providerId: "cam-1", capability: "onvif.ptz-control", requestedBy: "mate", approvalStatus: "pending", commandStatus: "not_claimed",
      outcome: null, reason: null, cited: [], command: { view: "front door" }, response: null, blockedReason: null,
      createdAt: new Date().toISOString(), finishedAt: null, channelMessageId: "line-5", purpose: "", label: "Look at Front door", resultMediaIds: [],
    } as DeviceActionSummary);
    const page = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=11`, headers: auth() })).json();
    const entry = page.entries.find((item: { id: string }) => item.id === "line-5");
    expect(entry.proposal).toMatchObject({ actionId: "act-1", state: "waiting_for_approval", viewPictureUrl: `/api/worlds/${WORLD}/stills/${still}.jpg` });
    expect(proposalsAsked.at(-1)).toEqual(Array.from({ length: 10 }, (_, index) => `line-${index + 1}`));
  });

  it("shows a member the draft painted for them, and someone else's draft only to the owner", async () => {
    const { api } = harness();
    const designed: Record<string, string> = {};
    for (const who of ["owner", "operator", "observer"] as const) {
      await api.inject({ method: "PUT", url: `/api/worlds/${WORLD}/me`, headers: auth(who), payload: { displayName: who } });
      const draft = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/me/portrait/design`, headers: auth(who), payload: { description: "Scarf" } });
      designed[who] = (draft.json() as { url: string }).url;
    }
    const status = async (who: "owner" | "operator" | "observer", url: string) =>
      (await api.inject({ method: "GET", url, headers: auth(who) })).statusCode;
    // Each member sees their own draft.
    for (const who of ["owner", "operator", "observer"] as const) expect(await status(who, designed[who]!)).toBe(200);
    // The operator and the observer don't see the owner's draft or each other's; the owner sees every draft.
    expect(await status("operator", designed.owner!)).toBe(404);
    expect(await status("operator", designed.observer!)).toBe(404);
    expect(await status("observer", designed.owner!)).toBe(404);
    expect(await status("observer", designed.operator!)).toBe(404);
    expect(await status("owner", designed.operator!)).toBe(200);
  });

  it("gives the member's World its time zone at the top, as the public World has it", async () => {
    const { api } = harness();
    const view = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: auth() })).json();
    expect(view.timeZone).toBe("Europe/Lisbon");
    expect(view.world.timeZone).toBe("Europe/Lisbon");
  });
});

describe("People in the Channel: the public World", () => {
  const PUBLIC = { principalId: OBSERVER, principalType: "interactive_user" as const, organizationRole: "observer" as const,
    organizationId: ORG, environmentIds: [WORLD], operation: "tenant_read" };

  it("pages through the public Channel, and shows people with their portraits", async () => {
    const lines = Array.from({ length: 70 }, (_, index) => line(index + 1, index === 69
      ? { senderKind: "member", senderMateId: null, senderUserId: OWNER, senderLabel: "Sam", body: "", mediaIds: ["5f000000-0000-4000-8000-000000000001"],
        request: { clientId: "sending-1" } }
      : {}));
    const portrait = "5f000000-0000-4000-8000-000000000002";
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) => operation({
        world: {
          loadWorkspace: async () => snapshot(lines.slice(-60), [{ userId: OWNER, displayName: "Sam", portraitImageId: portrait }]),
          // Support only: the public earlier-lines read asks for the Channel's setting alone (Choose when the Channel is public).
          readChannelSetting: async () => ({ channelPublicFrom: "2026-11-21T09:00:00.000Z", timeZone: "Europe/Lisbon" }),
        },
        episodes: { list: async () => [] },
        channel: {
          crew: async () => [{ id: "mate-a", name: "Pip" }],
          channelBefore: async (_world: string, before: number, limit: number) => {
            const earlier = lines.filter((item) => item.sequence < before);
            return { lines: earlier.slice(-limit), more: earlier.length > limit };
          },
          // Support only: the public Channel asks which of its lines' media are clips (Camera detections with clips, Requirement 9).
          clipIds: async () => new Set<string>(),
          detectionClips: async () => new Map(),
        },
        deviceActions: { proposals: async () => [] },
      } as unknown as TenantRepositories),
    };
    const images: SkinImageStore = {
      putDraft: async () => undefined, keep: async () => "kept" as const, keepDraft: async () => false, remove: async () => undefined,
      read: async (address) => (address.imageId === portrait ? { body: new Uint8Array([0xff, 0xd8]) } : null),
    };
    const api = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, PUBLIC, WORLD, undefined, images) });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    expect(view.timeZone).toBe("Europe/Lisbon");
    expect(view.smallWorld.people).toEqual([{ userId: OWNER, displayName: "Sam", portraitUrl: `/api/world/skin/${portrait}.jpg` }]);
    expect(view.smallWorld.channel.at(-1)).toMatchObject({
      kind: "member", text: "", speaker: "Sam", senderUserId: OWNER, showedPicture: true,
      pictureUrl: "/api/world/stills/5f000000-0000-4000-8000-000000000001.jpg", sequence: 70,
    });
    // The browser's id for a line is only ever its sender's, in their member view.
    expect(view.smallWorld.channel.at(-1)).not.toHaveProperty("clientId");
    // A member's kept portrait is public with the World, as a Mate's is.
    expect((await api.inject({ method: "GET", url: `/api/world/skin/${portrait}.jpg` })).statusCode).toBe(200);

    const earlier = (await api.inject({ method: "GET", url: "/api/world/channel?before=11" })).json();
    expect(earlier.entries.map((entry: { sequence: number }) => entry.sequence)).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
    expect(earlier.more).toBe(false);
    expect(earlier.entries[0]).not.toHaveProperty("proposal");
    const last = (await api.inject({ method: "GET", url: "/api/world/channel?before=71" })).json();
    expect(last.entries.at(-1)).toMatchObject({ sequence: 70, kind: "member" });
    expect(last.entries.at(-1)).not.toHaveProperty("clientId");
    expect((await api.inject({ method: "GET", url: "/api/world/channel?before=nope" })).statusCode).toBe(400);
  });

  it("reads a cursor only as a whole positive number", () => {
    expect(channelCursor("42")).toBe(42);
    expect(channelCursor(42)).toBe(42);
    for (const value of [undefined, "", "0", "-1", "1e3", "4.2", "12345678901234567890", " 7x"]) expect(channelCursor(value)).toBeNull();
  });
});
