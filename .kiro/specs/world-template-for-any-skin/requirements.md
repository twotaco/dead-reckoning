# Requirements Document

## Introduction

Every World has one page, `/worlds/<slug>`, and each World's owner can have AI paint it a skin: twelve colours, a heading and a body font, heading case, a corner size and a painted backdrop picture. Today the page wears the skin's colours, but its layout is cramped. Devices run together in one box, buttons touch paragraphs, settings are one long column of capitalised labels, and the Channel is a stack of near-identical blocks.

This story redesigns the World page as a template that reads only the World's skin data and stays spacious, legible and easy to use under any valid skin: over a lightning-lit painted picture, over none, and over a skin nobody designed. It covers the Channel, Mates and devices, the Director and the other settings, episodes, and the shared controls (buttons, fields, switches, status, messages, empty states and dialogs). It also gives each Mate an optional AI-made portrait, made with Nano Banana in the polished 3D cartoon style of the homepage art, saved the same way a skin's backdrop is, and shown wherever the Mate appears; a Mate without one shows its initial.

The approved design is the boards `Channel.dc.html`, `WorldSetup.dc.html` and `Controls.dc.html` in `docs/design/animates-look/boards/`. Their skin switcher is a design tool only and is not part of the product.

The story is in the epic [The Animates Look](../../../docs/epics/animates-look.md). It builds on the story "One page for every World", whose World page, tabs and read-only view it keeps.

## Scope

This story includes:

- the World page's layout, spacing and controls on every tab, for a Member and a Visitor;
- how the page wears a skin and its backdrop;
- a confirmation dialog before removing a device, a Mate or a Gateway;
- Mate portraits: making, previewing, saving, replacing and removing one, storing it, serving it, and showing it; and
- one migration that adds a Mate's portrait to the Tenant_Data_Store.

This story excludes:

- what a skin is made of and how it is generated, which stay as they are;
- new Channel content, such as video clips in the Channel, which is the planned story "Clips in the Channel" in the Mates and the Channel epic. The Channel shows the pictures it has today;
- proposing a portrait from a connected agent through the Animates MCP, which is the unplanned story "Agents propose Mate portraits" in this epic;
- any change to who may see, speak in, approve in or edit a World, and any change to a row-level security policy beyond what the portrait column needs (none is expected); and
- the homepage and the plain pages, which are other stories in the epic.

## Glossary

- **World_Page**: The page at `/worlds/<slug>`, from "One page for every World".
- **Skin**: A World's saved skin: twelve colours (background, surface, field, text, textSoft, muted, border, rule, accent, accentText, positive, caution), headingFont, bodyFont, headingCase, radius from 0 to 20, and an optional Backdrop.
- **Backdrop**: The painted picture a Skin may carry.
- **Default_Skin**: The look the World_Page wears when the World has no Skin: the Platform_Look's colours and fonts from the homepage story.
- **Surface**: A card, panel or dialog on the World_Page.
- **Portrait**: A square picture of a Mate, made by an image model from the Mate's description and its Body's device, saved for that Mate.
- **Portrait_Draft**: A Portrait that has been made but not saved. It is kept for a limited time and is not shown to anyone but the Member previewing it.
- **Editor**: A Member whose role may edit the World, as today.
- **Caution_Action**: Removing a device, removing a Mate, removing a Gateway, or detaching a Mate from its device.

## Requirements

### Requirement 1: Wear only the World's own Skin

**User Story:** As a World's owner, I want my World to look like the Skin I chose and nothing else, so that every World can have its own look.

#### Acceptance Criteria

1. THE World_Page SHALL take every colour, font, heading case, corner size and background picture it shows inside the World from the World's Skin, or from values derived only from the Skin, and from the Default_Skin WHEN the World has none.
2. THE web app SHALL contain no style, picture or code that applies to one particular World.
3. WHEN the Skin has a Backdrop, THE World_Page SHALL show it behind the whole page, dimmed with the Skin's background colour so that text over it keeps a contrast of at least 4.5:1, and SHALL show Surfaces in the Skin's surface colour, slightly translucent, over it.
4. WHEN the Skin's heading case is uppercase, THE World_Page SHALL show headings and Mate names in headings in capitals, and body text SHALL be unaffected.
5. Corner sizes on the World_Page SHALL follow the Skin's radius, with smaller corners on elements nested inside a Surface.

