# Epic Board: Best Kiro Crew App write-up

Repository: https://github.com/twotaco/epic-board (Apache-2.0)

## Why I built it

Epic Board brings an agile planning process into Kiro Crew, and it turned Crew from something interesting into a development team I can run as a product manager.

Halfway through Kiroween my project had grown past what I could hold in my head. Specs and the CLI were great for one feature at a time, and Crew's bots gave me a single thread to talk to. I'm visual, though, and I wanted to see the whole project at once: every piece of work, where it stood, and which agent was on it, so I could run several streams in parallel.

So Epic Board adds the agile layer. Epics organise the specs into the larger parts of the product, and each spec is a story, shown as a card on a kanban board: Planned, In progress and Done. One look tells me where the project is. One click on a story starts a Crew conductor on it, and its chat opens right beside the board, so I can approve, answer and steer every agent on the project from one place.

It's how I'll run the rest of Kiroween: the board now plans and builds Dead Reckoning too.

## What it is

Every spec in `.kiro/specs/` is a card, grouped under its epic from `docs/epics/`. Click a card and a Crew conductor starts on that story: it writes the spec, or builds the next task group, and opens a pull request for you to review. Its chat opens beside the board, and the card follows the work until it lands on main.

## Features

- **Start work from the plan.** One click hands a story to a conductor in the project's Crew folder, with a brief built from the spec and the epic.
- **The chat beside the board.** Crew's own chat, embedded, so the board is where you work and not only where you look.
- **The state of the story, not of one chat.** Each card reads its conductor and the conductor's workers: Needs you, Working, Stalled, Review #N linking to the pull request, Checks failed, or Your turn.
- **The plan stays true.** Cards come only from the main branch, so a card moves when its work lands.
- **Several projects on one board.** A dropdown switches projects, and an epic filter narrows any of them.
- **Set up by picking folders.** Press Projects, tick your Crew folders, and the board finds each repository from the folder.
- **It looks like Crew.** Crew's own header, cards, badges, buttons and notices, with Crew's Sessions board as the model for the columns, in every Crew theme.
- **You stay in charge.** You review and merge every pull request. The board reads the plan and starts work, and you make the decisions.

## How it works

The page is plain JavaScript on the host's React, with no build step, and draws Crew's components from the host. The backend is the Python standard library only: it reads each project's main branch with git, keeps which chat belongs to which card, and accepts only requests signed by Crew's gateway. The page reads chat state through Crew's own API, as the signed-in person.

## Built with Kiro, by Kiro Crew

The board was planned with the kiro-epics power: one epic, eight stories, each an ordinary Kiro spec with requirements, design and tasks. Kiro wrote most of the specs. Crew conductors built them, Claude reviewed every pull request, and once the board could start work, the board started its own stories. In two days that came to 44 merged pull requests and about 800 tests.
