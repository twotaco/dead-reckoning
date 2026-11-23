import { useRef, useState } from "react";

import { NAME_LIMIT, nameProblem } from "../Composer.js";
import { apiRequest } from "../session.js";
import { squarePicture } from "../shrink-picture.js";
import { Avatar } from "./Avatar.js";
import { Dialog } from "./Dialog.js";

type Draft = Readonly<{ imageId: string; url: string }>;
type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/** Whose portrait the controls change, and how. */
type Subject = Readonly<{
  id: string;
  name: string;
  portraitUrl?: string | null | undefined;
  /** Where a draft is painted, and the body that asks for it. */
  designPath: string;
  designBody: (note: string) => unknown;
  /** Saves a draft, or removes the portrait with null. */
  save: (imageId: string | null) => Promise<boolean>;
  noteLabel: string;
  notePlaceholder: string;
  /** Painting needs the note. */
  noteNeeded: boolean;
  hint: string;
  /** Saves a photo as the portrait, cropped to a square; absent where there is no photo choice. */
  photo?: ((picture: Blob) => Promise<boolean>) | undefined;
}>;

function PortraitControls({ subject, initialDraft }: Readonly<{ subject: Subject; initialDraft?: Draft | undefined }>) {
  const [draft, setDraft] = useState<Draft | undefined>(initialDraft);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"painting" | "saving" | null>(null);
  const [notice, setNotice] = useState<string>();
  const photoRef = useRef<HTMLInputElement>(null);
  const id = `portrait-${subject.id}`;

  const paint = async () => {
    setBusy("painting");
    setNotice(undefined);
    try {
      const result = await apiRequest<Draft | Readonly<{ notice: string }>>(subject.designPath, { method: "POST", body: subject.designBody(note) });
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
    setNotice(undefined);
    try {
      if (await subject.save(imageId)) setDraft(undefined);
    } catch (failure) {
      // Shown here, in the dialog the reader is looking at, not on the page behind it.
      setNotice(failure instanceof Error ? failure.message : "The portrait wasn't saved.");
    } finally {
      setBusy(null);
    }
  };
  const usePhoto = async (file: File | undefined) => {
    if (file === undefined || subject.photo === undefined) return;
    setBusy("saving");
    setNotice(undefined);
    try {
      if (await subject.photo(await squarePicture(file))) setDraft(undefined);
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "That photo couldn't be used.");
    } finally {
      setBusy(null);
    }
  };
  const paintDisabled = busy !== null || (subject.noteNeeded && note.trim() === "");

  return (
    <div className="wt-portrait">
      <div className="wt-portrait-faces">
        <figure>
          <Avatar name={subject.name} portraitUrl={subject.portraitUrl} size="large" />
          <figcaption>{subject.portraitUrl ? "Now" : "No portrait yet"}</figcaption>
        </figure>
        {draft && (
          <figure>
            <Avatar name={`${subject.name}, new portrait`} portraitUrl={draft.url} size="large" />
            <figcaption>New</figcaption>
          </figure>
        )}
      </div>
      <div className="wt-field">
        <label htmlFor={`${id}-note`}>{subject.noteLabel}</label>
        <input id={`${id}-note`} maxLength={200} value={note} placeholder={subject.notePlaceholder}
          onChange={(event) => setNote(event.target.value)} />
        <p className="muted">{subject.hint}</p>
      </div>
      {notice !== undefined && <p className="wt-message-error" role="alert">{notice}</p>}
      <div className="form-buttons">
        {draft ? (
          <>
            <button type="button" className="btn-filled" disabled={busy !== null} aria-busy={busy === "saving"} data-own-feedback=""
              onClick={() => { void save(draft.imageId); }}>
              {busy === "saving" ? "Saving…" : "Save portrait"}
            </button>
            <button type="button" className="btn-outlined" disabled={paintDisabled} aria-busy={busy === "painting"} data-own-feedback=""
              onClick={() => { void paint(); }}>
              {busy === "painting" ? "Painting…" : "Make another"}
            </button>
            <button type="button" className="btn-outlined" disabled={busy !== null} onClick={() => setDraft(undefined)}>Cancel</button>
          </>
        ) : (
          <>
            <button type="button" className="btn-filled" disabled={paintDisabled} aria-busy={busy === "painting"} data-own-feedback=""
              onClick={() => { void paint(); }}>
              {busy === "painting" ? "Painting…" : subject.portraitUrl ? "Make a new portrait" : "Make a portrait"}
            </button>
            {subject.photo && (
              <>
                <button type="button" className="btn-outlined" disabled={busy !== null} aria-busy={busy === "saving"} data-own-feedback=""
                  onClick={() => photoRef.current?.click()}>
                  Use a photo
                </button>
                <input ref={photoRef} type="file" accept="image/*" hidden
                  onChange={(event) => { void usePhoto(event.target.files?.[0]); event.target.value = ""; }} />
              </>
            )}
            {subject.portraitUrl && (
              <button type="button" className="danger" disabled={busy !== null} onClick={() => { void save(null); }}>Remove portrait</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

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
  return (
    <PortraitControls initialDraft={initialDraft} subject={{
      id: mate.id,
      name: mate.name,
      portraitUrl: mate.portraitUrl,
      designPath: `/api/worlds/${worldId}/mates/${mate.id}/portrait/design`,
      designBody: (note) => ({ note }),
      save: (imageId) => change(`/mates/${mate.id}/portrait`, "PUT", { imageId }),
      noteLabel: "What to paint (optional)",
      notePlaceholder: "A grumpy sea captain in a yellow raincoat, on a stormy deck",
      noteNeeded: false,
      hint: `What you write leads the picture. Leave it empty to paint ${mate.name} from its description and the device it is.`,
    }} />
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

/**
 * A member's own portrait in one World (People in the Channel, Requirement 1.5 and 1.6): painted from a short
 * description in the World's look, the same way a Mate's is, or a photo cropped to a square. It can be removed.
 */
export function MemberPortraitBlock({ worldId, me, change, upload, initialDraft }: Readonly<{
  worldId: string;
  me: Readonly<{ userId: string; displayName: string | null; portraitUrl: string | null }>;
  change: Change;
  /** Saves a square photo as the portrait. */
  upload: (picture: Blob) => Promise<boolean>;
  /** For tests: start with a draft already made. */
  initialDraft?: Draft;
}>) {
  return (
    <PortraitControls initialDraft={initialDraft} subject={{
      id: `me-${me.userId}`,
      name: me.displayName ?? "You",
      portraitUrl: me.portraitUrl,
      designPath: `/api/worlds/${worldId}/me/portrait/design`,
      designBody: (description) => ({ description }),
      save: (imageId) => change("/me/portrait", "PUT", { imageId }),
      noteLabel: "Describe yourself for the painter",
      notePlaceholder: "Curly hair, round glasses, a green raincoat",
      noteNeeded: true,
      hint: "It is painted in this World's look. Or use a photo, cropped to a square.",
      photo: upload,
    }} />
  );
}

/** The name step inside the portrait dialog, for a member who has no name in this World yet. */
export function PortraitNameFirst({ onRename }: Readonly<{ onRename: (name: string) => Promise<string | null> }>) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const problem = nameProblem(name);
    if (problem !== null) { setError(problem); return; }
    setSaving(true);
    setError(undefined);
    const failed = await onRename(name.trim());
    setSaving(false);
    if (failed !== null) setError(failed);
  };
  return (
    <form className="wt-portrait" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="wt-field">
        <label htmlFor="portrait-name">First, what should the Mates call you?</label>
        <input id="portrait-name" maxLength={NAME_LIMIT} value={name} autoComplete="nickname" placeholder="Your name in this World"
          aria-invalid={error === undefined ? undefined : true} onChange={(event) => setName(event.target.value)} />
        <p className="muted">Your portrait sits beside this name in the Channel.</p>
      </div>
      {error !== undefined && <p className="wt-message-error" role="alert">{error}</p>}
      <div className="form-buttons">
        <button type="submit" className="btn-filled" disabled={saving} aria-busy={saving} data-own-feedback="">{saving ? "Saving…" : "Save and go on"}</button>
      </div>
    </form>
  );
}

/**
 * A member's portrait controls in a dialog, opened from their own entry in the Crew list or the Composer.
 * A member with no name yet gives one first, in the dialog.
 */
export function MemberPortraitDialog({ open, onClose, onRename, ...block }: Readonly<{
  worldId: string;
  me: Readonly<{ userId: string; displayName: string | null; portraitUrl: string | null }>;
  change: Change;
  upload: (picture: Blob) => Promise<boolean>;
  /** Saves the Display_Name; resolves to an error message, or null once it is saved. */
  onRename?: ((name: string) => Promise<string | null>) | undefined;
  open: boolean;
  onClose: () => void;
}>) {
  return (
    <Dialog title="Your portrait" open={open} onClose={onClose}>
      {block.me.displayName === null && onRename !== undefined ? <PortraitNameFirst onRename={onRename} /> : <MemberPortraitBlock {...block} />}
    </Dialog>
  );
}
