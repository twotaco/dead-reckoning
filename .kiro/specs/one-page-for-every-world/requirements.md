# Requirements Document

Replaces dead-reckoning requirements 22.4.

## Introduction

One page for every World gives every World one address, `/worlds/:id`, and one page. Today a World has three: `/world` is the public showcase, `/my-worlds/:id` is the owner's page, and `/dead-reckoning` is an older Mission Control page for the cottage. The owner's page already has the Channel, Mates and devices, episodes, approvals, setup and settings. The public page shows the same things in a different layout with no tabs.

This story merges them. The page at `/worlds/:id` is the only World page. A member sees it with the controls their role allows. A visitor who is not a member sees the same page, read-only, only for the one World the platform has made public. The three old addresses stay as links that lead to the new one, so nothing already shared breaks.

The story changes the web app and one field of the public World response. It adds no table, no endpoint and no migration.

## Replaced requirements

Dead Reckoning requirement 22.4 is replaced by Requirement 1 of this story. Requirement 22.4 read: "EVERY World SHALL use the same World_Page; Dead Reckoning's Mission_Control is its World_Page, and each World SHALL link back to the platform." The story keeps the rule that every World uses the same page and links back to the platform. It drops the sentence that Mission_Control is the cottage's World_Page, because the cottage now uses `/worlds/:id` like every other World, and the older Mission Control page is no longer reachable.

The other criteria that task 17.6 of the frozen spec lists (8.5 to 8.7, 9.1, 9.12, 22.2, 22.5, 22.8 and 22.10) already hold on the owner's page. This story keeps them true on the merged page and does not restate them.

## Scope

This story includes:

