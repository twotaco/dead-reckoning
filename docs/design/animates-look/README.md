# The Animates look: basic design specs

The default look of animates.world: the homepage, the plain pages (sign-in, My worlds, the registry) and the top bar on every page. A World's own page wears its skin instead, and never reads these values. It comes in two modes: daytime, and Kiroween, Halloween night, which first-time visitors see.

The code is the source of truth. The colours and fonts live in `apps/mission-control/src/platform-look.css`. The stories that built it are in [The Animates Look](../../epics/animates-look.md) epic.

## Logo

The mark is a household device with a personality: a rounded body, two eyes glancing to the side, and a short antenna off to the right whose round tip sends a signal. It says "a device that is connected and up to something".

| Mode | The mark | File |
|---|---|---|
| Daytime | Navy device, white eyes with navy pupils looking right, amber antenna tip and signal arc | [mark-day.svg](logo/mark-day.svg) |
| Kiroween | The same device under a white bedsheet with a wavy hem. The antenna pokes through the sheet and still sends its signal. Dark eye holes, each with a small white glint to the right, so it still glances | [mark-kiroween.svg](logo/mark-kiroween.svg) |

**Wordmark.** The mark sits left of "animates" in lower case, in Fraunces Bold with the soft setting on (`font-variation-settings: "SOFT" 100`) and −0.02em letter spacing. The mark is 1.2 times the type size: 36 px beside 30 px type in the top bar. Leave half a mark's width clear around the whole lockup.

**Smallest size.** 16 px, the browser tab. Below that, use the name alone.

**Keep.**
- The antenna off to the right and the round tip. A stalk in the middle of the top reads as a pumpkin stem.
- The sideways glance. Eyes looking straight out with a centred antenna read as the robot emoji.
- The amber tip and arc as the only colour accent.

**Avoid.** Recolouring the body, adding a mouth, arms or more antennas, rotating it, putting it in a circle or square tile, or using the Kiroween ghost in daytime.

### Where it is used

| Use | File in `apps/mission-control/public/` | Notes |
|---|---|---|
| Top bar | drawn by `src/ui/BrandMark.tsx` | Follows the Kiroween switch |
| Browser tab | `favicon.svg`, `favicon-kiroween.svg` | Thin white (day) or navy (Kiroween) outline so it shows on light and dark tabs. The start-up script picks the visitor's mode, and the switch changes it |
| Older browsers | `favicon-32.png` | Daytime only |
| Phone home screen | `apple-touch-icon.png` | 180 px, daytime device on the cream card colour |

Copies of each are in [logo/](logo/).

## Colour

The main colours. The full token list, including fields, borders and status colours, is in `platform-look.css`.

| Role | Token | Daytime | Kiroween |
|---|---|---|---|
| Page | `--pl-bg` | `#FFFFFF` | `#0E1022` |
| Card | `--pl-card` | `#F7F4EF` | `#171A33` |
| Text | `--pl-text` | `#17152B` | `#F3F0FF` |
| Soft text | `--pl-soft` | `#55526E` | `#B9B5D6` |
| Rule | `--pl-rule` | `#E6E1D8` | `#262A4A` |
| Accent | `--pl-accent` | `#F2A541` amber | `#FF9A3C` pumpkin orange |
| Primary button | `--pl-primary` | `#17152B` navy | `#FF9A3C` orange |
| Dark band | `--pl-band` | `#17152B` | `#07081A` |

Navy and amber are the brand pair. Amber is for highlights and the logo's signal. It is never body text on white, which fails contrast. Text meets 4.5:1 in both modes.

## Type

| Role | Font | Setting |
|---|---|---|
| Display: wordmark, headings | Fraunces | Bold, soft setting on, −0.02em |
| Body, buttons, labels | Figtree | 400 for text, 600 for labels and links, 700 for buttons |

Both are loaded from Google Fonts in `index.html`. Sentence case everywhere. No all-caps labels.

## Shape and space

- **Corners.** Cards and panels 20 px. Fields and inner controls 10 px. Buttons, nav links and chips are full pills.
- **Spacing.** One scale: 4, 8, 12, 16, 24, 32, 48 and 64 px (`--s1` to `--s8` in the World template). Pages breathe: at least 24 px between groups.
- **Glass.** Over a picture, the top bar's links sit on a frosted pill so they read on any part of it.
- **Touch.** Every control is at least 44 px tall.

## Pictures

The homepage cast and World cards are 3D-animated stills: real household devices with big expressive eyes, warm window light, no text in frame. In Kiroween the same devices wear bedsheets with eye holes, friendly and never scary. The full rules, cast and shot list are in [GENERATION.md](GENERATION.md).

## Words

Lead with what people can do: a Halloween mystery, a holiday cabin, a workshop robot sidekick, garden wildlife. Fun and open-ended. Plain sentences, without negatives, implementation rules or punchline pauses.
