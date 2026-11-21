import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { Composer, NameFirst, type Outgoing } from "./Composer.js";
import type { MemberWorldView } from "./MakerPages.js";
import { OwnEntry } from "./People.js";
import { Channel, CrewList, EarlierTurns, type ChannelPage, type PendingLine, type WorldView } from "./Platform.js";
import { apiRequest, apiUpload } from "./session.js";
import { Dialog } from "./ui/Dialog.js";
import { MemberPortraitDialog } from "./ui/Portrait.js";

type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/** A line on its way, with what it needs to be sent again. */
type Sending = PendingLine & Readonly<{ picture: Blob | null; mediaId?: string | undefined }>;

/** After a member speaks, the page checks back for the Mates' answers this often. */
const CHECK_BACK_MS = [6_000, 15_000, 30_000, 60_000] as const;

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Something went wrong.");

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
    for (let above = element.previousElementSibling; above !== null; above = above.previousElementSibling) observer?.observe(above);
    const page = element.parentElement;
    if (page !== null) {
      for (let above = page.previousElementSibling; above !== null; above = above.previousElementSibling) observer?.observe(above);
    }
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [ref]);
}

/**
 * The Channel tab: the Channel as a chat, the Composer pinned under it for those who may speak, and the crew beside it
 * with the World's people above its Mates.
 */
export function ChannelTab({ view, member, environmentId, change, setView, portraits }: Readonly<{
  view: WorldView;
  /** The member's view, when the reader is a member. */
  member?: MemberWorldView | undefined;
  environmentId: string;
  change: Change;
  setView: (view: MemberWorldView) => void;
  portraits: ReadonlyMap<string, string | null | undefined>;
}>) {
  const [sending, setSending] = useState<readonly Sending[]>([]);
  const [thinking, setThinking] = useState(false);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  useFillScreen(layoutRef);
  useEffect(() => () => { for (const timer of timers.current) window.clearTimeout(timer); }, []);

  const url = `/api/worlds/${environmentId}`;
  const me = member?.me;
  const canSpeak = member?.world.canSpeak === true;

  const loadEarlier = useCallback((before: number) => member === undefined
    ? fetch(`/api/world/channel?before=${before}`).then(async (response) => {
      if (!response.ok) throw new Error("The Channel's earlier lines are unavailable right now.");
      return response.json() as Promise<ChannelPage>;
    })
    : apiRequest<ChannelPage>(`${url}/channel?before=${before}`), [member === undefined, url]);

  const update = (id: string, patch: Partial<Sending>) =>
    setSending((lines) => lines.map((line) => (line.id === id ? { ...line, ...patch } : line)));

  const deliver = async (line: Sending) => {
    update(line.id, { state: "sending", error: undefined });
    try {
      let mediaId = line.mediaId;
      if (line.picture !== null && mediaId === undefined) {
        mediaId = (await apiUpload<{ mediaId: string }>(`${url}/channel/pictures`, line.picture)).mediaId;
        update(line.id, { mediaId });
      }
      const next = await apiRequest<MemberWorldView>(`${url}/channel`, {
        method: "POST", body: { text: line.text, ...(mediaId === undefined ? {} : { mediaId }) },
      });
      setView(next);
      setSending((lines) => lines.filter((item) => item.id !== line.id));
      if (line.pictureUrl !== null) URL.revokeObjectURL(line.pictureUrl);
      // The Mates answer through the worker, so the page checks back a few times.
      setThinking(true);
      for (const delay of CHECK_BACK_MS) {
        timers.current.push(window.setTimeout(() => {
          void apiRequest<MemberWorldView>(url).then(setView, () => undefined);
          if (delay === CHECK_BACK_MS[CHECK_BACK_MS.length - 1]) setThinking(false);
        }, delay));
      }
    } catch (failure) {
      update(line.id, { state: "failed", error: messageOf(failure) });
    }
  };

  const send = (outgoing: Outgoing) => {
    const line: Sending = {
      id: `sending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      text: outgoing.text,
      pictureUrl: outgoing.pictureUrl,
      picture: outgoing.picture,
      state: "sending",
    };
    setSending((lines) => [...lines, line]);
    void deliver(line);
  };
  const retry = (id: string) => {
    const line = sending.find((item) => item.id === id);
    if (line !== undefined) void deliver(line);
  };
  const discard = (id: string) => setSending((lines) => lines.filter((line) => {
    if (line.id === id && line.pictureUrl !== null) URL.revokeObjectURL(line.pictureUrl);
    return line.id !== id;
  }));

  /** Saves the reader's Display_Name; resolves to an error message, or null once saved. */
  const rename = async (displayName: string): Promise<string | null> => {
    try {
      setView(await apiRequest<MemberWorldView>(`${url}/me`, { method: "PUT", body: { displayName } }));
      return null;
    } catch (failure) {
      return messageOf(failure);
    }
  };
  const uploadPortrait = async (picture: Blob): Promise<boolean> => {
    setView(await apiUpload<MemberWorldView>(`${url}/me/portrait/photo`, picture, "PUT"));
    return true;
  };

  // A member with no name in this World is asked for one before their first line (Requirement 1.2).
  const composer = !canSpeak ? undefined : me !== undefined && me.displayName === null
    ? <NameFirst onSave={rename} onPortrait={() => setPortraitOpen(true)} />
    : <Composer onSend={send} thinking={thinking} />;

  return (
    <div className="wt-channel-layout" ref={layoutRef}>
      <div className="wt-channel-main">
        <Channel
          entries={view.smallWorld.channel}
          header={(
            <div className="wt-channel-head">
              <h2>Channel</h2>
              <button type="button" className="btn-quiet" onClick={() => setEarlierOpen(true)}>Earlier turns</button>
            </div>
          )}
          composer={composer}
          portraits={portraits}
          people={view.smallWorld.people}
          ownUserId={me?.userId}
          ownName={me?.displayName ?? undefined}
          timeZone={member?.world.timeZone}
          pending={sending}
          onRetry={retry}
          onDiscard={discard}
          loadEarlier={loadEarlier}
          decide={member?.world.canApprove ? (actionId, approve) => { void change(`/actions/${actionId}/decision`, "POST", { approve }); } : undefined}
        />
      </div>
      <aside className="wt-crew" aria-label="About this World">
        <CrewList world={view} portraits={portraits} ownUserId={me?.userId}
          ownEntry={me === undefined ? undefined : <OwnEntry me={me} onPortrait={() => setPortraitOpen(true)} onRename={rename} />} />
      </aside>
      <Dialog title="Earlier turns" open={earlierOpen} onClose={() => setEarlierOpen(false)} keepContent>
        <EarlierTurns world={view} />
      </Dialog>
      {me !== undefined && (
        <MemberPortraitDialog worldId={environmentId} me={me} change={change} upload={uploadPortrait}
          open={portraitOpen} onClose={() => setPortraitOpen(false)} />
      )}
    </div>
  );
}
