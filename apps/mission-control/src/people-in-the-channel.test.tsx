import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { channelRows, dayKey, dayLabel, gapBefore, mergeLines, newestSequence, ownLines, reachesKept, storedCopy } from "./channel-lines.js";
import { afterChange, anchoredScrollTop, atNewestAfterScroll, countAfter, heldScrollTop, isAtNewest, type Before } from "./channel-scroll.js";
import { ChannelTab, failedLine } from "./ChannelTab.js";
import { canSend, Composer, enterSends, NameFirst, nameProblem, placeholderFor } from "./Composer.js";
import type { MemberWorldView } from "./MakerPages.js";
import { OwnEntry } from "./People.js";
import { announceLines, Channel, CrewList, type ChannelEntry, type WorldView } from "./Platform.js";
import { ApiError } from "./session.js";
import { centreSquare, fitWithin, shrinkPicture, squarePicture, UNREADABLE_PICTURE, type PictureTools } from "./shrink-picture.js";
import { MemberPortraitBlock, MemberPortraitDialog } from "./ui/Portrait.js";

const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const ME = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const FACE = "/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg";
const STILL = "/api/world/stills/7a000000-0000-4000-8000-0000000000aa.jpg";
const NOW = new Date("2026-11-22T12:00:00.000Z");

let n = 0;
const line = (more: Partial<ChannelEntry>): ChannelEntry => {
  n += 1;
  return {
    id: `l${n}`, sequence: n, at: "2026-11-22T10:00:00.000Z", kind: "mate", speaker: "Pebble", mateId: "m1", text: `Line ${n}.`,
    addressedTo: [], wake: "mention", showedPicture: false, ...more,
  };
};
const at = (minutes: number) => new Date(Date.parse("2026-11-22T10:00:00.000Z") + minutes * 60_000).toISOString();

describe("the Channel's lines (People in the Channel, Requirement 2)", () => {
  it("splits days in the World's time zone, as Today, Yesterday or the date", () => {
    // 23:30 UTC on the 21st is already the 22nd in Tokyo, and still the 21st in London.
    expect(dayKey("2026-11-21T23:30:00.000Z", "Asia/Tokyo")).toBe("2026-11-22");
    expect(dayKey("2026-11-21T23:30:00.000Z", "Europe/London")).toBe("2026-11-21");
    expect(dayLabel("2026-11-21T23:30:00.000Z", "Asia/Tokyo", NOW)).toBe("Today");
    expect(dayLabel("2026-11-21T23:30:00.000Z", "Europe/London", NOW)).toBe("Yesterday");
    expect(dayLabel("2026-11-18T10:00:00.000Z", "Europe/London", NOW)).toMatch(/18/u);
    expect(dayLabel("2025-11-18T10:00:00.000Z", "Europe/London", NOW)).toMatch(/2025/u);
  });

  it("groups a run from one speaker within five minutes, and never a Card or Director note", () => {
    const lines = [
      line({ at: at(0) }), line({ at: at(4) }), line({ at: at(10) }),
      line({ at: at(11), kind: "card", speaker: "Door", mateId: null }), line({ at: at(12) }),
      line({ at: at(13), kind: "member", speaker: "Sam", mateId: null, senderUserId: ME }),
      line({ at: at(14), kind: "member", speaker: "Sam", mateId: null, senderUserId: ME }),
      line({ at: at(15), kind: "member", speaker: "Robin", mateId: null, senderUserId: OTHER }),
    ];
    const rows = channelRows(lines, { timeZone: "UTC", now: NOW, ownUserId: ME });
    expect(rows[0]).toEqual({ type: "day", key: "2026-11-22", label: "Today" });
    const flags = rows.slice(1).map((row) => (row.type === "line" ? [row.continued, row.own] : null));
    expect(flags).toEqual([[false, false], [true, false], [false, false], [false, false], [false, false], [false, true], [true, true], [false, false]]);
  });

  it("starts a new run, with a divider, on a new day", () => {
    const rows = channelRows([line({ at: "2026-11-21T23:58:00.000Z" }), line({ at: "2026-11-22T00:01:00.000Z" })], { timeZone: "UTC", now: NOW });
    expect(rows.map((row) => (row.type === "day" ? row.label : row.continued))).toEqual(["Yesterday", false, "Today", false]);
  });

  it("merges pages of lines oldest first, keeping the latest copy of each", () => {
    const a = line({ sequence: 5 });
    const b = line({ sequence: 3 });
    const merged = mergeLines([a, b], [{ ...a, text: "changed" }]);
    expect(merged.map((item) => item.sequence)).toEqual([3, 5]);
    expect(merged[1]!.text).toBe("changed");
  });
});