### Requirement 2: Give everything room

**User Story:** As a Member, I want a page that is calm and clearly organised, so that I can find things and nothing feels cramped.

#### Acceptance Criteria

1. THE World_Page SHALL use one spacing scale for gaps and padding, and no button, field or Surface border SHALL touch text or another border.
2. THE World_Page SHALL show its tabs as one group of buttons, with the current tab filled with the Skin's accent colour.
3. EVERY section SHALL have a heading in the Skin's heading font, with a short description where the section needs one, separated from the content below it.
4. THE World_Page SHALL have no horizontal page scrolling from 360 pixels wide upwards; wide content SHALL scroll inside its own box.

### Requirement 3: A Channel that reads like a conversation

**User Story:** As a Member or a Visitor, I want to follow the Channel like a conversation, so that I can tell at a glance who said what, to whom, and what they showed.

#### Acceptance Criteria

1. THE Channel SHALL show each Mate message with the Mate's avatar, name, who it was addressed to, why it spoke, and when, above its text, with lines no longer than about 70 characters.
2. THE Channel SHALL show a Member's own message aligned to the other side, in the Skin's accent colour, a Director note as a quiet indented line, and a device or source card as a compact row with its reading.
3. WHEN a message has a picture, THE Channel SHALL show it within the message at up to 520 pixels wide, with rounded corners, a text alternative naming who saw it, and a caption with the time; selecting it SHALL open it full size.
4. WHEN a message proposes an action, THE Channel SHALL show what the Mate asks to do and, to a Member who may approve, Decline and Approve buttons; it SHALL show where the action stands and its outcome as today.
5. THE Channel SHALL show the box to speak above the newest message for a Member who may speak, with a choice of whom to address, and SHALL show the World's Mates beside the Channel with their portrait or initial and a short status; below 900 pixels wide that list SHALL move under the Channel.
6. WHEN the Channel is empty, THE Channel SHALL say so and, to a Member who may speak, offer a button to say hello.

### Requirement 4: One card for each device

**User Story:** As an Editor, I want each device in its own card with its Mate, abilities and controls, so that I can see and manage each one on its own.

#### Acceptance Criteria

1. THE Mates and devices tab SHALL show each device in its own Surface, in a grid of one or two columns depending on width, with space between the cards.
2. EACH device card SHALL show the device's name, its model and placement, and its connection status; its Mate with portrait or initial, description and an edit link, or that it is a shared tool with a way to give it a character; each capability with its kind, summary, tested status and on/off switch; and when it last reported.
3. EACH device card SHALL show Try it as its one filled button when the device can run an action, its other common actions as outlined buttons, its less common actions (such as reconnecting a board or detaching the Mate) under "More", and Remove apart from the others in the Skin's caution colour.
4. THE tab SHALL show adding a device as its own card in the grid, and Mates waiting for a device and the World's Gateways each in their own Surface.
5. A Visitor SHALL see the same cards with no controls.

### Requirement 5: Settings grouped by purpose

**User Story:** As an Editor, I want settings grouped into labelled parts with one save, so that I understand each setting and what saving does.

#### Acceptance Criteria

1. THE Director settings SHALL be one Surface with its groups (Story, Mode, Rhythm and Limits) each as a row: the group's name and a one-line explanation on one side, its fields on the other, stacked on narrow screens.
2. THE Mode choice SHALL show its two options as selectable cards, each with its name and what it means.
3. EACH settings Surface SHALL end with a save bar that says whether there are unsaved changes and holds the save button, which is disabled until something changes.
4. THE World settings and the skin designer SHALL follow the same pattern.

