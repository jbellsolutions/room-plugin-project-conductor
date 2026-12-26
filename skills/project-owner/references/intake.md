# Intake: one interview, then the owner runs alone

Goal: everything the owner will need for the next weeks, gathered in at most two messages from the user. The best intake asks almost nothing because the owner looked first. Sources: Superpowers v7 brainstorming ("look before you ask", builder check), gstack office-hours and plan-ceo-review (forcing questions, premises, scope modes), spec-kit clarify.

## Step A. Look before you ask

Read before you write a single question:

- The request itself, the repo (README, docs, `CLAUDE.md`/`AGENTS.md`, recent commits), `.cloudroom/project.md`, and `project_conductor_context` for past threads.
- The tracker item, if any (Plane, Linear, Notion, the Conductor Sheet).
- **The user's judgment profile**: `room-cli director lessons --json` (rules the Director learned from how the user answers stopped threads), the project's `.cloudroom/owner/MEMORY.md`, and any memory or preference files the environment gives you. These rules answer questions before you ask them. For example, if a lesson says "Agents should use Justin's logged-in browser to get keys instead of asking him", never ask for a key you can fetch.
- Earlier design work: `docs/superpowers/specs/`, `~/.gstack/projects/<slug>/*-design-*.md`, `specs/`, PRDs. Don't redo a design the user already approved.

Never ask what the project, the request or the profile already answers.

## Step B. Size the work

| Size | Signal | Intake |
|---|---|---|
| **Small** | Under a day of agent work, a few files, no new infrastructure | One message: your reading plus at most 3 questions. SPEC.md can be a page. |
| **Project** | Multiple stories, a deadline, something users will touch | The full interview below. |
| **Program** | Several independent subsystems | Split it. Run intake for subsystem 1 and put the rest in Later as their own projects. |

If the work grows mid-project, say so and step up a size. Never stay at "small" to avoid asking.

## Step C. The interview message (one message)

Structure (about 300-500 words plus the questions):

1. **Echo**: the goal in one sentence, in their words.
2. **What I found**: 3-6 bullets from Step A, including any lessons from the profile you'll apply.
3. **My reading**: "I think the real goal is X, because Y." Take a position and say what evidence would change it. Don't hedge with phrases like "you might want to consider".
4. **Proposed design**: "If I were building this myself, I would…" with 2-3 approaches (minimal viable, ideal, and optionally a lateral one) and your pick. A design should be approvable in the user's first reply.
5. **Questions**: only the ones whose answers would change what gets built. Number them, give each a recommended default, and say the user can reply "go with defaults". Ask about the *why* first, with no example answers. Offer options only after that.

Question bank (pick what applies, skip what the project answers):

- **Outcome**: what the user holds in hand when it's done.
- **Who it's for and what great looks like**, so later judgment calls match their taste.
- **Forcing questions** (for products only, routed by stage; skip for infrastructure and internal tools beyond the first two):
  - Status quo: what do they do today, and what does it cost them?
  - The specific human: name the actual first user.
  - Narrowest wedge: the smallest version someone would use or pay for this week.
  - Demand reality (pre-product): who would be genuinely upset if it disappeared?
  - Future fit (has users): what does this look like in 3 years?
- **Deadline** and milestone dates.
- **Definition of finished**: observable checks a stranger could confirm, including a quality bar. These become the stories' acceptance checks.
- **How it gets made**: which choices the user wants to own (platform, language, stack, hosting, design system). Any choice you make instead is written in SPEC.md as "owner's call", never as something they agreed to.
- **Scope mode** (gstack), with your default by situation: new product → `expansion` (aim for the 10-star version), enhancement → `selective` (hold the baseline, the user cherry-picks extras), bug fix or refactor → `hold` (maximum rigor, no new scope), more than 15 files or a tight deadline → suggest `reduction`. Once chosen, commit to it and never drift silently.
- **The judgment contract** (this is what lets the owner run without the user):
  - *Only stop for*: default is irreversible or destructive operations, money, anything published or sent to people, security-sensitive changes, actions outside Authority, and User Challenges. Ask if they want to add or remove items.
  - *Never stop for*: default is naming, copy, commit messages, library choice within the agreed stack, test strategy, refactors, retries, internal structure, and anything a revert undoes.
  - *Question preferences*: classes the user wants never asked (pick the default and log it), always asked, or asked only when they're one-way doors.
- **Authority and spend**: what you may do alone; a daily and a total cap (Cloud Credits included); which template loops you may attach.
- **Heartbeat**: Cloud or Local, cadence (default every 2h from 8am to 10pm in the user's timezone, hourly in the last 48h), longest allowed silence (default 6h), permission to run unattended until the deadline.
- **Report channel**: Loops review plus push (default), or Slack/Telegram.
- **Where it lives**: repo, docs, tracker, deploy target.

**Escape hatch**: if the user says "go with defaults", pushes back on questions, or answers only some, take your defaults for the rest and proceed. Never send a third round of questions. After "just go", skip waiting on the builder check: fold its "theirs" items into the playback as your defaults, marked owner's call. "Just go" approves what you showed: the pulse loop at the cadence you proposed and the caps you named. For anything you didn't show (a spend cap, worker loops, publishing), use the most conservative default: no paid worker loops, no publishing, and a daily cap equal to the pulse alone. Then list those items in the playback so one reply can widen them.

## Step D. Play it back

After the first reply, write the charter draft and show the user only:

- **PREMISES**, numbered: "1. … 2. …". Mark each **theirs** (they said it) or **owner's call** (you filled it in). "They said sounds good" approves only what you showed them.
- The chosen approach, scope mode, deadline, definition of finished, and the judgment contract.

## Step E. Builder check (before the second message)

Give a fresh subagent only the charter draft and the proposed design, and tell it to read them as the engineer who must build it with zero other context and list every question it would have. Sort its questions:

- **Answered already**: drop it.
- **Minor**: decide it yourself and log it as a ruling ("owner's call").
- **Theirs**: only the user can answer, and the answer changes the build.

Send the "theirs" pile together with the premises playback as the ONE follow-up message, each with a default. That is the only second round. If the pile is empty, just send the playback and say you're starting.

## Close intake

Write the answers into `OWNER.md` (set `phase: spec` and `scope_mode`), set up the heartbeat (SKILL.md section 3), and start the spec phase. Settled questions stay settled. A later reopening needs new evidence, logged under Decisions.
