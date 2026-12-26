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
- **Project Owner** (0.4.0) — one persistent, Slack-reachable owner per project: identity and memory in git, Needs you cards with one-tap replies, Items, Suggestions, and routines that are real Cloudroom Loops. See [Project Owner](#project-owner).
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

[`skills/project-owner`](skills/project-owner/SKILL.md) turns an agent into a persistent project owner built on Cloudroom Loops (v3). It interviews you once: it looks before asking, proposes a design, and asks only what changes the build. That interview also sets a judgment contract for when it may interrupt you. Then it runs an **Owner pulse** loop (Cloud or Local) through Spec → Build → Converge → Ship. A crew of roles (founder, designer, engineering manager, reviewer, QA, security, release) reviews the plan and every PR. Work is tracked in a story ledger (`.cloudroom/owner/stories.json`) where nothing passes without evidence. A gate script skips runs at zero model cost and refuses a "done" the ledger contradicts. Reversible calls become logged rulings instead of questions, with a second opinion from the Director when confidence is low. It keeps pushing to a shipped, verified result by the deadline. Install it by copying the whole folder (`scripts/` and `references/` included) into `~/.claude/skills/` (Claude Code), `~/.codex/skills/` (Codex), or a project's `.cloudroom/skills/`.

## Project Owner

Give a project one persistent teammate. Open **Owners** in the sidebar, name it, and say what it owns.

![Owners panel](docs/owner-panel.png)

- **Identity and memory live in the repo**: `.cloudroom/owner/owner.json` (name, @handle, purpose, emoji) and `.cloudroom/owner/MEMORY.md`, git-tracked. Edits there win. The panel keeps the last 30 memory versions for **Undo**.
- **Home chat**: each Owner gets a chat in the sidebar's **Owners** section. Its title carries the Needs you count, for example `🦊 Scout · 2 need you`. Its agent gets identity, memory and open items in its instructions, plus the `project-owner` skill.
- **Needs you first**: the Owner asks with 2-4 suggested replies. You tap one in the panel or reply in Slack, and the answer goes back to the chat that asked.
- **Items**: Needs you, Waiting, In progress, Planned, Closed.
- **Suggestions**: a read-only look-around loop proposes next steps. **Do it** sends the step to the Owner; **Dismiss** removes it.
- **Every schedule is a Cloudroom Loop** named `Owner · @handle · <name>`: pulse, webhook inbox, look around, memory upkeep, and eight routine presets (Standup, CI Watch, Reviewer, Bug Triage, Release Notes, Inbox, Docs Sync, Metrics). The plugin keeps no cron of its own. The panel shows each loop's next run and last `loop report` outcome, with Run, Pause and Delete.
- **Where loops run**: report-style routines run in the **Cloud** when the project has a GitHub remote (`--secrets none --no-allow-mac`). Jobs that need the Owner's tools (pulse, inbox, look around, memory upkeep) run **Local**, because a Cloud sandbox can't reach the plugin on your Mac. A Cloud run asks through `room-cli loop report --outcome needs-you --reason "Q: … | Options: a / b"`, and the plugin turns that into a Needs you card.
- **Workers** reuse `project_conductor_spawn` (`worktree: true`) and `project_conductor_run`.
- **Skills travel with the repo**: Cloud threads and loops load skills only from the repo, so the Owner commits `project-owner`, `project-orchestrator` and `project-conductor` into `.claude/skills/` and `.agents/skills/` (commit "Sync project-owner skills…"). Hand-edited copies are kept. Before a Cloud loop it pushes that commit as a fast-forward; if it can't, the loop runs Local and the panel says why.

Agent tools: `project_conductor_owner_setup`, `_context`, `_ask`, `_item_create`, `_item_update`, `_memory_append`, `_memory_write`, `_suggestions_set`, `_routine`, `_loops`, `_slack_post`. CLI twins:

```sh
room-cli project-conductor owner create --name Scout --emoji 🦊 --purpose "Ship the Safari fix by Friday"
room-cli project-conductor owner status
room-cli project-conductor owner needs-you --option Yes --option No "Merge PR #12?"
room-cli project-conductor owner answer 3 Yes
room-cli project-conductor owner routine --preset standup
room-cli project-conductor owner loops
room-cli project-conductor owner import-bots --dry-run   # move data from the retired Bots plugin
```

### Slack (optional, 5 minutes)

Slack uses **Socket Mode**: Cloudroom dials out to Slack, so no public URL is needed. Mention an Owner by handle (`@Cloudroom scout what failed in CI?`) or DM the app. Replies post under the Owner's name and emoji. Needs you questions post to the Owner's channel, and a reply in that Slack thread answers them (a number picks an option).

1. Go to <https://api.slack.com/apps> → **Create New App** → **From a manifest**, pick your workspace and paste:

```yaml
display_information:
  name: Cloudroom
  description: Your Cloudroom project owners
features:
  bot_user:
    display_name: Cloudroom
    always_online: true
  app_home:
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - chat:write
      - chat:write.customize
      - channels:history
      - groups:history
      - im:history
      - im:read
      - im:write
      - reactions:write
settings:
  event_subscriptions:
    bot_events:
      - app_mention
      - message.channels
      - message.groups
      - message.im
  interactivity:
    is_enabled: false
  socket_mode_enabled: true
```

2. **Install to Workspace**, then copy the **Bot User OAuth Token** (`xoxb-…`).
3. **Basic Information → App-Level Tokens → Generate**, scope `connections:write`. Copy it (`xapp-…`).
4. Put both in **Settings → Plugins → Project Conductor**, plus your Slack member ID under **Who can ask** (Slack profile → ⋯ → Copy member ID). Or run:

```sh
room-cli plugin config project-conductor set slackBotToken xoxb-…
room-cli plugin config project-conductor set slackAppToken xapp-…
room-cli plugin config project-conductor set slackAllowedUsers U0123ABCD
room-cli plugin config project-conductor set slackDefaultOwner scout   # who answers un-addressed DMs
```

5. Invite the app to a channel (`/invite @Cloudroom`).

People not on **Who can ask** get a private note with their member ID, so you can add them. Their requests run on your computer with your access, so add only people you'd trust at your keyboard.

### What the sidebar can't do yet

SDK 0.6.65 has no per-row badge API and no nested rows under a plugin's nav entry. So the per-owner badge is the Needs you count in the Home chat's title, inside the **Owners** thread section. The total shows next to **Owners** in the sidebar. **Project Owner** is also available as a side panel next to any chat.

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
