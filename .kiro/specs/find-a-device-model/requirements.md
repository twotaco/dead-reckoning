# Requirements Document

## Introduction

The device registry at `/registry` lists every device model as one long card, in the order the database returns them. That works for a dozen models. It stops working as makers propose more, and it does not answer the three questions people bring to it: does the device I already have work ("Roomba", "Tuya", "BME280"), which device can do something I want (see, move, hear, measure, unlock, alert), and will it work in my home and has anyone proven it.

This story makes the registry easy to search. One search box at the top matches the maker, the model, the device type and what each capability does. Optional filters sit under it: type, what it can do, how it connects, and proven on a real device. What a capability does is a plain verb tag (Sees, Hears, Moves, Measures, Unlocks, Alerts, Switches), kept in the capability's registry entry, since nobody searches for `tuya.event.unlock-card`. Cards are short by default and open to show everything. Proven models come first. A search that finds nothing says so and offers Add a device model. The Animates MCP returns the same tags when an agent reads the registry.

The story is in the epic [The Animates Look](../../../docs/epics/animates-look.md). It builds on "The plain pages in the Animates look" (`.kiro/specs/animates-plain-pages/`), which gave the registry its cards and its propose form.

Replaces no Dead Reckoning requirements. Dead Reckoning Requirement 22.3 (the Registry view lists each model with its manufacturer, model, ways to connect and candidate capabilities, and exposes no household secret) still holds: Requirement 4.3 below keeps every one of those fields one click away on each card.

## Scope

This story includes:

- the search box, the filters, the order, the short and open cards, the empty result, and the card's kicker on `/registry`;
- a `verbs` list on a capability's registry definition, with a registry check, a backfill of every curated model, and a way for a maker to set it when proposing a model;
- the same `verbs` in what the Animates MCP's `inspect_registry` returns.

This story excludes:

- a server-side search, paging, or a saved search: the filters run in the browser over the whole list until the registry is too big for one page;
- editing an existing model's verbs from the web app (a model's verbs are set when it is proposed, or by migration), as `card` and `action` are today;
- changing how `inspect_registry` matches its `search` text, its limit, or any other tool;
- the propose form's look, apart from the verb choice it gains; and
- any change to a World's devices, Mates, Channel or setup.

## Glossary

- **Registry_Page**: the page at `/registry`, with the model list and the propose form.
- **Model_Card**: one Device_Model as the Registry_Page shows it.
- **Verb**: one of Sees, Hears, Moves, Measures, Unlocks, Alerts or Switches, stored as the lowercase slug (`sees`, `hears`, `moves`, `measures`, `unlocks`, `alerts`, `switches`).
- **Verb_Tag**: a capability's `verbs`, a list of one to three Verbs on its registry definition.
- **Model_Verbs**: the Verbs of all of a model's capabilities, each once.
- **Search_Words**: what the maker types in the search box, split on spaces.
- **Model_Text**: a model's manufacturer, model name, category, each capability's summary, and the labels of its Model_Verbs.
- **Filters**: type, what it can do, how it connects, and proven.
- **Proven_Model**: a model with at least one capability that has passed a test on a real device (`provenCapabilities` above zero).
- **Connection_Kind**: how a model connects as the registry stores it: `direct`, `local_bridge` or `vendor_cloud`.

## Requirements

### Requirement 1: One search box

**User Story:** As a maker, I want one box that finds a device by what I call it or what I want it to do, so that I don't have to know how the registry names things.

#### Acceptance Criteria

1. THE Registry_Page SHALL show one search box above the model list.
2. WHEN Search_Words are typed, THE Registry_Page SHALL show only the models whose Model_Text contains every Search_Word, ignoring case and the order of the words.
3. WHEN the search box is empty or holds only spaces, THE Registry_Page SHALL not filter by text.
4. THE Registry_Page SHALL update the list as the maker types, with no request to the server and no button to press.
5. THE search SHALL NOT match capability names such as `tuya.event.unlock-card`, the connection notes, or a model's notes.

### Requirement 2: Filters

**User Story:** As a maker, I want to narrow the list by type, by what a device can do, by how it connects and by whether anyone has proven it, so that I can choose among what is left.

#### Acceptance Criteria

1. THE Registry_Page SHALL show, under the search box, four optional Filters: type, what it can do, how it connects, and proven on a real device.
2. THE type Filter SHALL offer each distinct category in the registry once, with no two that differ only in letter case, and `Any type` first.
3. THE what-it-can-do Filter SHALL offer each Verb that at least one listed model has, and `Anything` first; WHEN it is set, THE Registry_Page SHALL show only the models whose Model_Verbs include that Verb.
4. THE how-it-connects Filter SHALL offer `Any way` and each Connection_Kind with the words the registry already uses for it; WHEN it is set, THE Registry_Page SHALL show only the models with that Connection_Kind.
5. THE proven Filter SHALL be an on and off choice; WHEN it is on, THE Registry_Page SHALL show only Proven_Models.
6. WHEN more than one Filter or the search is set, THE Registry_Page SHALL show only the models that satisfy all of them.
7. THE Registry_Page SHALL show how many models match out of how many there are, and a control that clears the search and every Filter when any is set.

