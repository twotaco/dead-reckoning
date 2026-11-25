# Animates Docs

Status: proposed

## The epic

Animates Docs is for makers who want to bring their devices to Animates, and for anyone, judges included, who wants to understand what a World is before signing in. A maker opens one documentation site and finds, in plain words and real screenshots, what Animates is, how to create a World, add a device, give it a Mate, watch the Channel, and set all of it up from Kiro with the Animates power. Each page walks through the whole task with pictures of the screens they will actually see, and the pages stay true as Animates changes, because the docs are refreshed whenever a story is finished.

It matters now because Animates has grown past what a homepage and a README can explain, and makers meeting it for the first time have nowhere to learn it step by step. It also shows how the project is built: the docs are written and illustrated by Kiro from the steering, the specs and the running app, and kept current by a Kiro hook. The epic is done when a new maker can go from nothing to a World with a device and its Mate using only the docs, and every screenshot in them comes from the current app and a demo World, never from a real household.

## Not in this epic

- Developer and API reference docs, and contributing guides. These docs are for makers using Animates.
- Help inside the Animates web app, such as tooltips or a help panel.
- Translations. The docs are in English first.
- Marketing pages. The homepage stays in The Animates Look.
- Screenshots of any real World. Pictures come only from the demo World.

## Stories

- [A demo World for screenshots](.kiro/specs/a-demo-world-for-screenshots/) — in progress. A World filled with made-up but believable content (devices, Mates, Channel messages, an episode), owned by its own demo account that a script can sign in to without an emailed code, so tools can open every owner page and capture it. It holds no real household data, and it can be reset to the same starting state with one command, so every screenshot run starts from the same World. It runs against a local or throwaway database, never production.
- The Animates docs site — planned. An Astro Starlight site in the repository, in the Animates look with a dark Kiroween mode, with a first set of beginner pages: what Animates is, creating a World, adding a device, giving it a Mate, the Channel and episodes, and setting it up from Kiro with the Animates power. Pages are written from what is built, not from plans. One command signs in to the demo World and captures every screenshot the pages use, so the pictures can be refreshed whenever the screens change. Published at its own address once the owner deploys it. Builds on A demo World for screenshots.
- Docs follow each finished story — planned. A Kiro hook that notices when every task of a story is checked off, finds the docs pages that story changes, updates their words and recaptures their screenshots from the demo World, and adds a page when the story brings something new for makers. The owner reviews the docs change with the story's own work. Builds on The Animates docs site.
