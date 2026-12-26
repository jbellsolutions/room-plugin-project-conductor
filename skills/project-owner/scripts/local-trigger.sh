#!/usr/bin/env bash
# Project Owner: free gate for a Local pulse.
# A Local Cloudroom loop runs an agent or a script, not both. So the Local pulse is two loops:
#   1. "Owner pulse: <slug>"      agent loop, dormant schedule (started on demand by this script)
#   2. "Owner pulse gate: <slug>" script loop on the real schedule, running this file (no model cost)
# It runs the owner gate in the project checkout and starts the agent pulse only when the gate
# prints something, and never while a pulse run is still going.
# Env (set with --env-json): OWNER_CHECKOUT (project checkout path), OWNER_PULSE_LOOP (agent loop id).
# Always exits 0: three failing exits in a row would pause the loop.

CHECKOUT="${OWNER_CHECKOUT:-}"
PULSE="${OWNER_PULSE_LOOP:-}"
if [ -z "$CHECKOUT" ] || [ -z "$PULSE" ]; then echo "gate trigger: OWNER_CHECKOUT and OWNER_PULSE_LOOP must be set"; exit 0; fi
cd "$CHECKOUT" 2>/dev/null || { echo "gate trigger: checkout $CHECKOUT not found"; exit 0; }
CLI="${ROOM_CLI:-room-cli}"
PROJECT_ARGS=()
[ -n "${ROOM_PROJECT_ID:-}" ] && PROJECT_ARGS=(--project "$ROOM_PROJECT_ID")

out="$(bash .cloudroom/owner/gate.sh 2>&1)"
if [ -z "$out" ]; then echo "gate: nothing to do"; exit 0; fi
echo "$out"

if "$CLI" loop runs "$PULSE" "${PROJECT_ARGS[@]}" --limit 1 --json 2>/dev/null | grep -qE '"status"[[:space:]]*:[[:space:]]*"(running|queued|starting)"'; then
  echo "gate trigger: a pulse is still running, not starting another"
  exit 0
fi
"$CLI" loop run "$PULSE" "${PROJECT_ARGS[@]}" 2>&1 | tail -1
exit 0
