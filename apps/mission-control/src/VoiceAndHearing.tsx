/**
 * A board's voice and sense of motion: on a device with a speaker or microphones, whether it listens and how, the
 * latest line it could not say, and, for the owner, its quiet hours, listening mode and whether recordings are kept,
 * and its Mate's voice. Speaking and listening themselves are switched with the capabilities, under What it can do.
 */
import { useState } from "react";

import { Fold } from "./DevicePage.js";
import { formatWhen, type VoiceView, type WorldView } from "./Platform.js";

type Device = WorldView["smallWorld"]["devices"][number];
type Mate = WorldView["smallWorld"]["mates"][number];
type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/** The card's line about listening (Requirement 4.8). */
export function listeningWords(voice: VoiceView): string {
  if (voice.microphones === null) return "No microphones.";
  if (voice.listening === "off") return "Listening is off.";
  return voice.listening === "always"
    ? "Listening for its Mate's name: it sends each phrase it hears, and its Mate hears only a phrase that names it."
    : "Listening while its button is held.";
}

/** The owner's Save: the whole of the settings, in one request (an empty pair of times clears quiet hours). */
export function saveVoiceSettings(change: Change, deviceId: string, values: Readonly<{
  quietFrom: string; quietTo: string; listening: "button" | "always"; keepAudio: boolean;
}>): Promise<boolean> {
  return change(`/devices/${deviceId}/voice-settings`, "PUT", values);
}

export function VoiceAndHearing({ device, mate, voices, owner, change }: Readonly<{
  device: Device;
  mate: Mate | undefined;
  /** The voices a Mate's lines may be said in. */
  voices: readonly string[];
  owner: boolean;
  change: Change;
}>) {
  const voice = device.voice;
  const [quietFrom, setQuietFrom] = useState(voice?.quietFrom ?? "");
  const [quietTo, setQuietTo] = useState(voice?.quietTo ?? "");
  const [mode, setMode] = useState<"button" | "always">(voice?.mode ?? "button");
  const [keepAudio, setKeepAudio] = useState(voice?.keepAudio ?? false);
  if (voice == null) return null;
  const halfQuiet = (quietFrom === "") !== (quietTo === "");
  return (
    <Fold title="Voice and hearing" hint="Speaking aloud, quiet hours and listening" label={`Voice and hearing for ${device.alias}`}
      className="device-section">
      <p className="muted voice-status" role="status">
        {voice.speaker !== null && (voice.quietFrom !== null && voice.quietTo !== null
          ? `Quiet from ${voice.quietFrom} to ${voice.quietTo}. ` : "")}
        {listeningWords(voice)}
      </p>
      {voice.lastFailed !== null && (
        <p className="muted voice-failed">
          <strong>The last line wasn&apos;t said aloud.</strong> {voice.lastFailed.reason} <span className="muted">{formatWhen(voice.lastFailed.at)}</span>
        </p>
      )}
      {owner && (
        <form className="voice-settings" onSubmit={(event) => {
          event.preventDefault();
          if (halfQuiet) return;
          void saveVoiceSettings(change, device.id, { quietFrom, quietTo, listening: mode, keepAudio });
        }}>
          {voice.speaker !== null && (
            <fieldset className="voice-quiet">
              <legend>Quiet hours</legend>
              <p className="muted">It says nothing aloud between these times, in the world&apos;s time zone. Leave both empty for none.</p>
              <label className="inline-field">From <input type="time" value={quietFrom} aria-label="Quiet from"
                onChange={(event) => setQuietFrom(event.target.value)} /></label>
              <label className="inline-field">To <input type="time" value={quietTo} aria-label="Quiet to"
                onChange={(event) => setQuietTo(event.target.value)} /></label>
              {halfQuiet && <p className="form-error">Give quiet hours both a start and an end, or neither.</p>}
            </fieldset>
          )}
          {voice.microphones !== null && voice.listening !== "off" && (
            <label className="inline-field">Listen{" "}
              <select value={mode} aria-label="When it listens" onChange={(event) => setMode(event.target.value === "always" ? "always" : "button")}>
                <option value="button">while its button is held</option>
                <option value="always">when its Mate is called by name</option>
              </select>
            </label>
          )}
          {voice.microphones !== null && (
            <label className="choice">
              <input type="checkbox" checked={keepAudio} onChange={(event) => setKeepAudio(event.target.checked)} />
              <span>Keep recordings. Off, a recording is turned into words and then forgotten; on, it is also kept with what was heard, private to this world.</span>
            </label>
          )}
          <div className="found-actions">
            <button type="submit" className="small-button" disabled={halfQuiet}>Save</button>
          </div>
        </form>
      )}
      {owner && mate !== undefined && voice.speaker !== null && voices.length > 0 && (
        <label className="inline-field mate-voice">{mate.name}&apos;s voice{" "}
          <select value={mate.speechVoice ?? ""} aria-label={`${mate.name}'s voice`} onChange={(event) => {
            void change(`/mates/${mate.id}`, "PATCH", {
              name: mate.name, identitySummary: mate.identitySummary, traits: mate.traits,
              ...(mate.talkativeness === undefined ? {} : { talkativeness: mate.talkativeness }),
              speechVoice: event.target.value === "" ? null : event.target.value,
            });
          }}>
            <option value="">The default voice</option>
            {voices.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
      )}
    </Fold>
  );
}
