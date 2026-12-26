# Converge, ship, retro, close

Sources: spec-kit converge, frankbria's dual-condition exit, Superpowers verification-before-completion, gstack ship and land-and-deploy, compound engineering, OpenSpec archive, and gstack learnings and retro.

## The verification iron law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE.
If you haven't run the check in this pulse, you can't say it passes.
```

| Claim | Evidence required |
|---|---|
| Tests pass | A fresh run with 0 failures and its exit code |
| Build works | Exit 0 from the real build, not the linter |
| Bug fixed | The original symptom no longer happens |
| Worker finished | The diff exists and its checks are green, not "the worker said so" |
| Requirement met | Its acceptance check passes, item by item |
| It works for users | Used for real: a browser session, a deploy URL, a screenshot |

"Should", "probably" and "seems to" in your own report mean you haven't verified.

## Converge (when every story passes)

1. A fresh subagent compares the real product, not the ledger, against the charter's Definition of finished, SPEC.md, and every acceptance check. It lists the gaps.
2. Sort every finding before acting on it:
   - **Gap**: a Definition-of-finished item or acceptance check that fails on the real product, or a Critical or Important defect (wrong output, a crash, a hang, a security or data issue). Each gap becomes a new story (`status: todo`, `passes: false`).
   - **Polish**: the product passes, but it could read or work nicer (better picks, wording, ordering). In `hold` and `reduction` modes, polish goes to Later with one line each. In `selective` mode, it's a Taste ruling. Only in `expansion` mode does it become a story.
   Never let polish keep the project in converge.
3. Build those stories, then converge again. Repeat until a converge pass finds no new gaps. Log "Converged" with the date in the pulse log.
4. At most 3 converge rounds. If round 3 still finds real gaps, the spec is the problem. Run plan mode on it, and report "at risk" if the deadline is in danger.

## Done takes three conditions

1. You declare it,
2. the ledger shows every story passing with evidence, the latest converge pass found nothing new, and CI is green on the base branch, and
3. a **fresh-eyes reviewer** that sees only the charter and the deliverable judges it the way the user would ("would Justin be happy holding this?") and finds no real issue.

The fresh-eyes review gets at most 2 rounds. Sort its findings like converge findings: fix real gaps, and send polish to Later. If it still says "not yet" only on taste after round 2, stop. Put its remaining concerns in the done report as rulings the user may want to revisit, so the user decides. A taste-only reviewer must never hold the project open.

The gate enforces condition 2. If `status: done` while stories are still not passing, it wakes the owner with "done claimed but…".

## Ship

Within Authority, and with the one approval you prepared if shipping is Gated:

- Use the three landing questions (`references/workers.md`) for the final merge.
- Version, changelog, docs (Tech writer).
- Deploy, then run a canary check matched to the diff. Have a revert path ready (`git revert` of the merge, or a revert PR when the branch is protected).
- Verify it in real use: the deployed URL, the installed app, the delivered file, in the hands of whoever uses it.

## "Are we done?"

Answer with the true state in one line, keeping the two meanings apart: **built** (every story passes and the latest converge pass found nothing new) versus **done** (shipped and verified in real use). For example: "Built and converged; shipping is waiting on your yes for the deploy." Never answer "done" to mean "built".

## Report

What was built, with evidence (links, screenshots, `.cloudroom/artifacts`), the milestones hit, the rulings the user may want to revisit (from the Decisions log: Taste rulings at 7/10 confidence or below, and every owner-default), what was cut and why, and the Later list. Then set `status: done` and `phase: done` (the gate drops to a daily check-in), and ask one question: close, or continue with the next milestones (propose them from Later).

## Retro and compounding (at done, and weekly on long projects)

- **Lessons**: append to `MEMORY.md` anything that would save 5+ minutes next time. Tag each one with `type` (pattern, pitfall, preference, architecture, operational), `confidence` 1-10, and `source` (observed, inferred, user-stated). At each retro, lower observed and inferred lessons by 1 point per 30 days without reconfirmation, and remove any that point at files that no longer exist.
- **Project instructions**: patterns every future agent in this repo needs go to `AGENTS.md` / `CLAUDE.md`, where every agent reads them automatically.
- **Living spec**: merge what was actually built into SPEC.md (and the repo's docs), so the next project starts from the truth.
- **Numbers**: stories done, PRs merged vs discarded, fix rounds, rulings made vs overridden (calibration, see `references/judgment.md`), user questions asked, spend.
- **The owner itself**: if the same owner failure happened twice (a stall, a wrong ask, a missed check), write it up as a proposed change to this skill in the report. Don't edit the shared skill from inside a project.

## Close

Delete the pulse, inbox and worker loops (`room-cli loop delete <id> --project "$ROOM_PROJECT_ID" --yes`; `--cloud` ids need no `--project`), set `status: closed`, and commit `.cloudroom/owner/`.
