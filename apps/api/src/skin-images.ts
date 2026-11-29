import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import type { WorldTheme } from "@dead-reckoning/application";

const STILL_KEY = /^org\/[0-9a-f-]{36}\/env\/[0-9a-f-]{36}\/stills\/[0-9a-f-]{36}\.jpg$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export type SkinImageAddress = Readonly<{ organizationId: string; environmentId: string; imageId: string }>;
export type SkinImage = Readonly<{ body: NodeJS.ReadableStream | Uint8Array; length?: number }>;
/** Which drafts a read may fall back to: any (the owner's), or only one painted for this member. */
export type ReadOptions = Readonly<{ includeDraft: boolean; draftPaintedBy?: string }>;

/**
 * Skin backgrounds. A designed picture starts as a draft, which storage
 * expires on its own after a day; saving the skin keeps it with the world's
 * media, and replacing or resetting the skin removes the kept one.
 */
/** What keeping a picture did: moved a fresh draft, found one already kept, or found nothing. */
export type KeepResult = "moved" | "kept" | null;

export interface SkinImageStore {
  /** Stores a draft; `paintedBy` records the member it was painted for, so only they can keep it as their portrait. */
  putDraft(address: SkinImageAddress, jpeg: Uint8Array, paintedBy?: string): Promise<void>;
  /**
   * Moves a draft into the world's media: "moved" when this call moved it, "kept" when a picture was already kept under
   * that id (nothing moved, and it may be on show), or null when there is no such picture.
   */
  keep(address: SkinImageAddress): Promise<KeepResult>;
  /**
   * Moves a fresh draft painted for this member into the world's media. False, changing nothing, when there is no
   * such draft, it was painted for someone else (or no one), or a picture is already kept under that id: a member
   * can't claim a picture that is already the World's.
   */
  keepDraft(address: SkinImageAddress, paintedBy: string): Promise<boolean>;
  /**
   * A kept picture, or else its draft: any draft with `includeDraft`, or only one painted for `draftPaintedBy`.
   */
  read(address: SkinImageAddress, options: ReadOptions): Promise<SkinImage | null>;
  remove(address: SkinImageAddress): Promise<void>;
  /** A device's still, by the key its media record holds. */
  readStill?(objectKey: string): Promise<SkinImage | null>;
  /** Keeps a still a member shows in the Channel, under the key its media record will hold. */
  putStill?(objectKey: string, jpeg: Uint8Array): Promise<void>;
}

/** Where a World's stills are kept, the same for a device's and a member's: the key `readStill` accepts. */
export function stillKey(organizationId: string, environmentId: string, mediaId: string): string {
  return `org/${organizationId}/env/${environmentId}/stills/${mediaId}.jpg`;
}

export function isImageId(value: string): boolean {
  return UUID.test(value);
}

/** A theme as the browser receives it: the stored tokens plus where its picture loads from. */
export type ThemeView = WorldTheme & Readonly<{ backdropUrl: string | null }>;

/**
 * Pictures load through the same access checks as the world itself: a
 * member's world through a signed-in request, the public world openly.
 */
export function themeView(theme: WorldTheme | null, imagePath: (imageId: string) => string): ThemeView | null {
  if (theme === null) return null;
  return { ...theme, backdropUrl: theme.backdrop === null ? null : imagePath(theme.backdrop.imageId) };
}

export const memberImagePath = (environmentId: string) => (imageId: string) =>
  `/api/worlds/${environmentId}/skin/${imageId}.jpg`;
export const publicImagePath = (imageId: string) => `/api/world/skin/${imageId}.jpg`;
/** Where a device's still loads from: the public world, or a member's world. */
export const publicStillPath = (mediaId: string) => `/api/world/stills/${mediaId}.jpg`;
/** Where a visitor asks for a short-lived link to a clip a public line shows. */
export const publicClipPath = (clipId: string) => `/api/world/clips/${clipId}`;
export const memberStillPath = (environmentId: string) => (mediaId: string) =>
  `/api/worlds/${environmentId}/stills/${mediaId}.jpg`;

/** The draft's metadata naming the member it was painted for (S3 stores it as x-amz-meta-painted-by). */
const PAINTED_BY = "painted-by";

