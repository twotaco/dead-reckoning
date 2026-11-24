# Implementation Plan: Tapo Plugs and Lights Through the Gateway

## Overview

Tasks 1 to 5 build the whole story and need no Tapo account or hardware. The build runs in one go, with a review after each top-level group. Every group from 1 to 5 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. Where the Gateway program changed it also runs `npm run test:gateway` and reports its count. A group's checks must pass before the next group starts.

Task 6 needs the owner and is the last group. Nothing in tasks 1 to 5 touches a Tapo account or a real device.

Rules that hold for every group:

- Before task 2, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is `1762100000068` at the time of writing (067 belongs to Device cards at a glance). Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- Do not change an existing test unless this story replaces the behaviour it checks. None is expected to change. The tenant-isolation and transaction-runner tests, and the Tuya, Gateway, Control_Switch and action tests pass unchanged. If any other test fails, stop and ask. List every changed test, helper, export and script in the pull request.
- The prerequisites: V2 Mates choose to move (migrations 059 and 060), Tidy device cards (062, 063) and Find a device model (066, the Verbs) are merged on `origin/main` today. Confirm with `git log origin/main` before task 2 and say so; if one is missing, stop and ask. Device cards at a glance (067) may or may not be merged by then; the migration number follows whatever is on `origin/main` and in open branches.
- Never run a drop of a database from a shell. Ask the owner to drop and recreate the throwaway database, with exact steps.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. Read first: the library, the code, and the device's names
  - [x] 1.1 Read python-kasa's current documentation and release notes. Record in `docs/devices/tapo-local.md`: the 0.12.x version to pin, its Python requirement (3.11 or later for 0.12.0), that the L530E (hardware 2.0 US among others) and the P105 (hardware 1.0 US, firmware 1.2.5) are on its supported list, that a Gateway computer whose Python is older than 3.11 (macOS 11's, for one) needs Python 3.11 or later installed, the exact steps to install it and point the Gateway's service at it, the State_Field names its device info gives for each, the L530E's white temperature range and its brightness range, whether a device that is off accepts a brightness or colour change, and how it needs the account's email and password. Record where each fact was read. Facts not yet read from a real unit are marked "not yet verified"; each device's real State_Fields are still read in the live check (6.4).
  - [x] 1.2 Confirm, on a Python 3.11 or later, that `python3 -m pip install --target <folder> python-kasa==<version>` works, that the Gateway's driver can import from that folder, and that the Gateway still starts without it. If `pip --target` is refused, stop and report `question` with the virtual-environment fallback as the recommendation.
  - [x] 1.3 Read, and list in the migration's header comment, the migration each function came from: `catalog.check_gateway_ways()` (latest form in `…057`, check whether `…059` to `…066` changed it), `app.list_gateway_devices(bytea)` (`…057`), `catalog.check_action_entries()` (`…059`, `…060`), `catalog.check_verb_entries()` (`…066`).
  - [x] 1.4 Read `GatewayService.mergeDevice`, `checks`, `observe` in `apps/api/src/gateways.ts`, and `claim_pass`, `_claim_one`, `make_reporter`, `post_checks`, `sync_drivers`, `cmd_login`, `cmd_tools`, `add_to_secrets` and `tuya_project_to_reuse` in `packages/gateway/animates_gateway.py`. Write down, in the task's notes, whether `mergeDevice` names `status:` and `command:` in code or reads them from the protocol row. Check `app.list_gateway_devices` carries each definition whole, including keys it does not know.
  - Proved by: nothing built; `docs/devices/tapo-local.md` holds the facts and the notes name what was read.

