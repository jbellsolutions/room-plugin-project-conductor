# Verify and release Project Conductor

Use Node.js 24 for development and a running Cloudroom installation with `room-cli` for bundling and live verification. Install development dependencies with `npm ci`. If you switch Node major versions, run `npm ci` again to rebuild the SQLite binding for that runtime.

## Verification

Run `npm run typecheck`, `npm test`, and `npm run build`. GitHub Actions runs the type check and automated suite on each push and pull request.

The suite exercises real SQLite state and the Cloudroom SDK harness. It covers RPC input validation, CLI status and scaffolding, settings overrides, artifact round-trips, command rendering, project-scoped run lookup, planning and task limits, synthesis, hidden thread cleanup, and worker failures. The harness stubs model threads and workspace filesystem access.

For a live smoke test, use a disposable Cloudroom project with a writable source and a working default model. Confirm the loaded version with `room-cli plugin list`.

1. Run `room-cli project-conductor init` twice. Verify that the second call preserves the project files.
2. Write, list, and read a nested text artifact. Render a saved command without passing `--run`.
3. Set `autoLoops` and `directorEscalation` to `false` in the smoke project's settings. Use a brief with one visible task, one hidden check, and a concrete expected output. Run it with `--wait` and inspect both task statuses and the final evidence.
4. Open the Project Conductor panel and check that it shows the same result. The panel's completion state means synthesis finished. Inspect task statuses to determine whether all tasks succeeded.

For integration changes, exercise Google sync with disposable linked Docs and Sheets, loops with a temporary schedule, and Director escalation with an authorized test recipient. Hooks execute local Bash scripts when their events fire. Run them only from a trusted project source. Use project settings to disable integrations that should have no side effects during a smoke test.

## Publication

1. Bump the package and lockfile versions together, and update the changelog.
2. Complete the release checks on the exact source to be tagged. Push the source to GitHub and create an immutable `vX.Y.Z` tag.
3. Create the GitHub Release and attach an archive containing `project-orchestrator/SKILL.md`. The full directory can also be copied from the tagged source.
4. Run `room-cli plugin publish` from the release checkout to publish the same version to the Cloudroom Plugins page. A signed-in Cloudroom account and ownership of the store entry are required.
5. Verify the GitHub Release, its skill asset, and the Cloudroom listing. Publish fixes under a new version so existing installs can continue to resolve the original tag.
