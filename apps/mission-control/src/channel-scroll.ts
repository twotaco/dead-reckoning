import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * The Channel's scrolling, as a chat does it (People in the Channel, Requirement 5): open at the newest line,
 * stay there while the reader is there, hold still while they read further up, and load earlier lines upward
 * without the view jumping. The rules are pure functions over a pane's three numbers, so they are tested on a fake pane.
 */

/** What the rules read from a scrolling pane. */
export type PaneMetrics = Readonly<{ scrollTop: number; scrollHeight: number; clientHeight: number }>;

/** Within this many pixels of the bottom counts as At_Newest: about one line. */
export const AT_NEWEST_SLACK = 48;

/** The pane shows its newest line. */
export function isAtNewest(pane: PaneMetrics, slack = AT_NEWEST_SLACK): boolean {
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= slack;
}

/** The scrollTop that shows the very bottom. */
export function bottomOf(pane: PaneMetrics): number {
  return Math.max(0, pane.scrollHeight - pane.clientHeight);
}

/** After lines were added above, the scrollTop that keeps the same lines where they were. */
export function heldScrollTop(before: Readonly<{ scrollTop: number; scrollHeight: number }>, scrollHeightAfter: number): number {
  return before.scrollTop + (scrollHeightAfter - before.scrollHeight);
}

/** How many lines arrived after the last one the reader had: the ids after `lastSeen` in `ids`. */
export function countAfter(ids: readonly string[], lastSeen: string | null): number {
  if (lastSeen === null) return ids.length;
  const at = ids.lastIndexOf(lastSeen);
  return at === -1 ? 0 : ids.length - 1 - at;
}

/** What the pane looked like just before the lines changed. */
export type Before = Readonly<{
  atNewest: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  firstId: string | null;
  lastId: string | null;
}>;

/**
 * Whether the reader is At_Newest after a scroll event. A scroll that came with a change of size (a picture loading,
 * the pane growing or shrinking) is the browser keeping the view in bounds, not the reader moving, so the reader stays
 * where they were: at the newest line if they were there.
 */
export function atNewestAfterScroll(before: Before | null, pane: PaneMetrics): boolean {
  if (before !== null && (pane.scrollHeight !== before.scrollHeight || pane.clientHeight !== before.clientHeight)) return before.atNewest;
  return isAtNewest(pane);
}

/** What to do after the lines changed. */
export type ScrollMove =
  | Readonly<{ kind: "bottom"; unseen: 0 }>
  | Readonly<{ kind: "to"; scrollTop: number; unseen: number }>
  | Readonly<{ kind: "stay"; unseen: number }>;

/**
 * The scroll rule after the lines change.
 * - The first draw, the reader's own line, or new lines while At_Newest: go to the bottom.
 * - Earlier lines added above: hold the view still by the height they added.
 * - New lines while scrolled up: stay, and count them for the New lines button.
 */
export function afterChange(before: Before | null, ids: readonly string[], after: Readonly<{ scrollHeight: number }>, options: Readonly<{
  /** The reader just sent a line. */
  sent?: boolean;
  /** Lines already counted as unseen. */
  unseen?: number;
}> = {}): ScrollMove {
  const unseen = options.unseen ?? 0;
  if (before === null || before.lastId === null || options.sent === true) return { kind: "bottom", unseen: 0 };
  const added = countAfter(ids, before.lastId);
  const prepended = before.firstId !== null && ids.length > 0 && ids[0] !== before.firstId && ids.includes(before.firstId);
  if (prepended) {
    const scrollTop = heldScrollTop(before, after.scrollHeight);
    return before.atNewest && added > 0 ? { kind: "bottom", unseen: 0 } : { kind: "to", scrollTop, unseen: before.atNewest ? 0 : unseen + added };
  }
  if (before.atNewest) return { kind: "bottom", unseen: 0 };
  return { kind: "stay", unseen: unseen + added };
}

/** The first line at least partly in view, and how far below the pane's top edge it starts. */
export type Anchor = Readonly<{ id: string; offset: number }>;

/** After the lines above moved, the scrollTop that puts the anchor line back where the reader saw it. */
export function anchoredScrollTop(scrollTop: number, anchor: Anchor, offsetNow: number): number {
  return scrollTop + (offsetNow - anchor.offset);
}

/** Each line in the pane carries its id in `data-line`; this finds the first one showing, by halving. */
function findAnchor(pane: HTMLElement): Anchor | null {
  const items = pane.querySelectorAll<HTMLElement>("[data-line]");
  const top = pane.getBoundingClientRect().top;
  let low = 0;
  let high = items.length - 1;
  let found: HTMLElement | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const item = items[middle]!;
    if (item.getBoundingClientRect().bottom > top) { found = item; high = middle - 1; } else low = middle + 1;
  }
  return found === null ? null : { id: found.dataset.line ?? "", offset: found.getBoundingClientRect().top - top };
}

/** Puts the anchor line back where it was; false when it is gone. */
function restoreAnchor(pane: HTMLElement, anchor: Anchor | null): boolean {
  if (anchor === null) return false;
  const item = [...pane.querySelectorAll<HTMLElement>("[data-line]")].find((element) => element.dataset.line === anchor.id);
  if (item === undefined) return false;
  const next = anchoredScrollTop(pane.scrollTop, anchor, item.getBoundingClientRect().top - pane.getBoundingClientRect().top);
  if (Math.abs(next - pane.scrollTop) >= 1) pane.scrollTop = next;
  return true;
}

