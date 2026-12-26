#!/usr/bin/env bash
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

F="${OWNER_FILE:-.cloudroom/owner/OWNER.md}"
if [ ! -f "$F" ]; then
  echo "GATE: charter not found at $F. Run the pulse to find or recreate it."
  exit 0
fi

field() { sed -n "/<!-- owner-state/,/-->/p" "$F" | grep -m1 "^$1:" | sed -E "s/^$1:[[:space:]]*//; s/[[:space:]]*#.*$//"; }
num() { v="$(field "$1")"; case "$v" in ''|*[!0-9]*) echo "${2:-0}";; *) echo "$v";; esac; }

now=$(date +%s)
status="$(field status)"; status="${status:-active}"
deadline=$(num deadline_epoch 0)
last=$(num last_pulse_epoch 0)
last_head="$(field last_head)"
inflight=$(num work_in_flight 0)
decide=$(num next_decide_by_epoch 0)
quiet_max=$(num max_quiet_hours 6)
phase="$(field phase)"

# Story ledger counts (grep only, so the gate needs no jq/python in a Cloud sandbox).
S="${STORIES_FILE:-$(dirname "$F")/stories.json}"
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
  [ "$quiet_h" -ge "$quiet_max" ] && reasons+=("quiet for ${quiet_h}h (max ${quiet_max}h)")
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
[ ${#reasons[@]} -eq 0 ] && exit 0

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
echo "GATE: run the pulse. mode=$mode status=$status phase=${phase:-unset} stories=$stories hours_to_deadline=$hours_left last_pulse=$([ "$last" -gt 0 ] && echo "${quiet_h}h_ago" || echo never) head=${head:0:7}"
for r in "${reasons[@]}"; do echo "- $r"; done
exit 0
