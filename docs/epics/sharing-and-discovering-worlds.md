# Sharing and Discovering Worlds

Status: proposed, after the hackathon

## The epic

Sharing and Discovering Worlds is for makers who want others to watch what their crew gets up to, and for people who come to Animates to find Worlds worth following. An owner chooses whether their World is private, open to anyone with its link, or listed for everyone, and decides exactly what visitors see. Owners can invite people to watch or help run a World. Visitors browse public Worlds as picture cards, search them, like the ones they enjoy, and see the liveliest first.

It matters after the hackathon, once makers other than the owner create Worlds. Today exactly one World is public, the showcase set in the deploy, and every other World is visible only to its members, with no way to invite anyone or find another World. The epic is done when an owner can share a World on their own terms, and a visitor can find, watch and like public Worlds without ever seeing anything the owner kept private.

## Not in this epic

- Making a World public by default, or showing anything from a World before its owner has chosen to share it.
- Visitors speaking in the Channel, approving actions or changing anything. Visitors watch.
- Comments, direct messages, follows with notifications, or a feed across Worlds.
- Paid features, billing, or a marketplace.
- Opening Dead Reckoning to the public, which is World Management's story "Prepare the cottage World for launch".

## Builds on

- [World Management](world-management.md): the one World page at `/worlds/<slug>`, its read-only view for visitors, and the showcase World.
- [Keeping Worlds Private](keeping-worlds-private.md): tenant boundaries and private media, which every story here keeps.
- [The Animates Look](animates-look.md): the World cards on My worlds, reused for public Worlds.

## Stories

- Choose who can see a World — unplanned. Each World is private, unlisted (anyone with the link can watch) or public (also listed), set by its owner and private by default. Visitors get the existing read-only view. Before a World leaves private, its owner chooses what visitors see, such as Channel text, camera stills only after the owner approves each one, and never door, lock or alarm events, and the server enforces that choice for every visitor. Replaces the deploy setting that names the one showcase World.
- Invite people to a World — unplanned. An owner shares an invitation link that adds someone as a viewer or an operator, and can see and remove each member. Today a membership covers the whole Organization, so some policies let a person see every World in it: agent connections, their credentials, permissions and security events, and which Worlds a background agent or Gateway serves. Before anyone can join one World without the whole Organization, those policies must check the World. The isolation suite lists them under `organizationScopeForPeople` in `packages/postgres/src/world-isolation-manifest.ts`.
- A page of public Worlds — unplanned. Public Worlds as picture cards, searchable by name and what's there, with each World's own painted picture.
- Like and rank Worlds — unplanned. A signed-in maker can like a public World. The Worlds page sorts by likes and by what is lively now, such as recent Channel activity and new episodes, with limits so likes can't be faked in bulk.
- Report and hide Worlds — unplanned. Anyone can report a public World, and Animates can hide one while the report is looked into.
