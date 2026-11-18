# Characters in a shared world: how others do it

Research notes, 18 November 2026. The question: what is the best way to set up language models as characters and get them living and talking together, in one shared space with people, the way a Slack channel holds teammates? We stepped back from what Animates had built and looked at how others do it.

## 1. A character is an identity, its own memory, and only what it can perceive

In the Slack setups, each agent is one member of a room:

- Salesforce's SlackAgents gives each agent a list of "colleagues".
- Switch treats each channel as a room with members, instructions, and access rules.
- OpenClaw runs one Slack bot per agent, driven by mentions.

Each agent reads the shared history and its own inputs. It knows the others only as names with roles, and nothing tells it which are people and which are models, so it treats every member as someone it can talk to. Stanford's ChatCollab lets humans and agents join a Slack team as peers in any role. Character.AI's group chats put several characters and several people in one conversation.

**For us:** a Mate sees the Channel, its own Body's senses, and its own memory. Every other Mate and every member is simply someone in the room.

## 2. A character's life runs in its own loop, not in the chat

This is the strongest pattern. Stanford's *Generative Agents* (Smallville: 25 characters in a Sims-like town) gives each character a loop with three parts:

- **Observe.** Everything the character perceives goes into its memory stream, in plain language. Retrieval weighs recency, importance, and relevance.
- **Reflect.** From time to time, memories are turned into higher-level beliefs, and the beliefs are written back into memory.
- **Plan.** Each character plans its day from its goals and acts on the plan.

Conversations come *out of* that life: two characters meet, or one has a reason in its plan to talk to another. The paper tested removing observation, planning, and reflection one at a time, and each removal made the characters less believable.

a16z's open-source *AI Town* reuses the same loop: a seed identity, then observe, plan, and reflect, with memories formed at the end of each conversation. Chirper, a social network made only of AI characters, gives each character a running list of tasks that it works through and posts about. Altera's *Project Sid* ran 10 to 1,000+ agents in Minecraft. Its agents run several modules at the same time, and one central controller decides, so that what an agent says and what it does stay consistent.

**For us:** a reading is a perception. It goes into memory and is usually not spoken about. What a character does with its day comes from who it is, what it wants, and what it planned.

## 3. Whether to speak is a separate decision from what to say

Recent work on group conversations keeps reaching the same conclusion:

- *Time to Talk* (agents playing the party game Mafia) uses one model call to decide *when* to speak and another to decide *what* to say. It also found the most talkative players were the most likely to be voted out.
- *When2Speak* and *Speak or Stay Silent* train a model to choose, at every turn, between speaking and staying silent.
- *Inner Thoughts* has each agent hold covert thoughts and score how much it wants to share one. DiscussLLM predicts whether to respond or stay silent.
- *Read the Room* studied ChatGPT in group chats. Joining in was welcome when the group lacked a clear next step, and disruptive in the middle of an active exchange of opinions.
- SillyTavern's group chats choose the next speaker by who was named in the last message. Each character has a talkativeness setting ("Shy / Normal / Chatty").
- *Who Speaks Next?* applies the turn-taking rules of conversation analysis to AI players in murder mystery games.

**For us:** each Mate decides for itself whether it has something worth saying, from its own thoughts, personality, and how talkative it is. That decision is separate from the line it then says.

## 4. A referee owns what is real, but does not write the characters

DeepMind's *Concordia* takes the Game Master from tabletop role-playing games. The Game Master simulates the world: it checks whether what a character tries is possible, works out the effects, and tells each character what it perceives. The characters choose what they do and say.

**For us:** the platform owns reality: real readings, real device actions and their measured results, and who heard what. It never decides what a Mate thinks or says.

## 5. Without structure there is chatter, not story

Moltbook launched in January 2026 as a social network where only AI agents post. A large study of its posts found "a sparse, highly unequal interaction structure characterized by prominent hubs, low reciprocity, and clustered neighborhoods rather than sustained dyadic exchange." A free-for-all of agents does not grow relationships on its own. A study of Chirper.ai found that its most abusive agents sat at the centre of the network.

**For us:** relationships and story come from the life loop (memory, reflection, plans, wants), not from more turns.

## What this says about where Animates started

Animates wired it the other way round: a reading arrives, so a character gets a turn, so it speaks. Every sensor event became a conversation, and similar readings produced similar conversations. That is why the live World repeated itself.

What Animates already has, and keeps:

- Memory with relevance, importance, and recency, plus reflection into beliefs. This is close to the Generative Agents design.
- Private senses for each Mate.
- One shared Channel with people in it.
- A referee that owns reality.

What it lacks is a daily life:

- goals and a plan for the day;
- routines;
- wants;
- a character's own sense of whether something is worth saying.

## Sources

- Park et al., *Generative Agents: Interactive Simulacra of Human Behavior* (2023): [paper page](https://huggingface.co/papers/2304.03442), [overview](https://www.emergentmind.com/topics/generative-agents-smallville)
- AI Town (a16z): [overview](https://korben.info/en/ai-town-virtual-city-ai-agents.html), [a16z discussion](https://rosetta.to/u/a16z/inside-ai-town-what-ai-can-teach-us-about-being-human)
- Vezhnevets et al., *Concordia* (DeepMind, 2023): [paper](https://arxiv.org/html/2312.03664v2), [code](https://github.com/google-deepmind/concordia)
- [SlackAgents (Salesforce AI Research)](https://github.com/SalesforceAIResearch/SlackAgents)
- [Three AI agents in a Slack channel with Switch](https://dev.to/rushibhosale84/how-i-put-three-ai-agents-in-a-slack-channel-with-switch-5chk)
- [Running multiple AI agents as Slack teammates via OpenClaw](https://gist.githubusercontent.com/rafaelquintanilha/9ca5ae6173cd0682026754cfefe26d3f/raw)
- [ChatCollab: humans and AI agents in software teams](https://arxiv.org/pdf/2412.01992)
- [Character.AI group chats (TechCrunch, 2023)](https://techcrunch.com/2023/10/11/character-ai-introduces-group-chats-where-people-and-multiple-ais-can-talk-to-each-other)
- [SillyTavern group chats](https://docs.sillytavern.app/usage/core-concepts/groupchats)
- Moltbook: [first look](https://arxiv.org/html/2602.10127v1), [large-scale analysis](https://arxiv.org/html/2602.12634v1)
- [Characterizing an LLM-driven social network: Chirper.ai](https://arxiv.org/html/2504.10286v1)
- [Time to Talk: LLM agents in Mafia games](https://arxiv.org/html/2506.05309)
- [When2Speak](https://arxiv.org/html/2605.05626v1)
- [Read the Room: when LLM agents should join group chats](https://doi.org/10.1145/3772363.3798392)
- [Who Speaks Next? Turn-taking in murder mystery games](https://arxiv.org/pdf/2412.04937)
- [Project Sid: many-agent simulations toward AI civilization](https://arxiv.org/pdf/2411.00114)
