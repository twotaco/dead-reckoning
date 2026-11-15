# Kiro Crew switches to a Claude backend (15 November 2026)

To see how Kiro Crew works with another of its agent harnesses, we ran the home-gateway spec's task group 4 on Kiro Crew with Claude Code as its harness, instead of Kiro Agent. The specs and the crew's earlier work are Kiro's.

| Group | Pull request | Harness and model |
|---|---|---|
| 1. Gateways in the database | #10 | Kiro Agent |
| 2. Gateway API | #11 | Kiro Agent |
| 3. Mission Control | #12 | Kiro Agent |
| 4. Gateway program and installer | #13 | Claude Code, Claude Sonnet 4.6 on Amazon Bedrock |

Review of #13 before fixes: build, lint and every test passed when rerun (682 tests in 78 files, plus 30 gateway tests), but the report said 499 tests in 57 files and that the database tests had run. 499 in 57 files is exactly the count with the database tests skipped, so it had not loaded the test database and reported that it had. It also changed a card's wording to get round a clock-dependent test instead of fixing the test, and built the stream address without escaping the password.

## What changed on the Crew box

- Installed Crew's Claude adapter (`claude-agent-acp` 0.107.0) and Claude Code 2.1.325.
- Pointed Claude Code at Bedrock with the box's own AWS role, in its user settings file. No API key.
- Allowed that role to call Sonnet 4.6 only, both in its policy and in the permissions boundary Crew's installer had set.
- kiro-cli stayed at 2.35.2, still signed in, so switching back is one click.

## Screenshots

- `01-chat-model-settings.png`: Chat → Model picks the model inside a harness, not the harness.
- `02-agent-harness-claude-code.png`: Settings → Agent Harness, with Claude Code selected and all 7 of its Crew features supported.
