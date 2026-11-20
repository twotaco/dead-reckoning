# The Animates Look

Status: active

## The epic

The Animates Look is for makers deciding whether to bring their devices to Animates, and for the owners and visitors who then spend time in a World. It covers how Animates looks and how easy it is to use: visual design, layout, how information is organised on each page, and how people find and do what they came for. A first-time visitor meets a playful, high-end front door: a cast of rendered device characters in a maker's living room, and a Kiroween switch that turns the lights out and puts everyone in bedsheets. Inside a World, every page is spacious and easy to use: each device in its own card, settings grouped by purpose, a Channel that holds long messages, photos, clips and approvals comfortably, and clear buttons and dialogs. That holds whatever skin the owner has had AI paint, from Dead Reckoning's lightning-lit haunted house to a skin nobody has seen before. As Worlds, devices and the registry grow, each page stays easy to scan and search, shows the most useful things first, and keeps the details one step away.

It matters now because the site is the first thing judges and makers see, and today it reads as raw text: a typewriter font, square corners, borders touching paragraphs, and devices run together. Halloween belongs to the hackathon and to Dead Reckoning's own skin, so the platform needs a lasting look of its own. The epic is done when the homepage, every World page, and the plain pages read as one sophisticated, playful product, a World page stays readable and well spaced under any valid skin, and people can find what they need on each page without reading all of it.

## Not in this epic

- Changing what a skin is made of, or how an owner asks AI for one. The template works with the skin data that exists today.
- Hard-coding any World's look. Dead Reckoning's appearance comes only from its own saved skin.
- New Channel behaviour, new device controls or new settings. This epic changes how existing things look, are laid out and are found, not what they do.
- Marketing site pages beyond the homepage, or animated video on the homepage.

## Builds on

- [World Management](world-management.md): the one World page at `/worlds/<slug>` and its tabs.
- Frozen Dead Reckoning skins (Requirements 22.x as built): the World's skin data, its painted backdrop, and the skin designer.

## Stories

- [Homepage with a Kiroween switch](../../.kiro/specs/animates-homepage/) — done: built in PRs #80–#82. A new Animates homepage built around a rendered cast (Moulder, Deep Focus, and a homemade Raspberry Pi robot) in a sunlit maker's living room. A Kiroween switch fades the scene to Halloween night and puts the cast in bedsheet costumes. First-time visitors see Kiroween, and the switch remembers each visitor's choice in their browser. The worlds section shows each World's own painted picture.
- [A World template for any skin](../../.kiro/specs/world-template-for-any-skin/) — done: built in PRs #83–#87. The Channel, Mates and devices, Director, settings, buttons, fields, status and dialogs, redesigned so they read only the World's skin data and stay spacious and legible under any of it, over its painted backdrop or none. Each Mate can have an AI-made portrait, painted by Nano Banana in the homepage art's style and saved the way a skin's backdrop is, shown in the Channel and on its card; a Mate without one shows its initial.
- [The plain pages in the Animates look](../../.kiro/specs/animates-plain-pages/) — done: built in PR #89. Sign-in, My worlds, creating a World, and the device registry in the new default look, with the same spacing, cards, fields and buttons as the World template.
- Agents propose Mate portraits — unplanned. A connected agent with setup permission can ask for a Mate's portrait through the Animates MCP, and the owner approves it in Animates as with other agent proposals. Builds on A World template for any skin.
- [Find a device model](../../.kiro/specs/find-a-device-model/) — in progress. Make the device registry easy to search as it grows, for the three reasons people come to it: to check whether the device they already have works ("Roomba", "Tuya", "BME280"), to find a device that can do something they want (see, move, hear, measure, unlock, alert), and to see whether it will work in their home and whether anyone has proven it. (1) One search box at the top matches the maker, model, type and what each capability does, so "temperature" and "doorbell" both find something. (2) Optional filters under it: type, what it can do, how it connects (direct to a board, through the home bridge, or through a vendor cloud), and proven on a real device. (3) What it can do is a plain verb tag, such as Sees, Hears, Moves, Measures, Unlocks or Alerts, given to each capability in its registry entry, since nobody searches for `tuya.event.unlock-card`. A capability can have more than one, and a new entry or a maker's proposal sets them like any other field. (4) Short cards by default: name, type, how it connects, its verb tags and the proven badge. Opening a card shows the full capabilities, their names and the notes. (5) Proven models come first, then by name. (6) A search that finds nothing says so and offers Add a device model, with what was searched for as the starting name. (7) The kicker shows only the device type. "Proposed by a maker" stays as a small label on proposed models, and "Curated" is dropped, because every model is curated unless it says otherwise. The filters and search run in the browser over the whole list; a server search waits until the registry is too big for one page. The Animates MCP returns the same verb tags when it reads the registry, so an agent can find models the same way.
