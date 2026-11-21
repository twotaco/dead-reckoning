/**
 * What each social Platform asks, in one place. A change in a Platform's rules is one edit here.
 *
 * Instagram facts were read from Meta's documentation on 2026-11-21 (`checkedOn`):
 *  - Content publishing, Instagram API with Instagram Login (REELS container from `video_url`, `status_code`,
 *    `media_publish`; permissions `instagram_business_basic` and `instagram_business_content_publish`; standard
 *    access for accounts the app owner owns or has added; 100 or 50 posts a day, both numbers appear on the page):
 *    https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/content-publishing
 *  - Business Login (short-lived token valid 1 hour, swap for a long-lived token of 60 days with `ig_exchange_token`,
 *    refresh with `ig_refresh_token` only when the token is at least 24 hours old and not expired):
 *    https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login
 *  - Media container reference (caption 2,200 characters and 30 hashtags; Reels: MP4 or MOV, H.264 or HEVC, AAC,
 *    23 to 60 fps, at most 1920 pixels wide, 3 seconds to 15 minutes, 300 MB; 400 containers a day):
 *    https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
 */

export type PlatformName = "instagram";
export type PostFormat = "reel";

/** What the owner must have in place before the Platform allows posting, in plain words. */
export type PlatformNeeds = Readonly<{
  accountType: string;
  appApproval: string;
  charge: string;
  /** The Platform's own page for these rules. */
  link: string;
  /** The day these were last checked against the Platform's documentation. */
  checkedOn: string;
}>;

/** The dates of a login, enough to tell when it is due for renewal. */
export type CredentialDates = Readonly<{ issuedAt: Date; expiresAt: Date | null }>;

export type PlatformFacts = Readonly<{
  name: PlatformName;
  label: string;
  /** Characters, hashtags included. */
  captionLimit: number;
  /** The most hashtags the Platform allows in one post. */
  hashtagLimit?: number;
  format: PostFormat;
  needs: PlatformNeeds;
  /** When the upkeep check should renew a login, or null when it needs no early renewal. */
  refreshDueAt(credential: CredentialDates): Date | null;
}>;

const DAY_MS = 86_400_000;

export const PLATFORMS: Readonly<Record<PlatformName, PlatformFacts>> = Object.freeze({
  instagram: {
    name: "instagram",
    label: "Instagram",
    captionLimit: 2200,
    hashtagLimit: 30,
    format: "reel",
    needs: {
      accountType: "An Instagram professional account (Business or Creator). A personal account cannot post through the API.",
      appApproval:
        "A Meta app with Instagram Login and the content publishing permission. While the app has standard access, accounts you own or have added to the app can post without app review. Posts for other people's accounts need Meta's app review.",
      charge: "Meta does not charge for posting through the API. Instagram allows a limited number of API posts each day.",
      link: "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/content-publishing",
      checkedOn: "2026-11-21",
    },
    // A long-lived login lasts about 60 days. Renew about 10 days before it ends, and never before it is 24 hours old,
    // which is the earliest Instagram accepts a refresh.
    refreshDueAt: ({ issuedAt, expiresAt }) => {
      const earliest = issuedAt.getTime() + DAY_MS;
      if (expiresAt === null) return null;
      return new Date(Math.max(expiresAt.getTime() - 10 * DAY_MS, earliest));
    },
  },
});

export const PLATFORM_NAMES = Object.keys(PLATFORMS) as readonly PlatformName[];
