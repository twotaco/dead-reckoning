import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  App,
  createMissionControlApiClient,
  type MissionControlView,
} from "./App.js";

function view(overrides: Partial<MissionControlView> = {}): MissionControlView {
  return {
    status: "ready",
    authentication: "local_fixture",
    observationSources: {
      live: {
        status: "unavailable",
        label: "LIVE OBSERVATION UNAVAILABLE",
        reason: "The configured camera capability is Unverified; no genuine physical data is claimed.",
        selectedCapability: null,
      },
      development: {
        enabled: true,
        label: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
    },
    mates: [
      {
        id: "moulder-id",
        name: "Moulder",
        identitySummary: "An imaginative, suspicious explorer.",
        personalityTraits: ["imaginative", "suspicious"],
        recurringConcerns: ["overlooked evidence"],
        embodiment: {
          label: "Retired Roomba 960",
          status: "unverified",
          reason: "No live device connection is claimed.",
        },
        continuity: {
          beliefs: [{ summary: "A pattern may exist.", disposition: "unresolved", reason: "Seeded belief" }],
          goals: [{ summary: "Investigate carefully.", status: "active", reason: "Seeded goal" }],
          relationships: [{ summary: "Values Scullery's scrutiny.", reason: "Seeded relationship" }],
          memories: [],
        },
      },
      {
        id: "scullery-id",
        name: "Scullery",
        identitySummary: "A skeptical forensic counterpart.",
        personalityTraits: ["skeptical", "forensic"],
        recurringConcerns: ["source quality"],
        embodiment: {
          label: "Virtual counterpart",
          status: "available",
          reason: "No physical embodiment is required.",
        },
        continuity: {
          beliefs: [{ summary: "Sources matter.", disposition: "supported", reason: "Seeded belief" }],
          goals: [{ summary: "Test the theory.", status: "active", reason: "Seeded goal" }],
          relationships: [{ summary: "Challenges unsupported leaps.", reason: "Seeded relationship" }],
          memories: [{ title: "The first trace", createdAt: "2026-10-31T08:00:00.000Z" }],
        },
      },
    ],
    observation: {
      id: "observation-id",
      label: "FACT",
      inputKind: "genuine_physical",
      inputLabel: "GENUINE PHYSICAL OBSERVATION",
      countsAsGenuinePhysicalObservation: true,
      summary: "A bright object appeared near the west wall.",
      observationType: "frame_change",
      facts: [{ name: "changedPixels", value: 418 }],
      source: {
        providerId: "provider-id",
        providerKind: "installed_device",
        providerAlias: "Workshop camera",
        sourceIdentity: "camera.frame",
        sourceTimeStatus: "available",
        sourceTime: "2026-10-31T09:00:00.000Z",
        receivedAt: "2026-10-31T09:00:01.000Z",
      },
    },
    responses: [
      {
        mateId: "moulder-id",
        mateName: "Moulder",
        content: [
          { text: "A bright object appeared.", label: "FACT", citations: ["observation-id"] },
          { text: "It deserves investigation.", label: "CHARACTER INTERPRETATION", citations: ["observation-id"] },
          { text: "It may be a signal.", label: "SPECULATION", citations: ["observation-id"] },
        ],
      },
      {
        mateId: "scullery-id",
        mateName: "Scullery",
        content: [{ text: "One frame is insufficient.", label: "CHARACTER INTERPRETATION", citations: ["observation-id"] }],
      },
    ],
    continuityDecisions: [
      { mateId: "moulder-id", mateName: "Moulder", kind: "unchanged", reason: "Uncertainty is preserved." },
      { mateId: "scullery-id", mateName: "Scullery", kind: "unchanged", reason: "More evidence is required." },
    ],
    ...overrides,
  };
}

describe("Mission Control", () => {
  it("shows both seeded Mates, current continuity, provenance, and semantic content labels", () => {
    const markup = renderToStaticMarkup(<App initialState={{ kind: "loaded", view: view() }} />);

    expect(markup).toContain("Dead Reckoning");
    expect(markup).toContain("Moulder");
    expect(markup).toContain("Scullery");
    expect(markup).toContain("Retired Roomba 960");
    expect(markup).toContain("UNVERIFIED");
    expect(markup).toContain("Investigate carefully.");
    expect(markup).toContain("Values Scullery&#x27;s scrutiny.");
    expect(markup).toContain("The first trace");
    expect(markup).toContain("A bright object appeared near the west wall.");
    expect(markup).toContain("Workshop camera");
    expect(markup).toContain("GENUINE PHYSICAL OBSERVATION");
    expect(markup).toContain("Source time status: AVAILABLE");
    expect(markup).toContain("LIVE OBSERVATION UNAVAILABLE");
    expect(markup).toContain("Unverified");
    expect(markup).toContain("DETERMINISTIC FAKE INPUT / NOT PHYSICAL EVIDENCE");
    expect(markup).toContain("FACT");
    expect(markup).toContain("CHARACTER INTERPRETATION");
    expect(markup).toContain("SPECULATION");
    expect(markup).toContain("Uncertainty is preserved.");
  });

  it("labels missing evidence and responses as unavailable without hiding seeded continuity", () => {
    const ready = view();
    const unavailable: MissionControlView = {
      status: "unavailable",
      authentication: ready.authentication,
      observationSources: ready.observationSources,
      message: "No Observation has been submitted.",
      mates: ready.mates,
      responses: [],
      continuityDecisions: [],
    };
    const markup = renderToStaticMarkup(<App initialState={{ kind: "loaded", view: unavailable }} />);

    expect(markup).toContain("Displayed evidence: Unavailable");
    expect(markup).toContain("Live observation: UNAVAILABLE");
    expect(markup).toContain("UNAVAILABLE");
    expect(markup).toContain("submit an Observation");
    expect(markup).toContain("UNCHANGED");
    expect(markup).toContain("Moulder");
  });

  it("shows an explicit safe error state", () => {
    const markup = renderToStaticMarkup(
      <App initialState={{ kind: "error", message: "Mission Control is temporarily unavailable" }} />,
    );

    expect(markup).toContain("ERROR");
    expect(markup).toContain("Mission Control is temporarily unavailable");
    expect(markup).toContain("continuity and observations are unavailable");
  });

  it("uses same-origin API routes and adds a configured bearer token", async () => {
    const requests: Array<{ input: string; init?: RequestInit }> = [];
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ input: String(input), ...(init === undefined ? {} : { init }) });
      return new Response(JSON.stringify(view()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const client = createMissionControlApiClient(fetcher, () => "access-token");

    await client.load();
    await client.submitObservation("A safe local observation.");

    expect(requests[0]).toMatchObject({
      input: "/api/mission-control",
      init: { headers: { authorization: "Bearer access-token" } },
    });
    expect(requests[1]).toMatchObject({
      input: "/api/observations",
      init: {
        method: "POST",
        headers: {
          authorization: "Bearer access-token",
          "content-type": "application/json",
        },
      },
    });
    expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({
      summary: "A safe local observation.",
    });
  });
});
