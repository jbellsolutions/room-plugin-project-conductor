# Project Conductor

A Cloudroom plugin that gives every project a Claude Code-style project structure and an autonomous conductor: project brain, rules, specialist agents, commands, skills, hooks, auto-spawned chats/subagents, built-in Docs/Sheets/Artifacts apps, automatic loops, and Director escalation.

![Project Conductor architecture](docs/architecture.png)

## What it does

- **Per-project structure** under `.cloudroom/`: `project.md`, `settings.json`, `settings.local.json`, `connections.json`, `rules/`, `agents/`, `skills/`, `commands/`, `hooks/`, and `artifacts/`.
- **Autonomous orchestration**: a hidden planner splits a brief into tasks, assigns specialist agents, and spawns visible child chats and hidden subagents under a concurrency cap.
- **Built-in apps**:
  - **Docs** — Google Docs living spec and decision log
  - **Sheets** — Google Sheets task board, serialized to avoid duplicate rows
  - **Artifacts** — durable deliverables under `.cloudroom/artifacts/`
- **Automatic loops** — recurring work from the planner becomes Cloudroom Loops; loop creation is name-idempotent.
- **Director escalation** — failed tasks, failed runs, and stalled active tasks message the Director so work gets unblocked.
- **Lifecycle hooks** — optional bash scripts for run/task events.
- **Portable** — no hardcoded project paths; works on any Cloudroom project and installs from local path, Git, or the Cloudroom Plugins page.

## Claude Code mapping

| Claude Code | Project Conductor |
| --- | --- |
| `CLAUDE.md` + `CLAUDE.local.md` | `.cloudroom/project.md` + `.cloudroom/settings.local.json` |
| `.mcp.json` | `.cloudroom/connections.json` |
| `settings.json` | `.cloudroom/settings.json` |
| `rules/` | `.cloudroom/rules/*.md` |
| `commands/` | `.cloudroom/commands/*.md` |
| `skills/` | `.cloudroom/skills/*/SKILL.md` |
| `agents/` | `.cloudroom/agents/*.md` |
| `hooks/` | `.cloudroom/hooks/<event>.sh` |
| Docs / Sheets / Artifacts | Built-in Docs, Sheets, and Artifacts apps |
| Slash command orchestration | `project_conductor_run`, `project_conductor_spawn`, `project_conductor_command` |

## Quick start

Use Cloudroom 217 or later with plugin SDK 0.6.64 or later. Google Docs and Sheets use the optional Composio CLI and authorized Google connections. A project needs a writable source for scaffolding and artifacts, and a configured model for runs.

```sh
# Install from the Cloudroom Plugins page, or:
room-cli plugin install git:https://github.com/jbellsolutions/room-plugin-project-conductor.git@v0.2.1

# Optional: connect Google for Docs and Sheets
composio link googledocs
composio link googlesheets

# Scaffold .cloudroom/ in the current project
room-cli project-conductor init

# Optional: link existing Google files
room-cli project-conductor link --doc <doc-id-or-url> --sheet <spreadsheet-id-or-url> --tab Sheet1

# Run a brief
room-cli project-conductor run "Ship the new onboarding flow: research, implement, and verify it." --wait
```

Or open the **Project Conductor** panel in Cloudroom, paste a brief, and click **Run**. The composer also has a **Conductor** action.

## Give an agent the orchestrator skill

