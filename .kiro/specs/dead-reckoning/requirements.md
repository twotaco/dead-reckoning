# Requirements Document

## Introduction

Dead Reckoning is a working software experience about a society of persistent AI characters that inhabit, observe through, and borrow actions from real household devices. Moulder is primarily associated with a retired iRobot Roomba 960. Scullery begins as a virtual forensic counterpart. Their shared investigations ground their emerging identities in real events, but the product is broader than an investigation workflow: characters remember experiences, maintain relationships and goals, revise beliefs, and create characterful interpretations of life around them.

The five-week hackathon release focuses on one compelling, reliable vertical slice. The release must show Moulder and Scullery responding to a genuine physical observation, reasoning differently from evidence, obtaining explicit human approval for a bounded physical action, observing what happened, and preserving the resulting experience as a concise case history with meaningful character continuity when warranted. The experience must remain honest about unavailable capabilities, uncertain outcomes, selective character memory, and the distinction between measured facts and fiction.

The primary Kiroween 2026 category is Frankenstein because Dead Reckoning combines retired household robotics, real sensing, persistent AI characters, evidence-grounded reasoning, and storytelling into one useful and memorable experience.

Dead Reckoning is the primary experience built on Animates.world, a platform that lets makers bring their devices to life together as a small world of persistent AI characters. The audience is makers, AI builders, and robotics and smart-home tinkerers, along with people who enjoy characters and serialized comedy. The fun and the differentiator is the crew: mismatched devices with complementary senses that share what they observe, help one another, and remember what happened, leaving a record people can learn from and build on. Product intent and creative canon live in `.kiro/steering/product-vision.md` and `.kiro/steering/dead-reckoning-world.md`.

This document defines product behavior, the approved hybrid service baseline, and hackathon scope. The approved baseline uses Supabase PostgreSQL and Supabase Auth, one container on Amazon ECS Express Mode for Mission Control and the API, Amazon Bedrock behind a portable model interface, private Amazon S3 for evidence media, and an outbound-authenticated local Environment Gateway. These platform choices establish required boundaries without prescribing application structure, workflow infrastructure, device protocols, or optional commercial software features.

## Scope Classification

### A. Essential Observable Product Behavior and Invariants

The hackathon release must provide:

- separate representations for global reusable device models, tenant-owned installed devices, tenant-configured external sources, normalized observations, authorized actions, and persistent tenant-owned Mates;
- one seeded Organization and Environment whose data remains isolated through database-enforced PostgreSQL row-level security;
- stable, recognizable Moulder and Scullery identities with selectively created memories, beliefs, goals, and relationships that can change through accumulated real experiences and persist across Environments;
- truthful capability status and graceful handling of unavailable devices or sources;
- unattended observation and investigation processing that uses event-triggered bounded API invocations and durable PostgreSQL Processing_Checkpoints, reaches a durable completed, incomplete, or waiting-for-approval state without a browser session, and resumes without depending on one web service container or a resident background thread;
- one authentic end-to-end investigation based on a genuine physical observation;
- clear bounds for every physical action, with explicit human approval for capabilities set to require it;
- an observed result before any claim that a physical command succeeded;
- a visible separation between factual evidence and fictional interpretation;
- a living-device Mission Control experience that shows character continuity as well as evidence, permissions, actions, and outcomes;
- simple persistence sufficient to restore character and investigation continuity after restart; and
- a submission package that meets the applicable Kiroween 2026 rules.

### B. Lightweight Implementation Choices for the Hackathon

The hackathon build should use the smallest mechanisms that make the essential behavior reviewable:

- a seeded Organization, Environment, Membership, Moulder, Scullery, Background_Agent_Principal, and Environment_Gateway_Principal instead of account, invitation, or organization-administration interfaces;
- Supabase PostgreSQL persistence with PostgreSQL row-level security instead of a custom tenant-isolation layer;
- one durable PostgreSQL-backed Processing_Checkpoint mechanism, advanced through bounded API invocations from the outbound Environment_Gateway, instead of a generic queue, function, scheduler, orchestration service, or workflow platform;
- the tenant schema, roles, and row-level security already built, extended only where the Vertical_Slice needs a new table;
- a lightweight Capability_Manifest instead of a formal validation-plan framework;
- a private Installed_Device_Configuration containing only devices and sources needed for the Vertical_Slice and lean extensibility proof;
- private Amazon S3 evidence-media storage with only the metadata needed to preserve provenance and access control;
- one outbound-authenticated Environment_Gateway instead of inbound access to the local environment or IoT fleet management;
- one concise Action_Record containing approval, command, observation, and outcome information instead of an administrative action state machine;
- a simple per-capability Autonomy_Setting instead of an autonomy policy engine; and
- configuration or a small adapter example as the extensibility proof instead of a generalized device or connector platform.

These choices constrain the hackathon implementation within the approved hybrid baseline without selecting application frameworks, device protocols, queue products, or optional platform features.

### C. Deferred Production Mechanisms

