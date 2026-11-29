import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AdvancedFold, useTriggerSettings, WhenItTellsTheWorld, type TriggerState } from "./DevicePage.js";
import type { DeviceTriggerView } from "./Platform.js";
import { apiRequest } from "./session.js";

// As in the device page's tests: components are called outside React, so a state hook gives its first value and never
// changes. Rendering to markup only reads the first value too.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const useContext = actual.useContext as (context: unknown) => unknown;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => [typeof initial === "function" ? (initial as () => T)() : initial, () => undefined],
    useContext: (context: { _currentValue: unknown }) => {
      try { return useContext(context); } catch { return context._currentValue; }
    },
  };
});
vi.mock("./session.js", () => ({ apiRequest: vi.fn() }));

const STATE = "tuya.reading.alarm-state";
const PERCENT = "tuya.reading.battery-percentage";
const ROOM = "sensor.temperature";
const NOTE = "maker.reading.mode";
const POWER = "tapo.reading.power";
const KNOCK = "i2c.event.knocked";

const alarmState = (yours: DeviceTriggerView["yours"] = null): DeviceTriggerView => ({
  capability: STATE, label: "What the alarm reported: alarm or normal.", kind: "value", watches: yours?.values ? `When it is ${yours.values.join(" or ")}` : "When it is alarm",
  default: { values: ["alarm"] }, yours, options: ["alarm", "normal"], enabled: yours?.enabled !== false,
});
const percent = (yours: DeviceTriggerView["yours"] = null): DeviceTriggerView => ({
  capability: PERCENT, label: "The battery charge the alarm reported, in percent.", kind: "threshold",
  watches: `Below ${yours?.below ?? 20}`, default: { below: 20 }, yours, enabled: yours?.enabled !== false,
});
const room: DeviceTriggerView = {
  capability: ROOM, label: "Temperature", kind: "threshold", watches: "Below 2 or above 30", default: { below: 2, above: 30 }, yours: null, enabled: true,
};
const mode: DeviceTriggerView = {
  capability: NOTE, label: "The mode it reported", kind: "value", watches: "When it is away", default: { values: ["away"] }, yours: null, enabled: true,
};
const power: DeviceTriggerView = {
  capability: POWER, label: "Whether it is on.", kind: "value", watches: "When it changes", default: { values: [] }, yours: null, enabled: true,
};
const knock: DeviceTriggerView = {
  capability: KNOCK, label: "Knocked", kind: "event", watches: "Every time", default: {}, yours: null, enabled: true,
};

const state = (patch: Partial<TriggerState> = {}): TriggerState & { save: ReturnType<typeof vi.fn> } =>
  ({ save: vi.fn(), saving: null, errors: {}, ...patch }) as TriggerState & { save: ReturnType<typeof vi.fn> };
const part = (triggers: readonly DeviceTriggerView[], options: Readonly<{ owner?: boolean; changing?: boolean; state?: TriggerState }> = {}) =>
  WhenItTellsTheWorld({ alias: "Hall alarm", triggers, owner: options.owner ?? true, state: options.state ?? state(),
    ...(options.changing === undefined ? {} : { changing: options.changing }) });
const html = (...args: Parameters<typeof part>) => renderToStaticMarkup(<>{part(...args)}</>);

/** Visits each element of a tree, calling function components as React would. */
function walk(node: ReactNode, visit: (element: ReactElement<Record<string, unknown>>) => void): void {
  if (Array.isArray(node)) { node.forEach((child) => walk(child as ReactNode, visit)); return; }
  if (!isValidElement(node)) return;
  const element = node as ReactElement<Record<string, unknown>>;
  visit(element);
  if (typeof element.type === "function") walk((element.type as (props: unknown) => ReactNode)(element.props), visit);
  else walk(element.props.children as ReactNode, visit);
}
/** Submits the row form for one trigger, by its accessible name. */
function submit(node: ReactNode, name: string) {
  let done = false;
  walk(node, (element) => {
    if (element.type === "form" && String(element.props["aria-label"]).endsWith(name)) {
      (element.props.onSubmit as (event: { preventDefault: () => void }) => void)({ preventDefault: () => undefined });
      done = true;
    }
  });
  expect(done).toBe(true);
}
const buttons = (node: ReactNode, text: string) => {
  const found: Array<Record<string, unknown>> = [];
  walk(node, (element) => { if (element.type === "button" && element.props.children === text) found.push(element.props); });
  return found;
};

