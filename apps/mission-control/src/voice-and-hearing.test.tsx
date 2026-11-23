import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DevicePage, TryPanel, tryState, type MemberWorldView } from "./MakerPages.js";
import type { DeviceModel, VoiceView } from "./Platform.js";
import { listeningWords, saveVoiceSettings, VoiceAndHearing } from "./VoiceAndHearing.js";

const SPEAK = {
  name: "respeaker.speaker.speak", kind: "action", summary: "Say a line aloud.", status: "available", detail: "", enabled: true, use: "in_use", verbs: ["sounds"],
  action: { label: "saying a line aloud", does: "Plays one line its Mate said through the board's speaker.", do: "speak", settings: {}, returns: "nothing" as const, mate: false },
};
const LIGHTS = {
  name: "respeaker.leds.show", kind: "action", summary: "Show a colour on the board's lights.", status: "available", detail: "", enabled: true, use: "in_use", verbs: ["switches"],
  action: {
    label: "showing the {colour} colour", does: "Lights the board's LEDs in one colour for a few seconds.", do: "show-light", returns: "nothing" as const, mate: false,
    settings: { colour: { type: "choice" as const, label: "Colour", choices: ["listening", "speaking"], default: "listening" } },
  },
};
const HEARD = {
  name: "respeaker.microphone.transcript", kind: "sense", summary: "What a person said to the board.", status: "unverified", detail: "", enabled: false, use: "not_using", verbs: ["hears"],
};
const voice = (patch: Partial<VoiceView> = {}): VoiceView => ({
  speaker: SPEAK.name, microphones: HEARD.name, listening: "off", mode: "button", keepAudio: false, quietFrom: null, quietTo: null, lastFailed: null, ...patch,
});
const board = (patch: Record<string, unknown> = {}) => ({
  id: "robot", alias: "Moulder's Roomba", placement: "cottage",
  model: { id: "irobot-roomba-960", manufacturer: "iRobot", model: "Roomba 960", category: "robot", connection: "direct" as const },
  parts: [{ id: "respeaker-2mics-hat-v2", manufacturer: "Seeed Studio", model: "ReSpeaker 2-Mics Pi HAT V2.0" }],
  mateId: "m1", paused: false, connected: true, lastReportedAt: null, found: null, lastAction: null, gateway: null,
  board: { name: "Raspberry Pi Zero W Rev 1.1", online: true, lastSeenAt: new Date().toISOString(), reach: null, held: null },
  capabilities: [SPEAK, LIGHTS, HEARD],
  voice: voice(),
  ...patch,
});
type Device = MemberWorldView["smallWorld"]["devices"][number];
const mate = { id: "m1", name: "Moulder", identitySummary: "A robot.", traits: ["curious"], talkativeness: 1, bodyDeviceId: "robot", speechVoice: "Amy" };
const html = (node: ReactElement) => renderToStaticMarkup(node);
const change = async () => true;
const VOICES = ["Matthew", "Amy"];

describe("the Voice and hearing block (task 5)", () => {
  it("shows only for a board with a speaker or microphones, and leaves a card with neither unchanged", () => {
    expect(html(<VoiceAndHearing device={board() as unknown as Device} mate={mate} voices={VOICES} owner change={change} />)).toContain("Voice and hearing");
    expect(html(<VoiceAndHearing device={board({ voice: null }) as unknown as Device} mate={mate} voices={VOICES} owner change={change} />)).toBe("");
    expect(html(<VoiceAndHearing device={board({ voice: undefined }) as unknown as Device} mate={mate} voices={VOICES} owner change={change} />)).toBe("");
  });

  it("gives the owner quiet hours, keep recordings and the Mate's voice, with the listening mode only once listening is on", () => {
    const off = html(<VoiceAndHearing device={board() as unknown as Device} mate={mate} voices={VOICES} owner change={change} />);
    for (const text of ["Quiet hours", 'aria-label="Quiet from"', 'aria-label="Quiet to"', "Keep recordings", "Moulder&#x27;s voice", "Listening is off."]) {
      expect(off, text).toContain(text);
    }
    expect(off).not.toContain('aria-label="When it listens"');
    const on = html(<VoiceAndHearing device={board({ voice: voice({ listening: "always", mode: "always" }) }) as unknown as Device} mate={mate}
      voices={VOICES} owner change={change} />);
    expect(on).toContain('aria-label="When it listens"');
    expect(on).toContain("its Mate hears only a phrase that names it");
  });

  it("shows another member whether it listens and the last line that failed, with nothing to change", () => {
    const shown = html(<VoiceAndHearing device={board({ voice: voice({ listening: "button", quietFrom: "22:00", quietTo: "07:00",
      lastFailed: { at: new Date().toISOString(), reason: "Couldn't fetch the audio." } }) }) as unknown as Device}
      mate={mate} voices={VOICES} owner={false} change={change} />);
    expect(shown).toContain("Listening while its button is held.");
    expect(shown).toContain("Quiet from 22:00 to 07:00.");
    expect(shown).toContain("The last line wasn&#x27;t said aloud.");
    expect(shown).toContain("Couldn&#x27;t fetch the audio.");
    for (const text of ["<form", "<select", "Keep recordings"]) expect(shown, text).not.toContain(text);
  });

  it("saves the owner's settings in one request", async () => {
    const spy = vi.fn(async () => true);
    await saveVoiceSettings(spy, "robot", { quietFrom: "22:00", quietTo: "07:00", listening: "button", keepAudio: false });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("/devices/robot/voice-settings", "PUT", { quietFrom: "22:00", quietTo: "07:00", listening: "button", keepAudio: false });
  });

  it("says plainly whether it listens", () => {
    expect(listeningWords(voice({ microphones: null }))).toBe("No microphones.");
    expect(listeningWords(voice())).toBe("Listening is off.");
    expect(listeningWords(voice({ listening: "button" }))).toBe("Listening while its button is held.");
  });
});

describe("Try it on a board with a voice (task 5.3)", () => {
  const registry: DeviceModel[] = [];

  it("offers the lights with their two colours, and never the speaker", () => {
    const { tryables } = tryState(board() as unknown as Device, registry);
    expect(tryables.map((capability) => capability.name)).toEqual([LIGHTS.name]);
    const panel = html(<TryPanel device={board() as unknown as Device} capabilities={tryables} change={change} onDone={() => undefined} />);
    expect(panel).toContain("showing the listening colour");
    expect(panel).toContain('<option value="listening"');
    expect(panel).toContain('<option value="speaking"');
    expect(panel).not.toContain("saying a line aloud");
  });

  it("leaves a board without the part as it was", () => {
    const plain = board({ parts: [], capabilities: [], voice: null });
    expect(tryState(plain as unknown as Device, registry).tryables).toEqual([]);
  });
});

describe("the device page", () => {
  it("draws the block on a board with the part, and not on one without", () => {
    const view = (device: Record<string, unknown>) => ({
      world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true }, worldId: "w1", worldSlug: "home",
      platform: { name: "Animates", tagline: "" }, theme: null, worlds: [], registry: [], speechVoices: VOICES,
      smallWorld: { name: "Home", description: "", mates: [mate], devices: [device], channel: [], people: [], timeline: [], episodes: [] },
    }) as unknown as MemberWorldView;
    const page = (device: Record<string, unknown>) => html(<DevicePage view={view(device)} deviceId="robot" change={change} owner goBack={() => undefined} />);
    expect(page(board())).toContain("Voice and hearing");
    expect(page(board({ voice: null, capabilities: [], parts: [] }))).not.toContain("Voice and hearing");
  });
});
