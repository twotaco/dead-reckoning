# Requirements Document

## Introduction

The Animates homepage is the platform's front door. Today it is a dark Halloween page in a typewriter font: a large headline, numbered sections, and boxes whose borders touch their text. It reads as raw text and gives no feeling of what Animates is like.

This story replaces it with a sophisticated, playful homepage built around rendered character art: a cast of household devices with cartoon faces in a sunlit maker's living room. A Kiroween switch turns the lights out. The same room becomes Halloween night, the cast put on bedsheet costumes, and the page turns dark. First-time visitors see the Kiroween version, and the switch remembers each visitor's choice in their browser. The owner may change that default by hand later.

The approved design is the board `docs/design/animates-look/boards/Home.dc.html`, with its images in `docs/design/animates-look/images/` and the rules that keep the cast consistent in `docs/design/animates-look/GENERATION.md`.

The story is in the epic [The Animates Look](../../../docs/epics/animates-look.md). It changes only the web app and adds no endpoint, table or permission.

## Scope

This story includes:

- the homepage at `/`: hero scene, cast, the Channel section, Worlds, how it works, the closing panel and footer;
- the Platform_Nav's look on pages that do not wear a World's skin, and the Kiroween switch in it;
- the Platform_Look's default fonts and colours, which the plain-pages story then applies to the other pages;
- the homepage art as static files served with the web app; and
- remembering the visitor's Kiroween choice in their browser.

This story excludes:

- the World page and its skin, which belong to the story "A World template for any skin";
- sign-in, My worlds, creating a World and the registry, which belong to the story "The plain pages in the Animates look";
- any change to the `/api/world` response or the list of Worlds the platform shows; and
- video on the homepage.

## Glossary

- **Homepage**: The page at `/`.
- **Platform_Nav**: The bar at the top of every page with the brand, Worlds, Device registry, My worlds and sign-in links.
- **Platform_Look**: The default look of Animates on pages that do not wear a World's skin: its fonts, colours, spacing, corner sizes and buttons.
- **Kiroween_Mode**: The Halloween night version of the Platform_Look and the Homepage.
- **Kiroween_Switch**: The button in the Platform_Nav that turns Kiroween_Mode on or off.
- **Kiroween_Choice**: The visitor's last use of the Kiroween_Switch, kept in their browser.
- **Kiroween_Default**: The mode a visitor with no Kiroween_Choice sees. It is Kiroween_Mode, set in one place in the code.
- **Cast**: The rendered characters on the Homepage: two Mates of the Featured_World and one example of a maker's own build.
- **Featured_World**: The World the `/api/world` response marks as featured.
- **Idea_Card**: A Homepage card that shows a kind of World a maker could start, with no World behind it.

## Requirements

### Requirement 1: Show what Animates is in the first screen

**User Story:** As a maker visiting for the first time, I want to see at once what Animates feels like, so that I want to bring my own devices.

#### Acceptance Criteria

1. THE Homepage SHALL open with a full-width hero picture of the Cast in a maker's living room, with the headline, a one-paragraph description and two actions laid over the calm side of the picture.
2. THE hero's first action SHALL be "Create your world" and SHALL lead to creating a World, through sign-in when the visitor is signed out. The second action SHALL open the Featured_World.
3. THE hero headline and description SHALL keep a contrast of at least 4.5:1 against the part of the picture behind them, in both the daytime look and Kiroween_Mode.
4. WHEN the window is narrower than 720 pixels, THE hero SHALL keep the Cast visible and the headline readable, without horizontal scrolling.

### Requirement 2: Introduce the Cast

**User Story:** As a visitor, I want to meet characters, not features, so that I understand that each device becomes someone.

#### Acceptance Criteria

1. THE Homepage SHALL show one card per Cast member, each with its rendered portrait, its name, where it appears (the Featured_World's name, or "Could be yours" for the example build), one sentence about who it is, and one line it might say.
2. THE Homepage SHALL show a section with a short Channel exchange between two Cast members and the visitor, including one picture a Mate shared, styled as the Channel is.
3. EVERY Cast portrait and picture SHALL have a text alternative that says who or what it shows.

### Requirement 3: Show the Worlds, and the Worlds a maker could start

**User Story:** As a visitor, I want to see the Worlds on Animates and ideas for my own, so that I can picture what I would make.

#### Acceptance Criteria

1. THE Homepage SHALL show one card for each World in the `/api/world` response's list of Worlds, with its name, summary and status (Live now, or Coming next).
2. THE Featured_World's card SHALL show the painted picture from the Featured_World's own saved skin WHEN the skin has one, and Homepage art otherwise.
3. A card for a World with a route SHALL open that World; a card for a World with no route SHALL not be a link.
4. THE Homepage SHALL show Idea_Cards after the World cards. Each SHALL say "Start one like it" and SHALL lead where "Create your world" leads.
5. THE Homepage SHALL show the four steps from device to episode, in order, and a closing panel with "Create your world".

### Requirement 4: Turn Kiroween on and off

**User Story:** As a visitor, I want a Kiroween switch that turns the whole page spooky and back, so that the site is fun to play with.

#### Acceptance Criteria

1. THE Platform_Nav SHALL show the Kiroween_Switch on every page that does not wear a World's skin. It SHALL be a button that says whether Kiroween_Mode is on, to assistive technology as well as on screen.
2. WHEN the visitor turns Kiroween_Mode on, THE Homepage SHALL show the night hero picture, the ghost-costume Cast portraits, the Kiroween lines and headline, and the Kiroween_Mode colours; WHEN they turn it off, THE Homepage SHALL return to the daytime version.
3. THE change SHALL cross-fade in at most one second, and SHALL happen at once WHEN the visitor's system asks for reduced motion.
4. THE Kiroween_Switch SHALL not change a World page's skin.

### Requirement 5: Start in Kiroween and remember the choice

**User Story:** As the owner, I want first-time visitors to see Kiroween and every visitor's own choice to stick, so that the site shows off and respects the visitor.

#### Acceptance Criteria

1. WHEN a visitor with no Kiroween_Choice opens a page, THE page SHALL show the Kiroween_Default, which is Kiroween_Mode.
2. WHEN the visitor uses the Kiroween_Switch, THE web app SHALL keep the result as the Kiroween_Choice in the visitor's browser, and every later page and visit in that browser SHALL follow it.
3. IF the browser refuses to store or read the Kiroween_Choice, THEN THE page SHALL still render, follow Requirement 5.1, and let the switch work for the rest of the visit.
4. THE first render SHALL already be in the right mode, with no flash of the other mode.
5. THE Kiroween_Default SHALL be set in one place in the web app's code, so the owner can change it by hand.

### Requirement 6: Load fast and work for everyone

**User Story:** As a visitor on a phone or a slow connection, I want the page to appear quickly and work with a keyboard and a screen reader.

#### Acceptance Criteria

1. THE Homepage's art SHALL be served by the web app as files sized for the web, each picture no larger than 450 KB, and pictures below the first screen SHALL load lazily.
2. THE hero picture of the current mode SHALL be requested before the page's script runs. The other mode's hero SHALL load only WHEN the visitor first uses the Kiroween_Switch.
3. EVERY interactive element SHALL be reachable by keyboard and SHALL show a visible focus ring.
4. THE Homepage SHALL have no horizontal scrolling from 360 pixels wide upwards.
5. THE Platform_Look's fonts SHALL load from Google Fonts with `display=swap`.