describe("the scroll rules on a fake pane (Requirement 5)", () => {
  const pane = (scrollTop: number, scrollHeight = 2000, clientHeight = 500) => ({ scrollTop, scrollHeight, clientHeight });
  const before = (more: Partial<Before>): Before => ({
    atNewest: true, scrollTop: 1500, scrollHeight: 2000, clientHeight: 500, firstId: "a", lastId: "c", ...more,
  });

  it("is At_Newest within about one line of the bottom", () => {
    expect(isAtNewest(pane(1500))).toBe(true);
    expect(isAtNewest(pane(1460))).toBe(true);
    expect(isAtNewest(pane(1400))).toBe(false);
  });

  it("opens at the bottom, and follows new lines only while At_Newest", () => {
    expect(afterChange(null, ["a", "b"], pane(0))).toEqual({ kind: "bottom", unseen: 0 });
    expect(afterChange(before({}), ["a", "b", "c", "d"], pane(1500, 2100))).toEqual({ kind: "bottom", unseen: 0 });
    expect(afterChange(before({ atNewest: false }), ["a", "b", "c", "d", "e"], pane(800, 2200))).toEqual({ kind: "stay", unseen: 2 });
    expect(afterChange(before({ atNewest: false }), ["a", "b", "c", "d"], pane(800, 2200), { unseen: 2 })).toEqual({ kind: "stay", unseen: 3 });
  });

  it("goes to the reader's own line wherever they were", () => {
    expect(afterChange(before({ atNewest: false }), ["a", "b", "c", "mine"], pane(300), { sent: true })).toEqual({ kind: "bottom", unseen: 0 });
  });

  it("holds the view still when earlier lines load above", () => {
    expect(heldScrollTop({ scrollTop: 10, scrollHeight: 2000 }, 3600)).toBe(1610);
    expect(afterChange(before({ atNewest: false, scrollTop: 10 }), ["x", "y", "a", "b", "c"], pane(10, 3600))).toEqual({ kind: "to", scrollTop: 1610, unseen: 0 });
  });

  it("counts only the lines after the last one the reader had", () => {
    expect(countAfter(["a", "b", "c"], "a")).toBe(2);
    expect(countAfter(["a", "b", "c"], "c")).toBe(0);
    expect(countAfter(["a", "b"], "gone")).toBe(0);
  });

  it("keeps the reader at the newest line when a picture loading moves the pane", () => {
    expect(atNewestAfterScroll(before({ atNewest: true }), pane(1500, 2300))).toBe(true);
    expect(atNewestAfterScroll(before({ atNewest: true }), pane(1000, 2000))).toBe(false);
    expect(atNewestAfterScroll(before({ atNewest: false }), pane(1500, 2000))).toBe(true);
  });
});

