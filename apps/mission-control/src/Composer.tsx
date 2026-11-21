import { useEffect, useRef, useState, type FormEvent } from "react";

import { shrinkPicture, UNREADABLE_PICTURE } from "./shrink-picture.js";

/**
 * The Composer: the box to speak in, pinned under the Channel, with an attach button and Send
 * (People in the Channel, Requirements 1.2, 3.1 to 3.4, 5.7 to 5.9).
 */

/** The longest Display_Name, after trimming. */
export const NAME_LIMIT = 40;

/** Why a Display_Name can't be saved, or null when it can: 1 to 40 characters after trimming. */
export function nameProblem(name: string): string | null {
  const length = Array.from(name.trim()).length;
  return length >= 1 && length <= NAME_LIMIT ? null : `Use 1 to ${NAME_LIMIT} characters.`;
}

/**
 * Whether a key press sends. With a mouse or trackpad (a fine pointer) Enter sends and Shift+Enter is a new line;
 * on a phone (a coarse pointer) Enter is a new line and only Send sends. Never while an input method is composing.
 */
export const enterSends = (key: Readonly<{ key: string; shiftKey: boolean; isComposing: boolean }>, finePointer = true): boolean =>
  finePointer && key.key === "Enter" && !key.shiftKey && !key.isComposing;

/** A line can be sent with words, a picture, or both, but not with neither. */
export const canSend = (text: string, hasPicture: boolean): boolean => text.trim() !== "" || hasPicture;

/** What the Composer hands over when the member sends. */
export type Outgoing = Readonly<{ text: string; picture: Blob | null; pictureUrl: string | null }>;

/** The pointer the page is used with: a fine one until the browser says otherwise. */
function useFinePointer(): boolean {
  const [fine, setFine] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(pointer: fine)");
    const follow = () => setFine(query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);
  return fine;
}

/** Grows the text area with its text; CSS stops it at five lines, then it scrolls. */
function fitHeight(field: HTMLTextAreaElement | null): void {
  if (field === null) return;
  // Empty, it is one line high, whatever the placeholder's length.
  if (field.value === "") { field.style.height = ""; return; }
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight + (field.offsetHeight - field.clientHeight)}px`;
}

const PaperclipIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path d="M20.5 11.5l-8.2 8.2a5 5 0 01-7.1-7.1l8.6-8.6a3.4 3.4 0 014.8 4.8l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9"
      fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const SendIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d="M4 12l16-8-6 16-2.5-6.5z M11.5 13.5L20 4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" />
  </svg>
);

/** The first step for a member with no name in this World: the Mates hear their lines under it. */
export function NameFirst({ onSave, onPortrait, initialName = "" }: Readonly<{
  /** Saves the Display_Name; resolves to an error message, or null once it is saved. */
  onSave: (name: string) => Promise<string | null>;
  /** Saves the name, then opens the portrait controls. */
  onPortrait?: (() => void) | undefined;
  initialName?: string;
}>) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const save = async (then?: () => void) => {
    const problem = nameProblem(name);
    if (problem !== null) { setError(problem); return; }
    setSaving(true);
    setError(undefined);
    const failed = await onSave(name.trim());
    setSaving(false);
    if (failed !== null) setError(failed);
    else then?.();
  };

  return (
    <form className="wt-composer wt-name-first" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label htmlFor="speak-text">What should the Mates call you?</label>
      <div className="wt-composer-row">
        <input id="speak-text" maxLength={NAME_LIMIT} value={name} autoComplete="nickname" placeholder="Your name in this World"
          aria-invalid={error === undefined ? undefined : true} aria-describedby="speak-name-help"
          onChange={(event) => setName(event.target.value)} />
        <button type="submit" disabled={saving} aria-busy={saving}>{saving ? "Saving…" : "Save"}</button>
      </div>
      <p className="muted" id="speak-name-help">
        The Mates hear your lines under this name, and everyone reading the Channel sees it.
        {onPortrait && <> <button type="button" className="link-button" disabled={saving} onClick={() => { void save(onPortrait); }}>Add a portrait</button></>}
      </p>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}

/** The box to speak in: attach a picture, write, and send. The line goes up at once; the Channel shows it sending. */
export function Composer({ onSend, thinking = false, initialText = "", initialPicture }: Readonly<{
  onSend: (line: Outgoing) => void;
  /** The Mates are taking their turns after the member's line. */
  thinking?: boolean;
  /** For tests: start with text written, or a picture chosen. */
  initialText?: string;
  initialPicture?: Readonly<{ blob: Blob; url: string }>;
}>) {
  const [text, setText] = useState(initialText);
  const [picture, setPicture] = useState<Readonly<{ blob: Blob; url: string }> | undefined>(initialPicture);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string>();
  const fine = useFinePointer();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const ready = canSend(text, picture !== undefined) && !preparing;

  useEffect(() => { fitHeight(fieldRef.current); }, [text]);

  const choose = async (file: File | undefined) => {
    if (file === undefined) return;
    setPreparing(true);
    setError(undefined);
    try {
      const blob = await shrinkPicture(file);
      if (picture !== undefined) URL.revokeObjectURL(picture.url);
      setPicture({ blob, url: URL.createObjectURL(blob) });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : UNREADABLE_PICTURE);
    } finally {
      setPreparing(false);
    }
  };
  const removePicture = () => {
    if (picture !== undefined) URL.revokeObjectURL(picture.url);
    setPicture(undefined);
    fieldRef.current?.focus();
  };
  const send = (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready) return;
    // The picture's address now belongs to the line on its way; the Channel lets it go once the line is sent.
    onSend({ text: text.trim(), picture: picture?.blob ?? null, pictureUrl: picture?.url ?? null });
    setText("");
    setPicture(undefined);
    setError(undefined);
    fieldRef.current?.focus();
  };

  return (
    <form className="wt-composer" onSubmit={send}>
      {picture !== undefined && (
        <div className="wt-composer-thumb">
          <img src={picture.url} alt="The picture you are about to show" width={64} height={64} />
          <button type="button" className="wt-thumb-remove" aria-label="Remove the picture" onClick={removePicture}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        </div>
      )}
      <div className="wt-composer-row">
        <button type="button" className="wt-attach" aria-label="Show a picture" title="Show a picture" disabled={preparing} aria-busy={preparing}
          onClick={() => fileRef.current?.click()}>
          <PaperclipIcon />
        </button>
        <input ref={fileRef} type="file" accept="image/*" hidden tabIndex={-1}
          onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} />
        <label className="visually-hidden" htmlFor="speak-text">Say something to the World</label>
        <textarea id="speak-text" ref={fieldRef} rows={1} maxLength={1000} value={text}
          placeholder="Say something. Name a Mate to ask them directly."
          aria-describedby="speak-keys"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (!enterSends({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, fine)) return;
            event.preventDefault();
            send();
          }} />
        <button type="submit" className="wt-send" disabled={!ready} aria-label="Send">
          <SendIcon /><span className="wt-send-label">Send</span>
        </button>
      </div>
      <p className="visually-hidden" id="speak-keys">{fine ? "Enter sends. Shift and Enter starts a new line." : "Send sends. Enter starts a new line."}</p>
      {preparing && <p className="muted" role="status">Getting the picture ready…</p>}
      {thinking && !preparing && <p className="muted wt-thinking" role="status">The Mates are thinking…</p>}
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}