/** Drafts live under their own prefix so a bucket lifecycle rule can expire them. */
export const SKIN_DRAFT_PREFIX = "skin-drafts/";

export class S3SkinImageStore implements SkinImageStore {
  constructor(private readonly s3: S3Client, private readonly bucket: string) {}

  static keptKey(address: SkinImageAddress): string {
    return `org/${address.organizationId}/env/${address.environmentId}/skins/${address.imageId}.jpg`;
  }

  static draftKey(address: SkinImageAddress): string {
    return `${SKIN_DRAFT_PREFIX}${address.organizationId}/${address.environmentId}/${address.imageId}.jpg`;
  }

  async putDraft(address: SkinImageAddress, jpeg: Uint8Array, paintedBy?: string): Promise<void> {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket, Key: S3SkinImageStore.draftKey(address), Body: jpeg, ContentType: "image/jpeg",
      ...(paintedBy === undefined ? {} : { Metadata: { [PAINTED_BY]: paintedBy } }),
    }));
  }

  async keepDraft(address: SkinImageAddress, paintedBy: string): Promise<boolean> {
    if (await this.#exists(S3SkinImageStore.keptKey(address))) return false;
    const draftKey = S3SkinImageStore.draftKey(address);
    let etag: string | undefined;
    try {
      const head = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: draftKey }));
      if (head.Metadata?.[PAINTED_BY] !== paintedBy) return false;
      etag = head.ETag;
    } catch {
      return false;
    }
    try {
      await this.s3.send(new CopyObjectCommand({
        Bucket: this.bucket,
        CopySource: `${this.bucket}/${draftKey}`,
        // The draft whose painter was just read, not one put in its place since.
        ...(etag === undefined ? {} : { CopySourceIfMatch: etag }),
        Key: S3SkinImageStore.keptKey(address),
      }));
    } catch {
      return false;
    }
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: draftKey })).catch(() => undefined);
    return true;
  }

  async keep(address: SkinImageAddress): Promise<KeepResult> {
    if (await this.#exists(S3SkinImageStore.keptKey(address))) return "kept";
    try {
      await this.s3.send(new CopyObjectCommand({
        Bucket: this.bucket,
        CopySource: `${this.bucket}/${S3SkinImageStore.draftKey(address)}`,
        Key: S3SkinImageStore.keptKey(address),
      }));
    } catch {
      return null;
    }
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: S3SkinImageStore.draftKey(address) })).catch(() => undefined);
    return "moved";
  }

  async putStill(objectKey: string, jpeg: Uint8Array): Promise<void> {
    if (!STILL_KEY.test(objectKey)) throw new Error("Not a still's key.");
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: objectKey, Body: jpeg, ContentType: "image/jpeg" }));
  }

  async readStill(objectKey: string): Promise<SkinImage | null> {
    // Only devices' stills, never anything else in the bucket.
    if (!STILL_KEY.test(objectKey)) return null;
    try {
      const result = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }));
      if (result.Body === undefined) return null;
      return {
        body: result.Body as NodeJS.ReadableStream,
        ...(result.ContentLength === undefined ? {} : { length: result.ContentLength }),
      };
    } catch {
      return null;
    }
  }

  async read(address: SkinImageAddress, options: ReadOptions): Promise<SkinImage | null> {
    const draftKey = S3SkinImageStore.draftKey(address);
    const keys = [S3SkinImageStore.keptKey(address), ...(options.includeDraft || options.draftPaintedBy !== undefined ? [draftKey] : [])];
    for (const key of keys) {
      try {
        // A member sees a draft only when it was painted for them.
        if (key === draftKey && !options.includeDraft) {
          const head = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
          if (head.Metadata?.[PAINTED_BY] !== options.draftPaintedBy) continue;
        }
        const result = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
        if (result.Body === undefined) continue;
        return {
          body: result.Body as NodeJS.ReadableStream,
          ...(result.ContentLength === undefined ? {} : { length: result.ContentLength }),
        };
      } catch {
        // Not here; try the next place.
      }
    }
    return null;
  }

  async remove(address: SkinImageAddress): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: S3SkinImageStore.keptKey(address) }));
  }

  async #exists(key: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch {
      return false;
    }
  }
}