describe("the Channel as a chat (Requirements 2, 3.7, 5)", () => {
  const people = [
    { userId: ME, displayName: "Sam", portraitUrl: null },
    { userId: OTHER, displayName: "Robin", portraitUrl: FACE },
  ];
  const entries = [
    line({ at: at(0), text: "First, a Mate." }),
    line({ at: at(1), kind: "member", speaker: "Robin", mateId: null, senderUserId: OTHER, text: "Robin's line." }),
    line({ at: at(2), kind: "member", speaker: "Sam", mateId: null, senderUserId: ME, text: "", showedPicture: true, pictureUrl: STILL }),
    line({ at: at(3), kind: "director", speaker: "Director", mateId: null, text: "Asked Pebble to look." }),
  ];

  // Replaced by A quiet Channel, Requirements 2.1 and 3.3: the Director note is drawn only with Device activity on.
  it("lists the lines oldest first, with a day divider, over the Composer", () => {
    const html = renderToStaticMarkup(<Channel deviceActivity entries={entries} people={people} ownUserId={ME} timeZone="UTC" now={NOW} composer={<form id="composer" />} />);
    expect(html.indexOf("Today")).toBeLessThan(html.indexOf("First, a Mate."));
    expect(html.indexOf("First, a Mate.")).toBeLessThan(html.indexOf("Robin&#x27;s line."));
    expect(html.indexOf("Robin&#x27;s line.")).toBeLessThan(html.indexOf("Asked Pebble to look."));
    expect(html.indexOf("Asked Pebble to look.")).toBeLessThan(html.indexOf('id="composer"'));
    // New lines are read out by a polite status of their own, not by the whole list, and the pane is a labelled region.
    expect(html).toContain('<p class="visually-hidden" role="status"></p>');
    expect(html).toContain('<ol class="channel">');
    expect(html).toContain('class="wt-channel-pane" tabindex="0" role="region" aria-label="Channel lines"');
  });

  it("draws another member's line with their portrait, name and bubble, and the reader's own on the right with their portrait and no name", () => {
    const html = renderToStaticMarkup(<Channel entries={entries} people={people} ownUserId={ME} timeZone="UTC" now={NOW} />);
    expect(html).toMatch(new RegExp(`<li class="channel-member" data-line="[^"]+"><div class="wt-msg"><span class="wt-avatar"[^>]*><img src="${FACE}" alt="Robin"[^>]*></span><div class="wt-bubble"><p class="channel-meta"><strong>Robin</strong>`, "u"));
    expect(html).toMatch(/<li class="channel-member is-own" data-line="[^"]+"><div class="wt-msg wt-own"><div class="wt-own-body"><div class="wt-bubble">/u);
    expect(html).toMatch(/<\/div><span class="wt-avatar"[^>]*role="img" aria-label="Sam">S<\/span><\/div><\/li>/u);
    expect(html).not.toContain("<strong>Sam</strong>");
  });

  it("captions a member's picture Shown by, and a Mate's What it saw", () => {
    const html = renderToStaticMarkup(<Channel entries={[...entries, line({ showedPicture: true, pictureUrl: STILL })]} people={people} ownUserId={ME} now={NOW} />);
    expect(html).toContain(`<img src="${STILL}" alt="Shown by Sam"`);
    expect(html).toContain('<figcaption class="wt-caption">Shown by Sam</figcaption>');
    expect(html).toContain('<figcaption class="wt-caption">What Pebble saw</figcaption>');
  });

  it("drops the portrait and name on a continued line", () => {
    const html = renderToStaticMarkup(<Channel entries={[line({ at: at(0) }), line({ at: at(2), text: "Again." })]} now={NOW} />);
    expect(html).toMatch(/<li class="channel-mate is-continued" data-line="[^"]+"><div class="wt-msg"><span class="wt-avatar-gap" aria-hidden="true"><\/span><div class="wt-bubble"><p class="channel-meta visually-hidden">/u);
  });

  it("gives a public visitor no Composer and no own lines", () => {
    const html = renderToStaticMarkup(<Channel entries={entries} people={people} now={NOW} />);
    expect(html).not.toContain("is-own");
    expect(html).not.toContain("wt-composer");
    expect(html).toMatch(/aria-label="Sam">S<\/span>/u);
  });

  it("shows the reader's line at once as sending, and a failed one as not sent with Try again", () => {
    const pending = [
      { id: "p1", at: at(5), text: "On its way.", pictureUrl: null, state: "sending" as const },
      { id: "p2", at: at(6), text: "Didn't go.", pictureUrl: null, state: "failed" as const, error: "The World is busy." },
    ];
    const html = renderToStaticMarkup(<Channel entries={entries} people={people} ownUserId={ME} ownName="Sam" pending={pending}
      onRetry={() => undefined} onDiscard={() => undefined} now={NOW} />);
    expect(html.indexOf("On its way.")).toBeGreaterThan(html.indexOf("Asked Pebble to look."));
    expect(html).toContain('<p class="wt-own-meta wt-sending">Sending…</p>');
    expect(html).toMatch(/Not sent: The World is busy\.[\s\S]*>Try again<\/button>/u);
  });

  it("offers Show earlier when there are more lines than one page", () => {
    const many = Array.from({ length: 60 }, (_, i) => line({ at: at(i * 10) }));
    expect(renderToStaticMarkup(<Channel entries={many} loadEarlier={async () => ({ entries: [], more: false })} now={NOW} />)).toContain(">Show earlier</button>");
    expect(renderToStaticMarkup(<Channel entries={entries} loadEarlier={async () => ({ entries: [], more: false })} now={NOW} />)).toContain("The start of the Channel");
  });
});

