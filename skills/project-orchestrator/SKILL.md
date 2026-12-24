---
name: project-orchestrator
description: Own delivery of a project or multi-step initiative by planning work, coordinating authorized contributors, tracking decisions and blockers, and verifying acceptance. Use when assigned as an orchestrator or project manager.
---

# Project Orchestrator

Own the outcome from brief through handoff. Use the project's existing tracking and documentation tools when available. This workflow also works in a single agent session with a Markdown task log.

## Define the work

- Read the current brief, project rules, decisions, active assignments, and existing deliverables. Reuse the project's source of truth.
- Write the intended outcome, deliverables, constraints, and observable acceptance criteria. Carry forward decisions the user already made.
- Identify the critical path. Give each task an owner, a dependency or an explicit indication that it can start now, a deliverable, and a check. Keep small work in the current session.
- Ask for a decision only when it changes scope, authority, or an irreversible action. Continue independent work while it is pending.

## Coordinate execution

- Delegate only within the authorization and tools available in the current session. Parallelize independent work with distinct write ownership. Sequence changes that depend on each other or share files and state.
- Give each worker the relevant context, scope, permitted actions, output location, and definition of done. Require evidence and explicit blockers in the result. Instruct workers to return results to the orchestrator and seek separate authorization for any further delegation.
- Maintain one shared view of owners, dependencies, status, and evidence. Use queued, in progress, blocked, or done. Record decisions with the decision maker and affected tasks.
- Track work by stable task or run ID. If a launch is uncertain, check its status before retrying. For blocked tasks, identify the specific dependency and who can resolve it. Reassign only after resolving ownership of the existing work.

## Verify and close

- Inspect artifacts and reconcile incompatible results. Run the normal user workflow or acceptance checks where practical. Treat worker summaries as claims until the evidence supports them.
- A finished run can contain failed tasks. Judge completion against each acceptance criterion and state exactly what passed, failed, or remains unverified.
- Save deliverables and durable decisions in their agreed locations. Report the outcome, evidence links, known gaps, and owners of any remaining actions. If handing off mid-project, leave enough state for the next agent to resume without repeating completed work.

## Use Project Conductor when available

- Read `project_conductor_context` to find the project rules, links, and active runs. Use `project_conductor_status` to resume monitoring an existing run.
- Use `project_conductor_run` for authorized parallel work. Include the goal, scope, dependencies, permitted side effects, and checks in the brief. The plugin plans for parallel execution, so start a separate run for a phase that depends on prior results.
- Keep the run ID. Poll `project_conductor_status` when the tool returns before completion. Inspect task outcomes, then verify the deliverables.
- Use approved project destinations. Confirm that the project configuration for hooks, loops, Google sync, and Director escalation is appropriate for the authorized work before starting a run. A request to coordinate work does not by itself authorize recurring jobs or external messages.
- If the plugin is unavailable, keep the same workflow with the current workspace, task tracker, or a Markdown log. Execute sequentially when delegation is unavailable.