- the route `/worlds/:id`, and the old addresses `/world`, `/my-worlds/:id` and `/dead-reckoning` leading to it;
- one World page component for a member and for a visitor, with the same tabs;
- a read-only view of the public World for visitors, with no speak box and no approve or decline buttons;
- the World's id in the public World response, so the page knows which address is the public World; and
- links elsewhere in the app (the list of a maker's Worlds, creating a World, the home page card) pointing at `/worlds/:id`.

This story excludes:

- the maker's list of Worlds at `/my-worlds`, which stays as it is;
- any change to who may see, speak in, approve in or edit a World;
- showing continuity, beliefs, goals or cases on the page, which belong to the Mates and the Channel epic (story "Character continuity and case views");
- deleting the older Mission Control page's code and the `/api/mission-control` route (see Non-Goals);
- a database change, a new endpoint or a new permission; and
- the public World's data, such as removing home-test continuity, which belongs to "Prepare the cottage World for launch".

## Glossary

- **World_Page**: The page at `/worlds/:id`.
- **Member**: A signed-in user with a Membership in the World. Their Organization_Role decides what they can do, as it does today.
- **Visitor**: Anyone who is not a Member of the World, signed in or not.
- **Public_World**: The one World the platform serves openly, the World whose id is in `ANIMATES_ENVIRONMENT_ID` and which `GET /api/world` returns.
- **Legacy_Address**: One of `/world`, `/my-worlds/:id` and `/dead-reckoning`.
- **Platform_Nav**: The bar at the top of every page with the brand, Registry, My worlds and sign-in links.

## Requirements

### Requirement 1: Use One World Page for Every World

**User Story:** As a maker or a visitor, I want every World to open at one address and look the same, so that I learn one page and can share its link.

#### Acceptance Criteria

1. THE Animates_Web_App SHALL show every World at `/worlds/:id`, where `:id` is the World's identifier, using one World_Page component for the Public_World and for every other World.
2. THE World_Page SHALL show the Platform_Nav, which links back to the Animates home page, and SHALL wear the World's saved skin as it does today.
3. THE World_Page SHALL show the same tabs to a Member and a Visitor, named Channel, Mates & devices, and Episodes, and SHALL show the Agent access and Settings tabs only to a Member who may edit the World.
4. WHEN the address has a tab in its hash, such as `#episodes`, THE World_Page SHALL open that tab, and WHEN the hash names a tab the viewer may not see, THE World_Page SHALL open the Channel tab.
5. THE World_Page SHALL show the Channel with each message attributed, device and source cards, and the World's earlier turns, and SHALL show the World's Mates and devices with each capability's tested status, as the owner's page does today.
6. THE World_Page SHALL show a World's episodes with their day number, title and status, and SHALL let a Member who is not an Observer review them as the owner's page does today.

### Requirement 2: Keep Old Addresses Working

**User Story:** As someone who saved or shared a link, I want the old addresses to land on the World, so that nothing I already have is broken.

#### Acceptance Criteria

1. WHEN a browser opens `/my-worlds/:id`, THE Animates_Web_App SHALL replace the address with `/worlds/:id`, keeping the hash, and show the World_Page.
2. WHEN a browser opens `/world`, THE Animates_Web_App SHALL read the Public_World's identifier from `GET /api/world`, replace the address with `/worlds/<that identifier>`, keeping the hash, and show the World_Page.
3. WHEN a browser opens `/dead-reckoning`, THE Animates_Web_App SHALL treat it as `/world`.
4. IF `GET /api/world` fails while a browser is on `/world`, THEN THE Animates_Web_App SHALL show the existing "The Animates world is unavailable right now." message and SHALL NOT change the address.
5. THE Animates_Web_App SHALL NOT replace the address with a different World's address for any other path, and an address it does not know SHALL still open the home page.
6. WHEN a maker opens a World from their list, or creates a World, THE Animates_Web_App SHALL go to `/worlds/:id`.
7. THE home page's card for the featured World SHALL lead to the World_Page through `/world`.

### Requirement 3: Show a Visitor the Public World, Read-Only

**User Story:** As someone who is not signed in, I want to follow the public World's story, so that I can see what the crew is doing without an account.

#### Acceptance Criteria

1. WHEN a Visitor opens `/worlds/:id` and `:id` is the Public_World's identifier, THE World_Page SHALL show that World read-only, using only what `GET /api/world` returns.
2. WHILE the World_Page shows a World read-only, THE World_Page SHALL show no box to speak in the Channel, no Approve or Decline buttons, no Try it or setup controls, and no episode review controls, and SHALL list only the episodes the owner approved, as the public page does today.
3. WHEN a signed-in user opens `/worlds/:id` and is a Member of that World, THE World_Page SHALL show the Member's view, including when the World is also the Public_World.
4. WHEN a signed-in user who is not a Member opens the Public_World, THE World_Page SHALL show the read-only view.
5. IF `/worlds/:id` is not the Public_World and the viewer is signed out, THEN THE World_Page SHALL ask them to sign in and SHALL NOT show any data from that World.
6. IF `/worlds/:id` is not the Public_World and the signed-in viewer is not a Member, THEN THE World_Page SHALL show the message the API returned and SHALL NOT show any data from that World.
7. THE World_Page SHALL send no request for a World's private records unless the viewer is signed in, and SHALL NOT treat any value in the browser as proof of Membership.

### Requirement 4: Tell the Page Which World Is Public

**User Story:** As the web app, I want the public World's identifier in its response, so that I can send `/world` to the right address and recognise the Public_World.

#### Acceptance Criteria

1. THE `GET /api/world` response SHALL include `worldId`, the identifier of the World it describes.
2. THE `GET /api/world/*` routes, the `GET /api/worlds/:id` response, and the World's skin and still image paths SHALL stay as they are.
3. THE `worldId` field SHALL carry no value other than the identifier of the World the response already describes.

### Requirement 5: Retire the Separate Mission Control Page

**User Story:** As the owner of the product, I want one World page and no second cottage-only page, so that every World gets the same experience.

#### Acceptance Criteria

1. THE Animates_Web_App SHALL NOT route any address to the older Mission Control page.
2. THE Animates_Web_App SHALL still build and its remaining tests SHALL still pass without that route.
3. THE World_Page SHALL NOT claim to show the older page's observation form, "Separate Readings" or "Continuity Record", which no longer appear anywhere in the web app.

## Non-Goals and Deferred Work

- Deleting `apps/mission-control/src/App.tsx`, its test, and the `/api/mission-control` and `/api/observations` routes is left for a follow-up once the owner confirms nothing else uses them (Design, Decided Points 4).
- The continuity record, cases and prior-memory influence on the World page stay with "Character continuity and case views" in the Mates and the Channel epic.
- The public World's home-test content stays with "Prepare the cottage World for launch".
- A public view of any World other than the Public_World, and sharing a World with a link, are not part of this story.
