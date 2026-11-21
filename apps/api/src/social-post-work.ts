import { open, redact, seal, type SocialKeys } from "@dead-reckoning/application";
import { joinPost, PostError, type Credential, type PlatformName, type SocialPlatform } from "@dead-reckoning/episodes";
import type {
  ClaimedWork,
  EpisodePostRecord,
  PendingWorkKind,
  SocialAccountRecord,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import type { WorkHandler } from "./worker.js";

/** How long a post may stay with the Platform while its video is processed. */
export const PROCESSING_MINUTES = 10;
/** A login is renewed before a post when it ends within this many minutes. */
const RENEW_BEFORE_MINUTES = 5;
const NEEDS_RECONNECT = "This account needs to be connected again.";
const NOT_AVAILABLE = "Not available on this server";

export type SocialWorkDependencies = Readonly<{
  runner: TenantTransactionRunner;
  services: Readonly<{ keys: SocialKeys | undefined; platform(name: PlatformName): SocialPlatform | undefined }>;
  /** Signs a link to an episode's video in the private bucket; undefined when the server has no bucket. */
  media: Readonly<{ signedLink(videoKey: string, seconds: number): Promise<string> }> | undefined;
  now?: () => Date;
  log?: (message: string) => void;
}>;

/** Everything a step needs about one post, read in one short transaction. */
type Loaded = Readonly<{ post: EpisodePostRecord; account: SocialAccountRecord | null; videoKey: string | null }>;

/**
 * The handlers for sending a post, checking one, and renewing a login. The worker runs one job at a time for every
 * World, so each handler makes at most one call to a Platform and never waits. Each catches every error and returns
 * normally, so the worker's own retry never runs for them and a post is never sent twice by itself: the outcome is
 * written on the post, or left for `fail_interrupted_posts` to find.
 */
export function socialWorkHandlers(dependencies: SocialWorkDependencies): Partial<Record<PendingWorkKind, WorkHandler>> {
  const { runner, services, media } = dependencies;
  const log = dependencies.log ?? (() => undefined);
  const now = dependencies.now ?? (() => new Date());

  const load = (as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, postId: string): Promise<Loaded | null> =>
    runner.run(as("social_post"), async (repositories) => {
      const post = await repositories.social.findPost(job.environmentId, postId);
      if (post === null) return null;
      const account = post.accountId === null ? null : await repositories.social.findAccount(job.environmentId, post.accountId);
      const episode = await repositories.episodes.find(job.environmentId, post.episodeId);
      return { post, account, videoKey: episode?.videoKey ?? null };
    });

  const scopeOf = (job: ClaimedWork, account: SocialAccountRecord) => ({ environmentId: job.environmentId, platform: account.platform });

  /** The account's login, opened, and renewed first when it is about to end. A dead login is recorded and thrown as a PostError. */
  async function loginFor(as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, account: SocialAccountRecord, platform: SocialPlatform, keys: SocialKeys, secrets: string[]): Promise<Credential> {
    const sealed = await runner.run(as("social_post"), (repositories) => repositories.social.readCredential(job.environmentId, account.id));
    if (sealed === null) throw new PostError("login_dead", NEEDS_RECONNECT);
    let credential = JSON.parse(open(keys, scopeOf(job, account), sealed)) as Credential;
    // The old login is on the redact list before any call that can fail, so a failed renewal cannot leave it in a reason.
    secrets.push(credential.accessToken);
    const endsSoon = credential.expiresAt !== null && Date.parse(credential.expiresAt) - now().getTime() < RENEW_BEFORE_MINUTES * 60_000;
    if (endsSoon) credential = await renew(as, job, account, platform, keys, credential);
    return credential;
  }

  /** Renews a login and saves the new one. A login the Platform says is gone marks the account "Needs reconnecting". */
  async function renew(as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, account: SocialAccountRecord, platform: SocialPlatform, keys: SocialKeys, credential: Credential): Promise<Credential> {
    try {
      const renewed = await platform.refresh(credential);
      const due = platform.refreshDueAt(renewed);
      await runner.run(as("social_post"), (repositories) => repositories.social.updateCredential({
        environmentId: job.environmentId, accountId: account.id,
        sealedCredential: seal(keys, scopeOf(job, account), JSON.stringify(renewed)),
        issuedAt: new Date(renewed.issuedAt), expiresAt: renewed.expiresAt === null ? null : new Date(renewed.expiresAt),
        refreshDueAt: due, status: "connected",
      }));
      return renewed;
    } catch (error) {
      if (error instanceof PostError && error.kind === "login_dead") await markNeedsReconnect(as, job, account);
      throw error;
    }
  }

  const markNeedsReconnect = (as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, account: SocialAccountRecord) =>
    runner.run(as("social_post"), (repositories) => repositories.social.updateCredential({
      environmentId: job.environmentId, accountId: account.id, sealedCredential: null, issuedAt: null, expiresAt: null,
      refreshDueAt: null, status: "needs_reconnect",
    }));

  /** Ends a post as failed with a reason that holds no secret. */
  const fail = (as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, post: EpisodePostRecord, reason: string, secrets: readonly string[] = []) =>
    runner.run(as("social_post"), (repositories) => repositories.social.finishPost({
      environmentId: job.environmentId, postId: post.id, workId: job.id, state: "failed", reason: redact(reason, secrets),
    }));

  /** What a failed step does to the post and the account, from the Platform's own answer. */
  async function failedWith(
    as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, loaded: Loaded, error: unknown, secrets: readonly string[],
  ): Promise<void> {
    if (error instanceof PostError) {
      if (error.kind === "login_dead") {
        if (loaded.account !== null) await markNeedsReconnect(as, job, loaded.account);
        await fail(as, job, loaded.post, NEEDS_RECONNECT, secrets);
        return;
      }
      await fail(as, job, loaded.post, error.reason, secrets);
      return;
    }
    // Anything else (a database or a bug): say that it failed, and keep its text out of the record. It is logged without a login.
    log(`${job.kind} ${job.id}: ${redact(error instanceof Error ? error.message : String(error), secrets)}`);
    await fail(as, job, loaded.post, "The post could not be sent. Check the account before trying again.", secrets);
  }

  /** The Platform, the keys and the account, or a reason this post cannot go. */
  function usable(loaded: Loaded): { platform: SocialPlatform; keys: SocialKeys; account: SocialAccountRecord } | string {
    const { account } = loaded;
    if (account === null || account.status !== "connected") return NEEDS_RECONNECT;
    const platform = services.platform(account.platform);
    if (platform === undefined || services.keys === undefined) return NOT_AVAILABLE;
    return { platform, keys: services.keys, account };
  }

  /** Runs `step` for a post this job holds, and never throws. */
  async function guarded(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, step: (secrets: string[]) => Promise<void>, held: { loaded: Loaded | null }): Promise<void> {
    const secrets: string[] = [];
    try {
      await step(secrets);
    } catch (error) {
      try {
        if (held.loaded !== null) await failedWith(as, job, held.loaded, error, secrets);
        else log(`${job.kind} ${job.id}: ${redact(error instanceof Error ? error.message : String(error), secrets)}`);
      } catch (inner) {
        // The database is down too. The post stays `posting` and is failed as interrupted once its job is gone.
        log(`${job.kind} ${job.id}: could not record the failure: ${redact(inner instanceof Error ? inner.message : String(inner), secrets)}`);
      }
    }
  }

  const postIdOf = (job: ClaimedWork): string | null => (typeof job.payload.postId === "string" ? job.payload.postId : null);

  return {
    social_post: async (job, as) => {
      const postId = postIdOf(job);
      if (postId === null) return;
      const held: { loaded: Loaded | null } = { loaded: null };
      await guarded(job, as, async (secrets) => {
        // Only one caller moves `queued` to `posting`; a post that is cancelled, sent or taken is left alone.
        const started = await runner.run(as("social_post"), (repositories) => repositories.social.startPost(job.environmentId, postId, job.id));
        if (!started) return;
        const loaded = held.loaded = await load(as, job, postId);
        if (loaded === null) return;
        const ready = usable(loaded);
        if (typeof ready === "string") {
          await fail(as, job, loaded.post, ready);
          return;
        }
        if (loaded.videoKey === null || media === undefined) {
          await fail(as, job, loaded.post, "The episode's video is not available to send.");
          return;
        }
        const { platform, keys, account } = ready;
        const credential = await loginFor(as, job, account, platform, keys, secrets);
        secrets.push(credential.accessToken);
        const videoKey = loaded.videoKey;
        const step = await platform.start({
          credential,
          videoUrl: async (seconds) => {
            const link = await media.signedLink(videoKey, seconds);
            secrets.push(link);
            return link;
          },
          caption: joinPost(loaded.post.caption, loaded.post.hashtags),
        });
        await settle(as, job, loaded.post, step, new Date(now().getTime() + PROCESSING_MINUTES * 60_000));
      }, held);
    },

    social_post_check: async (job, as) => {
      const postId = postIdOf(job);
      if (postId === null) return;
      const held: { loaded: Loaded | null } = { loaded: null };
      await guarded(job, as, async (secrets) => {
        const loaded = held.loaded = await load(as, job, postId);
        // A job that finds its post not `posting` under this job does nothing.
        if (loaded === null || loaded.post.state !== "posting" || loaded.post.workId !== job.id || loaded.post.platformRef === null) return;
        const ready = usable(loaded);
        if (typeof ready === "string") {
          await fail(as, job, loaded.post, ready);
          return;
        }
        const { platform, keys, account } = ready;
        const credential = await loginFor(as, job, account, platform, keys, secrets);
        secrets.push(credential.accessToken);
        const step = await platform.check({ credential, ref: loaded.post.platformRef });
        const deadline = loaded.post.checkUntil === null ? now() : new Date(loaded.post.checkUntil);
        if (!step.done && now() >= deadline) {
          await fail(as, job, loaded.post, `Still processing at the platform after ${PROCESSING_MINUTES} minutes`);
          return;
        }
        await settle(as, job, loaded.post, step, deadline);
      }, held);
    },

    social_refresh: async (job, as) => {
      const accountId = typeof job.payload.accountId === "string" ? job.payload.accountId : null;
      if (accountId === null) return;
      const secrets: string[] = [];
      try {
        const account = await runner.run(as("social_post"), (repositories) => repositories.social.findAccount(job.environmentId, accountId));
        if (account === null || account.status !== "connected" || account.refreshDueAt === null || Date.parse(account.refreshDueAt) > now().getTime()) return;
        const platform = services.platform(account.platform);
        if (platform === undefined || services.keys === undefined) return;
        const sealed = await runner.run(as("social_post"), (repositories) => repositories.social.readCredential(job.environmentId, accountId));
        if (sealed === null) return;
        const credential = JSON.parse(open(services.keys, scopeOf(job, account), sealed)) as Credential;
        secrets.push(credential.accessToken);
        // A login the Platform says is gone marks the account; a temporary answer leaves it for the next check.
        await renew(as, job, account, platform, services.keys, credential);
      } catch (error) {
        if (error instanceof PostError && error.kind === "login_dead") return;
        log(`${job.kind} ${job.id}: ${redact(error instanceof Error ? error.message : String(error), secrets)}`);
      }
    },
  };

  /** A finished step ends the post; one still processing queues the next check. */
  async function settle(
    as: (operation: string) => VerifiedPrincipalContext, job: ClaimedWork, post: EpisodePostRecord,
    step: Readonly<{ done: true; postUrl?: string; visibilityNote?: string } | { done: false; ref: string }>, deadline: Date,
  ): Promise<void> {
    if (step.done) {
      await runner.run(as("social_post"), (repositories) => repositories.social.finishPost({
        environmentId: job.environmentId, postId: post.id, workId: job.id, state: "posted",
        postUrl: step.postUrl ?? null, visibilityNote: step.visibilityNote ?? null,
      }));
      return;
    }
    await runner.run(as("social_post"), (repositories) => repositories.social.awaitPost(job.environmentId, post.id, job.id, step.ref, deadline));
  }
}
