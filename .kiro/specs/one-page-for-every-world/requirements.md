# Requirements Document

Replaces dead-reckoning requirements 22.4.

## Introduction

One page for every World gives every World one address and one page. The address is short and readable, made from the World's name: `/worlds/dead-reckoning`, not a long identifier. Today a World has three pages: `/world` is the public showcase, `/my-worlds/:id` is the owner's page, and `/dead-reckoning` is an older Mission Control page for the cottage. The owner's page already has the Channel, Mates and devices, episodes, approvals, setup and settings. The public page shows the same things in a different layout with no tabs.

This story merges them. The page at `/worlds/<slug>` is the only World page. A member sees it with the controls their role allows. A visitor who is not a member sees the same page, read-only, only for the one World the platform has made public. Every older address, including the long-identifier ones, leads to the new one, so nothing already shared breaks.

Each World gets a **slug**: a short name for its address. The slug is made from the World's name when the World is made, is unique across all Worlds, and never changes afterwards. The World's identifier stays the real key everywhere in the system; the slug is only a name in the address bar.

The story changes the web app, adds one column and one migration, and adds fields to two existing responses. It adds no table and no endpoint.

## Replaced requirements

Dead Reckoning requirement 22.4 is replaced by Requirement 1 of this story. Requirement 22.4 read: "EVERY World SHALL use the same World_Page; Dead Reckoning's Mission_Control is its World_Page, and each World SHALL link back to the platform." The story keeps the rule that every World uses the same page and links back to the platform. It drops the sentence that Mission_Control is the cottage's World_Page, because the cottage now uses `/worlds/<slug>` like every other World, and the older Mission Control page is no longer reachable.

The other criteria that task 17.6 of the frozen spec lists (8.5 to 8.7, 9.1, 9.12, 22.2, 22.5, 22.8 and 22.10) already hold on the owner's page. This story keeps them true on the merged page and does not restate them.

Requirements here that later work has taken over. The place named in a row is the only place that requirement is now edited.

| Requirement | Replaced by | Date |
|---|---|---|
| 1.3 (the Settings tab only for a Member who may edit) | [World Management](../../../docs/epics/world-management.md), Judges' account: every Member sees the owner's screens, read-only unless they may edit; Agent access stays the editor's | 2026-12-01 |

## Scope

This story includes:

