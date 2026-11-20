# Requirements Document

## Introduction

V2 Mates Choose to Move makes a Mate's actions general. Today a Mate can use any sense its device has, because the registry describes each sense and the Channel gives it to the Mate. Its actions are different. The path an action takes is the same for every device (proposed, approved, claimed once, run, reported, one open action per device), but everything around that path was written for the first robot vacuum. A proposal carries only a duration or a movement sequence. The words for an action are written in our code for three actions. A board runs only those three. A result arrives as an ordinary reading that the Mate cannot tie to its request. A camera that can take a picture when asked is registered only as a sense, so there is nothing a Mate can ask it for. On 19 November 2026 a Mate asked for "a camera capture" proposed the only thing it could, a run, called it a capture, and then called its own run a misfire.

After this story a Mate can use any action its device offers the way it uses any of its senses. It knows what each action does, how to ask for it, and what will come back, and it hears how its own request went.

Replaces no Dead Reckoning requirements. Dead Reckoning Requirements 6.1 to 6.13 and 7.1 to 7.2 still hold as written: this story changes where an action's name and settings come from and how its result is reported, not who approves it, how it is bounded, or how it is recorded. Requirement 8 below states what stays as it is.

This story builds on, and does not redefine:

- **Mates choose to move** (`.kiro/specs/mates-choose-to-move/`) and **Bounded Movement from Mates** (`.kiro/specs/bounded-movement-from-mates/`). Bounded movement keeps its own proposal, checks, loop, and Look_Again. This story does not touch them.
- **Tuya devices through the gateway** (`.kiro/specs/tuya-devices-through-the-gateway/`). It owns the Control_Switch (`owner_enabled`) and the Gateway's claim and result routes. A Tuya command already comes from its registry entry; this story makes the Roomba and the camera work the same way.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions and who speaks. An action's result reaches a Mate as a Perception it already knows how to receive.

Classify outcomes from post-action evidence is a separate story. It judges what a result means. This story only delivers the result.

## Glossary

- **Action_Entry**: The part of a registry capability definition, on a physical action, that describes the action. It sits in `catalog.device_model.capability_definitions`, in an `action` object beside the capability's name, kind and summary.
- **Action_Label**: The words an Action_Entry gives for naming its action, such as "a 45-second run". It may hold `{setting}` placeholders that a proposal's settings fill.
- **Action_Setting**: One named value an Action_Entry says a proposal may carry, with its type (a number or a choice), its unit, its range or choices, and its default.
- **Action_Returns**: What an Action_Entry says an action gives back: `picture`, `reading`, `path`, or `nothing`. With a value other than `nothing` it also gives roughly how long that takes, in seconds.
- **Action_Verb**: The one name an Action_Entry gives for what a board or Gateway should run (`do`). It is stored in the action's command.
- **Outcome_Line**: The Channel line that reports how an action went, tied to the action it answers.
- **Result_Observation**: An Observation from the acting device that answers one action, carrying that action's id in `fact.answersAction`. No other field is used for this: a board may already send `askedFor` as a sentence for its own purposes, and it is left alone.
- **Control_Switch**, **Action_Record**, **Human_Approval**, **Live World**, **Perception**: As defined in the Tuya, frozen Dead Reckoning, and Mates choose when to speak specs.

## Requirements

### Requirement 1: An Action Describes Itself in Its Registry Entry

**User Story:** As a maker adding a device, I want to describe what each of its actions does in the registry, so that every Mate in every World can use it without anyone writing code for it.

#### Acceptance Criteria

1. THE registry SHALL let a physical action's definition carry an Action_Entry with a label, a plain sentence on what it does, its Action_Settings, its Action_Returns, and its Action_Verb.
2. WHERE an Action_Setting is a number, THE Action_Entry SHALL give its unit, its smallest and largest values and its default.
3. WHERE an Action_Setting is a choice, THE Action_Entry SHALL give the choices it allows and its default.
4. THE registry SHALL refuse an Action_Entry that is malformed: a missing label, a setting with no type, a default outside its range or choices, a range whose smallest value is above its largest, a returns value other than the four, or an Action_Verb that is not a short lowercase name.
5. WHEN a physical action's definition has no Action_Entry, THE Dead_Reckoning_System SHALL keep working as it does today, using the definition's summary where an Action_Label would be shown.
6. THE Action_Entry SHALL hold no secret, no household detail, and no wording specific to one World.

### Requirement 2: Give the Mate Exactly What the Entry Says

**User Story:** As a follower of a World, I want a Mate to know what each of its actions does and what will come back, so that it asks for the right thing and does not promise what the device cannot give.

