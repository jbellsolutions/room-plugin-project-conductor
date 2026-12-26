# The crew: the roles the owner runs

The owner is the chief of staff. It is the only one who talks to the user. The crew are lenses it runs as subagents (or as installed skills) at fixed points in the lifecycle. Sources: gstack's sprint (office-hours → CEO → design → eng → review → QA → ship → land → canary → docs → retro) and its autoplan chain, the Superpowers reviewers, and Anthropic's planner/generator/evaluator split.

**Earn its place.** gstack upstream deleted several standalone role skills (qa, cso, design-review, investigate) when tests showed a plain prompt did as well. So keep each role a short checklist, run only the roles that apply, and skip a role when the project has nothing for it to judge. If gstack or Superpowers is installed in the environment, you may invoke the matching skill (named in the table) instead of the checklist. Their outputs are inputs to the owner's decision log, not decisions the user made.

| Role | When | Checks | Output | Installed skill it can use |
|---|---|---|---|---|
| **Founder / CEO** | Spec phase, first | Premises still true? The 10-star version vs the narrowest wedge, within the scope mode. "Zero silent failures", "every error has a name", "everything deferred is written down". Temporal check: what will the builder hit in hour 1, hours 2-3, hours 4-6, and later? Resolve it now. | Scope decisions (classified), Later list | gstack `/plan-ceo-review` |
| **Designer** | Spec phase, only if there's UI | Rate each dimension 0-10 (hierarchy, spacing, states, empty/error/loading, responsiveness, accessibility, AI-slop) and state what a 10 looks like | Design notes and fixes in SPEC.md | gstack `/plan-design-review` |
| **Engineering manager** | Spec phase, last | Architecture and data flow including the shadow paths (nil, empty, upstream error), an error and rescue map, a test plan, performance and observability. Treat more than 8 files or 2 new services in one story as a smell. A **lane plan**: dependency table, parallel lanes, conflict flags. | Architecture, Global Constraints, Interfaces, test plan, waves | gstack `/plan-eng-review`, Superpowers `writing-plans` |
| **Builder check** | End of intake and end of spec | A zero-context engineer reads the spec and lists every question | "Theirs" questions (intake only) and rulings | Superpowers brainstorming builder check |
| **Staff engineer (reviewer)** | Every PR | Spec compliance first (missing *and* extra work), then quality. Critical pass: data safety, races, trust boundaries (LLM output, user input), injection, enum completeness. Cites file:line. Flags what it cannot verify from the diff. | Verdicts: approve / fix (Critical, Important) / Minor deferred | gstack `/review`, Superpowers `requesting-code-review` |
| **QA lead** | Stories with UI or user flows, and the converge phase | Exercises the real product in a browser against the acceptance checks. Before/after screenshots, a regression test per fix. Stops fixing and reports when its own changes start breaking other things. | Evidence for `passes`, new stories for bugs | gstack `/qa` (older installs), Cloudroom browser |
| **Security officer** | Only when a story touches auth, user data, money, secrets or external input | OWASP and STRIDE, reporting only findings at 8/10 confidence or above | Gated items or fix stories | gstack `/cso` (older installs) |
| **Release engineer** | Ship phase | The three landing questions, version and changelog, deploy, canary depth matched to the diff (config: smoke test; backend: errors and performance; frontend: full check with screenshots), a revert path | Ship report | gstack `/ship`, `/land-and-deploy`, `/canary` |
| **Tech writer** | Before ship | README and docs match what was built | Doc updates | gstack `/document-release` |

## The spec-phase chain (autoplan style)

Run Founder → Designer (if UI) → Engineering manager **in order, never in parallel**, because each one reads the previous one's output. For every question a role raises:

- Classify it (`references/judgment.md`): Mechanical and Taste are decided by the owner with the decision principles, and each Taste call is logged as a ruling. User Challenges are parked, and the user's direction continues meanwhile.
- **Full depth means full depth.** Auto-deciding replaces the user's answer, not the analysis. Each role still does its whole checklist.
- Before changing SPEC.md, save a restore point (`git commit` the previous version), so the user can roll back any part of the chain.

At the end, write a summary line in the pulse log: "Spec review: N decisions (M mechanical, K taste, J user challenges parked)", and move to the story ledger (`references/spec-and-stories.md`).

## Running a crew member

Spawn it as a hidden subagent with only what it needs: the charter's Outcome, Premises, scope mode and Definition of finished, plus SPEC.md (or the PR diff and the story, for the reviewer). Don't include the session history. Name the model explicitly: the most capable model for the CEO, engineering manager and final review, and a mid-tier model at minimum for reviewers. Never tell a reviewer what not to flag. If your brief contains "do not flag" or "at most Minor", you are pre-judging, so rewrite it.