- the route `/worlds/<slug>`, and the older addresses `/world`, `/my-worlds/<id>`, `/worlds/<id>` and `/dead-reckoning` leading to it;
- one World page component for a member and for a visitor, with the same tabs;
- a read-only view of the public World for visitors, with no speak box and no approve or decline buttons;
- a unique, fixed slug for every World, made from its name, with a short list of reserved words;
- one migration that adds the slug column, fills it for every existing World, and fills it for any World made later;
- an optional address field when a maker creates a World;
- the World's id and slug in the public World response, and the slug in the maker's list of Worlds; and
- links elsewhere in the app (the maker's list of Worlds, creating a World, the home page card) pointing at `/worlds/<slug>`.

This story excludes:

- the maker's list of Worlds at `/my-worlds`, which stays as it is;
- changing a World's slug after it is made, by anyone, in the web app, the API or an agent tool;
- any change to who may see, speak in, approve in or edit a World, and any change to a row-level security policy;
- showing continuity, beliefs, goals or cases on the page, which belong to the Mates and the Channel epic (story "Character continuity and case views");
- deleting the older Mission Control page's code and the `/api/mission-control` route, which the owner has decided to delete in a follow-up story (see Non-Goals);
- a new endpoint or a new permission; and
- the public World's data, such as removing home-test continuity, which belongs to "Prepare the cottage World for launch".

## Glossary

- **World_Page**: The page at `/worlds/<slug>`.
- **Slug**: A World's address name. 2 to 40 characters, lowercase letters a to z and digits 0 to 9, with single hyphens only between them, never at the start or end, and never shaped like a UUID.
- **Reserved_Word**: A slug the platform refuses: `new`, `edit`, `create`, `settings`, `admin`, `api`, `registry`, `sign-in`, `my-worlds`, `world` and `worlds`.
- **Member**: A signed-in user with a Membership in the World. Their Organization_Role decides what they can do, as it does today.
- **Visitor**: Anyone who is not a Member of the World, signed in or not.
- **Public_World**: The one World the platform serves openly, the World whose id is in `ANIMATES_ENVIRONMENT_ID` and which `GET /api/world` returns.
- **Legacy_Address**: One of `/world`, `/dead-reckoning`, `/my-worlds/<id>` and `/worlds/<id>`, where `<id>` is the World's identifier.
- **Platform_Nav**: The bar at the top of every page with the brand, Registry, My worlds and sign-in links.

## Requirements

### Requirement 1: Use One World Page for Every World

**User Story:** As a maker or a visitor, I want every World to open at one short address and look the same, so that I learn one page and can share its link.

#### Acceptance Criteria

1. THE Animates_Web_App SHALL show every World at `/worlds/<slug>`, where `<slug>` is the World's Slug, using one World_Page component for the Public_World and for every other World.
2. THE World_Page SHALL show the Platform_Nav, which links back to the Animates home page, and SHALL wear the World's saved skin as it does today.
3. THE World_Page SHALL show the same tabs to a Member and a Visitor, named Channel, Mates & devices, and Episodes, and SHALL show the Agent access and Settings tabs only to a Member who may edit the World.
4. WHEN the address has a tab in its hash, such as `#episodes`, THE World_Page SHALL open that tab, and WHEN the hash names a tab the viewer may not see, THE World_Page SHALL open the Channel tab.
5. THE World_Page SHALL show the Channel with each message attributed, device and source cards, and the World's earlier turns, and SHALL show the World's Mates and devices with each capability's tested status, as the owner's page does today.
6. THE World_Page SHALL show a World's episodes with their day number, title and status, and SHALL let a Member who is not an Observer review them as the owner's page does today.

### Requirement 2: Keep Old Addresses Working

**User Story:** As someone who saved or shared a link, I want the old addresses to land on the World, so that nothing I already have is broken.

#### Acceptance Criteria

1. WHEN a browser opens `/my-worlds/<id>` or `/worlds/<id>` for a World the viewer can open (as a Member, or as a Visitor of the Public_World), THE Animates_Web_App SHALL replace the address with `/worlds/<slug>` for that World, keeping the hash, and show the World_Page.
2. WHEN a browser opens `/world`, THE Animates_Web_App SHALL read the Public_World's slug from `GET /api/world`, replace the address with `/worlds/<that slug>`, keeping the hash, and show the World_Page.
3. WHEN a browser opens `/dead-reckoning`, THE Animates_Web_App SHALL treat it as `/world`.
4. IF `GET /api/world` fails while a browser is on `/world`, THEN THE Animates_Web_App SHALL show the existing "The Animates world is unavailable right now." message and SHALL NOT change the address.
5. IF the viewer cannot open the World named by a Legacy_Address that carries an `<id>`, THEN THE Animates_Web_App SHALL show the same sign-in prompt or message as for any World the viewer cannot open and SHALL NOT change the address.
6. THE Animates_Web_App SHALL NOT replace the address with a different World's address for any other path, and an address it does not know SHALL still open the home page.
7. WHEN a maker opens a World from their list, or creates a World, THE Animates_Web_App SHALL go to `/worlds/<slug>`.
8. THE home page's card for the featured World SHALL lead to the World_Page through `/world`.

### Requirement 3: Show a Visitor the Public World, Read-Only

**User Story:** As someone who is not signed in, I want to follow the public World's story, so that I can see what the crew is doing without an account.

#### Acceptance Criteria

1. WHEN a Visitor opens `/worlds/<slug>` and `<slug>` is the Public_World's Slug, THE World_Page SHALL show that World read-only, using only what `GET /api/world` returns.
2. WHILE the World_Page shows a World read-only, THE World_Page SHALL show no box to speak in the Channel, no Approve or Decline buttons, no Try it or setup controls, and no episode review controls, and SHALL list only the episodes the owner approved, as the public page does today.
3. WHEN a signed-in user opens `/worlds/<slug>` and is a Member of that World, THE World_Page SHALL show the Member's view, including when the World is also the Public_World.
4. WHEN a signed-in user who is not a Member opens the Public_World, THE World_Page SHALL show the read-only view.
5. IF `/worlds/<slug>` is not the Public_World and the viewer is signed out, THEN THE World_Page SHALL ask them to sign in and SHALL NOT show any data from that World.
6. IF `/worlds/<slug>` is not the Public_World and the signed-in viewer is not a Member, or no World has that slug, THEN THE World_Page SHALL show the same "World not found" message in both cases and SHALL NOT show any data from that World or say whether the slug exists.
7. THE World_Page SHALL send no request for a World's private records unless the viewer is signed in, and SHALL NOT treat any value in the browser, including the slug, as proof of Membership.

### Requirement 4: Give Every World One Fixed Address Name

**User Story:** As a maker, I want my World to have a short address that stays the same, so that I can share it and it never breaks.

#### Acceptance Criteria

1. THE Tenant_Data_Store SHALL record exactly one Slug on every World, unique across all Worlds of all Organizations, and SHALL reject a Slug that is not 2 to 40 characters of lowercase a to z, 0 to 9 and single hyphens between them, or that is shaped like a UUID, or that is a Reserved_Word.
2. WHEN a World is created without a Slug, THE Tenant_Data_Store SHALL make the Slug from the World's name: lowercase it, turn each run of other characters into one hyphen, remove hyphens from both ends, and cut it to 36 characters; WHEN fewer than two characters are left (for example, a name with no letters or digits a to z), THE Tenant_Data_Store SHALL use `world`, which is a Reserved_Word, so by criterion 3 such a World gets `world-2`, then `world-3`.
3. IF the made Slug is already taken or is a Reserved_Word, THEN THE Tenant_Data_Store SHALL add `-2`, or `-3`, and so on, using the first number that gives a free Slug.
4. WHEN a maker creates a World and types an address, THE Animates_Web_App SHALL send it, and IF it is invalid, taken or a Reserved_Word, THEN THE Tenant_Data_Store SHALL refuse the creation with a message that names the problem, SHALL create nothing, and the maker SHALL be able to choose another address and try again. THE Animates_Web_App SHALL NOT add a number to an address the maker typed.
5. THE Animates_Web_App SHALL show the maker, as they type the World's name, the address it would get, and SHALL label it as a suggestion that a number may follow if it is taken.
6. WHEN a World is renamed, THE World's Slug SHALL stay the same.
7. THE Dead_Reckoning_System SHALL NOT offer any way to change a Slug after the World is created, in the web app, the API or an agent tool, and THE Tenant_Data_Store SHALL reject an update that changes it.
8. WHEN the migration runs, THE Tenant_Data_Store SHALL give every existing World a Slug by the rules in criteria 2 and 3, in the order the Worlds were created, so that the oldest World with a name gets the plain name.
9. THE Tenant_Data_Store SHALL keep the World's identifier as its key, and no other record SHALL refer to a World by its Slug.
10. THE Slug SHALL carry no authority: Membership, Organization_Role and row-level security decide access exactly as before, and no row-level security policy SHALL be changed or weakened.

### Requirement 5: Tell the Page Which World Is Which

**User Story:** As the web app, I want the identifier and slug of the Worlds I show, so that I can find a World by its address and send old links to the right place.

#### Acceptance Criteria

1. THE `GET /api/world` response SHALL include `worldId` and `worldSlug`, the identifier and Slug of the World it describes.
2. THE `GET /api/me/worlds` response SHALL include each World's `slug`, and the web app SHALL find a Member's World for `/worlds/<slug>` from that list.
3. THE `GET /api/worlds/:id` response SHALL include the World's `slug` with its other World fields.
4. THE `GET /api/world/*` routes, the `GET /api/worlds/:id` route, and the World's skin and still image paths SHALL stay as they are, and THE API SHALL add no route that turns a Slug into an identifier for someone who is not a Member.
5. THE added fields SHALL carry no value other than the identifier and Slug of a World the response already describes or the viewer is a Member of.

### Requirement 6: Retire the Separate Mission Control Page

**User Story:** As the owner of the product, I want one World page and no second cottage-only page, so that every World gets the same experience.

#### Acceptance Criteria

1. THE Animates_Web_App SHALL NOT route any address to the older Mission Control page.
2. THE Animates_Web_App SHALL still build and its remaining tests SHALL still pass without that route.
3. THE World_Page SHALL NOT claim to show the older page's observation form, "Separate Readings" or "Continuity Record", which no longer appear anywhere in the web app.

## Non-Goals and Deferred Work

- Deleting `apps/mission-control/src/App.tsx`, its test, and the `/api/mission-control` route is left for a follow-up story, as the owner decided on 2026-11-18 (Design, Decided Point 8). The `/api/observations` route stays.
- Changing a World's slug, or keeping old slugs as redirects, is not part of this story. The slug is fixed.
- The continuity record, cases and prior-memory influence on the World page stay with "Character continuity and case views" in the Mates and the Channel epic.
- The public World's home-test content stays with "Prepare the cottage World for launch".
- A public view of any World other than the Public_World, and sharing a World with a link, are not part of this story.