### Requirement 3: What a capability does

**User Story:** As a maker, I want each device to say what it can do in everyday words, so that I can search for "unlocks" instead of a capability name.

#### Acceptance Criteria

1. A capability's registry definition SHALL accept an optional `verbs`: a list of one to three Verbs, with none repeated.
2. WHEN a registry entry is saved with a `verbs` that is not such a list, THE registry SHALL refuse it with a plain message that names the capability, and SHALL accept a definition with no `verbs`.
3. A read capability and a physical action SHALL each be able to carry `verbs`.
4. THE migration SHALL give every capability of every curated model at least one Verb, so no curated model is missing from the what-it-can-do Filter.
5. THE propose form SHALL ask, for each capability, what it does, as a choice of one to three Verbs, and SHALL not submit a capability with none chosen.
6. WHEN a maker proposes a model, THE proposal SHALL store each capability's Verbs as given, and the registry check of Requirement 3.2 SHALL apply to it.
7. THE Verbs SHALL be the seven in the Glossary. WHERE a new Verb is needed, it SHALL be added in one place on each side: the registry check and the web app's list of Verb labels.

### Requirement 4: Short cards that open

**User Story:** As a maker, I want to scan many devices quickly and open the one I care about, so that the list stays easy to read as it grows.

#### Acceptance Criteria

1. THE Model_Card SHALL show by default: the model's name, its type, how it connects, its Model_Verbs as tags, and whether it is proven.
2. THE Model_Card SHALL open, with one click on the card, to show what it shows by default plus the full capabilities with their names and summaries, the ways to connect, and the notes.
3. THE opened Model_Card SHALL show every field the registry listed on a card before this story: the manufacturer, the model, the connection and its detail, each way to connect, each capability's kind, summary and name, the notes, and the proof line.
4. THE Model_Card SHALL be usable with the keyboard, and each one SHALL open and close on its own.
5. THE Model_Card's kicker SHALL show only the model's type. WHEN the model was proposed by a maker, THE Model_Card SHALL also show a small "Proposed by a maker" label, and THE Model_Card SHALL NOT show the word "Curated".
6. THE proof on the short card SHALL be a badge that says "Proven on a real device" for a Proven_Model, and nothing for a model that is not; THE opened card SHALL still show the proof line "N of M capabilities proven on a real device" or "Not yet proven on a real device".

### Requirement 5: Proven first

**User Story:** As a maker, I want models someone has tested to come first, so that I see what is most likely to work.

#### Acceptance Criteria

1. THE Registry_Page SHALL list every Proven_Model before every model that is not, and SHALL order models within each of the two groups by manufacturer and then model name, ignoring case.
2. THE order SHALL hold under any search and Filters, and SHALL not depend on the order the server returned the list in.

### Requirement 6: When nothing matches

**User Story:** As a maker whose device is not here, I want to be told so and offered the way to add it, so that I'm not left looking at an empty page.

#### Acceptance Criteria

1. WHEN the search and Filters match no model, THE Registry_Page SHALL say so in one plain sentence that includes what was typed, when something was typed.
2. WHEN the search and Filters match no model, THE Registry_Page SHALL offer Add a device model.
3. WHEN the maker chooses it, THE Registry_Page SHALL take them to the propose form with the model name already set to what they typed, when they typed something, and SHALL leave the other fields as they would be.
4. WHEN the maker is signed out, the offer SHALL lead to the same sign-in prompt the propose form already shows.
5. WHEN the registry has no models at all, THE Registry_Page SHALL show the propose form without the search or the Filters.

### Requirement 7: Agents get the same tags

**User Story:** As a maker using an agent to set up a device, I want the agent to find models the way I do, so that it picks a model that exists.

#### Acceptance Criteria

1. THE `inspect_registry` tool SHALL return, for each capability it already returns, the capability's `verbs`, or an empty list when it has none.
2. THE tool SHALL return no other new field, and SHALL keep its search, its limit and every field it returns today.
3. THE tool's description SHALL say that each capability carries verbs saying what it does.
4. THE tool's result SHALL pass through its safe projector with `verbs` limited to three items of at most 20 characters each, like every other text field the tool returns.

### Requirement 8: Behaviour that stays as it is

**User Story:** As a maker, I want nothing else about the registry or my Worlds to change.

#### Acceptance Criteria

1. THE registry's other fields, proposal rules (at most 20 proposals a maker, 1 to 12 capabilities, the capability name format) and the household-detail rule SHALL stay as they are.
2. THE page SHALL keep the plain-pages look in both modes (Requirement 1 of `animates-plain-pages`), contrast of at least 4.5:1 for text, and no sideways scrolling at 390 pixels.
3. THE Registry_Page SHALL load as it does today: one request, with the whole registry in it.
4. THE row-level security policies, the grants on tables and the existing tests SHALL stay as they are.
