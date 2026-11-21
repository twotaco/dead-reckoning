import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { formatWhen } from "./Platform.js";
import { clockTime, ReturnSafetyPanel, settingLabel, type ReturnPolicyView } from "./ReturnSafety.js";

const NOW = new Date("2026-11-15T10:00:30.000Z");

const settings: ReturnPolicyView["settings"] = [
  { name: "batteryFloor", unit: "percent", safeMinimum: 20, modelDefault: 30, modelCeiling: 80, activeValue: 30, requestedValue: null, pendingValue: null },
  { name: "idleTimeout", unit: "seconds", safeMinimum: 10, modelDefault: 60, modelCeiling: 120, activeValue: 90, requestedValue: 90, pendingValue: null },
  { name: "returnDeadline", unit: "seconds", safeMinimum: 120, modelDefault: 300, modelCeiling: 300, activeValue: 300, requestedValue: null, pendingValue: null },
];

const status = (patch: Partial<NonNullable<ReturnPolicyView["status"]>> = {}): NonNullable<ReturnPolicyView["status"]> => ({
  policyState: "ready", policyFailure: null,
  validation: { state: "passed", checkedAt: "2026-11-15T09:00:00.000Z", limitations: [] },
  movement: null, alert: null, reportedAt: "2026-11-15T10:00:00.000Z", ...patch,
});

const view = (patch: Partial<ReturnPolicyView> = {}): ReturnPolicyView => ({
  providerId: "p1", supported: true, pending: false, settings, status: status(), requestedAt: null, reportedAt: "2026-11-15T10:00:00.000Z",
  ...patch,
});

const render = (v: ReturnPolicyView, owner = true) =>
  renderToStaticMarkup(<ReturnSafetyPanel alias="Moulder's Roomba" view={v} owner={owner} now={NOW} />);

describe("the Return safety section", () => {
  it("shows every range, default, value in force, unit, and the report time", () => {
    const html = render(view());
    for (const text of ["Return safety", "Battery floor", "20 to 80 percent (default 30)",
      "Idle timeout", "10 to 120 seconds (default 60)", "Idle timeout: 90 seconds", "Return deadline", "120 to 300 seconds (default 300)",
      `Reported ${formatWhen("2026-11-15T10:00:00.000Z", NOW)}.`, "Return policy: ready", "Checked on this device: passed", "Not moving."]) {
      expect(html, text).toContain(text);
    }
    expect(html).toContain('min="10"');
    expect(html).toContain('max="120"');
  });

  it("says when the board hasn't reported, and never invents a value", () => {
    const html = render(view({ status: null, settings: settings.map((s) => ({ ...s, activeValue: null })) }));
    expect(html).toContain("Its board hasn&#x27;t reported return safety yet");
    expect(html).not.toContain("Waiting for the device");
  });

  it("shows a pending owner choice beside the value in force", () => {
    const html = render(view({ pending: true, settings: settings.map((s) => s.name === "idleTimeout" ? { ...s, pendingValue: 120, requestedValue: 120 } : s) }));
    expect(html).toContain('value="120"');
    expect(html).toContain("Waiting for the device: 90 now");
    expect(html).toContain("Your latest choice is waiting for the board to apply it.");
  });

  it("shows a member who can't change it the chosen and default values without inputs", () => {
    const html = render(view(), false);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Save return settings");
    expect(html).toContain("Idle timeout: 90 seconds");
    expect(html).toContain("<strong>Battery floor</strong>: 30 percent");
  });

  it("shows blocked readiness and a needed check", () => {
    const html = render(view({ status: status({ policyState: "blocked", policyFailure: "the saved policy is invalid",
      validation: { state: "required", checkedAt: null, limitations: ["Dock beacon codes not yet confirmed."] } }) }));
    expect(html).toContain("Return policy: blocked (the saved policy is invalid)");
    expect(html).toContain("not yet; a supervised check is needed");
    expect(html).toContain("Dock beacon codes not yet confirmed.");
  });

  it("describes each movement phase in words, with the deadline while returning", () => {
    const movement = (patch: Record<string, unknown>) => status({ movement: {
      movementSessionId: "5f0c1a2e-0000-4000-8000-000000000001", phase: "moving", returnKind: "route_based",
      returnReason: null, homeStatus: "away", absoluteReturnDeadline: null, ...patch,
    } as NonNullable<ReturnType<typeof status>["movement"]> });
    expect(render(view({ status: movement({}) }))).toContain("Moving now, away from home.");
    const returning = render(view({ status: movement({ phase: "return_in_progress", returnReason: "idle_timeout",
      absoluteReturnDeadline: "2026-11-15T10:05:30.000Z" }) }));
    expect(returning).toContain("Heading home, retracing its route because it sat idle too long.");
    expect(returning).toContain(`It must be home by ${clockTime("2026-11-15T10:05:30.000Z")}.`);
    expect(render(view({ status: movement({ phase: "return_in_progress", returnKind: "self_returning", returnReason: "complete" }) })))
      .toContain("Heading home, using its own way home because it finished.");
    expect(render(view({ status: movement({ phase: "returned", homeStatus: "confirmed" }) })))
      .toContain("Home: its board confirmed it&#x27;s on the dock.");
  });

  it("puts a missed-return alert first, as an alert, in words that don't depend on colour", () => {
    const html = render(view({ status: status({
      movement: { movementSessionId: "5f0c1a2e-0000-4000-8000-000000000001", phase: "alerted", returnKind: "route_based",
        returnReason: "complete", homeStatus: "away", absoluteReturnDeadline: "2026-11-15T10:00:00.000Z" },
      alert: { alertId: "return-alert:5f0c1a2e-0000-4000-8000-000000000001", reason: "blocked_return_path",
        absoluteReturnDeadline: "2026-11-15T10:00:00.000Z", homeStatus: "unconfirmed", localSignalStatus: "played 3 of 3",
        cloudDeliveryStatus: "pending" },
    }) }));
    expect(html).toContain('role="alert"');
    for (const text of ["Missed return: Moulder&#x27;s Roomba.", "its way home was blocked", "Deadline:", "Home: not confirmed",
      "Alarm on the device: played 3 of 3", "Alert to Animates: still sending"]) {
      expect(html, text).toContain(text);
    }
    // The alert comes before the heading, the status, and the controls.
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf("Return safety</h5>"));
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf("<form"));
  });

  it("keeps private route and board details out", () => {
    const html = render(view({ status: status({
      movement: { movementSessionId: "5f0c1a2e-0000-4000-8000-000000000001", phase: "return_in_progress", returnKind: "route_based",
        returnReason: "complete", homeStatus: "away", absoluteReturnDeadline: "2026-11-15T10:05:00.000Z" },
      alert: null,
    }) }));
    expect(html).not.toContain("5f0c1a2e");
    expect(html).not.toContain("return-alert:");
    expect(html).not.toMatch(/encoder|ttyACM|token|departure/iu);
  });

  it("offers no disable, bypass, override, or movement control", () => {
    const html = render(view());
    expect(html).not.toMatch(/disable|bypass|override|drive|send home/iu);
    expect(html.match(/<button/gu)).toHaveLength(1);
  });

  it("renders nothing for a device without a return policy", () => {
    expect(render(view({ supported: false }))).toBe("");
  });

  it("names settings in plain words for any device", () => {
    expect(settingLabel("idleTimeout")).toBe("Idle timeout");
    expect(settingLabel("maximumReturnStartDelay")).toBe("Maximum return start delay");
  });
});
