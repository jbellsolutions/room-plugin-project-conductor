# Changelog

## Unreleased

- Add the Project Owner agent skill (`skills/project-owner`): a persistent owner built on Cloudroom Loops. It runs one intake interview, writes a charter in `.cloudroom/owner/OWNER.md`, creates a Cloud or Local Owner pulse loop with a zero-cost gate script (`scripts/owner-gate.sh`) and self-pacing via `room-cli loop report --next`, offers an optional webhook Owner inbox, escalates to the Director, and ships with verification.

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
