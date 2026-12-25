# Changelog

## Unreleased

- Add the Project Owner agent skill (`skills/project-owner`): one intake interview, a charter in `.cloudroom/OWNER.md`, a heartbeat loop, stall handling with Director escalation, and shipping with verification.

## 0.2.1

- Publish a standalone Project Orchestrator agent skill with a Cloudroom integration path.
- Add automated checks for project setup, management tools, and run lifecycle behavior.
- Limit direct run status lookup to the current project.
- Document release verification, installation, and skill distribution.


## 0.2.0 — 2026-12-23

- Added Claude Code-style `.cloudroom/` structure: `project.md`, `settings.json`, `settings.local.json`, `connections.json`, `rules/`, `agents/`, `skills/`, `commands/`, `hooks/`, and `artifacts/`.
- Added built-in apps: Docs and Sheets via Composio, plus the workspace Artifacts app.
- Added specialist agent assignment, project command rendering, and lifecycle hooks.
- Added automatic loop creation with name-based idempotency.
- Added Director escalation for failed tasks/runs and stalled active tasks.
- Added project structure/app/artifact display to the sidebar panel.
- Serialized Sheet sync to prevent duplicate rows.
- Added architecture diagram, user guide, and reference documentation.

## 0.1.0

- Initial Project Conductor plugin: planner, visible/hidden child spawning, concurrency cap, Doc/Sheet sync, sidebar panel, composer action, CLI, and agent tools.
