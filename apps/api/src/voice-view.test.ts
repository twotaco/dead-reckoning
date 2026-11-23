import { describe, expect, it } from "vitest";

import { voiceView } from "./animates-world.js";

type Device = Parameters<typeof voiceView>[0];
type Capability = Parameters<typeof voiceView>[2][number];

const SPEAK = { name: "respeaker.speaker.speak", kind: "physical_action", action: { label: "saying a line aloud", do: "speak", returns: "nothing" } };
const HEARD = { name: "respeaker.microphone.transcript", kind: "read", heard: true };
const device = (voice?: Device["voice"]) => ({ providerId: "p", voice } as unknown as Device);
const row = (name: string, ownerEnabled: boolean, hidden = false) => ({ providerId: "p", name, ownerEnabled, hidden } as unknown as Capability);

describe("a device's voice on its card", () => {
  it("is drawn only for a device whose entries have a speaker or microphones, found by what they do, not by name", () => {
    expect(voiceView(device(), [{ name: "local.action.find", kind: "physical_action", action: { label: "x", do: "find", returns: "nothing" } }], [])).toBeNull();
    const renamed = { ...SPEAK, name: "other.board.say" };
    expect(voiceView(device(), [renamed], [row("other.board.say", true)])?.speaker).toBe("other.board.say");
    // A part the owner said is not on this device does not count.
    expect(voiceView(device(), [SPEAK], [row(SPEAK.name, false, true)])).toBeNull();
  });

  it("says listening is off until the owner turns the microphones on, then how", () => {
    const settings = { settings: { listening: "always" as const, keepAudio: true, quietFrom: "22:00", quietTo: "07:00" }, lastSpoken: null };
    const off = voiceView(device(settings), [SPEAK, HEARD], [row(SPEAK.name, true), row(HEARD.name, false)]);
    expect(off).toMatchObject({ listening: "off", mode: "always", keepAudio: true, quietFrom: "22:00", quietTo: "07:00" });
    expect(voiceView(device(settings), [SPEAK, HEARD], [row(SPEAK.name, true), row(HEARD.name, true)])?.listening).toBe("always");
    expect(voiceView(device(), [SPEAK, HEARD], [row(SPEAK.name, true), row(HEARD.name, true)])?.listening).toBe("button");
  });

  it("shows the last line that failed with why, and not one that played or that the owner's switch cancelled", () => {
    const last = (commandStatus: string, blockedReason: string | null, summary: string | null = null) =>
      voiceView(device({ settings: {}, lastSpoken: { at: "2026-11-22T10:00:00.000Z", commandStatus, summary, blockedReason } }), [SPEAK], [row(SPEAK.name, true)])?.lastFailed;
    expect(last("not_sent", null, "Couldn't fetch the audio.")).toEqual({ at: "2026-11-22T10:00:00.000Z", reason: "Couldn't fetch the audio." });
    expect(last("not_claimed", "the board didn't pick it up in time")?.reason).toBe("The board didn't pick it up in time.");
    expect(last("sent", null, "Played the line through the speaker.")).toBeNull();
    expect(last("not_claimed", "the owner stopped using it")).toBeNull();
  });
});
