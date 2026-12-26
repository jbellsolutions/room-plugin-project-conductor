import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { createFakePluginHost, makePluginAgentConfigurationContext, makeThreadResponse } from "@cloudroom-dev/plugin-sdk/testing";
import plugin from "../server.ts";
import { GATE_SCRIPT, LOCAL_TRIGGER_SCRIPT, parseCharter, parseNeedsYouReason } from "../lib/owner-presets.ts";
import { routeSlackText } from "../lib/slack.ts";
import { SYNC_MESSAGE, bundledSkillsDir, ensureOwnerSkills, ensurePushedForCloud } from "../lib/skills-sync.ts";

const projectId = "proj_owner";
const workspace = "/owned";

// A fake `room-cli`: records each call, prints a loop id for create, JSON for show/runs.
function fakeRoomCli(t, { runs = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fake-room-cli-"));
  const log = join(dir, "calls.jsonl");
  const runsFile = join(dir, "runs.json");
  writeFileSync(runsFile, JSON.stringify(runs));
  const bin = join(dir, "room-cli");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
const pf = args.indexOf("--prompt-file");
const prompt = pf >= 0 ? fs.readFileSync(args[pf + 1], "utf8") : null;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, prompt }) + "\\n");
if (args[0] === "loop" && args[1] === "create") {
  const n = fs.readFileSync(${JSON.stringify(log)}, "utf8").trim().split("\\n").filter((l) => !l.includes('"provider","models"')).length;
  const id = "0000000" + n + "-1111-2222-3333-444444444444";
  console.log("Created loop " + id + (args.includes("--webhook") ? "\\nWebhook URL: https://hooks.example/" + n : ""));
} else if (args[0] === "loop" && args[1] === "list") {
  const lf = ${JSON.stringify(log)} + ".list";
  console.log(fs.existsSync(lf) ? fs.readFileSync(lf, "utf8") : "[]");
} else if (args[0] === "provider" && args[1] === "models") {
  console.log(JSON.stringify([{ id: "claude-haiku-9", isDefault: false }, { id: "claude-opus-9", isDefault: true }]));
} else if (args[0] === "loop" && args[1] === "show") {
  console.log(JSON.stringify({ id: args[2], enabled: true, next_run_at: "2027-01-04T14:00:00Z", last_run_at: null }));
} else if (args[0] === "loop" && args[1] === "runs") {
  const runs = JSON.parse(fs.readFileSync(${JSON.stringify(runsFile)}, "utf8"));
  console.log(JSON.stringify(Array.isArray(runs) ? runs : runs[args[2]] ?? []));
} else {
  console.log("ok");
}
`,
  );
  chmodSync(bin, 0o755);
  const prev = process.env.ROOM_CLI;
  process.env.ROOM_CLI = bin;
  t.after(() => {
    if (prev === undefined) delete process.env.ROOM_CLI;
    else process.env.ROOM_CLI = prev;
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    calls: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    setRuns: (r) => writeFileSync(runsFile, JSON.stringify(r)),
    setList: (l) => writeFileSync(log + ".list", JSON.stringify(l)),
  };
}

// A real checkout with a bare "origin", so the skills commit and push run for real.
function gitRepo(t, { remote = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), "owner-git-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const g = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const ws = join(base, "work");
  mkdirSync(ws);
  g(ws, "init", "-q", "-b", "main");
  g(ws, "config", "user.email", "test@example.com");
  g(ws, "config", "user.name", "Test");
  writeFileSync(join(ws, "README.md"), "hi\n");
  g(ws, "add", "README.md");
  g(ws, "commit", "-qm", "init");
  const origin = join(base, "origin.git");
  if (remote) {
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    g(ws, "remote", "add", "origin", origin);
    g(ws, "push", "-q", "-u", "origin", "main");
    g(ws, "remote", "set-head", "origin", "main");
  }
  return { ws, origin, base, g, log: (cwd = ws) => g(cwd, "log", "--format=%s").split("\n") };
}

async function setup(t, { gitRemoteUrl = "https://github.com/acme/web.git", runs, ws } = {}) {
  const cli = fakeRoomCli(t, { runs });
  const workspace = ws ?? "/owned";
  const files = new Map([[workspace + "/.cloudroom/project.md", "# Owned project"]]);
  const spawned = [];
  const sent = [];
  const updated = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "project-conductor",
    agentSkillIds: ["project-conductor", "project-owner", "project-orchestrator"],
    sdk: {
      projects: {
        get: async ({ projectId: id }) => ({ id, name: "Web", gitRemoteUrl, sources: id === "proj_personal" ? [] : [{ hostId: "host_test", path: workspace, isDefault: true }] }),
        fileContent: async ({ path }) => read(workspace + "/" + path),
        defaultExecutionOptions: async () => ({ providerId: "claude-code", model: "opus", reasoningLevel: "high" }),
      },
      files: {
        read: async ({ path }) => read(path),
        write: async ({ path, content }) => {
          files.set(path, content);
          if (ws) {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, content);
          }
        },
        listPaths: async () => ({ paths: [] }),
      },
      threads: {
        spawn: async (args) => {
          const id = "thr_" + (spawned.length + 1);
          spawned.push({ id, ...args });
          return makeThreadResponse({ id, projectId: args.projectId });
        },
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, status: "idle" }),
        send: async (args) => {
          sent.push({ threadId: args.threadId, text: args.input[0].text });
          return {};
        },
        update: async (args) => {
          updated.push(args);
          return {};
        },
        defaultExecutionOptions: async () => ({ providerId: "claude-code", model: "opus", reasoningLevel: "high" }),
      },
      threadSections: {
        list: async () => [],
        create: async () => ({ id: "sec_owners", name: "Owners" }),
      },
    },
  });
  function read(path) {
    if (!files.has(path) && ws && existsSync(path)) return { content: readFileSync(path, "utf8"), contentEncoding: "utf8" };
    if (!files.has(path)) throw new Error("No such file: " + path);
    return { content: files.get(path), contentEncoding: "utf8" };
  }
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  const api = harness.behavior;
  const tool = async (name, input, threadId = "thr_1") => {
    const r = await api.callAgentTool(name, input, { threadId, projectId });
    return typeof r === "string" ? r : JSON.stringify(r);
  };
  const create = () => api.callRpc("owner_create", { projectId, name: "Scout", emoji: "🦊", purpose: "Ship the Safari fix" });
  return { api, files, spawned, sent, updated, cli, tool, create };
}

const f = (rel, ws = "/owned") => `${ws}/.cloudroom/owner/${rel}`;

test("creating an Owner writes git-tracked identity, memory and charter, a Home chat in Owners, and Local loops", async (t) => {
  const { create, files, spawned, cli } = await setup(t);
  const r = await create();
  assert.deepEqual(r.errors, []);
  assert.equal(r.homeThreadId, "thr_1");
  assert.deepEqual(JSON.parse(files.get(f("owner.json"))), { name: "Scout", handle: "scout", emoji: "🦊", purpose: "Ship the Safari fix", slackChannels: [] });
  assert.equal(files.get(f("MEMORY.md")), "");
  assert.match(files.get(f("OWNER.md")), /<!-- owner-state/);
  assert.equal(files.get(f("gate.sh")), GATE_SCRIPT);
  assert.equal(spawned[0].sectionId, "sec_owners");
  assert.deepEqual(spawned[0].pluginMetadata, { role: "owner-home", projectId, owner: "scout" });
  assert.match(spawned[0].prompt, /intake interview/);
  // The Home chat runs on the provider's default (strong) model at high effort, marked explicit
  // so the server doesn't swap in the project's remembered (often fast/cheap) default.
  assert.equal(spawned[0].providerId, "claude-code");
  assert.equal(spawned[0].model, "claude-opus-9");
  assert.equal(spawned[0].reasoningLevel, "high");
  assert.equal(spawned[0].executionInputSources.model, "explicit");
  // The Home chat works in the project checkout (where the charter and gate live), not a new worktree.
  assert.deepEqual(spawned[0].environment, { type: "host", hostId: "host_test", workspace: { type: "unmanaged", path: workspace } });

  const creates = cli.calls().filter((c) => c.args[1] === "create");
  assert.deepEqual(creates.map((c) => c.args[c.args.indexOf("--name") + 1]), ["Owner · @scout · look around", "Owner · @scout · memory upkeep"]);
  // Look-around and upkeep need the Owner tools, so they run Local even with a GitHub remote.
  assert.ok(creates.every((c) => !c.args.includes("--cloud") && c.args.includes("--permission-mode")));
  assert.match(creates[0].prompt, /READ ONLY/);
  assert.match(creates[1].prompt, /project_conductor_owner_memory_write/);
});

test("the Home chat gets identity, memory and open items; other threads get a pointer", async (t) => {
  const { api, create, tool } = await setup(t);
  await create();
  await tool("project_conductor_owner_memory_append", { note: "Repo is acme/web" });
  await tool("project_conductor_owner_item_create", { title: "Fix Safari Pay tap" });
  const home = await api.resolveAgentConfiguration(
    makePluginAgentConfigurationContext({ thread: { id: "thr_1" }, project: { id: projectId }, pluginMetadata: { role: "owner-home" } }),
  );
  assert.match(home.instructions, /You are Scout \(@scout\)/);
  assert.match(home.instructions, /Repo is acme\/web/);
  assert.match(home.instructions, /#1 \[in_progress\] Fix Safari Pay tap/);
  assert.ok(home.tools.map((x) => x.name ?? x).includes("project_conductor_owner_ask"));
  assert.ok(home.skills.includes("project-owner"));
  const other = await api.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: { id: "thr_x" }, project: { id: projectId } }));
  assert.match(other.instructions, /This project's Owner is Scout/);
  assert.doesNotMatch(other.instructions, /Repo is acme/);
  const none = await api.resolveAgentConfiguration(makePluginAgentConfigurationContext({ thread: { id: "thr_y" }, project: { id: "proj_other" } }));
  assert.deepEqual(none.tools.map((x) => x.name ?? x).filter((n) => n.includes("owner")), ["project_conductor_owner_setup"]);
});

test("ask_user becomes a Needs you card; a one-tap answer returns to the asking chat and the sidebar title shows the count", async (t) => {
  const { api, create, tool, sent, updated } = await setup(t);
  await create();
  await tool("project_conductor_owner_ask", { question: "Ship behind a flag?", options: ["Flag", "Everyone"], title: "Safari fix rollout" }, "thr_ask");
  let st = await api.callRpc("owner_state", { projectId });
  const card = st.owner.items.find((i) => i.status === "needs_you");
  assert.deepEqual([card.question, card.options, card.threadId], ["Ship behind a flag?", ["Flag", "Everyone"], "thr_ask"]);
  assert.equal(st.owner.needsYou, 1);
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(updated.at(-1).title, "🦊 Scout · 1 needs you");

  await api.callRpc("owner_answer", { itemId: card.id, answer: "Flag" });
  assert.deepEqual(sent.at(-1), { threadId: "thr_ask", text: '[Answer to #1 "Safari fix rollout"] Flag' });
  st = await api.callRpc("owner_state", { projectId });
  assert.equal(st.owner.items[0].status, "in_progress");
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(updated.at(-1).title, "🦊 Scout");
});

test("routines are real loops: presets go Cloud with a GitHub remote, least privilege; pulse stays Local", async (t) => {
  const repo = gitRepo(t);
  const { create, tool, cli, files } = await setup(t, { ws: repo.ws });
  await create();
  const standup = JSON.parse(await tool("project_conductor_owner_routine", { preset: "standup" }));
  assert.equal(standup.cloud, true);
  const pulse = JSON.parse(await tool("project_conductor_owner_routine", { kind: "pulse" }));
  assert.equal(pulse.cloud, false);
  const custom = JSON.parse(await tool("project_conductor_owner_routine", { name: "Deploy check", prompt: "Check prod", webhook: true }));
  assert.match(custom.webhookUrl, /^https:\/\/hooks\.example\/\d+$/);
  // A Local pulse = an agent loop on a dormant schedule + a free script loop on the real one.
  assert.ok(pulse.gateLoopId, "gate loop created");

  const creates = cli.calls().filter((c) => c.args[1] === "create");
  const byName = (n) => creates.find((c) => c.args.includes(`Owner · @scout · ${n}`));
  const s = byName("Standup").args;
  for (const flag of ["--cloud", "--new-thread", "--no-allow-mac"]) assert.ok(s.includes(flag), flag);
  assert.equal(s[s.indexOf("--secrets") + 1], "none");
  assert.equal(s[s.indexOf("--cron") + 1], "0 9 * * 1-5");
  assert.match(byName("Standup").prompt, /fresh Cloud sandbox/);
  assert.match(byName("Standup").prompt, /Q: <question> \| Options:/);
  const p = byName("pulse").args;
  assert.ok(!p.includes("--cloud") && p.includes("--priority"));
  assert.equal(p[p.indexOf("--environment") + 1], repo.ws);
  assert.equal(p[p.indexOf("--cron") + 1], "0 3 1 1 *");
  const g = byName("pulse gate").args;
  assert.ok(g.includes("--script-file") && !g.includes("--prompt-file"));
  assert.notEqual(g[g.indexOf("--cron") + 1], "0 3 1 1 *");
  assert.deepEqual(JSON.parse(g[g.indexOf("--env-json") + 1]), { OWNER_CHECKOUT: repo.ws, OWNER_PULSE_LOOP: pulse.loopId });
  assert.equal(p[p.indexOf("--model") + 1], "claude-opus-9");
  assert.equal(p[p.indexOf("--reasoning") + 1], "high");
  assert.match(byName("pulse").prompt, /gate\.sh/);
  assert.ok(byName("Deploy check").args.includes("--webhook"));
  // The pulse loop id lands in the charter header for the gate and resume.
  assert.match(files.get(f("OWNER.md", repo.ws)), new RegExp(`pulse_loop_id: ${pulse.loopId}`));
  // The skills commit reached origin before the Cloud loop was created.
  assert.equal(repo.log(repo.origin)[0], SYNC_MESSAGE);
  // Same name again: no duplicate loop.
  const again = JSON.parse(await tool("project_conductor_owner_routine", { preset: "standup" }));
  assert.equal(again.loopId, standup.loopId);
});

test("no GitHub remote: presets fall back to Local", async (t) => {
  const { create, tool } = await setup(t, { gitRemoteUrl: null });
  await create();
  const r = JSON.parse(await tool("project_conductor_owner_routine", { preset: "metrics" }));
  assert.equal(r.cloud, false);
});

test("a Cloud run's needs-you report becomes a Needs you card with its suggested replies, once", async (t) => {
  const repo = gitRepo(t);
  const { api, create, tool, cli } = await setup(t, { ws: repo.ws });
  await create();
  const ci = JSON.parse(await tool("project_conductor_owner_routine", { preset: "ci-watch" }));
  cli.setRuns({ [ci.loopId]: [
    { thread_id: "thr_cloud_9", started_at: "2027-01-04T10:00:00Z", outcome: "needs_you", reason: "Q: search.spec fails on main, fix it? | Options: Start a fix / Mark flaky / Ignore" },
    { thread_id: "thr_cloud_8", started_at: "2027-01-04T09:00:00Z", outcome: "done", reason: "all green" },
  ] });
  let st = await api.callRpc("owner_state", { projectId, refreshLoops: true });
  const loop = st.owner.loops.find((l) => l.preset === "ci-watch");
  assert.deepEqual([loop.cloud, loop.enabled, loop.lastOutcome, loop.nextRunAt], [true, true, "needs_you", Date.parse("2027-01-04T14:00:00Z")]);
  const card = st.owner.items.find((i) => i.status === "needs_you");
  assert.equal(card.question, "search.spec fails on main, fix it?");
  assert.deepEqual(card.options, ["Start a fix", "Mark flaky", "Ignore"]);
  assert.equal(card.threadId, "thr_cloud_9");
  st = await api.callRpc("owner_state", { projectId, refreshLoops: true });
  assert.equal(st.owner.items.filter((i) => i.status === "needs_you").length, 1);
});

test("memory is the file, with Undo", async (t) => {
  const { api, create, tool, files } = await setup(t);
  await create();
  await tool("project_conductor_owner_memory_append", { note: "Deploys on Fridays are banned" });
  await tool("project_conductor_owner_memory_append", { note: "Maya owns checkout" });
  assert.equal(files.get(f("MEMORY.md")), "- Deploys on Fridays are banned\n- Maya owns checkout\n");
  await api.callRpc("owner_memory_undo", { projectId });
  assert.equal(files.get(f("MEMORY.md")), "- Deploys on Fridays are banned\n");
  // An edit made in the repo (e.g. by a Cloud run that was pulled) wins over the cache.
  files.set(f("MEMORY.md"), "- edited in git\n");
  const st = await api.callRpc("owner_state", { projectId });
  assert.equal(st.owner.memory, "- edited in git\n");
});

test("look-around suggestions: Do it asks the Owner, Dismiss hides", async (t) => {
  const { api, create, tool, sent } = await setup(t);
  await create();
  await tool("project_conductor_owner_suggestions_set", { suggestions: ["Review PR #3", "Reply to Dana"] });
  let st = await api.callRpc("owner_state", { projectId });
  assert.deepEqual(st.owner.suggestions.map((s) => s.text), ["Review PR #3", "Reply to Dana"]);
  await api.callRpc("owner_suggestion", { id: st.owner.suggestions[0].id, action: "do" });
  assert.equal(sent.at(-1).text, "Go ahead with your suggestion: Review PR #3");
  await api.callRpc("owner_suggestion", { id: st.owner.suggestions[1].id, action: "dismiss" });
  st = await api.callRpc("owner_state", { projectId });
  assert.equal(st.owner.suggestions.length, 0);
});

test("CLI: owner status, needs-you, answer and item work without the agent tools", async (t) => {
  const { api, create, sent } = await setup(t);
  await create();
  const ask = await api.runCli(["owner", "needs-you", "--project", projectId, "--option", "Yes", "--option", "No", "--thread", "thr_job", "Merge", "PR", "#12?"]);
  assert.equal(ask.exitCode, 0, ask.stderr);
  const status = await api.runCli(["owner", "status", "--project", projectId]);
  assert.match(status.stdout, /#1 \[needs_you\] Merge PR #12\?/);
  const ans = await api.runCli(["owner", "answer", "--project", projectId, "1", "Yes"]);
  assert.equal(ans.exitCode, 0, ans.stderr);
  assert.equal(sent.at(-1).threadId, "thr_job");
  const item = await api.runCli(["owner", "item", "--project", projectId, "1", "--status", "closed", "--reason", "merged"]);
  assert.equal(item.exitCode, 0, item.stderr);
});

test("import-bots merges two bots in one project into its Owner, keeping memory, items and suggestions", async (t) => {
  const { api, files, spawned } = await setup(t);
  const dir = mkdtempSync(join(tmpdir(), "bots-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "data.db");
  execFileSync("sqlite3", [
    dbPath,
    `CREATE TABLE bots (id TEXT, handle TEXT, name TEXT, emoji TEXT, purpose TEXT, project_id TEXT, memory TEXT, home_thread_id TEXT, slack_channels TEXT, created_at INTEGER);
     CREATE TABLE items (bot_id TEXT, seq INTEGER, title TEXT, description TEXT, status TEXT, question TEXT, options TEXT, waiting_reason TEXT, result TEXT, thread_id TEXT, closed_at INTEGER);
     CREATE TABLE suggestions (bot_id TEXT, text TEXT, created_at INTEGER, dismissed INTEGER);
     CREATE TABLE automations (bot_id TEXT, name TEXT, trigger TEXT, schedule TEXT, enabled INTEGER, created_at INTEGER);
     INSERT INTO bots VALUES ('b1','inbox','Inbox','📬','Triage mail','${projectId}','- VIP: Dana','thr_old_inbox','["C123"]',1),
                             ('b2','standup','Standup','📝','Daily standup','${projectId}','- Standup at 9','thr_old_standup','[]',2);
     INSERT INTO items VALUES ('b1',1,'Reply to Dana','', 'needs_you','Send the draft?','["Send","Hold"]',NULL,NULL,'thr_old_inbox',NULL),
                              ('b2',1,'Monday standup','', 'closed',NULL,'[]',NULL,'posted',NULL,5);
     INSERT INTO suggestions VALUES ('b1','Archive newsletters',1,0),('b1','old',1,1);
     INSERT INTO automations VALUES ('b2','Standup','schedule','0 9 * * 1-5',1,1);`,
  ]);
  const dry = await api.runCli(["owner", "import-bots", "--db", dbPath, "--dry-run"]);
  assert.equal(dry.exitCode, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).projects[0].items, 2);
  assert.equal(files.has(f("owner.json")), false);

  const r = await api.runCli(["owner", "import-bots", "--db", dbPath]);
  assert.equal(r.exitCode, 0, r.stderr);
  const rep = JSON.parse(r.stdout).projects[0];
  assert.deepEqual(rep.bots.map((b) => b.homeThreadId), ["thr_old_inbox", "thr_old_standup"]);
  assert.deepEqual(rep.automationsNotMigrated, ["Standup (schedule 0 9 * * 1-5)"]);
  assert.match(files.get(f("MEMORY.md")), /## From 📬 Inbox \(@inbox\)\n\n- VIP: Dana/);
  assert.match(files.get(f("MEMORY.md")), /## From 📝 Standup \(@standup\)\n\n- Standup at 9/);
  assert.equal(JSON.parse(files.get(f("owner.json"))).handle, "inbox");
  assert.deepEqual(JSON.parse(files.get(f("owner.json"))).slackChannels, ["C123"]);
  assert.match(spawned.at(-1).prompt, /carried over from the Bots plugin/);
  const st = await api.callRpc("owner_state", { projectId });
  assert.deepEqual(
    st.owner.items.map((i) => [i.title, i.status, i.options]),
    [
      ["Reply to Dana", "needs_you", ["Send", "Hold"]],
      ["Monday standup", "closed", []],
    ],
  );
  assert.deepEqual(st.owner.suggestions.map((s) => s.text), ["Archive newsletters"]);
  assert.equal(st.owner.loops.length, 0);
});

test("import-bots skips a project with no workspace folder instead of failing", async (t) => {
  const { api } = await setup(t);
  const dir = mkdtempSync(join(tmpdir(), "bots-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "data.db");
  execFileSync("sqlite3", [
    dbPath,
    `CREATE TABLE bots (id TEXT, handle TEXT, name TEXT, emoji TEXT, purpose TEXT, project_id TEXT, memory TEXT, home_thread_id TEXT, slack_channels TEXT, created_at INTEGER);
     CREATE TABLE items (bot_id TEXT, seq INTEGER, title TEXT, description TEXT, status TEXT, question TEXT, options TEXT, waiting_reason TEXT, result TEXT, thread_id TEXT, closed_at INTEGER);
     CREATE TABLE suggestions (bot_id TEXT, text TEXT, created_at INTEGER, dismissed INTEGER);
     CREATE TABLE automations (bot_id TEXT, name TEXT, trigger TEXT, schedule TEXT, enabled INTEGER, created_at INTEGER);
     INSERT INTO bots VALUES ('b2','standup','Standup','📝','Daily standup','proj_personal','','thr_old','[]',1);`,
  ]);
  const r = await api.runCli(["owner", "import-bots", "--db", dbPath]);
  assert.equal(r.exitCode, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).projects[0].skipped, /No Owner created/);
  const st = await api.callRpc("owner_state", { projectId: "proj_personal" });
  assert.equal(st.owner, null);
});

// ---------- owner skills travel with the repo ----------

const SIX = [".claude/skills/project-owner", ".claude/skills/project-orchestrator", ".claude/skills/project-conductor", ".agents/skills/project-owner", ".agents/skills/project-orchestrator", ".agents/skills/project-conductor"].sort();

test("skills sync: fresh install commits both folders, only those paths, and leaves other staged work staged", async (t) => {
  const { ws, g, log } = gitRepo(t, { remote: false });
  writeFileSync(join(ws, "wip.txt"), "mine\n");
  g(ws, "add", "wip.txt");
  const r = await ensureOwnerSkills(ws);
  assert.deepEqual(r.written.sort(), SIX);
  assert.equal(r.git, true);
  assert.ok(r.commit);
  assert.deepEqual(log(), [SYNC_MESSAGE, "init"]);
  const files = g(ws, "show", "--name-only", "--format=", "HEAD").split("\n");
  assert.ok(files.every((p) => p.startsWith(".claude/skills/") || p.startsWith(".agents/skills/")));
  assert.ok(files.includes(".claude/skills/project-owner/SKILL.md") && files.includes(".agents/skills/project-owner/scripts/owner-gate.sh"));
  assert.equal(g(ws, "status", "--porcelain", "--", "wip.txt"), "A  wip.txt");
  assert.equal(readFileSync(join(ws, ".agents/skills/project-owner/SKILL.md"), "utf8"), readFileSync(join(bundledSkillsDir(), "project-owner/SKILL.md"), "utf8"));
});

test("skills sync: already in sync makes no commit", async (t) => {
  const { ws, g } = gitRepo(t, { remote: false });
  await ensureOwnerSkills(ws);
  const head = g(ws, "rev-parse", "HEAD");
  const r = await ensureOwnerSkills(ws);
  assert.deepEqual([r.written, r.kept, r.commit], [[], [], null]);
  assert.equal(g(ws, "rev-parse", "HEAD"), head);
});

test("skills sync: a hand-edited copy is kept, committed or not", async (t) => {
  const { ws, g, log } = gitRepo(t, { remote: false });
  await ensureOwnerSkills(ws);
  writeFileSync(join(ws, ".claude/skills/project-owner/SKILL.md"), "# my owner\n");
  g(ws, "commit", "-qam", "Tune the owner skill");
  writeFileSync(join(ws, ".agents/skills/project-conductor/SKILL.md"), "# uncommitted edit\n");
  const r = await ensureOwnerSkills(ws);
  assert.deepEqual(r.kept.sort(), [".agents/skills/project-conductor", ".claude/skills/project-owner"]);
  assert.deepEqual([r.written, r.commit], [[], null]);
  assert.equal(readFileSync(join(ws, ".claude/skills/project-owner/SKILL.md"), "utf8"), "# my owner\n");
  assert.equal(log()[0], "Tune the owner skill");
});

test("skills sync: a stale copy from an earlier sync is refreshed with a new Sync commit", async (t) => {
  const { ws, base, log } = gitRepo(t, { remote: false });
  const src = join(base, "skills");
  cpSync(bundledSkillsDir(), src, { recursive: true });
  await ensureOwnerSkills(ws, { skillsDir: src });
  writeFileSync(join(src, "project-owner/SKILL.md"), readFileSync(join(src, "project-owner/SKILL.md"), "utf8") + "\nNew rule.\n");
  rmSync(join(src, "project-owner/scripts"), { recursive: true });
  const r = await ensureOwnerSkills(ws, { skillsDir: src });
  assert.deepEqual(r.written.sort(), [".agents/skills/project-owner", ".claude/skills/project-owner"]);
  assert.deepEqual(log(), [SYNC_MESSAGE, SYNC_MESSAGE, "init"]);
  assert.match(readFileSync(join(ws, ".claude/skills/project-owner/SKILL.md"), "utf8"), /New rule\./);
  assert.equal(existsSync(join(ws, ".claude/skills/project-owner/scripts")), false);
});

test("skills sync: a project without git gets the folders, no commit", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "owner-nogit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = await ensureOwnerSkills(dir);
  assert.deepEqual([r.written.sort(), r.git, r.commit, r.error], [SIX, false, null, undefined]);
  assert.ok(existsSync(join(dir, ".agents/skills/project-orchestrator/SKILL.md")));
  assert.deepEqual(await ensurePushedForCloud(dir), { ok: false, reason: "Cloud needs a GitHub repo, and this project isn't a git repo" });
});

test("cloud readiness: pushes only our own sync commits, never someone else's unpushed work", async (t) => {
  const { ws, origin, g, log } = gitRepo(t);
  await ensureOwnerSkills(ws);
  assert.deepEqual(await ensurePushedForCloud(ws), { ok: true, pushed: true });
  assert.equal(log(origin)[0], SYNC_MESSAGE);
  assert.deepEqual(await ensurePushedForCloud(ws), { ok: true, pushed: false });
  writeFileSync(join(ws, "feature.txt"), "x\n");
  g(ws, "add", "feature.txt");
  g(ws, "commit", "-qm", "Half-done feature");
  const r = await ensurePushedForCloud(ws);
  assert.equal(r.ok, false);
  assert.match(r.reason, /other unpushed commits/);
  assert.equal(log(origin)[0], SYNC_MESSAGE);
});

test("a Cloud routine falls back to Local, and says why, when the skills commit can't be pushed", async (t) => {
  const repo = gitRepo(t);
  // Someone else pushed to main, so our push would not be a fast-forward.
  const other = join(repo.base, "other");
  execFileSync("git", ["clone", "-q", repo.origin, other]);
  repo.g(other, "-c", "user.email=o@example.com", "-c", "user.name=Other", "commit", "-q", "--allow-empty", "-m", "Someone else's work");
  repo.g(other, "push", "-q", "origin", "main");
  const { api, create, tool, cli } = await setup(t, { ws: repo.ws });
  await create();
  const r = JSON.parse(await tool("project_conductor_owner_routine", { preset: "standup" }));
  assert.equal(r.cloud, false);
  assert.match(r.placementNote, /^Runs Local instead of Cloud: pushing the skills commit to origin\/main failed/);
  const args = cli.calls().find((c) => c.args.includes("Owner · @scout · Standup")).args;
  assert.ok(!args.includes("--cloud") && args.includes("--permission-mode"));
  const st = await api.callRpc("owner_state", { projectId });
  assert.match(st.owner.loops.find((l) => l.preset === "standup").placementNote, /failed/);
  assert.equal(repo.log(repo.origin)[0], "Someone else's work");
});

test("owner create in a project without git copies the skills and says once that Cloud needs a GitHub repo", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "owner-nogit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { api, create, tool } = await setup(t, { ws: dir });
  const r = await create();
  assert.match(r.skills, /Owner skills copied to/);
  assert.match(r.skills, /Cloud needs a GitHub repo/);
  assert.ok(existsSync(join(dir, ".claude/skills/project-owner/SKILL.md")));
  let st = await api.callRpc("owner_state", { projectId });
  assert.match(st.owner.notice, /Cloud needs a GitHub repo/);
  await api.callRpc("owner_notice_dismiss", { projectId });
  rmSync(join(dir, ".claude"), { recursive: true });
  await new Promise((res) => setTimeout(res, 5));
  const routine = JSON.parse(await tool("project_conductor_owner_routine", { preset: "metrics", placement: "cloud" }));
  assert.equal(routine.cloud, false);
  st = await api.callRpc("owner_state", { projectId });
  assert.equal(st.owner.notice, null);
  assert.ok(existsSync(join(dir, ".claude/skills/project-owner/SKILL.md")));
});

test("owner_context syncs the skills when they changed, and stays quiet when they didn't", async (t) => {
  const repo = gitRepo(t, { remote: false });
  const { create, tool } = await setup(t, { ws: repo.ws });
  await create();
  assert.deepEqual(repo.log(), [SYNC_MESSAGE, "init"]);
  const ctx = JSON.parse(await tool("project_conductor_owner_context", {}));
  assert.equal(ctx.skills, undefined);
  assert.deepEqual(repo.log(), [SYNC_MESSAGE, "init"]);
});

test("charter and reason parsing", () => {
  const c = parseCharter("<!-- owner-state\nstatus: active\ndeadline_epoch: 1800000000 # x\nlast_pulse_epoch: 0\n-->\n**On track?** at risk: CI is red\n**Next action:** fix CI");
  assert.deepEqual([c.status, c.deadlineAt, c.onTrack, c.nextAction], ["active", 1800000000000, "at_risk", "fix CI"]);
  assert.equal(parseCharter(null).present, false);
  assert.deepEqual(parseNeedsYouReason("plain reason"), { question: "plain reason", options: [] });
  assert.deepEqual(routeSlackText("<@U1> scout ship it", "U1", ["scout"]), { handle: "scout", text: "ship it" });
});

test("the embedded gate script matches the skill's copy", () => {
  assert.equal(GATE_SCRIPT, readFileSync(new URL("../skills/project-owner/scripts/owner-gate.sh", import.meta.url), "utf8"));
  assert.equal(LOCAL_TRIGGER_SCRIPT, readFileSync(new URL("../skills/project-owner/scripts/local-trigger.sh", import.meta.url), "utf8"));
});

test("gate v3: the story ledger picks the mode, wakes on idle ready work, and refuses a done the ledger contradicts", () => {
  const dir = mkdtempSync(join(tmpdir(), "owner-gate-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
  mkdirSync(join(dir, ".cloudroom/owner"), { recursive: true });
  writeFileSync(join(dir, "gate.sh"), GATE_SCRIPT);
  const now = Math.floor(Date.now() / 1000);
  const charter = (status, phase, inflight = 0) =>
    writeFileSync(join(dir, ".cloudroom/owner/OWNER.md"), `<!-- owner-state\nstatus: ${status}\nphase: ${phase}\ndeadline_epoch: ${now + 30 * 86400}\nlast_pulse_epoch: ${now - 600}\nlast_head:\nwork_in_flight: ${inflight}\nnext_decide_by_epoch: 0\nmax_quiet_hours: 6\n-->\n`);
  const stories = (...s) =>
    writeFileSync(join(dir, ".cloudroom/owner/stories.json"), JSON.stringify({ stories: s.map(([passes, status], i) => ({ id: `s-${i}`, status, passes, evidence: passes ? "ok" : "" })) }, null, 2));
  const gate = () => execFileSync("bash", ["gate.sh"], { cwd: dir, encoding: "utf8" });
  try {
    charter("active", "spec");
    assert.match(gate(), /mode=spec[\s\S]*no story ledger yet/);
    charter("active", "build");
    stories([false, "todo"], [false, "waiting"]);
    assert.match(gate(), /mode=build[\s\S]*1 ready story and nothing in flight/);
    stories([false, "blocked"], [false, "waiting"]);
    assert.equal(gate(), "");
    stories([true, "passed"], [true, "passed"]);
    assert.match(gate(), /mode=converge[\s\S]*every story passes: converge/);
    charter("done", "done");
    stories([true, "passed"], [false, "todo"]);
    assert.match(gate(), /done claimed but only 1\/2 stories pass/);
    stories([true, "passed"], [true, "passed"]);
    assert.equal(gate(), "");
    writeFileSync(join(dir, ".cloudroom/owner/stories.json"), JSON.stringify({ stories: [0, 1].map((i) => ({ id: `s-${i}`, status: "passed", passes: true, evidence: "" })) }, null, 2));
    assert.match(gate(), /2 stories are marked passing with no evidence/);
    writeFileSync(join(dir, ".cloudroom/owner/stories.json"), JSON.stringify({ stories: [0, 1].map((i) => ({ id: `s-${i}`, status: "passed", passes: true, evidence: "npm test exit 0" })) }, null, 2));
    assert.equal(gate(), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("project_conductor_spawn can name the worker's model, kept as explicit", async (t) => {
  const { tool, spawned } = await setup(t);
  const before = spawned.length;
  const r = JSON.parse(await tool("project_conductor_spawn", { title: "Build s-1", prompt: "Do story s-1", worktree: true, model: "claude-sonnet-9", reasoning: "medium" }));
  const s = spawned[before];
  assert.equal(r.model, "claude-sonnet-9");
  assert.equal(s.model, "claude-sonnet-9");
  assert.equal(s.providerId, "claude-code");
  assert.equal(s.reasoningLevel, "medium");
  assert.deepEqual(s.executionInputSources, { model: "explicit", providerId: "explicit", reasoningLevel: "explicit" });
  assert.equal(s.environment.workspace.type, "managed-worktree");
  // Without a model, nothing is forced: the project's default applies.
  await tool("project_conductor_spawn", { title: "Lookup", prompt: "Check X", visibility: "hidden" });
  assert.equal(spawned[before + 1].model, undefined);
});

test("loops named like the Owner's but created outside the plugin are adopted into its list", async (t) => {
  const { create, tool, cli } = await setup(t);
  await create();
  cli.setList([
    { id: "auto_raw1", name: "Owner · @scout · pulse", cloud: false, cron: "*/20 * * * *" },
    { id: "auto_other", name: "Someone else's loop", cloud: true, cron: "0 * * * *" },
  ]);
  const loops = JSON.parse(await tool("project_conductor_owner_loops", {}));
  const raw = loops.find((l) => l.loopId === "auto_raw1");
  assert.ok(raw, "adopted");
  assert.equal(raw.kind, "pulse");
  assert.ok(!loops.find((l) => l.loopId === "auto_other"));
});
