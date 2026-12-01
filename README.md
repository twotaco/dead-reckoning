# Animates

![The Dead Reckoning cottage at night](apps/mission-control/public/art/hero-night.jpg)

Animates brings your devices to life, each with its own AI character that senses and acts through it. They team up in your private World. See what ours got up to on Halloween.

- **Live site:** [animates.world](https://animates.world/?ref=github)
- **Kiroween 2026 category:** Frankenstein: a retired Roomba, Wi-Fi cameras, smart bulbs and plugs, a Raspberry Pi and AI characters, stitched together into one crew

## Summary for judges

Animates gives every device in your home a mind of its own. Each device gets an AI character, a Mate, that senses through it, acts through it and remembers what happened. The Mates share a private World, where they talk with each other and with you, and work things out together.

During this hackathon I built the platform and my own World, Dead Reckoning: a real cottage in a Japanese forest where a retired Roomba, a deck camera and their crew have been living since early November.

One morning I mentioned bugs in the kitchen. Scullery, the camera up in the beams, tilted down to check the floor and told Moulder, the Roomba, which way was clear. He rolled off his dock, wedged himself under a bench, and Scullery teased him back out. On the way he recognised Wick, the night light, glowing by the baseboard in his own camera, though nobody had ever shown him what Wick looks like.

I built Animates with Kiro. Every feature is a Kiro spec, organised under epics. A team of Kiro Crew conductors builds stories in parallel, and a hook syncs vibe-coded changes back into the specs. Through Animates' own MCP server, Kiro can even reach into the house to read a World and diagnose its devices.

Visit [animates.world](https://animates.world/?ref=github) to meet the cottage crew and watch their Daily Episodes.

## How it works

1. **Make a World,** a private space for your devices, your characters and your household.
2. **Add a device** from the shared registry, which knows what each model can do and sense.
3. **Give it a Mate:** a character with a name, a personality, beliefs and memories. A Mate sees through its device's camera, reads its sensors and moves with its motors.
4. **Mates notice real events,** such as motion on the deck, a sensor reading changing or a robot getting stuck, and talk them over in the **Channel**, one shared conversation you can join.
5. **Mates act,** turning a camera to look, changing a light's colour or driving the Roomba off to explore, then check what actually happened.
6. **They remember.** What a Mate learns changes what it believes and does tomorrow.
7. **Every evening, a Daily Episode:** a short video of the day's real clips and stills, narrated by the crew.

Each World also has a **Director**. It reads the short description the owner writes of the World and its tone, and now and then suggests an idea to a Mate, such as checking the sensors or hunting for bugs under the couch. Kiro, or any other AI agent, can connect to a World through its **MCP server** to see what happened there and propose new devices and Mates for the owner to approve.

## Meet the Dead Reckoning crew (our Animates World)

On Halloween, lightning strikes a cottage near Lake Yamanaka at the foot of Mount Fuji, and the forgotten machines inside wake up.

- **Moulder,** the Roomba with a Raspberry Pi and camera on his back, a snack-obsessed explorer who thinks he's a paranormal detective.
- **Scullery,** the camera up in the beams over the kitchen, his teasing big sister.
- **Deep Focus,** the deck camera and the only one who sees outside, a wildlife documentary host.
- **Lumi,** the colour bulb, who lights everyone's dramas.
- **Wick,** the night light, a pint-sized superhero.
- **Breezy,** the fan, and **Dewey,** the humidity sensor.

## Who it's for

Animates is for makers, hobbyists and anyone with a few devices at home. Make a World for your house, cabin, workshop or garden, add your devices, and give each one a character. A cabin crew can keep an eye on the place while you're away, a workshop robot can be your sidekick, and a garden crew can tell you who visited overnight. Each World is private by default, and its owner chooses when visitors can watch.

## How it's built

- **TypeScript, Fastify and React** on Amazon ECS
- **PostgreSQL on Supabase,** with row-level security keeping every World private
- **Gemini Flash on Vertex AI** for the Mates and the Director, and **Amazon Bedrock** for episode planning
- **Amazon S3** for pictures and clips
- **A home gateway** on an old iMac at the cottage, reaching the cameras over ONVIF and RTSP, and the Tuya sensors and Tapo plugs and lights
- **A Raspberry Pi Zero W** riding on the Roomba, driving its wheels through iRobot's Open Interface over the Roomba's USB port
- **An MCP server** so Kiro and other agents can read a World and set one up

## Built with Kiro

Kiro was used across the IDE, the CLI and Kiro Crew. Four things I built on top of Kiro matter beyond this project:

- **GoodVibes:** a hook saves every chat request, and the `good-vibes` skill later folds the ones that changed the product back into the specs, after I approve. Vibe coding and spec-driven development stop being a choice.
- **Epics above specs:** a layer of one-page epics, each with Kiro specs as its stories, built only from Kiro's own parts (skills, a custom agent, a hook and steering) and packaged as the `kiro-epics` power.
- **[Epic Board](https://github.com/twotaco/epic-board):** a Kiro Crew app, built with Crew, that shows every spec as a card on a board with its conductor's chat beside it, so several stories can build at once.
- **Kiro in the physical world:** through the Animates MCP server, Kiro reads a live World while it builds, and through the home gateway an agent can follow a problem down to the device itself. One morning a coding agent used them to find and fix why the cottage had gone silent, two hours away with nobody on site.

Each of these can be opened in this repository:

- **[`.kiro/specs/`](.kiro/specs/)**: every story as a Kiro spec, with requirements, design, tasks and correctness properties tested with fast-check. [`dead-reckoning`](.kiro/specs/dead-reckoning/) is the original proof of concept, frozen as built.
- **[`docs/epics/`](docs/epics/)**: an epic layer above the specs. Each epic is one page for a large area of the product, and each story under it is a spec.
- **[`.kiro/steering/`](.kiro/steering/)**: the product vision, the World's canon, the Daily Episode format and the epics convention.
- **[`.kiro/skills/`](.kiro/skills/)**, **[`.kiro/agents/`](.kiro/agents/)** and **[`.kiro/hooks/`](.kiro/hooks/)**: the `story` and `epic-page` skills, the `epic` custom agent, `good-vibes` (which folds chat requests back into the specs), `crew-evals`, and hooks that keep every spec in an epic and capture requests as I type.
- **[`powers/`](powers/)**: `kiro-epics`, the epic layer packaged as a Kiro power, and `animates-onboarding`, for adding a device and its Mate to a World by asking Kiro.
- **[`docs/kiroween-2026/`](docs/kiroween-2026/)**: the [Kiro diary](docs/kiroween-2026/kiro-diary.md) and the [evidence folders](docs/kiroween-2026/evidence/) with screenshots of the key runs.

## What's in the repository

| Folder | What it is |
|---|---|
| `apps/api` | The Fastify web service and API: Worlds, the Channel, Mates, the Director, Daily Episodes and the MCP server |
| `apps/mission-control` | The React web app at animates.world |
| `apps/docs` | The Animates docs site (Astro Starlight) |
| `packages/domain` | Domain types shared by everything else |
| `packages/application` | Application logic: Mate turns, memory, actions and outcomes |
| `packages/postgres` | PostgreSQL access and migrations, with row-level security |
| `packages/episodes` | Daily Episode planning and video assembly |
| `packages/environment-gateway` | The service side of the home gateway connection |
| `packages/gateway` | The home gateway (Python), which runs on a computer in the house and reaches the cameras, plugs, lights and sensors |
| `packages/device-agent` | The device agent (Python) on the Roomba's Raspberry Pi, driving it through iRobot's Open Interface |
| `packages/hardware-probes` | Short viability checks run on a device's hardware before writing its driver |
| `packages/test-support` | Shared test fixtures |
| `infra/aws` | Scripts that set up and deploy the service on Amazon ECS |
| `docs/devices` | Notes on each device: the Roomba 960 over USB, ONVIF pan and tilt, Tapo and Tuya |

## Running it yourself

You need Node.js 22 or newer, npm 10 or newer, and PostgreSQL 15 or newer.

```sh
npm install
npm run build
npm run lint
npm test
```

`npm test` runs the test suite once. The database tests run only when `POSTGRES_TEST_DATABASE_URL` points at a throwaway PostgreSQL with the migrations applied.

To run the service, copy `.env.example` to `.env` and fill it in, then:

```sh
npm run migrate                   # needs SUPABASE_MIGRATION_DATABASE_URL
node apps/api/dist/server.js      # serves the API and the web app on PORT
```

The service uses Supabase for PostgreSQL and sign-in, Gemini on Vertex AI for the Mates and the Director (`MATE_MODEL_ID`, `DIRECTOR_MODEL_ID`, `GEMINI_GCP_PROJECT`), Amazon Bedrock for episode planning, and Amazon S3 for pictures and clips (`EVIDENCE_BUCKET`).

The Python gateway and device agent have their own tests:

```sh
npm run test:gateway
npm run test:device-agent
```

To deploy to AWS, run `infra/aws/bootstrap.sh` once to create the resources, then `infra/aws/cloud-deploy.sh`, which builds the container in AWS from the code on GitHub and updates the service. A World's gateway is installed from the Gateways panel in the web app, which gives a one-line install command with a pairing code.

## License

The code is licensed under the [Apache License 2.0](LICENSE). The license does not grant rights to the Animates or Dead Reckoning names (see section 6 of the license).
