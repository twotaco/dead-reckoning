import { socialKeysFrom, type SocialKeys } from "@dead-reckoning/application";
import { createInstagramPlatform, type PlatformName, type SocialPlatform } from "@dead-reckoning/episodes";

/** What this server can do for social accounts: the key that seals logins, and one adapter for each Platform it has an app for. */
export type SocialServices = Readonly<{
  /** Undefined when SOCIAL_CREDENTIAL_KEY is not set or is not a good key; then every Platform is unavailable. */
  keys: SocialKeys | undefined;
  /** The Platform's adapter, or undefined when the key or the Platform's app settings are missing ("Not available on this server"). */
  platform(name: PlatformName): SocialPlatform | undefined;
}>;

/**
 * Reads the server's settings: `SOCIAL_CREDENTIAL_KEY` (32 random bytes, base64), and for each Platform
 * `SOCIAL_<PLATFORM>_CLIENT_ID` and `SOCIAL_<PLATFORM>_CLIENT_SECRET`. Nothing is read from the database and nothing is logged.
 */
export function socialServicesFromEnvironment(env: NodeJS.ProcessEnv, log: (message: string) => void = () => undefined): SocialServices {
  let keys: SocialKeys | undefined;
  if (env.SOCIAL_CREDENTIAL_KEY) {
    try {
      keys = socialKeysFrom(env.SOCIAL_CREDENTIAL_KEY);
    } catch {
      log("SOCIAL_CREDENTIAL_KEY is set but is not 32 bytes of base64, so social accounts are unavailable.");
    }
  }
  const clientId = env.SOCIAL_INSTAGRAM_CLIENT_ID;
  const clientSecret = env.SOCIAL_INSTAGRAM_CLIENT_SECRET;
  const instagram = keys !== undefined && clientId && clientSecret ? createInstagramPlatform({ clientId, clientSecret }) : undefined;
  return { keys, platform: (name) => (name === "instagram" ? instagram : undefined) };
}
