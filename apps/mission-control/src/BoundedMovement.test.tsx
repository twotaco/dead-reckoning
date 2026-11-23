import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BoundedMovementPanel, DeviceSafetyPanels, executionLines, type MovementCapabilityView } from "./BoundedMovement.js";
import { formatWhen } from "./Platform.js";
import { clockTime, type ReturnPolicyView } from "./ReturnSafety.js";

const NOW = new Date("2026-11-15T10:00:30.000Z");

const setting = (name: string, unit: string, safeMinimum: number, modelDefault: number, modelCeiling: number,
  activeValue = modelDefault, source: "owner" | "default" = "default", pendingValue: number | null = null) =>
  ({ name, unit, safeMinimum, modelDefault, modelCeiling, activeValue, source, ownerAdjustable: true, pendingValue });

const settings: MovementCapabilityView["settings"] = [
  setting("forwardDistance", "mm", 50, 500, 1000, 1000, "owner"),
  setting("reverseDistance", "mm", 50, 200, 300),
  setting("turnHeadingChange", "degrees", 5, 180, 180),
  setting("speed", "mm/s", 50, 150, 150, 50, "owner"),
  setting("stepCount", "steps", 1, 5, 6),
  setting("aggregateDistance", "mm", 50, 2000, 2000),
  setting("plannedMovementTime", "seconds", 1, 30, 30),
];

const view = (patch: Partial<MovementCapabilityView> = {}): MovementCapabilityView => ({
  providerId: "p1", supported: true, registryRevision: "roomba-960-bm-v1", enabled: true, pending: false,
  exposedToMate: true, readiness: "available", readinessFailures: [], driverRevision: "roomba-960-oi-1",
  validationKey: "a".repeat(64), validationResult: "passed", settings, execution: null, requestedAt: null,
  appliedAt: "2026-11-15T09:00:00.000Z", reportedAt: "2026-11-15T10:00:00.000Z", ...patch,
});

const render = (v: MovementCapabilityView, owner = true, error?: string) =>
  renderToStaticMarkup(<BoundedMovementPanel alias="Moulder" view={v} owner={owner} now={NOW} {...(error ? { error } : {})} />);

describe("the Bounded movement section", () => {
  it("shows every range, default, value in force, unit and source, with inclusive endpoints on the inputs", () => {
    const html = render(view());
    for (const text of ["Bounded movement", "Forward distance", "50 to 1000 mm (default 500)", "Forward distance: 1000 mm",
      "Reverse distance", "50 to 300 mm (default 200)", "Turn heading change", "5 to 180 degrees (default 180)",
      "Speed", "50 to 150 mm/s (default 150)", "Speed: 50 mm/s", "Step count", "1 to 6 steps (default 5)",
      "Aggregate distance", "50 to 2000 mm (default 2000)", "Planned movement time", "1 to 30 seconds (default 30)",
      "Turned on", "Ready: its Mate can propose short moves for you to approve.", "Movement check on this device: passed",
      `Reported ${formatWhen("2026-11-15T10:00:00.000Z", NOW)}.`]) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('min="50"');
    expect(html).toContain('max="1000"');
    expect(html).toContain('max="6"');
    expect(html).toContain('type="checkbox" checked=""');
  });

  it("shows off, pending, validation-required and unavailable states in words", () => {
    expect(render(view({ enabled: false, exposedToMate: false }))).toContain("Turned off");
    const pending = render(view({ pending: true, settings: settings.map((s) => s.name === "speed" ? { ...s, pendingValue: 100 } : s) }));
    expect(pending).toContain("waiting for its board to apply your latest choice");
    expect(pending).toContain("Waiting for the device: 50 now");
    expect(render(view({ readiness: "validation_required", validationResult: null, exposedToMate: false })))
      .toContain("Needs a supervised movement check on this device before its Mate can use it.");
    const unavailable = render(view({ readiness: "unavailable", readinessFailures: ["Safe Return Home doesn't govern this Body yet"] }));
    expect(unavailable).toContain("Not available.");
    expect(unavailable).toContain("Why: Safe Return Home doesn&#x27;t govern this Body yet.");
    expect(render(view({ readiness: "not_reported", reportedAt: null }))).toContain("hasn&#x27;t reported bounded movement yet");
  });

  it("describes a movement step by step without claiming it got home", () => {
    const moving = executionLines({ actionId: "a", state: "moving", activeStep: 2, stopState: null, terminalReason: null, returnState: "moving" });
    expect(moving).toEqual(["Last movement: moving, at step 2.", "Return: still out."]);
    const stopping = executionLines({ state: "stopping", activeStep: 3, stopState: "stopped" });
    expect(stopping).toContain("Stop: the wheels were stopped.");
    const ended = executionLines({ state: "ended", activeStep: 3, stopState: "stopped", terminalReason: "complete",
      returnState: "return_in_progress" });
    expect(ended).toContain("It ended because every step was stopped, measured and saved.");
    expect(ended).toContain("Return: Safe Return Home is taking it home; that isn't confirmed yet.");
    expect(ended.join(" ")).not.toMatch(/returned|is home|arrived|success/iu);
    expect(executionLines({ state: "ended", terminalReason: "guard_stop", stopState: "failed", returnState: "alerted" }))
      .toEqual(["Last movement: ended.", "Stop: the stop command failed.", "It ended because a sensor check stopped it.",
        "Return: Safe Return Home raised a missed-return alert."]);
    expect(executionLines({ returnState: "returned" })).toContain("Return: its board confirmed it's on the dock.");
    expect(executionLines(null)).toEqual([]);
    // Dated when the board says when, so an old ending isn't read as news.
    const now = new Date("2026-11-23T14:00:00Z");
    const dated = executionLines({ state: "ended", stopState: "failed", at: "2026-11-16T03:18:17Z" }, now);
    expect(dated[0]).toMatch(/^Last movement \(.+\): ended\.$/u);
    expect(dated[0]).not.toBe("Last movement: ended.");
    expect(executionLines("nonsense")).toEqual([]);
  });

  it("shows a refused change's complete details as an alert", () => {
    const message = "speed: value 400 is outside permitted range [50, 150]. Allowed 50 to 150 mm/s, default 150, now 50.";
    const html = render(view(), true, message);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Allowed 50 to 150 mm/s, default 150, now 50.");
  });

  it("shows a member the limits and state but no switch, inputs or save", () => {
    const html = render(view(), false);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Save movement settings");
    expect(html).toContain("Forward distance: 1000 mm");
    expect(html).toContain("Ready: its Mate can propose short moves for you to approve.");
  });

  it("keeps private board details out of the view", () => {
    const html = render(view({ execution: { state: "ended", activeStep: 1, terminalReason: "complete" } }));
    for (const text of ["/home/", ".json", "token", "ttyACM", "encoder", "ticks", "conditions"]) {
      expect(html).not.toContain(text);
    }
  });

  it("shows nothing for a device model without bounded movement", () => {
    expect(render(view({ supported: false, settings: [] }))).toBe("");
  });
});

