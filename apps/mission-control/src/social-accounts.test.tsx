import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WORLD_TABS } from "./MakerPages.js";
import { postsInFlight, PublicEpisodes, type EpisodeView } from "./Episodes.js";
import { routeFor, socialCallbackOf } from "./Platform.js";
import {
  ACCOUNTS_LINK, AccountsSection, callbackRequest, charsLeftOf, confirmedStep, hashtagsFrom, PostLines, postsLine, SocialCallback, stateWorld,
  type AccountActions, type PostActions, type PostEdit, type PostView, type SocialPlatformView,
} from "./SocialAccounts.js";

const noop = () => undefined;
const accountActions: AccountActions = { connect: noop, setMode: noop, ask: noop, cancel: noop, confirmed: noop };
const postActions: PostActions = { edit: noop, change: noop, save: noop, stopEditing: noop, approve: noop, cancel: noop, create: noop };

const row = (patch: Partial<SocialPlatformView> = {}): SocialPlatformView => ({
  platform: "instagram", label: "Instagram", captionLimit: 2200, hashtagLimit: 30, available: true, account: null,
  needs: {
    accountType: "An Instagram professional account (Business or Creator).", appApproval: "A Meta app with Instagram Login.",
    charge: "Meta does not charge for posting through the API.", link: "https://developers.facebook.com/docs/instagram", checkedOn: "2026-11-21",
  },
  ...patch,
});
const connected = row({ account: { id: "a1", name: "moulder.at.home", mode: "ask", status: "connected" } });

const post = (patch: Partial<PostView> = {}): PostView => ({
  id: "p1", accountId: "a1", platform: "instagram", accountName: "moulder.at.home", accountStatus: "connected", state: "waiting",
  caption: "A deer came to the window.", hashtags: ["#DeadReckoning"], format: "reel", postUrl: null, failureReason: null, visibilityNote: null,
  attempts: 0, updatedAt: "2026-11-21T07:00:00.000Z", charLimit: 2200, charsLeft: 2200 - 43, ...patch,
});

