import { useSyncExternalStore } from "react";

import { FAVICON_ID, FAVICONS, KIROWEEN_KEY, kiroweenOn, type KiroweenMode } from "./kiroween-default.js";

export { FAVICONS, KIROWEEN_DEFAULT, KIROWEEN_KEY, kiroweenOn, kiroweenScript, HERO_PICTURES, type KiroweenMode } from "./kiroween-default.js";

/** The visitor's stored choice, or null when there is none or the browser refuses. */
export function readChoice(storage: Pick<Storage, "getItem"> | undefined = browserStorage()): KiroweenMode | null {
  try {
    const value = storage?.getItem(KIROWEEN_KEY);
    return value === "on" || value === "off" ? value : null;
  } catch {
    return null;
  }
}

/** Keeps the choice; a browser that refuses only loses it at the end of the visit. */
export function writeChoice(mode: KiroweenMode, storage: Pick<Storage, "setItem"> | undefined = browserStorage()): void {
  try {
    storage?.setItem(KIROWEEN_KEY, mode);
  } catch {
    // The switch still works for this visit.
  }
}

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function startingMode(): boolean {
  if (typeof document !== "undefined") {
    const set = document.documentElement.getAttribute("data-kiroween");
    if (set === "on" || set === "off") return set === "on";
  }
  return kiroweenOn(readChoice());
}

let current: boolean | undefined;
const listeners = new Set<() => void>();

function snapshot(): boolean {
  current ??= startingMode();
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Turns Kiroween on or off for this page, remembers it, and tells every listener. */
export function setKiroween(on: boolean): void {
  current = on;
  const mode: KiroweenMode = on ? "on" : "off";
  writeChoice(mode);
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-kiroween", mode);
    document.getElementById(FAVICON_ID)?.setAttribute("href", FAVICONS[mode]);
  }
  for (const listener of listeners) listener();
}

/** Whether Kiroween is on, and a toggle. Every component using it shares one state. */
export function useKiroween(): readonly [boolean, () => void] {
  // The app renders only in the browser; on a server (tests) the same state stands, starting from the default.
  const on = useSyncExternalStore(subscribe, snapshot, snapshot);
  return [on, () => setKiroween(!snapshot())] as const;
}
