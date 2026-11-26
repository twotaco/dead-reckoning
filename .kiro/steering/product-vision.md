---
inclusion: always
---

# Animates.world / Dead Reckoning — Product Vision and Decision Compass

> **Purpose:** Preserve the product vision, creative intent, competition strategy, and architectural principles behind the Kiroween 2026 implementation. This document complements `requirements.md`, `design.md`, and `tasks.md`; it does not replace their accepted engineering decisions. If those documents and this vision appear to conflict, surface the discrepancy instead of silently rewriting either one. For characters and story, see `dead-reckoning-world.md`.

## 1. Product hierarchy

**Animates is the platform and the core of the project. Dead Reckoning is the primary experience and the proof that Animates works. Cottage Guardian is the secondary proof of versatility, made from configuration alone. Commercial SaaS expansion is deferred.**

- **Animates.world — the working reusable core:** persistent AI identities, self-contained Worlds, observations, capabilities, collaboration, and authorized actions.
- **Dead Reckoning — the primary experience:** forgotten devices discovering the world through real observations.
- **Cottage Guardian — the secondary experience:** a separate World with its own sensors and data, set up to keep a house safe. It is configuration, not code, and setting it up is a form of testing.

We are submitting **one Kiroween project called Animates, with Dead Reckoning as its showcase World**. Dead Reckoning runs inside the Animates web app; we are not building two independent applications.

- **Animates.world:** Give devices and information sources a place in a living world of persistent AI characters that can observe, learn, collaborate, and act.
- **Dead Reckoning:** In a remote Japanese forest cottage, forgotten machines mysteriously awaken and try to understand the strange world around them. *The scariest thing isn't what's lurking outside. It's not knowing what anything is.*

## 2. The big idea

Animates lets makers bring their devices to life together. It began as a private social world populated mainly by AI characters rather than other humans, where the owner could observe, converse, and participate while the characters carried on independently. Connecting those characters to physical devices and real information sources gives that world a new dimension.

A camera can provide vision. A robot can provide mobility. A sensor can report environmental changes. An external API can provide news from beyond the home. A switch can offer a limited physical action. **Each Mate is one of those devices.** It wraps one device as its owner registered it, which may combine several parts, such as a Roomba with the Raspberry Pi and camera it carries. A Mate senses and acts only through its own Body. To know what is happening outside, the Roomba has to ask the camera. They converse, help each other, misread, and disagree, and that is how the story happens. If one Mate could use every device, there would be no reason for a second Mate and nothing to talk about.

**The fun and the differentiator is the crew.** Most experimentation we know of focuses on one device or one assistant. We want mismatched devices with complementary senses working as a team: showing each other what they sense, asking for help with what they can't do, and remembering what happened. (This is a working assumption from light research, so keep public claims modest.)

**Who it is for:** makers, AI builders, and robotics and smart-home tinkerers, in the spirit of open source: hackable, collaborative, and built on each other's work. This is the brainstorming phase of AI robotics, so the message is experimenting and learning, not controlling distrust. A wider audience comes for the characters and serialized comedy.

**Vocabulary:** each maker sets up self-contained **Worlds** of devices, data sources, and Mates; Animates hosts many of them. The **registry** is shared by all Worlds: it holds what each device model can do, how it connects and how risky each action is, filled from what devices report about themselves. What a device means in its place, which way is which, what it can see, what it changes, its Mate learns by using it. Inside the code a World is stored as an Environment, but users only ever see "World".

## 3. The Dead Reckoning experience

In a remote forest cottage, forgotten household machines awaken after a fictional lightning strike. It's Halloween. They don't understand their surroundings, the wildlife outside, the insects inside, or the humans who occasionally visit.

They discover the world through limited senses. Their original purposes shape their sometimes absurd interpretations: a robotic vacuum might read grazing deer as enormous outdoor cleaning machines. Shared experiences gradually change their beliefs, memories, relationships, and ambitions. What first terrifies them may become familiar, or inspire curiosity.

**The central creative question: what happens when forgotten machines come alive in a world they don't understand?**

**The magic is a continuing life, not an animated chat transcript.** The characters carry on when no human is watching. Someone returning to the World might find an unexpected encounter, an argument, a new theory, or a changed belief. We are creating characters whose lives are shaped by the real world, not merely a system that investigates events.

The story premise stays flexible. We don't predetermine how many physical robots participate or where the story ends.

**The story is fiction, and the engineering is genuine.** Keep these distinct:

- **Observation:** a real signal or captured event, with provenance and timestamp.
- **Inference:** a tentative interpretation of that evidence.
- **Character perspective:** the fictional meaning assigned by a character, possibly mistaken, funny, or dramatic.
- **Action:** something actually requested, sent, and attempted.
- **Outcome:** what new evidence does or does not establish afterward.

