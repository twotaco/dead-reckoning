# Requirements Document

## Introduction

The homepage and every World page now wear the new Animates look, but the plain pages still wear the old one: a typewriter font, square corners, capitalised labels, numbered section headings ("01 Worlds", "02 Create a world"), and fields that run edge to edge. Those pages are Sign-in (`/sign-in`), My worlds (`/my-worlds`), where a maker also creates a World, and the device registry (`/registry`), where a maker also proposes a device model. A maker moves from the homepage to these pages straight away, so the jump between looks is the first thing they notice.

This story puts the plain pages in the Platform_Look: the homepage's colours, fonts and Kiroween mode, with the same spacing, cards, fields, buttons and dialogs as the World template. My worlds shows each World as a card with its own painted picture, like the homepage's worlds section. What each page does stays as it is.

The story is in the epic [The Animates Look](../../../docs/epics/animates-look.md). It builds on the stories "Homepage with a Kiroween switch" and "A World template for any skin".

## Scope

This story includes:

- the look and layout of Sign-in, My worlds (with creating a World), the registry (with proposing a device model) and the signed-out prompt, in daytime and in Kiroween_Mode, on a phone and a desktop;
- the World's painted picture on each My worlds card, which adds one field to the list of a member's Worlds.

This story excludes:

- what any of these pages does: how sign-in works, the rules for a World's address, which Worlds a member sees, and how a proposed model is reviewed all stay as they are;
- the World page and the homepage, which are the other stories in the epic; and
- any database change.

## Glossary

- **Plain_Page**: Sign-in, My worlds or the registry, and the signed-out prompt shown on a page that needs a member.
- **Platform_Look**: The homepage's colours, fonts and Kiroween_Mode, from the story "Homepage with a Kiroween switch".
- **Kiroween_Mode**: The dark look a visitor turns on or off with the Kiroween switch, remembered in their browser.
- **Template_Controls**: The World template's cards, fields, buttons, status labels and dialogs, from the story "A World template for any skin".
- **World_Card**: A World as shown on My worlds: its picture, name, what's there, and the member's role.
- **World_Picture**: A World's painted backdrop from its skin, or a homepage picture when it has none.

## Requirements

### Requirement 1: One look across the plain pages

**User Story:** As a maker, I want the pages I use to sign in, find my Worlds and browse devices to look like the homepage, so that Animates feels like one product.

#### Acceptance Criteria

1. THE Plain_Page SHALL use the Platform_Look's colours and fonts, and the Template_Controls for its cards, fields, buttons, status labels and dialogs.
2. WHEN Kiroween_Mode is on, THE Plain_Page SHALL use the Kiroween_Mode colours; WHEN it is off, the daytime colours.
3. THE Plain_Page SHALL use no capitalised labels and no numbered section headings.
4. THE Plain_Page SHALL keep text at a contrast of at least 4.5:1, or 3:1 for large text, in both modes.
5. THE Plain_Page SHALL fit a 390-pixel-wide screen with no sideways scrolling.

### Requirement 2: Sign-in

**User Story:** As a maker, I want signing in to feel welcoming, so that I'm glad I came.

#### Acceptance Criteria

1. THE Sign-in page SHALL show its email field and its send button in one card, beside a picture of the cast in the current mode, with the picture above the card on a narrow screen.
2. WHEN the link has been sent, THE Sign-in page SHALL show, in place of the form, which address it was sent to and that the tab can be closed.
3. WHEN sending fails, THE Sign-in page SHALL show why beside the form and keep what the maker typed.
4. WHEN the maker is already signed in, THE Sign-in page SHALL say who they are signed in as and offer a button to My worlds.

### Requirement 3: My worlds

**User Story:** As a maker, I want to see my Worlds as pictures and start a new one easily, so that I can find my way into them.

#### Acceptance Criteria

1. THE My worlds page SHALL show each of the member's Worlds as a World_Card, which opens the World when chosen.
2. THE World_Card SHALL show the World_Picture, the World's name and what's there, and the member's role.
3. THE My worlds page SHALL show an add card after the World_Cards that opens the create form in a dialog.
4. WHEN the member has no World yet, THE My worlds page SHALL show the add card with a line inviting them to create their first.
5. THE create form SHALL keep its fields and rules as they are: name, address with the suggested address and that it can't be changed, and what's there.
6. WHEN creating fails, THE create form SHALL show why inside the dialog and keep what the maker typed.

### Requirement 4: The registry

**User Story:** As a maker, I want to browse device models comfortably, so that I can see what my devices could do.

#### Acceptance Criteria

1. THE registry SHALL show each device model as a card with its manufacturer and model, category, origin, how it connects, its capabilities each with a Sense or Action tag, its notes, and its proof as a status label.
2. THE registry SHALL lay the cards in a grid of as many columns as fit, each at least 20 rem wide, and one column on a phone.
3. THE registry SHALL show the form to propose a device model in its own section after the cards, with its fields grouped as What it is, How it connects and What it can do.
4. WHEN the visitor is signed out, THE registry SHALL show, in place of the form, a line with a button to sign in and propose a model.

### Requirement 5: The signed-out prompt

**User Story:** As a visitor who opened a page that needs an account, I want to know what to do next.

#### Acceptance Criteria

1. WHEN a signed-out visitor opens a page that needs a member, THE Plain_Page SHALL show a card saying that the page needs an account, with a button to sign in.

### Requirement 6: Each World's picture on My worlds

**User Story:** As a maker, I want my World's card to show its own painted picture, so that I recognise it.

#### Acceptance Criteria

1. THE list of a member's Worlds SHALL include, for each World, the address of its skin's backdrop picture, or nothing when it has none.
2. THE backdrop picture SHALL be served to that member under the World's existing rules for skin pictures.
3. WHEN a World has no backdrop picture, THE World_Card SHALL show a homepage picture chosen from the World's id, so that the same World always shows the same one.
