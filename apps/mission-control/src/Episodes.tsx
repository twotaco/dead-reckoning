import { useEffect, useState } from "react";

import { apiRequest } from "./session.js";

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
}>;

type VideoLink = Readonly<{ url: string; expiresInSeconds: number }>;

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

/** Drafts for a member's world: watch, download, approve, discard, or make again. */
export function EpisodeReview({ environmentId, canReview }: Readonly<{ environmentId: string; canReview: boolean }>) {
  const [episodes, setEpisodes] = useState<readonly EpisodeView[]>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const base = `/api/worlds/${environmentId}/episodes`;

  useEffect(() => {
    let active = true;
    const load = () => apiRequest<{ episodes: EpisodeView[] }>(base).then(
      (result) => { if (active) setEpisodes(result.episodes); },
      (failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : "Episodes are unavailable."); },
    );
    void load();
    const timer = window.setInterval(() => { void load(); }, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [base]);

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

  return (
    <>
      {canReview && (
        <div className="episode-actions">
          <button type="button" onClick={() => { void act("", {}); }}>Make yesterday's episode</button>
          <span className="muted">Episodes are made from what this world's devices captured. Nothing is posted for you.</span>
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
