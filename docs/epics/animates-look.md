# The Animates Look

Status: proposed

## The epic

The Animates Look is for makers deciding whether to bring their devices to Animates, and for the owners and visitors who then spend time in a World. A first-time visitor meets a playful, high-end front door: a cast of rendered device characters in a maker's living room, and a Kiroween switch that turns the lights out and puts everyone in bedsheets. Inside a World, every page is spacious and easy to use: each device in its own card, settings grouped by purpose, a Channel that holds long messages, photos, clips and approvals comfortably, and clear buttons and dialogs. That holds whatever skin the owner has had AI paint, from Dead Reckoning's lightning-lit haunted house to a skin nobody has seen before.

It matters now because the site is the first thing judges and makers see, and today it reads as raw text: a typewriter font, square corners, borders touching paragraphs, and devices run together. Halloween belongs to the hackathon and to Dead Reckoning's own skin, so the platform needs a lasting look of its own. The epic is done when the homepage, every World page, and the plain pages read as one sophisticated, playful product, and a World page stays readable and well spaced under any valid skin.

## Not in this epic

- Changing what a skin is made of, or how an owner asks AI for one. The template works with the skin data that exists today.
- Hard-coding any World's look. Dead Reckoning's appearance comes only from its own saved skin.
- New Channel behaviour, new device controls or new settings. This epic changes how existing things look and are laid out, plus Mate portraits.
- A logo or brand-mark project, marketing site pages beyond the homepage, or animated video on the homepage.

## Builds on

- [World Management](world-management.md): the one World page at `/worlds/<slug>` and its tabs.
- Frozen Dead Reckoning skins (Requirements 22.x as built): the World's skin data, its painted backdrop, and the skin designer.

## Stories

- [Homepage with a Kiroween switch](../../.kiro/specs/animates-homepage/) — in progress: built in PRs #80–#82; the owner checks remain. A new Animates homepage built around a rendered cast (Moulder, Deep Focus, and a homemade Raspberry Pi robot) in a sunlit maker's living room. A Kiroween switch fades the scene to Halloween night and puts the cast in bedsheet costumes. First-time visitors see Kiroween, and the switch remembers each visitor's choice in their browser. The worlds section shows each World's own painted picture.
- [A World template for any skin](../../.kiro/specs/world-template-for-any-skin/) — in progress: built in PRs #83–#86; Workload Identity Federation, deploy and owner checks remain. The Channel, Mates and devices, Director, settings, buttons, fields, status and dialogs, redesigned so they read only the World's skin data and stay spacious and legible under any of it, over its painted backdrop or none. Each Mate can have an AI-made portrait, painted by Nano Banana in the homepage art's style and saved the way a skin's backdrop is, shown in the Channel and on its card; a Mate without one shows its initial.
- [The plain pages in the Animates look](../../.kiro/specs/animates-plain-pages/) — in progress. Sign-in, My worlds, creating a World, and the device registry in the new default look, with the same spacing, cards, fields and buttons as the World template.
- Agents propose Mate portraits — unplanned, if there is time. A connected agent with setup permission can ask for a Mate's portrait through the Animates MCP, and the owner approves it in Animates as with other agent proposals. Builds on A World template for any skin.