describe("the Composer (Requirements 1.2, 3, 5.8)", () => {
  it("asks for a name first, and checks it is 1 to 40 characters", () => {
    const html = renderToStaticMarkup(<NameFirst onSave={async () => null} onPortrait={() => undefined} />);
    expect(html).toContain('<label for="speak-text">What should the Mates call you?</label>');
    expect(html).toContain(">Add a portrait</button>");
    expect(html).not.toContain("<textarea");
    expect(nameProblem("  Sam ")).toBeNull();
    expect(nameProblem("   ")).not.toBeNull();
    expect(nameProblem("x".repeat(41))).not.toBeNull();
    expect(nameProblem("x".repeat(40))).toBeNull();
  });

  it("has an attach button, and shows a chosen picture as a thumbnail with a way to remove it", () => {
    const html = renderToStaticMarkup(<Composer onSend={() => undefined} initialPicture={{ blob: new Blob(), url: "blob:picture" }} />);
    expect(html).toContain('aria-label="Show a picture"');
    expect(html).toContain('<input type="file" accept="image/*" hidden=""');
    expect(html).toContain('<img src="blob:picture" alt="The picture you are about to show" width="64" height="64"/>');
    expect(html).toContain('aria-label="Remove the picture"');
    // A picture with no words can be sent.
    expect(html).toMatch(/<button type="submit" class="wt-send" aria-label="Send" data-own-feedback="">/u);
  });

  it("sends words, a picture, or both, but not neither, and Enter sends only with a fine pointer", () => {
    expect(canSend("", false)).toBe(false);
    expect(canSend("  ", true)).toBe(true);
    expect(canSend("hi", false)).toBe(true);
    expect(enterSends({ key: "Enter", shiftKey: false, isComposing: false }, true)).toBe(true);
    expect(enterSends({ key: "Enter", shiftKey: false, isComposing: false }, false)).toBe(false);
  });

  it("is under the Channel for a member who may speak, the name step for one with no name, and absent for an observer", () => {
    const view = {
      worldId: WORLD, worldSlug: "test", theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [],
      smallWorld: { name: "Test", description: "", channel: [], timeline: [], episodes: [], mates: [], devices: [], people: [] },
      world: { id: WORLD, role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, timeZone: "UTC" },
      me: { userId: ME, displayName: "Sam", portraitUrl: null },
    } as unknown as MemberWorldView;
    const render = (member: MemberWorldView) => renderToStaticMarkup(
      <ChannelTab view={member} member={member} environmentId={WORLD} change={async () => true} setView={() => undefined} portraits={new Map()} />);
    expect(render(view)).toContain('<form class="wt-composer">');
    expect(render({ ...view, me: { userId: ME, displayName: null, portraitUrl: null } })).toContain("What should the Mates call you?");
    const observer = render({ ...view, world: { ...view.world, role: "observer", canSpeak: false } });
    expect(observer).not.toContain("wt-composer");
    expect(observer).toContain(">Earlier turns</button>");
  });
});

describe("pictures made small in the browser (Requirement 3.4)", () => {
  const stub = (width: number, height: number, drawn: unknown[], fail = false): PictureTools => ({
    decode: async () => {
      if (fail) throw new Error("no");
      return { width, height, source: {} as CanvasImageSource };
    },
    surface: (w, h) => ({
      draw: (_source, crop, dw, dh) => { drawn.push({ canvas: [w, h], crop, size: [dw, dh] }); },
      toJpeg: async (quality) => new Blob([`q${quality}`], { type: "image/jpeg" }),
    }),
  });

  it("fits the longer side within 1600 pixels as a JPEG, and never makes a picture larger", async () => {
    const drawn: unknown[] = [];
    const jpeg = await shrinkPicture(new Blob(), stub(4032, 3024, drawn));
    expect(jpeg.type).toBe("image/jpeg");
    expect(drawn).toEqual([{ canvas: [1600, 1200], crop: { x: 0, y: 0, width: 4032, height: 3024 }, size: [1600, 1200] }]);
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1000, 3000, 1600)).toEqual({ width: 533, height: 1600 });
  });

  it("says plainly when the browser can't read the picture", async () => {
    await expect(shrinkPicture(new Blob(), stub(0, 0, [], true))).rejects.toThrow(UNREADABLE_PICTURE);
  });

  it("crops a portrait photo to its centre square, at most 1024 pixels", async () => {
    const drawn: unknown[] = [];
    await squarePicture(new Blob(), stub(3000, 2000, drawn));
    expect(drawn).toEqual([{ canvas: [1024, 1024], crop: { x: 500, y: 0, width: 2000, height: 2000 }, size: [1024, 1024] }]);
    expect(centreSquare(600, 900)).toEqual({ x: 0, y: 150, width: 600, height: 600 });
  });
});

