import { describe, expect, it } from "vitest";

import { byWeight } from "./MakerPages.js";

type Device = Parameters<typeof byWeight>[0][number];

function device(id: string, capabilities: number, extra: Partial<Device> = {}): Device {
  return {
    id, alias: id, placement: "", parts: [], mateId: null, paused: false, lastReportedAt: null,
    model: { id: "m", manufacturer: "M", model: "M", category: "camera", connection: null },
    capabilities: Array.from({ length: capabilities }, (_, i) => ({ name: `c${i}`, kind: "sense" as const, summary: "", status: "tested" as const, detail: "" })),
    ...extra,
  } as Device;
}

describe("the order of device cards in setup", () => {
  it("puts the fullest cards first, so cards side by side are alike", () => {
    const order = byWeight([
      device("deck cam", 3),
      device("front door", 11),
      device("light switch", 1),
      device("chassis", 9, { board: { name: "pi", online: false, lastSeenAt: null } }),
    ]).map((item) => item.id);
    expect(order).toEqual(["chassis", "front door", "deck cam", "light switch"]);
  });

  it("keeps the World's own order between equally full cards", () => {
    expect(byWeight([device("a", 2), device("b", 2), device("c", 2)]).map((item) => item.id)).toEqual(["a", "b", "c"]);
  });
});
