import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { mergeLines, newestSequence, storedCopy } from "./channel-lines.js";
import { Composer, NameFirst, type Outgoing } from "./Composer.js";
import type { MemberWorldView } from "./MakerPages.js";
import { MateMindPanel } from "./MateMindPanel.js";
import { useOwnProfile } from "./own-profile.js";
import { track } from "./analytics.js";
import { OwnEntry } from "./People.js";
import { Channel, CrewList, EarlierTurns, type ChannelPage, type PendingLine, type WorldView } from "./Platform.js";
import { ApiError, apiRequest, apiUpload } from "./session.js";
import { rememberPicture } from "./skin.js";
import { Dialog } from "./ui/Dialog.js";
import { MemberPortraitDialog } from "./ui/Portrait.js";

type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/** A line on its way, with what it needs to be sent again, and the newest line the page had when it was sent. */
type Sending = PendingLine & Readonly<{ picture: Blob | null; mediaId?: string | undefined; afterSequence: number | null }>;

/**
 * After a member speaks, the page asks for the lines after its newest one this often, so each Mate's reply shows within
 * moments of being posted (A quick Channel, Requirement 5). The read is small: only the new lines.
 */
export const CHECK_NEW_MS = 2_000;
/** The page stops asking once this long has passed with no new line, and loads the whole World once more. */
export const QUIET_AFTER_MS = 45_000;
/** However long the Mates keep talking, the page stops asking this long after the member's last line. */
export const CHECK_NEW_FOR_MS = 5 * 60_000;

/** The member's view with these lines put into its Channel, each line once and in order; a newer copy of a line wins. */
export function withLines(view: MemberWorldView, entries: ChannelPage["entries"]): MemberWorldView {
  if (entries.length === 0) return view;
  const channel = mergeLines(view.smallWorld.channel, entries as typeof view.smallWorld.channel);
  return { ...view, smallWorld: { ...view.smallWorld, channel } };
}

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Something went wrong.");

/**
 * How a line that failed to send is kept. A picture the World refused (a 400, such as one chosen too long ago) is
 * forgotten by its id, so Try again uploads it afresh from the browser's memory.
 */
export function failedLine(mediaId: string | undefined, failure: unknown): Readonly<{ state: "failed"; error: string; mediaId: string | undefined }> {
  const refused = failure instanceof ApiError && failure.status === 400;
  return { state: "failed", error: messageOf(failure), mediaId: refused ? undefined : mediaId };
}

/**
 * Keeps the Channel column the height of the screen below the World's head and tabs, so the page itself doesn't
 * scroll and the Composer stays at the bottom (People in the Channel, Requirement 5.2). It measures how far down the
 * column starts, on load and whenever anything above it changes size.
 */