### Requirement 6: Controls that read in any Skin

**User Story:** As a Member, I want buttons, fields and messages that look and behave the same everywhere and stay readable in any Skin.

#### Acceptance Criteria

1. THE World_Page SHALL have four kinds of button: filled (the most likely action in an area, at most one per area), outlined, quiet, and caution; disabled and busy states; and a touch target of at least 40 pixels high.
2. THE text on a filled caution button SHALL have a contrast of at least 4.5:1 with the Skin's caution colour, for any caution colour.
3. EVERY field SHALL have a visible label, an optional hint below it, and, WHEN invalid, a message below it saying how to fix it, marked for assistive technology.
4. A status (such as Online, Works, Not yet tested, Failed, Not connected) SHALL show its word in the Skin's text colour with a coloured dot, so it reads in any Skin.
5. WHEN a Member starts a Caution_Action, THE World_Page SHALL ask for confirmation in a dialog that names what will be removed and what stays, with "Keep it" and a caution button naming the action, and SHALL do nothing until confirmed.
6. EVERY dialog SHALL be a modal that traps focus, closes with Escape, and returns focus to the control that opened it.
7. Success and error messages SHALL appear as Surfaces with a coloured edge or dot, a clear message, and, for an error, the way to try again.
8. Focus rings SHALL be visible on every interactive element, in the Skin's accent colour.

### Requirement 7: Episodes in the same template

**User Story:** As a Member or a Visitor, I want episodes laid out as cards with their video, so that they fit the rest of the page.

#### Acceptance Criteria

1. THE Episodes tab SHALL show each episode as a Surface with its day number, title, date, length and status, and its video in a frame with rounded corners WHEN the viewer may watch it.
2. Episode review controls SHALL follow Requirement 6.

### Requirement 8: Give a Mate a portrait

**User Story:** As an Editor, I want to have AI make a portrait for each Mate and choose whether to keep it, so that my characters have faces.

#### Acceptance Criteria

1. WHEN an Editor asks for a portrait for a Mate, THE Animates_API SHALL make a Portrait_Draft with Nano Banana Pro on Google Cloud, from the Mate's name, description and traits, its Body's device model when it has one, an optional short note from the Editor, and the World's Skin colours, in the fixed style of the homepage art (polished, stylised 3D character art with no text).
2. THE Editor SHALL see the Portrait_Draft next to the Mate's current Portrait or initial, and SHALL be able to save it, make another, or cancel.
3. WHEN the Editor saves a Portrait_Draft, THE Animates_API SHALL keep the picture and record it as the Mate's Portrait; WHEN the Editor cancels, the Portrait_Draft SHALL not become the Mate's Portrait and SHALL expire as skin drafts do.
4. THE Editor SHALL be able to remove a Mate's Portrait, after which the Mate shows its initial.
5. Portrait requests SHALL count against the same per-person hourly limit as skin designs, and WHEN the limit is reached THE Animates_API SHALL refuse with a message saying when the Editor can try again.
6. ONLY an Editor of the World SHALL be able to make, save or remove a Mate's Portrait.
7. IF the image model fails or refuses, THEN THE Animates_API SHALL keep the Mate's current Portrait and return a message the page shows next to the request.

### Requirement 9: Show portraits wherever the Mate appears

**User Story:** As a Member or a Visitor, I want to see each Mate's face wherever it speaks or is listed.

#### Acceptance Criteria

1. THE World_Page SHALL show a Mate's Portrait as a round avatar in the Channel, the list of Mates beside the Channel, the device card, and the Mate's form; and the Mate's initial in a ring of a colour derived from the Mate's name and the Skin's accent WHEN it has none.
2. A Visitor of the public World SHALL see its Mates' Portraits; a Member SHALL see the Portraits of their own World; no one else SHALL be able to load them.
3. EVERY Portrait SHALL have a text alternative naming the Mate.
4. THE web app SHALL show a Portrait only from the Animates_API's own portrait addresses.