describe("the People section (Requirement 1.5 to 1.7)", () => {
  const world = {
    smallWorld: {
      devices: [], mates: [{ id: "m1", name: "Pebble", identitySummary: "", traits: [], bodyDeviceId: null }],
      people: [{ userId: ME, displayName: "Sam", portraitUrl: null }, { userId: OTHER, displayName: "Robin", portraitUrl: FACE }],
    },
  } as unknown as WorldView;

  it("lists the World's people above its Mates, with no controls on a public World", () => {
    const html = renderToStaticMarkup(<CrewList world={world} />);
    expect(html.indexOf(">People</h4>")).toBeLessThan(html.indexOf(">Mates</h4>"));
    expect(html.indexOf("<strong>Robin</strong>")).toBeLessThan(html.indexOf("<strong>Pebble</strong>"));
    expect(html).not.toContain("portrait-pencil");
    expect(html).not.toContain("Change name");
  });

  it("gives the reader their own entry with the pencil on the portrait and Change name", () => {
    const own = <OwnEntry me={{ userId: ME, displayName: "Sam", portraitUrl: null }} onPortrait={() => undefined} onRename={async () => null} />;
    const html = renderToStaticMarkup(<CrewList world={world} ownUserId={ME} ownEntry={own} />);
    expect(html).toMatch(/<li class="wt-own-entry"><button type="button" class="portrait-button"[^>]*aria-label="Add your portrait"/u);
    expect(html).toContain('<span class="portrait-pencil" aria-hidden="true">');
    expect(html).toContain(">Change name</button>");
    expect(html.match(/<strong>Sam<\/strong>/gu)).toHaveLength(1);
  });

  it("turns the name into a field with Save", () => {
    const html = renderToStaticMarkup(<OwnEntry me={{ userId: ME, displayName: "Sam", portraitUrl: null }} onPortrait={() => undefined}
      onRename={async () => null} initialEditing />);
    expect(html).toContain('<input id="own-name" maxLength="40" placeholder="What should the Mates call you?" value="Sam"/>');
    expect(html).toContain(">Save</button>");
  });

  it("paints a portrait from a description, or uses a photo, and can remove it", () => {
    const html = renderToStaticMarkup(<MemberPortraitBlock worldId={WORLD} me={{ userId: ME, displayName: "Sam", portraitUrl: FACE }}
      change={async () => true} upload={async () => true} />);
    expect(html).toContain("Describe yourself for the painter");
    expect(html).toContain(">Use a photo</button>");
    expect(html).toContain(">Remove portrait</button>");
    // Painting needs a description.
    expect(html).toMatch(/<button type="button" class="btn-filled" disabled=""[^>]*>Make a new portrait<\/button>/u);
  });
});

