import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@cloudroom-dev/plugin-sdk/testing";
import plugin from "../server.ts";

const projectId = "proj_test";
const workspace = "/test-project";
const plan = {
  tasks: [
    { title: "Build", prompt: "Implement the change", kind: "visible" },
    { title: "Review", prompt: "Verify the result", kind: "hidden" },
    { title: "Extra", prompt: "Exceeds the project task cap", kind: "visible" },
  ],
};

async function setup(t, { plannerText = JSON.stringify(plan), workerFails = false } = {}) {
  const files = new Map([
    [workspace + "/.cloudroom/project.md", "# Existing project"],
    [workspace + "/.cloudroom/settings.json", JSON.stringify({
      maxTasks: 2,
      maxConcurrency: 2,
      autoLoops: false,
      directorEscalation: false,
      apps: { docs: false, sheets: false },
    })],
    [workspace + "/.cloudroom/settings.local.json", '{"maxConcurrency":1}'],
    [workspace + "/.cloudroom/commands/check.md", "Verify $ARGUMENTS"],
  ]);
  const spawned = [];
  const archived = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "project-conductor",
    sdk: {
      projects: {
        get: async ({ projectId: id }) => ({
          id, name: "Test project", sources: [{ hostId: "host_test", path: workspace, isDefault: true }],
        }),
        fileContent: async ({ path }) => read(workspace + "/" + path),
      },
      files: {
        read: async ({ path }) => read(path),
        write: async ({ path, content }) => { files.set(path, content); },
        listPaths: async ({ path }) => ({
          paths: [...files.keys()].filter((key) => key.startsWith(path + "/"))
            .map((key) => ({ path: key.slice(path.length + 1), kind: "file" })),
        }),
      },
      threads: {
        spawn: async (args) => {
          const id = "thr_" + (spawned.length + 1);
          spawned.push({ id, ...args });
          return makeThreadResponse({ id });
        },
        get: async ({ threadId }) => makeThreadResponse({
          id: threadId,
          status: workerFails && spawned.find(({ id }) => id === threadId)?.title === "Review"
            ? "error" : "idle",
        }),
        output: async ({ threadId }) => {
          const child = spawned.find(({ id }) => id === threadId);
          if (child.pluginMetadata.stage === "planner") return { output: plannerText };
          if (child.pluginMetadata.stage === "synthesizer") return { output: "Verified summary" };
          if (workerFails && child.title === "Review") return { error: "Review failed" };
          return { output: child.title + " evidence" };
        },
        archive: async ({ threadId }) => { archived.push(threadId); },
        stop: async () => ({}),
      },
    },
  });
  function read(path) {
    if (!files.has(path)) throw new Error("No such file: " + path);
    return { content: files.get(path), contentEncoding: "utf8" };
  }
  t.after(() => harness.lifecycle.dispose());
  await plugin(bb);
  return { files, spawned, archived, api: harness.behavior };
}

test("registers the plugin, merges settings and validates RPC input", async (t) => {
  const { api } = await setup(t);
  const state = await api.callRpc("conductor_state", { projectId });
  assert.equal(state.brain, "# Existing project");
  assert.equal(state.maxConcurrency, 1);
  assert.deepEqual(state.apps, { docs: false, sheets: false, artifacts: true });
  await assert.rejects(api.callRpc("conductor_start", { projectId, brief: " " }));
  const cli = await api.runCli(["status", "--project", projectId, "--json"]);
  assert.equal(cli.exitCode, 0);
  assert.equal(JSON.parse(cli.stdout).projectId, projectId);
});

test("scaffolds missing files and preserves existing project files on retry", async (t) => {
  const { api, files } = await setup(t);
  const args = ["init", "--project", projectId, "--json"];
  const first = await api.runCli(args);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.ok(JSON.parse(first.stdout).created.includes(".cloudroom/connections.json"));
  const second = await api.runCli(args);
  assert.equal(second.exitCode, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout).created, []);
  assert.equal(files.get(workspace + "/.cloudroom/project.md"), "# Existing project");
});

test("round-trips artifacts and renders saved commands through the CLI", async (t) => {
  const { api } = await setup(t);
  const options = ["--project", projectId];
  const write = await api.runCli(["artifact", "write", "--name", "reports/check.md", ...options, "Evidence"]);
  assert.equal(write.exitCode, 0, write.stderr);
  const read = await api.runCli(["artifact", "read", ...options, "reports/check.md"]);
  assert.equal(read.stdout.trim(), "Evidence");
  const list = await api.runCli(["artifact", "list", ...options]);
  assert.match(list.stdout, /reports\/check\.md/);
  const command = await api.runCli(["command", "--name", "check", "--args", "release", ...options]);
  assert.equal(command.exitCode, 0, command.stderr);
  assert.match(command.stdout, /Verify release/);
});

async function runToCompletion(api) {
  const { runId } = await api.callRpc("conductor_start", {
    projectId, brief: "Build and verify", parentThreadId: "thr_parent",
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = await api.callRpc("conductor_state", { projectId });
    const run = state.runs.find(({ id }) => id === runId);
    if (run.status === "done" || run.status === "error") return run;
    await delay(10);
  }
  assert.fail("Run did not finish");
}

test("plans, limits task count, records evidence and archives hidden children", async (t) => {
  const { api, spawned, archived } = await setup(t);
  const run = await runToCompletion(api);
  assert.equal(run.status, "done", run.error);
  assert.equal(run.summary, "Verified summary");
  assert.deepEqual(run.tasks.map(({ title, status }) => [title, status]), [
    ["Build", "done"], ["Review", "done"],
  ]);
  assert.equal(run.tasks[0].output, "Build evidence");
  assert.deepEqual(spawned.map(({ visibility }) => visibility), ["hidden", "visible", "hidden", "hidden"]);
  assert.ok(spawned.every(({ parentThreadId, requestId }) => parentThreadId === "thr_parent" && requestId));
  assert.deepEqual(new Set(archived), new Set(spawned.filter(({ visibility }) => visibility === "hidden").map(({ id }) => id)));
});

test("falls back to a single task when the planner returns invalid output", async (t) => {
  const { api } = await setup(t, { plannerText: "invalid plan" });
  const run = await runToCompletion(api);
  assert.equal(run.status, "done", run.error);
  assert.deepEqual(run.tasks.map(({ title }) => title), ["Build and verify"]);
});

test("persists a worker failure alongside successful task evidence", async (t) => {
  const { api } = await setup(t, { workerFails: true });
  const run = await runToCompletion(api);
  assert.equal(run.tasks[0].status, "done");
  assert.equal(run.tasks[1].status, "failed");
  assert.equal(run.tasks[1].error, "Review failed");
});

test("run lookup only exposes runs in the current project", async (t) => {
  const { api } = await setup(t);
  const run = await runToCompletion(api);
  const result = await api.callAgentTool("project_conductor_status", { runId: run.id }, {
    projectId: "proj_other",
  });
  assert.match(JSON.stringify(result), /No run/);
  assert.doesNotMatch(JSON.stringify(result), /Verified summary/);
});