describe("When it tells the World, in Advanced (Requirement 4.1)", () => {
  const fold = (triggers?: readonly DeviceTriggerView[]) => renderToStaticMarkup(AdvancedFold({
    device: { id: "d", alias: "Hall alarm", capabilities: [], ...(triggers === undefined ? {} : { triggers }) } as never,
    owner: true, triggerState: state(),
    returnState: { view: null, save: () => undefined, saving: false, error: undefined },
    movementState: { view: null, saveLimits: () => undefined, saving: false, error: undefined },
  }));

  it("shows nothing for a device with no triggers, or from an older server", () => {
    expect(fold([])).not.toContain("<h4>When it tells the World</h4>");
    expect(fold()).not.toContain("<h4>When it tells the World</h4>");
    expect(html([])).toBe("");
  });

  it("sits in Advanced, whose hint mentions it", () => {
    const markup = fold([alarmState()]);
    expect(markup).toContain("<h4>When it tells the World</h4>");
    expect(markup).toContain("Safety limits, when it tells the World, technical names");
  });
});

describe("the defaults line and Change (Requirement 4.2)", () => {
  it("says it uses the registry's settings, lists each trigger with what it watches and On or Off, and offers Change", () => {
    const markup = html([alarmState(), percent(), knock]);
    expect(markup).toContain("Uses the registry&#x27;s settings");
    expect(markup).toContain("What the alarm reported: alarm or normal</span><span class=\"muted\">When it is alarm</span><span>On</span>");
    expect(markup).toContain("Below 20");
    expect(markup).toContain("Every time");
    expect(markup).toContain(">Change</button>");
    expect(markup).not.toContain("<input");
  });

  it("opens one row per trigger once Change is pressed", () => {
    const markup = html([alarmState(), percent()], { changing: true });
    expect(markup).not.toContain("Uses the registry&#x27;s settings");
    expect(markup.match(/<form/gu)).toHaveLength(2);
  });

  it("shows the rows at once when the owner has changed any trigger", () => {
    const markup = html([alarmState(), percent({ below: 10 })]);
    expect(markup).not.toContain("Uses the registry&#x27;s settings");
    expect(markup).not.toContain(">Change</button>");
    expect(markup).toContain("Below 10");
  });
});

describe("each row kind (Requirements 4.3, 4.4)", () => {
  const markup = html([room, percent(), alarmState(), mode, power, knock], { changing: true });
  const row = (name: string) => markup.split("<li class=\"trigger-row\">").find((item) => item.includes(name)) ?? "";

  it("gives every row an On/Off switch, Save and Back to default, which is unavailable while it is the default", () => {
    expect(markup.match(/class="small-button control-switch"/gu)).toHaveLength(6);
    expect(markup.match(/>Save<\/button>/gu)).toHaveLength(6);
    expect(markup.match(/<button type="button" class="link-button" disabled="">Back to default<\/button>/gu)).toHaveLength(6);
  });

  it("gives a threshold a number field for each limit, saying what an empty one does, with the default as its placeholder", () => {
    expect(row("Temperature").match(/<input type="number"/gu)).toHaveLength(2);
    expect(row("Temperature")).toContain("Empty uses the default (2)");
    expect(row("Temperature")).toContain("Empty uses the default (30)");
    expect(row("Temperature")).toContain('aria-label="Above, for Temperature" placeholder="30" value="30"');
    expect(row("The battery charge")).toContain("Empty uses the default (20)");
    expect(row("The battery charge")).toContain("Empty means no limit");
    expect(row("The battery charge")).toContain('aria-label="Below, for The battery charge the alarm reported, in percent" placeholder="20" value="20"');
    expect(row("The battery charge")).toMatch(/aria-label="Above, for The battery charge the alarm reported, in percent" value=""\/>/u);
  });

  it("keeps the registry's limit when its field is left empty", () => {
    const owner = state();
    // The draft starts from the setting, so an empty stored limit stands in for a field the owner cleared.
    submit(part([{ ...room, yours: { above: "" as unknown as number } }], { state: owner }), "Temperature");
    expect(owner.save).toHaveBeenCalledWith(ROOM, {});
  });

  it("gives a value trigger checkboxes from the registry's options, the watched ones ticked, or a short text list without them", () => {
    expect(row("What the alarm reported").match(/<input type="checkbox"/gu)).toHaveLength(2);
    expect(row("What the alarm reported")).toMatch(/<input type="checkbox" checked=""\/> alarm/u);
    expect(row("What the alarm reported")).toMatch(/<input type="checkbox"\/> normal/u);
    expect(row("What the alarm reported")).toContain("Default alarm");
    expect(row("The mode it reported")).toContain('<input type="text" aria-label="Values to watch for, for The mode it reported" value="away"');
  });

  it("gives an any-change trigger and an event only the switch", () => {
    expect(row("Whether it is on")).not.toContain("<input");
    expect(row("Knocked")).not.toContain("<input");
    expect(row("Whether it is on")).toContain("When it changes");
  });
});

