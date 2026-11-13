---
name: good-vibes
description: Bring the specs up to date with the small changes made while iterating. Use only when the user asks for it, for example to sync GoodVibes, update the specs from recent changes, or catch the requirements up with the code. Also use to set up GoodVibes capture in a project.
---

# GoodVibes

Once a spec is built and people can see the result, plans change. They ask for a small change here and another there, and the requirements quietly fall behind. That is a normal way to work, and GoodVibes supports it instead of fighting it.

A code change alone cannot tell a changed requirement from drifted code. The request that led to the change can. GoodVibes captures each request in the background as it is made. This skill runs only when the user asks, once their work is finished and ready, and turns the requests that changed what the product does into reviewed spec updates.

The requests live in `.goodvibes/inbox.jsonl`, one JSON object per line with at least `time` and `prompt`, and usually `commit` and `source`. The folder holds raw chat, so it is never committed.

## Sync

Do this in the current session. Never start a new session or workflow for it.

### 1. Gather the requests

- Read `.goodvibes/synced-through`, which holds the time of the last request already synced. If it does not exist, every request is new.
- Read the requests in `.goodvibes/inbox.jsonl` that are newer than that time.
- If there are none, say so and stop.

### 2. Drop the noise

Set aside requests whose work is not finished. A request is finished once the work it led to is committed. Anything about uncommitted changes, or about a spec that is still being written (untracked, or with uncommitted edits), is work in progress: leave it unsynced and say how many you left, so a later sync picks it up.

Also set aside, without discussion, requests that cannot change what the product does: approvals and replies such as "yes" or "go ahead", questions that were only answered, requests about this sync or about tooling, and anything later reverted by another request. Count them; you will report the number.

### 3. See what changed

- Find the earliest `commit` among the remaining requests. Run `git log --oneline <commit>..HEAD` and `git diff --stat <commit>`, and `git status --short` for uncommitted work. If there is no commit, use the time of the earliest request with `git log --since`.
- Match each request to the change that carried it out. Read the relevant part of a diff only when the summary does not settle what happened.

### 4. Sort each request

Put each remaining request in exactly one group:

- **Requirement changed:** a user would now see behaviour that the spec describes differently.
- **New requirement:** a user would see behaviour that no spec describes.
- **Within the spec:** polish, wording, layout or an implementation detail that leaves every requirement true as written.
- **Brought the code back to the spec:** a fix that makes the code match what is already written.
- **Not carried out:** asked for, but the code does not show it. Say so plainly; do not change a spec for it.

### 5. Find the owning spec

For each change in the first two groups, find the one spec whose requirements cover it, using `docs/epics/` and `.kiro/specs/`.

- If that spec is marked frozen, do not edit it. Check its "Replaced requirements" table. If a story already owns the requirement, that story is the owner. If not, the change needs a story: propose adding it to a planned or in-progress story in the right epic, or a new one, following the `story` skill's rules for replacing requirements.
- If two specs could own it, ask the user which one does.

### 6. Propose, then wait

Show the user one proposal, grouped by spec. For each change:

- The request, quoted briefly, with its time.
- What the code now does, with the commit.
- The exact edit: the acceptance criterion as it reads now and as it would read, in the spec's own style, or the new criterion. Add the tasks to tick or to add.

Then list the requests that need no spec change, one line each with its group, and the number of requests set aside as noise.

Ask the user to approve all, approve some, or revise. Do not edit any spec before they answer.

### 7. Apply what was approved

- Edit the acceptance criteria in place. Keep the spec's numbering and format.
- At the end of that spec's `requirements.md`, add a row to a "Changes from iteration" section, creating it the first time:

  ```markdown
  ## Changes from iteration

  Requirements updated by GoodVibes from requests made while building.

  | Date | Requirement | Change | Request | Commit |
  |---|---|---|---|---|
  ```

  Keep the request to a short quote of at most fifteen words. If it contains a secret, personal data or anything the user would not want in the repository, paraphrase it instead.
- Tick the tasks the change completed. Add a task, already ticked, for work that was done but never planned, ending with `(added by GoodVibes)`.
- If a change alters the design, add a short dated note to `design.md` where it applies. Do not rewrite the design.

### 8. Mark the sync

Write to `.goodvibes/synced-through` the time of the newest request you considered, including those set aside as noise or not approved. Stop before the first request left unsynced as work in progress, so it is considered again next time. Report what changed in each spec, what was declined, and how many requests were noise.

## Set up capture

If the user asks to set up GoodVibes, or `.goodvibes/inbox.jsonl` does not exist when they ask to sync:

1. Add `.goodvibes/` to `.gitignore` if it is not there.
2. If `.kiro/hooks/` has no hook that writes to `.goodvibes/inbox.jsonl`, offer to create `.kiro/hooks/good-vibes.json` with this content. It is a shell command, so it uses no credits, and it needs Node.js:

   ```json
   {
     "version": "v1",
     "hooks": [
       {
         "name": "GoodVibes capture",
         "description": "Save each request to .goodvibes/inbox.jsonl, which git ignores, so a later sync can bring the specs up to date. No credits, no wait.",
         "trigger": "UserPromptSubmit",
         "action": {
           "type": "command",
           "command": "node -e \"const fs=require('fs'),cp=require('child_process');const p=process.env.USER_PROMPT||'';if(p.trim()){let c=null;try{c=cp.execSync('git rev-parse --short HEAD',{stdio:['ignore','pipe','ignore']}).toString().trim()}catch{}fs.mkdirSync('.goodvibes',{recursive:true});fs.appendFileSync('.goodvibes/inbox.jsonl',JSON.stringify({time:new Date().toISOString(),source:'kiro',commit:c,prompt:p})+'\\n')}\""
         },
         "timeout": 5
       }
     ]
   }
   ```

3. Tell the user that capture starts with the next request, and that GoodVibes never runs on its own: when a piece of work is finished, they type `/good-vibes` to bring the specs up to date.

## Rules

- Never edit a spec before the user approves the proposal.
- Never commit `.goodvibes/`, and never copy its contents anywhere except as the short quotes in step 7.
- A requirement lives in exactly one spec. Never describe the same behaviour in two places.
- Prefer fewer, accurate spec changes over many small ones. When unsure whether something changed a requirement, list it under "Within the spec" and say why.