- [x] 2. The database: the protocol, the check, and the two models
  - [x] 2.1 Add the migration `1762100000068_tapo_local_gateway.sql` (confirm the number first), with a `-- Down Migration` section that removes what it added and restores the check function exactly as it was:
    - The `tapo-local` row in `catalog.connection_protocol`, with the features, Connection_Fields and Protocol_Settings in the design.
    - `catalog.check_gateway_ways()` as a copy of its latest form with the `tapo` template rules in the design and nothing else: a `state:*` feature maps a read, a `set:*` feature maps a physical action with an `action` and a `tapo` template, each `{name}` names a setting and each setting appears, `answer` is a key of `fields` mapped to a read capability, and two models may not give one capability name different templates.
    - The models `tapo-l530e` and `tapo-p105` with the capability definitions, Action_Entries, Verbs, triggers (power on and off) and `tapo-local` way in the design, using the names and ranges task 1.1 recorded. Anything not yet verified is listed as unverified. The P105's `tapo.action.switch` is marked `sensitive` (it starts Off); the bulb's four controls are not (they start On). The bulb's set-colour template names `color_temp` 0 (the bulb takes a colour only when no white temperature is set), so the Gateway adds no field of its own.
    - No table, column, grant or row-level security policy is added, changed or dropped.
    - _Requirements: 1.1, 1.2, 2.1 to 2.7, 2.10, 6.1 to 6.4, 6.6_
  - [x] 2.2 Update `packages/postgres/MIGRATIONS.md` in the same commit with one entry in the style of the others, and update `packages/postgres/src/migrations.test.ts` only where it asserts the list, listing each change in the pull request.
  - [x]* 2.3 Write the property test
    - **Property 1: A template whose placeholders are exactly its settings, with an `answer` among its fields, is accepted; a template with a placeholder that is not a setting, a setting left out, or an `answer` that is not a field is refused**
    - **Validates: Requirements 2.3**
  - [x] 2.4 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set, in new files only:
    - The registry check accepts the two Tapo models and refuses each bad entry: a read mapped to a `set:` feature, a control mapped to a `state:` feature, a control with no template, a placeholder that is not a setting, a setting not in the template, an `answer` that is not a field, and two models giving one capability name different templates.
    - Both models' definitions pass the Action_Entry check and the Verb check, and the Tuya and camera models are unchanged.
    - `app.list_gateway_devices` returns each control's `tapo` template and `action` entry for a Tapo device.
    - A proposal for a Tapo control with a setting outside its limits is refused with a sentence, and one inside it is stored as `{"action": <do>, <setting>: <value>}`.
    - A new L530E's four controls start On and a new P105's switch starts Off, and a proposal for the plug's switch is refused until the owner turns it On.
    - A proposal and Try it for a control switched Off are refused, and approval of one switched On follows the existing rules.
    - A Gateway claims and finishes an action for an assigned Tapo device and is refused for an unassigned device, another World's, a reassigned one, and a removed one.
    - The migration applies to a fresh database, and its Down section restores the earlier state in a rolled-back transaction.
    - Existing tenant-isolation, transaction-runner, controller, Gateway-scope and Tuya tests pass unchanged.
    - _Requirements: 2.3, 2.4, 5.1, 5.2, 5.11, 5.12, 7.1, 7.4, 7.6_
  - [x] 2.5 Run the checks. Run the migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Name in the report the test files that prove 2.4.
  - Proved by: the property test in `packages/postgres/src/tapo-local.property.test.ts`, the integration tests in `packages/postgres/src/tapo-local.integration.test.ts`, and `packages/postgres/src/migrations.test.ts`.

- [x] 3. The API
  - [x] 3.1 In `apps/api/src/gateways.ts`: make `mergeDevice` match `state:*` and `set:*` (only if task 1.4 found the prefixes named in code), accept a `set:` capability in `checks` without making it Available, and let `observe` pass `fact.answersAction` through unchanged.
    - _Requirements: 4.1 to 4.3, 5.8, 7.4_
  - [x] 3.2 In `apps/api/src/gateway-version.ts` and the Gateway device card data, report all three protocols and their versions, and let a Gateway that does not speak `tapo-local` show the "needs updating" state for a Tapo device with the update command.
    - _Requirements: 7.2, 7.3_
  - [x] 3.3 Write the tests, in new files (`apps/api/src/tapo-gateway.test.ts` and `apps/api/src/tapo-gateway.integration.test.ts`):
    - A Gateway device list for a Tapo device carries the three Connection_Fields with the password marked secret and no value for any.
    - A claim and a result for an assigned Tapo device work, and are refused for a device not assigned, a bad token and a bad id.
    - A control's check stores its text and does not make it Available; a failing control check marks it Unavailable.
    - An Observation with `fact.answersAction` for an action of that device is linked, and wakes the proposing Mate once; for another device's action it is an ordinary reading.
    - A Gateway that does not speak `tapo-local` is shown the update note, and runs nothing for the device.
    - The camera and Tuya paths and tests pass unchanged.
    - _Requirements: 1.4, 4.3, 5.1, 5.8, 7.1 to 7.4_
  - [x] 3.4 Run the checks. Name in the report the test files that prove 3.3.
  - Proved by: `apps/api/src/tapo-gateway.test.ts` and `apps/api/src/tapo-gateway.integration.test.ts`.

