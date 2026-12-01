# Devpost submission draft

Working copy of the Devpost fields. Paste each section into its field; this file is the record of what was submitted.

## Project name

Animates

## Elevator pitch (175 of 200 characters)

Animates brings your devices to life, each with its own AI character that senses and acts through it. They team up in your private World. See what ours got up to on Halloween.

## Category

Frankenstein

## Thumbnail

`apps/mission-control/public/art/hero-night.jpg`, cropped to 3:2, with the Animates wordmark small in a corner.

## Project story

## Summary for judges

Animates gives every device in your home a mind of its own. Each device gets an AI character, a Mate, that senses through it, acts through it and remembers what happened. The Mates share a private World, where they talk with each other and with you, and work things out together.

During this hackathon I built the platform and my own World, Dead Reckoning: a real cottage in a Japanese forest where a retired Roomba, a deck camera and their crew have been living since early November.

One morning I mentioned bugs in the kitchen. Scullery, the camera up in the beams, tilted down to check the floor and told Moulder, the Roomba, which way was clear. He rolled off his dock, wedged himself under a bench, and Scullery teased him back out. On the way he recognised Wick, the night light, glowing by the baseboard in his own camera, though nobody had ever shown him what Wick looks like.

I built Animates with Kiro. Every feature is a Kiro spec, organised under epics. A team of Kiro Crew conductors builds stories in parallel, and a hook syncs vibe-coded changes back into the specs. Through Animates' own MCP server, Kiro can even reach into the house to read a World and diagnose its devices.

