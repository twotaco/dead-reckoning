import { actionLabel } from "@dead-reckoning/domain";
import type { ChannelCapability } from "@dead-reckoning/postgres";

/**
 * What a scene's fake database stores for a proposed action: the command and the one name, both read from the action's
 * registry entry as the Channel reads them, so a scene plays the code path the live Channel does. An action with no entry
 * is named by its summary and runs under its own name. A setting not given takes its default; the database's check of
 * the values is not repeated here.
 */
export function sceneAction(
  name: string,
  capability: Pick<ChannelCapability, "summary" | "action"> | undefined,
  requested: Readonly<Record<string, unknown>>,
): { command: Record<string, unknown>; label: string } {
  const entry = capability?.action;
  const settings = Object.fromEntries(Object.entries(entry?.settings ?? {}).map(([setting, spec]) => [setting, requested[setting] ?? ("default" in spec ? spec.default : undefined)]));
  return {
    command: { action: entry?.do ?? name, ...settings },
    label: actionLabel({ name, ...(capability === undefined ? {} : { summary: capability.summary }), ...(entry === undefined ? {} : { action: entry }) }, settings),
  };
}