describe("saving (Requirements 4.4 to 4.6)", () => {
  it("sends only what differs from the registry's default", () => {
    const owner = state();
    submit(part([percent({ below: 10 }), alarmState({ values: ["alarm", "normal"] })], { state: owner }), "in percent");
    submit(part([percent({ below: 10 }), alarmState({ values: ["alarm", "normal"] })], { state: owner }), "alarm or normal");
    submit(part([alarmState({ enabled: false })], { state: owner }), "alarm or normal");
    submit(part([room], { changing: true, state: owner }), "Temperature");
    submit(part([power], { changing: true, state: owner }), "Whether it is on");
    expect(owner.save.mock.calls).toEqual([
      [PERCENT, { below: 10 }],
      [STATE, { values: ["alarm", "normal"] }],
      [STATE, { enabled: false }],
      [ROOM, {}],
      [POWER, {}],
    ]);
  });

  it("puts a trigger back to the registry's default", () => {
    const owner = state();
    const [back] = buttons(part([percent({ below: 10 })], { state: owner }), "Back to default");
    expect(back!.disabled).toBe(false);
    (back!.onClick as () => void)();
    expect(owner.save).toHaveBeenCalledWith(PERCENT, {});
  });

  it("shows a refused save's message under its own row, and keeps the row (and what was typed in it)", () => {
    const message = "The lower limit (30) must be under the upper one (2).";
    const triggers = [room, percent({ below: 10 })];
    const markup = html(triggers, { state: state({ errors: { [ROOM]: message } }) });
    const rows = markup.split("<li class=\"trigger-row\">");
    expect(rows.find((item) => item.includes("Temperature"))).toContain(`<p class="form-error" role="alert">${message}</p>`);
    expect(rows.find((item) => item.includes("The battery charge"))).not.toContain("form-error");
    // A row starts again only when its saved setting changes, so a refusal leaves the owner's draft where it was.
    const keys = (errors: Record<string, string>) => {
      const found: string[] = [];
      walk(part(triggers, { state: state({ errors }) }), (element) => { if (element.key !== null && String(element.key).startsWith(ROOM)) found.push(String(element.key)); });
      return found;
    };
    expect(keys({ [ROOM]: message })).toEqual(keys({}));
  });

  it("refuses a limit that is not a number on the page, without saving", () => {
    const owner = state();
    // The draft starts from the setting, so a stored limit that is not a number stands in for one the owner typed.
    submit(part([percent({ below: "ten" as unknown as number })], { state: owner }), "in percent");
    expect(owner.save).not.toHaveBeenCalled();
  });

  it("marks the row that is saving and makes its buttons unavailable", () => {
    const markup = html([percent({ below: 10 })], { state: state({ saving: PERCENT }) });
    expect(markup).toContain("Saving…");
    expect(markup).toContain('<button type="submit" class="small-button" disabled="">');
  });
});

describe("a member who is not the owner (Requirement 4.7)", () => {
  it("sees the lines and no Change button", () => {
    const markup = html([alarmState(), percent()], { owner: false });
    expect(markup).toContain("Uses the registry&#x27;s settings");
    expect(markup).toContain("When it is alarm");
    expect(markup).not.toContain("<button");
  });

  it("sees the owner's changes with no field, switch or button", () => {
    const markup = html([alarmState(), percent({ below: 10, enabled: false })], { owner: false });
    expect(markup).toContain("Below 10");
    expect(markup).toContain("<span>Off</span>");
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("<input type=\"number\"");
  });
});

describe("the save hook", () => {
  it("puts the setting to the trigger's route and shows the World view it answers with", async () => {
    const answer = { smallWorld: { devices: [] } };
    vi.mocked(apiRequest).mockResolvedValueOnce(answer);
    const onView = vi.fn();
    useTriggerSettings("w1", "d1", onView).save(STATE, { values: ["alarm"] });
    await vi.waitFor(() => expect(onView).toHaveBeenCalledWith(answer));
    expect(apiRequest).toHaveBeenCalledWith("/api/worlds/w1/devices/d1/triggers/tuya.reading.alarm-state", { method: "PUT", body: { values: ["alarm"] } });
  });

  it("shows no new view when the save is refused", async () => {
    vi.mocked(apiRequest).mockRejectedValueOnce(new Error("Choose at least one value to watch for."));
    const onView = vi.fn();
    useTriggerSettings("w1", "d1", onView).save(STATE, { values: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onView).not.toHaveBeenCalled();
  });
});
