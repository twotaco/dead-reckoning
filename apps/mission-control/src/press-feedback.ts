/**
 * Feedback for a button that saves. When a button is pressed and a request that changes something starts within a
 * second, the button shows it is working (a spinner) until every such request has finished, and then a tick for a
 * moment if they all worked. While it is working a second press does nothing, so a slow save is never sent twice.
 *
 * Buttons that already show their own progress opt out with `data-own-feedback`.
 */

/** The parts of a button this needs, so the rules can be tested without a browser. */
export type Pressable = {
  readonly isConnected: boolean;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  closest?(selector: string): unknown;
};

/** How long after a press a request still counts as the press's. */
export const PRESS_WINDOW_MS = 1000;
/** The shortest time the spinner shows, so a quick save doesn't just flicker. */
export const MIN_BUSY_MS = 400;
/** How long the tick shows once it worked. */
export const DONE_MS = 1500;

type Clock = Readonly<{ now: () => number; later: (run: () => void, ms: number) => void }>;
type Busy = { requests: number; since: number; failed: boolean };

const ownFeedback = (button: Pressable) =>
  button.hasAttribute("data-own-feedback") || (typeof button.closest === "function" && button.closest("[data-own-feedback]") !== null);

export class PressFeedback {
  #last: Readonly<{ button: Pressable; at: number }> | null = null;
  readonly #busy = new Map<Pressable, Busy>();
  readonly #doneTimers = new Map<Pressable, number>();
  #tick = 0;

  constructor(private readonly clock: Clock) {}

  /** True while the button waits for its save: a press then should do nothing. */
  isBusy(button: Pressable): boolean {
    return this.#busy.has(button);
  }

  /** A button was pressed. */
  press(button: Pressable): void {
    this.#last = ownFeedback(button) ? null : { button, at: this.clock.now() };
  }

  /**
   * A request is starting. Returns what to call when it ends (true when it worked), or null when no pressed button
   * is waiting on it: a read, or nothing pressed in the last second.
   */
  begin(method: string): ((worked: boolean) => void) | null {
    if (method.toUpperCase() === "GET") return null;
    const last = this.#last;
    if (last === null || this.clock.now() - last.at > PRESS_WINDOW_MS || !last.button.isConnected) return null;
    const button = last.button;
    const busy = this.#busy.get(button);
    if (busy === undefined) {
      this.#busy.set(button, { requests: 1, since: this.clock.now(), failed: false });
      this.#doneTimers.delete(button);
      button.removeAttribute("data-done");
      button.setAttribute("data-pending", "");
      button.setAttribute("aria-busy", "true");
      button.setAttribute("aria-disabled", "true");
    } else {
      busy.requests += 1;
    }
    let ended = false;
    return (worked) => {
      if (ended) return;
      ended = true;
      this.#end(button, worked);
    };
  }

  #end(button: Pressable, worked: boolean): void {
    const busy = this.#busy.get(button);
    if (busy === undefined) return;
    busy.requests -= 1;
    if (!worked) busy.failed = true;
    if (busy.requests > 0) return;
    const wait = Math.max(0, busy.since + MIN_BUSY_MS - this.clock.now());
    this.clock.later(() => {
      // A new press may have started another save meanwhile; that one owns the button now.
      if (this.#busy.get(button) !== busy || busy.requests > 0) return;
      this.#busy.delete(button);
      button.removeAttribute("data-pending");
      button.removeAttribute("aria-busy");
      button.removeAttribute("aria-disabled");
      if (busy.failed || !button.isConnected) return;
      const tick = ++this.#tick;
      this.#doneTimers.set(button, tick);
      button.setAttribute("data-done", "");
      this.clock.later(() => {
        if (this.#doneTimers.get(button) !== tick) return;
        this.#doneTimers.delete(button);
        button.removeAttribute("data-done");
      }, DONE_MS);
    }, wait);
  }
}

/** The page's one tracker; null until installed, and in tests that don't install it. */
let installed: PressFeedback | null = null;

/** What `send` calls when a request starts. */
export function beginRequest(method: string): ((worked: boolean) => void) | null {
  return installed?.begin(method) ?? null;
}

/** Listens for presses on the page. Called once, from the app's entry. */
export function installPressFeedback(doc: Document = document): void {
  if (installed !== null) return;
  const tracker = new PressFeedback({ now: () => Date.now(), later: (run, ms) => { window.setTimeout(run, ms); } });
  installed = tracker;
  const take = (event: Event, button: HTMLButtonElement | null) => {
    if (button === null || button.disabled) return;
    if (tracker.isBusy(button)) {
      // Still saving: this press would send it again.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    tracker.press(button);
  };
  doc.addEventListener("click", (event) => {
    const target = event.target;
    take(event, target instanceof Element ? target.closest("button") : null);
  }, true);
  doc.addEventListener("submit", (event) => {
    const submitter = (event as SubmitEvent).submitter;
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    const button = submitter instanceof HTMLButtonElement ? submitter : form?.querySelector<HTMLButtonElement>("button[type=submit], button:not([type])") ?? null;
    take(event, button);
  }, true);
}
