/**
 * Fixture mode: the API accepts a typed Observation with no sign-in and answers it from the fixture flow.
 * It is for local runs and tests and is never set on the deployed service. Only the exact value `1` turns it on.
 */
export function fixtureModeFromEnvironment(environment: Readonly<Record<string, string | undefined>>): boolean {
  return environment.ANIMATES_FIXTURE_MODE === "1";
}

/** The one line the server writes at start while fixture mode is on. */
export const FIXTURE_MODE_LOG_LINE =
  "FIXTURE MODE ON: typed observations are accepted without sign-in and are not from a real device.";
