import type { OperatingHours, WorldMode } from "./world-setup-repository.js";

const CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]$/u;

/** A stored mode; anything but "live" is still being set up. */
export const worldMode = (value: unknown): WorldMode => value === "live" ? "live" : "setup";

/** Stored operating hours, or null (all day) when they're missing or malformed. */
export function operatingHours(value: unknown): OperatingHours {
  if (typeof value !== "object" || value === null) return null;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return typeof from === "string" && typeof to === "string" && CLOCK.test(from) && CLOCK.test(to) && from !== to
    ? { from, to } : null;
}
