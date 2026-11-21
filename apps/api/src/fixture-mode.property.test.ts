/**
 * Property 1: a fixture answer comes only when the boundary is absent and the flag is on, or the boundary passes.
 * Validates Requirements 1.1, 1.2 and 1.3 of the story "Prove Moulder's Body on the real path".
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createApi, type InteractiveAuthenticationBoundary } from "./app.js";
import type { MissionControlService, MissionControlView } from "./mission-control.js";

const ANSWER = { status: "unavailable" } as unknown as MissionControlView;

describe("fixture mode, property", () => {
  it("serves a typed Observation only with no boundary and the flag on, or with a boundary that passes", async () => {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("absent", "passes", "fails"),
      fc.constantFrom<boolean | undefined>(undefined, false, true),
      fc.option(fc.constantFrom("good", "bad", ""), { nil: undefined }),
      async (boundaryKind, fixtureMode, token) => {
        const calls: MissionControlView["authentication"][] = [];
        const missionControl: MissionControlService = {
          getView: async () => ANSWER,
          submitObservation: async (_input, authentication) => {
            calls.push(authentication);
            return ANSWER;
          },
        };
        const authentication: InteractiveAuthenticationBoundary | undefined = boundaryKind === "absent"
          ? undefined
          : {
              authenticateInteractive: async ({ accessToken }) => {
                if (boundaryKind === "fails" || accessToken !== "good") throw new Error("refused");
              },
            };
        const api = createApi({
          missionControl,
          ...(authentication === undefined ? {} : { authentication }),
          ...(fixtureMode === undefined ? {} : { fixtureMode }),
        });
        try {
          const response = await api.inject({
            method: "POST",
            url: "/api/observations",
            payload: { summary: "Something moved." },
            ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
          });
          const fixtureAnswer = boundaryKind === "absent" && fixtureMode === true;
          const signedIn = boundaryKind === "passes" && token === "good";
          if (fixtureAnswer) {
            expect(response.statusCode).toBe(200);
            expect(calls).toEqual(["local_fixture"]);
          } else if (signedIn) {
            expect(response.statusCode).toBe(200);
            expect(calls).toEqual(["authenticated"]);
          } else {
            expect(response.statusCode).toBe(401);
            expect(calls).toEqual([]);
          }
        } finally {
          await api.close();
        }
      },
    ), { numRuns: 60 });
  });
});