- [x] 4. The Gateway program
  - [x] 4.1 In `packages/gateway/animates_gateway.py`, add `TapoLocalDriver` with the contract in the design, registered in `DRIVERS` as `("tapo-local", 1)`:
    - One `asyncio` loop in the driver's thread, with a time limit on every call, and a `connect(address, email, password)` seam the tests replace.
    - A lazy import of the library from `~/.animates-gateway/lib`, so a Gateway with no Tapo device needs nothing.
    - A lock and a minimum gap per device, so a read, a check and a command never overlap.
    - Reading on `readSeconds`, with change detection, the routine interval, the first read sending every field, nothing for a field the device did not report, and a growing wait up to 15 minutes when the device does not answer.
    - Checks for reads and controls, with the reasons `login` and `unreachable`, and a missing library reported once an hour with the install line (reason `unreachable`).
    - A check of `sys.version_info` before the import: on Python older than 3.11 the library is never imported and each Tapo device reports one failed check, reason `unreachable`, saying Python 3.11 or later is needed and how to install it.
    - `run_action(command, action_id)`: refuse any command that is not exactly a registry-mapped control's action and settings, check the limits again, send exactly the template's fields, wait `settleSeconds`, read once, compare with a tolerance of 1 for numbers, send the one answer Observation with `answersAction`, and return `{sent, outcome, response}` (successful, inconclusive, or not sent) as the design says.
    - _Requirements: 1.6, 1.9, 3.1 to 3.4, 3.7 to 3.9, 4.1, 4.2, 4.4, 4.5, 4.7, 4.8, 5.3 to 5.8, 5.10, 5.12_
  - [x] 4.2 Change `_claim_one` to pass the action's id to `run_action`, give `TuyaCloudDriver.run_action` and the camera driver an ignored second argument, and give `make_reporter` an optional `answers_action` that goes into `fact.answersAction`. The camera and Tuya paths send exactly what they sent before.
    - _Requirements: 5.8, 7.1_
  - [x] 4.3 Login, redaction and tools:
    - `cmd_login` asks for the three Tapo fields, hides the password, and offers to reuse another Tapo device's account (a function beside `tuya_project_to_reuse`).
    - `add_to_secrets` treats every `tapo-local` value that is not a choice from a list as private, so the email, password and address are scrubbed.
    - `tools` lists the Tapo library as missing only when a Tapo device is assigned, and its offer installs the pinned version into `~/.animates-gateway/lib`.
    - Raise the program's version and update `packages/gateway/program-version.txt` by the repository's own rule, in the same commit.
    - _Requirements: 1.2 to 1.5, 7.2, 7.3, 7.5_
  - [x]* 4.4 Write the property tests
    - **Property 1: Only registry-mapped fields are ever sent**: over generated commands and settings against a fake device, the fake receives only template fields, with settings inside the entry's limits, and a command outside them sends nothing.
    - **Validates: Requirements 1.9, 5.3, 5.12**
    - **Property 2: A success is never claimed from the device's acceptance**: a fake that accepts and changes nothing, one that changes, and one that stops answering give inconclusive, successful and inconclusive.
    - **Validates: Requirements 5.5, 5.6**
  - [x] 4.5 Write the Gateway tests in `packages/gateway/test_animates_gateway.py` (new test classes; none of the existing tests change):
    - Reading: first read sends all fields, an unchanged value is not repeated before the routine interval, a changed one is, a field the device did not report is not sent, and a state changed by hand is reported on the next read.
    - A device that does not answer: no Observation, a failed check with `unreachable`, and a growing wait with its limit.
    - A refused login gives `login` and the Third_Party_Compatibility words; a missing library gives the install line once an hour with the reason `unreachable` and changes no capability's status; on a faked Python 3.9 the library is never imported, each Tapo device gets one failed check with the Python message and reason `unreachable`, the camera and Tuya drivers still run, and the Gateway still starts; a Gateway with no Tapo device never imports the library.
    - Checks: a plug entered under the bulb's model fails each missing field with "this device does not report that".
    - Actions: the switch, brightness, white temperature and colour on a fake bulb, each succeeding with a fresh reading and the answer Observation naming the action; a command the registry does not map, a setting out of range, and a template field outside the control are refused; a device that refuses gives `not_sent`.
    - A restart after a claim reports `uncertain` and never sends the command again, run for the Tapo driver on the same path as Tuya.
    - Nothing the Gateway sends or logs contains the email, password or address (Property 4), and a Tuya login is still scrubbed.
    - Login: the three fields are asked, the password hidden, and another device's account offered for reuse; the camera and Tuya logins ask what they asked.
    - Two devices are called side by side and one device never twice at once.
    - The camera and Tuya tests pass unchanged.
    - _Requirements: 1.2 to 1.6, 3.1 to 3.9, 4.1 to 4.8, 5.3 to 5.10, 7.1, 7.5_
  - [x] 4.6 Run the checks, including `npm run test:gateway`. Name in the report the test classes that prove 4.5.
  - Proved by: the classes added to `packages/gateway/test_animates_gateway.py`.

