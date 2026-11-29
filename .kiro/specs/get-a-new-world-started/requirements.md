# Requirements Document

Replaces no dead-reckoning requirements.

## Introduction

Get a new World started gives the owner of a new World a short checklist of what to set up, in place of an empty Channel.

Today a new World opens on its Channel. The owner is asked for their name, and then they can write to a Channel with no Mates in it. Nobody replies, and the page shows "The Mates are thinking…" for 45 seconds after each line, because it waits for replies whether or not there is anyone to send them. Nothing tells the owner that the next step is to set up their Mates and devices.

This story adds a Get started tab. It welcomes the owner to Animates and lists the steps that bring a World to life, each linking to the page that already does it. Each step is ticked from what the World really holds, so the list is right however the owner gets there: in order, out of order, over several days, or through an agent connected on the Agent access tab. While the World has no Mates, Get started is the first tab its owner sees. Once a Mate exists, the Channel is again the first tab.

A Channel with no Mates also stops waiting for replies that can't come. This changes one behaviour of the story A quick Channel (its Requirement 5.2), for Worlds with no Mates only. No frozen requirement is replaced, so the frozen spec's "Replaced requirements" table gets no new row.

## Scope

This story includes:

- the Get started tab and its welcome, for the World's editors;
- the steps, each ticked from the World's state, and links to the pages where each is done;
- asking for the owner's name on the Get started tab, as the Channel asks today;
- which tab a World opens on while it has no Mates;
- the Channel's note when the World has no Mates; and
- not showing that the Mates are thinking, and not checking back for replies, when the World has no Mates.

This story excludes:

- a setup wizard, or any new form for Mates, devices, Gateways or the World's settings; each step uses the page that exists;
- creating a World, signing up, and the early-access list (the epic's story "Early-access list until judging ends");
- what a new World starts with, such as sample Mates or devices;
- hiding the checklist by hand, or remembering that it was hidden;
- visitors, whose view does not change; and
- the Channel's behaviour in a World that has at least one Mate, which does not change.

## Glossary

- **World**: One `app.environment` row, with its Mates, devices, Gateways and Channel.
- **Editor**: A member who can change the World's setup (`canEdit` in the member's view). The owner is one.
- **Member**: A signed-in person with a membership in the World's Organization.
- **Mate**: A character in the World, with or without a device as its Body.
- **Embodied_Mate**: A Mate that has a device as its Body.
- **Get_Started_Tab**: The tab this story adds to the World page.
- **Step**: One line of the checklist on the Get_Started_Tab: a name, one sentence on why it matters, a link to where it is done, and whether it is done.
- **Optional_Step**: A Step the World may not need, marked as optional on the tab.
- **Empty_World**: A World with no Mate.

## Requirements

### Requirement 1: A Welcome and a Checklist

**User Story:** As the owner of a new World, I want to be told what to set up and in what order, so that I can get my crew going without guessing.

#### Acceptance Criteria

1. THE World page SHALL show Editors a Get started tab, before the Channel tab, WHILE at least one Step that is not an Optional_Step is not done.
2. WHEN every Step that is not an Optional_Step is done, THE Get started tab SHALL no longer be shown.
3. THE Get_Started_Tab SHALL open with a welcome to Animates that says, in a sentence or two, what the World becomes once its Mates are set up.
4. THE Get_Started_Tab SHALL list these Steps, in this order:
   1. **Your name:** what the Mates call you. Done when the member has a name in this World.
   2. **Connect a Gateway** (Optional_Step): the small program at home that reaches devices on your own network. Done when the World has at least one Gateway that has connected.
   3. **Add a device:** a camera, a robot, a sensor, or something you built. Done when the World has at least one device.
   4. **Bring a device to life:** give a device a character, and it becomes a Mate. Done when the World has at least one Embodied_Mate.
   5. **Describe your World** (Optional_Step): its name, what it is about, its time zone and its look. Done when the World has a description.
   6. **Go live:** let the Mates start perceiving and talking on their own. Done when the World's mode is live.
5. EACH Step SHALL show whether it is done, worked out from the World as it is when the tab is shown, and SHALL NOT be stored separately.
6. EACH Step that is not done SHALL link to the tab or section where it is done: the Mates & devices tab for Steps 2–4, and the Settings tab for Steps 5–6.
7. THE Get_Started_Tab SHALL say that a coding agent can do these steps for the owner, and link to the Agent access tab.
8. WHEN the owner returns to the Get_Started_Tab after doing a Step elsewhere, THE Step SHALL show as done without a reload of the page.
9. THE Get_Started_Tab SHALL add no form of its own for Mates, devices, Gateways, or the World's settings.

### Requirement 2: The Name Comes First

**User Story:** As the owner of a new World, I want to give my name before anything else, so that the Mates know what to call me.

#### Acceptance Criteria

1. WHILE the member has no name in this World, THE Get_Started_Tab SHALL show the name form the Channel shows today, at Step 1, with the same help text and the same "Add a portrait" link.
2. WHEN the member saves a name there, THE name SHALL be stored as it is when saved from the Channel, and Step 1 SHALL show as done.
3. THE Channel SHALL keep asking for a name before a member's first line, as it does today.

### Requirement 3: Where a New World Opens

**User Story:** As the owner of a new World, I want to land on the checklist, not on a Channel with nobody in it.

#### Acceptance Criteria

1. WHEN an Editor opens an Empty_World with no tab in the address, THE World page SHALL open on the Get_Started_Tab.
2. WHEN an Editor opens a World that has at least one Mate with no tab in the address, THE World page SHALL open on the Channel, as it does today.
3. WHEN the address names a tab, THE World page SHALL open on that tab, as it does today; an address naming the Get started tab when it is no longer shown SHALL open on the Channel.
4. A member who is not an Editor, and a visitor, SHALL see the tabs they see today, and SHALL NOT see the Get started tab.

### Requirement 4: A Channel with No Mates

**User Story:** As a member of a World with no Mates, I want the Channel to say so, rather than look as if someone is about to reply.

#### Acceptance Criteria

1. WHILE the World is an Empty_World, THE Channel SHALL show members a short note that the World has no Mates yet. For an Editor, the note SHALL link to the Get_Started_Tab.
2. WHILE the World is an Empty_World, a member MAY still send lines, as they can today.
3. WHEN a member sends a line in an Empty_World, THE page SHALL NOT show that the Mates are thinking, and SHALL NOT check back for new lines afterwards. This changes Requirement 5.2 of A quick Channel for Empty_Worlds only.
4. WHEN a member sends a line in a World with at least one Mate, THE page SHALL behave as A quick Channel's Requirement 5 says today.
5. Whether the World is an Empty_World SHALL be worked out from the member's view of the World as it is when the line is sent.
