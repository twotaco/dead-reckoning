import { useCallback, useRef, useState } from "react";

export function ClipPlayer({ link, label }: Readonly<{ link: () => Promise<{ url: string }>; label?: string }>) {
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const videoRef = useRef<HTMLVideoElement>(null);
  const reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const play = useCallback(async () => {
    setState("loading");
    try {
      const { url } = await link();
      if (videoRef.current) {
        videoRef.current.src = url;
        setState("ready");
      }
    } catch {
      setState("error");
    }
  }, [link]);

  if (state === "idle" || state === "error") {
    return (
      <div className="clip-player">
        <button type="button" className="clip-play-button" onClick={play}>
          {state === "error" ? "Retry clip" : (label ?? "Play clip")}
        </button>
      </div>
    );
  }

  return (
    <div className="clip-player">
      {state === "loading" && <p className="muted">Loading clip…</p>}
      <video
        ref={videoRef}
        controls
        preload="metadata"
        playsInline
        autoPlay={!reducedMotion && state === "ready"}
        className="clip-video"
      />
    </div>
  );
}
