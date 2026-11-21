/**
 * Fixture mode: the API accepts a typed Observation with no sign-in and answers it from the fixture flow.
 * It is for local runs and tests and is never set on the deployed service. Only the exact value `1` turns it on,
 * and never where the service runs as production or against a real database: there the flag is ignored, with a
 * warning, so a setting changed by hand cannot turn it on.
 */
export function fixtureModeFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<{ fixtureMode: boolean; warning?: string }> {
  if (environment.ANIMATES_FIXTURE_MODE !== "1") return { fixtureMode: false };
  const refusedBy = [
    ...(environment.NODE_ENV === "production" ? ["NODE_ENV is production"] : []),
    ...(environment.SUPABASE_RUNTIME_DATABASE_URL ? ["SUPABASE_RUNTIME_DATABASE_URL is set"] : []),
  ];
  if (refusedBy.length > 0) {
    return {
      fixtureMode: false,
      warning: `ANIMATES_FIXTURE_MODE=1 IGNORED: ${refusedBy.join(" and ")}, so fixture mode stays off.`,
    };
  }
  return { fixtureMode: true };
}

/** The one line the server writes at start while fixture mode is on. */
export const FIXTURE_MODE_LOG_LINE =
  "FIXTURE MODE ON: typed observations are accepted without sign-in and are not from a real device.";