describe("review fixes: sending from Japan, and lines that failed (Requirements 3, 5.8)", () => {
  const enter = { key: "Enter", shiftKey: false, isComposing: false };

  it("never sends with the Enter that confirms an input method's text, as Safari reports it", () => {
    expect(enterSends({ ...enter, keyCode: 13 }, true)).toBe(true);
    // Safari ends the composition first, then sends the Enter with keyCode 229 and isComposing false.
    expect(enterSends({ ...enter, keyCode: 229 }, true)).toBe(false);
    // Or an Enter in the same tick as compositionend.
    expect(enterSends({ ...enter, keyCode: 13, justComposed: true }, true)).toBe(false);
    expect(enterSends({ ...enter, isComposing: true }, true)).toBe(false);
  });

  it("says less in the box on a phone", () => {
    expect(placeholderFor(true)).toBe("Say something…");
    expect(placeholderFor(false)).toBe("Say something. Name a Mate to ask them directly.");
  });

  it("forgets a refused picture's id, so Try again uploads it again, and keeps it for any other failure", () => {
    expect(failedLine("m1", new ApiError("That picture was chosen over an hour ago.", {}, 400)))
      .toEqual({ state: "failed", error: "That picture was chosen over an hour ago.", mediaId: undefined });
    expect(failedLine("m1", new ApiError("The World isn't taking lines right now.", {}, 503)).mediaId).toBe("m1");
    expect(failedLine("m1", new TypeError("Failed to fetch")).mediaId).toBe("m1");
    expect(failedLine(undefined, new ApiError("No.", {}, 400)).mediaId).toBeUndefined();
  });

  it("knows a line that failed is in the Channel after all: the reader's, same words and picture, after it was sent", () => {
    const sent = { clientId: "sending-1", text: "Is that the fox?", hasPicture: false, afterSequence: 10 };
    const mine = (sequence: number, more: Partial<ChannelEntry> = {}) =>
      line({ sequence, kind: "member", speaker: "Sam", mateId: null, senderUserId: ME, text: "Is that the fox?", ...more });
    expect(storedCopy(sent, [mine(11)], ME)?.sequence).toBe(11);
    // The same words said before it was sent, by someone else, or with a picture it didn't have, are other lines.
    expect(storedCopy(sent, [mine(9)], ME)).toBeUndefined();
    expect(storedCopy(sent, [mine(12, { senderUserId: OTHER })], ME)).toBeUndefined();
    expect(storedCopy(sent, [mine(12, { showedPicture: true })], ME)).toBeUndefined();
    expect(storedCopy(sent, [mine(12)], undefined)).toBeUndefined();
  });

  it("knows the reader's own line by the id it was sent with, and never takes another line's", () => {
    const sent = (clientId: string, text = "ok", hasPicture = false) => ({ clientId, text, hasPicture, afterSequence: 10 });
    const mine = (sequence: number, more: Partial<ChannelEntry> = {}) =>
      line({ sequence, kind: "member", speaker: "Sam", mateId: null, senderUserId: ME, text: "ok", ...more });
    // Two lines with the same words: each finds its own, whichever order they are stored in.
    const stored = [mine(11, { clientId: "sending-2" }), mine(12, { clientId: "sending-1" })];
    expect(storedCopy(sent("sending-1"), stored, ME)?.sequence).toBe(12);
    expect(storedCopy(sent("sending-2"), stored, ME)?.sequence).toBe(11);
    // One not stored yet finds nothing, though another line with the same words is there.
    expect(storedCopy(sent("sending-3"), stored, ME)).toBeUndefined();
    // Two picture-only lines: each its own picture.
    const pictures = [mine(11, { text: "", showedPicture: true, pictureUrl: "/a.jpg", clientId: "p1" }),
      mine(12, { text: "", showedPicture: true, pictureUrl: "/b.jpg", clientId: "p2" })];
    expect(storedCopy(sent("p2", "", true), pictures, ME)?.pictureUrl).toBe("/b.jpg");
    expect(storedCopy(sent("p1", "", true), pictures, ME)?.pictureUrl).toBe("/a.jpg");
    // Someone else's line with the same id is not the reader's.
    expect(storedCopy(sent("p1", "", true), [mine(11, { senderUserId: OTHER, clientId: "p1", text: "", showedPicture: true })], ME)).toBeUndefined();
    // A line with no id (from an older server) is matched by its words, but never one already taken.
    const old = [mine(11), mine(12)];
    expect(storedCopy(sent("x"), old, ME, new Set(["l-none"]))?.sequence).toBe(11);
    expect(storedCopy(sent("x"), old, ME, new Set([old[0]!.id]))?.sequence).toBe(12);
    expect(storedCopy(sent("x"), old, ME, new Set(old.map((item) => item.id)))).toBeUndefined();
  });

  it("draws the reader's own lines while the lines before them are read, and no one else's", () => {
    const lines = [line({}), line({ kind: "member", senderUserId: ME }), line({ kind: "member", senderUserId: OTHER })];
    expect(ownLines(lines, ME).map((item) => item.senderUserId)).toEqual([ME]);
    expect(ownLines(lines, undefined)).toEqual([]);
  });
});