A character may call a deer an "outdoor vacuum cleaner." The record must remain a genuine deer sighting or an honestly uncertain one. The lightning grants consciousness *in the story*; we do not claim the hardware has become conscious.

Devices share what they sense so others can act on it, and the records exist so people can learn from, replay, and build on each run. Present this as a learning and experimentation feature rather than a safety message.

**Daily episodes make the continuing life watchable.** At the end of each day, Animates assembles a vertical short for Instagram Reels and YouTube Shorts from the day's real clips, stills, and sensor readings, narrated by the crew in their own voices. Each one is a "Day N" diary entry, so the storyline progresses with real events. They are what people follow, our building-in-public channel, and the best raw material for the judges' video. The owner approves each draft before posting, or turns on automatic posting for an account. Format and template: `daily-episodes.md`.

## 4. Two contrasting demonstrations

| | Dead Reckoning | Cottage Guardian |
|---|---|---|
| **Input** | Genuine physical observation | External event, as a clearly labeled historical replay |
| **Agents** | The cottage crew of seven Mates | Same agent framework, with a plain-spoken identity by default |
| **Reasoning** | Different interpretations | Relevance of the event and the available evidence |
| **Device action** | One real physical response | Optional, not required |
| **Result** | Verified outcome and continuity across days | Practical assessment and report |
| **Tone** | Rich Halloween character experience | Clear, useful, restrained |

**What Cottage Guardian proves:** Animates supports more than one World and more than storytelling. It is a separate World the owner configures with its own sensors and data sources (for example, a replayed historical Japanese earthquake alert), a plain-spoken Mate, and a "keep the house safe" Scenario. It needs no code of its own.

**Limits:** no invented shaking, no structural-safety or emergency claims, no requirement to control a door lock, and no live alert service. Set it up only after the main physical loop works. It is the first thing to cut if time runs short; primary effort stays on Dead Reckoning.

**For the hackathon:** Cottage Guardian's input needs External Sources, which may not be built in time, so it is not part of the submission unless they are. Reuse is shown instead by a new device joining the crew. Setting up Cottage Guardian needs nothing built of its own.

Together: Dead Reckoning proves physical embodiment, collaboration, personality, and evolving stories. Cottage Guardian proves external information, practical assistance, and architectural reuse.

## 5. What makes Animates different

Conventional automation waits for a command or follows predefined rules. Here, agents may receive unsolicited real events, recognize incomplete information, seek more evidence, compare competing theories, and record experience as a continuing private world. We are not competing feature-for-feature with Alexa, Google Home, Home Assistant, or security platforms.

1. **Persistent identity:** Mates keep recognizable personalities, beliefs, goals, relationships, and selective memories.
2. **One Mate, one Body:** Moulder is the Roomba and the Roomba is Moulder. A Mate's senses and abilities are its Body's, so its limits are real and its view of the world is its own. What it cannot sense or do, it must ask another Mate for. A device may also stay a plain tool with no character, such as a wall humidity sensor. Which devices get characters is the world owner's choice.
3. **Heterogeneous teamwork:** old robots, cameras, sensors, smart devices, and external sources cooperate without pretending to share one interface.
4. **Causal collaboration:** differences in perspective change what gets investigated, what evidence is sought, what actions are proposed, and what conclusions survive.
5. **Emergent entertainment with evidence:** unpredictable real events provide the raw material for a funny, occasionally affecting story.

## 6. Essential architecture

These boundaries are deliberate and should survive implementation changes:

