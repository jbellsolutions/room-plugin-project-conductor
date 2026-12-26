# Cloudroom setup: the plugin body and the heartbeat loops

Read this at setup (after intake), when resuming with a missing or paused loop, and when editing the gate or prompt.

## The Project Conductor Owner (when `project_conductor_owner_context` exists)

The plugin gives the owner a body. Everything else in this skill still applies; the plugin does the bookkeeping.

- **Start**: `project_conductor_owner_context` first, every time. No Owner yet: `project_conductor_owner_setup` (or `room-cli project-conductor owner create --name <name>`). That writes `owner.json`, `MEMORY.md`, a stub `OWNER.md`, `gate.sh` and `pulse.md`, opens the Owner's Home chat in the **Owners** sidebar section, and adds the look-around and memory-upkeep loops.
- **Questions**: `project_conductor_owner_ask` with 2-4 replies, your default first. They become **Needs you** cards (and Slack); the answer returns to the chat that asked. Also record them in the charter.
- **Work**: `project_conductor_owner_item_create` / `_item_update` (Needs you, Waiting with a reason, In progress, Planned, Closed with a result). Mirror stories that are in flight as items.
- **Memory**: durable lessons go to `project_conductor_owner_memory_append` (`MEMORY.md`, git-tracked, with Undo). The charter and ledger stay the source of truth for state.
- **Heartbeat**: `project_conductor_owner_routine {kind: "pulse"}` and `{kind: "inbox"}` instead of the raw commands below. Loops are named `Owner · @handle · pulse` and run **Local** by default because Cloud can't reach this Mac's plugin tools. `placement: "cloud"` keeps the owner running with the Mac off. It then follows the Cloud rules and reports with `room-cli loop report --outcome needs-you --reason "Q: … | Options: a / b"`, which becomes a card.
- **Routines**: `{preset: "standup" | "ci-watch" | "reviewer" | "bug-triage" | "release-notes" | "inbox" | "docs-sync" | "metrics"}` or `{name, prompt, cron | webhook}`, within Authority.
- **Reports**: `project_conductor_owner_slack_post` if the user chose Slack.
- CLI twins: `room-cli project-conductor owner status | ask | needs-you | answer | item | memory | suggest | routine | loops`.

## Heartbeat loops

Use a strong model for the owner, never a fast or cheap project default. `<default model>` is the model marked Default in `room-cli provider models claude-code` (for example `claude-opus-5-6`). Use real model ids, not shorthands like `opus`.

- **Cloud** (default with a GitHub repo when the work doesn't need this Mac): runs with the Mac off, with the free gate and backoff. Every pulse must commit and push `.cloudroom/owner/`. If the default branch rejects direct pushes, use Local.
- **Local**: the work needs this Mac's files, apps or logins, or there's no GitHub repo. A Local loop runs an agent or a script, not both, so the pulse runs the gate itself as step 0.

```
# Cloud pulse
room-cli loop create --cloud --project "$ROOM_PROJECT_ID" --name "Owner pulse: <slug>" \
  --cron "0 8-22/2 * * *" --timezone <user tz> --new-thread \
  --prompt-file .cloudroom/owner/pulse.md --script-file .cloudroom/owner/gate.sh \
  --backoff --max-interval <max_quiet_hours>h \
  --provider claude-code --model <default model> --reasoning high \
  --secrets <only the keys the work needs, or none> --no-allow-mac --priority 2

# Local pulse: two loops, so quiet runs cost nothing.
# A Local loop runs an agent or a script, not both. The agent loop gets a dormant schedule,
# and a free script loop on the real schedule runs the gate and starts the agent only when needed.
room-cli loop create --project "$ROOM_PROJECT_ID" --name "Owner pulse: <slug>" \
  --cron "0 3 1 1 *" --timezone <user tz> --environment "$PWD" \
  --prompt-file .cloudroom/owner/pulse.md \
  --provider claude-code --model <default model> --reasoning high --permission-mode auto --priority 2
room-cli loop create --project "$ROOM_PROJECT_ID" --name "Owner pulse gate: <slug>" \
  --cron "0 8-22/2 * * *" --timezone <user tz> \
  --script-file <this skill's folder>/scripts/local-trigger.sh --interpreter bash --timeout 2m \
  --env-json '{"OWNER_CHECKOUT":"'"$PWD"'","OWNER_PULSE_LOOP":"<pulse loop id>"}' --priority 2
```

- **Owner inbox** (optional): the same flags with `--webhook` instead of a schedule, named "Owner inbox: <slug>". Store the URL it prints once as a secret, never in the charter. Point GitHub (PRs, CI), tracker or Slack webhooks at it within Authority. A Local webhook loop starts paused; the user turns it on in Loops.
- **Worker loops** (optional, Authority-approved, each tied to a milestone): for example `room-cli loop create --template test-gap-hunt --project "$ROOM_PROJECT_ID"`. List them in `worker_loop_ids`.

Then record the loop ids in the header, trigger the first pulse (`room-cli loop run <id> --project "$ROOM_PROJECT_ID"`), confirm it ran (`room-cli loop runs <id> ...`), and tell the user the loop names, cadence, and how to pause them. Gate and prompt are snapshotted at create time: after editing either, run `room-cli loop update <id> --script-file .cloudroom/owner/gate.sh` (or `--prompt-file`). Use `room-cli wake <when> "<prompt>"` for one-off follow-ups inside an interactive thread.

## Where the owner works, and the Home chat and pulse together

- The Home chat and every pulse work in the **project checkout** (the default branch), where the charter, ledger and gate live. Workers get their own worktrees. If a Home chat finds itself in a managed worktree, it writes the owner files to the checkout (`git -C <checkout>`). The plugin starts Home chats in the checkout, and runs them on Claude Code's default model at high effort (`owner.json` `"agent"` overrides it).
- While the Home chat is actively driving (it is busy, or it updated the header in the last 45 minutes), a pulse is a **light safety net**. It checks only for stalled workers and parked questions past their decide-by. It may nudge a stalled worker once or escalate to the Director, but it makes no rulings and takes no defaults: it flags them for the Home chat. It appends one pulse-log line, leaves stories, merges and the header alone, and reports `acted` if it nudged or flagged something, otherwise `done`. If the Home chat has been quiet for longer than that, the pulse takes over and runs the full pulse.
