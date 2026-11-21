import { joinPost, PLATFORMS, type PlatformName, type PlatformNeeds } from "@dead-reckoning/episodes";
import type { EpisodePostRecord, PostMode, SocialAccountRecord, SocialAccountStatus } from "@dead-reckoning/postgres";

/** What the browser sees of one post. The Platform's processing id, the job and the login never leave the server. */
export type PostView = Readonly<{
  id: string;
  accountId: string | null;
  platform: PlatformName;
  accountName: string;
  /** The account's state now, so a waiting or failed line can say "Needs reconnecting"; null when the account is gone. */
  accountStatus: SocialAccountStatus | null;
  state: EpisodePostRecord["state"];
  caption: string;
  hashtags: readonly string[];
  format: string;
  postUrl: string | null;
  failureReason: string | null;
  visibilityNote: string | null;
  attempts: number;
  updatedAt: string;
  /** How many characters the Platform allows in all, and how many are left (negative when over). */
  charLimit: number;
  charsLeft: number;
}>;

/** One Platform's row in the Accounts section. It never carries a login or a client secret. */
export type SocialPlatformView = Readonly<{
  platform: PlatformName;
  label: string;
  needs: PlatformNeeds;
  captionLimit: number;
  hashtagLimit: number | null;
  /** False when this server has no key or no app settings for the Platform: "Not available on this server". */
  available: boolean;
  account: Readonly<{ id: string; name: string; mode: PostMode; status: SocialAccountStatus }> | null;
}>;

const length = (text: string) => [...text].length;

/** How many characters of the Platform's limit a caption and its hashtags leave. */
export function charsLeft(caption: string, hashtags: readonly string[], platform: PlatformName): number {
  return PLATFORMS[platform].captionLimit - length(joinPost(caption, hashtags));
}

export function projectPost(post: EpisodePostRecord, account: SocialAccountRecord | undefined): PostView {
  return {
    id: post.id,
    accountId: post.accountId,
    platform: post.platform,
    accountName: post.accountName,
    accountStatus: account?.status ?? null,
    state: post.state,
    caption: post.caption,
    hashtags: post.hashtags,
    format: post.format,
    postUrl: post.postUrl,
    failureReason: post.failureReason,
    visibilityNote: post.visibilityNote,
    attempts: post.attempts,
    updatedAt: post.updatedAt,
    charLimit: PLATFORMS[post.platform].captionLimit,
    charsLeft: charsLeft(post.caption, post.hashtags, post.platform),
  };
}
