# Requirements Document

## Introduction

A World keeps a shared list of facts its cast has settled from evidence, and every Mate is given the list on every turn. World facts keep states of the home — where a thing is, whether a device is on. For a World run around shared decisions rather than a story, that is not enough: when two Mates agree on what an outdoor visitor is, and a third settles the question the next night, the cast should remember. When a question has been raised and no answer has arrived, the cast should know it is still open.

This story adds a second shared record: the World's decisions. A decision is what the cast and its people agreed together — a conclusion they voiced, a plan they made, or a question they raised but have not settled. It is not a physical state; it is an agreement, or the absence of one. It follows the same pattern as Merge the World's facts: a wrap-up step, evidence-grounded sources, a chain linking a newer decision to what it changed, and a cap on what a Mate is given per turn.

The story is in the epic [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md). It builds on "Merge the World's facts" (`.kiro/specs/merge-the-world-s-facts/`), which settled how facts work, and follows the same design principles: a decision is immutable once written, its sources are checked against the Exchange, and the chain is kept in stored fields so a turn never walks it in full.

Replaces no earlier requirements.

## Scope

This story includes:

- a new shared record of World decisions, with their sources, status, agreed_by, and importance;
- a wrap-up step that asks the Director's model to settle decisions and open questions from each Exchange;
- a link from a decision to the held decision it supersedes, so a decision keeps its history;
- the decisions each Mate is given, as fields, with their history, at most Decisions_Given;
- the checks in code, and a measure of the live World before and after.

This story excludes:

- showing decisions or their history in the web app;
- editing a decision by hand;
- merging decisions with a model;
- retiring decisions for age;
- any new setting, and any change to who may read or write decisions;
- patterns in the channel beyond what the Exchange shows;
- private decisions between two Mates.

## Glossary

- **World_Decision**: A shared record of what the World's cast and its people agreed together, or a question they raised but have not yet settled, with its Sources.
- **Agreement**: A conclusion, plan, or settled answer that more than one participant — Mates and/or members — voiced in the Exchange.
- **Open**: A question raised in the Exchange that the cast has not settled; a World_Decision with status `open`.
- **Standing**: A World_Decision that is agreed and still holds; status `standing`.
- **Supersedes**: The link from a World_Decision to the earlier World_Decision whose answer it changed, in the same World.
- **Decision_History**: The chain of World_Decisions a World_Decision superseded, through each one's Supersedes, newest first.
- **Decision_Importance**: How much a World_Decision matters to the World's home and the people it knows, from 1 to 5. Judged for the whole World, once, by the wrap-up that adds the decision (one model call on the Director's model), and again for each decision that supersedes it.
- **Given_Decision**: What a Mate is given for one active World_Decision: `text`, `status`, `agreed_by`, `importance`, `since`, `changes`, `first` and `before` (Requirement 4.2).
- **Decisions_Given**: The most World_Decisions one Mate's Thought or line is given: 8.
- **History_Given_D**: The most earlier decisions given with one decision: 3.
- **Open_Decisions_Given**: The most `open` World_Decisions one Mate's Thought or line is given of the Decisions_Given: 3.

## Requirements

### Requirement 1: A decision is an agreement or an open question

**User Story:** As an owner, I want the World to remember what the cast agreed and what is still open, so that the Mates can build on their history instead of re-raising settled things.

#### Acceptance Criteria

1. THE instructions for keeping decisions SHALL say that a decision is an agreement the whole cast or its people reached together — a conclusion they voiced, a plan they made, or a question they raised but have not settled. A single Mate stating an opinion is not a decision.
2. THE instructions SHALL say to add a decision only when the Exchange shows clear agreement from more than one participant, or a clear open question.
3. THE instructions SHALL keep these rules: sources must be from the Exchange; never invent agreements, visitors, or events; and most exchanges add and withdraw nothing.
4. THE instructions SHALL ask for a Decision_Importance for each decision added, weighed against the World's description and scenario: how much the decision matters to the home and the people it knows, on what the World is for, and how likely the cast is to need it later.
5. THE response format SHALL allow only the whole numbers 1 to 5 as a Decision_Importance.
6. THE response format SHALL allow only `open` and `standing` as a decision's status.
7. THE exact instructions SHALL be the text in the design, so a change to them is a change to this spec.
8. THE instructions SHALL say that a decision records what was agreed in the exchange, not that it is true; the World's facts and each Mate's own senses and Body reports take precedence over any decision.
9. THE instructions SHALL say that an open question is something the cast may return to when new evidence arrives, not something to keep raising.
10. An open question is retired only when the Exchange shows it was settled or no longer relevant. Age alone does not retire it.
11. THE system SHALL check the agreement Requirement 1.2 asks for: a `standing` decision SHALL have at least two distinct participants, counted from its agreed_by names that spoke in the Exchange together with the speakers of its line Sources, members and Mates alike. With fewer, THE system SHALL keep it as an `open` decision with its words and Sources and an empty agreed_by, and SHALL count one Validator_Rescue.

### Requirement 2: A decision can supersede a held one

**User Story:** As an owner, I want a decision that changed an earlier one to keep what it replaced, so that the history of the World's agreements is never lost.

#### Acceptance Criteria

