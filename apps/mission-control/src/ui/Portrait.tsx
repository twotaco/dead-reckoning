import { useState } from "react";

import { apiRequest } from "../session.js";
import { Avatar } from "./Avatar.js";
import { Dialog } from "./Dialog.js";

type Draft = Readonly<{ imageId: string; url: string }>;
type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/**
 * A Mate's portrait: make one with AI, look at it next to the current one,
 * then save it, make another, or cancel. A saved portrait can be removed.
 */
export function PortraitBlock({ worldId, mate, change, initialDraft }: Readonly<{
  worldId: string;
  mate: Readonly<{ id: string; name: string; portraitUrl?: string | null | undefined }>;
  change: Change;
  /** For tests: start with a draft already made. */
  initialDraft?: Draft;
}>) {
  const [draft, setDraft] = useState<Draft | undefined>(initialDraft);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"painting" | "saving" | null>(null);
  const [notice, setNotice] = useState<string>();
  const id = `portrait-${mate.id}`;

  const paint = async () => {
    setBusy("painting");
    setNotice(undefined);
    try {
      const result = await apiRequest<Draft | Readonly<{ notice: string }>>(
        `/api/worlds/${worldId}/mates/${mate.id}/portrait/design`, { method: "POST", body: { note } });
      if ("notice" in result) setNotice(result.notice);
      else setDraft(result);
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "The portrait didn't come out this time.");
    } finally {
      setBusy(null);
    }
  };
  const save = async (imageId: string | null) => {
    setBusy("saving");
    if (await change(`/mates/${mate.id}/portrait`, "PUT", { imageId })) setDraft(undefined);
    setBusy(null);
  };

  return (
    <div className="wt-portrait">
      <div className="wt-portrait-faces">
        <figure>
          <Avatar name={mate.name} portraitUrl={mate.portraitUrl} size="large" />
          <figcaption>{mate.portraitUrl ? "Now" : "No portrait yet"}</figcaption>
        </figure>
        {draft && (
          <figure>
            <Avatar name={`${mate.name}, new portrait`} portraitUrl={draft.url} size="large" />
            <figcaption>New</figcaption>
          </figure>
        )}
      </div>
      <div className="wt-field">
        <label htmlFor={`${id}-note`}>A note for the painter (optional)</label>
        <input id={`${id}-note`} maxLength={200} value={note} placeholder="Looking up suspiciously, a little dusty"
          onChange={(event) => setNote(event.target.value)} />
        <p className="muted">The portrait is drawn from {mate.name}&apos;s description and the device it is.</p>
      </div>
      {notice !== undefined && <p className="wt-message-error" role="alert">{notice}</p>}
      <div className="form-buttons">
        {draft ? (
          <>
            <button type="button" className="btn-filled" disabled={busy !== null} aria-busy={busy === "saving"}
              onClick={() => { void save(draft.imageId); }}>
              {busy === "saving" ? "Saving…" : "Save portrait"}
            </button>
            <button type="button" className="btn-outlined" disabled={busy !== null} aria-busy={busy === "painting"}
              onClick={() => { void paint(); }}>
              {busy === "painting" ? "Painting…" : "Make another"}
            </button>
            <button type="button" className="btn-outlined" disabled={busy !== null} onClick={() => setDraft(undefined)}>Cancel</button>
          </>
        ) : (
          <>
            <button type="button" className="btn-filled" disabled={busy !== null} aria-busy={busy === "painting"}
              onClick={() => { void paint(); }}>
              {busy === "painting" ? "Painting…" : mate.portraitUrl ? "Make a new portrait" : "Make a portrait"}
            </button>
            {mate.portraitUrl && (
              <button type="button" className="danger" disabled={busy !== null} onClick={() => { void save(null); }}>Remove portrait</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** The portrait controls in a dialog, opened from wherever the Mate is shown. */
export function PortraitDialog({ worldId, mate, change, open, onClose }: Readonly<{
  worldId: string;
  mate: Readonly<{ id: string; name: string; portraitUrl?: string | null | undefined }>;
  change: Change;
  open: boolean;
  onClose: () => void;
}>) {
  return (
    <Dialog title={`${mate.name}'s portrait`} open={open} onClose={onClose}>
      <PortraitBlock worldId={worldId} mate={mate} change={change} />
    </Dialog>
  );
}
