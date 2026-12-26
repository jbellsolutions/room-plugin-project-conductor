// Owner presets: the loops an Owner runs, as real Cloudroom Loops.
// Pulse, look-around and memory upkeep need the Owner tools, which only exist on
// the computer running this plugin, so they run Local. Routines that only read
// the repo and report can run in Cloud when the project has a GitHub remote.

export type OwnerLoopKind = "pulse" | "inbox" | "look" | "upkeep" | "routine" | "gate";
export type LoopPlacement = "auto" | "cloud" | "local";

export interface RoutinePreset {
  id: string;
  name: string;
  emoji: string;
  description: string;
  cron: string;
  /** Whether the routine can run in a fresh Cloud sandbox (no Mac, no Owner tools). */
  cloudOk: boolean;
  prompt: string;
}

// The eight former Bots templates, now routines of a project's Owner.
export const ROUTINE_PRESETS: RoutinePreset[] = [
  {
    id: "standup",
    name: "Standup",
    emoji: "📝",
    description: "Weekdays 9:00: yesterday's work across threads, PRs and issues, then what's next.",
    cron: "0 9 * * 1-5",
    cloudOk: true,
    prompt: "Write today's standup notes for this project: yesterday's work (commits, pull requests, issues, merged work), what's next, and blockers. Be brief.",
  },
  {
    id: "ci-watch",
    name: "CI Watch",
    emoji: "🚦",
    description: "Hourly: failing checks on open PRs, flaky or real, and why.",
    cron: "15 * * * *",
    cloudOk: true,
    prompt: "List failing checks on this repo's open pull requests (gh). For each: flaky or real, and why. Don't start fixes; if a real failure needs a fix, report needs-you with the fix you recommend.",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    emoji: "🔍",
    description: "Weekdays 10:00 and 15:00: review open PRs nobody reviewed yet.",
    cron: "0 10,15 * * 1-5",
    cloudOk: true,
    prompt: "Review open pull requests in this repo that have no review yet: correctness bugs first, then tests and readability. Leave a short summary comment per PR with gh. Never approve or merge.",
  },
  {
    id: "bug-triage",
    name: "Bug Triage",
    emoji: "🐞",
    description: "Hourly: new issues get repro steps checked, duplicates found, a label and owner suggested.",
    cron: "0 * * * *",
    cloudOk: true,
    prompt: "Triage GitHub issues opened in the last two hours: repro steps, likely duplicates, a suggested label and owner. Ask (needs-you) before closing anything.",
  },
  {
    id: "release-notes",
    name: "Release Notes",
    emoji: "📣",
    description: "Fridays 16:00: draft release notes from merged PRs since the last tag.",
    cron: "0 16 * * 5",
    cloudOk: true,
    prompt: "Draft release notes from pull requests merged since the last tag, grouped into features, fixes and chores, in plain language. Write them to .cloudroom/artifacts/release-notes-<date>.md, commit and push.",
  },
  {
    id: "inbox",
    name: "Inbox",
    emoji: "📬",
    description: "Weekdays 8:30: summarize new email about this project and draft replies. Sends nothing.",
    cron: "30 8 * * 1-5",
    cloudOk: true,
    prompt: "Summarize new email about this project since yesterday (room-cli connectors). Flag what needs the user and draft replies. Don't send anything.",
  },
  {
    id: "docs-sync",
    name: "Docs Sync",
    emoji: "📚",
    description: "Fridays 15:00: find docs that drifted from this week's changes and open a PR.",
    cron: "0 15 * * 5",
    cloudOk: true,
    prompt: "Find docs that no longer match this week's merged changes. Fix them on a branch and open one pull request.",
  },
  {
    id: "metrics",
    name: "Metrics",
    emoji: "📈",
    description: "Mondays 8:00: weekly metrics report, flags anything that moved more than 10%.",
    cron: "0 8 * * 1",
    cloudOk: true,
    prompt: "Write this week's metrics report from the tools connected to this project. Compare with last week and flag anything that moved more than 10%.",
  },
];

export interface OwnerIdentity {
  name: string;
  handle: string;
  emoji: string;
  purpose: string;
}