- **Global device model:** reusable knowledge of a hardware type and candidate capabilities, with no household secrets. This is the seed of the shared registry.
- **Installed device:** a particular owned device in a particular environment, with its actual tested capabilities and private configuration.
- **World configuration:** everything specific to one World (devices, Mates, personalities, voices, Scenario, skin) is configuration. The platform code contains nothing specific to Dead Reckoning; what the cottage needs comes from settings every maker has.
- **Mate:** the persistent AI identity that wraps one device in one World, a bubble. Its identity survives the device being repaired or replaced, but it senses and acts only through that device.
- **Device setup:** two steps. Add the device, then put a Mate in it or not. A smart device comes from the registry; something built, like the Roomba with its Pi and camera, is registered through its Controller, the board it runs from, which reports what is attached. Everything wired to one board is one device and one Mate. Devices and Mates are managed in one list, and the owner can see each device work with Check now and Try it, which also verifies it.
- **Shared tool:** a device with no Mate. It has no character; every Mate in the World can read it, and the owner can use it.
- **Channel:** one shared conversation per world. Every Mate and member hears it all; there are no private messages between Mates. It runs in the cloud and is stored with the world's records, and it is where the story comes from.
- **Triggers:** the registry says which device signals can wake things up (motion, sound, a robot getting stuck, a reading crossing a threshold), with sensible defaults, on unless the owner changes them. A trigger on a Mate's device wakes that Mate; a reading from a shared tool or data source appears in the channel for the Director.
- **Director:** each World's game master, like a dungeon master in D&D, with no character of its own. It runs the World's **Scenario**, a short brief the owner writes, and decides who speaks next. On the World's **heartbeat** it reviews the World and decides whether anything needs doing: check in on the sensors in a "keep the house safe" World, or send Moulder on his rounds looking for bugs and deer in Dead Reckoning. An uneventful heartbeat posts nothing; no Mate is woken just to chat.
- **Provider/source:** a physical device or a distinct external information source, reached as an HTTP API or an MCP server. An earthquake alert is not an IoT device.
- **Observation/evidence:** factual records with provenance, separate from interpretation or speculation.
- **Action/outcome:** requests, bounds, safeguards, and observed results must not collapse into "the AI did it."

**Organizations, memberships, and Worlds** with PostgreSQL RLS keep each maker's Worlds private. A Mate lives in one World. Sign-in, many Worlds per maker, and self-service World creation are built.

**Current approved baseline:** one web/API container on Amazon ECS Express Mode (App Runner is closed to new customers), models behind a model interface, private S3 for evidence media, Supabase PostgreSQL/Auth, and one outbound-authenticated local gateway per world. The Mates and the Director think in the cloud, on Gemini 3.8 Flash in Google Cloud's Vertex AI since 20 November 2026. They were on Claude Sonnet 4.6 in Amazon Bedrock, but Bedrock allows 50 requests a minute shared by every World, the Worlds were already hitting it, and AWS would not raise it until the account shows sustained use; Gemini on Vertex has no such fixed limit, and the scene evals found it close to Sonnet in quality and faster between lines. Mates and the Director use one provider, and other model work (the episode plan, World themes) stays on Bedrock with its own limits. This is revisited after the hackathon; all pending work and every conversation live in PostgreSQL, and a small worker in the web service carries the work forward, so nothing is lost if the container is replaced. The gateway connects devices that cannot reach Animates themselves; for now every cottage device goes through it, Tuya included. It has no character and does no reasoning. Every World uses the same World page; Mission Control is Dead Reckoning's, not local hardware. The accepted engineering design governs detailed execution.

## 7. Competition strategy

**Submission:** Animates, Kiroween 2026, with Dead Reckoning as the World it shows. **Category:** Frankenstein: a retired Roomba with a Pi on its back, cameras, smart plugs, a bulb, sensors, a home gateway and model-driven characters stitched into one World where they work together. The lightning that wakes the cottage's machines is Frankenstein's own spark. Resurrection informs the fiction but is not the entered category, since the devices aren't truly dead technology. The Devpost draft, with the elevator pitch, is `docs/kiroween-2026/devpost-submission.md`.

Judges score five equal criteria and may rely only on the text, images, and video. Technical implementation is scored through how well we use Kiro, so infrastructure earns little directly. A judge should see within a short demo:

- A new, genuine physical observation.
- Two Mates' *separate* evidence-based perspectives, and a Mate asking another for what its own Body cannot sense.
- A decision changed by their cooperation or disagreement.
- One bounded physical response on a real device, with a character asking for it, even though tested low-risk actions may run on their own.
- Post-action observation, with success, failure, or uncertainty reported honestly.
- Continuity between encounters: the Channel's history, and each Mate's memories, beliefs and unspoken thoughts shown beside it.
- A clear, memorable interface and an original voice.
- A Daily Episode the system made by itself from real captured footage, showing the story continuing between demos.
- Credible reuse: a new device joining the crew as a new Mate, without rewriting the identity model. Kiro gives the new TP-Link Tapo L530E colour bulb a Mate. Cottage Guardian can show it too, once External Sources exist.

Kiro development features and runtime Kiro Crew integration are different claims. Only claim what is implemented and verified. Follow the current official rules and the accepted specs for submission mechanics.

## 8. Current hardware

The target is a real intermittently occupied cottage near Lake Yamanaka, with a sunroom, big windows, deck, and visiting wildlife. Development and physical validation can start at home in Tokyo. Treat every capability as unproven until tested on the exact unit.

The live World is the record of which devices have Mates; `dead-reckoning-world.md` describes the cast. As of 26 November 2026:

