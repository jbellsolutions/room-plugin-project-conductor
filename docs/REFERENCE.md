# Reference

## Settings (`.cloudroom/settings.json`)

`settings.local.json` overrides these values.

| Key | Default | Meaning |
| --- | --- | --- |
| `maxConcurrency` | 3 | Max parallel child threads (1–10) |
| `maxTasks` | 6 | Max tasks per run (1–12) |
| `workerTimeoutMinutes` | 20 | Child timeout before task failure |
| `stallMinutes` | 10 | Stall escalation window for active tasks |
| `autoLoops` | true | Create planner-requested loops after a run |
| `directorEscalation` | true | Message Director on failures/stalls |
| `apps.docs` | true | Enable Docs tools/context |
| `apps.sheets` | true | Enable Sheets tools/context |
| `apps.artifacts` | true | Enable Artifacts tools/context |

Plugin-level settings (`room-cli plugin config project-conductor`): `composioBin`, `maxConcurrency`, `maxTasks`, `workerTimeoutMinutes`. Project `.cloudroom/settings.json` overrides caps.

## `project.md` directives

```text
doc: <doc id or URL>
sheet: <spreadsheet id or URL>
sheetTab: Sheet1
maxConcurrency: 3
maxTasks: 6
```

Any other markdown is treated as project context.

## CLI

| Command | Purpose |
| --- | --- |
| `status [--json]` | Brain, links, structure, apps, artifacts, recent runs |
| `init [--json]` | Scaffold missing `.cloudroom/` structure |
| `run "<brief>" [--wait] [--json]` | Plan, spawn, reconcile, sync |
| `spawn --title "..." --prompt "..." [--hidden]` | Spawn one child immediately |
| `context [--json]` | Brain, links, board rows |
| `link --doc ... --sheet ... --tab ...` | Link Google files |
| `doc read` / `doc append <text...>` / `doc create --title ...` | Google Docs app |
| `sheet read [--range ...]` / `sheet append <2D JSON>` | Google Sheets app |
| `command --name <name> [--args "..."] [--run]` | Render/run a saved command |
| `artifact list` / `artifact read <name>` / `artifact write --name <name> <content...>` | Artifacts app |
| `loop create --name ... --every ... --prompt ... [--json]` | Create/upsert a loop by name |
| `escalate <message...>` | Send an unblock request to Director |

Common options: `--project <id>` (defaults to current thread's project), `--json`.

## Agent tools

| Tool | Purpose |
| --- | --- |
| `project_conductor_context` | Full project context, structure, apps, artifacts, board |
| `project_conductor_run` | Run conductor on a brief |
| `project_conductor_spawn` | Spawn visible/hidden child |
| `project_conductor_status` | Recent runs/tasks |
| `project_conductor_command` | Render/run `.cloudroom/commands` template |
| `project_conductor_init` | Scaffold `.cloudroom/` |
| `project_conductor_doc_read` / `_append` / `_create` | Docs app |
| `project_conductor_sheet_read` / `_append` / `_update` | Sheets app |
| `project_conductor_artifact_write` / `_read` / `_list` | Artifacts app |
| `project_conductor_loop_create` | Create/upsert a loop |

## Hook environment

Scripts in `.cloudroom/hooks/<event>.sh` receive:

- `CONDUCTOR_EVENT`
- `CONDUCTOR_PROJECT_ID`
- `CONDUCTOR_PAYLOAD_JSON`

Events: `run.started`, `task.completed`, `task.failed`, `run.stalled`, `run.completed`, `run.failed`.

## Workspace layout

```text
project/
  .cloudroom/
    project.md
    settings.json
    settings.local.json
    connections.json
    rules/*.md
    agents/*.md
    skills/*/SKILL.md
    commands/*.md
    hooks/*.sh
    artifacts/*
```
