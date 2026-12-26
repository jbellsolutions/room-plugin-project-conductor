# Workers: one fresh agent per story, a PR each, merge or discard

Sources: Superpowers subagent-driven development (fresh worker per task, brief and report files, four statuses, a skeptical reviewer, a fix loop with model escalation), continuous-claude (PR per iteration, CI, then merge or discard), gstack (fix-first review, WTF-likelihood, 3-strike rule, finish before you start), frankbria's ralph (circuit breakers).

## Dispatch

One worker per ready story, in its own worktree (`project_conductor_spawn` with `worktree: true`, or `project_conductor_run`), on branch `owner/<story-id>`. Write the brief to `.cloudroom/owner/briefs/<story-id>.md` and point the worker at it. The brief describes one story, never the session's history:

```
# Brief <story-id>: <title>
Where it fits: <one line: milestone, what comes before and after>
Outcome: <what exists when you're done>
Acceptance checks: <copied from stories.json, each with its command>
Global Constraints: <copied verbatim from SPEC.md>
Interfaces: Consumes <exact signatures from earlier stories> / Produces <exact signatures later stories rely on>
Files you own: <paths>        Do not change: <paths or areas>
Rulings already made: <the ones that affect this story>
How to work: write a failing test first, then make it pass; the project's whole suite defines green.
Finish: open a PR to <base> titled "<story-id>: <title>", then write your report to
.cloudroom/owner/reports/<story-id>.md with status DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED,
the commands you ran with their exit codes, and anything you could not do.
It is always OK to say BLOCKED or "this is too hard for me". Bad work is worse than no work.
```

Name the model for every dispatch (`project_conductor_spawn` takes `model` and `reasoning`; without the plugin, `room-cli thread spawn --model <id>`), using real ids from `room-cli provider models <provider>`: the cheapest tier that can do it when the spec pins everything down, a mid tier for anything with judgment, and the most capable tier for hard stories and final reviews. Workers don't spawn their own subagents.

**Finish before you start**: don't dispatch new stories while more than 3 finished PRs are waiting for review or merge. Clear the review queue first.

## Handling a worker's status

| Status | Owner's move |
|---|---|
| DONE | Send to review. A report missing the required commands and exit codes is not DONE: treat it as DONE_WITH_CONCERNS and bounce it for evidence, or verify it yourself |
| DONE_WITH_CONCERNS | Read the concerns. Fix the brief or rule on them, then review |
| NEEDS_CONTEXT | Answer from the spec, charter or repo, and resume the same worker. Ask the user only if the answer is "theirs" (`references/judgment.md`) |
| BLOCKED | In this order: more context, a stronger model, split the story, or rule on the blocker. Never re-run the same model on the same brief unchanged |
| Silent or stalled past two pulses | Check its thread. Nudge once, then take it over or re-dispatch with a fresh worker |

**No GitHub remote** (a Local-only repo): a "PR" is the branch `owner/<story-id>`. Review `git diff main...owner/<story-id>`, run the checks on that branch's head commit, and land it with `git merge --no-ff` on main in the checkout. Use the same three landing questions.

## Review (every PR)

A fresh, read-only reviewer subagent gets the brief, the worker's report and the PR diff. Give it the diff and the branch name, not the worker's worktree path, which Cloudroom can refuse. It can read any file with `git show owner/<story-id>:<path>` from the checkout. To run the reviewer inside the worker's worktree, pass that environment's id (`room-cli thread show <worker> --json`). It is told the worker may have finished suspiciously fast and its report is not to be trusted. It verifies by reading code and running the checks. It judges spec compliance first (anything missing *and* anything extra), then quality (the Staff engineer checklist in `references/crew.md`). Every finding cites file:line and a severity (Critical, Important, Minor), and it marks what it cannot verify from the diff. The owner checks those items itself.

**Fix-first**: the worker fixes mechanical findings without asking (dead code, N+1 queries, stale comments, magic numbers). Security, races, design changes, fixes over ~20 lines and anything that removes functionality go back as Critical or Important, and never get waved through.

## Fix loop

- Rounds 1-3: the same worker fixes, then a scoped re-review.
- Rounds 4-5: a fresh worker on a stronger model takes it over ("you own it now").
- Order matters: 3 failed attempts at the *same* root cause stop the loop even before round 4. Rounds 4-5 are for findings with different causes.
- After round 5, or after 3 failed attempts at the same root cause: stop fixing. The story's plan is wrong, so switch it to plan mode (`references/spec-and-stories.md`), or rule on the smallest change that unblocks it, and log it. Never fix findings yourself in the owner's session while a worker owns the story. Running checks yourself is verification, not fixing, and it's always allowed.
- Minor findings go to the PR description as deferred and are fed to the final review.

## Merge or discard

When review is clean, answer the **three landing questions**:

1. Did the required tests and checks pass on this exact commit (`gh pr checks`)?
2. Can the change be undone, including its effect on users and data, not just the code?
3. If it can delete data, leak something or move money, did a reviewer focused on that risk approve it?

If the checks can't finish within this pulse, leave `passes: false`, note "verification pending" in the story, and report `acted` with `--next 15m`.

All yes, and merging is within Authority: merge, re-run the suite on main after the merge, record the evidence in the story, set `passes: true` and `status: passed`. Any no: hold it (Gated, if the user must decide), or **discard**. Close the PR, write why it failed in the story's `blocked_reason` and in the next brief, and re-dispatch, so the retry tries something different.

## Circuit breakers (per story and per pulse)

- The same error 3 times in a row, or no diff after two pulses: stop that worker and change strategy.
- The worker's fixes start breaking unrelated things (reverts piling up, edits outside its files): stop it, report, and re-plan the story.
- More than 8 workers, or the daily spend cap reached: dispatch nothing new this pulse.
- A provider outage or rate limit: report `failed` with `--next 30m` and let the gate's backoff handle it. Don't spin.
