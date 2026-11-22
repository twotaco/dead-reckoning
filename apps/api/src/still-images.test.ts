import type { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";

import { S3SkinImageStore } from "./skin-images.js";

describe("device stills", () => {
  it("reads only devices' stills from the evidence bucket, never other objects", async () => {
    const asked: string[] = [];
    const s3 = { send: async (command: { input: { Key: string } }) => {
      asked.push(command.input.Key);
      return { Body: { pipe: () => undefined }, ContentLength: 90_249 };
    } } as unknown as S3Client;
    const store = new S3SkinImageStore(s3, "bucket");
    const still = "org/70adca9e-1562-4f58-bc85-d810278f33c1/env/f6f357b8-490c-437a-83ea-f0fb88a421de/stills/7a000000-0000-4000-8000-0000000000aa.jpg";
    expect(await store.readStill(still)).toMatchObject({ length: 90_249 });
    expect(await store.readStill("org/70adca9e-1562-4f58-bc85-d810278f33c1/env/f6f357b8-490c-437a-83ea-f0fb88a421de/skins/x.jpg")).toBeNull();
    expect(await store.readStill("episodes/secret.mp4")).toBeNull();
    expect(asked).toEqual([still]);
  });
});

describe("member portrait drafts", () => {
  const address = {
    organizationId: "70adca9e-1562-4f58-bc85-d810278f33c1", environmentId: "f6f357b8-490c-437a-83ea-f0fb88a421de",
    imageId: "7a000000-0000-4000-8000-0000000000bb",
  };
  const MEMBER = "8b000000-0000-4000-8000-000000000001";
  type Stored = Readonly<{ metadata?: Record<string, string> }>;

  /** A bucket in memory that answers the four commands the store sends. */
  function bucket(objects: Map<string, Stored>) {
    const s3 = { send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const kind = command.constructor.name;
      const key = String(command.input.Key);
      if (kind === "PutObjectCommand") {
        objects.set(key, { metadata: command.input.Metadata as Record<string, string> | undefined });
        return {};
      }
      if (kind === "HeadObjectCommand") {
        const found = objects.get(key);
        if (found === undefined) throw new Error("NotFound");
        return { Metadata: found.metadata ?? {}, ETag: "\"e\"" };
      }
      if (kind === "CopyObjectCommand") {
        const found = objects.get(String(command.input.CopySource).slice("bucket/".length));
        if (found === undefined) throw new Error("NoSuchKey");
        objects.set(key, found);
        return {};
      }
      if (kind === "GetObjectCommand") {
        if (!objects.has(key)) throw new Error("NoSuchKey");
        return { Body: new Uint8Array([0xff, 0xd8]), ContentLength: 2 };
      }
      if (kind === "DeleteObjectCommand") {
        objects.delete(key);
        return {};
      }
      throw new Error(`unexpected ${kind}`);
    } } as unknown as S3Client;
    return new S3SkinImageStore(s3, "bucket");
  }

  it("keeps only a fresh draft painted for that member, never a picture already kept", async () => {
    const objects = new Map<string, Stored>();
    const store = bucket(objects);
    const kept = S3SkinImageStore.keptKey(address);
    // No draft, or a draft painted for someone else (or no one): refused.
    expect(await store.keepDraft(address, MEMBER)).toBe(false);
    await store.putDraft(address, new Uint8Array([0xff, 0xd8]), "someone-else");
    expect(await store.keepDraft(address, MEMBER)).toBe(false);
    await store.putDraft(address, new Uint8Array([0xff, 0xd8]));
    expect(await store.keepDraft(address, MEMBER)).toBe(false);
    expect(objects.has(kept)).toBe(false);
    // Painted for them: kept, and the draft is gone.
    await store.putDraft(address, new Uint8Array([0xff, 0xd8]), MEMBER);
    expect(await store.keepDraft(address, MEMBER)).toBe(true);
    expect(objects.has(kept)).toBe(true);
    expect(objects.has(S3SkinImageStore.draftKey(address))).toBe(false);
    // Already kept (a Mate's portrait, the backdrop, anyone's): refused even with a matching draft beside it.
    await store.putDraft(address, new Uint8Array([0xff, 0xd8]), MEMBER);
    expect(await store.keepDraft(address, MEMBER)).toBe(false);
  });

  it("says whether keeping moved a fresh draft or found a picture already kept", async () => {
    const objects = new Map<string, Stored>();
    const store = bucket(objects);
    expect(await store.keep(address)).toBeNull();
    await store.putDraft(address, new Uint8Array([0xff, 0xd8]));
    expect(await store.keep(address)).toBe("moved");
    expect(objects.has(S3SkinImageStore.draftKey(address))).toBe(false);
    // Kept already (it may be on show): nothing moved this time.
    expect(await store.keep(address)).toBe("kept");
  });

  it("reads a draft for the member it was painted for, for the owner, and for no one else", async () => {
    const objects = new Map<string, Stored>();
    const store = bucket(objects);
    await store.putDraft(address, new Uint8Array([0xff, 0xd8]), MEMBER);
    expect(await store.read(address, { includeDraft: false, draftPaintedBy: MEMBER })).toMatchObject({ length: 2 });
    expect(await store.read(address, { includeDraft: true })).toMatchObject({ length: 2 });
    expect(await store.read(address, { includeDraft: false, draftPaintedBy: "someone-else" })).toBeNull();
    expect(await store.read(address, { includeDraft: false })).toBeNull();
    // A draft painted for no one is the owner's only.
    const unpainted = { ...address, imageId: "7a000000-0000-4000-8000-0000000000cc" };
    await store.putDraft(unpainted, new Uint8Array([0xff, 0xd8]));
    expect(await store.read(unpainted, { includeDraft: false, draftPaintedBy: MEMBER })).toBeNull();
    expect(await store.read(unpainted, { includeDraft: true })).toMatchObject({ length: 2 });
  });
});
