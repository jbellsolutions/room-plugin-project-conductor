# Spec and story ledger

Sources: Superpowers writing-plans (Global Constraints, Interfaces, Review Focus, "one reasonable thing" steps), spec-kit (clarify, checklist, analyze), snarktank/ralph (`prd.json` stories with `passes`), beads (ready queue, claims, hash ids), Kiro and GSD (dependency waves, each task fitting one fresh context), and Anthropic's long-running harness (every criterion fails by default until evidence is opened).

## SPEC.md

Written in the spec phase from the intake and the crew chain. Its reader is a capable engineer who has never seen this codebase or this conversation. What they can't know is what you decided, so the spec records decisions, not code.

```
# Spec: <project>
Goal: <one sentence>         Scope mode: <mode>        Charter: .cloudroom/owner/OWNER.md
Architecture: <5-10 lines>   Tech stack: <with "theirs" / "owner's call" on each choice>

## Global Constraints
<exact values every story must respect, copied verbatim: versions, limits, naming, API shapes, style rules>

## Interfaces
<every boundary between stories: exact signatures, schemas, routes, events>

## Review Focus
<up to 5 risks the spec implies but no test covers yet; each is pinned by a check in the story that owns it>

## Test plan
<how each part is verified: unit, integration, browser, real-use>

## Deferred
<everything cut or postponed, also in the charter's Later list>
```

A spec longer than the code it describes has written the code. "TBD", "handle edge cases" and "add appropriate validation" are the opposite failure. Replace them with the actual decision.

## Requirements checklist and consistency pass (before any story is built)

1. **Checklist** ("unit tests for the requirements"): for each item in the Definition of finished, write the observable check that proves it. Any item without a check is not finished being specified. Fix it now, or ask the user only if it's "theirs".
2. **Analyze** (read-only): every Definition-of-finished item maps to at least one story; every story maps back to an item or a milestone (anything else goes to Later); interfaces match on both sides; and stories don't contradict the Global Constraints.
3. **Pre-flight conflict scan**: a table with one row per pair of stories that share a file or an interface, saying how the conflict is avoided (ordering, a shared interface story first, or one owner per file). "The scan is clean" without the rows is not a scan you ran. Log the resolutions as rulings.

## stories.json

```json
{
  "project": "<slug>",
  "updated": "<ISO time>",
  "stories": [
    {
      "id": "s-7f3a",
      "title": "User can sign in with email link",
      "milestone": "M1 private beta",
      "wave": 1,
      "deps": ["s-1c2d"],
      "files": ["app/auth/*", "lib/mail.ts"],
      "acceptance": [
        {"check": "Unit: magic-link token expires after 15m", "command": "npm test -- auth"},
        {"check": "Browser: sign-in flow works on the staging URL", "command": ""}
      ],
      "status": "todo",
      "passes": false,
      "evidence": "",
      "assignee": "",
      "pr": "",
      "attempts": 0,
      "blocked_reason": ""
    }
  ]
}
```

Rules:

- **Default fail.** `passes` starts `false` and flips to `true` only when the owner has seen fresh evidence for every acceptance check: command and exit code, a PR with green checks, a screenshot or URL. Record the evidence in `evidence`. A worker never edits `passes`.
- **Status** is `todo | claimed | in_review | passed | blocked | waiting`. Use `waiting` when a dependency is blocked or a parked question gates the story. The gate counts `todo` stories as ready work, so keep this field true.
- **Size**: one story fits one fresh worker context and carries its own test cycle. If it doesn't, split it.
- **Ids** are short hashes (`s-` plus 4 hex), so branches and worktrees never collide.
- **Ready** means status `todo` and every dependency `passed`. Claim a story (`status: claimed`, `assignee: <run id>`) before dispatching it.
- **Waves**: number stories by dependency depth. A wave's stories run in parallel, and waves run in order. Shared interfaces and scaffolding come in wave 0.
- **Keep it valid JSON with each key on its own line** (pretty-printed). The gate counts fields with grep.
- When a story is finished, also tick its milestone in the charter and close its tracker item with the evidence link.

## Plan mode (regenerating, not patching)

Switch a story, or the whole plan, back to planning when: a story was blocked twice, three fixes failed on it, an answer arrived that changes the build, or the spec changed. Re-run the Engineering manager on the affected part, rewrite those stories (new ids if they change shape), re-run the conflict scan for them, and log why in Decisions.