const LOCAL_PREAMBLE = (o: OwnerIdentity) =>
  `You are ${o.name} (@${o.handle}) ${o.emoji}, this project's Owner. Call project_conductor_owner_context first: it has your purpose, memory, open items and loops. Use the project-owner skill and the project_conductor_owner_* tools.`;

const CLOUD_PREAMBLE = (o: OwnerIdentity) =>
  `You are ${o.name} (@${o.handle}) ${o.emoji}, this project's Owner, in a fresh Cloud sandbox. The Owner tools are not here. Read .cloudroom/owner/owner.json, .cloudroom/owner/MEMORY.md and .cloudroom/owner/OWNER.md first. Do not edit .cloudroom/owner/ in this run. If you need the user, end with \`room-cli loop report --outcome needs-you\` and write the --reason as "Q: <question> | Options: <reply 1> / <reply 2> / <reply 3>"; the Owner shows it as a Needs you card with those replies.`;

export function loopPrompt(kind: OwnerLoopKind, owner: OwnerIdentity, opts: { cloud: boolean; task?: string }) {
  const pre = opts.cloud ? CLOUD_PREAMBLE(owner) : LOCAL_PREAMBLE(owner);
  const end = "End with exactly one `room-cli loop report` (outcome, confidence, a one-line reason).";
  switch (kind) {
    case "pulse":
      return `${pre}\n\nRun exactly ONE pulse for this project (section 4 of the project-owner skill), charter at .cloudroom/owner/OWNER.md.${opts.cloud ? " Commit and push .cloudroom/owner/OWNER.md at the end." : " Step 0: run `bash .cloudroom/owner/gate.sh`; if it prints nothing, report done ('gate: nothing to do') and stop."} Track work as Owner items, park questions with project_conductor_owner_ask (2-4 suggested replies, your default first), and keep going on everything that doesn't depend on the answer. ${end}`;
    case "inbox":
      return `${pre}\n\nAn event arrived on the Owner inbox webhook (requests below). Decide if it changes the plan; if so, run one pulse (section 4 of the project-owner skill). ${end}`;
    case "look":
      return `${pre}\n\nLook around, READ ONLY: what is waiting for the user in this project (open PRs, failing CI, issues, Slack, your open items, the charter's next milestone)? Do NOT post, send, comment, edit files or change anything. Finish with project_conductor_owner_suggestions_set (up to 5 concrete one-line next steps, or an empty list), then ${end}`;
    case "upkeep":
      return `${pre}\n\nMemory upkeep. If project_conductor_owner_context says there has been no activity since the last upkeep, report done ('no new chats') and stop. Otherwise tidy your memory: merge duplicates, drop stale or one-off notes, keep durable facts, preferences and lessons, under ~150 lines. Save once with project_conductor_owner_memory_write (reason "upkeep"). Change nothing else. ${end}`;
    case "gate":
      return "";
    case "routine":
      return `${pre}\n\nRoutine: ${opts.task ?? ""}\n\nPost a short result. ${end}`;
  }
}

export const loopName = (handle: string, name: string) => `Owner · @${handle} · ${name}`;

/** Cron for the built-in Owner loops. */
export const DEFAULT_CRON: Record<Exclude<OwnerLoopKind, "routine" | "inbox" | "gate">, string> = {
  pulse: "0 8-22/2 * * *",
  look: "0 8-20/4 * * 1-5",
  upkeep: "10 3 * * *",
};

/** Parses a Cloud run's "Q: … | Options: a / b / c" needs-you reason. */
export function parseNeedsYouReason(reason: string): { question: string; options: string[] } {
  const m = reason.match(/^\s*Q:\s*([\s\S]*?)\s*\|\s*Options?:\s*([\s\S]+)$/i);
  if (!m) return { question: reason.trim(), options: [] };
  const options = m[2]
    .split(/\s+\/\s+|\s*;\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);
  return { question: m[1].trim(), options };
}