- [x] 5. Mission Control (5.3 replaced, see its note)
  - [x] 5.1 In `apps/mission-control/src/MakerPages.tsx` and `Gateways.tsx`: the Tapo steps on a Tapo device's card (add it in the Tapo app, turn on Third_Party_Compatibility, reserve its address, turn off automatic updates, with the reason); the "does not answer" note, shown only for a device with a passing check on record; and the "Gateway needs updating" note for a Gateway without `tapo-local`.
    - _Requirements: 1.8, 4.6, 7.2_
  - [x] 5.2 Confirm, with a component test, that Try it draws a Tapo control's settings from its entry (a number field with its limits, and a choice for power), and change it only if it does not.
    - _Requirements: 5.2_
  - [x] 5.3 **Replaced by The registry fills itself (Devices and bodies epic), which removes the Add a device model form.** It was removed from `main` in commit 9553559 ("Registry: remove the form to type in a device model"), so Requirement 2.8 has nothing to attach to; the requirements' "Replaced requirements" table records it. Original task text: In the Add a device model form, offer `tapo-local`, let the contributor map State_Fields to read capabilities, and write a control's settings, its Set_Template (`fields` and `answer`) and mark it sensitive, with no code. Update the registry page's use of `docs/` text only if a page lists protocols.
    - _Requirements: 2.8, 2.9_
  - [x] 5.4 Write the tests in new files (`apps/mission-control/src/tapo-card.test.tsx`): the steps and the note show only when they should; Try it for the bulb's brightness and the plug's switch; a World owner can choose the Gateway for a Tapo device.
    - _Requirements: 1.8, 2.8, 2.9, 4.6, 5.2_
  - [x] 5.5 Run the checks. Name in the report the test files that prove 5.4.
  - Proved by: `apps/mission-control/src/tapo-card.test.tsx`.