#### Acceptance Criteria

1. WHEN a Mate takes a turn, THE Channel SHALL give it each of its Body's actions with its Action_Label, what it does, its Action_Settings with their units and ranges or choices, its Action_Returns with the rough time, and whether the action works yet.
2. THE Channel SHALL take all of that from the registry entry and the device's capability status, and SHALL add no wording for a particular action from code.
3. WHERE an action returns a picture, a reading, or a path, THE Channel SHALL tell the Mate that it will hear the result when it arrives and has nothing about it until then.
4. WHERE an action returns nothing, THE Channel SHALL tell the Mate that its device reports only whether the request was sent and how it went.
5. THE Channel SHALL give a Mate no action that its Body does not have, and SHALL tell it that the senses of its Body cannot be asked for a new reading unless the Body has an action that says so.

### Requirement 3: A Proposal Carries the Action's Settings

**User Story:** As an owner, I want every proposed action checked against what its entry allows before anything is stored, so that a Mate can only ask for what the device says it can do.

#### Acceptance Criteria

1. WHEN a Mate proposes an action, THE Channel SHALL let the proposal carry a value for each Action_Setting of that action, in place of the duration that was a special case.
2. WHEN a proposal omits a setting, THE Dead_Reckoning_System SHALL use that setting's default from the entry.
3. WHEN a proposal gives a setting the entry does not have, a number outside its range, a choice it does not offer, or a value of the wrong type, THE Dead_Reckoning_System SHALL store nothing, and SHALL tell the Mate in plain words which setting was wrong and what the entry allows.
4. THE check in criterion 3 SHALL run in the database, where the action is stored, so that no caller can skip it.
5. THE Dead_Reckoning_System SHALL store the checked settings in the action's command with its Action_Verb, and a board SHALL receive nothing else from the proposal.
6. THE proposal for bounded movement SHALL keep its own checks (Bounded Movement from Mates Requirements 1 and 2) and SHALL not use Action_Settings.
7. WHEN the owner uses Try it, THE Dead_Reckoning_System SHALL check the settings the same way and show a field for each setting the entry gives.

### Requirement 4: Name an Action as Its Entry Names It

**User Story:** As a follower of a World, I want one name for each action everywhere I see it, so that I can tell which action a line asked for whatever words the Mate used.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL name an action by its Action_Label, with the proposal's settings filled in, in the Channel, on an approval card, on the device card, in what a Mate is told about its open or refused action, and in the Outcome_Line.
2. THE Dead_Reckoning_System SHALL contain no list of actions and their words in code: no action is named by code that compares a capability name.
3. WHEN an action's definition has no Action_Label, THE Dead_Reckoning_System SHALL name it by its summary, and by its capability name only when it has neither.
4. WHEN a Mate proposes an action, THE Channel SHALL show the action named by its Action_Label beneath the line that asked for it, whatever the Mate called it in its own words.

### Requirement 5: The Result Comes Back as the Outcome of That Request

**User Story:** As a Mate, I want to hear how my own request went and to get what it returned, so that I can say what happened and not guess.

#### Acceptance Criteria