const lines = (posts: readonly PostView[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(
  <PostLines episodeStatus="approved" posts={posts} accounts={[connected]} canReview={true} editing={null} actions={postActions} {...extra} />);
const accounts = (rows: readonly SocialPlatformView[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(
  <AccountsSection rows={rows} isOwner={true} confirm={null} actions={accountActions} {...extra} />);

describe("the Accounts section (Requirements 1.1, 1.7, 1.8, 2.5, 3.2, 3.3, 9.1)", () => {
  it("shows Not connected with Connect, and folds what Instagram needs with its link and date", () => {
    const html = accounts([row()]);
    for (const text of ["Accounts", "Instagram", "Not connected", ">Connect<", "What Instagram needs", "Business or Creator", "Meta does not charge",
      "https://developers.facebook.com/docs/instagram", "Checked on 2026-11-21"]) {
      expect(html, text).toContain(text);
    }
    expect(html).not.toMatch(/guarantee|will be public/iu);
  });

  it("says Not available on this server and offers no Connect when the Platform is not set up", () => {
    const html = accounts([row({ available: false })]);
    expect(html).toContain("Not available on this server");
    expect(html).not.toContain(">Connect<");
  });

  it("shows the account's name, its mode as two choices, and Disconnect for the owner", () => {
    const html = accounts([connected]);
    expect(html).toContain("moulder.at.home");
    expect(html).toContain("Ask me first");
    expect(html).toContain("Post automatically");
    expect(html).toMatch(/checked=""[^>]*\/>\s*Ask me first|name="mode-instagram" checked=""/u);
    expect(html).toContain(">Disconnect<");
    expect(html).toContain("Connect a different account");
  });

  it("asks before Auto: every finished episode will be posted without being asked, and none that exists is", () => {
    const html = accounts([connected], { confirm: { kind: "auto", platform: "instagram" } });
    expect(html).toContain("Every finished episode will be posted to moulder.at.home without being asked.");
    expect(html).toContain("Episodes that already exist are not posted because of this.");
    expect(html).toContain(">Cancel<");
    expect(html).not.toContain(">Disconnect<");
  });

  it("asks before Disconnect and before replacing an account", () => {
    expect(accounts([connected], { confirm: { kind: "disconnect", platform: "instagram" } })).toContain("posts waiting or queued are cancelled");
    expect(accounts([connected], { confirm: { kind: "replace", platform: "instagram" } })).toContain("replaces the login for moulder.at.home");
  });

  it("shows Needs reconnecting in red text with Connect again, and keeps the mode", () => {
    const html = accounts([row({ account: { id: "a1", name: "moulder.at.home", mode: "auto", status: "needs_reconnect" } })]);
    expect(html).toContain("Needs reconnecting");
    expect(html).toContain("form-error");
    expect(html).toContain("Connect again");
  });

  it("gives a member who is not the owner the rows and the mode and no button or choice that changes anything", () => {
    const html = accounts([connected], { isOwner: false });
    expect(html).toContain("moulder.at.home");
    expect(html).toContain("Ask me first");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
    expect(accounts([row()], { isOwner: false })).not.toContain("<button");
  });

  it("says which accounts are set to Auto, in place of the old sentence", () => {
    expect(postsLine([connected])).toBe("Posts go out only to accounts you set to Auto, or that you approve.");
    expect(postsLine([row({ account: { id: "a1", name: "moulder.at.home", mode: "auto", status: "connected" } })]))
      .toBe("Posts go out only to accounts you set to Auto (Instagram: moulder.at.home), or that you approve.");
    expect(postsLine([])).not.toContain("Nothing is posted for you");
  });
});

describe("the post lines (Requirements 4.5, 5.4, 6.6, 8.1 to 8.7, 10.3)", () => {
  it("shows a waiting post with its caption, Post now, Edit and Don't post", () => {
    const html = lines([post()]);
    for (const text of ["Instagram", "moulder.at.home", "Waiting for you", "A deer came to the window.", "#DeadReckoning", ">Post now<", ">Edit<", "Don&#x27;t post", "data-state=\"waiting\""]) {
      expect(html, text).toContain(text);
    }
  });

  it("says Approve and post on a Draft", () => {
    expect(lines([post()], { episodeStatus: "draft" })).toContain(">Approve and post<");
    expect(lines([post()], { episodeStatus: "draft" })).not.toContain(">Post now<");
  });

  it("shows the edit box with the characters left, and refuses Save over the limit", () => {
    const editing: PostEdit = { postId: "p1", caption: "A deer.", hashtags: "#a #b" };
    const html = lines([post()], { editing });
    expect(html).toContain("<textarea");
    expect(html).toContain(`${2200 - "A deer.\n\n#a #b".length} of 2200 characters left`);
    expect(html).not.toContain("disabled");
    const over = lines([post()], { editing: { ...editing, caption: "x".repeat(2300) } });
    expect(over).toContain("characters over the limit of 2200");
    expect(over).toContain("disabled");
  });

  it("shows a sending post as Sending, with nothing to approve", () => {
    for (const state of ["queued", "posting"] as const) {
      const html = lines([post({ state })]);
      expect(html).toContain("Sending");
      expect(html).not.toContain(">Post now<");
    }
  });

  it("shows a posted post with its link, and makes no claim that it is public or live", () => {
    const html = lines([post({ state: "posted", postUrl: "https://www.instagram.com/reel/ABC123/", visibilityNote: "Instagram shows it only to people with a role on the app." })]);
    expect(html).toContain("Posted");
    expect(html).toContain("href=\"https://www.instagram.com/reel/ABC123/\"");
    expect(html).toContain("Instagram shows it only to people with a role on the app.");
    expect(html.replace(/people with a role on the app/gu, "")).not.toMatch(/\bpublic\b|\blive\b|followers/iu);
    expect(html).not.toContain("Try again");
  });

  it("shows a posted post with no link when Instagram gave none", () => {
    const html = lines([post({ state: "posted" })]);
    expect(html).toContain("Posted");
    expect(html).not.toContain("<a ");
  });

  it("shows a failed post with its reason and Try again", () => {
    const html = lines([post({ state: "failed", failureReason: "Instagram is busy or limiting requests: try later" })]);
    expect(html).toContain("Failed");
    expect(html).toContain("Instagram is busy or limiting requests: try later");
    expect(html).toContain(">Try again<");
  });

  it("shows Needs reconnecting with a link to Accounts on a waiting or failed line", () => {
    for (const state of ["waiting", "failed"] as const) {
      const html = lines([post({ state, accountStatus: "needs_reconnect", failureReason: state === "failed" ? "This account needs to be connected again." : null })]);
      expect(html, state).toContain("Needs reconnecting");
      expect(html, state).toContain("href=\"#episodes\"");
    }
    expect(lines([post({ state: "posted", accountStatus: "needs_reconnect" })])).not.toContain("Needs reconnecting");
  });

  it("links to Accounts by the Episodes tab's own address, so the tab opens and the section is there", () => {
    expect(ACCOUNTS_LINK).toBe("#episodes");
    expect(WORLD_TABS.map((tab) => tab.id)).toContain(ACCOUNTS_LINK.slice(1));
    expect(lines([post({ accountStatus: "needs_reconnect" })])).toContain(`href="${ACCOUNTS_LINK}"`);
    expect(accounts([connected])).toContain('id="social-accounts"');
  });

  it("words the button Don't post with a straight apostrophe", () => {
    expect(lines([post()])).toContain(">Don&#x27;t post<");
    expect(lines([post({ state: "queued" })])).toContain(">Don&#x27;t post<");
  });

  it("shows every member a line for each post, a cancelled one included", () => {
    const all = [post({ id: "a", state: "posted" }), post({ id: "b", state: "cancelled" }), post({ id: "c", state: "failed", failureReason: "no" })];
    for (const canReview of [true, false]) {
      const html = lines(all, { canReview, accounts: [] });
      expect(html.match(/<li /gu), String(canReview)).toHaveLength(3);
      expect(html, String(canReview)).toContain("Cancelled");
    }
    expect(lines(all, { canReview: false, accounts: [] })).not.toContain("<button");
  });

  it("shows a cancelled post as Cancelled to a Reviewer, with no button", () => {
    const html = lines([post({ state: "cancelled" })], { accounts: [] });
    expect(html).toContain("Cancelled");
    expect(html).not.toContain("<button");
  });

  it("offers Post this episode for a connected account with no post, and not when it has one", () => {
    expect(lines([])).toContain("Post this episode to Instagram (moulder.at.home)");
    expect(lines([post()])).not.toContain("Post this episode");
    expect(lines([post({ state: "cancelled" })])).toContain("Post this episode");
    expect(lines([], { episodeStatus: "discarded" })).toBe("");
  });

  it("shows no line and no empty heading for an episode with no post and no account", () => {
    expect(lines([], { accounts: [] })).toBe("");
    expect(lines([], { accounts: [row()] })).toBe("");
  });

  it("gives a member who is not a Reviewer the lines and the links and no buttons", () => {
    const html = lines([post({ state: "posted", postUrl: "https://www.instagram.com/reel/ABC123/" }), post({ id: "p2", state: "waiting" }), post({ id: "p3", state: "failed", failureReason: "no" })], { canReview: false });
    expect(html).toContain("href=\"https://www.instagram.com/reel/ABC123/\"");
    expect(html).toContain("Waiting for you");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Post this episode");
  });
});

describe("what a public visitor sees", () => {
  it("sees no account, no post and no button in the public episode list", () => {
    const html = renderToStaticMarkup(<PublicEpisodes episodes={[{ id: "e1", dayNumber: 6, title: "The Deer Question", summary: "A deer.", status: "approved", localDate: "2026-11-20", seconds: 30 }]} empty="None" />);
    expect(html).toContain("The Deer Question");
    expect(html).not.toMatch(/Instagram|Accounts|Post now|Connect|moulder/u);
  });
});

describe("the callback screen and its address (Requirements 1.3 to 1.5)", () => {
  const environmentId = "7f500000-0000-4000-8000-000000000a01";
  const state = `${Buffer.from(JSON.stringify({ environmentId, platform: "instagram" })).toString("base64url")}.signature`;

  it("sends the code with the state, or the Platform's refusal with the state, and a plain message for a state that names no World", () => {
    expect(callbackRequest(`?code=abc&state=${state}`)).toEqual({ environmentId, body: { code: "abc", state } });
    expect(callbackRequest(`?error=access_denied&error_description=The+user+denied+your+request&state=${state}`))
      .toEqual({ environmentId, body: { error: "access_denied", errorDescription: "The user denied your request", state } });
    expect(callbackRequest("?code=abc&state=nope")).toEqual({ message: "That sign-in is not valid or has run out. Start again from Connect." });
    expect(callbackRequest("")).toEqual({ message: "That sign-in is not valid or has run out. Start again from Connect." });
  });

  it("is its own address, for the Platform it names", () => {
    expect(routeFor("/social/instagram/callback")).toBe("/social/instagram/callback");
    expect(routeFor("/social/instagram/callback/")).toBe("/social/instagram/callback");
    expect(socialCallbackOf("/social/instagram/callback")).toBe("instagram");
    expect(socialCallbackOf("/world")).toBeNull();
    expect(routeFor("/social/instagram")).toBe("/");
  });

  it("finds the World to return to from the state, and nothing from a state that is not one", () => {
    expect(stateWorld(state)).toBe(environmentId);
    for (const bad of ["", "nope", "e30.x", `${Buffer.from(JSON.stringify({ environmentId: "x" })).toString("base64url")}.s`]) expect(stateWorld(bad)).toBeNull();
  });

  it("says it is finishing while signed in, and sends nothing when signed out", () => {
    const html = (signedIn: boolean, signedOut: boolean) => renderToStaticMarkup(
      <SocialCallback platform="instagram" search={`?code=abc&state=${state}`} signedIn={signedIn} signedOut={signedOut} />);
    expect(html(true, false)).toContain("Finishing the connection");
    expect(html(false, true)).toContain("Sign in to finish connecting your account");
    expect(html(false, true)).not.toContain("Finishing the connection");
  });
});

describe("what the owner's yes does after a question", () => {
  const autoRow = row({ account: { id: "a1", name: "moulder.at.home", mode: "ask", status: "connected" } });
  it("sets Auto, deletes the account, or starts the sign-in again, for that account only", () => {
    expect(confirmedStep({ kind: "auto", platform: "instagram" }, [autoRow])).toEqual({ kind: "mode", accountId: "a1", mode: "auto" });
    expect(confirmedStep({ kind: "disconnect", platform: "instagram" }, [autoRow])).toEqual({ kind: "disconnect", accountId: "a1" });
    expect(confirmedStep({ kind: "replace", platform: "instagram" }, [autoRow])).toEqual({ kind: "connect", platform: "instagram" });
  });
  it("does nothing when nothing is asked, or the account is gone", () => {
    expect(confirmedStep(null, [autoRow])).toBeNull();
    expect(confirmedStep({ kind: "auto", platform: "instagram" }, [row()])).toBeNull();
    expect(confirmedStep({ kind: "auto", platform: "threads" }, [autoRow])).toBeNull();
  });
});

describe("small rules", () => {
  it("counts characters as the server does: caption, a blank line, hashtags", () => {
    expect(charsLeftOf("Hello", [], 100)).toBe(95);
    expect(charsLeftOf("Hello", ["#a", "#b"], 100)).toBe(100 - "Hello\n\n#a #b".length);
    expect(charsLeftOf("", ["#a"], 10)).toBe(8);
    expect(charsLeftOf("🦌🦌", [], 10)).toBe(8);
  });

  it("reads hashtags typed with spaces or commas", () => {
    expect(hashtagsFrom("#a, #b  #c")).toEqual(["#a", "#b", "#c"]);
    expect(hashtagsFrom("")).toEqual([]);
  });

  it("polls faster while a post is on its way out", () => {
    const episode = (state: PostView["state"]): EpisodeView => ({
      id: "e", localDate: "2026-11-20", dayNumber: 6, status: "approved", title: "t", summary: "s", postText: null, seconds: 30, statusReason: null,
      hasVideo: true, updatedAt: "2026-11-21T00:00:00.000Z", posts: [post({ state })],
    });
    expect(postsInFlight([episode("queued")])).toBe(true);
    expect(postsInFlight([episode("posting")])).toBe(true);
    expect(postsInFlight([episode("posted"), episode("waiting")])).toBe(false);
    expect(postsInFlight(undefined)).toBe(false);
  });
});