- [x] 6. Needs the owner: the live check on the owner's own devices and network
  - [x] 6.1 **Needs the owner.** On the Gateway computer that reaches the Tapo devices, find out its `python3 --version`. Only if it is older than 3.11, install Python 3.11 or later by the steps task 1.1 recorded, and point the Gateway's service at it. Until then every Tapo device's card says Python 3.11 or later is needed. (Done 21 November on the Study Mac: Python 3.14, so nothing to install.)
  - [x] 6.2 **Needs the owner.** On the Gateway computer that reaches the Tapo devices: run `animates_gateway.py tools --offer` to install the pinned library, then `update` to bring the new Gateway program. Run `python3 animates_gateway.py status` and confirm it lists `tapo-local`. (Done 21 November on the Study Mac: gateway 0.3.1; `pip install --target` of python-kasa 0.12.0 worked on Homebrew Python.)
  - [x] 6.3 **Needs the owner.** In the Tapo app: add the L530E and the P105, turn on Third_Party_Compatibility where the app asks, reserve each device's address in the router, and turn off automatic firmware updates. In Animates: add each device from the registry, choose the Gateway, and run `login` on the Gateway computer. (P105 "Sparky" done 21 November: Third-Party Compatibility had to be turned on, or the plug used TPAP, which python-kasa cannot speak. L530E "Lumi" added 23 November on the Yamanakako iMac; Third-Party Compatibility was already on and had to be turned off and on. The bulb's address is reserved in the cottage router (the bulb has no static IP setting of its own) and its automatic updates are off.)
  - [x] 6.4 **Needs the owner.** Wait for the gateway's next check (the gateway checks on its own schedule; there is no Check now button). Record in `docs/devices/tapo-local.md` which State_Fields each device reported, the library version and the devices' firmware, and correct the registry entries where they differ in a new migration if needed (Requirement 8.2). (Both recorded in `docs/devices/tapo-local.md`. The L530E reports all five mapped fields and the registry's 2500 to 6500 K range, so no registry change is needed.)
  - [x] 6.5 **Needs the owner.** On the bulb, one approved switch, brightness, white temperature and colour change, each seen on the bulb and shown by a fresh reading. Turn the plug's switch On first (it starts Off). On the plug, one approved switch, seen on what is plugged in or by the click. Use Try it, then once through a Mate's proposal. (P105 done 21 November: switch On, then an approved on and an approved off, each "The device's fresh reading shows the change". Bulb by Try it done 23 November: switch, brightness, white temperature and colour, each shown by a fresh reading. Through a Mate 23 November: asked in the Channel for pink, Lumi set hue 320, saturation 100, and a fresh reading showed hue 320.)
  - [x] 6.6 **Needs the owner.** Change the bulb with the Tapo app and confirm it appears as a Reading and a Mate hears of it. (P105: switching it in the Tapo app reached the World as a Reading and the Channel. Bulb done 23 November: a colour change arrived as a Reading, and off and on reached the Channel once each state lasted longer than the 60-second read interval.)
  - [x] 6.7 **Needs the owner.** Confirm no part of the Tapo login or a device address appears in the Gateway's log, the Device_Card or any request to Animates. (**Failed** on 21 November: python-kasa's own log messages ("Query failed after successful authentication: Host is <address> …") reach `gateway.log` unredacted, with the plug's address. Card and requests not yet checked. 23 November, after the fix: the iMac's `gateway.log` holds no email address and no network address after the bulb's tests. The owner checked Lumi's device card: no login detail or address. The driver sends only mapped fields to Animates.)
  - [x] 6.8 **Needs the owner.** Unplug the bulb, read what the card says, and plug it back in to confirm it recovers. (Done 21 November with the P105: unplugged, its card said the device does not answer; plugged back in, it recovered by itself. The bulb is not yet added.)
  - [x] 6.9 **Needs the owner.** Record the results in `docs/devices/tapo-local.md`, and change the story's line in `docs/epics/devices-and-bodies.md` to done with what the live check showed, once it is true.
  - _Requirements: 8.1 to 8.6_

- [x] 7. Follow-ups from the live check (21 November 2026)
  - [x] 7.1 Route python-kasa's own logging through `redact()`, or silence it, so no device address or login reaches `gateway.log` (Requirement 1.4).
  - [x] 7.2 When python-kasa raises `UnsupportedDeviceError` naming TPAP, report a failed check that says to turn on Third-Party Compatibility in the Tapo app, not "did not answer". Mark it `unreachable`, so no status changes.
  - _Requirements: 1.4, 1.7, 4.6_
