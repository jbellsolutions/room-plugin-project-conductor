---
name: project-conductor
description: Run and coordinate this project with Project Conductor. Use when a request has parallel workstreams, when you should auto-spawn visible child chats or hidden subagents, when you need project rules/agents/commands, or when you need the project's shared Google Doc, Google Sheet, or artifacts.
---

# Project Conductor

Each project gets a Claude Code-style structure under `.cloudroom/`:

- `project.md` — durable project brain (brief, stack, links, caps)
- `settings.json` + `settings.local.json` — conductor caps, apps, loop/director behavior
- `connections.json` — apps and MCP connection metadata
- `rules/*.md` — standards injected into planner, worker, and synthesizer prompts
- `agents/*.md` — specialist subagent roles the planner assigns by name
- `skills/*/SKILL.md` — auto-applied instructions included in context
- `commands/*.md` — reusable prompt templates (`$ARGUMENTS`)
- `hooks/*.sh` — optional lifecycle hooks (`run.started`, `task.completed`, `task.failed`, `run.stalled`, `run.completed`, `run.failed`)
- `artifacts/` — the Artifacts app: deliverable files written by workers

Project Conductor splits a brief into tasks, assigns specialist agents, spawns visible child chats and hidden subagents with a concurrency cap, tracks them in the Google Sheet, writes durable results to the Google Doc, saves deliverables in `.cloudroom/artifacts`, creates loops for recurring work, and escalates stalled or failed work to the Director.

## Built-in apps

- **Docs** (`project_conductor_doc_read`, `_append`, `_create`) — Composio Google Docs
- **Sheets** (`project_conductor_sheet_read`, `_append`, `_update`) — Composio Google Sheets
- **Artifacts** (`project_conductor_artifact_write`, `_read`, `_list`) — workspace files under `.cloudroom/artifacts`

## Agent tools

- `project_conductor_context` — brain, links, structure, apps, artifacts, recent runs, board rows
- `project_conductor_run({ brief, wait? })` — plan + auto-spawn + reconcile
- `project_conductor_spawn({ title, prompt, visibility })` — one visible chat or hidden subagent
- `project_conductor_status({ runId? })` — recent runs and tasks
- `project_conductor_command({ name, args?, run? })` — render a saved `.cloudroom/commands` template
- `project_conductor_init` — scaffold missing `.cloudroom` structure without overwriting
- `project_conductor_doc_read`, `_append`, `_create`
- `project_conductor_sheet_read`, `_append`, `_update`
- `project_conductor_artifact_write`, `_read`, `_list`
- `project_conductor_loop_create({ name, every, prompt })` — create a Cloudroom loop from this thread's provider/model

## CLI

- `room-cli project-conductor status [--project <id>] [--json]`
- `room-cli project-conductor init [--project <id>]`
- `room-cli project-conductor run "<brief>" [--wait] [--json]`
- `room-cli project-conductor spawn --title "…" --prompt "…" [--hidden]`
- `room-cli project-conductor context [--json]`
- `room-cli project-conductor link [--doc ID|URL] [--sheet ID|URL] [--tab Sheet1]`
- `room-cli project-conductor doc read | append <text...> | create --title "…"`
- `room-cli project-conductor sheet read [--range A1:F20] | append '<2D JSON rows>'`
- `room-cli project-conductor command --name <name> [--args "…"] [--run]`
- `room-cli project-conductor artifact list | read <name> | write --name <name> "<content>"`
- `room-cli project-conductor loop create --name "…" --every 1d --prompt "…"`
- `room-cli project-conductor escalate "<message>"` — send an unblock request to the Director

## Rules

- Keep `.cloudroom/project.md` short; put detailed standards in rules, roles in agents, reusable flows in commands.
- Use visible children for workstreams a person should watch; hidden children for narrow lookups and verification.
- Let the conductor record task rows and summaries. Use app tools for shared deliverables.
- Google access goes through Composio (`composio execute GOOGLEDOCS_*` / `GOOGLESHEETS_*`). First-time setup needs `composio link googledocs` and `composio link googlesheets`.
- Stalled or failed tasks escalate to the Director automatically when `directorEscalation` is enabled in `.cloudroom/settings.json`.