/** The charter header fields the panel shows, from OWNER.md. */
export function parseCharter(text: string | null) {
  const header = text?.match(/<!--\s*owner-state([\s\S]*?)-->/)?.[1] ?? "";
  const field = (k: string) => header.match(new RegExp(`^${k}:[ \\t]*([^#\\n]*)`, "m"))?.[1]?.trim() ?? "";
  const num = (k: string) => {
    const v = Number(field(k));
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const onTrackLine = text?.match(/\*\*On track\?:?\*\*[:\s]*([^\n]+)/i)?.[1] ?? text?.match(/On track\?[:\s]*([^\n]+)/i)?.[1] ?? "";
  const lower = onTrackLine.toLowerCase();
  const onTrack: "on_track" | "at_risk" | "behind" | "unknown" = /behind/.test(lower)
    ? "behind"
    : /at risk|at-risk/.test(lower)
      ? "at_risk"
      : /\byes\b|on track/.test(lower)
        ? "on_track"
        : "unknown";
  const outcome = text?.match(/^#+\s*Outcome\s*\n+([^\n#]+)/im)?.[1]?.trim() ?? null;
  const nextAction = text?.match(/\*\*Next action:?\*\*[:\s]*([^\n]+)/i)?.[1]?.trim() ?? null;
  return {
    present: !!text,
    status: field("status") || (text ? "active" : "none"),
    deadlineAt: num("deadline_epoch") ? num("deadline_epoch")! * 1000 : null,
    lastPulseAt: num("last_pulse_epoch") ? num("last_pulse_epoch")! * 1000 : null,
    workInFlight: num("work_in_flight") ?? 0,
    onTrack,
    onTrackReason: onTrackLine.replace(/^[-–:\s]+/, "").trim() || null,
    outcome,
    nextAction,
  };
}

export const CHARTER_STUB = (o: OwnerIdentity) => `<!-- owner-state
status: active
phase: intake
scope_mode:
deadline_epoch: 0
last_pulse_epoch: 0
last_head:
work_in_flight: 0
next_decide_by_epoch: 0
max_quiet_hours: 6
pulse_loop_id:
inbox_loop_id:
worker_loop_ids:
-->
# ${o.emoji} ${o.name} — Owner charter

Intake not done yet. ${o.name} will run the intake interview in its Home chat (project-owner skill, section 1) and fill this in.

## Outcome

${o.purpose || "(to be agreed in intake)"}

## Status

**Status:** active
**On track?** unknown (no deadline yet)
**Next action:** run the intake interview

## Pulse log
`;

/** The Owner's default agent: owners plan, judge and review, so not a fast/cheap model. */
export const OWNER_AGENT_DEFAULT = { providerId: "claude-code", reasoning: "high" };

export const PULSE_MD = `Use the project-owner skill. Run exactly ONE pulse for the project whose charter is
.cloudroom/owner/OWNER.md (section 4 of the skill). Any GATE lines below say why
this run woke up. End with \`room-cli loop report\`.
`;

export const GATE_SCRIPT = `#!/usr/bin/env bash
# Project Owner pulse gate for Cloudroom loops.
# Prints NOTHING to skip this run (no model usage). Prints a short digest to run
# the pulse; Cloudroom appends that output to the pulse prompt.
# Reads the machine-readable header at the top of the charter:
#   <!-- owner-state
#   status: active            # active | waiting | blocked | done | closed
#   deadline_epoch: 1800000000
#   last_pulse_epoch: 1799990000
#   last_head: <output of: git log -1 --format=%H -- . ':(exclude).cloudroom/owner'>
#   work_in_flight: 2         # open runs / child threads / subagents
#   next_decide_by_epoch: 0   # earliest parked-question decide-by, 0 if none
#   max_quiet_hours: 6        # never stay silent longer than this while active
#   phase: build              # intake | spec | build | converge | ship | done
#   -->
# Also reads the story ledger (.cloudroom/owner/stories.json, pretty-printed JSON)
# and prints a mode= hint: intake | spec | build | converge | ship | checkin.
# Exit 0 always (3 failing exits in a row would pause the loop).

F="\${OWNER_FILE:-.cloudroom/owner/OWNER.md}"
if [ ! -f "$F" ]; then
  echo "GATE: charter not found at $F. Run the pulse to find or recreate it."
  exit 0
fi

field() { sed -n "/<!-- owner-state/,/-->/p" "$F" | grep -m1 "^$1:" | sed -E "s/^$1:[[:space:]]*//; s/[[:space:]]*#.*$//"; }
num() { v="$(field "$1")"; case "$v" in ''|*[!0-9]*) echo "\${2:-0}";; *) echo "$v";; esac; }

now=$(date +%s)
status="$(field status)"; status="\${status:-active}"
deadline=$(num deadline_epoch 0)
last=$(num last_pulse_epoch 0)
last_head="$(field last_head)"
inflight=$(num work_in_flight 0)
decide=$(num next_decide_by_epoch 0)
quiet_max=$(num max_quiet_hours 6)
phase="$(field phase)"

# Story ledger counts (grep only, so the gate needs no jq/python in a Cloud sandbox).
S="\${STORIES_FILE:-$(dirname "$F")/stories.json}"
count() { grep -oE "$1" "$S" 2>/dev/null | wc -l | tr -d ' '; }
if [ -f "$S" ]; then
  total=$(count '"passes"[[:space:]]*:')
  passing=$(count '"passes"[[:space:]]*:[[:space:]]*true')
  ready=$(count '"status"[[:space:]]*:[[:space:]]*"todo"')
  blocked=$(count '"status"[[:space:]]*:[[:space:]]*"blocked"')
  no_evidence=$(count '"evidence"[[:space:]]*:[[:space:]]*""')
  # Stories with evidence written = total - empty evidence; more passing than that means a
  # story was flipped to passing without evidence.
  unproven=$(( passing - (total - no_evidence) )); [ "$unproven" -lt 0 ] && unproven=0
else
  total=-1; passing=0; ready=0; blocked=0; unproven=0
fi

# Last commit that touched anything other than the owner's own files, so a pulse
# committing its charter update does not wake the next pulse.
head="$(git log -1 --format=%H -- . ':(exclude).cloudroom/owner' 2>/dev/null || true)"
if [ "$last" -gt 0 ]; then quiet_h=$(( (now - last) / 3600 )); else quiet_h=0; fi
reasons=()

case "$status" in
  closed) exit 0 ;;
esac
if [ "$deadline" -gt 0 ] && [ "$now" -gt $(( deadline + 3*86400 )) ]; then
  exit 0   # past deadline + 3 days: the loop should be deleted by an interactive session
fi

if [ "$status" = "done" ]; then
  # Dual-condition exit: "done" must agree with the ledger.
  if [ "$total" -gt 0 ] && [ "$passing" -lt "$total" ]; then
    reasons+=("done claimed but only $passing/$total stories pass: verify or reopen")
  fi
  # Low cadence while waiting for "close or continue".
  [ "$quiet_h" -ge 24 ] && reasons+=("done: daily check-in on close-or-continue")
else
  [ "$inflight" -gt 0 ] && reasons+=("$inflight item(s) in flight")
  [ "$decide" -gt 0 ] && [ "$now" -ge "$decide" ] && reasons+=("a parked question passed its decide-by")
  [ -n "$head" ] && [ -n "$last_head" ] && [ "$head" != "$last_head" ] && reasons+=("repo changed since last pulse")
  [ "$quiet_h" -ge "$quiet_max" ] && reasons+=("quiet for \${quiet_h}h (max \${quiet_max}h)")
  # Final 48h: hourly at most (not every run, or each pulse's own log commit reads as work).
  [ "$deadline" -gt 0 ] && [ $(( deadline - now )) -le 172800 ] && { [ "$last" -eq 0 ] || [ $(( now - last )) -ge 3600 ]; } && reasons+=("inside the final 48h")
  [ "$last" -eq 0 ] && reasons+=("first pulse")
  if [ "$total" -ge 0 ]; then
    [ "$ready" -gt 0 ] && [ "$inflight" -eq 0 ] && reasons+=("$ready ready stor$([ "$ready" -eq 1 ] && echo y || echo ies) and nothing in flight")
    [ "$total" -gt 0 ] && [ "$passing" -eq "$total" ] && { [ "$phase" = "spec" ] || [ "$phase" = "build" ]; } && reasons+=("every story passes: converge")
  else
    { [ "$phase" = "spec" ] || [ "$phase" = "build" ]; } && reasons+=("no story ledger yet")
  fi
fi

[ "$status" != "closed" ] && [ "$unproven" -gt 0 ] && reasons+=("$unproven stor$([ "$unproven" -eq 1 ] && echo y is || echo ies are) marked passing with no evidence: verify")
[ \${#reasons[@]} -eq 0 ] && exit 0

hours_left="unknown"
[ "$deadline" -gt 0 ] && hours_left=$(( (deadline - now) / 3600 ))

# Mode hint for the pulse (the ledger decides; this saves the pulse a guess).
if [ "$status" = "done" ]; then
  if [ "$total" -gt 0 ] && [ "$passing" -lt "$total" ]; then mode=build; else mode=checkin; fi
elif [ "$phase" = "intake" ]; then mode=intake
elif [ "$total" -lt 0 ]; then
  if [ -z "$phase" ]; then mode=build; else mode=spec; fi   # empty phase: a v2 charter without a ledger
elif [ "$total" -gt 0 ] && [ "$passing" -eq "$total" ]; then
  if [ "$phase" = "ship" ]; then mode=ship; else mode=converge; fi
else mode=build
fi
stories="none"
[ "$total" -ge 0 ] && stories="$passing/$total ready=$ready blocked=$blocked"
echo "GATE: run the pulse. mode=$mode status=$status phase=\${phase:-unset} stories=$stories hours_to_deadline=$hours_left last_pulse=$([ "$last" -gt 0 ] && echo "\${quiet_h}h_ago" || echo never) head=\${head:0:7}"
for r in "\${reasons[@]}"; do echo "- $r"; done
exit 0
`;

/** Dormant schedule for a Local pulse agent loop: its gate trigger starts it on demand. */
export const DORMANT_CRON = "0 3 1 1 *";

export const LOCAL_TRIGGER_SCRIPT = `#!/usr/bin/env bash
# Project Owner: free gate for a Local pulse.
# A Local Cloudroom loop runs an agent or a script, not both. So the Local pulse is two loops:
#   1. "Owner pulse: <slug>"      agent loop, dormant schedule (started on demand by this script)
#   2. "Owner pulse gate: <slug>" script loop on the real schedule, running this file (no model cost)
# It runs the owner gate in the project checkout and starts the agent pulse only when the gate
# prints something, and never while a pulse run is still going.
# Env (set with --env-json): OWNER_CHECKOUT (project checkout path), OWNER_PULSE_LOOP (agent loop id).
# Always exits 0: three failing exits in a row would pause the loop.

CHECKOUT="\${OWNER_CHECKOUT:-}"
PULSE="\${OWNER_PULSE_LOOP:-}"
if [ -z "$CHECKOUT" ] || [ -z "$PULSE" ]; then echo "gate trigger: OWNER_CHECKOUT and OWNER_PULSE_LOOP must be set"; exit 0; fi
cd "$CHECKOUT" 2>/dev/null || { echo "gate trigger: checkout $CHECKOUT not found"; exit 0; }
CLI="\${ROOM_CLI:-room-cli}"
PROJECT_ARGS=()
[ -n "\${ROOM_PROJECT_ID:-}" ] && PROJECT_ARGS=(--project "$ROOM_PROJECT_ID")

out="$(bash .cloudroom/owner/gate.sh 2>&1)"
if [ -z "$out" ]; then echo "gate: nothing to do"; exit 0; fi
echo "$out"

if "$CLI" loop runs "$PULSE" "\${PROJECT_ARGS[@]}" --limit 1 --json 2>/dev/null | grep -qE '"status"[[:space:]]*:[[:space:]]*"(running|queued|starting)"'; then
  echo "gate trigger: a pulse is still running, not starting another"
  exit 0
fi
"$CLI" loop run "$PULSE" "\${PROJECT_ARGS[@]}" 2>&1 | tail -1
exit 0
`;
