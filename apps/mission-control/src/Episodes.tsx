import { useEffect, useState } from "react";

import { track } from "./analytics.js";
import { apiRequest } from "./session.js";
import {
  AccountsSection, confirmedStep, hashtagsFrom, PostLines, postsLine,
  type AccountActions, type Confirm, type PostActions, type PostEdit, type PostView, type SocialPlatformView,
} from "./SocialAccounts.js";

export type PublicEpisode = Readonly<{
  id: string;
  dayNumber: number;
  title: string;
  summary: string;
  status: string;
  localDate: string;
  seconds: number | null;
}>;

export type EpisodeView = Readonly<{
  id: string;
  localDate: string;
  dayNumber: number | null;
  status: "rendering" | "draft" | "approved" | "discarded" | "failed" | "skipped";
  title: string | null;
  summary: string | null;
  postText: string | null;
  seconds: number | null;
  statusReason: string | null;
  hasVideo: boolean;
  updatedAt: string;
  /** Why the episode tells what it tells, and what it leaves open; null (or absent) for an episode made before them. */
  story?: Readonly<{ throughline: string; noThroughline: boolean; openQuestions: readonly string[] }> | null;
  /** The posts made for this episode; absent when there are none. */
  posts?: readonly PostView[];
}>;

type VideoLink = Readonly<{ url: string; expiresInSeconds: number }>;

/** For reviewers: the Day_Story's throughline, or that the day had none, and the questions it left open. */
export function EpisodeStory({ story }: Readonly<{ story: NonNullable<EpisodeView["story"]> }>) {
  return (
    <div className="episode-story">
      <p><strong>Story:</strong> {story.noThroughline || story.throughline.trim() === "" ? "No story today" : story.throughline}</p>
      {story.openQuestions.length > 0 && (
        <>
          <p className="muted">Still open:</p>
          <ul>{story.openQuestions.map((question) => <li key={question}>{question}</li>)}</ul>
        </>
      )}
    </div>
  );
}

const STATUS_LABELS: Readonly<Record<EpisodeView["status"], string>> = {
  rendering: "Rendering…",
  draft: "Draft, waiting for review",
  approved: "Approved",
  discarded: "Discarded",
  failed: "Failed",
  skipped: "Skipped",
};

/** Fetches a short-lived link only when someone presses play. */
function EpisodePlayer({ link }: Readonly<{ link: (download: boolean) => Promise<VideoLink> }>) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const open = async (download: boolean) => {
    setError(undefined);
    try {
      const result = await link(download);
      track(download ? "episode_downloaded" : "episode_watched");
      if (download) window.location.assign(result.url);
      else setUrl(result.url);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The video isn't available.");
    }
  };
  return (
    <div className="episode-player">
      {url === undefined
        ? <button type="button" className="link-button" onClick={() => { void open(false); }}>Watch</button>
        : <video src={url} controls autoPlay playsInline />}
      <button type="button" className="link-button" onClick={() => { void open(true); }}>Download</button>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}

export function PublicEpisodes({ episodes, empty }: Readonly<{ episodes: readonly PublicEpisode[]; empty: string }>) {
  if (episodes.length === 0) return <p className="empty-state">{empty}</p>;
  return (
    <ul className="episode-list">
      {episodes.map((episode) => (
        <li key={episode.id}>
          <p className="card-kicker">Day {episode.dayNumber} · {episode.localDate}</p>
          <h3>{episode.title}</h3>
          <p>{episode.summary}</p>
          <EpisodePlayer link={() => apiRequest<VideoLink>(`/api/world/episodes/${episode.id}/video`)} />
        </li>
      ))}
    </ul>
  );
}

/** True while something is on its way out, so the list should look again soon, as it does while an episode renders. */
export function postsInFlight(episodes: readonly EpisodeView[] | undefined): boolean {
  return episodes?.some((episode) => episode.posts?.some((post) => post.state === "queued" || post.state === "posting")) ?? false;
}