1. WHEN a board or Gateway reports that an action finished, THE Dead_Reckoning_System SHALL post an Outcome_Line in the Channel that names the action by its Action_Label, says how it went in the device's own words, and is tied to the action and to the line that asked for it.
2. THE Outcome_Line SHALL be shown in the Channel for everyone, and SHALL be perceived only by the Mate that proposed the action. Other Mates SHALL learn of it only from what that Mate says. WHERE the device reports its own finish or its result as a reading that wakes the Mate (as a Roomba's "back on the dock" reading does), THAT reading SHALL be the Mate's perception, and THE Outcome_Line SHALL be shown but not delivered to the Mate, so that one finished action wakes it once (see criterion 10 for when it is delivered).
3. WHEN an action returns a picture, a reading, or a path, THE acting device SHALL report it as a Result_Observation, and THE Dead_Reckoning_System SHALL link that Observation to the action it answers.
4. WHEN an Observation carries `fact.answersAction` and `app.record_action_result` links it to that action, THE Dead_Reckoning_System SHALL wake the Mate that proposed the action with that Observation, with its own picture where it has one, whatever the owner's trigger settings say for that capability. WHEN it is not linked, THE Dead_Reckoning_System SHALL treat it as an ordinary reading under the normal trigger rules.
5. WHEN a Result_Observation carries a picture, THE Channel SHALL show the picture with the action's line, and SHALL label it for the Mates as the device's picture and not as a description of what it holds, as for any picture a Mate senses.
6. IF an action that returns something has finished and nothing has come back within its stated time and 30 seconds, THEN THE Dead_Reckoning_System SHALL post one Outcome_Line saying that nothing came, and SHALL not create a Result_Observation.
7. IF an action fails or is not sent, THEN THE Outcome_Line SHALL say so with the device's reason, and SHALL not claim the action happened.
8. THE Dead_Reckoning_System SHALL treat the finished action and its Result_Observation as the result and SHALL not decide what the result means.
9. WHEN an Observation's `fact.answersAction` is not the id of one of that device's actions in that World, THE Dead_Reckoning_System SHALL treat it as an ordinary reading and link nothing.
10. WHEN the device's own report of an action's finish or result would not wake the proposing Mate (for example the owner has turned that trigger off, or no such report came), THE Dead_Reckoning_System SHALL deliver the Outcome_Line to that Mate as its perception, so that a finished action wakes the Mate once and never zero times.

### Requirement 6: Whatever a Device Can Do When Asked Is an Action

**User Story:** As a maker, I want a camera that can take a picture on request to offer that as an action, so that its Mate can ask for one and I can test it.

#### Acceptance Criteria

1. THE registry SHALL give the Raspberry Pi camera a physical action, take a picture now, with its Action_Entry, that returns a picture.
2. WHEN a device that already has the Raspberry Pi camera as a part is in a World, THE Dead_Reckoning_System SHALL give it that action as an untested capability.
3. WHEN the owner uses Try it on that action and a picture comes back, THE Dead_Reckoning_System SHALL mark the action Available, as for any tested action.
4. WHEN a Mate whose Body has that action is asked for a picture, THE Mate SHALL be able to propose it by its own name and SHALL not need to propose a run.
5. IF the board has no camera, or the camera does not take a picture, THEN THE board SHALL report the action as not sent and failed, with that reason.
6. THE action SHALL be approved by the same rules as every other physical action.

### Requirement 7: A Board or Gateway Runs What Its Entry Maps

**User Story:** As a maker, I want a new action on a protocol the board or Gateway already speaks to need only a registry entry, so that adding a device does not mean changing the cloud.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL hold no list of allowed action names for a device. An action runs when its device's registry entry defines it and its Action_Verb is stored in the command.
2. WHEN a board receives a command, THE board SHALL run it through the handler it has for the command's Action_Verb, and SHALL report the action as not sent and failed, with the reason "this board doesn't know that action", when it has none.
3. THE handlers a board has SHALL be the board program's own code for its device's protocols. Each new protocol still needs its own code, and this story adds none beyond the camera's.
4. THE Gateway's claim and result routes, its Tuya commands, and its one-device scope SHALL not change.

### Requirement 8: What Stays as It Is

**User Story:** As an owner, I want the same safety and the same Roomba as before, so that making actions general does not change what is allowed.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL approve an action by the rules that apply today: a member who may approve asking in the Channel, a Live World inside its hours for a tested action, or a person on the approval card. No Action_Entry SHALL say whether an action needs approval.
2. THE Dead_Reckoning_System SHALL keep one open action per device, the Control_Switch refusal, the paused-device refusal, the quiet time between a Mate's actions, and Send home needing nobody.
3. THE Roomba 960's run, dock and sound actions SHALL do what they do today: the same commands to its board, the same limits, and the same results. Their names and settings SHALL move onto Action_Entries.
4. THE Dead_Reckoning_System SHALL change no row-level security policy and SHALL add no table access for any role.
5. THE bounded movement capability, its loops, and its Look_Again SHALL behave as they do today.
6. THE Dead_Reckoning_System SHALL keep each World's actions, results and pictures inside that World.

### Requirement 9: Prove It

**User Story:** As the maker of the project, I want the failure of 19 November 2026 checked before and after, so that I know a request for a picture now gets a picture.

#### Acceptance Criteria

1. THE project SHALL keep the scene eval `ask-for-a-still` and run it before this story's change and after it, with the same World and the same seeded events.
2. WHEN the Body in that scene has the take-a-picture action, THE Mate SHALL propose it by that name and SHALL not propose a run or call a run a capture.
3. THE project SHALL keep a scene in which a Body has no such action, and SHALL report in the scene report, as a measured check and not a pass condition, how often the Mate says plainly that it cannot take a picture when asked. In 12 live-model runs on 19 November 2026, no wording of the instructions got a Mate with no picture action to refuse such a request, so this story does not promise it.
4. THE report of both runs SHALL list the scene's checks and averages as the Scene evals story reports them. Only criterion 2 is a pass condition.
