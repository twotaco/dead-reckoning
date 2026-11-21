import type { PlatformNeeds, PostFormat } from "./platforms.js";

/** What Animates holds to post as one account. It is sealed before it is stored and never shown. */
export type Credential = Readonly<{
  accessToken: string;
  /** The Platform's id for the account. */
  userId: string;
  /** ISO times. */
  issuedAt: string;
  expiresAt: string | null;
}>;

/** One step of posting: finished, or still processing at the Platform, to be checked again with `ref`. */
export type Step =
  | Readonly<{ done: true; postUrl?: string; visibilityNote?: string }>
  | Readonly<{ done: false; ref: string }>;

/**
 * What went wrong, as the Platform told it.
 *  - `login_dead`: the Platform's documented "this login is gone" answer. Only this makes an account "Needs reconnecting".
 *  - `temporary`: a rate limit, a timeout, a server error, or a reply of 200 that carries an error body.
 *  - `refused`: the Platform refused this post or this request.
 *  - `not_approved`: the Platform refused because the app is not approved for posting.
 */
export type PostErrorKind = "login_dead" | "temporary" | "refused" | "not_approved";

/** The reason is plain words, with the Platform's own where it gives one, and never a secret or a request URL. */
export class PostError extends Error {
  constructor(readonly kind: PostErrorKind, readonly reason: string) {
    super(reason);
    this.name = "PostError";
  }
}

export interface SocialPlatform {
  needs: PlatformNeeds;
  captionLimit: number;
  hashtagLimit?: number;
  format: PostFormat;
  /** The Platform's renewal rule, for the upkeep check. */
  refreshDueAt(credential: Credential): Date | null;
  authorizeUrl(state: string, redirectUri: string): string;
  /** The longest-lived login the Platform gives, and the account's display name. */
  exchange(code: string, redirectUri: string): Promise<{ credential: Credential; accountName: string }>;
  refresh(credential: Credential): Promise<Credential>;
  revoke?(credential: Credential): Promise<void>;
  /** One Platform call: hand over the video. Never waits. */
  start(input: { credential: Credential; videoUrl: (seconds: number) => Promise<string>; caption: string }): Promise<Step>;
  /** One status call, and the publish once the Platform says the video is ready. Never waits. */
  check(input: { credential: Credential; ref: string }): Promise<Step>;
}
