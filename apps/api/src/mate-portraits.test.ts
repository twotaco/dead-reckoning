import { randomUUID } from "node:crypto";

import { PortraitError, type PortraitPainter } from "@dead-reckoning/application";
import type { TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import type { SkinImageAddress, SkinImageStore } from "./skin-images.js";
import { UserWorldsService, type MemberWorld, type MemberWorldView, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";
import { awsFederation, VertexPortraitPainter } from "./vertex-portraits.js";

const ORG = "11111111-2222-4333-8444-555555555555";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const OTHER = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const MATE = "aaaaaaaa-2222-4333-8444-555555555555";

/** An image store in memory, with drafts and kept pictures per World. */
class MemoryImages implements SkinImageStore {
  readonly drafts = new Set<string>();
  readonly kept = new Set<string>();
  readonly #key = (address: SkinImageAddress) => `${address.organizationId}/${address.environmentId}/${address.imageId}`;
  async putDraft(address: SkinImageAddress) { this.drafts.add(this.#key(address)); }
  async keep(address: SkinImageAddress) {
    const key = this.#key(address);
    if (this.kept.has(key)) return "kept" as const;
    if (!this.drafts.delete(key)) return null;
    this.kept.add(key);
    return "moved" as const;
  }
  async keepDraft(address: SkinImageAddress) {
    const key = this.#key(address);
    if (this.kept.has(key) || !this.drafts.delete(key)) return false;
    this.kept.add(key);
    return true;
  }
  async read() { return null; }
  async remove(address: SkinImageAddress) { this.kept.delete(this.#key(address)); this.drafts.delete(this.#key(address)); }
}

function service(role: MemberWorld["role"] = "administrator", painter?: PortraitPainter) {
  const images = new MemoryImages();
  let portrait: string | null = null;
  const setMatePortrait = vi.fn(async (_world: string, mate: string, imageId: string | null) => {
    if (mate !== MATE) throw new Error("No such Mate in this World.");
    const previous = portrait;
    portrait = imageId;
    return previous;
  });
  const snapshot = {
    environment: { theme: null },
    mates: [{ id: MATE, name: "Moulder", identitySummary: "Suspicious.", traits: ["paranoid"], bodyProviderId: "p1", portraitImageId: null }],
    devices: [{ providerId: "p1", modelId: "m1" }],
    registry: [{ id: "m1", manufacturer: "iRobot", model: "Roomba 960" }],
  };
  const runner: TenantTransactionRunner = {
    run: async (_context, operation) => operation({
      world: { loadWorkspace: async () => snapshot },
      worldSetup: { setMatePortrait },
    } as unknown as TenantRepositories),
  };
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member = (environmentId: string): MemberWorld =>
    ({ userId: "user-1", organizationId: ORG, environmentId, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });
  const directory = { listWorlds: async () => [member(OWNED)] } as unknown as WorldDirectory;
  const paint = painter ?? { paint: vi.fn(async () => new Uint8Array([0xff, 0xd8, 0xff])) };
  const users = new UserWorldsService(verifier, directory, runner, {}, {
    design: vi.fn(), paint: vi.fn(), images,
    portraits: { painter: paint, styleReferences: async () => [] },
  });
  vi.spyOn(users, "getWorld").mockResolvedValue({} as MemberWorldView);
  return { users, images, setMatePortrait, paint, snapshot, current: () => portrait };
}

describe("Mate portraits", () => {
  it("paints a draft from the Mate's own description and device, then saves it as the Mate's portrait", async () => {
    const { users, images, setMatePortrait, paint, current } = service();
    const draft = await users.designMatePortrait("good", OWNED, MATE, "looking up");
    if (!("imageId" in draft)) throw new Error("expected a draft");
    expect(draft.url).toBe(`/api/worlds/${OWNED}/skin/${draft.imageId}.jpg`);
    expect(images.drafts.size).toBe(1);
    const prompt = (paint.paint as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string;
    expect(prompt).toContain('"iRobot Roomba 960"');
    expect(prompt).toContain('"looking up"');
    await users.saveMatePortrait("good", OWNED, MATE, draft.imageId);
    expect(setMatePortrait).toHaveBeenCalledWith(OWNED, MATE, draft.imageId);
    expect(current()).toBe(draft.imageId);
    expect(images.kept.size).toBe(1);
  });

  it("Property 4: a portrait is only ever one of the World's own pictures", async () => {
    const { users, images, setMatePortrait, current } = service();
    // An id that was never drafted here, or that is not an id at all, changes nothing.
    for (const imageId of [randomUUID(), "../../x", 42]) {
      await expect(users.saveMatePortrait("good", OWNED, MATE, imageId)).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(setMatePortrait).not.toHaveBeenCalled();
    // A draft from another World is not this World's.
    const foreign = randomUUID();
    await images.putDraft({ organizationId: ORG, environmentId: OTHER, imageId: foreign });
    await expect(users.saveMatePortrait("good", OWNED, MATE, foreign)).rejects.toMatchObject({ code: "invalid_input" });
    expect(current()).toBeNull();
    // Replacing removes the old picture, and removing clears it.
    const first = await users.designMatePortrait("good", OWNED, MATE, undefined);
    const second = await users.designMatePortrait("good", OWNED, MATE, undefined);
    if (!("imageId" in first) || !("imageId" in second)) throw new Error("expected drafts");
    await users.saveMatePortrait("good", OWNED, MATE, first.imageId);
    await users.saveMatePortrait("good", OWNED, MATE, second.imageId);
    expect([...images.kept].some((key) => key.endsWith(first.imageId))).toBe(false);
    await users.saveMatePortrait("good", OWNED, MATE, null);
    expect(current()).toBeNull();
    expect(images.kept.size).toBe(0);
  });

  it("a save that fails keeps a picture already kept, and removes only a draft it moved that nothing shows", async () => {
    const { users, images, snapshot } = service();
    const unknownMate = randomUUID();
    // Another Mate's portrait, already kept and on show: a failed save naming it leaves it where it is.
    const shown = randomUUID();
    const key = `${ORG}/${OWNED}/${shown}`;
    images.kept.add(key);
    snapshot.mates.push({ ...snapshot.mates[0]!, id: randomUUID(), portraitImageId: shown as unknown as null });
    await expect(users.saveMatePortrait("good", OWNED, unknownMate, shown)).rejects.toThrow("No such Mate");
    expect(images.kept.has(key)).toBe(true);
    // A kept picture nothing shows is still not this call's to remove: it moved nothing.
    const unshown = randomUUID();
    images.kept.add(`${ORG}/${OWNED}/${unshown}`);
    await expect(users.saveMatePortrait("good", OWNED, unknownMate, unshown)).rejects.toThrow("No such Mate");
    expect(images.kept.has(`${ORG}/${OWNED}/${unshown}`)).toBe(true);
    // A fresh draft this call moved, shown nowhere: removed again.
    const draft = await users.designMatePortrait("good", OWNED, MATE, undefined);
    if (!("imageId" in draft)) throw new Error("expected a draft");
    await expect(users.saveMatePortrait("good", OWNED, unknownMate, draft.imageId)).rejects.toThrow("No such Mate");
    expect([...images.kept, ...images.drafts].some((stored) => stored.endsWith(draft.imageId))).toBe(false);
  });

  it("is for the World's owner only", async () => {
    const { users, paint } = service("observer");
    await expect(users.designMatePortrait("good", OWNED, MATE, undefined)).rejects.toMatchObject({ code: "forbidden" });
    await expect(users.saveMatePortrait("good", OWNED, MATE, null)).rejects.toMatchObject({ code: "forbidden" });
    expect(paint.paint).not.toHaveBeenCalled();
  });

  it("shares the hourly design limit with skins", async () => {
    const { users } = service();
    for (let i = 0; i < 20; i += 1) await users.designMatePortrait("good", OWNED, MATE, undefined);
    await expect(users.designMatePortrait("good", OWNED, MATE, undefined)).rejects.toMatchObject({
      code: "invalid_input", message: "That's a lot of designs for one hour. Try again a little later.",
    });
  });

  it("keeps the current portrait and says why when the painter fails or refuses", async () => {
    const refusing = { paint: vi.fn(async () => { throw new PortraitError("The painter wouldn't paint that one."); }) };
    const { users, images, setMatePortrait } = service("administrator", refusing);
    expect(await users.designMatePortrait("good", OWNED, MATE, undefined)).toEqual({ notice: "The painter wouldn't paint that one." });
    expect(images.drafts.size).toBe(0);
    expect(setMatePortrait).not.toHaveBeenCalled();
  });

  it("refuses a note over 200 characters before painting anything", async () => {
    const { users, paint } = service();
    await expect(users.designMatePortrait("good", OWNED, MATE, "x".repeat(201))).rejects.toMatchObject({ code: "invalid_input" });
    expect(paint.paint).not.toHaveBeenCalled();
  });
});

describe("the Vertex portrait painter", () => {
  const painter = (response: Response) => new VertexPortraitPainter({
    project: "animates-world-1119", model: "gemini-3-pro-image", tokens: async () => "token", fetcher: vi.fn(async () => response),
  });

  it("asks for one square JPEG with the style references first and returns its bytes", async () => {
    const fetcher = vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: "/9j/AA==" } }] } }] }));
    const jpeg = await new VertexPortraitPainter({ project: "p", model: "m", tokens: async () => "t", fetcher }).paint("a portrait", [new Uint8Array([1])]);
    expect(Array.from(jpeg)).toEqual([0xff, 0xd8, 0xff, 0x00]);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/m:generateContent");
    const body = JSON.parse(String(init.body)) as { contents: { parts: Record<string, unknown>[] }[]; generationConfig: Record<string, unknown> };
    expect(Object.keys(body.contents[0]!.parts[0]!)).toEqual(["inlineData"]);
    expect(body.contents[0]!.parts.at(-1)).toEqual({ text: "a portrait" });
    expect(body.generationConfig).toMatchObject({ responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1" } });
  });

  it("turns a refusal, an error, a busy answer or a wrong format into a message for the owner", async () => {
    await expect(painter(Response.json({ candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] })).paint("p", [])).rejects.toBeInstanceOf(PortraitError);
    await expect(painter(new Response("no", { status: 500 })).paint("p", [])).rejects.toBeInstanceOf(PortraitError);
    await expect(painter(new Response("busy", { status: 429 })).paint("p", [])).rejects.toThrow("busy");
    await expect(painter(Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "iVBO" } }] } }] })).paint("p", []))
      .rejects.toThrow("format");
  });
});

describe("signing in to Google from AWS", () => {
  const supplier = { getAwsRegion: async () => "us-east-1", getAwsSecurityCredentials: async () => ({ accessKeyId: "a", secretAccessKey: "b" }) };
  const AUDIENCE = "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/animates-aws/providers/aws";

  it("uses the machine's own Google login when no federation is set", () => {
    expect(awsFederation({}, supplier)).toBeUndefined();
  });

  it("trades the task role's AWS credentials for the portrait service account", () => {
    const options = awsFederation({ PORTRAIT_GCP_AUDIENCE: AUDIENCE, PORTRAIT_GCP_SERVICE_ACCOUNT: "portraits@p.iam.gserviceaccount.com" }, supplier);
    expect(options).toMatchObject({
      audience: AUDIENCE,
      subject_token_type: "urn:ietf:params:aws:token-type:aws4_request",
      service_account_impersonation_url:
        "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/portraits@p.iam.gserviceaccount.com:generateAccessToken",
      scopes: ["https://www.googleapis.com/auth/cloud-platform"],
    });
    expect(options?.aws_security_credentials_supplier).toBe(supplier);
  });
});
