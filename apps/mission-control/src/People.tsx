import { useState } from "react";

import { NAME_LIMIT, nameProblem } from "./Composer.js";
import { Avatar } from "./ui/Avatar.js";

/** The signed-in member as their World knows them. */
export type Me = Readonly<{ userId: string; displayName: string | null; portraitUrl: string | null }>;

const PencilIcon = () => (
  <span className="portrait-pencil" aria-hidden="true">
    <svg viewBox="0 0 16 16" width="12" height="12"><path d="M11.5 1.5l3 3L5 14H2v-3z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
  </span>
);

/**
 * The reader's own entry in the People section (People in the Channel, Requirement 1.7): the pencil on the portrait,
 * like a Mate's card, and Change name, which turns the name into a field with Save.
 */
export function OwnEntry({ me, onPortrait, onRename, initialEditing = false }: Readonly<{
  me: Me;
  onPortrait: () => void;
  /** Saves the Display_Name; resolves to an error message, or null once it is saved. */
  onRename: (name: string) => Promise<string | null>;
  initialEditing?: boolean;
}>) {
  const [editing, setEditing] = useState(initialEditing);
  const [name, setName] = useState(me.displayName ?? "");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const shown = me.displayName ?? "You";

  const save = async () => {
    const problem = nameProblem(name);
    if (problem !== null) { setError(problem); return; }
    setSaving(true);
    const failed = await onRename(name.trim());
    setSaving(false);
    setError(failed ?? undefined);
    if (failed === null) setEditing(false);
  };

  return (
    <li className="wt-own-entry">
      <button type="button" className="portrait-button" onClick={onPortrait}
        aria-label={me.portraitUrl ? "Change your portrait" : "Add your portrait"} title={me.portraitUrl ? "Change portrait" : "Add a portrait"}>
        <Avatar name={shown} portraitUrl={me.portraitUrl} size="small" />
        <PencilIcon />
      </button>
      {editing ? (
        <form className="wt-rename" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <label className="visually-hidden" htmlFor="own-name">Your name in this World</label>
          <input id="own-name" maxLength={NAME_LIMIT} value={name} placeholder="What should the Mates call you?"
            aria-invalid={error === undefined ? undefined : true} onChange={(event) => setName(event.target.value)} />
          <span className="wt-rename-buttons">
            <button type="submit" className="small-button" disabled={saving} aria-busy={saving} data-own-feedback="">{saving ? "Saving…" : "Save"}</button>
            <button type="button" className="btn-quiet" onClick={() => { setEditing(false); setName(me.displayName ?? ""); setError(undefined); }}>Cancel</button>
          </span>
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        </form>
      ) : (
        <span>
          <strong>{shown}</strong>
          <small>You · <button type="button" className="btn-quiet" onClick={() => { setName(me.displayName ?? ""); setError(undefined); setEditing(true); }}>{me.displayName === null ? "Choose your name" : "Change name"}</button></small>
        </span>
      )}
    </li>
  );
}