function useFillScreen(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || typeof window === "undefined") return;
    const measure = () => {
      const top = element.getBoundingClientRect().top + window.scrollY;
      element.style.setProperty("--channel-top", `${Math.max(0, Math.ceil(top))}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    // Everything above the column, at every level up to the page: the World's head and tabs, the Animates bar, and
    // anything that appears among them later, such as an error or a spend warning.
    const watchAbove = () => {
      for (let level: Element | null = element; level !== null && level !== document.body; level = level.parentElement) {
        for (let above = level.previousElementSibling; above !== null; above = above.previousElementSibling) observer?.observe(above);
      }
    };
    watchAbove();
    const page = element.parentElement;
    const added = page === null || typeof MutationObserver === "undefined" ? null : new MutationObserver(() => { watchAbove(); measure(); });
    if (page !== null) added?.observe(page, { childList: true });
    // A web font arriving changes the head's height without changing anything else.
    let active = true;
    void document.fonts?.ready.then(() => { if (active) measure(); });
    return () => {
      active = false;
      window.removeEventListener("resize", measure);
      observer?.disconnect();
      added?.disconnect();
    };
  }, [ref]);
}

/** Where a browser remembers the Owner's Device activity switch for one World. */
export const deviceActivityKey = (environmentId: string) => `animates.deviceActivity.${environmentId}`;

/** The Owner's Device activity for a World in this browser: off by default, and off where the browser keeps nothing. */
export function readDeviceActivity(environmentId: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(deviceActivityKey(environmentId)) === "1";
  } catch {
    return false;
  }
}

function writeDeviceActivity(environmentId: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(deviceActivityKey(environmentId), "1");
    else window.localStorage.removeItem(deviceActivityKey(environmentId));
  } catch {
    // A browser that keeps nothing still switches for this visit.
  }
}

/**
 * The Owner's switch for Device activity: shows the device Cards and Director notes in the Channel (A quiet Channel,
 * Requirement 3).
 */
export function DeviceActivitySwitch({ on, onChange }: Readonly<{ on: boolean; onChange: (on: boolean) => void }>) {
  return (
    <label className="wt-switch">
      <input type="checkbox" role="switch" checked={on} onChange={(event) => onChange(event.target.checked)} />
      <span className="wt-switch-track" aria-hidden="true"><span className="wt-switch-thumb" /></span>
      <span>Show device activity</span>
    </label>
  );
}

/**
 * The Channel tab: the Channel as a chat, the Composer pinned under it for those who may speak, and the crew beside it
 * with the World's people above its Mates.
 */
/**
 * True when someone in the World could reply to a member's line: it has at least one Mate. In a World with no Mates the
 * page doesn't show the Mates thinking or check back for replies (Get a new World started, Requirement 4.3).
 */
export function expectsReplies(view: MemberWorldView | undefined): boolean {
  return (view?.smallWorld.mates.length ?? 0) > 0;
}

/** Said at the top of the Channel while the World has no Mates; an Editor is offered the way to set up the crew. */
export function NoMatesYet({ onGetStarted }: Readonly<{ onGetStarted?: (() => void) | undefined }>) {
  return (
    <p className="wt-no-mates" role="note">
      No Mates here yet, so nobody will reply.
      {onGetStarted !== undefined && <> <button type="button" className="link-button" onClick={onGetStarted}>Set up your crew</button></>}
    </p>
  );
}

export function ChannelTab({ view, member, environmentId, change, setView, portraits, onGetStarted }: Readonly<{
  view: WorldView;
  /** The member's view, when the reader is a member. */
  member?: MemberWorldView | undefined;
  environmentId: string;
  change: Change;
  setView: (view: MemberWorldView) => void;
  portraits: ReadonlyMap<string, string | null | undefined>;
  /** Opens where an Editor sets up the crew, for the note in a World with no Mates. */
  onGetStarted?: (() => void) | undefined;
}>) {
  const [sending, setSending] = useState<readonly Sending[]>([]);
  const [thinking, setThinking] = useState(false);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [selectedMateId, setSelectedMateId] = useState<string | null>(null);
  const owner = member?.world.canEdit === true;
  const [activityOn, setActivityOn] = useState(() => readDeviceActivity(environmentId));
  useEffect(() => { setActivityOn(readDeviceActivity(environmentId)); }, [environmentId]);
  useEffect(() => { setSelectedMateId(null); }, [environmentId]);
  const switchActivity = (on: boolean) => {
    setActivityOn(on);
    writeDeviceActivity(environmentId, on);
  };
  const layoutRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const thinkingTurn = useRef(0);
  useFillScreen(layoutRef);
  useEffect(() => () => { for (const timer of timers.current) window.clearTimeout(timer); }, []);

  const url = `/api/worlds/${environmentId}`;
  /** The member's view as it is now, for merging new lines into what a refresh may have just replaced. */
  const latest = useRef(member);
  latest.current = member;
  /** Puts new lines into the page's Channel; returns the Channel as it now is. */
  const addLines = (entries: ChannelPage["entries"]) => {
    const current = latest.current;
    if (current === undefined) return undefined;
    const next = withLines(current, entries);
    latest.current = next;
    if (next !== current) setView(next);
    return next.smallWorld.channel;
  };
  const me = member?.me;
  const canSpeak = member?.world.canSpeak === true;

  const loadEarlier = useCallback((before: number) => member === undefined
    ? fetch(`/api/world/channel?before=${before}`).then(async (response) => {
      if (!response.ok) throw new Error("The Channel's earlier lines are unavailable right now.");
      return response.json() as Promise<ChannelPage>;
    })
    : apiRequest<ChannelPage>(`${url}/channel?before=${before}`), [member === undefined, url]);

  const channel = view.smallWorld.channel;
  /** The lines on their way already known to be in the Channel. */
  const settled = useRef(new Set<string>());
  /** The stored lines already known to be one of those, so no other line on its way is matched to them. */
  const claimed = useRef(new Set<string>());

  const update = (id: string, patch: Partial<Sending>) =>
    setSending((lines) => lines.map((line) => (line.id === id ? { ...line, ...patch } : line)));

  /** The stored line that is this line on its way, if the Channel has it. */
  const copyOf = (line: Sending, channel: WorldView["smallWorld"]["channel"]) => storedCopy(
    { clientId: line.id, text: line.text, hasPicture: line.picture !== null, afterSequence: line.afterSequence },
    channel, me?.userId, claimed.current);

  /**
   * The line is in the Channel: its picture, already in the browser's memory, becomes the stored picture's, so it
   * doesn't flicker or load again.
   */
  const settle = (line: Sending, channel: WorldView["smallWorld"]["channel"]) => {
    settled.current.add(line.id);
    const copy = copyOf(line, channel);
    if (copy !== undefined) claimed.current.add(copy.id);
    if (line.pictureUrl !== null) {
      if (copy?.pictureUrl) rememberPicture(copy.pictureUrl, line.pictureUrl);
      else URL.revokeObjectURL(line.pictureUrl);
    }
  };

  /**
   * After a member speaks, the page asks for the new lines every couple of seconds while the Mates reply, and shows each
   * as it comes (A quick Channel, Requirement 5). The Mates are thinking until no new line has come for a while; then the
   * whole World is loaded once more, for anything else that changed. A newer send takes over from an older one.
   */
  const checkBack = () => {
    thinkingTurn.current += 1;
    const turn = thinkingTurn.current;
    setThinking(true);
    const started = Date.now();
    let lastNew = started;
    const finish = () => {
      if (thinkingTurn.current !== turn) return;
      setThinking(false);
      void apiRequest<MemberWorldView>(url).then((view) => { latest.current = view; setView(view); }, () => undefined);
    };
    const look = async () => {
      if (thinkingTurn.current !== turn) return;
      let more = false;
      try {
        const after = newestSequence(latest.current?.smallWorld.channel ?? []) ?? 0;
        const page = await apiRequest<ChannelPage>(`${url}/channel?after=${after}`);
        if (thinkingTurn.current !== turn) return;
        if (page.entries.length > 0) {
          addLines(page.entries);
          lastNew = Date.now();
        }
        more = page.more;
      } catch {
        // A failed look is like one that found nothing; the next one tries again.
      }
      const now = Date.now();
      if (now - lastNew >= QUIET_AFTER_MS || now - started >= CHECK_NEW_FOR_MS) { finish(); return; }
      timers.current.push(window.setTimeout(() => { void look(); }, more ? 0 : CHECK_NEW_MS));
    };
    timers.current.push(window.setTimeout(() => { void look(); }, CHECK_NEW_MS));
  };

  const deliver = async (line: Sending) => {
    update(line.id, { state: "sending", error: undefined });
    let mediaId = line.mediaId;
    try {
      if (line.picture !== null && mediaId === undefined) {
        mediaId = (await apiUpload<{ mediaId: string }>(`${url}/channel/pictures`, line.picture)).mediaId;
        update(line.id, { mediaId });
      }
      // The line's id goes with it, so the World stores it once however many times it is sent. The answer is the lines
      // after the newest one the page had, this one among them, so it shows as sent as soon as it is stored.
      const page = await apiRequest<ChannelPage>(`${url}/channel`, {
        method: "POST", body: { text: line.text, ...(mediaId === undefined ? {} : { mediaId }), clientId: line.id, after: line.afterSequence ?? 0 },
      });
      track("channel_message_sent");
      const channel = addLines(page.entries) ?? page.entries;
      if (!settled.current.has(line.id)) settle(line, channel as WorldView["smallWorld"]["channel"]);
      setSending((lines) => lines.filter((item) => item.id !== line.id));
      // The World as it is now that the line is stored: with no Mate in it, no reply is coming.
      if (expectsReplies(latest.current)) checkBack();
    } catch (failure) {
      update(line.id, failedLine(mediaId, failure));
    }
  };

  const failedKey = sending.filter((line) => line.state === "failed").map((line) => line.id).join(" ");
  // A line the page heard fail can still have been stored (the answer was lost on the way back). Once a refresh
  // shows it in the Channel, the copy waiting here goes, so it is never there twice or sent again. A line still on its
  // way is left to its own answer: only that says whether it was stored.
  useEffect(() => {
    if (me === undefined) return;
    const found: Sending[] = [];
    for (const line of sending) {
      if (line.state === "sending" || settled.current.has(line.id) || copyOf(line, channel) === undefined) continue;
      settle(line, channel);
      found.push(line);
    }
    if (found.length === 0) return;
    setSending((lines) => lines.filter((line) => !found.some((item) => item.id === line.id)));
    // Only `channel` brings new stored lines, and a line just heard to fail is looked for at once; the lines on their
    // way are otherwise read as they are now.
  }, [channel, failedKey]);

  const send = (outgoing: Outgoing) => {
    const line: Sending = {
      id: `sending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      text: outgoing.text,
      pictureUrl: outgoing.pictureUrl,
      picture: outgoing.picture,
      state: "sending",
      afterSequence: newestSequence(channel),
    };
    setSending((lines) => [...lines, line]);
    void deliver(line);
  };
  const retry = (id: string) => {
    const line = sending.find((item) => item.id === id);
    // A second press while it is already on its way does nothing.
    if (line !== undefined && line.state !== "sending") void deliver(line);
  };
  const discard = (id: string) => setSending((lines) => lines.filter((line) => {
    if (line.id === id && line.pictureUrl !== null) URL.revokeObjectURL(line.pictureUrl);
    return line.id !== id;
  }));

  const { rename, uploadPortrait, savePortrait } = useOwnProfile(environmentId, setView);

  // A member with no name in this World is asked for one before their first line (Requirement 1.2).
  const composer = !canSpeak ? undefined : me !== undefined && me.displayName === null
    ? <NameFirst onSave={rename} onPortrait={() => setPortraitOpen(true)} />
    : <Composer onSend={send} thinking={thinking} />;
  // A World with no Mates says so at the top of its Channel, to every member (Get a new World started, Requirement 4.1).
  const header = member === undefined || expectsReplies(member) ? undefined
    : <NoMatesYet onGetStarted={owner ? onGetStarted : undefined} />;

  return (
    <div className="wt-channel-layout" ref={layoutRef}>
      <div className="wt-channel-main">
        <Channel
          entries={view.smallWorld.channel}
          header={header}
          composer={composer}
          portraits={portraits}
          people={view.smallWorld.people}
          ownUserId={me?.userId}
          ownName={me?.displayName ?? undefined}
          timeZone={view.timeZone ?? member?.world.timeZone ?? undefined}
          pending={sending}
          onRetry={retry}
          onDiscard={discard}
          loadEarlier={loadEarlier}
          deviceActivity={owner && activityOn}
          decide={member?.world.canApprove ? (actionId, approve) => { void change(`/actions/${actionId}/decision`, "POST", { approve }); } : undefined}
        />
      </div>
      <aside className="wt-crew" aria-label="About this World">
        {selectedMateId !== null
          ? (() => {
              const selectedMate = view.smallWorld.mates.find((m) => m.id === selectedMateId);
              const device = selectedMate?.bodyDeviceId === null || selectedMate?.bodyDeviceId === undefined
                ? undefined
                : view.smallWorld.devices.find((d) => d.id === selectedMate.bodyDeviceId);
              const deviceHref = owner && device !== undefined ? `/worlds/${view.worldSlug}/devices/${device.id}` : undefined;
              return (
                <MateMindPanel
                  key={environmentId + selectedMateId}
                  worldId={environmentId}
                  mateId={selectedMateId}
                  mateName={selectedMate?.name ?? "Mate"}
                  deviceHref={deviceHref}
                  timeZone={view.timeZone ?? member?.world.timeZone ?? undefined}
                  onClose={() => setSelectedMateId(null)}
                />
              );
            })()
          : <>
              <CrewList world={view} portraits={portraits} ownUserId={me?.userId}
                ownEntry={me === undefined ? undefined : <OwnEntry me={me} onPortrait={() => setPortraitOpen(true)} onRename={rename} />}
                onSelect={member !== undefined ? (id) => setSelectedMateId(id) : undefined} />
              <div className="wt-earlier">
                <button type="button" className="btn-quiet" onClick={() => setEarlierOpen(true)}>Earlier turns</button>
                {owner && <DeviceActivitySwitch on={activityOn} onChange={switchActivity} />}
              </div>
            </>
        }
      </aside>
      <Dialog title="Earlier turns" open={earlierOpen} onClose={() => setEarlierOpen(false)} keepContent>
        <EarlierTurns world={view} />
      </Dialog>
      {me !== undefined && (
        <MemberPortraitDialog worldId={environmentId} me={me} change={savePortrait} upload={uploadPortrait} onRename={rename}
          open={portraitOpen} onClose={() => setPortraitOpen(false)} />
      )}
    </div>
  );
}