/**
 * Holds the Channel_Pane's scroll rules. `ids` are the Channel's stored lines; `pendingKey` changes when the reader's
 * lines on their way change, and those are never counted as new. Returns the count of lines that arrived while the
 * reader was scrolled up, a way to jump to the newest line, and `markSent` for the reader's own line.
 *
 * While the reader is scrolled up, the first line they can see is held in place by hand whenever lines load above or
 * a picture above arrives, so the view holds still in a browser without scroll anchoring too.
 */
/**
 * `view` names which kind of lines are shown. When it changes (Device activity switched on or off), lines appear or go
 * without arriving: the pane stays where the reader was, and nothing counts as new.
 */
export function useChannelScroll(paneRef: RefObject<HTMLElement | null>, ids: readonly string[], pendingKey = "", view = ""): Readonly<{
  unseen: number;
  toNewest: () => void;
  markSent: () => void;
}> {
  const before = useRef<Before | null>(null);
  const anchor = useRef<Anchor | null>(null);
  const sent = useRef(false);
  const [unseen, setUnseen] = useState(0);
  const unseenRef = useRef(0);
  const viewRef = useRef(view);

  const record = useCallback((scrolled = false) => {
    const pane = paneRef.current;
    if (pane === null) return;
    before.current = {
      atNewest: scrolled ? atNewestAfterScroll(before.current, pane) : isAtNewest(pane),
      scrollTop: pane.scrollTop,
      scrollHeight: pane.scrollHeight,
      clientHeight: pane.clientHeight,
      firstId: ids[0] ?? null,
      lastId: ids[ids.length - 1] ?? null,
    };
    anchor.current = before.current.atNewest ? null : findAnchor(pane);
  }, [paneRef, ids]);

  const setCount = (count: number) => {
    unseenRef.current = count;
    setUnseen(count);
  };

  // useLayoutEffect, so the pane moves before the browser paints the new lines.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (pane === null) return;
    if (viewRef.current !== view) {
      viewRef.current = view;
      if (before.current?.atNewest !== false) pane.scrollTop = bottomOf(pane);
      else restoreAnchor(pane, anchor.current);
      record();
      return;
    }
    const move = afterChange(before.current, ids, pane, { sent: sent.current, unseen: unseenRef.current });
    sent.current = false;
    if (move.kind === "bottom") pane.scrollTop = bottomOf(pane);
    else if (!restoreAnchor(pane, anchor.current) && move.kind === "to") pane.scrollTop = move.scrollTop;
    if (move.unseen !== unseenRef.current) setCount(move.unseen);
    record();
  }, [ids, pendingKey, view, paneRef, record]);

  // Pictures load after their line is drawn: keep the newest line in view while the reader is there, and the line
  // they are reading in place while they are not.
  useEffect(() => {
    const pane = paneRef.current;
    if (pane === null || typeof ResizeObserver === "undefined") return;
    const content = pane.firstElementChild;
    const observer = new ResizeObserver(() => {
      if (before.current?.atNewest !== false) pane.scrollTop = bottomOf(pane);
      else restoreAnchor(pane, anchor.current);
      record();
    });
    observer.observe(pane);
    if (content !== null) observer.observe(content);
    return () => observer.disconnect();
  }, [paneRef, record]);

  useEffect(() => {
    const pane = paneRef.current;
    if (pane === null) return;
    const onScroll = () => {
      record(true);
      if (isAtNewest(pane) && unseenRef.current !== 0) setCount(0);
    };
    pane.addEventListener("scroll", onScroll, { passive: true });
    return () => pane.removeEventListener("scroll", onScroll);
  }, [paneRef, record]);

  const toNewest = useCallback(() => {
    const pane = paneRef.current;
    if (pane === null) return;
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    pane.scrollTo({ top: bottomOf(pane), behavior: reduced ? "auto" : "smooth" });
    setCount(0);
  }, [paneRef]);

  const markSent = useCallback(() => { sent.current = true; }, []);

  return { unseen, toNewest, markSent };
}

/**
 * Calls `load` when the sentinel at the top of the pane comes into view, once per page: `key` (the oldest line's id)
 * changes when a page arrives, which arms it again.
 */
export function useLoadAtTop(paneRef: RefObject<HTMLElement | null>, sentinelRef: RefObject<HTMLElement | null>,
  load: (() => void) | undefined, key: string | null): void {
  useEffect(() => {
    const pane = paneRef.current;
    const sentinel = sentinelRef.current;
    if (load === undefined || pane === null || sentinel === null || typeof IntersectionObserver === "undefined") return;
    let fired = false;
    const observer = new IntersectionObserver((seen) => {
      // Not on the first draw, which opens at the bottom; only once the reader scrolls up to it.
      if (fired || !seen.some((item) => item.isIntersecting) || pane.scrollTop === bottomOf(pane)) return;
      fired = true;
      load();
    }, { root: pane, rootMargin: "200px 0px 0px 0px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [paneRef, sentinelRef, load, key]);
}
