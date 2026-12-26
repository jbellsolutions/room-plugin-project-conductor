# Changelog

## 0.3.1

- **Owner skills travel with the repo.** Cloud threads and Cloud loop runs load skills only from the repo, so the plugin now copies `project-owner`, `project-orchestrator` and `project-conductor` from its bundled `skills/` into `.claude/skills/` (Claude Code) and `.agents/skills/` (Codex), and commits only those paths as "Sync project-owner skills so Cloud threads and loops load them". It runs on `owner create` / `project_conductor_owner_setup`, `project_conductor_owner_context` (commits only when something changed), `project-conductor init`, and before any Cloud loop. Same rules as step 0 of the skill: a hand-edited copy (last commit not a Sync commit, or uncommitted edits) is kept, other staged changes are left alone, and projects without git get the folders without a commit plus a one-time "Cloud needs a GitHub repo" notice.
- **Cloud loops only when the repo has the skills.** Before creating a Cloud loop, the plugin pushes the Sync commit as a fast-forward to the branch Cloud runs clone. It never force-pushes and never pushes other unpushed work. If it can't push (no git, no upstream, wrong branch, diverged, protected, or other unpushed commits), the loop is created Local instead, and the reason shows on the loop in the Owners panel and in the tool result.

## 0.3.0

- **Project Owner**: one persistent, Slack-reachable owner per project, folded in from the Bots plugin, which is now retired.
  - Identity (`owner.json`) and memory (`MEMORY.md`, with Undo) live in `.cloudroom/owner/` and are git-tracked.
  - Each Owner gets a Home chat in an **Owners** sidebar section, with its Needs you count in the title.
  - Needs you cards take one-tap replies that route back to the asking chat. Also: Items (Needs you / Waiting / In progress / Planned / Closed) and look-around Suggestions (Do it / Dismiss).
  - Every schedule is a real Cloudroom Loop named `Owner · @handle · <name>`: pulse, webhook inbox, look around, memory upkeep, and eight routine presets. The plugin keeps no cron of its own.
  - Cloud by default for report-style routines when the project has a GitHub remote (`--secrets none --no-allow-mac`); Local for jobs that need the Owner's tools. Cloud run reports (`needs-you`) become Needs you cards.
  - Slack Socket Mode with **Who can ask**: @handle mentions and DMs reach the Owner, replies post as the Owner, and Needs you can be answered in Slack.
  - New **Owners** panel (identity, On track / At risk / Behind, deadline countdown, Needs you, Work, Suggestions, Loops, Memory, Slack) and a **Project Owner** side panel.
  - Agent tools `project_conductor_owner_*` and CLI `room-cli project-conductor owner …`, including `owner import-bots` to migrate Bots data.
- `project_conductor_spawn` takes `worktree: true` to run a child in its own managed worktree.
- The project-owner skill uses the Owner tools when the plugin is present and still works without it.

## Unreleased (folded into 0.3.0)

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