/** Drafts for a member's world: watch, download, approve, discard, or make again; and where each one was posted. */
export function EpisodeReview({ environmentId, canReview, isOwner = false }: Readonly<{ environmentId: string; canReview: boolean; isOwner?: boolean }>) {
  const [episodes, setEpisodes] = useState<readonly EpisodeView[]>();
  const [social, setSocial] = useState<readonly SocialPlatformView[]>([]);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [editing, setEditing] = useState<PostEdit | null>(null);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const base = `/api/worlds/${environmentId}/episodes`;
  const socialBase = `/api/worlds/${environmentId}/social`;
  const fast = postsInFlight(episodes);

  useEffect(() => {
    let active = true;
    const load = () => apiRequest<{ episodes: EpisodeView[] }>(base).then(
      (result) => { if (active) setEpisodes(result.episodes); },
      (failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : "Episodes are unavailable."); },
    );
    void load();
    const timer = window.setInterval(() => { void load(); }, fast ? 5_000 : 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [base, fast]);

  useEffect(() => {
    let active = true;
    apiRequest<{ platforms: SocialPlatformView[] }>(socialBase).then(
      (result) => { if (active) setSocial(result.platforms); },
      () => undefined,
    );
    return () => { active = false; };
  }, [socialBase]);

  const act = async (path: string, body?: unknown) => {
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await apiRequest<{ episodes?: EpisodeView[] }>(`${base}${path}`, { method: "POST", ...(body ? { body } : {}) });
      if (result.episodes) setEpisodes(result.episodes);
      else setNotice("Started. An episode takes a few minutes to make; this list updates on its own.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That didn't work.");
    }
  };

  /** Runs a social call, then shows what it answered with. */
  const socialCall = async (run: () => Promise<{ platforms?: SocialPlatformView[]; episodes?: EpisodeView[] }>) => {
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await run();
      if (result.platforms) setSocial(result.platforms);
      if (result.episodes) setEpisodes(result.episodes);
      else if (result.platforms) setEpisodes(await apiRequest<{ episodes: EpisodeView[] }>(base).then((again) => again.episodes));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "That didn't work.");
    }
  };

  const connect = (platform: string) => {
    setConfirm(null);
    setError(undefined);
    apiRequest<{ url: string }>(`${socialBase}/${platform}/connect`).then(
      (result) => { window.location.assign(result.url); },
      (failure: unknown) => { setError(failure instanceof Error ? failure.message : "That didn't work."); },
    );
  };
  const accountActions: AccountActions = {
    connect,
    setMode: (accountId, mode) => { void socialCall(() => apiRequest(`${socialBase}/${accountId}/mode`, { method: "PUT", body: { mode } })); },
    ask: setConfirm,
    cancel: () => { setConfirm(null); },
    confirmed: () => {
      const step = confirmedStep(confirm, social);
      setConfirm(null);
      if (step === null) return;
      if (step.kind === "mode") void socialCall(() => apiRequest(`${socialBase}/${step.accountId}/mode`, { method: "PUT", body: { mode: step.mode } }));
      else if (step.kind === "disconnect") void socialCall(() => apiRequest(`${socialBase}/${step.accountId}`, { method: "DELETE" }));
      else connect(step.platform);
    },
  };
  const postActions = (episodeId: string): PostActions => ({
    edit: (post) => { setEditing({ postId: post.id, caption: post.caption, hashtags: post.hashtags.join(" ") }); },
    change: setEditing,
    save: () => {
      if (editing === null) return;
      const draft = editing;
      void socialCall(() => apiRequest(`${base}/${episodeId}/posts/${draft.postId}`, {
        method: "PUT", body: { caption: draft.caption.trim(), hashtags: hashtagsFrom(draft.hashtags) },
      }).then((result) => { setEditing(null); return result as { episodes: EpisodeView[] }; }));
    },
    stopEditing: () => { setEditing(null); },
    approve: (post) => { void socialCall(() => apiRequest(`${base}/${episodeId}/posts/${post.id}/approve`, { method: "POST" })); },
    cancel: (post) => { void socialCall(() => apiRequest(`${base}/${episodeId}/posts/${post.id}/cancel`, { method: "POST" })); },
    create: (accountId) => { void socialCall(() => apiRequest(`${base}/${episodeId}/posts`, { method: "POST", body: { accountId } })); },
  });

  return (
    <>
      {social.length > 0 && <AccountsSection rows={social} isOwner={isOwner} confirm={confirm} actions={accountActions} />}
      {canReview && (
        <div className="episode-actions">
          <button type="button" onClick={() => { void act("", {}); }}>Make yesterday's episode</button>
          <span className="muted">Episodes are made from what this world's devices captured. {postsLine(social)}</span>
        </div>
      )}
      {notice !== undefined && <p className="notice">{notice}</p>}
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
      {episodes === undefined && error === undefined && <p className="empty-state">Loading episodes…</p>}
      {episodes !== undefined && episodes.length === 0 && (
        <p className="empty-state">No episodes yet. One is made each night from the day's captures.</p>
      )}
      {episodes !== undefined && episodes.length > 0 && (
        <ul className="episode-list">
          {episodes.map((episode) => (
            <li key={episode.id}>
              <p className="card-kicker">
                {episode.dayNumber === null ? "" : `Day ${episode.dayNumber} · `}{episode.localDate} · {STATUS_LABELS[episode.status]}
                {episode.seconds === null ? "" : ` · ${Math.round(episode.seconds)}s`}
              </p>
              <h3>{episode.title ?? "Untitled"}</h3>
              {episode.summary !== null && <p>{episode.summary}</p>}
              {canReview && episode.story != null && <EpisodeStory story={episode.story} />}
              {episode.statusReason !== null && <p className="muted">{episode.statusReason}</p>}
              {episode.hasVideo && (
                <EpisodePlayer link={(download) =>
                  apiRequest<VideoLink>(`${base}/${episode.id}/video${download ? "?download=1" : ""}`)} />
              )}
              {episode.postText !== null && (
                <details>
                  <summary>Post text</summary>
                  <pre className="post-text">{episode.postText}</pre>
                  <button type="button" className="link-button"
                    onClick={() => { void navigator.clipboard?.writeText(episode.postText ?? ""); }}>Copy</button>
                </details>
              )}
              <PostLines episodeStatus={episode.status} posts={episode.posts ?? []} accounts={social} canReview={canReview}
                editing={editing} actions={postActions(episode.id)} />
              {canReview && (
                <div className="episode-review-buttons">
                  {episode.hasVideo && episode.status !== "approved" && (
                    <button type="button" onClick={() => { void act(`/${episode.id}/approve`); }}>Approve</button>
                  )}
                  {episode.hasVideo && episode.status !== "discarded" && (
                    <button type="button" className="secondary" onClick={() => { void act(`/${episode.id}/discard`); }}>Discard</button>
                  )}
                  {episode.status !== "approved" && episode.status !== "rendering" && (
                    <button type="button" className="secondary"
                      onClick={() => { void act("", { localDate: episode.localDate }); }}>Make again</button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
