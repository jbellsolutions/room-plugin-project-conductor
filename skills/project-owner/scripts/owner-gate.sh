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
#   -->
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
  # Low cadence while waiting for "close or continue".
  [ "$quiet_h" -ge 24 ] && reasons+=("done: daily check-in on close-or-continue")
else
  [ "$inflight" -gt 0 ] && reasons+=("$inflight item(s) in flight")
  [ "$decide" -gt 0 ] && [ "$now" -ge "$decide" ] && reasons+=("a parked question passed its decide-by")
  [ -n "$head" ] && [ -n "$last_head" ] && [ "$head" != "$last_head" ] && reasons+=("repo changed since last pulse")
  [ "$quiet_h" -ge "$quiet_max" ] && reasons+=("quiet for ${quiet_h}h (max ${quiet_max}h)")
  [ "$deadline" -gt 0 ] && [ $(( deadline - now )) -le 172800 ] && reasons+=("inside the final 48h")
  [ "$last" -eq 0 ] && reasons+=("first pulse")
fi

[ ${#reasons[@]} -eq 0 ] && exit 0

hours_left="unknown"
[ "$deadline" -gt 0 ] && hours_left=$(( (deadline - now) / 3600 ))
echo "GATE: run the pulse. status=$status hours_to_deadline=$hours_left last_pulse=$([ "$last" -gt 0 ] && echo "${quiet_h}h_ago" || echo never) head=${head:0:7}"
for r in "${reasons[@]}"; do echo "- $r"; done
exit 0
