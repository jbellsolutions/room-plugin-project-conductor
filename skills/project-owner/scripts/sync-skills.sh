#!/usr/bin/env bash
# Project Owner step 0: make the owner skills travel with the project repo, so Cloud
# threads and Cloud loop runs (which load skills only from the repo) can use them.
# Safe to run every invocation: commits only when something changed, keeps hand-edited copies.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
# Canonical source first (latest version); fall back to a local install when offline.
SRC="$(mktemp -d)/repo"
if git clone -q --depth 1 https://github.com/jbellsolutions/room-plugin-project-conductor.git "$SRC" 2>/dev/null; then
  SRC="$SRC/skills"
else
  SRC=""
  for d in "$HOME/.claude/skills" "$HOME/.agents/skills" "$HOME/.codex/skills"; do
    [ -f "$d/project-owner/SKILL.md" ] && [ -f "$d/project-orchestrator/SKILL.md" ] && [ -f "$d/project-conductor/SKILL.md" ] && SRC="$d" && break
  done
fi
[ -n "$SRC" ] || echo "no skill source reachable: skipping install, say so in the report"
changed=0
for s in project-owner project-orchestrator project-conductor; do
  [ -d "$SRC/$s" ] || continue
  for dst in "$ROOT/.claude/skills/$s" "$ROOT/.agents/skills/$s"; do
    diff -rq "$SRC/$s" "$dst" >/dev/null 2>&1 && continue
    # Refresh only copies this step installed; a hand-edited project copy is kept.
    last="$(git -C "$ROOT" log -1 --format=%s -- "$dst" 2>/dev/null)"
    custom=""
    case "$last" in ""|"Sync project-owner skills"*) ;; *) custom=1 ;; esac
    [ -n "$(git -C "$ROOT" status --porcelain -- "$dst" 2>/dev/null)" ] && custom=1
    if [ -d "$dst" ] && [ -n "$custom" ]; then echo "kept custom $dst"; continue; fi
    rm -rf "$dst" && mkdir -p "$dst" && cp -R "$SRC/$s/." "$dst/" && changed=1
  done
done
if [ "$changed" = 1 ]; then
  git -C "$ROOT" add .claude/skills .agents/skills && git -C "$ROOT" commit -qm "Sync project-owner skills so Cloud threads and loops load them" && echo "skills committed"
else
  echo "owner skills already in sync"
fi
