# Animates homepage imagery: bible

## Style prefix (paste unchanged on every shot)

High-end 3D animated feature-film still, polished stylized realism: real materials (brushed plastic, rubber, glass lenses, matte painted metal, fabric) with appealing cartoon proportions and big expressive eyes, soft global illumination, warm key light with cool rim light, shallow depth of field, cinematic 35mm framing, rich but tasteful colour, crisp detail, no text, no logos, no watermark, no brand names.

## Actors (anchors to generate first)

| Anchor | Who | Description for the first, text-only shot |
|---|---|---|
| MOULDER | Retired robot vacuum, investigator | A round, disc-shaped robot vacuum, charcoal and silver, slightly scuffed bumper; two large expressive cartoon eyes on a small screen-like visor on its top front edge; low brow lines that look suspicious and eager. No arms. |
| FOCUS | Deck security camera, terse informant | A white dome pan-tilt home security camera on a small post mount; its single lens is a big glossy cartoon eye with an iris; a tiny eyelid gives it a dry, guarded look. |
| SPROUT | A small homemade robot (the maker's own build) | A small hand-built robot on a Raspberry-Pi-style green circuit board with a tiny camera module, jumper wires, a 3D-printed orange shell; two LED eyes; curious and cheerful. |

## Setting

A sunlit maker's living room and workbench: plants, wood floor, a pegboard of tools, a window with soft afternoon light. Kiroween variant: the same room at night, moonlight, glowing pumpkins, the devices wearing white bedsheets with eye holes cut out, cute and friendly, never scary.

## Hard rules

1. NO text, letters, numbers or logos anywhere in frame.
2. The devices are household devices first: no arms, legs or mouths added, except SPROUT, who may have small wire arms.
3. Kiroween ghosts are bedsheets with cut eye holes over the SAME device, friendly and goofy; never a resemblance to any existing cartoon ghost character.
4. One light direction per shot: warm window light from the left.

## Shot list

1. Anchors: MOULDER, FOCUS, SPROUT, each on a soft neutral studio background (1:1).
2. Hero: the three together in the living room, mid-conversation, MOULDER looking up suspiciously at FOCUS on the windowsill (16:9).
3. Hero, Kiroween: the same composition at night in bedsheets (16:9).
4. Worlds cards: a cabin-in-the-forest diorama; a workshop diorama; a garden with a deer at dusk (4:3).

## Anchors as made (2026-11-19)

| Anchor | File (web size) | Used for |
|---|---|---|
| MOULDER | `images/moulder-1.jpg` | Every shot with the robot vacuum |
| FOCUS | `images/focus-1.jpg` | Every shot with the dome camera |
| SPROUT | `images/sprout-1.jpg` | Every shot with the homemade robot |
| HERO | `images/hero-day.jpg` | The night hero and the ghost portraits are conditioned on this, so the room stays the same |

The night hero was made from HERO; each ghost portrait from its anchor plus `hero-night.jpg`. The world cards were made from one anchor each. `card-home.jpg` (Home Guardian, 2026-11-21) was made with `card-garden.jpg` and `card-workshop.jpg` as style references: a cube indoor camera with one cartoon eye on a living-room shelf, watching a ginger cat nudge a mug off the coffee table.

## How they were made

Nano Banana Pro (`gemini-3-pro-image`) on Vertex AI in the Google Cloud project `animates-world-1119`, authenticated with `gcloud auth print-access-token`. The full-size PNG originals are not kept in the repository; the web-size JPEGs here are the source for the site.

## Boards

`boards/` holds the approved design canvases as Design Component files: `Home.dc.html` (the homepage and its Kiroween switch), and `Channel.dc.html`, `WorldSetup.dc.html` and `Controls.dc.html` (the World template). They are reference layouts, not production code.
