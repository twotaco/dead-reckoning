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
