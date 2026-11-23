import { describe, expect, it } from "vitest";

import { DONE_MS, MIN_BUSY_MS, PRESS_WINDOW_MS, PressFeedback, type Pressable } from "./press-feedback.js";

/** A button with only the attributes the tracker touches, and a clock that runs when told. */
function setup() {
  let time = 1_000;
  const timers: { at: number; run: () => void }[] = [];
  const tracker = new PressFeedback({ now: () => time, later: (run, ms) => { timers.push({ at: time + ms, run }); } });
  const advance = (ms: number) => {
    time += ms;
    for (;;) {
      const due = timers.filter((timer) => timer.at <= time).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) return;
      timers.splice(timers.indexOf(due), 1);
      due.run();
    }
  };
  return { tracker, advance };
}

function button(own = false): Pressable & { attributes: Map<string, string> } {
  const attributes = new Map<string, string>(own ? [["data-own-feedback", ""]] : []);
  return {
    attributes,
    isConnected: true,
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name, value) => { attributes.set(name, value); },
    removeAttribute: (name) => { attributes.delete(name); },
  };
}

describe("feedback on a button that saves", () => {
  it("spins while the save runs, for at least a moment, then shows a tick that goes away", () => {
    const { tracker, advance } = setup();
    const save = button();
    tracker.press(save);
    advance(50);
    const ended = tracker.begin("PUT");
    expect(save.attributes.has("data-pending")).toBe(true);
    expect(save.attributes.get("aria-busy")).toBe("true");
    expect(tracker.isBusy(save)).toBe(true);
    advance(100);
    ended?.(true);
    // A quick save still shows the spinner for MIN_BUSY_MS, so it doesn't just flicker.
    expect(save.attributes.has("data-pending")).toBe(true);
    advance(MIN_BUSY_MS);
    expect(save.attributes.has("data-pending")).toBe(false);
    expect(save.attributes.has("aria-busy")).toBe(false);
    expect(save.attributes.has("data-done")).toBe(true);
    expect(tracker.isBusy(save)).toBe(false);
    advance(DONE_MS);
    expect(save.attributes.has("data-done")).toBe(false);
  });

  it("stays busy until every request from one press has ended", () => {
    const { tracker, advance } = setup();
    const save = button();
    tracker.press(save);
    const upload = tracker.begin("POST");
    const keep = tracker.begin("PUT");
    upload?.(true);
    advance(MIN_BUSY_MS + 10);
    expect(save.attributes.has("data-pending")).toBe(true);
    keep?.(true);
    advance(MIN_BUSY_MS);
    expect(save.attributes.has("data-done")).toBe(true);
  });

  it("shows no tick when the save failed", () => {
    const { tracker, advance } = setup();
    const save = button();
    tracker.press(save);
    tracker.begin("DELETE")?.(false);
    advance(MIN_BUSY_MS);
    expect(save.attributes.has("data-pending")).toBe(false);
    expect(save.attributes.has("data-done")).toBe(false);
  });

  it("leaves reads, late requests and buttons with their own progress alone", () => {
    const { tracker, advance } = setup();
    const save = button();
    tracker.press(save);
    expect(tracker.begin("GET")).toBeNull();
    advance(PRESS_WINDOW_MS + 1);
    expect(tracker.begin("POST")).toBeNull();
    expect(save.attributes.size).toBe(0);
    const own = button(true);
    tracker.press(own);
    expect(tracker.begin("POST")).toBeNull();
    expect(own.attributes.has("data-pending")).toBe(false);
  });

  it("ignores a request with no press before it", () => {
    const { tracker } = setup();
    expect(tracker.begin("POST")).toBeNull();
  });
});
