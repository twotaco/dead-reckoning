import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SpendAlarmNotice, type MemberWorldView, type SpendAlarm } from "./MakerPages.js";

const alarm: SpendAlarm = {
  day: "2026-11-17", limitTokens: 50_000, usedTokens: 61_250,
  byActor: [{ actorKind: "mate", mateId: "m1", name: "Moulder", tokens: 40_000 }, { actorKind: "director", mateId: null, name: "Director", tokens: 21_250 }],
};
const world = (patch: Partial<MemberWorldView["world"]> = {}): MemberWorldView["world"] => ({
  id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, timeZone: "UTC", ...patch,
});

describe("the daily spend warning", () => {
  it("shows an owner the tokens used, the limit, and who used them, and says nothing was stopped", () => {
    const html = renderToStaticMarkup(<SpendAlarmNotice world={world({ spendAlarm: alarm })} />);
    expect(html).toContain("61,250 tokens");
    expect(html).toContain("50,000");
    expect(html).toContain("Moulder: 40,000");
    expect(html).toContain("Director: 21,250");
    expect(html).toContain("Nothing was stopped");
    expect(html).toContain('role="alert"');
  });

  it("shows nothing to a member who may not edit the setup, even if the alarm reached the page", () => {
    expect(renderToStaticMarkup(<SpendAlarmNotice world={world({ role: "operator", canEdit: false, spendAlarm: alarm })} />)).toBe("");
    expect(renderToStaticMarkup(<SpendAlarmNotice world={world({ role: "observer", canEdit: false, spendAlarm: alarm })} />)).toBe("");
  });

  it("shows nothing when there is no alarm", () => {
    expect(renderToStaticMarkup(<SpendAlarmNotice world={world()} />)).toBe("");
  });
});