1. WHEN a wrap-up finds that the Exchange changed or settled a held decision, THE system SHALL add the new decision with Supersedes naming the held one, and SHALL retire the held one with the reason "Superseded by a newer decision.", as one all-or-nothing change.
2. THE system SHALL accept a Supersedes only when it names an active held decision in this World, and the new decision has at least one valid Source. Otherwise it SHALL add nothing and retire nothing for that entry, and SHALL count one Validator_Rescue.
3. A World_Decision SHALL be superseded at most once, and SHALL only supersede a decision in its own World. THE database SHALL refuse anything else with an error, whatever wrote it.
4. WHEN evidence shows a held decision no longer holds and nothing takes its place, THE system SHALL retire it with its reason (Requirement 2.4 of Merge the World's facts, applied here).
5. THE response format of each request SHALL allow, as Supersedes and to withdraw, only the ids of the decisions that request was given.
6. A decision's words, sources, agreed_by, World, established_at, Supersedes, Decision_Importance, `changes` and `first_at` SHALL never change. A decision SHALL be retired at most once.
7. IF the change cannot be saved, THEN THE system SHALL leave the rest of the wrap-up unaffected and SHALL log it.

### Requirement 3: A decision's sources are lines or readings from the Exchange

**User Story:** As an owner, I want decisions grounded in what the cast actually said and sensed, never in what a model invented.

#### Acceptance Criteria

1. A World_Decision's Sources SHALL come only from the Exchange: a reading a line cited (`sensed`), a Mate's line (`told_by_mate`), or a member's line (`told_by_member`). A concluded or invented source is dropped. Unlike World_Facts, `told_by_mate` lines are valid sources for decisions, since an agreement is expressed in dialogue.
2. IF no valid Source remains after checking, THE system SHALL not keep the decision.
3. THE check SHALL be a new `checkDecisionSources` function in `packages/application/src/memory.ts`, reusing `checkSources` and filtering to the three allowed kinds.

### Requirement 4: Each Mate is given the decisions as fields, with their history

**User Story:** As an owner, I want each Mate to know what the cast has agreed and what is open, with enough history to notice when an answer changed.

#### Acceptance Criteria

1. THE system SHALL give each Mate's Thought and each Mate's line at most Decisions_Given active World_Decisions, the higher Decision_Importance first, then the latest `since`, then by id. A decision that matters more is never left out for one that matters less. Of the given decisions, at most Open_Decisions_Given SHALL have status `open`; when more than Open_Decisions_Given active decisions are open, the Open_Decisions_Given newest by `since` are given and the rest are skipped in that selection pass.
2. EACH Given_Decision SHALL have these fields, with every time in the World's own clock:
   - `text`: the decision's words;
   - `status`: `open` or `standing`;
   - `agreed_by`: the Mate names and member names who voiced agreement (empty for open questions);
   - `importance`: its Decision_Importance;
   - `since`: when it was established;
   - `changes`: how many decisions its Decision_History holds, 0 when it superseded none;
   - `first`: when the oldest decision of its Decision_History was established, and `since` when it has none;
   - `before`: at most History_Given_D of its Decision_History, newest first, each with `text`, `status`, `from` (when it was established) and `until` (when it was retired).
3. THE instructions every Mate is given SHALL name these fields where they name the decisions, with the exact text in the design. The instructions SHALL also say that decisions record what was agreed, not that it is true, and that the World's facts and a Mate's own senses take precedence.
4. THE decisions SHALL be given after the facts in the same turn input, and SHALL be listed in the turn's input record, each with its kind, `status` and `text`.
5. THE system SHALL give a Mate the same Given_Decisions for the same state of the World, so a retried turn is given what the first try was.
6. THE system SHALL compute `changes`, `first` and `before` from the stored decisions only, and SHALL NOT ask a model for them.
7. THE work to give a Mate its decisions SHALL NOT grow with the length of any Decision_History: `changes` and `first_at` SHALL be stored on each decision when it is added, from the decision it supersedes, and only the History_Given_D newest of a chain SHALL be read.

### Requirement 5: The decisions keep their guarantees

**User Story:** As an owner, I want decisions protected exactly as facts are protected.

#### Acceptance Criteria

1. THE system SHALL keep World decisions private to their World and Organization, with row-level security policies and grants that match those on `app.world_fact`.
2. Supersedes SHALL be a reference that includes the Organization and the World, in the style of "Prove every World's data stays separate" (`.kiro/specs/prove-every-world-s-data-stays-separate/`), so a decision can never point at another World's decision.
3. WHEN adding a decision would exceed WORLD_DECISIONS_MAX, THE system SHALL retire the active decision with the lowest Decision_Importance, oldest first, with the reason "Made room for a newer decision.", and then add the new one, so a World is never permanently blocked from recording new agreements.

### Requirement 6: The result is measured

**User Story:** As an owner, I want proof that decisions are being settled, that chains work, and that Mates are not given too many.

#### Acceptance Criteria

1. THE story SHALL include a check in code that, over a seeded run where a question is raised, then settled, then changed again, the World holds one active decision for it, whose `changes` counts every earlier decision, and whose `before` holds at most History_Given_D.
2. THE story SHALL include a check in code that no Thought or turn input carries more than Decisions_Given decisions, and no more than Open_Decisions_Given of them have status `open`.
3. THE owner SHALL run the Demo_Set scene evals three times and confirm all pass before deploy.
4. THE owner SHALL record the extra wrap-up model call added by this story in calls and cost per day for the live World before and after deploy.
5. THE owner SHALL record, for a day of the live World before deploy and a day after: the number of active decisions, how many are open, and how many are standing, read through the Animates MCP's turn facts.
6. THE owner SHALL run the full scene evals after deploy and compare them with the last run.
7. A measure that cannot be taken SHALL be reported as not taken, with the reason, and SHALL NOT be reported as passed.
