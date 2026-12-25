// Project Conductor frontend — sidebar panel for the project brain, links, runs and child chats.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  definePluginApp,
  useBbContext,
  useComposer,
  useRealtime,
  useRpc,
  useSdk,
} from "@cloudroom-dev/plugin-sdk/app";
import type { rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { OwnerThreadPanel, OwnersPanel, OwnersSidebarLabel } from "./owner-panel";

interface Task {
  id: string;
  runId: string;
  title: string;
  kind: "visible" | "hidden";
  agent: string | null;
  status: "queued" | "running" | "done" | "failed";
  threadId: string | null;
  output: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

interface Run {
  id: string;
  brief: string;
  status: string;
  phase: string;
  summary: string | null;
  error: string | null;
  parentThreadId: string | null;
  createdAt: number;
  updatedAt: number;
  tasks: Task[];
}

interface ConductorState {
  projectId: string;
  projectName: string;
  projectPath: string | null;
  brain: string;
  docId: string | null;
  sheetId: string | null;
  sheetTab: string;
  docUrl: string | null;
  sheetUrl: string | null;
  conductorThreadId: string | null;
  maxConcurrency: number;
  structure: {
    rules: number;
    skills: string[];
    agents: string[];
    commands: string[];
    hooks: string[];
  };
  apps: {
    docs: boolean;
    sheets: boolean;
    artifacts: boolean;
  };
  artifacts: string[];
  runs: Run[];
}

interface ProjectOption {
  id: string;
  name: string;
}

function useConductor(projectId: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<ConductorState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onError = useCallback((err: unknown) => {
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const refresh = useCallback(() => {
    if (!projectId) {
      setState(null);
      return;
    }
    rpc.call("conductor_state", { projectId }).then((res) => {
      setState(res as ConductorState);
      setError(null);
    }, onError);
  }, [rpc, projectId, onError]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useRealtime("conductor-changed", refresh);
  return { rpc, state, error, onError, refresh };
}

function useProjectOptions() {
  const context = useBbContext();
  const sdk = useSdk();
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectId, setProjectId] = useState<string | null>(context.projectId);

  useEffect(() => {
    if (context.projectId) setProjectId(context.projectId);
  }, [context.projectId]);

  useEffect(() => {
    let alive = true;
    sdk.projects
      .list()
      .then((list: any[]) => {
        if (!alive) return;
        const options = (Array.isArray(list) ? list : [])
          .filter((project) => project?.kind !== "personal")
          .map((project) => ({ id: String(project.id), name: String(project.name) }));
        setProjects(options);
        setProjectId((current) => current ?? context.projectId ?? options[0]?.id ?? null);
      })
      .catch(() => {
        /* project context may still be enough */
      });
    return () => {
      alive = false;
    };
  }, [sdk, context.projectId]);

  return { context, projects, projectId, setProjectId };
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "done"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      : status === "failed" || status === "error"
        ? "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300"
        : status === "running"
          ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          : "border-border bg-muted text-muted-foreground";
  return (
    <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide", tone)}>
      {status}
    </span>
  );
}

function ConductorPanel() {
  const { projects, projectId, setProjectId } = useProjectOptions();
  const { rpc, state, error, onError, refresh } = useConductor(projectId);
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);

  const start = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = brief.trim();
    if (!projectId || !text || busy) return;
    setBusy(true);
    try {
      await rpc.call("conductor_start", { projectId, brief: text });
      setBrief("");
      refresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!projectId) {
    return (
      <div className="h-full min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-6 text-sm text-muted-foreground">
          <p>Open a project to use Project Conductor.</p>
          {projects.length > 0 ? (
            <select
              className="mt-3 h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={projectId ?? ""}
              onChange={(e) => setProjectId(e.target.value || null)}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </div>
    );
  }

  const latest = state?.runs?.[0] ?? null;
  const running = state?.runs?.some((run) => run.status === "queued" || run.status === "running") ?? false;

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl space-y-4 px-4 pb-8 pt-3 md:px-5 md:pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-base font-semibold">Project Conductor</h1>
            <p className="text-sm text-muted-foreground">
              {state?.projectName ?? "Loading project…"}
              {state ? ` · max ${state.maxConcurrency} concurrent children` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {projects.length > 1 ? (
              <select
                aria-label="Project"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            ) : null}
            <Button variant="outline" size="sm" onClick={refresh}>
              <Icon name="Repeat" className="size-3.5" />
              Refresh
            </Button>
          </div>
        </div>

        {error ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {running ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
            Conductor is working. Child chats and subagents are being tracked live.
          </p>
        ) : null}

        <form onSubmit={start} className="rounded-lg border border-border bg-card p-3">
          <label className="mb-2 block text-xs font-medium text-muted-foreground" htmlFor="pc-brief">
            Brief — the conductor splits this into tasks, spawns visible chats and hidden subagents, and reconciles results
          </label>
          <textarea
            id="pc-brief"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            rows={3}
            placeholder="What should the project accomplish?"
            className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {state?.brain ? "Project brain loaded from .cloudroom/project.md" : "No .cloudroom/project.md — run room-cli project-conductor init"}
            </span>
            <Button type="submit" disabled={busy || brief.trim() === ""}>
              <Icon name="Play" className="size-4" />
              {busy ? "Starting…" : "Run"}
            </Button>
          </div>
        </form>

        {state ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Icon name="FileText" className="size-4" />
                Google Doc
              </div>
              {state.docUrl ? (
                <a
                  className="mt-1 block truncate text-sm text-primary-text underline-offset-4 hover:underline"
                  href={state.docUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open living spec & decision log
                </a>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">Not linked yet.</p>
              )}
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Icon name="FileSpreadsheet" className="size-4" />
                Google Sheet · {state.sheetTab}
              </div>
              {state.sheetUrl ? (
                <a
                  className="mt-1 block truncate text-sm text-primary-text underline-offset-4 hover:underline"
                  href={state.sheetUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open task board
                </a>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">Not linked yet.</p>
              )}
            </div>
          </div>
        ) : null}

        {state ? (
          <div className="rounded-lg border border-border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-muted-foreground">Project structure · .cloudroom/</div>
              <div className="flex flex-wrap gap-1 text-[10px]">
                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">rules {state.structure.rules}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">agents {state.structure.agents.length}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">skills {state.structure.skills.length}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">commands {state.structure.commands.length}</span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">hooks {state.structure.hooks.length}</span>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-1 text-[11px]">
              <span className="rounded border border-border px-1.5 py-0.5">Docs {state.apps.docs ? "on" : "off"}</span>
              <span className="rounded border border-border px-1.5 py-0.5">Sheets {state.apps.sheets ? "on" : "off"}</span>
              <span className="rounded border border-border px-1.5 py-0.5">Artifacts {state.apps.artifacts ? "on" : "off"}</span>
            </div>
            {state.artifacts.length > 0 ? (
              <div className="mt-2">
                <div className="text-[11px] text-muted-foreground">Artifacts</div>
                <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-muted-foreground">
                  {state.artifacts.slice(0, 8).map((artifact) => (
                    <li key={artifact} className="truncate">{artifact}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="mt-2 text-[11px] text-muted-foreground">
              {state.structure.agents.length ? `Agents: ${state.structure.agents.join(", ")}` : "Run room-cli project-conductor init to scaffold the full structure."}
            </p>
          </div>
        ) : null}

        {state ? (
          <details className="rounded-lg border border-border bg-card p-3">
            <summary className="cursor-pointer text-sm font-medium">Project brain · .cloudroom/project.md</summary>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">
              {state.brain || "(empty)"}
            </pre>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Conductor thread: {state.conductorThreadId ?? "created on first run"}
            </p>
          </details>
        ) : null}

        <div className="space-y-3">
          <h2 className="text-sm font-semibold">Runs</h2>
          {!state ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              Loading…
            </p>
          ) : state.runs.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              No runs yet. Paste a brief above, or run <code>room-cli project-conductor run "…" --wait</code>.
            </p>
          ) : (
            state.runs.map((run) => (
              <div key={run.id} className="rounded-lg border border-border bg-card p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <StatusPill status={run.status} />
                  <span className="text-xs text-muted-foreground">{run.phase}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{run.id}</span>
                </div>
                <p className="mt-2 text-sm font-medium">{run.brief}</p>
                {run.error ? (
                  <p className="mt-1 text-sm text-destructive">{run.error}</p>
                ) : null}
                {run.tasks.length > 0 ? (
                  <ul className="mt-3 space-y-2">
                    {run.tasks.map((task) => (
                      <li key={task.id} className="rounded-md border border-border/70 px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusPill status={task.status} />
                          <span className="min-w-0 flex-1 truncate text-sm">{task.title}</span>
                          {task.agent ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {task.agent}
                            </span>
                          ) : null}
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                            {task.kind}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          {task.threadId ? <span>thread {task.threadId}</span> : null}
                          {task.error ? <span className="text-destructive">{task.error}</span> : null}
                        </div>
                        {task.output ? (
                          <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">
                            {task.output}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {run.summary ? (
                  <div className="mt-3 rounded-md bg-muted/40 p-3">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Summary</div>
                    <p className="mt-1 whitespace-pre-wrap text-sm">{run.summary}</p>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>

        {latest?.summary ? (
          <p className="text-[11px] text-muted-foreground">
            New child threads appear in the project sidebar as they are spawned.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ConductorComposerAction() {
  const rpc = useRpc<typeof rpcContract>();
  const composer = useComposer();
  const { projectId } = useBbContext();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!projectId || busy) return;
    const brief = composer.text.trim() || "Run the project brief in .cloudroom/project.md";
    setBusy(true);
    try {
      await rpc.call("conductor_start", { projectId, brief });
      composer.replace({ text: "", mentions: [] });
    } catch {
      /* the panel shows errors; keep the draft usable */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={!projectId || busy}
      onClick={run}
    >
      <Icon name="GitBranch" className="size-4" />
      <span className="hidden sm:inline">{busy ? "Starting…" : "Conductor"}</span>
    </Button>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "project-conductor",
    title: "Project Conductor",
    icon: "GitBranch",
    path: "project-conductor",
    component: ConductorPanel,
  });
  app.slots.navPanel({
    id: "owners",
    title: "Owners",
    icon: "UserRound",
    path: "owners",
    component: OwnersPanel,
    experimental_sidebarLabel: OwnersSidebarLabel,
  });
  app.slots.threadPanelAction({
    id: "owner",
    title: "Project Owner",
    icon: "UserRound",
    component: OwnerThreadPanel,
  });
  app.composer.customize({
    id: "project-conductor",
    actions: [{ id: "run", component: ConductorComposerAction }],
  });
});
