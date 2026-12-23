# User guide

## 1. Install

From the Cloudroom Plugins page, or from GitHub/local path:

```sh
room-cli plugin install git:https://github.com/jbellsolutions/room-plugin-project-conductor.git@^0.2.0 --yes
# or during development:
room-cli plugin install . --yes
room-cli plugin reload project-conductor
```

Requirements: Cloudroom with plugin SDK `>=0.6.64`. Google Docs/Sheets also need the Composio CLI:

```sh
composio link googledocs
composio link googlesheets
```

## 2. Initialize a project

```sh
cd "/path/to/project"
room-cli project-conductor init
```

This creates missing files in `.cloudroom/`:

```text
.cloudroom/
  project.md
  settings.json
  settings.local.json
  connections.json
  rules/code-style.md
  rules/testing.md
  rules/verification.md
  rules/autonomy.md
  agents/builder.md
  agents/researcher.md
  agents/reviewer.md
  agents/verifier.md
  commands/brief.md
  commands/fix.md
  commands/review.md
  skills/verification/SKILL.md
  hooks/README.md
  artifacts/.keep
```

Existing files are kept. Edit `project.md` first — put the goal, constraints, commands, links, and definition of done there.

## 3. Link Google Docs and Sheets

Create files in Google, or let the CLI create a Doc:

```sh
room-cli project-conductor doc create --title "My Project — Brief & Decision Log"
room-cli project-conductor link --doc <doc-id-or-url> --sheet <spreadsheet-id-or-url> --tab Sheet1
```

Alternatively put `doc:` and `sheet:` lines in `.cloudroom/project.md`.

The Sheet board uses six columns: `task id | title | owner thread | status | output | updated at`. The plugin writes the header if the sheet is empty.

## 4. Customize the structure

### Rules

Add focused markdown files in `.cloudroom/rules/`. Every planner, worker, and synthesizer sees them.

### Specialist agents

Add files in `.cloudroom/agents/` with frontmatter:

```md
---
name: security-reviewer
description: Reviews code for security issues and evidence.
---
Inspect changes for concrete security risks. Report file, line, severity, and fix.
```

The planner can assign an agent by name; the worker prompt includes that agent's instructions.

### Commands

Add `.cloudroom/commands/<name>.md`:

```md
Review the current changes with focus: $ARGUMENTS
```

Render or run it:

```sh
room-cli project-conductor command --name review --args "auth flow"
room-cli project-conductor command --name review --args "auth flow" --run
```

### Skills

Add `.cloudroom/skills/<name>/SKILL.md` with frontmatter `name` and `description`. Skills are included in conductor context and auto-applied in prompts.

### Hooks

Add executable bash scripts named after events, e.g. `.cloudroom/hooks/run.completed.sh`:

```sh
#!/usr/bin/env bash
echo "Run done: $CONDUCTOR_EVENT $CONDUCTOR_PROJECT_ID"
```

Events: `run.started`, `task.completed`, `task.failed`, `run.stalled`, `run.completed`, `run.failed`.

## 5. Run work

From the Project Conductor panel: paste a brief and click **Run**. From a thread composer, use the **Conductor** action. From the CLI:

```sh
room-cli project-conductor run "Audit the API, fix the top 3 issues, and verify with tests." --wait
```

A hidden planner creates tasks. Visible tasks open as child chats; hidden tasks run as subagents. Progress, task rows, and the summary are shown in the panel and synced to Docs/Sheets.

## 6. Work with apps

- **Docs**: `room-cli project-conductor doc read`, `doc append "..."`, `doc create --title "..."`
- **Sheets**: `room-cli project-conductor sheet read --range "Sheet1!A1:F20"`, `sheet append '[[...]]'`
- **Artifacts**: `room-cli project-conductor artifact write --name reports/audit.md "..."`, `artifact list`, `artifact read reports/audit.md`

Agents use the corresponding `project_conductor_*` tools.

## 7. Recurring work and loops

Ask for recurring/monitoring work in a brief, or add it directly:

```sh
room-cli project-conductor loop create --name "Daily security check" --every 1d --prompt "Review open tasks and report blockers."
```

Planner-requested loops are created automatically after a run when `autoLoops` is true. Loop creation checks existing loops by name so repeated requests reuse the same loop.

## 8. Director escalation

When enabled, failed tasks/runs and stalled active tasks message the Director thread. Disable in `.cloudroom/settings.json`:

```json
{ "directorEscalation": false }
```

Manual test:

```sh
room-cli project-conductor escalate "Task is blocked on missing credentials."
```

## 9. Troubleshooting

- **Google errors**: confirm `composio link googledocs` and `composio link googlesheets` succeeded and `composio execute` works.
- **No structure in prompts**: run `room-cli project-conductor init` in the project workspace and reload the plugin.
- **Loops fail to create**: ensure provider/model is remembered on the project conductor thread or project default execution options are set.
- **Run stuck after reload**: the supervisor relaunches incomplete runs; check `room-cli plugin logs project-conductor`.
- **Duplicate Sheet rows**: sync is serialized per project; existing historical duplicates are left as-is.