describe("a device card's safety sections", () => {
  const alert = {
    alertId: "return-alert:s1", reason: "return_deadline_reached", absoluteReturnDeadline: "2026-11-15T10:05:00.000Z",
    homeStatus: "unconfirmed", localSignalStatus: "played", cloudDeliveryStatus: "acknowledged" as const,
  };
  const returnView: ReturnPolicyView = {
    providerId: "p1", supported: true, pending: false,
    settings: [{ name: "returnDeadline", unit: "seconds", safeMinimum: 120, modelDefault: 300, modelCeiling: 300,
      activeValue: 300, requestedValue: null, pendingValue: null }],
    status: { policyState: "ready", policyFailure: null, validation: { state: "passed", checkedAt: null, limitations: [] },
      movement: null, alert, reportedAt: "2026-11-15T10:00:00.000Z" },
    requestedAt: null, reportedAt: "2026-11-15T10:00:00.000Z",
  };

  it("puts Safe Return Home's missed-return alert before the bounded movement controls, in words", () => {
    const html = renderToStaticMarkup(<DeviceSafetyPanels alias="Moulder" returnView={returnView} movementView={view()} owner now={NOW} />);
    const alertAt = html.indexOf('role="alert"');
    expect(alertAt).toBeGreaterThan(-1);
    expect(alertAt).toBeLessThan(html.indexOf("Bounded movement"));
    expect(alertAt).toBeLessThan(html.indexOf("Save movement settings"));
    const alertText = html.slice(alertAt, html.indexOf("</div>", alertAt));
    for (const label of ["Missed return: Moulder.", "it wasn&#x27;t home by its deadline", `Deadline: ${clockTime(alert.absoluteReturnDeadline)}`,
      "Home: not confirmed"]) {
      expect(alertText, label).toContain(label);
    }
  });
});

describe("the movement loop in the Bounded movement section", () => {
  const loop = (patch: Partial<NonNullable<MovementCapabilityView["loop"]>> = {}): NonNullable<MovementCapabilityView["loop"]> => ({
    mate: "Moulder", open: true, used: 3, budget: 10, bodyState: "waiting_away", endedBecause: null, endedAt: null,
    latestLook: { summary: "Moved back 487 mm and turned 46.5 degrees.", at: "2026-11-15T10:00:00.000Z", pictureUrl: "/api/worlds/w1/stills/m1.jpg" },
    ...patch,
  });

  it("shows an open loop: who is searching, moves used and left, where its Body is, and the latest look", () => {
    const html = render(view({ loop: loop() }));
    for (const text of ["Moulder is searching: 3 of 10 moves used, 7 left.", "waiting away from Home for the next move",
      "Latest look,", "Moved back 487 mm and turned 46.5 degrees."]) {
      expect(html, text).toContain(text);
    }
  });

  it("says why an ended loop ended, for a Mate that ended it and for a member who stopped it", () => {
    for (const [why, expected] of [["its Mate ended the loop", "ended because its Mate ended the loop"], ["a member stopped it", "ended because a member stopped it"]] as const) {
      const html = render(view({ loop: loop({ open: false, used: 4, endedBecause: why, endedAt: "2026-11-15T10:00:10.000Z", bodyState: "home" }) }));
      expect(html).toContain("Moulder&#x27;s last search made 4 of 10 moves");
      expect(html).toContain(expected);
      expect(html).not.toContain("is searching");
    }
  });

  it("shows no loop line for a Body that never had one", () => {
    expect(render(view({ loop: null }))).not.toContain("searching");
    expect(render(view())).not.toContain("last search");
  });
});
