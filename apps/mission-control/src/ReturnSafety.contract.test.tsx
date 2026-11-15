import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ReturnSafetyPanel, type ReturnPolicyView } from "./ReturnSafety.js";
// Written by the device agent's own reporter in test_safe_return_home_slice.py, after a missed return.
import report from "../../../packages/device-agent/fixtures/return-status-alerted.json";

const golden = report as unknown as {
  status: NonNullable<ReturnPolicyView["status"]> & { values: ReadonlyArray<ReturnPolicyView["settings"][number]> };
};

describe("the Return safety section, from the real agent's report", () => {
  it("renders the missed-return alert first and every value in force", () => {
    const view: ReturnPolicyView = {
      providerId: "p", supported: true, pending: false,
      settings: golden.status.values.map((value) => ({ ...value, requestedValue: null, pendingValue: null })),
      status: golden.status, requestedAt: null, reportedAt: golden.status.reportedAt,
    };
    const html = renderToStaticMarkup(<ReturnSafetyPanel alias="Moulder" view={view} owner now={new Date("2027-01-15T08:07:00.000Z")} />);
    expect(html.indexOf('role="alert"')).toBeGreaterThanOrEqual(0);
    expect(html.indexOf('role="alert"')).toBeLessThan(html.indexOf("Return safety</h5>"));
    for (const text of ["Missed return: Moulder.", "it wasn&#x27;t home by its deadline", "Home: not confirmed",
      "Alarm on the device: 3 of 3 played", "Alert to Animates: delivered", "Missed its return.",
      "Checked on this device: passed", "120 seconds", "20 to 80 percent (default 30)"]) {
      expect(html, text).toContain(text);
    }
  });
});
