import { useEffect, useRef, useState } from "react";

import { apiRequest } from "./session.js";

/** One Platform's row, as the API sends it. It never carries a login or a client secret. */
export type SocialPlatformView = Readonly<{
  platform: string;
  label: string;
  needs: Readonly<{ accountType: string; appApproval: string; charge: string; link: string; checkedOn: string }>;
  captionLimit: number;
  hashtagLimit: number | null;
  available: boolean;
  account: Readonly<{ id: string; name: string; mode: "ask" | "auto"; status: "connected" | "needs_reconnect" }> | null;
}>;

export type PostView = Readonly<{
  id: string;
  accountId: string | null;
  platform: string;
  accountName: string;
  accountStatus: "connected" | "needs_reconnect" | null;
  state: "waiting" | "queued" | "posting" | "posted" | "failed" | "cancelled";
  caption: string;
  hashtags: readonly string[];
  format: string;
  postUrl: string | null;
  failureReason: string | null;
  visibilityNote: string | null;
  attempts: number;
  updatedAt: string;
  charLimit: number;
  charsLeft: number;
}>;

export const POST_STATE_LABELS: Readonly<Record<PostView["state"], string>> = {
  waiting: "Waiting for you",
  queued: "Sending",
  posting: "Sending",
  posted: "Posted",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Characters left of the Platform's limit for a caption and hashtags, counted as the server counts them. */
export function charsLeftOf(caption: string, hashtags: readonly string[], limit: number): number {
  const text = hashtags.length === 0 ? caption : caption === "" ? hashtags.join(" ") : `${caption}\n\n${hashtags.join(" ")}`;
  return limit - [...text].length;
}

/** The hashtags typed in an edit box: separated by spaces or commas. */
export function hashtagsFrom(text: string): string[] {
  return text.split(/[\s,]+/u).filter((tag) => tag !== "");
}

/** The Accounts section lives on the Episodes tab, so a link to it uses the tab's own address form (#episodes). */
export const ACCOUNTS_LINK = "#episodes";

/** Which question is open before an owner's change goes through. */
export type Confirm = Readonly<{ kind: "auto" | "disconnect" | "replace"; platform: string }>;

export type AccountActions = Readonly<{
  connect: (platform: string) => void;
  setMode: (accountId: string, mode: "ask" | "auto") => void;
  ask: (confirm: Confirm) => void;
  cancel: () => void;
  confirmed: () => void;
}>;

/** The Accounts section of the Episodes tab: a row for each Platform. Only the owner gets buttons. */
export function AccountsSection({ rows, isOwner, confirm, actions, notice }: Readonly<{
  rows: readonly SocialPlatformView[];
  isOwner: boolean;
  confirm: Confirm | null;
  actions: AccountActions;
  notice?: string | undefined;
}>) {
  return (
    <section className="social-accounts" id="social-accounts" aria-label="Accounts">
      <h3>Accounts</h3>
      <ul className="social-rows">
        {rows.map((row) => {
          const { account } = row;
          const asking = confirm?.platform === row.platform ? confirm.kind : null;
          return (
            <li key={row.platform} data-platform={row.platform}>
              <p>
                <strong>{row.label}</strong>{" · "}
                {account === null
                  ? <span>{row.available ? "Not connected" : "Not available on this server"}</span>
                  : <span>{account.name}</span>}
                {account !== null && account.status === "needs_reconnect" && (
                  <> · <span className="form-error">Needs reconnecting</span></>
                )}
              </p>
              <details>
                <summary>What {row.label} needs</summary>
                <ul>
                  <li>{row.needs.accountType}</li>
                  <li>{row.needs.appApproval}</li>
                  <li>{row.needs.charge}</li>
                </ul>
                <p><a href={row.needs.link} target="_blank" rel="noreferrer">{row.label}&rsquo;s own page for these rules</a></p>
                <p className="muted">Checked on {row.needs.checkedOn}</p>
              </details>
              {account !== null && (isOwner ? (
                <fieldset className="social-mode">
                  <legend className="muted">When an episode is finished</legend>
                  <label>
                    <input type="radio" name={`mode-${row.platform}`} checked={account.mode === "ask"}
                      onChange={() => { if (account.mode !== "ask") actions.setMode(account.id, "ask"); }} />
                    {" "}Ask me first
                  </label>
                  <label>
                    <input type="radio" name={`mode-${row.platform}`} checked={account.mode === "auto"}
                      onChange={() => { if (account.mode !== "auto") actions.ask({ kind: "auto", platform: row.platform }); }} />
                    {" "}Post automatically
                  </label>
                </fieldset>
              ) : (
                <p className="muted">{account.mode === "auto" ? "Post automatically" : "Ask me first"}</p>
              ))}
              {isOwner && asking === null && (
                <div className="episode-review-buttons">
                  {account === null && row.available && (
                    <button type="button" onClick={() => { actions.connect(row.platform); }}>Connect</button>
                  )}
                  {account !== null && row.available && (
                    <button type="button" className="secondary"
                      onClick={() => {
                        if (account.status === "needs_reconnect") actions.connect(row.platform);
                        else actions.ask({ kind: "replace", platform: row.platform });
                      }}>
                      {account.status === "needs_reconnect" ? "Connect again" : "Connect a different account"}
                    </button>
                  )}
                  {account !== null && (
                    <button type="button" className="secondary" onClick={() => { actions.ask({ kind: "disconnect", platform: row.platform }); }}>Disconnect</button>
                  )}
                </div>
              )}
              {isOwner && asking !== null && account !== null && (
                <div className="social-confirm" role="alertdialog" aria-label="Confirm">
                  {asking === "auto" && (
                    <p>Every finished episode will be posted to {account.name} without being asked. Episodes that already exist are not posted because of this.</p>
                  )}
                  {asking === "disconnect" && (
                    <p>Disconnect {account.name}? Its saved login is deleted and posts waiting or queued are cancelled. Posts already sent stay on the list with their links.</p>
                  )}
                  {asking === "replace" && (
                    <p>Connect a different {row.label} account? It replaces the login for {account.name}. Posts already made are kept.</p>
                  )}
                  <div className="episode-review-buttons">
                    <button type="button" onClick={() => { actions.confirmed(); }}>
                      {asking === "auto" ? "Post automatically" : asking === "disconnect" ? "Disconnect" : "Connect"}
                    </button>
                    <button type="button" className="secondary" onClick={() => { actions.cancel(); }}>Cancel</button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {notice !== undefined && <p className="notice" role="status">{notice}</p>}
    </section>
  );
}

/** What is being edited in one waiting or failed post. */
export type PostEdit = Readonly<{ postId: string; caption: string; hashtags: string }>;

export type PostActions = Readonly<{
  edit: (post: PostView) => void;
  change: (edit: PostEdit) => void;
  save: () => void;
  stopEditing: () => void;
  approve: (post: PostView) => void;
  cancel: (post: PostView) => void;
  create: (accountId: string) => void;
}>;

/**
 * The lines under one episode: a line for each post, and "Post this episode" for a connected account that has none.
 * A member who is not a Reviewer sees the lines and links and no buttons. Nothing says a post is public or live.
 */
export function PostLines({ episodeStatus, posts, accounts, canReview, editing, actions }: Readonly<{
  episodeStatus: string;
  posts: readonly PostView[];
  accounts: readonly SocialPlatformView[];
  canReview: boolean;
  editing: PostEdit | null;
  actions: PostActions;
}>) {
  const withoutPost = accounts.flatMap((row) => row.account !== null && row.available
    && !posts.some((post) => post.accountId === row.account?.id && post.state !== "cancelled") ? [{ id: row.account.id, label: row.label, name: row.account.name }] : []);
  const canOffer = canReview && (episodeStatus === "draft" || episodeStatus === "approved");
  if (posts.length === 0 && !(canOffer && withoutPost.length > 0)) return null;
  const shown = posts;
  return (
    <div className="episode-posts">
      {shown.length > 0 && (
        <ul className="post-lines">
          {shown.map((post) => {
            const open = editing?.postId === post.id;
            const left = open ? charsLeftOf(editing.caption.trim(), hashtagsFrom(editing.hashtags), post.charLimit) : post.charsLeft;
            return (
              <li key={post.id} data-state={post.state}>
                <p>
                  <strong>{post.platform === "instagram" ? "Instagram" : post.platform}</strong> · {post.accountName} · {POST_STATE_LABELS[post.state]}
                  {" · "}<span className="muted">{new Date(post.updatedAt).toLocaleString()}</span>
                </p>
                {(post.state === "waiting" || post.state === "failed") && post.accountStatus === "needs_reconnect" && (
                  <p className="form-error">Needs reconnecting. <a href={ACCOUNTS_LINK}>Open Accounts</a></p>
                )}
                {post.state === "posted" && (
                  <p>
                    {post.postUrl !== null && <a href={post.postUrl} target="_blank" rel="noreferrer">Open the post</a>}
                    {post.visibilityNote !== null && <span className="muted"> {post.visibilityNote}</span>}
                  </p>
                )}
                {post.state === "failed" && post.failureReason !== null && <p className="form-error">{post.failureReason}</p>}
                {(post.state === "waiting" || post.state === "failed") && !open && (
                  <details>
                    <summary>Caption</summary>
                    <pre className="post-text">{post.caption}{post.hashtags.length === 0 ? "" : `\n\n${post.hashtags.join(" ")}`}</pre>
                  </details>
                )}
                {open && (
                  <div className="post-edit">
                    <label>Caption
                      <textarea value={editing.caption} rows={5} onChange={(event) => { actions.change({ ...editing, caption: event.target.value }); }} />
                    </label>
                    <label>Hashtags
                      <input type="text" value={editing.hashtags} onChange={(event) => { actions.change({ ...editing, hashtags: event.target.value }); }} />
                    </label>
                    <p className={left < 0 ? "form-error" : "muted"}>
                      {left >= 0 ? `${left} of ${post.charLimit} characters left` : `${-left} characters over the limit of ${post.charLimit}`}
                    </p>
                    <div className="episode-review-buttons">
                      <button type="button" disabled={left < 0} onClick={() => { actions.save(); }}>Save</button>
                      <button type="button" className="secondary" onClick={() => { actions.stopEditing(); }}>Cancel</button>
                    </div>
                  </div>
                )}
                {canReview && !open && (
                  <div className="episode-review-buttons">
                    {post.state === "waiting" && (
                      <>
                        <button type="button" onClick={() => { actions.approve(post); }}>
                          {episodeStatus === "draft" ? "Approve and post" : "Post now"}
                        </button>
                        <button type="button" className="secondary" onClick={() => { actions.edit(post); }}>Edit</button>
                        <button type="button" className="secondary" onClick={() => { actions.cancel(post); }}>{"Don't post"}</button>
                      </>
                    )}
                    {post.state === "failed" && (
                      <>
                        <button type="button" onClick={() => { actions.approve(post); }}>Try again</button>
                        <button type="button" className="secondary" onClick={() => { actions.edit(post); }}>Edit</button>
                      </>
                    )}
                    {post.state === "queued" && (
                      <button type="button" className="secondary" onClick={() => { actions.cancel(post); }}>{"Don't post"}</button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canOffer && withoutPost.length > 0 && (
        <div className="episode-review-buttons">
          {withoutPost.map((item) => (
            <button key={item.id} type="button" className="secondary" onClick={() => { actions.create(item.id); }}>
              Post this episode to {item.label} ({item.name})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** What the owner's "yes" does after a question: the call to make, or the sign-in to start. */
export type ConfirmedStep =
  | Readonly<{ kind: "mode"; accountId: string; mode: "auto" }>
  | Readonly<{ kind: "disconnect"; accountId: string }>
  | Readonly<{ kind: "connect"; platform: string }>;

export function confirmedStep(confirm: Confirm | null, rows: readonly SocialPlatformView[]): ConfirmedStep | null {
  const account = rows.find((row) => row.platform === confirm?.platform)?.account;
  if (confirm === null || account === null || account === undefined) return null;
  if (confirm.kind === "auto") return { kind: "mode", accountId: account.id, mode: "auto" };
  if (confirm.kind === "disconnect") return { kind: "disconnect", accountId: account.id };
  return { kind: "connect", platform: confirm.platform };
}

/** The sentence under the make-an-episode button: which accounts, if any, are set to Auto. */
export function postsLine(rows: readonly SocialPlatformView[]): string {
  const auto = rows.flatMap((row) => (row.account?.mode === "auto" ? [`${row.label}: ${row.account.name}`] : []));
  return auto.length === 0
    ? "Posts go out only to accounts you set to Auto, or that you approve."
    : `Posts go out only to accounts you set to Auto (${auto.join(", ")}), or that you approve.`;
}

/** The World and Platform a sign-in `state` names. The server checks the state; this only finds the way back. */
export function stateWorld(state: string): string | null {
  try {
    const body = state.split(".")[0] ?? "";
    const json = atob(body.replace(/-/gu, "+").replace(/_/gu, "/"));
    const payload = JSON.parse(json) as { environmentId?: unknown };
    return typeof payload.environmentId === "string" && /^[0-9a-f-]{36}$/iu.test(payload.environmentId) ? payload.environmentId : null;
  } catch {
    return null;
  }
}

/**
 * What the callback sends for a return from the Platform: the code, or the Platform's refusal, with the sign-in state.
 * A state that does not name a World gives the plain message instead, and nothing is sent.
 */
export function callbackRequest(search: string): Readonly<{ environmentId: string; body: Readonly<Record<string, string>> }> | Readonly<{ message: string }> {
  const params = new URLSearchParams(search);
  const state = params.get("state") ?? "";
  const environmentId = stateWorld(state);
  if (environmentId === null) return { message: "That sign-in is not valid or has run out. Start again from Connect." };
  const error = params.get("error");
  return {
    environmentId,
    body: error === null ? { code: params.get("code") ?? "", state } : { error, errorDescription: params.get("error_description") ?? "", state },
  };
}

/** The screen the Platform sends the owner back to: it finishes the connection and returns to the Episodes tab. */
export function SocialCallback({ platform, search, signedIn, signedOut }: Readonly<{
  platform: string;
  search: string;
  signedIn: boolean;
  signedOut: boolean;
}>) {
  const request = callbackRequest(search);
  const environmentId = "environmentId" in request ? request.environmentId : null;
  const back = environmentId === null ? "/my-worlds" : `/worlds/${environmentId}#episodes`;
  const [message, setMessage] = useState<string>();
  const started = useRef(false);

  useEffect(() => {
    // A sign-in is good once, so it is sent once, even when React runs this effect twice.
    if (!signedIn || started.current) return;
    started.current = true;
    if (!("environmentId" in request)) {
      setMessage(request.message);
      return;
    }
    apiRequest(`/api/worlds/${request.environmentId}/social/${platform}/complete`, { method: "POST", body: request.body }).then(
      () => { window.location.replace(back); },
      (failure: unknown) => { setMessage(failure instanceof Error ? failure.message : "That didn't work."); },
    );
  }, [signedIn]);

  return (
    <section aria-label="Connecting an account">
      <h1>Connecting your account</h1>
      {signedOut && <p>Sign in to finish connecting your account, then connect again from the Episodes tab.</p>}
      {!signedOut && message === undefined && <p className="empty-state">Finishing the connection…</p>}
      {message !== undefined && (
        <>
          <p className="form-error" role="alert">{message}</p>
          <p><a href={back}>Back to Episodes</a></p>
        </>
      )}
    </section>
  );
}
