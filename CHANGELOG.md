# Changelog

## 0.4.1

Fixes from the first live end-to-end run of Project Owner v3. Owner "Scout" built `standup-md`, a CLI that turns a day of git commits across your repos into a Slack standup. It went from one intake exchange to done in 1h52m: 6 stories, 115 tests, 3 converge rounds, then closed.

- **Owners think on a strong model.** The Home chat, the pulse and the inbox now run on Claude Code's default model at high effort, marked explicit, instead of the project's remembered default, which was a fast, cheap model. `owner.json` `"agent": {providerId, model, reasoning}` overrides it. This also fixes `project_conductor_owner_routine` failing with "Could not resolve a provider/model for the loop" on a new project.
- **Owners work in the project checkout.** The Home chat and Local owner loops now run in the checkout (where the charter, ledger and gate live) instead of a new worktree, whenever the project's default is "new worktree". Workers still get worktrees.
- **A free gate for Local pulses.** A Local loop runs an agent or a script, not both, so before this every Local pulse started an agent just to run the gate. A Local pulse is now an agent loop on a dormant schedule plus `Owner · @handle · pulse gate`, a free script loop (`scripts/local-trigger.sh`) on the real schedule. It runs the gate in the checkout and starts the pulse only when the gate prints something, and never while a pulse is still running.
- **`project_conductor_spawn` takes `model`, `provider` and `reasoning`,** so owners can name the model for every worker, for example Sonnet builds and Opus reviews.
- **Loops are adopted by name.** A loop named `Owner · @handle · …` that was created outside the plugin now shows in the Owner's list, and its needs-you reports become cards.
- **Gate**: inside the final 48 hours it wakes at most hourly, instead of every run, so the pulse's own log commits no longer read as work.
- **Skill**:
  - Converge sorts each finding as a gap or as polish. Polish goes to Later in hold and reduction modes, and converge runs at most 3 rounds.
  - The fresh-eyes review gets at most 2 rounds; taste-only concerns go to the user as rulings.
  - Added the local-branch PR flow for repos with no remote, and how reviewers read a worker's branch.
  - Added a rule for when the Home chat and a pulse run at the same time: the pulse becomes a light safety net.
  - Loop commands now use real model ids.
  - Four new pressure scenarios (9-12).

## 0.4.0

- **Project Owner v3: an owner that needs you less and checks itself more.** The skill is rebuilt from the best of gstack (Garry Tan), Superpowers (Jesse Vincent), spec-kit, Ralph, Taskmaster, beads, 12-factor agents and compound engineering, on top of Cloudroom Loops and the Director.
  - **Lifecycle**: Intake (interactive, at most two messages from you) → Spec (the crew reviews, unattended) → Build (waves of stories) → Converge → Ship → Retro and close.
  - **Intake** (`references/intake.md`): look before asking (repo, tracker, past threads, Director lessons, memory), size the work, then one message with a proposed design and only the questions that change the build, each with a default. Premises are played back and marked "theirs" or "owner's call". A builder-check subagent produces the only follow-up. Intake also sets the **judgment contract** (Only stop for / Never stop for, question preferences), the scope mode (expansion, selective, hold, reduction) and spend caps.
  - **Judgment** (`references/judgment.md`): every decision is Mechanical, Taste, User Challenge or Gated. Taste calls become logged rulings (confidence, cost if wrong, undo). Low-confidence calls get a second opinion from a reviewer or the Director first. User Challenges never override your direction. Five legitimate stops, a typed ask format, decide-by defaults, and learning from your overrides.
  - **The crew** (`references/crew.md`): Founder/CEO, Designer, Engineering manager, builder check, Staff engineer reviewer, QA lead, Security officer, Release engineer and Tech writer, as lean checklists or the installed gstack/Superpowers skills. The spec chain runs in order and logs every decision.
  - **Story ledger** (`references/spec-and-stories.md`): `SPEC.md` (Global Constraints, Interfaces, Review Focus) and `.cloudroom/owner/stories.json`. Every story fails by default and passes only with evidence. Also a requirements checklist, a consistency pass, a pre-flight conflict scan, dependency waves and plan mode.
  - **Workers** (`references/workers.md`): a fresh worker per story with a brief file, a worktree and a PR. Four statuses, a skeptical read-only reviewer, a 5-round fix loop with model escalation, three landing questions, merge or discard, finish-before-you-start, and circuit breakers.
  - **Finish** (`references/finish.md`): a converge loop, and "done" needs three conditions (you declare it, the ledger and converge agree, a fresh-eyes reviewer agrees). Then ship with canary and revert, a retro, and lessons with confidence decay.
  - **Gate v3** (`scripts/owner-gate.sh`, also embedded by the plugin): reads `stories.json` and prints a `mode=` hint (intake, spec, build, converge, ship or checkin). It wakes when ready stories sit idle, and when the ledger shows everything passing, so the converge step runs. It refuses a `done` status while stories still fail. It stays compatible with v2 charters.
  - `SKILL.md` is kept under 20 KB so it survives compaction. Details live in `references/`, which the owner reads at the step that needs them. Step 0 moved to `scripts/sync-skills.sh`. `references/pressure-tests.md` holds 8 scenarios to run before changing the skill.
- Charter stub gains `phase: intake` and `scope_mode:` in the owner-state header.
- Pressure-tested before release: fresh agents given only the skill picked the expected action in 8/8 scenarios (User Challenge at night, low-confidence Taste call, an unproven worker DONE, fetching a key per a Director lesson, "are we done?", a 3-strike fix, "just go" at intake, daily cap). The 20 ambiguities they reported were closed with explicit rules: settled questions need new evidence to reopen, credential boundaries, rule ordering in the fix loop, mixed outcomes, quiet hours, direct questions, and "built" versus "done". The gate also flags stories marked passing with no evidence.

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
