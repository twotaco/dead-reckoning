import { useEffect, useRef, useState, type RefObject } from "react";

/** What the clip route gives: a short-lived link, and the seconds from the detection to the clip's first frame. */
export type ClipLink = Readonly<{ url: string; expiresInSeconds?: number; startsAfterSeconds?: number | null }>;

/** True when the viewer asked for less motion: the clip then waits paused, with its controls, for them to press play. */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** How long after the detection the clip begins, said plainly, or null when it wasn't recorded or is under a second. */
export function clipDelayNote(seconds: number | null | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 1) return null;
  const whole = Math.round(seconds);
  return `The clip starts about ${whole} second${whole === 1 ? "" : "s"} after the detection.`;
}

/** What pressing Play clip does: asks for the link, then shows the video, or says why it can't. */
export async function fetchClip(
  link: () => Promise<ClipLink>,
  set: Readonly<{ clip: (clip: ClipLink) => void; loading: (loading: boolean) => void; error: (error: string | undefined) => void }>,
): Promise<void> {
  set.error(undefined);
  set.loading(true);
  try {
    set.clip(await link());
  } catch (failure) {
    set.error(failure instanceof Error ? failure.message : "The clip isn't available.");
  } finally {
    set.loading(false);
  }
}

/** Plays the video the viewer asked for, or leaves it paused with its controls when they asked for less motion. */
export function playUnlessReduced(video: Pick<HTMLVideoElement, "play"> | null, reducedMotion: boolean): void {
  if (video === null || reducedMotion) return;
  video.play()?.catch(() => { /* The browser may still want a press on the video's own control. */ });
}

/**
 * A clip from a camera's detection (Camera detections with clips, Requirement 4). Nothing loads until the viewer
 * presses Play clip: then it asks for a short-lived link and plays it, as the episode player does. It never plays by
 * itself. With reduced motion asked for, the video waits paused with its controls.
 */
export function ClipPlayer({ link, label, startsAfterSeconds }: Readonly<{
  link: () => Promise<ClipLink>;
  label?: string;
  /** The recorded delay, when already known; otherwise the link's. */
  startsAfterSeconds?: number | null;
}>) {
  const [clip, setClip] = useState<ClipLink>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const video = useRef<HTMLVideoElement>(null);

  // The viewer's press is the request to play: started once the link is set, unless they asked for less motion.
  useEffect(() => {
    if (clip !== undefined) playUnlessReduced(video.current, prefersReducedMotion());
  }, [clip]);

  const open = () => fetchClip(link, { clip: setClip, loading: setLoading, error: setError });

  return (
    <ClipPlayerView clip={clip} loading={loading} error={error} label={label} startsAfterSeconds={startsAfterSeconds}
      onPlay={() => { void open(); }} video={video} />
  );
}

/** What the clip player shows: Play clip until its link arrives, then the video with its controls, never playing by itself. */
export function ClipPlayerView({ clip, loading, error, label, startsAfterSeconds, onPlay, video }: Readonly<{
  clip: ClipLink | undefined;
  loading: boolean;
  error: string | undefined;
  label?: string | undefined;
  startsAfterSeconds?: number | null | undefined;
  onPlay: () => void;
  video?: RefObject<HTMLVideoElement | null>;
}>) {
  const note = clipDelayNote(clip?.startsAfterSeconds ?? startsAfterSeconds);
  return (
    <div className="clip-player">
      {clip === undefined ? (
        <button type="button" className="clip-play-button" onClick={onPlay} disabled={loading}>
          {loading ? "Loading clip…" : error !== undefined ? "Try the clip again" : (label ?? "Play clip")}
        </button>
      ) : (
        <video ref={video} className="clip-video" src={clip.url} controls playsInline preload="metadata" />
      )}
      {note !== null && <p className="muted clip-note">{note}</p>}
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
