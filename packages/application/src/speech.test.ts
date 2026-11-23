import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  cleanLine, DEFAULT_SPEECH_VOICE, inQuietHours, MAX_RECORDING_BYTES, MAX_SPOKEN_CHARACTERS, minutesInZone, namesTheMate, recordingSeconds,
  speechObjectKey, speechVoiceFor, spokenText,
} from "./speech.js";

const HAS_WORDS = /[\p{L}\p{N}]/u;

describe("the line said aloud", () => {
  it("takes out links and markup and keeps the words", () => {
    expect(spokenText("Look at **this**: [the map](https://example.com/map) or https://example.com/x.")).toBe("Look at this: the map or.");
    expect(spokenText("# Hello <b>there</b> `code` > quoted")).toBe("Hello there code quoted");
    expect(spokenText("See www.example.com, then rest.")).toBe("See, then rest.");
    expect(spokenText("Fine.")).toBe("Fine.");
  });

  it("says nothing for a line with no words", () => {
    for (const line of ["", "   ", "https://example.com/only", "**", "…!?", "<br/>"]) expect(spokenText(line), line).toBe("");
  });

  it("cuts a long line after the last sentence end within 400 characters", () => {
    const first = "This is the first sentence, which is short.";
    const line = `${first} ${"word ".repeat(100)}end.`;
    expect(spokenText(line)).toBe(first);
    const many = Array.from({ length: 30 }, (_, i) => `Sentence ${i} is here.`).join(" ");
    const said = spokenText(many);
    expect(said.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARACTERS);
    expect(said.endsWith(".")).toBe(true);
    expect(many.startsWith(said)).toBe(true);
  });

  it("stops at the last whole word, with an ellipsis, when no sentence ends in the first 400 characters", () => {
    const said = spokenText(`${"long ".repeat(120)}end.`);
    expect(said.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARACTERS);
    expect(said.endsWith("long…")).toBe(true);
  });

  it("property: at most 400 characters, ends at a sentence end or is the whole cleaned line, and is empty only with no words", () => {
    const word = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/u);
    const piece = fc.oneof(word, fc.constantFrom(".", "!", "?", ",", "**", "[x](https://a.b/c)", "https://example.com", " ", "\n", "#", "…", "é"));
    fc.assert(fc.property(fc.array(piece, { maxLength: 300 }).map((parts) => parts.join(" ")), (line) => {
      const said = spokenText(line);
      const cleaned = cleanLine(line);
      expect(said.length).toBeLessThanOrEqual(MAX_SPOKEN_CHARACTERS);
      // Either the whole cleaned line, or a beginning of it that ends as a sentence does.
      if (said !== "" && said !== cleaned) {
        expect(/[.!?…]["'”’)\]]*$/u.test(said)).toBe(true);
        expect(cleaned.startsWith(said.replace(/…$/u, ""))).toBe(true);
      }
      expect(said === "").toBe(!HAS_WORDS.test(cleaned));
    }), { numRuns: 300 });
  });
});

describe("quiet hours", () => {
  const at = (iso: string) => new Date(iso);

  it("are inside a span on one day, and not at its end", () => {
    const span = { quietFrom: "13:00", quietTo: "15:00" };
    expect(inQuietHours(at("2026-11-22T13:00:00Z"), span, "UTC")).toBe(true);
    expect(inQuietHours(at("2026-11-22T14:59:00Z"), span, "UTC")).toBe(true);
    expect(inQuietHours(at("2026-11-22T15:00:00Z"), span, "UTC")).toBe(false);
    expect(inQuietHours(at("2026-11-22T12:59:00Z"), span, "UTC")).toBe(false);
  });

  it("cross midnight", () => {
    const span = { quietFrom: "22:00", quietTo: "07:00" };
    expect(inQuietHours(at("2026-11-22T23:30:00Z"), span, "UTC")).toBe(true);
    expect(inQuietHours(at("2026-11-22T03:00:00Z"), span, "UTC")).toBe(true);
    expect(inQuietHours(at("2026-11-22T07:00:00Z"), span, "UTC")).toBe(false);
    expect(inQuietHours(at("2026-11-22T12:00:00Z"), span, "UTC")).toBe(false);
  });

  it("are read in the World's time zone, across a daylight change", () => {
    const span = { quietFrom: "22:00", quietTo: "07:00" };
    // 06:30 UTC is 07:30 in London in summer (BST) and 06:30 in winter (GMT).
    expect(inQuietHours(at("2026-07-01T06:30:00Z"), span, "Europe/London")).toBe(false);
    expect(inQuietHours(at("2026-12-01T06:30:00Z"), span, "Europe/London")).toBe(true);
    // Tokyo has no daylight saving: 13:30 UTC is 22:30 there.
    expect(inQuietHours(at("2026-11-22T13:30:00Z"), span, "Asia/Tokyo")).toBe(true);
    // An unknown zone reads as UTC rather than failing.
    expect(minutesInZone(at("2026-11-22T13:30:00Z"), "Not/AZone")).toBe(13 * 60 + 30);
  });

  it("are never quiet with no span, half a span, or a span of nothing", () => {
    expect(inQuietHours(at("2026-11-22T03:00:00Z"), {}, "UTC")).toBe(false);
    expect(inQuietHours(at("2026-11-22T03:00:00Z"), { quietFrom: "02:00" }, "UTC")).toBe(false);
    expect(inQuietHours(at("2026-11-22T03:00:00Z"), { quietFrom: "03:00", quietTo: "03:00" }, "UTC")).toBe(false);
    expect(inQuietHours(at("2026-11-22T03:00:00Z"), { quietFrom: "3am", quietTo: "04:00" }, "UTC")).toBe(false);
  });

  it("property: a time is quiet exactly when it falls in the span, crossing midnight or not", () => {
    const hhmm = fc.integer({ min: 0, max: 1439 }).map((m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
    fc.assert(fc.property(hhmm, hhmm, fc.integer({ min: 0, max: 1439 }), (from, to, minute) => {
      const when = new Date(Date.UTC(2026, 10, 22, Math.floor(minute / 60), minute % 60));
      const f = Number(from.slice(0, 2)) * 60 + Number(from.slice(3));
      const t = Number(to.slice(0, 2)) * 60 + Number(to.slice(3));
      const expected = f === t ? false : f < t ? minute >= f && minute < t : minute >= f || minute < t;
      expect(inQuietHours(when, { quietFrom: from, quietTo: to }, "UTC")).toBe(expected);
    }), { numRuns: 500 });
  });
});

describe("voices, keys and recordings", () => {
  it("uses the Mate's voice when it is on the list, and the default otherwise", () => {
    expect(speechVoiceFor("Amy")).toBe("Amy");
    expect(speechVoiceFor("Gandalf")).toBe(DEFAULT_SPEECH_VOICE);
    expect(speechVoiceFor(undefined)).toBe(DEFAULT_SPEECH_VOICE);
    expect(speechVoiceFor("Amy", ["Matthew"])).toBe(DEFAULT_SPEECH_VOICE);
  });

  it("keeps a line's audio under its World's speech folder", () => {
    expect(speechObjectKey("o", "e", "a")).toBe("org/o/env/e/speech/a.pcm");
  });

  it("allows 15 seconds of 16 kHz, 16-bit mono audio", () => {
    expect(MAX_RECORDING_BYTES).toBe(480_000);
    expect(recordingSeconds(480_000)).toBe(15);
    expect(recordingSeconds(48_000)).toBe(1.5);
  });
});

describe("a phrase that names the Mate (the always Listening_Mode)", () => {
  it("counts the name said anywhere, in any case, with punctuation or accents around it", () => {
    expect(namesTheMate("Moulder, are you there?", "Moulder")).toBe(true);
    expect(namesTheMate("is that you MOULDER", "Moulder")).toBe(true);
    expect(namesTheMate("hey móulder!", "Moulder")).toBe(true);
  });

  it("counts a spelling that sounds the same, as a transcript may write it", () => {
    expect(namesTheMate("Mulder, go home.", "Moulder")).toBe(true);
    expect(namesTheMate("Moldar are you awake", "Moulder")).toBe(true);
  });

  it("does not count a phrase without the name, or a word that only starts the same", () => {
    expect(namesTheMate("Is anyone home?", "Moulder")).toBe(false);
    expect(namesTheMate("the mould in the shed", "Moulder")).toBe(false);
    expect(namesTheMate("murder on the dancefloor", "Moulder")).toBe(false);
    expect(namesTheMate("", "Moulder")).toBe(false);
    expect(namesTheMate("Moulder", "   ")).toBe(false);
  });

  it("takes a many-word name whole or by its first word, and a short name only as it is", () => {
    expect(namesTheMate("is Sparky the Plug on", "Sparky the Plug")).toBe(true);
    expect(namesTheMate("sparky, turn on", "Sparky the Plug")).toBe(true);
    expect(namesTheMate("the plug is on", "Sparky the Plug")).toBe(false);
    expect(namesTheMate("al, come here", "Al")).toBe(true);
    expect(namesTheMate("all of you", "Al")).toBe(false);
  });

  it("never throws, and a phrase holding the name always counts", () => {
    fc.assert(fc.property(fc.string(), fc.string(), (before, after) => {
      expect(namesTheMate(`${before} Moulder ${after}`, "Moulder")).toBe(true);
      expect(typeof namesTheMate(before, after)).toBe("boolean");
    }));
  });
});