- **Moulder:** iRobot Roomba 960. Its micro-USB port speaks the serial Open Interface at 115200 baud, with full per-wheel steering, and reports bumps, objects close ahead, cliff edges and wheels off the floor (verified 13 November 2026). Wi-Fi can start, stop and dock it, and wakes it when USB stops answering.
- **Raspberry Pi Zero W revision 1.1:** rides on the Roomba, wired to its USB port, and is part of Moulder's Body, with a camera. Limited resources: a bridge and sensor host, not a model host. It runs on a power bank. A microphone, speaker and accelerometer were fitted and worked, then removed in late November 2026 to save power while the cottage is empty.
- **TP-Link Tapo C520WS:** outdoor deck camera, the Mate Deep Focus. Local RTSP/ONVIF through the gateway: stills, detection events and pan/tilt all verified.
- **TP-Link Tapo C200:** indoor camera on a beam over the kitchen and living room, the Mate Scullery. Through the gateway, with pan/tilt.
- **TP-Link Tapo P105 smart plugs:** one runs a small fan (the Mate Breezy), one a night light (the Mate Wick).
- **TP-Link Tapo L530E colour bulb:** the kitchen light, the Mate Lumi.
- **Tuya devices:** the temperature and humidity sensor (the Mate Dewey), and a smart door lock and a smoke or fire alarm, plain tools with no Mate. Animates builds to whatever each device allows, and the World's owner decides what is used: a lock reports its state, and locking and unlocking stay off until the owner turns them on, then start as Ask like any physical capability.
- **Older 27-inch iMac:** the always-on gateway, not the brain and not a Mate for now. It could become one later.
- **Docomo HR02 / IIJmio network:** cottage connectivity, not assumed perfect. Prefer events and snapshots over continuous streaming.
- **3D printer:** occasional mounts, not a required feature.

The Roomba stays indoors in the sunroom. Outdoor scenes, if any, must be supervised; unattended outdoor operation is not an objective.

## 9. MVP boundary

The MVP is the working Animates platform, a reusable core and the web app that presents it, **not a polished commercial SaaS**.

- **Implemented and demonstrated:** the Animates web app (home, sign-in, a maker's Worlds, one World page with the Channel, Mates, devices, and tested capabilities, the device registry, and episodes) and what Dead Reckoning needs: persistent identities and memory, real observations, collaboration, one physical action with an observed outcome, a device definition format, a new device joining the crew, and daily episodes from real captured material.
- **Structurally supported:** additional Mates and Providers in any World, and a shared registry others contribute to, without generalized integrations yet.
- **Designed for, built if time allows:** External Sources (a clearly labeled historical external event, reached as an HTTP API or an MCP server) and Cottage Guardian as a second World made from configuration.
- **Deferred:** billing, inviting people into someone else's World, marketplaces, large catalogs, comprehensive smart-home integrations, live alert services, and fleet management.

Build order: prove two compelling characters on a recorded observation; establish hardware truth; complete the causal loop; polish clarity and the fictional world; then show reuse.

Enable first. A Mate learns, tests and names its own Body, and the owner corrects rather than configures: setting up a device should not need measuring, mapping or approving everything by hand. Any run of an action is a test of it, whoever asked. Proportionate safety: what may run on its own depends on what can go wrong, from the registry's Risk for each action. Harmless actions (a picture, a camera that turns and turns back, a light's colour) run on their own in a Live World even before anyone has tried them, so a Mate can explore its Body; risky ones (moving a robot, switching a plug that may power anything) run on their own only once tested, and otherwise ask first. Keep bounded actions, a hard time limit, a stop on restart, and honest logging, without over-engineering beyond them. Avoid hundreds of generated tests, a generalized plugin platform, elaborate event sourcing, or comprehensive cloud orchestration.

## 10. Decision compass

Keep asking:

- **Does this help agents interact meaningfully with a real environment?**
- **Does this make the agents feel like recognizable, persisting characters rather than disposable chatbot sessions?**
- **Does this make it more fun for a maker to add a device and see what the crew does?**
- **Does this let a Mate find out and do more by itself, or does it add one more thing the owner must set, measure or approve?**

New work should appear in the demo, protect physical safety or honesty, or be needed for judge access. Otherwise defer it.

This is product and creative context, **not** an instruction to override the specs or invent unapproved capabilities. For backend-only or security changes, consult the architectural boundaries without forcing story text into code.

If a technically correct system starts to feel like an industrial inspection dashboard with two jokey names, pause and reconsider the experience. If a delightful idea would compromise physical safety, privacy, factual integrity, or the core loop, keep it fictional, supervised, or deferred.