Download the skill archive from the [GitHub Release](https://github.com/jbellsolutions/room-plugin-project-conductor/releases/latest) or copy [`skills/project-orchestrator`](skills/project-orchestrator/SKILL.md) from the tagged repository. Put the whole folder in the intended agent's skills directory or supply `SKILL.md` as its role instructions. In Codex, a repository-scoped install goes under `.agents/skills/`. Start a new session and assign the agent an orchestration brief.

The skill covers scoping, ownership, dependencies, delegation, progress tracking, and acceptance. It uses Project Conductor when the plugin tools are available and can coordinate work independently. The included [Project Conductor skill](skills/project-conductor/SKILL.md) is the plugin-specific tool and CLI reference.

### Project Owner skill

[`skills/project-owner`](skills/project-owner/SKILL.md) turns an agent into a persistent project owner built on Cloudroom Loops. It interviews you once and writes a charter (`.cloudroom/owner/OWNER.md`). Then it creates an **Owner pulse** loop (Cloud or Local) that wakes itself on a schedule, skips runs at zero model cost via a gate script when nothing changed, paces itself with `room-cli loop report --next`, unsticks stalled runs, escalates to the Director, and keeps pushing to a shipped, verified result by the deadline. An optional webhook **Owner inbox** loop reacts to PRs, CI and tracker events. Install it the same way: copy the whole folder (it includes `scripts/owner-gate.sh`) into `~/.claude/skills/` (Claude Code), `~/.codex/skills/` (Codex), or a project's `.cloudroom/skills/`.

## Project structure

`room-cli project-conductor init` creates missing files without overwriting existing ones:

```text
.cloudroom/
  project.md          # durable brain: brief, stack, links, caps
  settings.json       # caps, apps, loops, director escalation
  settings.local.json # personal overrides merged over settings.json
  connections.json    # apps + MCP connection metadata
  rules/*.md          # standards injected into every planner/worker/synth prompt
  agents/*.md         # specialist subagent roles (frontmatter: name, description)
  skills/*/SKILL.md   # auto-applied instructions included in context
  commands/*.md       # reusable prompt templates using $ARGUMENTS
  hooks/*.sh          # lifecycle scripts
  artifacts/          # built-in Artifacts app
```

## Built-in apps

| App | Tools | Storage |
| --- | --- | --- |
| Docs | `project_conductor_doc_read`, `_append`, `_create` | Google Docs via Composio |
| Sheets | `project_conductor_sheet_read`, `_append`, `_update` | Google Sheets via Composio |
| Artifacts | `project_conductor_artifact_write`, `_read`, `_list` | `.cloudroom/artifacts/` in the project workspace |

## Orchestration

1. A brief starts a conductor run under the project's conductor thread.
2. A hidden planner reads `.cloudroom/settings.json`, `project.md`, `rules/`, `agents/`, `skills/`, `commands/`, and the current Sheet board.
3. Tasks run as visible child chats or hidden subagents under `maxConcurrency`; repeated spawns use idempotent request IDs.
4. Each task updates its Sheet row and appends its result to the Doc. The supervisor restarts incomplete runs after plugin reload.
5. A hidden synthesizer writes the final summary to the run and the Doc.
6. Planner-requested loops are created through `room-cli loop create`.
7. Failed tasks/runs and stalled active tasks escalate to the Director when enabled.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design and [docs/USER_GUIDE.md](docs/USER_GUIDE.md) for setup and examples.

## CLI and tools

Quick examples:

```sh
room-cli project-conductor status --json
room-cli project-conductor context --json
room-cli project-conductor command --name review --args "auth changes"
room-cli project-conductor artifact list
room-cli project-conductor artifact write --name reports/audit.md "Findings…"
room-cli project-conductor loop create --name "Daily check" --every 1d --prompt "Review open tasks."
room-cli project-conductor escalate "Task is blocked on missing credentials."
```

Full command, tool, and settings reference: [docs/REFERENCE.md](docs/REFERENCE.md).

## Configuration

Per-project defaults live in `.cloudroom/settings.json` (overridden by `.cloudroom/settings.local.json`):

```json
{
  "maxConcurrency": 3,
  "maxTasks": 6,
  "workerTimeoutMinutes": 20,
  "stallMinutes": 10,
  "autoLoops": true,
  "directorEscalation": true,
  "apps": { "docs": true, "sheets": true, "artifacts": true }
}
```

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build
room-cli plugin reload project-conductor
```

- [Release and verification guide](docs/RELEASING.md)
- [Architecture](docs/ARCHITECTURE.md)
- [User guide](docs/USER_GUIDE.md)
- [Reference](docs/REFERENCE.md)
- [Changelog](CHANGELOG.md)
- [Plugin overview](PLUGIN_OVERVIEW.md)

## License

MIT © 2026 Justin Bell
