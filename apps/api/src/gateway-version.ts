import { readFileSync } from "node:fs";

/** The `VERSION = "x.y.z"` a gateway program declares, or null when it declares none. */
export function programVersion(text: string): string | null {
  return /^VERSION = "(\d+(?:\.\d+)*)"$/mu.exec(text)?.[1] ?? null;
}

/** True when `reported` is an older version than `current`, comparing each number in turn. */
export function isOlderVersion(reported: string, current: string): boolean {
  const a = reported.split(".").map(Number);
  const b = current.split(".").map(Number);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right;
  }
  return false;
}

let served: string | null | undefined;

/** The version of the gateway program this server offers at /api/gateway/gateway.py, read once. */
export function servedGatewayVersion(): string | null {
  if (served === undefined) {
    try {
      served = programVersion(readFileSync(new URL("../../../packages/gateway/animates_gateway.py", import.meta.url), "utf8"));
    } catch {
      served = null;
    }
  }
  return served;
}