describe("review fixes: a long time away, and holding the view (Requirement 5)", () => {
  const run = (from: number, count: number) => Array.from({ length: count }, (_, i) => line({ sequence: from + i }));

  it("sees a hole when a full snapshot starts after the newest line kept, and none when they meet", () => {
    const kept = run(100, 60);
    expect(gapBefore(kept, run(130, 60), 60)).toBeNull();
    expect(gapBefore(kept, run(160, 60), 60)).toBe(160);
    expect(gapBefore(kept, run(300, 60), 60)).toBe(300);
    // A snapshot shorter than a page is the whole Channel.
    expect(gapBefore(kept, run(300, 20), 60)).toBeNull();
    expect(gapBefore([], run(300, 60), 60)).toBeNull();
  });

  it("stops reading earlier pages once one reaches the lines kept", () => {
    const kept = run(100, 60);
    expect(reachesKept(run(200, 60), kept)).toBe(false);
    expect(reachesKept(run(140, 60), kept)).toBe(true);
    expect(newestSequence(kept)).toBe(159);
  });

  it("puts the line the reader was looking at back where it was", () => {
    // It was 40px below the pane's top; a picture above it arrived and pushed it to 280px.
    expect(anchoredScrollTop(1000, { id: "l5", offset: 40 }, 280)).toBe(1240);
    expect(anchoredScrollTop(1000, { id: "l5", offset: 40 }, 40)).toBe(1000);
  });

  it("reads out a new line, or how many came and the newest", () => {
    expect(announceLines([line({ speaker: "Quill", text: "Logged." })])).toBe("Quill: Logged.");
    expect(announceLines([line({}), line({ speaker: "Pebble", text: "" })])).toBe("2 new lines. The newest, Pebble: showed a picture.");
  });

  it("draws each line with its id, so the view can be held on it, and keeps a picture's box while it loads", () => {
    const member = `/api/worlds/${WORLD}/stills/7a000000-0000-4000-8000-0000000000bb.jpg`;
    const html = renderToStaticMarkup(<Channel entries={[line({ id: "held", showedPicture: true, pictureUrl: member })]} now={NOW} />);
    expect(html).toContain('data-line="held"');
    expect(html).toContain('<span class="channel-picture is-loading" aria-hidden="true"></span>');
  });
});

describe("review fixes: names, portraits and the World's time (Requirements 1, 2)", () => {
  it("asks a member with no name for one inside the portrait dialog, before the portrait", () => {
    const props = { worldId: WORLD, change: async () => true, upload: async () => true, onRename: async () => null, open: true, onClose: () => undefined };
    const unnamed = renderToStaticMarkup(<MemberPortraitDialog {...props} me={{ userId: ME, displayName: null, portraitUrl: null }} />);
    expect(unnamed).toContain("First, what should the Mates call you?");
    expect(unnamed).not.toContain("Describe yourself for the painter");
    const named = renderToStaticMarkup(<MemberPortraitDialog {...props} me={{ userId: ME, displayName: "Sam", portraitUrl: null }} />);
    expect(named).toContain("Describe yourself for the painter");
  });

  it("splits a public World's days in the World's own time zone, from the view's top level", () => {
    // 23:30 UTC on 21 November 2025 is the 22nd in Tokyo and still the 21st in London.
    const view = {
      worldId: WORLD, worldSlug: "test", theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [], timeZone: "Asia/Tokyo",
      smallWorld: { name: "Test", description: "", timeline: [], episodes: [], mates: [], devices: [], people: [],
        channel: [line({ at: "2025-11-21T23:30:00.000Z" })] },
    } as unknown as WorldView;
    const render = (shown: WorldView) => renderToStaticMarkup(
      <ChannelTab view={shown} environmentId={WORLD} change={async () => true} setView={() => undefined} portraits={new Map()} />);
    expect(render(view)).toMatch(/class="channel-day"><span>[^<]*22[^<]*<\/span>/u);
    expect(render({ ...view, timeZone: "Europe/London" })).toMatch(/class="channel-day"><span>[^<]*21[^<]*<\/span>/u);
  });
});

describe("a Mate's words said aloud (A Mate knows its Body, Requirement 4.4)", () => {
  it("draws them as that Mate's line, marked said aloud, and a plain line without the mark", () => {
    const aloud = line({ text: "Yes, I'm awake.", saidAloud: true });
    const plain = line({ at: "2026-11-22T10:20:00.000Z", text: "Only in the channel." });
    const html = renderToStaticMarkup(<Channel entries={[aloud, plain]} people={[]} timeZone="UTC" now={NOW} />);
    expect(html).toContain('<strong>Pebble</strong><span class="wt-aloud"> · said aloud</span>');
    expect(html).toContain('<p class="channel-text wt-said-aloud">Yes, I&#x27;m awake.</p>');
    expect(html).toContain('<p class="channel-text">Only in the channel.</p>');
    expect(html.match(/said aloud/gu)).toHaveLength(1);
    expect(announceLines([aloud])).toBe("Pebble, aloud: Yes, I'm awake.");
  });
});