The production mechanisms listed in [Non-Goals and Deferred Work](#non-goals-and-deferred-work) are outside the hackathon release and are not acceptance criteria.

## Bounded Assumptions

- The initial development location is Tokyo, and the intended later deployment location is a cottage in Yamanakako, Japan.
- The hackathon setup seeds one Organization, one Environment, the required Membership, Moulder, Scullery, one Background_Agent_Principal, and one Environment_Gateway_Principal through setup or migration data.
- The approved cloud services and Amazon Bedrock model availability must be confirmed for the deployment region before implementation depends on them.
- The Roomba 960, Raspberry Pi Zero W revision 1.1, TP-Link Tapo C520WS, older 27-inch iMac, Docomo HR02, and IIJmio network are candidate resources whose actual interfaces and reliability require practical checks.
- The vertical slice may use a validated Roomba capability or another safe real-device capability if reliable Roomba control cannot be demonstrated. The product and submission materials must disclose any substitution.
- Moulder remains primarily associated with the Roomba 960 even when Moulder temporarily borrows an authorized observation or action from another Installed_Device.
- Scullery may remain virtual for the hackathon release. A physical Braava is not required.
- Live External_Source integrations and external write actions are not required for the hackathon release. One clearly labeled Historical_Event_Replay is the secondary demonstration, and the ownership, provenance, capability, and permission model must accommodate future External_Sources without classifying them as physical Installed_Devices.
- The Environment_Gateway may perform lightweight local coordination and outbound communication, but the release does not depend on running model inference on the Environment_Gateway or Raspberry Pi Zero W.
- Public story publishing, autonomous publishing, a second robot, outdoor robotics, extra sensors, and 3D-printed attachments are optional and deferred unless the core release is complete.
- The repository and implementation will be created during the eligible Kiroween 2026 submission period. The Submission_Package will disclose incorporated pre-existing work.

## Glossary

- **Dead_Reckoning_System**: The complete hackathon application, including tenant isolation, Mates, provider access, evidence, investigations, physical actions, unattended processing, selective memory, storytelling, persistence, and Mission_Control.
- **Organization**: A tenant that owns private Dead Reckoning data and contains Memberships and one or more Environments.
- **Environment**: An Organization-owned logical deployment context, such as a home or test location, that contains environment-specific providers, observations, investigations, and actions.
- **User**: A person authenticated through Supabase_Auth who may access an Organization only through a Membership.
- **Membership**: The association between one User and one Organization with exactly one Organization_Role.
- **Organization_Role**: One of Administrator, Operator, or Observer; Administrator and Operator may operate investigations, only Administrator may change seeded organization setup, and Observer has read-only access.
- **Runtime_Principal**: An authenticated Interactive_User_Principal, Background_Agent_Principal, or Environment_Gateway_Principal whose database access remains subject to Row_Level_Security.
- **Interactive_User_Principal**: A Runtime_Principal derived from an authenticated User and active Membership.
- **Background_Agent_Principal**: A non-human Runtime_Principal authorized to process unattended work for one Organization and one or more assigned Environments.
- **Environment_Gateway_Principal**: A non-human Runtime_Principal authorized for one Environment to exchange observations, capability status, commands, and command results through the Environment_Gateway.
- **Tenant_Owned_Record**: A non-global record that carries Organization ownership; an environment-specific Tenant_Owned_Record also carries Environment ownership.
- **Authorization_Layer**: The application and database enforcement that evaluates principal identity, Membership or service authorization, Organization ownership, Environment ownership, capability Permission, and requested operation.
- **Tenant_Data_Store**: Supabase_PostgreSQL storage whose PostgreSQL Row_Level_Security policies enforce tenant ownership for Runtime_Principals.
- **Row_Level_Security**: PostgreSQL row-level security policies that restrict reads, writes, and references according to Runtime_Principal, Organization, Environment, and operation.
- **Supabase_PostgreSQL**: The approved managed PostgreSQL database baseline for tenant-owned application records and durable processing checkpoints.
- **Supabase_Auth**: The approved authentication baseline for Users and Interactive_User_Principal sessions.
- **Hosted_Web_Service**: The approved one-container web deployment on Amazon ECS Express Mode that hosts Mission_Control and the application API, handles individual Bounded_Processing_Invocations, and does not own persistent unattended processing or unattended progress.
- **Bounded_Processing_Invocation**: An event-triggered API request that attempts one checkpoint-defined Investigation step, commits the resulting progress or no effect, and returns without requiring a persistent web service container, open browser, or resident background thread.
- **Portable_Model_Interface**: A provider-independent contract through which character reasoning is requested and validated.
- **Bedrock_Model_Adapter**: The Amazon Bedrock implementation of the Portable_Model_Interface used by the approved baseline.
- **Portable_Provider_Interface**: A provider-independent contract through which the application discovers declared capabilities, receives observations, and submits authorized bounded commands without embedding provider-specific behavior in the domain model.
- **Evidence_Media_Store**: Private Amazon S3 storage for evidence images, clips, and other media, accessed only through authorized application operations.
- **Environment_Gateway**: A local component that initiates authenticated outbound communication to exchange data and bounded commands for one Environment without accepting public inbound control connections.
- **Provider**: An Installed_Device or External_Source that exposes declared observation or action capabilities.
- **Device_Model**: A global reusable description of a physical device type and its possible capabilities that contains no Organization, Environment, household credential, private address, or installation details.
- **Installed_Device**: A specific physical device owned by one Organization, assigned to one Environment, and linked to one Device_Model.
- **External_Source**: A tenant-configured non-device connection, such as weather, earthquake, fire-alert, calendar, or other API data, owned by one Organization and assigned to one Environment.
- **Installed_Device_Configuration**: Private configuration for the Installed_Devices and External_Sources used by the hackathon release, including connection details, locations, and enabled capabilities.
- **Capability_Manifest**: A lightweight record of capabilities considered for each Installed_Device, their Capability_Status, the behavior checked, observed result, evidence time, and known limitations.
- **Capability_Status**: One of Available, Unavailable, or Unverified for a capability on a specific Installed_Device.
- **Available_Capability**: A capability whose required behavior has been demonstrated on the associated Installed_Device and whose limitations are recorded.
- **Mate**: A persistent Organization-owned AI character with a stable identity, personality, beliefs, goals, relationships, and selectively created Memories that may use specifically authorized capabilities across Environments.
- **Mate_Identifier**: A stable identifier for one Mate that remains separate from provider and Environment identifiers.
- **Moulder**: An imaginative, suspicious, exploratory Mate primarily embodied through the Roomba 960.
- **Scullery**: A skeptical, forensic, evidence-driven Mate that may remain virtual in the hackathon release.
- **Character_Profile**: The persisted definition of a Mate's identity, recognizable personality traits, recurring concerns, and established history.
- **Belief**: A persisted qualitative position held by a Mate, such as suspected, supported, disputed, rejected, or unresolved, with linked evidence and reasoning.
- **Goal**: A persisted outcome that a Mate currently seeks.
- **Relationship_State**: A persisted description of one Mate's relationship with another Mate, including changes supported by shared experiences.
- **Memory**: A selectively created persisted character recollection for a Noteworthy_Experience, linked to cited Factual_Records or the Case_History and preserving applicable fact, interpretation, and speculation labels; a Memory grounded in an Environment-specific experience retains both Organization and Environment ownership.
- **Memory_Decision**: A persisted decision for one participating Mate that records whether an Investigation created a lasting Memory and the character-specific reason.
- **Noteworthy_Experience**: An experience whose novelty, relevance to current beliefs, goals, or relationships, emotional or narrative significance, or likely future usefulness warrants a lasting Memory for a specific Mate without numeric scoring.
- **Embodiment**: An Environment-scoped association between an Organization-owned Mate and selected observation or action capabilities of one or more Installed_Devices.
- **Borrowed_Capability**: An authorized capability from a Provider that a Mate may use without becoming identical to that Provider.
- **Observation**: A normalized, time-stamped factual record produced from a sensor, Installed_Device, External_Source, human input, or system event with source provenance; a Provider is not itself an Observation.
- **Provenance**: Organization, Environment, source identity, source type, Source_Time_Status, source time when available, receive time, and evidence references sufficient to trace an Observation to the producing Provider or human input.
- **Source_Time_Status**: An explicit indication that an Observation's source time is Available or Unavailable.
- **Genuine_Physical_Observation**: An Observation captured from a real physical sensor or Installed_Device for the demonstrated experience.
- **Evidence_Item**: A factual record with source and time information that supports, challenges, or leaves a Belief unresolved.
- **Evidence_Media**: Organization- and Environment-owned private media linked to an Observation or Evidence_Item and stored in the Evidence_Media_Store.
- **Visual_Evidence**: Evidence_Media containing a camera frame that a participating Mate may inspect during a turn. Capture facts are Factual_Records; anything a model says about the image contents is character interpretation or speculation.
- **Safe_Stop**: An idempotent device command, or a disclosed manual instruction, that ends a physical action that may still be running and that does not count as a new physical execution.
- **Approval_Alert**: One notification telling an authorized operator that an Investigation is Waiting_For_Approval, without carrying credentials or private installation details.
- **Investigation**: A focused Environment-scoped episode in which Mates interpret Observations, compare beliefs, choose a next step, and preserve what the experience means to the characters.
- **Investigation_Decision**: A recorded choice to gather evidence, request an action, preserve a belief, revise a belief, change a goal, or change a relationship.
- **Permission**: An explicit Organization- and Environment-scoped rule allowing a named Mate to read or query a named capability or to request a named action capability from a named Provider.
- **Read_Capability**: A Provider capability that retrieves or receives factual data without changing the external or physical world.
- **External_Write_Action**: A future authorized action that changes state through an External_Source and remains distinct from a physical device action.
- **Authorized_Action**: A requested physical device action or future External_Write_Action that has passed applicable capability and Permission checks; physical actions additionally require Action_Bounds and, when the capability's Autonomy_Setting is Ask, Human_Approval before command transmission.
- **Action_Bounds**: The approved provider, capability, parameters, duration or stopping condition, and single permitted execution for a physical action.
- **Human_Approval**: A recorded decision by an authenticated Interactive_User_Principal whose Organization_Role permits physical-action approval, approving one proposed physical action within stated Action_Bounds.
- **Autonomy_Setting**: A per-capability choice of Ask, where the action needs Human_Approval, or Auto, where a tested bounded action may run without it. The default is Ask.
- **Action_Record**: A concise persisted record containing the proposed action, any Human_Approval or rejection, whether a command was sent, any device response, the post-action Observation, and the reported outcome.
- **Observed_Outcome**: A success, failure, or inconclusive conclusion based on post-action Observation rather than command transmission or device acknowledgment alone.
- **Factual_Record**: Measured, received, requested, approved, issued, or observed information without fictional embellishment.
- **Fictional_Interpretation**: Clearly labeled creative narrative rooted in cited Factual_Records, Memories, and character perspective.
- **Case_History**: A concise persisted account of an Investigation containing evidence, Mate contributions, decisions, action information, observed outcome, continuity changes or preserved states, each participating Mate's Memory_Decision, any selectively created Memories, and unresolved questions.
- **Mission_Control**: The primary user experience for seeing the living device society, character continuity, evidence, permissions, actions, and outcomes.
- **Processing_Checkpoint**: A durable PostgreSQL record of unattended Investigation progress, pending work, completed effects, and retry state used by Bounded_Processing_Invocations to resume processing without duplicating physical execution or character history.
- **Unattended_Outcome_State**: A durable Investigation processing result of Completed, Incomplete, or Waiting_For_Approval.
- **Pooled_Database_Connection**: A reusable database connection whose Runtime_Principal authorization context must be established for each use and removed before reuse.
- **Waiting_For_Approval**: A durable Investigation state in which a physical action proposal awaits Human_Approval and no physical command may be sent.
- **Vertical_Slice**: One authentic end-to-end experience from a Genuine_Physical_Observation through a persisted Case_History and at least one meaningful continuity outcome consisting of a Memory, Belief change, Goal change, or Relationship_State change.
- **Daily_Episode**: A vertical short video, assembled by the Dead_Reckoning_System at the end of a day from that day's captured media, readings, and Mate exchanges, narrated in the Mates' voices as the next entry in their continuing story.
- **Episode_Template**: The ordered beats, format, and voice rules a Daily_Episode follows, defined in `.kiro/steering/daily-episodes.md`.
- **Historical_Event_Replay**: A real past event from an External_Source, supplied again through the normal Observation path and explicitly labeled as a replay rather than a live event.
- **Fallback_Path**: A disclosed alternate observation or action used when the preferred device or capability is unavailable.
- **Extensibility_Proof**: A small configuration change or adapter example showing that one additional device capability or Mate can be introduced without merging device and character identities.
- **Submission_Package**: The application access, public repository, demonstration video, description, disclosures, and Kiro usage evidence required for Kiroween 2026.
- **Kiro_Usage_Record**: Reviewable evidence connecting a Kiro capability to a development activity, artifact, or verified outcome in the project.
- **Release_Gate**: The decision that the essential vertical slice and submission evidence are reliable enough to prioritize over optional work.

## Requirements

## A. Essential Observable Product Behavior and Safety/Trust Invariants

### Requirement 1: Preserve Provider, Observation, Action, and Character Boundaries

**User Story:** As a maintainer, I want global device definitions, tenant providers, observations, actions, and Mates represented separately, so that character identity remains portable and private provider details remain private.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL represent Device_Models, Installed_Devices, External_Sources, Observations, Authorized_Action requests, and Mates as separately identifiable records.
2. THE Dead_Reckoning_System SHALL keep Organization configuration, Environment configuration, household credentials, private network addresses, and physical installation details out of global Device_Models.
3. THE Dead_Reckoning_System SHALL keep credentials, private network addresses, and physical installation details in private provider configuration.
4. THE Dead_Reckoning_System SHALL exclude credentials, private network addresses, and physical installation details from Character_Profiles, Evidence_Items, Action_Records, Case_Histories, and Mission_Control views.
5. THE Dead_Reckoning_System SHALL assign each Mate a stable Mate_Identifier that is not a Provider or Environment identifier.
6. WHEN an Installed_Device, External_Source, Environment, or Embodiment changes, THE Dead_Reckoning_System SHALL preserve the associated Mate's Mate_Identifier, Character_Profile, and Memory history.
7. WHEN a Mate uses a Borrowed_Capability, THE Dead_Reckoning_System SHALL identify the Mate and providing Provider separately.
8. WHEN a Provider, Environment, or Embodiment changes, THE Dead_Reckoning_System SHALL preserve the original Mate, Provider, Organization, and Environment attribution of existing Observations, Evidence_Items, Action_Records, Memories, and Case_Histories.

### Requirement 2: Present Capabilities Truthfully

**User Story:** As an operator, I want capability claims based on demonstrated behavior, so that I know what the configured devices can actually do.

#### Acceptance Criteria

1. THE Capability_Manifest SHALL identify the Installed_Device, behavior checked, Capability_Status, observed result, evidence time, and known limitations for each configured capability.
2. WHEN a practical check demonstrates the required behavior of a capability on an Installed_Device, THE Dead_Reckoning_System SHALL mark the capability Available and retain the Capability_Manifest evidence for the check.
3. IF a capability has not been demonstrated on an Installed_Device, THEN THE Dead_Reckoning_System SHALL mark the capability Unverified.
4. IF a practical capability check fails or the Installed_Device cannot provide the capability, THEN THE Dead_Reckoning_System SHALL mark the capability Unavailable and record the observed result or reason.
5. IF a requested capability is Unavailable or Unverified, THEN THE Dead_Reckoning_System SHALL stop the action before command transmission and explain the blocked request.
6. WHEN Mission_Control displays an Installed_Device capability, THE Mission_Control SHALL display the capability's Capability_Status and known limitations.
7. IF the preferred capability is unavailable, THEN THE Dead_Reckoning_System SHALL offer a disclosed Fallback_Path or identify the requested experience as incomplete.
8. WHEN a practical check evaluates a physical-action capability, THE Dead_Reckoning_System SHALL mark the capability Available only when the check demonstrates both the intended effect and that the action stopped.

### Requirement 3: Sustain a Society of Persistent Characters

**User Story:** As an audience member, I want Moulder and Scullery to remain recognizable while growing through experience, so that the devices feel like a continuing society rather than disposable chat sessions.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL maintain distinct Organization-owned Character_Profiles for Moulder and Scullery.
2. THE Character_Profile SHALL define recognizable personality traits and recurring concerns for the associated Mate.
3. THE Dead_Reckoning_System SHALL persist current Beliefs, Goals, Relationship_States, and any selectively created Memories for each Mate.
4. WHEN the Dead_Reckoning_System creates a Mate response, THE Dead_Reckoning_System SHALL use the Mate's Character_Profile and relevant persisted beliefs, goals, relationships, and memories as character context.
5. WHEN the Dead_Reckoning_System creates a Mate response, THE Dead_Reckoning_System SHALL preserve established identity facts unless a human explicitly edits the Character_Profile.
6. WHEN the Dead_Reckoning_System restarts or a Mate participates in another authorized Environment, THE Dead_Reckoning_System SHALL restore the Mate's stable identity, current beliefs, goals, relationships, and memories.
7. WHEN Mission_Control presents Moulder or Scullery, THE Mission_Control SHALL make the Mate's recognizable traits and current concerns visible through the Mate's words or displayed profile.
8. IF persisted character continuity cannot be restored, THEN THE Dead_Reckoning_System SHALL disclose the restoration failure and identify the unavailable character information.

### Requirement 4: Let Real Experience Inform Character Continuity

**User Story:** As an audience member, I want real experiences to inform what the Mates believe, remember, want, and feel about one another, so that character development emerges from meaningful events without forcing continuity changes for routine events.

#### Acceptance Criteria

1. WHEN new Evidence_Items relate to a Mate's Belief, THE Dead_Reckoning_System SHALL record whether the Mate preserves, revises, rejects, or leaves the Belief unresolved.
2. WHEN a Mate preserves or changes a Belief, THE Dead_Reckoning_System SHALL link the decision to relevant Evidence_Items and character reasoning.
3. WHEN the Dead_Reckoning_System changes a Mate's Goal, THE Dead_Reckoning_System SHALL persist the changed Goal and link the change to the Evidence_Items or Memories grounded in Factual_Records that motivated the change.
4. WHEN the Dead_Reckoning_System changes a Relationship_State, THE Dead_Reckoning_System SHALL persist the changed Relationship_State and link the change to the shared experience recorded in Evidence_Items or Memories grounded in Factual_Records.
5. WHEN a prior Memory affects a current interpretation or decision, THE Dead_Reckoning_System SHALL identify the relevant Memory and show the effect.
6. WHEN an Investigation concludes, THE Dead_Reckoning_System SHALL persist one Memory_Decision for each participating Mate.
7. WHEN an Investigation is a Noteworthy_Experience for a participating Mate, THE Dead_Reckoning_System SHALL create a Memory for the participating Mate and record the character-specific reason in the Memory_Decision.
8. WHEN an Investigation is not a Noteworthy_Experience for a participating Mate, THE Dead_Reckoning_System SHALL record in the Memory_Decision that no lasting Memory was created and state the character-specific reason.
9. WHEN the Dead_Reckoning_System makes a Memory_Decision, THE Dead_Reckoning_System SHALL consider applicable novelty, relevance to the Mate's current beliefs, goals, or relationships, emotional or narrative significance, and likely future usefulness without requiring numeric scoring.
10. WHEN the Dead_Reckoning_System creates a Memory, THE Dead_Reckoning_System SHALL cite the Factual_Records or Case_History that ground the Memory.
11. WHEN the Dead_Reckoning_System creates a Memory, THE Dead_Reckoning_System SHALL preserve the applicable factual, fictional interpretation, and speculation labels in the Memory.
12. WHEN an Investigation contains only routine Observations that warrant no continuity change, THE Dead_Reckoning_System SHALL persist the Case_History, unchanged character continuity, and Memory_Decisions that explain why no lasting Memory was created.
13. WHEN evidence does not warrant a belief, goal, or relationship change, THE Dead_Reckoning_System SHALL preserve the current state and record why the current state remains warranted.
14. IF available evidence is insufficient for a conclusion, THEN THE Dead_Reckoning_System SHALL preserve uncertainty without inventing evidence or forced agreement.

### Requirement 5: Complete an Authentic Investigation Experience

**User Story:** As a judge, I want to see the character society engage with a real event, so that the product demonstrates grounded emergence rather than scripted conversation.

#### Acceptance Criteria

1. WHEN the Vertical_Slice begins, THE Dead_Reckoning_System SHALL create an Investigation from at least one Genuine_Physical_Observation.
2. WHEN Moulder assesses the initiating Observation, THE Dead_Reckoning_System SHALL persist Moulder's distinct interpretation and cited Evidence_Items.
3. WHEN Scullery assesses the initiating Observation, THE Dead_Reckoning_System SHALL persist Scullery's distinct interpretation and cited Evidence_Items.
4. WHEN Moulder and Scullery differ, THE Dead_Reckoning_System SHALL show how the difference affects an Investigation_Decision or explain why no decision changed.
5. WHEN an Investigation_Decision requests a physical action, THE Dead_Reckoning_System SHALL use only an Available_Capability permitted for the requesting Mate.
6. WHEN the Investigation receives post-action evidence, THE Dead_Reckoning_System SHALL let each participating Mate preserve or revise relevant beliefs from that evidence.
7. THE Dead_Reckoning_System SHALL persist one Case_History for every Investigation, including routine, incomplete, and no-change Investigations.
8. WHEN an Investigation reaches Completed or Incomplete, THE Dead_Reckoning_System SHALL update the Case_History with the observed outcome, character changes or preserved states, each participating Mate's Memory_Decision, and unresolved questions.
9. IF a required Vertical_Slice step cannot complete, THEN THE Dead_Reckoning_System SHALL identify the Vertical_Slice as incomplete and report the failed step and reason.
10. WHEN a required Vertical_Slice step fails, THE Dead_Reckoning_System SHALL preserve the Observations, Evidence_Items, Investigation_Decisions, Action_Record information, and Case_History available at the time of failure.
11. WHEN Moulder and Scullery have each assessed the initiating Observation, THE Dead_Reckoning_System SHALL give at least one Mate one reply turn that responds to the other Mate's persisted interpretation.
12. WHEN an Investigation_Decision follows a disagreement, THE Dead_Reckoning_System SHALL record which Mate's position or challenge the decision addresses.
13. WHEN an initiating Observation includes authorized Visual_Evidence, THE Dead_Reckoning_System SHALL make the image available to each participating Mate's turn.

### Requirement 6: Keep Physical Actions Bounded, With Approval Where Set

**User Story:** As a maker, I want my crew to act on its own within limits I have tested, and to ask me first when I choose, so that character agency stays fun, understandable, and safe.

#### Acceptance Criteria

1. WHEN a Mate proposes a physical action whose Autonomy_Setting is Ask, THE Dead_Reckoning_System SHALL display the requesting Mate, Installed_Device, capability, purpose, parameters, stopping condition, and intended observable result before requesting Human_Approval.
2. WHEN a user approves a physical action, THE Dead_Reckoning_System SHALL bind the Human_Approval to the displayed Installed_Device, capability, parameters, stopping condition, and one permitted execution.
3. IF a physical action set to Ask lacks Human_Approval or is rejected, THEN THE Dead_Reckoning_System SHALL send no physical command for the proposed action.
4. IF a requested parameter exceeds the approved Action_Bounds, THEN THE Dead_Reckoning_System SHALL send no physical command and explain the violated bound.
5. WHEN the Dead_Reckoning_System sends a physical command, THE Dead_Reckoning_System SHALL use the approved Installed_Device, capability, parameters, and stopping condition.
6. WHEN one approved physical execution of a capability set to Ask has been attempted, THE Dead_Reckoning_System SHALL require new Human_Approval before another physical execution of the proposed action.
7. WHEN a physical action is proposed or attempted, THE Dead_Reckoning_System SHALL persist the information in one Action_Record.
8. WHEN the Dead_Reckoning_System accepts Human_Approval, THE Authorization_Layer SHALL verify that the Interactive_User_Principal has an active Membership and an Organization_Role authorized to approve the physical action in the action's Organization and Environment.
9. IF the Environment_Gateway restarts while a physical action may still be running, THEN THE Environment_Gateway SHALL attempt one Safe_Stop before other work for that Installed_Device and record the result.
10. WHEN a Safe_Stop is attempted, THE Dead_Reckoning_System SHALL NOT treat the Safe_Stop as a new physical execution or as evidence of the action's Observed_Outcome.
11. WHEN a Mate proposes a physical action whose Autonomy_Setting is Auto, THE Dead_Reckoning_System SHALL allow the action without Human_Approval only within recorded Action_Bounds and SHALL record it in an Action_Record.
12. THE Dead_Reckoning_System SHALL allow an Autonomy_Setting of Auto only for an Available_Capability whose bounded action has been tested on the Installed_Device, and SHALL default every other capability to Ask.
13. WHEN a physical action runs, THE Environment_Gateway SHALL enforce a hard time limit on the action.
14. THE Dead_Reckoning_System SHALL expose smart door locks only as read-only state and SHALL NOT offer an unlock action.

### Requirement 7: Report Physical Outcomes Honestly

**User Story:** As an operator, I want the product to distinguish an issued command from an observed result, so that I am not told an action succeeded merely because a command was sent.

#### Acceptance Criteria

1. WHEN the Dead_Reckoning_System sends a physical command, THE Action_Record SHALL identify that the command was sent without using command transmission as evidence that the intended observable result occurred.
2. WHEN an Installed_Device acknowledges a command, THE Action_Record SHALL record the acknowledgment as a device response without using the acknowledgment as evidence that the intended observable result occurred.
3. WHEN post-action Observation shows that the intended result occurred, THE Dead_Reckoning_System SHALL report a successful Observed_Outcome and cite the Observation.
4. WHEN post-action Observation shows that the intended result did not occur, THE Dead_Reckoning_System SHALL report a failed Observed_Outcome and cite the Observation.
5. IF post-action Observation is missing or insufficient, THEN THE Dead_Reckoning_System SHALL report an inconclusive Observed_Outcome and identify the missing evidence.
6. IF connectivity is lost before command transmission, THEN THE Dead_Reckoning_System SHALL record that no command was sent.
7. IF connectivity is lost after command transmission, THEN THE Dead_Reckoning_System SHALL report an inconclusive Observed_Outcome until post-action Observation supports another conclusion.

### Requirement 8: Separate Facts from Characterful Fiction

**User Story:** As a viewer, I want imaginative character storytelling rooted in visible evidence, so that the experience can be entertaining without misrepresenting reality.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL store Factual_Records separately from Fictional_Interpretations.
2. WHEN the Dead_Reckoning_System creates a Fictional_Interpretation, THE Dead_Reckoning_System SHALL identify the speaking Mate.
3. WHEN the Dead_Reckoning_System creates a Fictional_Interpretation, THE Dead_Reckoning_System SHALL cite the Factual_Records and Memories that ground each factual or speculative claim.
4. WHEN the Dead_Reckoning_System creates a Fictional_Interpretation, THE Dead_Reckoning_System SHALL express the perspective of the speaking Mate's Character_Profile, beliefs, goals, relationships, and relevant memories.
5. WHEN Mission_Control displays a Factual_Record, THE Mission_Control SHALL label the content as factual.
6. WHEN Mission_Control displays a Fictional_Interpretation, THE Mission_Control SHALL label the content as fictional or character interpretation.
7. WHEN factual and fictional content share a view, THE Mission_Control SHALL distinguish the content with text labels that do not depend only on color.
8. IF a fictional claim extends beyond the cited Factual_Records, THEN THE Dead_Reckoning_System SHALL identify the claim as speculation.
9. WHEN a Fictional_Interpretation changes, THE Dead_Reckoning_System SHALL preserve the cited Factual_Records unchanged.
10. WHEN a Mate describes the contents of Visual_Evidence, THE Dead_Reckoning_System SHALL label the description as character interpretation or speculation rather than as a Factual_Record.

### Requirement 9: Center Mission Control on the Living-Device Experience

**User Story:** As a viewer, I want to understand who the characters are, what they are experiencing, and how they can affect the world, so that evidence and safety support rather than overwhelm the story.

#### Acceptance Criteria

1. WHEN Mission_Control opens, THE Mission_Control SHALL present the active Mates and their current Embodiments.
2. WHEN Mission_Control presents a Mate, THE Mission_Control SHALL show the Mate's current goal, relevant beliefs, relationship context, and any recent Memories.
3. WHILE an Investigation is active, THE Mission_Control SHALL show the initiating Observation, current question, and separately attributable Mate interpretations.
4. WHILE an Investigation is active, THE Mission_Control SHALL show how relevant prior Memories influence current character behavior.
5. WHEN a physical action is proposed, THE Mission_Control SHALL show Permission, Action_Bounds, Human_Approval status, intended observable result, and the requesting Mate's reason.
6. WHEN a physical command is attempted, THE Mission_Control SHALL show whether the command was sent, whether a device response was received, and whether the Observed_Outcome is successful, failed, or inconclusive.
7. WHEN an Installed_Device or capability is unavailable, THE Mission_Control SHALL show the unavailable state, reason, and any disclosed Fallback_Path.
8. WHEN required information is missing or unavailable, THE Mission_Control SHALL label the affected information as missing, unavailable, or unverified.
9. WHEN required information becomes missing or unavailable, THE Mission_Control SHALL retain the last verified Factual_Records with source and time attribution.
10. WHEN an Investigation ends, THE Mission_Control SHALL provide access to the Case_History, each participating Mate's Memory_Decision, and resulting changes or preserved states in beliefs, goals, relationships, and Memories.
11. WHEN a physical action awaits Human_Approval, THE Mission_Control SHALL present the full approval view at phone width.

## B. Lightweight Hackathon Implementation Requirements

### Requirement 10: Use Reviewable Hackathon-Scale Records

**User Story:** As a hackathon developer, I want the smallest reviewable data mechanisms that support the experience, so that five weeks of work produce a reliable product instead of premature infrastructure.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL use a Capability_Manifest to represent capability status, evidence basis, and limitations without requiring a formal validation-plan framework.
2. THE Installed_Device_Configuration SHALL contain only the Installed_Devices and connection details needed for the Vertical_Slice and Extensibility_Proof.
3. THE Dead_Reckoning_System SHALL persist Character_Profiles, Beliefs, Goals, Relationship_States, selectively created Memories, Memory_Decisions, Observations, Evidence_Items, Evidence_Media metadata, Investigations, Processing_Checkpoints, Action_Records, and Case_Histories in restart-surviving Tenant_Data_Store records.
4. THE Action_Record SHALL provide one concise view of proposal, approval, command, device response, post-action Observation, and Observed_Outcome without requiring separate lifecycle record types.
5. WHEN the Dead_Reckoning_System or Environment_Gateway restarts, THE Dead_Reckoning_System SHALL restore persisted character continuity, Case_History references, and resumable Processing_Checkpoints without requiring distributed recovery infrastructure.
6. WHEN the Dead_Reckoning_System accepts a character or Investigation state change, THE Dead_Reckoning_System SHALL persist the change before presenting the change as durable.
7. IF persistence of a required Case_History or character change fails, THEN THE Dead_Reckoning_System SHALL report the save failure and refrain from presenting the unsaved change as durable.
8. IF persistence of a required Case_History or character change fails, THEN THE Dead_Reckoning_System SHALL retain the last successfully saved state as the durable state.

### Requirement 11: Prove Lean Extensibility

**User Story:** As a future maintainer, I want evidence that characters and devices are not hard-coded into one inseparable demo, so that the concept can grow after the hackathon.

#### Acceptance Criteria

1. THE Submission_Package SHALL include an Extensibility_Proof based on configuration or a small adapter example.
2. WHERE the Extensibility_Proof adds a device capability, THE Dead_Reckoning_System SHALL preserve existing Mate_Identifiers and Character_Profiles unchanged.
3. WHERE the Extensibility_Proof adds a Mate, THE Dead_Reckoning_System SHALL preserve existing Device_Models and Installed_Device configurations unchanged.
4. WHEN the Extensibility_Proof associates a Mate with a capability, THE Dead_Reckoning_System SHALL require an explicit Permission for the association.
5. WHEN the Extensibility_Proof is reviewed, THE Submission_Package SHALL explain the changed configuration or adapter boundary without requiring a second live device integration.
6. THE Extensibility_Proof SHALL avoid requiring a generalized plugin marketplace, universal smart-home model, or production deployment framework.

### Requirement 12: Protect the Five-Week Release

**User Story:** As a project lead, I want the authentic living-device experience completed before optional features, so that the hackathon submission remains coherent and reliable.

#### Acceptance Criteria

1. THE Release_Gate SHALL require one completed Vertical_Slice with Moulder and Scullery, a Genuine_Physical_Observation, an approved bounded physical action, a cited Observed_Outcome, a persisted Case_History, and at least one meaningful continuity outcome consisting of a Memory, Belief change, Goal change, or Relationship_State change for at least one participating Mate.
2. THE Release_Gate SHALL require successful restoration of Moulder, Scullery, and the demonstrated Case_History after application restart.
3. THE Release_Gate SHALL require reviewable evidence that the demonstrated physical action remained within its approved Action_Bounds.
4. WHILE the Release_Gate has not passed, THE Dead_Reckoning_System SHALL defer public publishing, a second robot, outdoor operation, extra sensors, 3D-printed attachments, and other optional integrations.
5. WHEN a new feature is proposed, THE Dead_Reckoning_System SHALL classify the feature as necessary for the Vertical_Slice, necessary for submission evidence, part of the Extensibility_Proof, or deferred.
6. WHEN the Release_Gate passes, THE Dead_Reckoning_System SHALL permit optional work without making optional work a release requirement.
7. THE Release_Gate SHALL require at least two Investigations from Genuine_Physical_Observations on separate days, with the later Investigation showing the effect of a Memory created by the earlier one.
8. THE Release_Gate MAY be evaluated through a reviewed written checklist.

## C. Kiroween Submission Requirements

### Requirement 13: Deliver a Clear and Authentic Demonstration

**User Story:** As a competition judge, I want a concise demonstration of the living-device society, so that I can assess the product's impact, implementation, design, innovation, and presentation.

#### Acceptance Criteria

1. WHEN the demonstration is recorded, THE Submission_Package SHALL show a coherent experience beginning with a Genuine_Physical_Observation.
2. WHEN the demonstration is recorded, THE Submission_Package SHALL show recognizable and separately attributable participation by Moulder and Scullery.
3. WHEN the demonstration is recorded, THE Submission_Package SHALL show how prior character experience affects a current interpretation, belief, goal, relationship, or decision.
4. WHEN the demonstration is recorded, THE Submission_Package SHALL show Human_Approval and Action_Bounds before a real physical action.
5. WHEN the demonstration is recorded, THE Submission_Package SHALL show the distinction between command transmission, post-action Observation, and Observed_Outcome.
6. WHEN the demonstration is recorded, THE Submission_Package SHALL show the persisted Case_History and at least one meaningful continuity outcome consisting of a Memory, Belief change, Goal change, or Relationship_State change for Moulder or Scullery.
7. WHEN the demonstration is recorded, THE Submission_Package SHALL show the persisted Memory_Decision for each participating Mate without requiring both Mates to create a Memory.
8. WHEN the demonstration uses a Fallback_Path, THE Submission_Package SHALL disclose the unavailable preferred path and the substituted path.
9. THE Submission_Package SHALL provide a publicly visible YouTube demonstration video with a duration below 180 seconds.
10. THE Submission_Package SHALL show the application functioning on its intended device or devices.
11. THE Submission_Package SHALL explain the audience, problem, demonstrated usefulness, Frankenstein combination, and factual-versus-fictional boundary.
12. THE Submission_Package SHALL separate what is built, what the architecture is designed for, and the longer-term vision, without implying that deferred work exists.

### Requirement 14: Meet Submission, Access, and Rights Obligations

**User Story:** As an entrant, I want the submission package to satisfy the applicable competition rules, so that avoidable compliance failures do not prevent judging.

#### Acceptance Criteria

1. THE Submission_Package SHALL contain a working software application created during the Kiroween 2026 submission period.
2. THE Submission_Package SHALL identify Frankenstein as the entered category and identify each selected bonus category.
3. THE Submission_Package SHALL provide the required functional application access, text description, public YouTube video, and public GitHub repository URL through Devpost before the submission deadline.
4. WHERE testing requires non-public credentials or instructions, THE Submission_Package SHALL place the credentials and instructions in the designated non-public Devpost field.
5. THE Submission_Package SHALL keep the application available free of charge and without restriction for Sponsor, Administrator, and judge testing through the end of the judging period.
6. THE Submission_Package SHALL include all source code, required assets, setup instructions, operating instructions, and an open-source license in the public GitHub repository.
7. THE Submission_Package SHALL include the root `.kiro` directory and required `.kiro` subdirectories in the public GitHub repository without `.gitignore` exclusions.
8. WHEN third-party code, models, APIs, SDKs, data, media, trademarks, or hardware interfaces are included, THE Submission_Package SHALL document applicable authorization, license, and attribution obligations.
9. WHEN pre-existing work is incorporated, THE Submission_Package SHALL identify the pre-existing work and distinguish work created during the submission period.
10. THE Submission_Package SHALL provide submission materials in English or provide the required English translations.
11. WHERE specialized hardware access is requested by Sponsor or Administrator, THE Submission_Package SHALL provide the requested testing access.
12. WHERE a bonus category is selected, THE Submission_Package SHALL include the eligibility statements, links, profiles, or other evidence required by the official rules for that bonus category.
13. WHEN the Submission_Package is finalized, THE Submission_Package SHALL verify requirements against the live Devpost Official Rules.
14. THE Submission_Package SHALL give judges read-only access to a persisted genuine Case_History without requiring household hardware.

### Requirement 15: Document Substantial Kiro Use

**User Story:** As a competition judge, I want concrete evidence of Kiro's effect on the project, so that I can assess the development process rather than a list of tool names.

#### Acceptance Criteria

1. WHEN a Kiro capability contributes to the project, THE Kiro_Usage_Record SHALL identify the capability and development activity.
2. WHEN a Kiro capability contributes to the project, THE Kiro_Usage_Record SHALL reference a reviewable artifact, code change, test result, or verification outcome.
3. WHEN a Kiro capability contributes to the project, THE Kiro_Usage_Record SHALL explain the capability's observed effect on the build.
4. IF a Kiro capability was explored but not used in the submitted application, THEN THE Kiro_Usage_Record SHALL label the capability as explored and record the exclusion reason.
5. WHEN the Submission_Package makes a Kiro usage claim, THE Submission_Package SHALL link the claim to the corresponding Kiro_Usage_Record.
6. THE Submission_Package SHALL include a concise write-up of the Kiro practices that materially affected planning, implementation, validation, or presentation.
7. WHEN the Submission_Package is finalized, THE root `.kiro` directory SHALL include the steering documents and agent hooks actually used during development.

## D. Approved Foundational Baseline

### Requirement 16: Use the Approved Hybrid Service Baseline

**User Story:** As a maintainer, I want explicit portable service boundaries on the approved managed platforms, so that the hackathon build can become an isolation-aware hosted product without replacing its foundational interfaces.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL store tenant-owned application records and Processing_Checkpoints in Supabase_PostgreSQL.
2. THE Dead_Reckoning_System SHALL authenticate Interactive_User_Principals through Supabase_Auth.
3. THE Hosted_Web_Service SHALL host Mission_Control and the application API.
4. WHEN the Hosted_Web_Service receives a Bounded_Processing_Invocation, THE Hosted_Web_Service SHALL attempt one checkpoint-defined Investigation step without requiring an active browser session, uninterrupted container lifetime, or resident background thread.
5. THE Dead_Reckoning_System SHALL request character reasoning through the Portable_Model_Interface.
6. THE Bedrock_Model_Adapter SHALL provide the approved Amazon Bedrock implementation of the Portable_Model_Interface.
7. THE Evidence_Media_Store SHALL keep Evidence_Media private and available only through authorized application operations.
8. THE Environment_Gateway SHALL initiate authenticated outbound communication for Environment-local observations, capability status, bounded commands, and command results.
9. THE Dead_Reckoning_System SHALL access Installed_Devices and future External_Sources through the Portable_Provider_Interface.
10. THE Bedrock_Model_Adapter SHALL contain Amazon Bedrock-specific request formatting, response interpretation, configuration, and error translation behind the Portable_Model_Interface.
11. WHEN the Bedrock_Model_Adapter is replaced, THE Dead_Reckoning_System SHALL preserve the Portable_Model_Interface contract and persisted character and Investigation records without adding model-specific fields to those records.
12. WHEN an implementation of the Portable_Provider_Interface is replaced, THE Dead_Reckoning_System SHALL preserve existing Observations, Evidence_Items, Action_Records, and Provenance unchanged.
13. WHEN an implementation of the Portable_Provider_Interface is replaced, THE Dead_Reckoning_System SHALL continue producing normalized Observations and Action_Records through the Portable_Provider_Interface.
14. WHEN an implementation of the Portable_Provider_Interface is replaced, THE Dead_Reckoning_System SHALL preserve the distinction between physical Installed_Devices and non-device External_Sources.
15. WHEN unattended Investigation processing reaches Completed, Incomplete, or Waiting_For_Approval, THE Dead_Reckoning_System SHALL persist the corresponding Unattended_Outcome_State.

### Requirement 17: Enforce Organization and Environment Ownership

**User Story:** As an organization member, I want private data isolated by organization and environment at the database boundary, so that another tenant or local gateway cannot access or connect records outside its authority.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL treat each Organization as a tenant.
2. THE Dead_Reckoning_System SHALL associate each User with an Organization through a Membership before granting Organization access.
3. THE Authorization_Layer SHALL assign each Membership exactly one Organization_Role from Administrator, Operator, or Observer.
4. THE Dead_Reckoning_System SHALL represent each Environment with exactly one owning Organization and each Organization with one or more Environments.
5. THE Tenant_Data_Store SHALL record Organization ownership on every Tenant_Owned_Record.
6. THE Tenant_Data_Store SHALL record Environment ownership on each Embodiment, Installed_Device, External_Source, Observation, Investigation, Permission, Action_Record, Evidence_Item, Evidence_Media metadata record, and Processing_Checkpoint.
7. THE Tenant_Data_Store SHALL record each Mate as owned by exactly one Organization without making the Mate owned by one Environment.
8. WHEN a Memory is grounded in an Environment-specific experience, THE Tenant_Data_Store SHALL record the owning Organization and Environment on the Memory.
9. WHEN a Mate participates in an authorized Environment, THE Dead_Reckoning_System SHALL preserve the Organization-owned Mate identity across the Environment-specific Embodiment and experience.
10. THE Tenant_Data_Store SHALL enforce Organization and Environment ownership for Interactive_User_Principals, Background_Agent_Principals, and Environment_Gateway_Principals through PostgreSQL Row_Level_Security.
11. WHEN an Interactive_User_Principal requests an operation, THE Authorization_Layer SHALL evaluate the active Membership, Organization_Role, requested Organization, requested Environment, and operation.
12. WHEN a Background_Agent_Principal requests an operation, THE Authorization_Layer SHALL limit the operation to the principal's assigned Organization and authorized Environments.
13. WHEN an Environment_Gateway_Principal requests an operation, THE Authorization_Layer SHALL limit the operation to the principal's assigned Organization and Environment.
14. THE Authorization_Layer SHALL connect every Runtime_Principal to the Tenant_Data_Store through a database role and credential path subject to Row_Level_Security.
15. IF a Runtime_Principal requests an unauthorized cross-tenant read or write, THEN THE Tenant_Data_Store SHALL reject the operation without returning the protected record.
16. IF a Tenant_Owned_Record references a record owned by another Organization, THEN THE Tenant_Data_Store SHALL reject the reference.
17. IF an Environment-owned record references an Environment-owned record assigned to another Environment, THEN THE Tenant_Data_Store SHALL reject the reference.
18. THE Dead_Reckoning_System SHALL keep global Device_Models free of Organization configuration, Environment configuration, and tenant credentials.
19. THE Dead_Reckoning_System SHALL provide setup or migration data that seeds one Organization, one Environment, one required Membership, Moulder, Scullery, one Background_Agent_Principal, and one Environment_Gateway_Principal.
20. WHEN a Runtime_Principal requests a Tenant_Owned_Record read, write, or reference, THE Tenant_Data_Store SHALL evaluate Organization ownership, applicable Environment ownership, principal authority, and requested operation through Row_Level_Security before performing the operation.
21. IF Row_Level_Security rejects a Tenant_Owned_Record write or reference, THEN THE Tenant_Data_Store SHALL leave every Tenant_Owned_Record targeted by the rejected operation unchanged.
22. WHEN a Runtime_Principal receives a Pooled_Database_Connection, THE Authorization_Layer SHALL establish database session context for the current Runtime_Principal, Organization, authorized Environments, and requested operation before Tenant_Data_Store access.
23. WHEN a Pooled_Database_Connection is returned for reuse, THE Authorization_Layer SHALL remove the prior Runtime_Principal database session context before reusing the connection.
24. IF current Runtime_Principal database session context cannot be established on a Pooled_Database_Connection, THEN THE Tenant_Data_Store SHALL reject Tenant_Owned_Record reads, writes, and references through the connection.

### Requirement 18: Continue Investigations Without a Browser Session

**User Story:** As an operator, I want genuine observations and character investigations to continue while Mission Control is closed, so that the living-device society persists without weakening physical-action approval.

#### Acceptance Criteria

1. WHEN the Environment_Gateway captures an authorized Genuine_Physical_Observation, THE Environment_Gateway SHALL initiate an outbound API invocation that persists the Observation without requiring a browser session.
2. WHEN an authorized persisted Observation meets an Investigation start or resume condition, THE Environment_Gateway SHALL initiate a Bounded_Processing_Invocation for the associated Investigation.
3. WHEN the Hosted_Web_Service receives a Bounded_Processing_Invocation, THE Dead_Reckoning_System SHALL attempt one checkpoint-defined Investigation step.
4. WHEN a checkpoint-defined Investigation step requires character reasoning, THE Dead_Reckoning_System SHALL invoke character reasoning through the Portable_Model_Interface.
5. WHEN unattended character reasoning produces a valid continuity change, THE Dead_Reckoning_System SHALL persist the continuity change before reporting the change as durable.
6. WHEN an unattended Investigation concludes without a physical action, THE Dead_Reckoning_System SHALL persist the Case_History, each participating Mate's Memory_Decision, and resulting changed or preserved character continuity.
7. WHEN an unattended Investigation proposes a physical action whose Autonomy_Setting is Ask, THE Dead_Reckoning_System SHALL enter Waiting_For_Approval before command transmission.
8. WHILE an Investigation is Waiting_For_Approval, THE Dead_Reckoning_System SHALL prevent physical command transmission until valid Human_Approval is recorded.
9. WHEN a Bounded_Processing_Invocation gathers evidence for an unattended Investigation, THE Dead_Reckoning_System SHALL gather only read-only evidence permitted for the requesting Mate and Provider.
10. IF an unattended Investigation cannot proceed without Human_Approval, THEN THE Dead_Reckoning_System SHALL remain Waiting_For_Approval, conclude without the action when the evidence supports a conclusion, or persist an incomplete state with the blocking reason.
11. WHEN a Bounded_Processing_Invocation advances an Investigation, THE Dead_Reckoning_System SHALL persist a Processing_Checkpoint containing the committed progress, pending work, completed effects, and retry state.
12. IF the Hosted_Web_Service or Environment_Gateway restarts, THEN THE Dead_Reckoning_System SHALL resume eligible work from the last committed Processing_Checkpoint when the Environment_Gateway makes the next applicable outbound API invocation.
13. WHEN unattended work retries an accepted continuity change, THE Dead_Reckoning_System SHALL reuse the persisted continuity-effect identity so that the retry leaves the accepted continuity history unchanged.
14. IF an Action_Record identifies a physical command as transmitted, THEN THE Dead_Reckoning_System SHALL resume with post-action Observation collection or Observed_Outcome determination without retransmitting the physical command.
15. THE Dead_Reckoning_System SHALL use one durable Processing_Checkpoint mechanism in Supabase_PostgreSQL for hackathon unattended work.
16. WHEN unattended processing produces committed work state required by a dependent processing step, THE Dead_Reckoning_System SHALL persist the Processing_Checkpoint before starting the dependent processing step.
17. WHEN resumed unattended work reaches Completed, Incomplete, or Waiting_For_Approval, THE Dead_Reckoning_System SHALL persist the corresponding Unattended_Outcome_State before reporting the result as durable.
18. THE Dead_Reckoning_System SHALL derive resumable unattended progress from persisted Observations, Investigation state, Action_Records, and Processing_Checkpoints rather than web service process memory.
19. THE Environment_Gateway SHALL drive hackathon unattended operation through outbound event-triggered API invocations that start eligible work and resume persisted pending work without requiring an open browser, uninterrupted web service container lifetime, or resident web service background thread.
20. WHEN duplicate or concurrent Bounded_Processing_Invocations target the same Processing_Checkpoint version, THE Dead_Reckoning_System SHALL commit at most one checkpoint-defined transition for that version.
21. WHEN unattended processing resumes or repeats an action-related invocation, THE Dead_Reckoning_System SHALL preserve the existing execution claim and prevent duplicate physical command execution.
22. WHEN a Bounded_Processing_Invocation completes a checkpoint-defined Investigation step, THE Dead_Reckoning_System SHALL report the invocation as successful only after the corresponding Processing_Checkpoint transition and required work state are committed.
23. WHEN an Investigation enters Waiting_For_Approval, THE Dead_Reckoning_System SHALL attempt one Approval_Alert after the state commits.
24. IF an Approval_Alert fails, THEN THE Dead_Reckoning_System SHALL leave the durable Investigation state unchanged.

### Requirement 19: Preserve a Provider and Observation Source Model

**User Story:** As a future integrator, I want physical devices and external information sources represented as distinct providers of normalized observations, so that new sources can be added without pretending that APIs are physical devices or rewriting evidence provenance.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL represent Installed_Devices, External_Sources, Observations, and Authorized_Actions as distinct concepts.
2. THE Dead_Reckoning_System SHALL represent each Installed_Device as a physical Provider and each External_Source as a non-device Provider.
3. WHEN an Installed_Device or External_Source produces data, THE Dead_Reckoning_System SHALL normalize the data into an Observation without converting the Provider into an Observation.
4. THE Tenant_Data_Store SHALL require each Observation to identify an owning Organization, an Environment owned by that Organization, and a source identity valid for the recorded source type.
5. WHEN the Dead_Reckoning_System persists an Observation from a Provider, THE Tenant_Data_Store SHALL require the Provider to exist in the Observation's Organization and Environment.
6. IF an Observation's Organization, Environment, source identity, or Provider attribution fails a required ownership or reference check, THEN THE Tenant_Data_Store SHALL reject the Observation write and leave persisted data unchanged.
7. WHEN a Provider supplies a source time, THE Dead_Reckoning_System SHALL preserve the source time with an Available Source_Time_Status, receive time, evidence references, Provider identity, and Provider type as Provenance.
8. IF a Provider does not supply a source time, THEN THE Dead_Reckoning_System SHALL preserve an Unavailable Source_Time_Status with receive time, evidence references, Provider identity, and Provider type as Provenance.
9. THE Dead_Reckoning_System SHALL represent read, query, and action capabilities as distinct, separately permission-scoped capabilities for each Provider.
10. WHEN a Mate reads or queries a Provider, THE Authorization_Layer SHALL require a Permission for the Mate, Provider, capability, Organization, and Environment.
11. WHEN a Mate requests a physical Installed_Device action, THE Dead_Reckoning_System SHALL apply the capability, Permission, applicable Human_Approval, Action_Bounds, single-execution, and Observed_Outcome requirements defined for physical actions.
12. WHERE External_Write_Actions are implemented after the hackathon release, THE Authorization_Layer SHALL require explicit capability and Permission authorization before issuing the External_Write_Action.
13. THE Extensibility_Proof SHALL use configuration or an example normalized Observation to show that the ownership and Provenance model represents an External_Source without classifying the External_Source as an Installed_Device.
14. THE Release_Gate SHALL permit the hackathon release to complete without an operational External_Source integration or External_Write_Action.

### Requirement 20: Demonstrate a Narrow Practical Scenario on the Same Foundation

**User Story:** As a competition judge, I want to see an external event become a useful assessment on the same platform, so that I understand the invention is not limited to Halloween storytelling.

#### Acceptance Criteria

1. WHEN a Historical_Event_Replay is supplied, THE Dead_Reckoning_System SHALL normalize it into an Observation from an External_Source with its source time and an explicit replay label.
2. WHEN a Historical_Event_Replay qualifies, THE Dead_Reckoning_System SHALL process it through the same Investigation and Processing_Checkpoint mechanism used for physical Observations.
3. WHEN Mates assess a Historical_Event_Replay, THE Dead_Reckoning_System SHALL gather only available read-only evidence and SHALL NOT require a physical action.
4. WHEN the assessment concludes, THE Dead_Reckoning_System SHALL produce a report that separates the external event from verified observations and identifies what remains unknown.
5. THE report SHALL make no structural-safety or emergency-response conclusion and SHALL NOT use Dead Reckoning's fictional narration.
6. WHEN Mission_Control or the Submission_Package presents the scenario, THE presentation SHALL identify it as a replay.
7. THE Release_Gate SHALL NOT require this scenario, and THE Dead_Reckoning_System SHALL implement it only after the primary Vertical_Slice works.

### Requirement 21: Tell the Continuing Story as Daily Episodes

**User Story:** As a follower of the series, I want a short video each day made from what the crew really saw and did, so that I can watch their story progress and share it.

#### Acceptance Criteria

1. WHEN a day ends in the Environment's local time, or WHEN the owner requests it, THE Dead_Reckoning_System SHALL assemble that day's episode material: Observations, captured clips and stills, sensor readings, Mate interpretations and decisions, physical actions and outcomes, and memory changes.
2. THE Dead_Reckoning_System SHALL generate a Daily_Episode script that follows the Episode_Template, in which every shot references captured media or a reading from the episode material, or from an earlier episode for a callback.
3. THE Daily_Episode SHALL show only genuinely captured footage, stills, and readings as its visual material, and SHALL NOT generate or alter imagery to depict anything that was not captured; title cards, reading cards, captions, and overlays are permitted.
4. THE Daily_Episode SHALL voice each Mate with a fixed, distinct synthetic voice and SHALL derive lines from that Mate's profile and that day's exchanges, without viewer-facing opinion or fiction labels.
5. THE Dead_Reckoning_System SHALL number episodes per Environment and SHALL supply earlier episodes and Mate memories to script generation so that the storyline progresses and recurring visitors are treated as recurring.
6. THE Daily_Episode SHALL be a 9:16 MP4 of 20 to 60 seconds with burned-in captions for every spoken line, together with a suggested post caption.
7. WHEN a day has too little material for the template, THE Dead_Reckoning_System SHALL produce a shorter episode or none, and SHALL NOT invent events to fill time.
8. WHEN a draft is ready, THE Mission_Control SHALL let the owner watch, download, approve, regenerate, or discard it, and THE Dead_Reckoning_System SHALL NOT publish an episode automatically.
9. THE episode render SHALL run as a bounded task outside the web request path, and a failed render SHALL leave a visible failed draft without affecting Investigations.
10. THE Submission_Package video SHALL include at least one Daily_Episode produced by the system from real captured material.

### Requirement 22: Present the Animates Platform

**User Story:** As a maker or judge, I want to see Animates itself, not only one story, so that I understand the platform, my small world, and what any device crew could do.

#### Acceptance Criteria

1. THE hosted web application SHALL open on an Animates home page that explains the platform and lists the worlds built on it, with Dead Reckoning as the featured world.
2. THE Small World view SHALL show the Environment, each Mate with its identity, embodiment, and the capabilities it can use, and each Installed_Device with how it connects and the tested status of each capability from its Capability_Manifest.
3. THE Registry view SHALL list global Device_Models with manufacturer, model, connection type, and candidate capabilities, and SHALL NOT expose any household secret or private installation detail.
4. THE Dead Reckoning Mission_Control SHALL remain available inside the platform at its own route, and each world SHALL link back to the platform.
5. WHEN Daily_Episodes exist, THE Small World view SHALL list them with their day number, title, and status.
6. A maker SHALL be able to sign in with Supabase Auth, create a world they own, and, as its owner, add Mates, add Installed_Devices chosen from the registry, and grant each Mate the capabilities it may use. A new device SHALL show as not connected until a gateway reports from it, and the database SHALL refuse any setup change outside worlds the maker administers.
7. WHEN data for a view is unavailable, THE view SHALL say so plainly instead of showing invented devices, capabilities, or Mates.
8. THE Small World view SHALL show a timeline of recent Observations and character turns, and when each device last reported, from stored records only.
9. A signed-in maker SHALL be able to propose a Device_Model for the registry; a proposal SHALL be marked unproven until an Installed_Device of that model passes a capability test.
10. ONLY members of a world SHALL be able to send it Observations from the interface.
11. A world's owner SHALL be able to give its pages a skin, designed by AI from a description or kept as the default. From one description, the AI SHALL paint a background picture and choose a matching palette and Google Fonts. A skin SHALL be data (colors, font names, heading case, corner radius, and a reference to a picture painted for that world), never stylesheet code, and its text colors SHALL meet WCAG AA contrast.

## Non-Goals and Deferred Work

The following concerns are intentionally deferred beyond the five-week hackathon release unless a concrete safety issue makes a narrowly scoped part essential:

- formal versioned validation plans and validation-policy engines;
- exhaustive row-level-security test matrices beyond the tables and principals the Vertical_Slice uses;
- executable release-gate evaluators and submission validators, which reviewed checklists replace;
- immutable event sourcing, elaborate lifecycle record families, and audit-ledger infrastructure;
- numeric belief confidence models;
- distributed transactions, high-availability storage, multi-region failover, and cross-Organization data sharing;
- host capacity profiles, generalized workload schedulers, and automatic compute routing;
- external queue services, orchestration services, generic workflow platforms, and offline queue infrastructure;
- autonomy beyond each capability's Autonomy_Setting, and autonomous public publishing;
- generalized device discovery, generalized External_Source connectors, universal smart-home support, plugin marketplaces, IoT fleet management, and broad adapter frameworks;
- account and profile interfaces, billing, invitations, organization-administration screens, enterprise RBAC, commercial SaaS administration, and self-service tenant provisioning;
- a second robot, outdoor robotics, broad wildlife or security monitoring, and hardware self-modification; and
- production observability, fleet management, remote deployment, and long-term operational policy engines.

The hackathon implementation may use direct, transparent checks for the demonstrated Environment, Providers, and experience. The seeded Organization, Environment, Membership, Mates, and service principals satisfy the isolation-aware schema without requiring tenant administration interfaces. Operational External_Source integrations remain deferred. Any unavailable integration must remain visible, any fallback must be disclosed, and no deferred mechanism may be implied to exist in the submission.
