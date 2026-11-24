import type { PoolClient } from "pg";

/** The kinds named in one SQL list such as `'a', 'b'`. */
function kindsIn(list: string): string[] {
  return [...list.matchAll(/'([a-z_]+)'/gu)].map((match) => match[1]!);
}

/**
 * Makes room for an older migration's Down Migration that rebuilds the `pending_work` kind check, run in a test's
 * transaction that is rolled back. The shared test database holds jobs of kinds newer migrations added (other test files
 * leave them behind, and no worker runs), which that older check would refuse. This locks `app.pending_work`, so no
 * other session adds one meanwhile, and deletes every job whose kind the Down's check does not list, leaving the kinds the
 * Down deletes itself, so its own deletion is still what is tested. Call it inside the transaction, before the Down.
 */
export async function clearKindsTheDownDoesNotKnow(client: PoolClient, down: string): Promise<void> {
  const check = [...down.matchAll(/pending_work_kind_check\s+CHECK\s*\(kind IN \(([^)]*)\)\)/gu)].at(-1);
  if (check === undefined) throw new Error("This Down Migration does not rebuild the pending_work kind check.");
  const own = [...down.matchAll(/DELETE FROM app\.pending_work WHERE kind (?:= '([a-z_]+)'|IN \(([^)]*)\))/gu)]
    .flatMap((match) => (match[1] !== undefined ? [match[1]] : kindsIn(match[2]!)));
  await client.query("LOCK TABLE app.pending_work IN ACCESS EXCLUSIVE MODE");
  await client.query("DELETE FROM app.pending_work WHERE NOT (kind = ANY($1::text[]))", [[...kindsIn(check[1]!), ...own]]);
}
