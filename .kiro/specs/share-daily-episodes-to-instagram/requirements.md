# Requirements Document

## Introduction

A Daily Episode is finished, reviewed in the web app, and then goes nowhere. The owner downloads the MP4, copies the caption by hand and posts it, every day. The Episodes list even says "Nothing is posted for you." The episode is the thing people follow, so getting it out should take one press, or none.

This story lets the owner connect the World's own Instagram account and post each Daily Episode to it as a Reel. Instagram is the first Platform; Threads, X, YouTube and TikTok are later stories in the same epic, and each adds one Platform to what this story builds. The owner chooses **Ask** (a finished episode waits for the owner's approval) or **Auto** (it is posted as soon as it is finished). Each post gets a caption and hashtags drafted from the episode and cut to fit the Platform, which the owner can edit before approving. Each episode shows where it was posted, with a link to the post, or why a post failed, and a failed post can be tried again. The login is kept per World and is never shown again after it is saved; the owner can disconnect the account at any time. Setup tells the owner what Instagram needs before it allows posting.

The story is in the epic [Feed Management](../../../docs/epics/feed-management.md). It builds on the Daily Episode pipeline built under the frozen Dead Reckoning spec (Requirements 21.1 to 21.9), which it does not redesign. What an episode tells is now the story [Episodes tell the World's story](../episodes-tell-the-world-s-story/requirements.md), which replaces Requirements 21.1, 21.2, 21.4 and 21.5. A post still takes its caption and hashtags from the episode's post text, so that story changes nothing here.

This story replaces **Dead Reckoning Requirement 21.8**: "WHEN a draft is ready, THE World_Page SHALL let the owner watch, download, approve, regenerate, or discard it, and THE Dead_Reckoning_System SHALL NOT publish an episode automatically." Requirement 6 below restates it in full: the owner still watches, downloads, approves, regenerates and discards a draft, and nothing is published unless the owner connected that account and chose Auto for it, or approved that post. The "Replaced requirements" table in the frozen spec gets one row for 21.8.

## Scope

This story includes:

- connecting and disconnecting the World's Instagram account;
- storing each login encrypted, per World, and never sending it to a browser;
- the Ask or Auto choice for each account;
- a post for each connected account when an episode is finished: its caption, hashtags and format, its edit, its approval, its attempt and its result;
- the episode list showing each post's state and link, with Try again on a failed post;
- what the Platform needs from the owner, said at setup;
- Platform data and an adapter shape that a later story extends with one more Platform.

This story excludes:

- any change to how an episode is planned, voiced, rendered or approved as an episode (Requirements 21.3, 21.6, 21.7 and 21.9 stand, and Episodes tell the World's story owns 21.1, 21.2, 21.4 and 21.5);
- posting anything that is not a finished Daily Episode, such as stills, clips or Channel lines;
- reading anything back from a platform: comments, counts, followers;
- scheduling a post for a later time, and posting one episode to one account more than once;
- deleting a post from a platform;
- accounts that belong to a person other than the World's owner, and a shared account used by many Worlds;
- Threads, X, YouTube and TikTok. Each is its own later story in the epic, with its own rules (such as per-post choices, other ways of counting characters, or uploads instead of links);
- running an Animates app review for any platform. That is the owner's step (task 7).

## Glossary

- **Social_Account**: One connected account on one platform, belonging to one World.
- **Platform**: A social network that Animates can post to. In this story, only `instagram`.
- **Post_Mode**: `ask` or `auto`, set per Social_Account.
- **Episode_Post**: One attempt to post one episode to one Social_Account, with its caption, hashtags, format, state and result.
- **Post_State**: One of `waiting` (needs the owner's approval), `queued` (will be sent), `posting`, `posted`, `failed`, `cancelled`.
- **Post_Format**: What the Platform calls the video. For Instagram, `reel`.
- **Platform_Needs**: The plain list, for one Platform, of the account type and app approval its API asks for before it allows posting.
- **Credential**: What Animates holds to post as a Social_Account: an access token, a refresh token, and when they expire.
- **Owner**: The World's administrator. **Reviewer**: the World's administrator or an operator, as for episode review today.
- **Episode**, **Daily_Episode**, **Draft**: As in the frozen spec and the Episodes list. A Draft is an episode whose status is `draft`.

## Requirements

### Requirement 1: Connect a World's own account

**User Story:** As an owner, I want to connect my World's account on a platform, so that its episodes can reach the people who follow it there.

#### Acceptance Criteria

1. THE Episodes page SHALL show an Accounts section to the Owner with one row for each Platform (in this story, Instagram), each saying "Not connected" or the connected account's name.
2. WHEN the Owner presses Connect on a Platform, THE system SHALL show that Platform's Platform_Needs first and then send the Owner to the Platform's own sign-in and consent page, and SHALL ask the Platform for the permission to post video and no other.
3. WHEN the Platform sends the Owner back with consent, THE system SHALL save the Credential for that World and Platform, read the account's display name from the Platform, and show the row as connected with that name.
4. THE system SHALL check that the return belongs to a sign-in this Owner started, for this World and Platform, within 10 minutes, and that it has not been used before. THE system SHALL refuse any other return with a plain message and save nothing.
5. IF the Platform refuses consent or the account is of a type the Platform does not allow to post, THEN THE row SHALL stay "Not connected" and SHALL say why in the Platform's own words where it gives them and otherwise in plain words, and nothing SHALL be saved.
6. A World SHALL have at most one Social_Account on each Platform. WHEN the Owner connects a Platform that is connected, THE new account SHALL replace the old Credential after the Owner confirms, and the old account's Episode_Posts SHALL be kept.
7. A Member who is not the Owner SHALL see the Accounts section's rows and Post_Modes and no button that connects, changes or disconnects an account. A public visitor SHALL NOT see the section.
8. WHEN a Platform is not set up on this server, THE row SHALL say "Not available on this server" and SHALL NOT offer Connect.

### Requirement 2: Logins are kept per World and never shown again

**User Story:** As an owner, I want my account logins kept safe and removable, so that connecting an account does not put it at risk.

#### Acceptance Criteria

1. THE system SHALL store each Credential encrypted, in the World's own records, and SHALL read it only to post as that account or to refresh it.
2. NO API response, page, log line, error message, Channel message, model request or MCP tool SHALL contain a Credential, any part of it, or the Platform's client secret. An error from a Platform SHALL have any such value removed before it is stored or shown.
3. THE database SHALL refuse to give a Credential to any signed-in user and any browser session. Only the posting worker, acting for that World, SHALL be able to read it.
4. THE worker SHALL refresh a Credential before it expires, and SHALL save the new Credential. It SHALL refresh before posting when the access token has expired or will within 5 minutes, and SHALL also refresh on a regular check, without waiting for a post, when the Platform's rules say a login must be renewed ahead of its expiry. A Credential that can be refreshed SHALL NOT be allowed to expire only because no episode was posted for a while.
5. IF the Platform says the login is no longer valid (revoked, expired past refreshing, or consent withdrawn), THEN THE Social_Account SHALL become "Needs reconnecting", its waiting posts SHALL stay as they are, a queued post SHALL fail as Requirement 7.11 says, and the row SHALL tell the Owner to connect it again. A temporary failure, such as a rate limit, a timeout or a Platform server error, SHALL NOT make an account "Needs reconnecting".
6. WHEN the Owner presses Disconnect and confirms, THE system SHALL delete the Credential, ask the Platform to revoke it where the Platform offers that, mark the account "Not connected", and SHALL cancel its waiting and queued posts. Posted and failed Episode_Posts SHALL be kept, with their links.
7. THE database SHALL keep each World's Social_Accounts and Episode_Posts private to that World under row-level security, as every other World record is.
8. THE stored Credential SHALL name the key it was sealed with, so that a new key can be added later without losing logins sealed with the old one.

### Requirement 3: Ask or Auto for each account

**User Story:** As an owner, I want to decide for each account whether episodes are posted for me or wait for me, so that I give away only as much control as I want.

#### Acceptance Criteria

1. EACH Social_Account SHALL have one Post_Mode, `ask` or `auto`. A newly connected account SHALL be `ask`.
2. THE Accounts section SHALL show each connected account's Post_Mode as one control, worded "Ask me first" and "Post automatically", and the Owner SHALL be able to change it at any time.
3. WHEN the Owner changes a Post_Mode to `auto`, THE system SHALL say in a confirmation what will happen: every finished episode will be posted to that account without being asked. It SHALL NOT post any episode that already exists because of the change.
4. WHEN the Owner changes a Post_Mode to `ask`, THE system SHALL leave `queued` posts to be sent and SHALL make every later post wait for approval.
5. A Post_Mode SHALL apply to an Episode_Post when the post is created (Requirement 4.1) and SHALL NOT change the state of a post that exists.
6. A Social_Account that is "Needs reconnecting" SHALL keep its Post_Mode.

### Requirement 4: A post for each account when an episode is finished

**User Story:** As an owner, I want each finished episode to get a post for each connected account, so that I see what would go out and where.

#### Acceptance Criteria

1. WHEN an episode becomes a Draft, THE system SHALL create one Episode_Post for each Social_Account that is connected or "Needs reconnecting" in that World, once, in the same transaction that finishes the episode. An episode that fails or is skipped SHALL create none.
2. EACH Episode_Post SHALL start `waiting` when its account's Post_Mode is `ask` and `queued` when it is `auto`, and SHALL carry its caption, hashtags and Post_Format drafted by Requirement 5.
3. A regenerated episode keeps its record: the same episode goes back to rendering and becomes a Draft again. WHEN it is regenerated, THE system SHALL cancel its `waiting`, `queued` and `failed` posts, because they were drafted for the old video. WHEN it becomes a Draft again, THE system SHALL create a new Episode_Post for each account that has no `posted` or `posting` post for it. A `posted` or `posting` post SHALL NOT be touched, and its account SHALL get no second post: the post already on the Platform keeps the earlier video.
4. WHEN an episode is discarded, THE system SHALL cancel its `waiting` and `queued` posts.
5. WHEN an account is connected after an episode was finished, THE Owner SHALL be able to press "Post this episode" on that Draft or approved episode for that account, and THE system SHALL create the Episode_Post as `waiting`. The system SHALL NOT create it by itself.
6. THE system SHALL NOT keep more than one Episode_Post that is not `cancelled` for the same episode and Social_Account.
7. THE Episode_Post SHALL record which Social_Account row it was made for, so that its history survives the account being disconnected.
8. A Reviewer SHALL be able to approve a `waiting` post. WHEN the episode is still a Draft, approving the post SHALL also approve the episode, in the same transaction, and the button SHALL say so. An Episode_Post for an `auto` account SHALL NOT need the episode to be approved first, because Auto is the Owner's standing approval for that account.

### Requirement 5: A caption and hashtags for each platform

**User Story:** As an owner, I want a ready caption and the right hashtags for each platform, so that I only edit what I want to change.

#### Acceptance Criteria

1. THE system SHALL draft each Episode_Post's caption and hashtags from the episode's `postText`, which the episode pipeline already writes (frozen Requirement 21.6), without a new model call.
2. THE caption SHALL be cut at a word boundary to the Platform's length limit with the hashtags counted in, and SHALL NOT cut a hashtag in two. THE limit for each Platform, and its hashtag limit where it has one, SHALL be kept in one table in code that names them.
3. THE system SHALL set the Post_Format for each Platform as the Glossary lists.
4. THE Owner SHALL be able to edit a `waiting` post's caption and hashtags, and SHALL see how many characters the Platform allows and how many are left. A caption over the limit SHALL be refused with a plain message and SHALL NOT be saved.
5. A `queued`, `posting`, `posted` or `cancelled` post SHALL NOT be editable. A `failed` post SHALL be editable before it is tried again.
6. WHEN the owner writes no hashtags and the episode has none, THE post SHALL carry none. THE system SHALL NOT invent hashtags the episode did not draft. An owner who wants `#KiroweenHackathon26` adds it in the edit, as the Daily Episodes guide says.
7. THE caption and hashtags SHALL NOT carry any claim that the characters are conscious hardware, or any label that the episode is fiction (Daily Episodes ground rule: no disclaimers on the characters). They are the episode's own words.

### Requirement 6: What goes out, and what never does

**User Story:** As an owner, I want nothing posted that I did not allow, so that I can trust the feature with my accounts.

#### Acceptance Criteria

1. THE system SHALL post a Daily_Episode to a Social_Account only when its Episode_Post is `queued`, and a post becomes `queued` only when the account's Post_Mode was `auto` when the post was created, or a Reviewer approved that post, or a Reviewer pressed Try again on it.
2. THE system SHALL post only the finished MP4 of that episode and its caption and hashtags. It SHALL NOT post any other media, and SHALL NOT alter the video.
3. THE owner SHALL still be able to watch, download, approve, regenerate or discard an episode as today (frozen Requirement 21.8's first half).
4. WHEN an episode is discarded before a post is sent, THE system SHALL NOT send that post.
5. THE system SHALL keep to what the Platform's terms and its app approval allow. Where a Platform keeps posts private until its app is approved, THE Episode_Post SHALL say so on its result and SHALL NOT describe the post as public.
6. THE Episodes page text "Nothing is posted for you." SHALL be replaced by text that says which accounts, if any, are set to Auto.

### Requirement 7: Sending a post, and what happens when it goes wrong

**User Story:** As an owner, I want each post sent once and its result told truthfully, so that I know where the episode is and what to do about a failure.

#### Acceptance Criteria

1. WHEN a post is `queued`, THE worker SHALL send it as a unit of pending work in PostgreSQL, outside the web request, and SHALL move it to `posting` while it does. Sending a post SHALL NOT hold up the worker's other work, for any World, for longer than one call to the Platform.
2. THE worker SHALL give the Platform the episode video from the private bucket as a link that stays valid long enough for the Platform to fetch it and expires afterwards. THE link SHALL NOT be stored or shown.
3. WHEN the Platform accepts the post, THE Episode_Post SHALL become `posted`, with the time and the link to the post where the Platform gives one.
4. WHEN the Platform needs time to process the video, THE worker SHALL check back on it as separate short units of work, for up to 10 minutes, and SHALL then mark the post `failed` with "Still processing at the platform after 10 minutes" if it is not done. The worker SHALL NOT wait for the Platform inside one unit of work.
5. IF the Platform refuses or the call fails, THEN THE Episode_Post SHALL become `failed` and SHALL say why in plain words, with the Platform's reason where it gives one and any secret removed.
6. THE worker SHALL NOT retry a failed post by itself.
7. WHEN the Owner or a Reviewer presses Try again on a `failed` post, THE system SHALL make it `queued` and count the attempt.
8. WHEN a post is `posting` and no worker is still working on it (its unit of work ended without a result, or its claim ran out), THE system SHALL mark that post `failed` with "Interrupted before the result was known. Check the account before trying again." It SHALL NOT send it again by itself, because the Platform may already have it. A new container starting during a deploy SHALL NOT mark failed a post that a running container is still sending.
9. THE system SHALL record on an Episode_Post the number of attempts, and when each attempt began and ended.
10. A post that is `posted` SHALL NOT be sent again, and Try again SHALL NOT be offered on it.
11. WHILE a Social_Account is "Needs reconnecting" or "Not connected", THE worker SHALL NOT send its posts, and a `queued` post SHALL become `failed` with "This account needs to be connected again."

### Requirement 8: Where an episode went

**User Story:** As an owner, I want each episode to show where it was posted and what happened, so that I do not have to open the app to find out.

#### Acceptance Criteria

1. EACH episode in the Episodes list SHALL show one line for each Episode_Post: the Platform, the account name, the state in plain words ("Waiting for you", "Sending", "Posted", "Failed", "Cancelled") and the time of the last change.
2. A `posted` line SHALL link to the post on the Platform where there is a link. A `failed` line SHALL show its reason and Try again for a Reviewer.
3. A `waiting` line SHALL show its caption and hashtags with Edit and "Post now" for a Reviewer, and "Don't post" which cancels it. On a Draft, the button SHALL say "Approve and post" (Requirement 4.8).
4. THE list SHALL update while a post is `queued` or `posting`, as it does while an episode renders.
5. A Member who is not a Reviewer SHALL see the lines and links and none of the buttons. A public visitor SHALL see only an approved episode as today, and SHALL NOT see an Episode_Post.
6. WHEN an episode has no Episode_Post, THE list SHALL show no line and no empty heading.
7. A Credential's state "Needs reconnecting" SHALL show on each of that account's `waiting` or `failed` lines, with a link to the Accounts section.

### Requirement 9: What each platform needs

**User Story:** As an owner, I want to be told what each platform asks of me before I connect, so that I do not spend an afternoon on an account that cannot post.

#### Acceptance Criteria

1. FOR each Platform, THE Accounts section SHALL show its Platform_Needs before Connect: the account type the platform requires for posting video, the app approval or review its API asks for, and any charge the Platform makes for posting through its API, in plain words with a link to the Platform's own page for it.
2. THE Platform_Needs SHALL be written as data in one place in code, so that a change in a platform's rules is one edit, and SHALL carry the date it was last checked.
3. THE Platform_Needs SHALL NOT promise that a post will be public. Where a Platform keeps unapproved apps' posts private or limited, THE Platform_Needs SHALL say so.
4. WHEN a Platform returns that the app is not approved for posting, THE failed post SHALL say that, and SHALL point to the Platform_Needs.

### Requirement 10: Honest records

**User Story:** As a maker, I want the record of what was posted to be true, so that I can learn from each run.

#### Acceptance Criteria

1. THE Episode_Post SHALL say `posted` only after the Platform accepted the post. A request that was sent and not answered SHALL be `failed` with that said, not `posted`.
2. THE system SHALL NOT show a link it did not receive from the Platform.
3. THE Episodes list SHALL NOT claim a post is public, live or visible to followers. It says "Posted", and where Requirement 6.5 applies, what the Platform said about visibility.
4. Posting to a Platform SHALL NOT change the episode's plan, video, status or text.
5. A World with no Social_Account SHALL behave as it does today, and every existing episode test SHALL pass unchanged.
