Give every Cloudroom project a persistent conductor and a Claude Code-style project structure.

Project Conductor turns a project workspace into a shared brain and an autonomous work engine. Every run reads the project's rules, specialist agents, skills, commands, and overlays, then splits a brief into tasks, spawns visible child chats and hidden subagents under a concurrency cap, reconciles their results, and records the outcome.

## Project structure

`room-cli project-conductor init` scaffolds `.cloudroom/` without overwriting existing files: `project.md` (the durable brief, stack, links, and caps), `settings.json` and `settings.local.json` (concurrency, timeouts, apps, loops, Director escalation), `connections.json`, `rules/` (standards injected into every worker), `agents/` (specialist roles the planner can assign), `skills/` (auto-applied instructions), `commands/` (reusable prompt templates), `hooks/` (lifecycle bash scripts), and `artifacts/` (deliverables). Everything is project-local, so the plugin moves cleanly between projects and machines.

## Built-in apps

- Docs: read, append, and create the project's linked Google Doc as a living spec and decision log.
- Sheets: read, append, and update the task board. Each task row is kept in sync on spawn and completion, with serialized writes to avoid duplicate rows.
- Artifacts: write, read, and list deliverable files under `.cloudroom/artifacts`.

Google access uses the Composio CLI; artifacts use the project workspace.

## Orchestration

A hidden planner turns a brief into tasks and assigns specialist agents. Tasks run as visible workstream chats or hidden subagents, with idempotent request IDs and a configurable concurrency pool. Each task updates the Sheet and appends to the Doc; a hidden synthesizer merges results into a final summary. A background supervisor restarts incomplete runs after reload and watches active tasks for stalls.

Planner-requested recurring work automatically becomes Cloudroom Loops, with name-based idempotency. Failed tasks and runs, plus stalled active tasks, message the Director thread when escalation is enabled.

## Surfaces

- Project Conductor sidebar panel with brain, Doc/Sheet links, structure and app status, artifacts, run history, child tasks, and a Run form.
- Composer action to send the current draft as a conductor run.
- `room-cli project-conductor` commands for status, init, run, spawn, links, Docs, Sheets, Artifacts, commands, loops, and escalation.
- Agent tools so threads can fan out work and use Docs, Sheets, and Artifacts directly.

## Setup

Install from the Cloudroom Plugins page or from GitHub. Connect Composio once with `composio link googledocs` and `composio link googlesheets` if you want Google sync. Run `room-cli project-conductor init` in a project, then start a run from the panel, composer, or `room-cli project-conductor run "<brief>" --wait`.
