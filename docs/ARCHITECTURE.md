# Architecture

![Project Conductor architecture](architecture.svg)

Project Conductor is a single Cloudroom plugin that combines a project context pack, an orchestration engine, and three built-in app adapters.

## Components

### 1. Project context pack (`.cloudroom/`)

Every run reads the project's structure from the workspace:

- `project.md` — durable brain: brief, stack, roles, rules, links (`doc:`, `sheet:`, `sheetTab:`), and caps (`maxConcurrency:`, `maxTasks:`).
- `settings.json` — conductor behavior: concurrency, task cap, timeouts, stall threshold, auto loops, Director escalation, app toggles.
- `settings.local.json` — local/personal overrides merged over `settings.json` (including nested `apps`).
- `connections.json` — app enablement and metadata (`docs`, `sheets`, `artifacts`) plus optional `mcpServers` names.
- `rules/*.md` — injected into planner, worker, and synthesizer prompts.
- `agents/*.md` — frontmatter `name` and `description`; body becomes specialist instructions when the planner assigns that agent.
- `skills/*/SKILL.md` — auto-included context instructions.
- `commands/*.md` — reusable prompt templates using `$ARGUMENTS` or `{{args}}`; rendered by `project_conductor_command`.
- `hooks/*.sh` — optional lifecycle scripts.
- `artifacts/` — the Artifacts app storage.

`readProjectStructure()` loads all of the above through the Cloudroom SDK and files API, so the plugin works on any project without hardcoded paths. `initProjectStructure()` scaffolds missing files and never overwrites existing ones.

### 2. Orchestration engine

The run engine lives in `server.ts`:

1. **Start** — `startRun()` resolves the project conductor thread and inserts a run row in SQLite.
2. **Plan** — `planTasks()` spawns a hidden planner child. Its prompt includes the brain, structure context, tool/app capabilities, current Sheet rows, and constraints. It returns JSON with `tasks` (title, prompt, kind, optional agent) and optional `loops`.
3. **Persist** — tasks are inserted with a specialist agent column; planner loops are stored under the run id.
4. **Execute** — `mapPool()` runs tasks up to `maxConcurrency`. Each task spawns one child thread with a request ID `conductor-<run>-<task>` (idempotent across retries). Visible tasks appear under the conductor thread; hidden tasks are cleaned up after completion.
5. **Track** — each task transition updates the Sheet board row. Sheet writes are serialized per project through an in-memory promise queue to avoid duplicate rows.
6. **Record** — task output is appended to the Google Doc.
7. **Synthesize** — a hidden synthesizer merges child results into a concise summary; failures fall back to a deterministic summary.
8. **Finish** — the run summary is saved, appended to the Doc, and any planner loops are created.
9. **Loops** — loop creation calls `room-cli loop create`, reusing the conductor thread's provider/model/reasoning options and checking existing loops by name for idempotency.
10. **Hooks** — lifecycle scripts run at `run.started`, `task.completed`, `task.failed`, `run.stalled`, `run.completed`, and `run.failed`.

### State model

SQLite tables:

- `conductor_links` — per-project Doc id, Sheet id, tab, conductor thread id.
- `conductor_runs` — run brief, parent thread, planner thread, status, phase, summary, error, timestamps.
- `conductor_tasks` — task id, run/project, sequence, title, prompt, kind, agent, status, thread id, output, error, timestamps.

Migrations are append-only (`room.storage.migrate`), including the `agent` column on tasks.

### Concurrency, retries, and recovery

- `maxConcurrency` is clamped to 1–10; `maxTasks` to 1–12.
- Request IDs prevent duplicate child threads if a task resumes after reload.
- The background `supervisor` service relaunches incomplete runs on plugin start.
- Worker timeouts are configurable (`workerTimeoutMinutes`); a timed-out worker marks the task failed.
- Active tasks with no completion after `stallMinutes` trigger one escalation per stall window.

### Director escalation

`escalateToDirector()` resolves the Director thread with `room-cli director open` and sends a message through the Cloudroom threads API. Triggers:

- A task fails (timeout, error, or unexpected exception).
- A whole run errors.
- The supervisor sees an active task older than `stallMinutes` and past its last escalation window.

Disable with `"directorEscalation": false` in `.cloudroom/settings.json`.

### Hooks

If `.cloudroom/hooks/<event>.sh` exists in the project workspace, it runs with:

- `CONDUCTOR_EVENT` — event name
- `CONDUCTOR_PROJECT_ID` — project id
- `CONDUCTOR_PAYLOAD_JSON` — JSON payload

The hook runs from the project root with a 30-second timeout; failures are logged and do not block runs.

### 3. Built-in apps

- **Docs** — Composio `GOOGLEDOCS_GET_DOCUMENT_PLAINTEXT`, `GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT`, `GOOGLEDOCS_CREATE_DOCUMENT`.
- **Sheets** — Composio `GOOGLESHEETS_VALUES_GET`, `GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND`, and `GOOGLESHEETS_VALUES_UPDATE`.
- **Artifacts** — Cloudroom files API read/write/list under `.cloudroom/artifacts` (configurable through `connections.json`).

Google access shells out to the `composio` binary (setting `composioBin`, default `composio`).

### 4. Surfaces

- **Sidebar panel** (`app.tsx`) — brain, Doc/Sheet links, structure counts, app toggles, artifacts, runs/tasks, Run form.
- **Composer action** — turns the current draft into a conductor run.
- **CLI** — `room-cli project-conductor ...` for scripts and agents.
- **Agent tools** — registered with `room.agents.configure`, plus the `project-conductor` skill.
- **Background service** — supervisor loop for recovery and stall escalation.

## Portability

- No absolute project paths are stored in code.
- Project-specific settings live in `.cloudroom/` inside the project.
- `room-cli` is invoked from PATH or `ROOM_CLI`; Composio from `composioBin` or PATH/`~/.composio/composio`.
- Install from local path, Git repo, or Cloudroom Plugins page.
- Git installs build automatically; `dist/` is generated by `room-cli plugin build`.

## Assumptions and limits

- Google apps require a connected Composio account with Docs/Sheets toolkits.
- Hooks execute locally on the host running the plugin; they are not remote-host aware.
- Loops are created as local loops for the project's machine.
- Planner/synthesizer calls use Cloudroom child threads and count against the configured providers/credits.