Visit [animates.world](https://animates.world/?ref=devpost) to meet the cottage crew and watch their Daily Episodes. Sign in with the judges' account in the testing instructions to follow the Channel live, and set up a World of your own. [Check once the judges' account exists.]

## Inspiration

My nephew loves my old Roomba. He follows it around the room and talks to it, and every visit he asks if he can play with it. Its app stopped being supported years ago, so when I put in a new battery this autumn, I wanted more than a Roomba that moves. I wanted one that talks back.

Smart home devices are useful, but they wait for an app or a rule to tell them what to do. So the question became:

**What if each device had a mind of its own, and believed it *was* the device?**

A Roomba that only bumbles its way around sweeping the floor becomes one you can send to find or do something. A deck camera that only detects "motion" now recognises the deer crossing every night, and warns you when a bear or wild boar comes by. Give them characters and one shared conversation, and they can explore, help each other, and help you. I gave the Roomba its first mission: find where bugs are getting into the cottage. The deck camera has already spotted deer and badgers.

I knew nothing about hardware when I started. I bet on Kiro figuring it out.

## What it does

Animates is a home for AI characters that live in real devices.

The next wave of AI is robotics, and most people will never design a circuit or build a robot that moves. They don't need to. The bodies are already in their homes: a robot vacuum, cameras, bulbs, plugs and sensors. Animates gives makers and everyone else a fun way into AI and robotics with the devices they already own.

It's useful from day one, too. Dead Reckoning is my real holiday cottage, empty for weeks at a time, and the crew keeps an eye on it while I'm away: the deck camera watches the wildlife and calls out when something big comes by, the humidity sensor notices the damp, and when something breaks, an agent can go in and fix it from two hours away.

How it works:

1. **Make a World,** a private space for your devices, your characters and your household.
2. **Add a device** from the shared registry, which knows what each model can do and sense, and how to connect to it.
3. **Give it a Mate:** a character with a name, a personality, beliefs and memories. A Mate sees through its device's camera, reads its sensors and moves with its motors.
4. **Mates notice real events:** motion on the deck, a sensor reading changing, a robot getting stuck. Like people, each Mate has a private thought about what it noticed and speaks only when it has something worth saying. When it does, it's in the **Channel**, one shared conversation you can join.
5. **Mates act on their own.** They decide for themselves when to turn a camera to look, change a light's colour or go exploring. You can also ask any of them to do something, find something out or tell you what they've seen, right in the Channel.
6. **They remember.** What a Mate learns changes what it believes and does tomorrow.
7. **Every evening, a Daily Episode:** a short video of the day's real clips and stills, narrated by the crew.

![The kitchen run: Scullery checks the floor from above and tells Moulder which way is clear](https://raw.githubusercontent.com/twotaco/dead-reckoning/main/docs/kiroween-2026/gallery/03-kitchen-run.jpg)
*The kitchen run: Scullery checks the floor from above and tells Moulder which way is clear.*

Each World has a **Director**, the keeper of its Scenario: a short description you write of the World, its tone and what it needs. Every few hours it looks over the World and may nudge a Mate with an idea, such as a check on the sensors or a bug hunt under the couch. The Mate is free to ignore it.

**Built for AI to help run it.** Cloud services have had this for years: an agent can read the logs, find the fault and fix it. Physical devices usually don't, and when one goes quiet in a remote empty house, you're on your own. Animates has an **MCP server** that lets Kiro, or any agent, read a World (its Channel, why each Mate spoke, device health), look up what each device model can do in the registry, and draft new devices and Mates for you to approve. The gateway is reachable too, so an agent can follow a problem all the way down into the device and "talk" to it.

**Meet the Dead Reckoning crew.** Our world scenario: On Halloween, lightning strikes a cottage near Lake Yamanaka at the foot of Mount Fuji, and the forgotten machines inside wake up...

- **Moulder,** the Roomba with a Raspberry Pi and camera on his back, is a snack-obsessed explorer who thinks he's a paranormal detective: *"SCULLERY! I FOUND A CLUE! Wait, no, it's a dead bug. EVEN BETTER, NOM NOM NOM!"*
- **Scullery,** the camera up in the beams over the kitchen, is his teasing big sister: *"Moulder, that isn't a paranormal anomaly. That's your own face in the oven door."*
- **Deep Focus,** the deck camera and the only one who sees outside, is a wildlife documentary host: *"Crikey, would you look at this beauty! A deer right by the deck fence!"*
- **Lumi,** the colour bulb, lights everyone's dramas: *"Nobody panic! I have the emergency disco palette on standby!"*
- **Wick,** the night light, is a pint-sized superhero: *"Stand down, everyone! It's just a rolled-up hiking sock. Another shadow conquered!"*
- **Breezy,** the fan, takes life one gentle gust at a time, and **Dewey,** the humidity sensor, reads the weather and everyone's moods.

## How we built it

### Core stack

- **TypeScript, Fastify and React** on Amazon ECS
- **PostgreSQL on Supabase,** with row-level security keeping every World private
- **Gemini Flash on Vertex AI** for the Mates and the Director; **Amazon Bedrock** for episode planning
- **Amazon S3** for pictures and clips
- **A home gateway** on an old iMac at the cottage, reaching the Tapo camera over ONVIF and RTSP, Tuya sensors, and Tapo plugs and lights
- **A Raspberry Pi Zero W** riding on the Roomba, driving its wheels through iRobot's Open Interface over the Roomba's USB port
- **An MCP server** so agents can read and set up a World

### Built with Kiro

I used Kiro across the IDE, the CLI and Kiro Crew, with specs, steering, hooks, skills, a custom agent, powers, MCP and property tests. Four things I built on top of Kiro matter beyond this project.

**1. GoodVibes: vibe code freely, and the specs catch up.**
Spec-driven development works until you start iterating. A quick request in chat ("hide that install line once it connects") changes what the product does, and the spec quietly falls behind the code. A few days later, nobody can tell which behaviour was wanted and which was an accident.
- **What I built:** a hook that costs no credits saves every request as I type it, one file per session. Later, the `good-vibes` skill sets aside anything that can't change a product (questions, logs, git help), matches the rest to commits, finds the spec that owns each one through its epic, and proposes changes. It edits nothing until I approve.
- **The aha:** its first run, in the Kiro CLI, read 598 requests from 8 sessions and found three behaviours live in production that no spec described. It also told a deliberate change from drift: a limit nobody had asked for was reported to me, not written into a spec.
- **Worth adopting:** vibe coding and spec-driven development don't have to be a choice. "Sync this session back to the spec" would make the spec the contract again, whichever agent did the building.

**2. Epics above specs: where does a project's first spec end?**
A new project can't start with a spec for a login page, because a feature means nothing without the product around it. So my first spec was the whole prototype. It worked, until I wanted to change something. Then I could either keep growing one huge spec, or write small specs that all pointed back to it, with two sources of truth arguing over every requirement. Specs are shaped like features, and a product needs a level above them.
- **What I built:** epics, an agile layer made only from Kiro's own parts. Each epic is one page for a large area of the product, and each story under it is an ordinary Kiro spec. A `story` skill makes "which epic?" the first question of every new spec. A custom `epic` agent may only write epic pages, a hook flags any spec without an epic, and one line of steering holds it together. I packaged it all as a power, `kiro-epics`, and tested it in an empty project.
- **Why it matters:** the epics lay out the whole product once and give every new spec a home. They also split the work into areas that rarely touch the same code, so several can be built at the same time.
- **The aha:** the wording of a skill decides the experience. Over five runs, rewording alone turned it from a survey into a hang and then into a real design discussion. In the empty project, Kiro's Spec agent ignored the power until the skill wrote its own steering file first.
- **Worth adopting:** an epic level in Kiro itself, and a way for powers to install steering.

**3. Epic Board: running Kiro Crew as a development team.**
With the work split into epics, I gave each area its own Kiro Crew conductor, running on AWS and building stories from the specs as pull requests, one task group at a time. The first MCP story was nine pull requests in about a day, taking the test suite from 380 to 619 tests. But with several conductors running, Crew became one long list of sessions, and I couldn't see which were working, which were waiting for me, which had stalled and which were done.
- **What I built:** Epic Board, a Crew app that I built with Crew. Every spec is a card under its epic on a kanban board, which I can filter by epic. Each card shows how many of its tasks are done, read from the spec's `tasks.md`, and moves to Done when they all are. Clicking a card opens that story's conductor chat beside the board, so I can answer its question, or take over the next step myself to deploy and test.
- **Why it matters:** I now always have several stories building at once, one per epic. My job became what a product owner does: checking, testing, deploying and shaping requirements. [Check whether Epic Board is a separate Best Kiro Crew App entry.]
- **The aha:** I once gave the crew a prompt that contradicted the spec. It followed the spec, which was right. It also checked exactly what it was told to: it ran the tests but not the linter, and a test that skips without a database looks just like one that passes. Those checks now live where every agent reads them.
- **Worth adopting:** a board view of Crew's work. Also: build in one session and review in another. A separate review found something in each of the last three pull requests of one story.

![Epic Board: every story in an epic with its task progress, and the Kiro chat building it beside the board](https://raw.githubusercontent.com/twotaco/dead-reckoning/main/docs/kiroween-2026/gallery/14-epic-board.jpg)
*Epic Board: every story in an epic with its task progress, and the Kiro chat building it beside the board.*

**4. Kiro reaching into the physical world.**
Animates has its own MCP server. Kiro connects to one World with a token the owner can rotate or revoke, and reads it: the Channel, why each Mate spoke, and device health. Kiro Crew reads the live World while it builds, so it checks what really happened before it guesses. [Add the onboarding run, in which Kiro adds the colour bulb and drafts its Mate, only once it's recorded.]
- **The aha:** connecting Kiro found a bug no test had. The site answered OAuth discovery with a web page, and Kiro tried to read it as JSON.
- **Worth adopting:** wrap devices and Worlds as MCP tools, and Kiro can work on a real house as well as its code.

**More I built on top of Kiro:**
- **Correctness properties that catch real bugs.** Kiro writes correctness properties into every design, and they're tested with fast-check. A small reporter logs every counterexample a property finds. Two caught bugs in how agent credentials rotate and retry before anything shipped.
- **Crew evals.** A skill that runs scene evals on demand: scripted moments a viewer must see, scored for whether the Mates stay in character and invent nothing. Character quality is measured, not guessed.
- **A hook that keeps the plan whole.** It costs no credits and flags any new spec that doesn't belong to an epic.
- [Only if built by submission: **Docs that follow the specs.** When every task of a story is checked off, a hook updates the Starlight docs pages that story changed and recaptures their screenshots. I built a version for last year's project that ran on every chat message and cost far too much. Tying it to a finished story keeps it cheap and the docs right.]
- [Only if finished: **The Animates onboarding power,** which lets Kiro add a device and give it a Mate in a real World.]

**Steering that loads only when it's needed.** Two steering files are always in context: the product vision, which every decision is checked against, and one page that ties specs to epics. The others load only when an agent touches matching files. The World and character canon loads for character and story code, and the Daily Episode rules load for episode code, so an agent fixing a database migration never carries the cast in its context. Steering explains intent, specs record decisions, and when the two disagree the agent says so instead of quietly picking one. One rule mattered more than any other: the platform code holds nothing specific to Dead Reckoning, so every name, voice and device comes from the World's settings. That rule is why Animates is a platform, not a one-off.

**Each Kiro surface for what it does best.** The IDE was where I wrote specs and reviewed changes. The CLI ran long jobs without a window open, like GoodVibes' first sync. Kiro Crew built stories in parallel on AWS while I tested at the cottage.

**And underneath all of it, specs as the contract.** Every story is a Kiro spec, and the specs carried each story from one session to the next. I also experimented with Kiro Crew's other harness, Claude Code on Amazon Bedrock, to see how Crew works on its second backend. The specs held either way: the crew built from the same requirements, design and tasks, whichever harness ran it.

### How Kiro shaped the system

The specs set the rules every agent followed. One line, from the story where a Mate learns its own body, sums up the whole idea:

> "THE Mate's instructions, for its Thoughts and for its lines, SHALL say that Body_Knowledge is what it learned by using its own Body, that it outranks its memories, beliefs and its character's picture of itself, and that only its Body as given now outranks it."

What a Mate has learned by using its own body comes before what its character believes. Moulder can be as wild as he likes about what's under the couch, but when his bumper says there's a wall, there's a wall.

Kiro also surprised me by talking me out of my own design. I questioned a plan that built a whole OAuth server. Kiro checked its own MCP documentation, confirmed that a revocable token would do, and moved OAuth to a later story.

## Challenges we ran into

1. **The Roomba "couldn't" be driven.** Everything I read said the 960 has no serial interface.
   → Its micro-USB port turned out to speak iRobot's Open Interface, with separate speed control for each wheel. On its first drive, the CLI steered it by hand, photo by photo, to a stool shaped like a rhino. It drove "forward" and the rhino got smaller: the camera and the Roomba were facing opposite ways.
2. **Mates talking in circles.** They sounded right but repeated themselves for hours.
   → Reading the World through my own MCP server showed why: each memory recorded how a Mate sounded, not what it learned. I rebuilt memory around facts, and measure "freshness", the share of lines that repeat nothing a Mate said before.
3. **A silent World, two hours away.** One morning no Mate had spoken for 11 hours, while the camera's own app had sent me 5 to 10 animal alerts. All I told my coding agent was that nobody had spoken and the camera had seen animals.
   → What happened next was one uninterrupted run, with no second prompt from me:
   - **The World:** through the Animates MCP tools, it saw the camera still sending a picture every 30 minutes, but no events.
   - **The gateway:** over the cottage's private network, the old iMac's log showed one motion event since 5 a.m.
   - **The camera:** it asked the camera what it can report: motion, people, pets, line crossing and tampering. The gateway had been listening only for motion.
   - **The fix:** it changed the gateway to keep every kind of event, and installed and restarted it remotely.
   - **The proof, by chance:** while it was still working, the camera saw real motion on the deck. The agent noticed the event arrive, followed it from the camera through the gateway into the World, and saw Deep Focus describe the picture and Moulder answer within ten seconds.

   I hadn't asked it to verify anything, and it didn't need to stage a test event or ask me to go and look. The cottage happened to stage the exact event it had just fixed, mid-run, and the agent recognised it for what it was.

   This is what I built the tooling for. Cloud services have long let an agent look inside and fix things. Here an agent went into a house two hours away, through the World, the gateway and the camera itself, and fixed how the devices are controlled, without anyone on site.

4. **A brain on a power bank.** Moulder's Pi runs on a phone power bank, and every recharge is a trip.
   → I stripped the Pi down "Voyager style": no screen, no Bluetooth, one kept connection instead of a new one every request. Moulder also had a microphone, a speaker and an accelerometer. They worked, and he could hear, speak and feel movement, but alone in an empty cottage he had nobody to talk to, so I took them off to save his battery.

## Accomplishments that we're proud of

- **A World that keeps living when nobody is watching:** more than 3,700 Channel messages and 19 Daily Episodes since November 6. [Recount just before submitting.]
- **A Roomba I had given up on,** now a character that moves when it wants to look.
- **A Raspberry Pi that extends a body.** A camera, microphone, speaker and accelerometer were all added to Moulder and used by his Mate, which shows how far one board can take an old device.
- **Mates that recognise each other.** Moulder picks out Wick's glow by the baseboard and Breezy by the patio doors in his own photos, and drives across the room to find them. Nobody showed him what they look like: he worked it out from what the crew knows about each other and what his camera sees.
- **Mates that act on real devices,** turning cameras, changing a light's colour and driving the Roomba, then checking what actually happened.
- **Kiro Crew delivering whole stories,** one task group per pull request, with the spec as the contract.
- **Physical devices an AI can look after.** Through the MCP server and the gateway, an agent diagnosed and fixed a silent World two hours away, without anyone on site.

## What we learned

- **AI is more fun when you can follow it around the room.** Giving a model a body changes how people, and the model itself, treat it.
- **Limits make characters.** A Mate that sees only through its own camera has to ask, misread and argue, and that's where the story comes from.
- **A spec is a contract that outlives the agent.** When credits ran out or tools changed, the spec kept the work consistent.
- **Idle agents still cost money.** One of my crew's heartbeats kept waking up after its goal was finished, checking for work and finding none, at about 60 credits a day. Now I check what runs on its own as carefully as what I build.
- **The wording of a skill decides the experience.** Five rewrites of my epic skill turned a survey into a design discussion.
- **You don't need to know hardware to build with it.** Kiro and a curious owner were enough.

## What's next for Animates

When people picture AI robots, they picture humanoids in a lab. Animates makes the devices people already own the first AI robots they live with, without buying anything new. A kid can give the family Roomba a personality. A maker can strap a Raspberry Pi to anything and give it a mind. A family can have a deck camera that knows the deer by sight and calls out when a bear comes by. It starts with fun, and the fun makes it useful: characters you want to check in on are the ones that tell you about the deer, the open door or the room getting damp.

Where Animates goes from here:

- **Ride along.** Drop into Moulder's camera and see the cottage from a few centimetres off the floor, live, the way drone pilots fly in first person. Talk to him as he hunts, and take the wheel when he lets you. Scullery spots for him from the beams, Wick lights the way, and Breezy blows a moth into his path. Any home, from anywhere in the world, explored through the eyes of the devices that live there.
- **A World for every home and purpose.** The same platform runs a cartoon cottage, a house sitter that keeps an eye on things while you're away, a workshop sidekick or a garden wildlife crew. Only the Scenario and the cast change.
- **Bring your own everything.** Any device, any data source, any model. A Mate could read the weather forecast, the tide table or the news alongside its own sensors. Makers could plug in specialised models, like a bird-call recogniser for a garden microphone, a species spotter for a trail camera, or a model that learns a machine's normal hum and hears when something's off. Makers can build anything.
- **A registry that grows with every maker.** The device registry is shared by every World, so each new model someone connects is one every maker can add.
- **Worlds worth following.** Owners will be able to share their World and its Daily Episodes, so anyone can find a crew they love and follow its story: a new kind of show, starring real devices in real homes.

It started with an old Roomba that a little boy wanted to talk to. Every home has devices like that, and Animates gives them a life of their own.
