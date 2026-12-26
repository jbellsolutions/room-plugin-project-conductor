// Project Conductor — per-project brain, auto-spawning chats/subagents, and Docs/Sheets sync.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  type RoomPluginApi,
} from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import { OWNER_MIGRATIONS, ownerRpcContract, setupOwner } from "./lib/owner.ts";
import { ensureOwnerSkills } from "./lib/skills-sync.ts";

const execFileAsync = promisify(execFile) as unknown as (
  file: string,
  args: string[],
  options: { timeout?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal; cwd?: string },
) => Promise<{ stdout: string; stderr: string }>;

type TaskKind = "visible" | "hidden";
type TaskStatus = "queued" | "running" | "done" | "failed";

interface LinkRow {
  project_id: string;
  doc_id: string | null;
  sheet_id: string | null;
  sheet_tab: string | null;
  conductor_thread_id: string | null;
  updated_at: number;
}
interface RunRow {
  id: string;
  project_id: string;
  brief: string;
  parent_thread_id: string | null;
  planner_thread_id: string | null;
  status: string;
  phase: string;
  summary: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}
interface TaskRow {
  id: string;
  run_id: string;
  project_id: string;
  seq: number;
  title: string;
  prompt: string;
  kind: TaskKind;
  agent: string | null;
  status: TaskStatus;
  thread_id: string | null;
  output: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

const taskSchema = z.object({
  id: z.string(),
  runId: z.string(),
  title: z.string(),
  kind: z.enum(["visible", "hidden"]),
  agent: z.string().nullable(),
  status: z.enum(["queued", "running", "done", "failed"]),
  threadId: z.string().nullable(),
  output: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const runSchema = z.object({
  id: z.string(),
  brief: z.string(),
  status: z.string(),
  phase: z.string(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  parentThreadId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  tasks: z.array(taskSchema),
});

export const rpcContract = defineRpcContract({
  ...ownerRpcContract,
  conductor_state: {
    input: z.object({ projectId: z.string() }),
    output: z.object({
      projectId: z.string(),
      projectName: z.string(),
      projectPath: z.string().nullable(),
      brain: z.string(),
      docId: z.string().nullable(),
      sheetId: z.string().nullable(),
      sheetTab: z.string(),
      docUrl: z.string().nullable(),
      sheetUrl: z.string().nullable(),
      conductorThreadId: z.string().nullable(),
      maxConcurrency: z.number(),
      structure: z.object({
        rules: z.number(),
        skills: z.array(z.string()),
        agents: z.array(z.string()),
        commands: z.array(z.string()),
        hooks: z.array(z.string()),
      }),
      apps: z.object({
        docs: z.boolean(),
        sheets: z.boolean(),
        artifacts: z.boolean(),
      }),
      artifacts: z.array(z.string()),
      runs: z.array(runSchema),
    }),
  },
  conductor_start: {
    input: z.object({
      projectId: z.string(),
      brief: z.string().trim().min(1).max(12000),
      parentThreadId: z.string().optional(),
    }),
    output: z.object({ runId: z.string() }),
  },
});

const CHANGED_TOPIC = "conductor-changed";
const BRAIN_PATH = ".cloudroom/project.md";
const HEADER_ROW = ["task id", "title", "owner thread", "status", "output", "updated at"];

const plannerOutputSchema = z.object({
  summary: z.string().optional(),
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(140),
        prompt: z.string().trim().min(1).max(6000),
        kind: z.enum(["visible", "hidden"]).default("visible"),
        agent: z.string().trim().max(80).optional(),
      }),
    )
    .min(1),
  loops: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        every: z.string().trim().min(1).max(40),
        prompt: z.string().trim().min(1).max(6000),
      }),
    )
    .optional(),
});

export default async function plugin(room: RoomPluginApi) {
  room.log.info("Project Conductor loaded");

  const settings = room.settings.define({
    composioBin: {
      type: "string",
      label: "Composio CLI binary",
      default: "composio",
    },
    maxConcurrency: {
      type: "number",
      label: "Max concurrent child chats (default)",
      experimental_schema: z.number().int().min(1).max(10),
      default: 3,
    },
    maxTasks: {
      type: "number",
      label: "Max tasks per run (default)",
      experimental_schema: z.number().int().min(1).max(12),
      default: 6,
    },
    slackBotToken: {
      type: "string",
      label: "Owner Slack bot token (xoxb-…)",
      description: "Slack app for project Owners (Socket Mode). Leave empty to turn Slack off.",
      secret: true,
      default: "",
    },
    slackAppToken: {
      type: "string",
      label: "Owner Slack app-level token (xapp-…)",
      description: "Basic Information → App-Level Tokens, scope connections:write.",
      secret: true,
      default: "",
    },
    slackAllowedUsers: {
      type: "string",
      label: "Who can ask the Owners (Slack member IDs)",
      description: "Comma-separated U… IDs. Requests run on this computer with your access.",
      default: "",
    },
    slackDefaultOwner: {
      type: "string",
      label: "Default Owner handle for Slack DMs",
      description: "Which Owner answers a DM or a mention that doesn't name one. Empty: the first Owner.",
      default: "",
    },
    workerTimeoutMinutes: {
      type: "number",
      label: "Worker timeout (minutes)",
      experimental_schema: z.number().int().min(1).max(180),
      default: 20,
    },
  });

  const db = room.storage.database();
  room.storage.migrate(db, [
    `CREATE TABLE IF NOT EXISTS conductor_links (
      project_id TEXT PRIMARY KEY,
      doc_id TEXT,
      sheet_id TEXT,
      sheet_tab TEXT,
      conductor_thread_id TEXT,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS conductor_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      brief TEXT NOT NULL,
      parent_thread_id TEXT,
      planner_thread_id TEXT,
      status TEXT NOT NULL,
      phase TEXT NOT NULL,
      summary TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS conductor_tasks (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      thread_id TEXT,
      output TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `ALTER TABLE conductor_tasks ADD COLUMN agent TEXT`,
    ...OWNER_MIGRATIONS,
  ]);

  const q = {
    getLinks: db.prepare("SELECT * FROM conductor_links WHERE project_id = ?"),
    upsertLinks: db.prepare(
      `INSERT INTO conductor_links (project_id, doc_id, sheet_id, sheet_tab, conductor_thread_id, updated_at)
       VALUES (@project_id, @doc_id, @sheet_id, @sheet_tab, @conductor_thread_id, @updated_at)
       ON CONFLICT(project_id) DO UPDATE SET
         doc_id = excluded.doc_id,
         sheet_id = excluded.sheet_id,
         sheet_tab = excluded.sheet_tab,
         conductor_thread_id = excluded.conductor_thread_id,
         updated_at = excluded.updated_at`,
    ),
    insertRun: db.prepare(
      `INSERT INTO conductor_runs (id, project_id, brief, parent_thread_id, planner_thread_id, status, phase, summary, error, created_at, updated_at)
       VALUES (@id, @project_id, @brief, @parent_thread_id, @planner_thread_id, @status, @phase, @summary, @error, @created_at, @updated_at)`,
    ),
    getRun: db.prepare("SELECT * FROM conductor_runs WHERE id = ?"),
    latestRuns: db.prepare("SELECT * FROM conductor_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 5"),
    incompleteRuns: db.prepare("SELECT * FROM conductor_runs WHERE status NOT IN ('done', 'error') ORDER BY created_at ASC"),
    updateRun: db.prepare(
      `UPDATE conductor_runs SET
         parent_thread_id = COALESCE(@parent_thread_id, parent_thread_id),
         planner_thread_id = COALESCE(@planner_thread_id, planner_thread_id),
         status = COALESCE(@status, status),
         phase = COALESCE(@phase, phase),
         summary = CASE WHEN @set_summary = 1 THEN @summary ELSE summary END,
         error = CASE WHEN @set_error = 1 THEN @error ELSE error END,
         updated_at = @updated_at
       WHERE id = @id`,
    ),
    insertTask: db.prepare(
      `INSERT INTO conductor_tasks (id, run_id, project_id, seq, title, prompt, kind, agent, status, thread_id, output, error, created_at, updated_at)
       VALUES (@id, @run_id, @project_id, @seq, @title, @prompt, @kind, @agent, @status, @thread_id, @output, @error, @created_at, @updated_at)`,
    ),
    getTask: db.prepare("SELECT * FROM conductor_tasks WHERE id = ?"),
    tasksForRun: db.prepare("SELECT * FROM conductor_tasks WHERE run_id = ? ORDER BY seq ASC"),
    updateTask: db.prepare(
      `UPDATE conductor_tasks SET
         status = COALESCE(@status, status),
         thread_id = COALESCE(@thread_id, thread_id),
         output = CASE WHEN @set_output = 1 THEN @output ELSE output END,
         error = CASE WHEN @set_error = 1 THEN @error ELSE error END,
         updated_at = @updated_at
       WHERE id = @id`,
    ),
  };

  const lifecycle = new AbortController();
  const activeRuns = new Map<string, Promise<void>>();

  const publish = (projectId: string, runId?: string) => {
    try {
      room.realtime.publish(CHANGED_TOPIC, { projectId, runId: runId ?? null });
    } catch {
      /* realtime is best effort */
    }
  };

  const now = () => Date.now();
  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("Aborted"));
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("Aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  const getLinks = (projectId: string): LinkRow | undefined =>
    q.getLinks.get(projectId) as LinkRow | undefined;

  const saveLinks = (row: LinkRow) => {
    q.upsertLinks.run(row);
  };

  const blankLinks = (projectId: string): LinkRow => ({
    project_id: projectId,
    doc_id: null,
    sheet_id: null,
    sheet_tab: "Sheet1",
    conductor_thread_id: null,
    updated_at: now(),
  });

  const extractId = (value: string, kind: "doc" | "sheet"): string => {
    const v = value.trim().replace(/^["']|["']$/g, "");
    if (!v) return "";
    const patterns =
      kind === "doc"
        ? [/\/document\/d\/([^/?#\s]+)/i, /[?&]id=([^&#\s]+)/i]
        : [/\/spreadsheets\/d\/([^/?#\s]+)/i];
    for (const pattern of patterns) {
      const match = v.match(pattern);
      if (match?.[1]) return match[1];
    }
    return v;
  };

  const parseBrain = (content: string) => {
    const out: {
      doc?: string;
      sheet?: string;
      sheetTab?: string;
      maxConcurrency?: number;
      maxTasks?: number;
    } = {};
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*(doc|sheet|sheetTab|maxConcurrency|maxTasks)\s*:\s*(.*?)\s*$/i);
      if (!match) continue;
      const key = match[1]!.toLowerCase();
      const value = match[2]!.trim();
      if (!value) continue;
      if (key === "doc") out.doc = extractId(value, "doc");
      else if (key === "sheet") out.sheet = extractId(value, "sheet");
      else if (key === "sheettab") out.sheetTab = value;
      else if (key === "maxconcurrency") {
        const n = Number(value);
        if (Number.isFinite(n)) out.maxConcurrency = Math.max(1, Math.min(10, Math.round(n)));
      } else if (key === "maxtasks") {
        const n = Number(value);
        if (Number.isFinite(n)) out.maxTasks = Math.max(1, Math.min(12, Math.round(n)));
      }
    }
    return out;
  };

  const readProjectBrain = async (projectId: string) => {
    const project = await room.sdk.projects.get({ projectId });
    const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
    let content = "";
    try {
      const file = await room.sdk.projects.fileContent({ projectId, path: BRAIN_PATH });
      content =
        file.contentEncoding === "base64"
          ? Buffer.from(file.content, "base64").toString("utf8")
          : file.content;
    } catch {
      if (source) {
        try {
          const file = await room.sdk.files.read({
            hostId: source.hostId,
            path: `${source.path.replace(/\/+$/, "")}/${BRAIN_PATH}`,
          });
          content =
            file.contentEncoding === "base64"
              ? Buffer.from(file.content, "base64").toString("utf8")
              : file.content;
        } catch {
          /* no brain file yet */
        }
      }
    }
    return { project, projectPath: source?.path ?? null, brain: content };
  };

  const readWorkspaceText = async (
    projectId: string,
    relPath: string,
    source?: { hostId: string; path: string },
  ): Promise<string | null> => {
    try {
      const file = await room.sdk.projects.fileContent({ projectId, path: relPath });
      return file.contentEncoding === "base64"
        ? Buffer.from(file.content, "base64").toString("utf8")
        : file.content;
    } catch {
      /* try host file below */
    }
    if (!source) return null;
    try {
      const file = await room.sdk.files.read({
        hostId: source.hostId,
        path: `${source.path.replace(/\/+$/, "")}/${relPath}`,
      });
      return file.contentEncoding === "base64"
        ? Buffer.from(file.content, "base64").toString("utf8")
        : file.content;
    } catch {
      return null;
    }
  };

  const parseFrontmatter = (text: string, fallbackName: string) => {
    let name = fallbackName;
    let description = "";
    let body = text.trim();
    const match = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/);
    if (match) {
      const meta = match[1]!;
      const nameMatch = meta.match(/^\s*name\s*:\s*(.+?)\s*$/m);
      const descMatch = meta.match(/^\s*description\s*:\s*(.+?)\s*$/m);
      if (nameMatch?.[1]) name = nameMatch[1].replace(/^["']|["']$/g, "").trim();
      if (descMatch?.[1]) description = descMatch[1].replace(/^["']|["']$/g, "").trim();
      body = text.slice(match[0].length).trim();
    }
    return { name, description, body };
  };

  type ProjectStructure = {
    rules: { name: string; content: string }[];
    agents: { name: string; description: string; instructions: string }[];
    skills: { name: string; description: string; instructions: string }[];
    commands: { name: string; description: string; template: string }[];
    hooks: string[];
    settings: Record<string, any>;
    connections: Record<string, any>;
  };

  const readProjectStructure = async (
    projectId: string,
    projectArg?: any,
  ): Promise<ProjectStructure> => {
    const project = projectArg ?? (await room.sdk.projects.get({ projectId }));
    const source = project.sources?.find((s: any) => s.isDefault) ?? project.sources?.[0];
    const sourceRef = source ? { hostId: source.hostId, path: source.path } : undefined;
    const sourcePath = source?.path ? String(source.path).replace(/\/+$/, "") : "";

    const readJson = async (rel: string) => {
      const text = await readWorkspaceText(projectId, rel, sourceRef);
      if (!text) return {};
      try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : {};
      } catch {
        return {};
      }
    };
    const baseSettings = await readJson(".cloudroom/settings.json");
    const localSettings = await readJson(".cloudroom/settings.local.json");
    const settings = {
      ...baseSettings,
      ...localSettings,
      ...(baseSettings.apps || localSettings.apps
        ? { apps: { ...(baseSettings.apps || {}), ...(localSettings.apps || {}) } }
        : {}),
    };
    const connections = await readJson(".cloudroom/connections.json");

    const listDir = async (dir: string, _recursive = false): Promise<string[]> => {
      if (!source) return [];
      try {
        const res = await room.sdk.files.listPaths({
          hostId: source.hostId,
          path: `${sourcePath}/${dir}`,
          includeFiles: true,
          includeDirectories: true,
          includeHidden: false,
          limit: 200,
        });
        const out: string[] = [];
        for (const entry of res.paths) {
          if (entry.kind !== "file") continue;
          const rawPath = String(entry.path || entry.name || "");
          const rel = `${dir}/${rawPath.replace(/^\/+/, "")}`;
          out.push(rel);
        }
        return [...new Set(out)];
      } catch {
        return [];
      }
    };

    const readDocs = async (dir: string, suffix: string, recursive = false) => {
      const paths = (await listDir(dir, recursive)).filter((rel) => rel.endsWith(suffix)).sort();
      const docs: { rel: string; name: string; description: string; body: string }[] = [];
      for (const rel of paths.slice(0, 40)) {
        const text = await readWorkspaceText(projectId, rel, sourceRef);
        if (!text) continue;
        const base = rel.split("/").pop() || rel;
        const fallback = base === "SKILL.md" ? rel.split("/").slice(-2, -1)[0] || "skill" : base.replace(/\.md$/i, "");
        const parsed = parseFrontmatter(text, fallback);
        docs.push({ rel, name: parsed.name, description: parsed.description, body: parsed.body });
      }
      return docs;
    };

    const ruleDocs = await readDocs(".cloudroom/rules", ".md");
    const agentDocs = await readDocs(".cloudroom/agents", ".md");
    const skillDocs = await readDocs(".cloudroom/skills", "SKILL.md", true);
    const commandDocs = await readDocs(".cloudroom/commands", ".md");
    const hooks = (await listDir(".cloudroom/hooks"))
      .filter((rel) => rel.endsWith(".sh"))
      .map((rel) => rel.split("/").pop() || rel)
      .sort();

    return {
      rules: ruleDocs.map((doc) => ({ name: doc.name, content: doc.body })),
      agents: agentDocs.map((doc) => ({
        name: doc.name,
        description: doc.description,
        instructions: doc.body,
      })),
      skills: skillDocs.map((doc) => ({
        name: doc.name,
        description: doc.description,
        instructions: doc.body,
      })),
      commands: commandDocs.map((doc) => ({
        name: doc.name,
        description: doc.description,
        template: doc.body,
      })),
      hooks,
      settings,
      connections,
    };
  };

  const structureContext = (structure: ProjectStructure, cfgApps?: { docs: boolean; sheets: boolean; artifacts: boolean }) => {
    const parts: string[] = [];
    if (structure.rules.length) {
      parts.push(
        "## Project rules (.cloudroom/rules)\n" +
          structure.rules
            .map((rule) => `### ${rule.name}\n${rule.content.slice(0, 2000)}`)
            .join("\n\n")
            .slice(0, 6000),
      );
    }
    if (structure.agents.length) {
      parts.push(
        "## Specialist agents (.cloudroom/agents) — assign the matching agent name to tasks when useful\n" +
          structure.agents.map((a) => `- ${a.name}: ${a.description || "(no description)"}`).join("\n"),
      );
    }
    if (structure.skills.length) {
      parts.push(
        "## Project skills (.cloudroom/skills) — auto-apply when relevant\n" +
          structure.skills
            .map((skill) => `### ${skill.name}: ${skill.description}\n${skill.instructions.slice(0, 1200)}`)
            .join("\n\n")
            .slice(0, 5000),
      );
    }
    if (structure.commands.length) {
      parts.push(
        "## Project commands (.cloudroom/commands) — reusable prompt templates\n" +
          structure.commands.map((c) => `- /${c.name}: ${c.description || "(no description)"}`).join("\n"),
      );
    }
    const connections = structure.connections || {};
    const appBits = [
      cfgApps?.docs ? "Google Docs (project_conductor_doc_* tools)" : null,
      cfgApps?.sheets ? "Google Sheets (project_conductor_sheet_* tools)" : null,
      cfgApps?.artifacts ? "Artifacts (project_conductor_artifact_* tools; files under .cloudroom/artifacts)" : null,
    ].filter(Boolean);
    if (appBits.length) {
      parts.push(`## Built-in apps\n${appBits.map((v) => `- ${v}`).join("\n")}`);
    }
    const mcp = connections.mcpServers && typeof connections.mcpServers === "object"
      ? Object.keys(connections.mcpServers)
      : [];
    if (mcp.length) parts.push(`## Project connections (.cloudroom/connections.json)\n- MCP servers: ${mcp.join(", ")}`);
    return parts.join("\n\n").slice(0, 12000);
  };

  const resolveLinks = async (projectId: string, brain: string): Promise<LinkRow> => {
    const parsed = parseBrain(brain);
    const existing = getLinks(projectId) ?? blankLinks(projectId);
    const next: LinkRow = {
      ...existing,
      doc_id: existing.doc_id || parsed.doc || null,
      sheet_id: existing.sheet_id || parsed.sheet || null,
      sheet_tab: existing.sheet_tab || parsed.sheetTab || "Sheet1",
      updated_at: now(),
    };
    if (!existing.doc_id && parsed.doc) next.doc_id = parsed.doc;
    if (!existing.sheet_id && parsed.sheet) next.sheet_id = parsed.sheet;
    if (
      next.doc_id !== existing.doc_id ||
      next.sheet_id !== existing.sheet_id ||
      next.sheet_tab !== existing.sheet_tab ||
      next.conductor_thread_id !== existing.conductor_thread_id ||
      !getLinks(projectId)
    ) {
      saveLinks(next);
    }
    return next;
  };

  const configFor = async (projectId: string, brain: string, structure?: ProjectStructure) => {
    const settingsValue = await settings.get();
    const parsed = parseBrain(brain);
    const struct = structure ?? (await readProjectStructure(projectId));
    const s = struct.settings || {};
    const numberOr = (value: any, fallback: number) => {
      const n = Number(value);
      return Number.isFinite(n) ? n : fallback;
    };
    const connectionApps = (struct.connections?.apps || {}) as Record<string, any>;
    const settingApps = (s.apps || {}) as Record<string, any>;
    const appEnabled = (name: string, fallback: boolean) => {
      if (typeof settingApps[name] === "boolean") return settingApps[name] as boolean;
      if (typeof connectionApps[name]?.enabled === "boolean") return connectionApps[name].enabled as boolean;
      return fallback;
    };
    return {
      maxConcurrency: Math.max(1, Math.min(10, Math.round(numberOr(s.maxConcurrency, parsed.maxConcurrency ?? settingsValue.maxConcurrency)))),
      maxTasks: Math.max(1, Math.min(12, Math.round(numberOr(s.maxTasks, parsed.maxTasks ?? settingsValue.maxTasks)))),
      composioBin: settingsValue.composioBin,
      workerTimeoutMs: Math.max(1, numberOr(s.workerTimeoutMinutes, settingsValue.workerTimeoutMinutes)) * 60_000,
      stallMs: Math.max(1, numberOr(s.stallMinutes, 10)) * 60_000,
      autoLoops: typeof s.autoLoops === "boolean" ? s.autoLoops : true,
      directorEscalation: typeof s.directorEscalation === "boolean" ? s.directorEscalation : true,
      apps: {
        docs: appEnabled("docs", true),
        sheets: appEnabled("sheets", true),
        artifacts: appEnabled("artifacts", true),
      },
      structure: struct,
    };
  };

  // ---------- Composio: Google Docs + Sheets ----------

  const runComposio = async (slug: string, args: unknown, binSetting: string, signal?: AbortSignal) => {
    const candidates = [binSetting, `${homedir()}/.composio/composio`, "composio"].filter(
      (value): value is string => Boolean(value),
    );
    let lastError: unknown;
    for (const bin of [...new Set(candidates)]) {
      try {
        const { stdout } = await execFileAsync(
          bin,
          ["execute", slug, "-d", JSON.stringify(args)],
          {
            timeout: 120_000,
            maxBuffer: 10 * 1024 * 1024,
            env: process.env,
            signal,
          },
        );
        const text = String(stdout).trim();
        let parsed: any;
        try {
          parsed = JSON.parse(text);
        } catch {
          const start = text.indexOf("{");
          const end = text.lastIndexOf("}");
          parsed = start >= 0 && end > start ? JSON.parse(text.slice(start, end + 1)) : text;
        }
        if (parsed && typeof parsed === "object") {
          if (parsed.successful === false || parsed.error) {
            throw new Error(String(parsed.error ?? `${slug} failed`));
          }
          return parsed.data ?? parsed;
        }
        return parsed;
      } catch (error: any) {
        lastError = error;
        if (error?.code === "ENOENT" || /ENOENT/.test(String(error?.message ?? ""))) continue;
        throw error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`Could not run Composio for ${slug}`);
  };

  const linksFor = async (projectId: string) => {
    const { brain } = await readProjectBrain(projectId);
    return resolveLinks(projectId, brain);
  };

  const docRead = async (projectId: string, signal?: AbortSignal) => {
    const links = await linksFor(projectId);
    if (!links.doc_id) throw new Error("No Google Doc linked. Run `room-cli project-conductor link --doc <id>` or `... doc create`.");
    const cfg = await settings.get();
    const data = await runComposio(
      "GOOGLEDOCS_GET_DOCUMENT_PLAINTEXT",
      { document_id: links.doc_id },
      cfg.composioBin,
      signal,
    );
    return String(
      data?.text ?? data?.plain_text ?? data?.content ?? data?.document?.text ?? JSON.stringify(data),
    );
  };

  const docAppend = async (projectId: string, text: string, signal?: AbortSignal) => {
    const links = await linksFor(projectId);
    if (!links.doc_id) throw new Error("No Google Doc linked. Run `room-cli project-conductor link --doc <id>` or `... doc create`.");
    const cfg = await settings.get();
    const body = text.startsWith("\n") ? text : `\n\n${text}`;
    const data = await runComposio(
      "GOOGLEDOCS_UPDATE_EXISTING_DOCUMENT",
      { document_id: links.doc_id, edit_docs: [{ insertText: { text: body } }] },
      cfg.composioBin,
      signal,
    );
    return data;
  };

  const docCreate = async (projectId: string, title: string, text: string) => {
    const cfg = await settings.get();
    const data = await runComposio(
      "GOOGLEDOCS_CREATE_DOCUMENT",
      { title, text },
      cfg.composioBin,
    );
    const blob = JSON.stringify(data);
    const match = blob.match(/\/document\/d\/([A-Za-z0-9_-]+)/);
    const docId = String(data?.documentId ?? data?.document_id ?? data?.id ?? match?.[1] ?? "").trim();
    if (!docId) throw new Error(`Google Docs created a document but no id was returned: ${blob.slice(0, 300)}`);
    const links = await linksFor(projectId);
    saveLinks({ ...links, doc_id: docId, updated_at: now() });
    return { docId, url: `https://docs.google.com/document/d/${docId}/edit`, raw: data };
  };

  const normalizeRows = (data: any): any[][] => {
    const raw = data?.values ?? data?.data?.values ?? data?.rows ?? data;
    if (!Array.isArray(raw)) return [];
    return raw.map((row) => (Array.isArray(row) ? row : [row]));
  };

  const sheetReadRaw = async (projectId: string, range?: string, signal?: AbortSignal) => {
    const links = await linksFor(projectId);
    if (!links.sheet_id) throw new Error("No Google Sheet linked. Run `room-cli project-conductor link --sheet <id>`.");
    const tab = links.sheet_tab || "Sheet1";
    const cfg = await settings.get();
    const data = await runComposio(
      "GOOGLESHEETS_VALUES_GET",
      { spreadsheet_id: links.sheet_id, range: range || `${tab}!A1:F200` },
      cfg.composioBin,
      signal,
    );
    return { rows: normalizeRows(data), data };
  };

  const sheetUpdate = async (
    projectId: string,
    range: string,
    values: (string | number | boolean | null)[][],
    signal?: AbortSignal,
  ) => {
    const links = await linksFor(projectId);
    if (!links.sheet_id) throw new Error("No Google Sheet linked.");
    const cfg = await settings.get();
    return runComposio(
      "GOOGLESHEETS_VALUES_UPDATE",
      {
        spreadsheet_id: links.sheet_id,
        range,
        value_input_option: "USER_ENTERED",
        values,
      },
      cfg.composioBin,
      signal,
    );
  };

  const sheetAppend = async (
    projectId: string,
    values: (string | number | boolean | null)[][],
    range?: string,
    signal?: AbortSignal,
  ) => {
    const links = await linksFor(projectId);
    if (!links.sheet_id) throw new Error("No Google Sheet linked.");
    const tab = links.sheet_tab || "Sheet1";
    const cfg = await settings.get();
    return runComposio(
      "GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND",
      {
        spreadsheetId: links.sheet_id,
        range: range || `${tab}!A:F`,
        valueInputOption: "USER_ENTERED",
        values,
      },
      cfg.composioBin,
      signal,
    );
  };

  const sheetSyncQueues = new Map<string, Promise<void>>();

  const syncTaskToSheetInner = async (projectId: string, task: TaskRow, signal?: AbortSignal) => {
    const links = await linksFor(projectId);
    if (!links.sheet_id) return;
    const tab = links.sheet_tab || "Sheet1";
    try {
      const { rows } = await sheetReadRaw(projectId, `${tab}!A1:F200`, signal);
      if (rows.length === 0) {
        await sheetUpdate(projectId, `${tab}!A1:F1`, [HEADER_ROW], signal);
      }
      const outputPreview = String(task.output ?? task.error ?? "")
        .replace(/\s+/g, " ")
        .slice(0, 500);
      const row = [
        task.id,
        task.title,
        task.thread_id ?? "",
        task.status,
        outputPreview,
        new Date(task.updated_at).toISOString(),
      ];
      const rowIndex = rows.findIndex((r) => String(r?.[0] ?? "").trim() === task.id);
      if (rowIndex >= 0) {
        const sheetRow = rowIndex + 1;
        await sheetUpdate(projectId, `${tab}!A${sheetRow}:F${sheetRow}`, [row], signal);
      } else {
        await sheetAppend(projectId, [row], `${tab}!A:F`, signal);
      }
    } catch (error) {
      room.log.warn(`Sheet sync failed for ${task.id}: ${String(error)}`);
    }
  };

  const syncTaskToSheet = (projectId: string, task: TaskRow, signal?: AbortSignal) => {
    const previous = sheetSyncQueues.get(projectId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => syncTaskToSheetInner(projectId, task, signal));
    const tracked = next.finally(() => {
      if (sheetSyncQueues.get(projectId) === tracked) sheetSyncQueues.delete(projectId);
    });
    sheetSyncQueues.set(projectId, tracked);
    return next;
  };

  // ---------- built-in apps: artifacts ----------

  const artifactDirName = (structure?: ProjectStructure) => {
    const configured = structure?.connections?.apps?.artifacts?.directory;
    if (typeof configured === "string" && configured.trim() && !configured.includes("..")) {
      return configured.trim().replace(/^\/+|\/+$/g, "") || ".cloudroom/artifacts";
    }
    return ".cloudroom/artifacts";
  };

  const artifactProjectSource = async (projectId: string) => {
    const project = await room.sdk.projects.get({ projectId });
    const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
    if (!source) throw new Error("Project has no workspace source.");
    return { project, source };
  };

  const safeArtifactName = (name: string) => {
    const cleaned = name.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleaned || cleaned.split("/").some((part) => part === ".." || part === ".")) {
      throw new Error("Artifact name must be a relative path without '..'.");
    }
    return cleaned;
  };

  const artifactWrite = async (projectId: string, name: string, content: string) => {
    const { project, source } = await artifactProjectSource(projectId);
    const structure = await readProjectStructure(projectId, project);
    const dir = artifactDirName(structure);
    const rel = safeArtifactName(name);
    const abs = `${String(source.path).replace(/\/+$/, "")}/${dir}/${rel}`;
    await room.sdk.files.write({
      hostId: source.hostId,
      path: abs,
      content,
      createParents: true,
    });
    return `${dir}/${rel}`;
  };

  const artifactRead = async (projectId: string, name: string) => {
    const { project, source } = await artifactProjectSource(projectId);
    const structure = await readProjectStructure(projectId, project);
    const dir = artifactDirName(structure);
    const rel = safeArtifactName(name);
    const file = await room.sdk.files.read({
      hostId: source.hostId,
      path: `${String(source.path).replace(/\/+$/, "")}/${dir}/${rel}`,
    });
    return file.contentEncoding === "base64"
      ? Buffer.from(file.content, "base64").toString("utf8")
      : file.content;
  };

  const artifactList = async (projectId: string, structure?: ProjectStructure) => {
    const { project, source } = await artifactProjectSource(projectId);
    const struct = structure ?? (await readProjectStructure(projectId, project));
    const dir = artifactDirName(struct);
    const base = `${String(source.path).replace(/\/+$/, "")}/${dir}`;
    try {
      const res = await room.sdk.files.listPaths({
        hostId: source.hostId,
        path: base,
        includeFiles: true,
        includeDirectories: false,
        includeHidden: false,
        limit: 200,
      });
      return res.paths
        .filter(
          (entry) =>
            entry.kind === "file" &&
            !String(entry.name || "").startsWith(".") &&
            !String(entry.path || "").split("/").pop()!.startsWith("."),
        )
        .map((entry) => String(entry.path || entry.name || "").replace(/^\/+/, ""))
        .filter(Boolean)
        .sort();
    } catch {
      return [];
    }
  };

  // ---------- hooks, director, loops ----------

  const roomCliBin = () => {
    if (process.env.ROOM_CLI) return process.env.ROOM_CLI;
    const local = `${homedir()}/.local/bin/room-cli`;
    return existsSync(local) ? local : "room-cli";
  };
  const runRoomCli = async (args: string[], opts: { timeout?: number } = {}) => {
    const { stdout } = await execFileAsync(roomCliBin(), args, {
      timeout: opts.timeout ?? 60_000,
      maxBuffer: 4 * 1024 * 1024,
      env: process.env,
    });
    return String(stdout);
  };

  const runHook = async (projectId: string, event: string, payload: Record<string, unknown>) => {
    try {
      const project = await room.sdk.projects.get({ projectId });
      const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
      if (!source) return;
      const scriptPath = `${String(source.path).replace(/\/+$/, "")}/.cloudroom/hooks/${event}.sh`;
      if (!existsSync(scriptPath)) return;
      await execFileAsync("bash", [scriptPath], {
        cwd: source.path,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          CONDUCTOR_EVENT: event,
          CONDUCTOR_PROJECT_ID: projectId,
          CONDUCTOR_PAYLOAD_JSON: JSON.stringify(payload),
        },
      });
    } catch (error) {
      room.log.warn(`Hook ${event} failed for ${projectId}: ${String(error)}`);
    }
  };

  const escalateToDirector = async (projectId: string, message: string, signal?: AbortSignal) => {
    const { project } = await readProjectBrain(projectId);
    const { stdout } = await execFileAsync(roomCliBin(), ["director", "open"], {
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
      env: process.env,
      signal,
    });
    const match = String(stdout).match(/thr_[A-Za-z0-9]+/);
    if (!match?.[0]) throw new Error("Could not resolve the Director thread.");
    const directorThreadId = match[0];
    await room.sdk.threads.send({
      threadId: directorThreadId,
      mode: "auto",
      input: [
        {
          type: "text",
          text: `[Project Conductor — ${project.name}] ${message}`,
          mentions: [],
        },
      ],
    });
    return directorThreadId;
  };

  const resolveAgent = async (projectId: string, sourceThreadId?: string | null) => {
    let providerId = "";
    let model = "";
    let reasoning = "medium";
    const readThread = async (threadId: string | null | undefined) => {
      if (!threadId) return;
      try {
        const def: any = await room.sdk.threads.defaultExecutionOptions({ threadId });
        if (def?.providerId) providerId = providerId || String(def.providerId);
        if (def?.model) model = model || String(def.model);
        if (def?.reasoningLevel) reasoning = String(def.reasoningLevel);
      } catch {
        /* try other sources */
      }
    };
    await readThread(sourceThreadId);
    if (!providerId || !model) {
      try {
        const def: any = await room.sdk.projects.defaultExecutionOptions({
          projectId: projectId,
        });
        if (def?.providerId) providerId = providerId || String(def.providerId);
        if (def?.model) model = model || String(def.model);
        if (def?.reasoningLevel) reasoning = String(def.reasoningLevel);
      } catch {
        /* fall through */
      }
    }
    if (!providerId || !model) {
      try {
        const links = await linksFor(projectId);
        await readThread(links.conductor_thread_id);
      } catch {
        /* fall through */
      }
    }
    if (!providerId || !model) {
      throw new Error("Could not resolve a provider/model for the loop. Set a default model or pass a thread.");
    }
    return { providerId, model, reasoning };
  };

  const createLoop = async (args: {
    projectId: string;
    name: string;
    every: string;
    prompt: string;
    sourceThreadId?: string | null;
    signal?: AbortSignal;
  }) => {
    const { providerId, model, reasoning } = await resolveAgent(args.projectId, args.sourceThreadId);
    // Idempotency: reuse an existing loop with the same name instead of creating duplicates.
    try {
      const { stdout: listOut } = await execFileAsync(
        roomCliBin(),
        ["loop", "list", "--project", args.projectId, "--json"],
        { timeout: 60_000, maxBuffer: 2 * 1024 * 1024, env: process.env, signal: args.signal },
      );
      const parsed: any = JSON.parse(String(listOut));
      const items: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.loops) ? parsed.loops : [];
      const existing = items.find(
        (item) => String(item?.name ?? "").trim().toLowerCase() === args.name.trim().toLowerCase(),
      );
      if (existing?.id) {
        return {
          loopId: String(existing.id),
          name: args.name,
          every: args.every,
          providerId,
          model,
          output: `Loop already exists: ${existing.id}`,
        };
      }
    } catch {
      /* proceed to create */
    }
    const cliArgs = [
      "loop",
      "create",
      "--project",
      args.projectId,
      "--name",
      args.name,
      "--every",
      args.every,
      "--prompt",
      args.prompt,
      "--provider",
      providerId,
      "--model",
      model,
      "--reasoning",
      reasoning,
    ];
    const { stdout } = await execFileAsync(roomCliBin(), cliArgs, {
      timeout: 120_000,
      maxBuffer: 2 * 1024 * 1024,
      env: process.env,
      signal: args.signal,
    });
    const output = String(stdout).trim();
    const loopId = output.match(/(?:auto|loop)_[A-Za-z0-9_]+/)?.[0] ?? null;
    return { loopId, name: args.name, every: args.every, providerId, model, output };
  };

  // ---------- threads ----------

  const waitForThreadDone = async (
    threadId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ status: string; error?: string; timedOut?: boolean }> => {
    const started = Date.now();
    for (;;) {
      if (signal?.aborted) throw new Error("Aborted");
      try {
        const thread: any = await room.sdk.threads.get({ threadId });
        const status = String(thread?.status ?? "unknown");
        if (status === "idle" || status === "error") return { status };
      } catch (error) {
        return { status: "missing", error: String(error) };
      }
      if (Date.now() - started >= timeoutMs) return { status: "timeout", timedOut: true };
      await sleep(1500, signal);
    }
  };

  const cleanupHidden = async (threadId: string | null | undefined) => {
    if (!threadId) return;
    try {
      await room.sdk.threads.archive({ threadId });
    } catch {
      /* already archived or missing */
    }
    try {
      await room.sdk.threads.stop({ threadId });
    } catch {
      /* already stopped */
    }
  };

  const spawnChild = async (args: {
    projectId: string;
    parentThreadId?: string | null;
    title: string;
    prompt: string;
    visibility: TaskKind;
    requestId?: string;
    pluginMetadata?: Record<string, unknown>;
    worktree?: boolean;
    agent?: { providerId?: string; model?: string; reasoning?: string };
  }) => {
    // An explicit model (marked explicit so the server keeps it instead of the project default).
    const exec: Record<string, unknown> = {};
    const sources: Record<string, string> = {};
    if (args.agent?.model) {
      exec.model = args.agent.model;
      sources.model = "explicit";
      exec.providerId = args.agent.providerId || "claude-code";
      sources.providerId = "explicit";
    }
    if (args.agent?.reasoning) {
      exec.reasoningLevel = args.agent.reasoning;
      sources.reasoningLevel = "explicit";
    }
    const base = {
      ...exec,
      ...(Object.keys(sources).length ? { executionInputSources: sources } : {}),
      projectId: args.projectId,
      prompt: args.prompt,
      title: args.title,
      visibility: args.visibility,
      ...(args.parentThreadId ? { parentThreadId: args.parentThreadId } : {}),
      ...(args.requestId ? { requestId: args.requestId } : {}),
      pluginMetadata: {
        role: "task",
        ...(args.pluginMetadata ?? {}),
      },
    };
    if (args.worktree) {
      try {
        return await room.sdk.threads.spawn({
          ...base,
          environment: { type: "host", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
        });
      } catch (error) {
        // Not a git project, or worktrees unavailable: fall back to the default checkout.
        room.log.warn(`Worktree spawn failed, using the default checkout: ${String(error)}`);
      }
    }
    return room.sdk.threads.spawn({ ...base, environment: { type: "project-default" } });
  };

  const conductorPrompt = (projectName: string, brain: string) =>
    `You are the Project Conductor for the Cloudroom project "${projectName}".

Your persistent starting point is \`.cloudroom/project.md\`:
- Read it before coordinating.
- Keep it short and current. It is shared by every chat in this project.

Project structure (Claude Code-style, under \`.cloudroom/\`):
- \`project.md\` — durable brain, brief, links, caps (loaded automatically)
- \`settings.json\` + \`settings.local.json\` — conductor caps, apps, loop/director behavior
- \`connections.json\` — apps and MCP connection metadata
- \`rules/\` — standards injected into every planner, worker, and synthesizer
- \`agents/\` — specialist subagent roles the planner can assign
- \`skills/\` — auto-applied instruction sets included in context
- \`commands/\` — reusable prompt templates (\`project_conductor_command\`)
- \`hooks/\` — optional bash scripts for run/task lifecycle events
- \`artifacts/\` — the Artifacts app: deliverable files written by workers

How to work:
- If the request is small, answer inline.
- If it contains parallel workstreams, call the \`project_conductor_run\` tool (or run \`room-cli project-conductor run "<brief>"\`) to auto-spawn visible workstream chats and hidden subagents. The plugin plans, spawns them under you, tracks them in the Google Sheet, and records durable results in the Google Doc.
- Use \`project_conductor_spawn\` for a single extra child chat or hidden subagent.
- Use \`project_conductor_doc_read\`/\`project_conductor_doc_append\` (Google Docs), \`project_conductor_sheet_read\`/\`project_conductor_sheet_append\`/\`_update\` (Google Sheets), and \`project_conductor_artifact_write\`/\`_read\`/\`_list\` (Artifacts) for deliverables.
- Use \`project_conductor_command\` for saved \`.cloudroom/commands\` templates and \`project_conductor_loop_create\` for recurring work. The planner can also emit loops automatically.
- Stalled or failed tasks are escalated to the Director automatically. When child threads report back, merge their results into one concise answer and update the project Doc with decisions. Do not redo work a child finished.

Project brain:
${brain || "(no .cloudroom/project.md yet — run room-cli project-conductor init)"}`;

  const ensureConductorThread = async (
    projectId: string,
    projectName: string,
    brain: string,
    links: LinkRow,
  ) => {
    if (links.conductor_thread_id) {
      try {
        const thread: any = await room.sdk.threads.get({ threadId: links.conductor_thread_id });
        if (thread && !thread.archivedAt && !thread.deletedAt) return links.conductor_thread_id;
      } catch {
        /* stale id; recreate below */
      }
    }
    const thread = await room.sdk.threads.spawn({
      projectId,
      environment: { type: "project-default" },
      prompt: conductorPrompt(projectName, brain),
      title: `Project Conductor — ${projectName}`,
      visibility: "visible",
      pinned: true,
      pluginMetadata: { role: "conductor", projectId },
    });
    saveLinks({ ...links, conductor_thread_id: thread.id, updated_at: now() });
    return thread.id;
  };

  // ---------- DB helpers ----------

  const runRow = (id: string) => q.getRun.get(id) as RunRow | undefined;
  const taskRow = (id: string) => q.getTask.get(id) as TaskRow | undefined;
  const tasksFor = (runId: string) => q.tasksForRun.all(runId) as TaskRow[];

  const updateRunRow = (
    id: string,
    patch: {
      parent_thread_id?: string | null;
      planner_thread_id?: string | null;
      status?: string;
      phase?: string;
      summary?: string | null;
      error?: string | null;
      setSummary?: boolean;
      setError?: boolean;
    },
  ) => {
    q.updateRun.run({
      id,
      parent_thread_id: patch.parent_thread_id ?? null,
      planner_thread_id: patch.planner_thread_id ?? null,
      status: patch.status ?? null,
      phase: patch.phase ?? null,
      set_summary: patch.setSummary || patch.summary !== undefined ? 1 : 0,
      summary: patch.summary ?? null,
      set_error: patch.setError || patch.error !== undefined ? 1 : 0,
      error: patch.error ?? null,
      updated_at: now(),
    });
  };

  const updateTaskRow = (
    id: string,
    patch: {
      status?: TaskStatus;
      thread_id?: string | null;
      output?: string | null;
      error?: string | null;
      setOutput?: boolean;
      setError?: boolean;
    },
  ) => {
    q.updateTask.run({
      id,
      status: patch.status ?? null,
      thread_id: patch.thread_id ?? null,
      set_output: patch.setOutput || patch.output !== undefined ? 1 : 0,
      output: patch.output ?? null,
      set_error: patch.setError || patch.error !== undefined ? 1 : 0,
      error: patch.error ?? null,
      updated_at: now(),
    });
  };

  const runToDto = (run: RunRow) => ({
    id: run.id,
    brief: run.brief,
    status: run.status,
    phase: run.phase,
    summary: run.summary,
    error: run.error,
    parentThreadId: run.parent_thread_id,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    tasks: tasksFor(run.id).map((task) => ({
      id: task.id,
      runId: task.run_id,
      title: task.title,
      kind: task.kind,
      agent: task.agent,
      status: task.status,
      threadId: task.thread_id,
      output: task.output,
      error: task.error,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    })),
  });

  // ---------- run engine ----------

  const parsePlannerJson = (text: string) => {
    const cleaned = text
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "");
    let parsed: any;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf("{");
      const end = cleaned.lastIndexOf("}");
      if (start < 0 || end <= start) throw new Error("Planner did not return JSON");
      parsed = JSON.parse(cleaned.slice(start, end + 1));
    }
    return plannerOutputSchema.parse(parsed);
  };

  const boardSummaryForPlanner = async (projectId: string, signal?: AbortSignal) => {
    try {
      const { rows } = await sheetReadRaw(projectId, undefined, signal);
      const body = rows.slice(0, 25).map((row) => row.map((cell) => String(cell ?? "")).join(" | "));
      return body.join("\n").slice(0, 6000);
    } catch {
      return "";
    }
  };

  const planTasks = async (
    run: RunRow,
    projectName: string,
    brain: string,
    cfg: {
      maxTasks: number;
      composioBin: string;
      structure: ProjectStructure;
      apps: { docs: boolean; sheets: boolean; artifacts: boolean };
    },
    signal: AbortSignal,
  ): Promise<{
    tasks: { title: string; prompt: string; kind: TaskKind; agent?: string }[];
    loops: { name: string; every: string; prompt: string }[];
  }> => {
    const boardText = await boardSummaryForPlanner(run.project_id, signal);
    const structText = structureContext(cfg.structure, cfg.apps);
    const agentNames = cfg.structure.agents.map((a) => a.name);
    const plannerPrompt = `You are the planner for a Project Conductor run on the Cloudroom project "${projectName}".

Project brain (.cloudroom/project.md):
${brain || "(none)"}

${structText ? `${structText}\n` : ""}
${boardText ? `Current project board (Sheet rows):\n${boardText}\n` : ""}
New brief from the user:
${run.brief}

Split the brief into ${cfg.maxTasks} or fewer concrete tasks that can run in parallel.
Rules:
- Use "visible" for workstreams a person should watch in the sidebar (research, implementation, writing, analysis).
- Use "hidden" for narrow lookups, checks, or verification the user does not need to watch.
- Each task's prompt must be self-contained: include enough context that a fresh child chat can finish it without seeing this conversation.
- Give each task a clear definition of done. Prefer 2-4 tasks; do not split trivial work.
- If the brief is trivial, return one visible task.
- If a task fits one of the specialist agents listed above, set its "agent" to that exact agent name; otherwise omit it.
${agentNames.length ? `- Available agent names: ${agentNames.join(", ")}.` : "- No specialist agents are defined."}
- If the brief asks for recurring, monitoring, scheduled, or repeated work, add a matching entry to "loops". Only create loops the brief actually calls for; otherwise omit "loops" or return [].
- The built-in apps (Docs, Sheets, Artifacts) are available to workers through their tools. Tell workers to save substantial deliverables with the artifacts tools when useful.

Return ONLY a JSON object in this exact shape, no prose:
{"summary":"one-line plan","tasks":[{"title":"short title","prompt":"self-contained task prompt","kind":"visible","agent":"optional-agent-name"}],"loops":[{"name":"loop name","every":"1d","prompt":"self-contained recurring prompt"}]}`;

    let threadId = run.planner_thread_id;
    if (!threadId) {
      const planThread = await spawnChild({
        projectId: run.project_id,
        parentThreadId: run.parent_thread_id,
        title: `Plan: ${run.brief.slice(0, 60)}`,
        prompt: plannerPrompt,
        visibility: "hidden",
        requestId: `conductor-${run.id}-planner`,
        pluginMetadata: { runId: run.id, stage: "planner" },
      });
      threadId = planThread.id;
      updateRunRow(run.id, { planner_thread_id: threadId });
      publish(run.project_id, run.id);
    }

    try {
      const wait = await waitForThreadDone(threadId, 5 * 60_000, signal);
      const output = await room.sdk.threads.output({ threadId });
      const text = String(output?.output ?? "").trim();
      if (!text) {
        throw new Error(output?.error || wait.error || `Planner ended with status ${wait.status} and no output`);
      }
      const plan = parsePlannerJson(text);
      const canonicalAgent = (name?: string) => {
        if (!name) return undefined;
        const hit = cfg.structure.agents.find(
          (agent) => agent.name.toLowerCase() === name.toLowerCase(),
        );
        return hit?.name;
      };
      return {
        tasks: plan.tasks.slice(0, cfg.maxTasks).map((task) => ({
          title: task.title.slice(0, 140),
          prompt: task.prompt.slice(0, 6000),
          kind: task.kind as TaskKind,
          agent: canonicalAgent(task.agent),
        })),
        loops: (plan.loops ?? [])
          .slice(0, 5)
          .map((loop) => ({
            name: loop.name.slice(0, 120),
            every: loop.every.slice(0, 40),
            prompt: loop.prompt.slice(0, 6000),
          })),
      };
    } catch (error) {
      room.log.warn(`Planner failed for ${run.id}, using fallback task: ${String(error)}`);
      return {
        tasks: [
          {
            title: run.brief.slice(0, 80) || "Project task",
            prompt: run.brief,
            kind: "visible" as TaskKind,
          },
        ],
        loops: [],
      };
    } finally {
      await cleanupHidden(threadId);
    }
  };

  const workerPrompt = (args: {
    projectName: string;
    brain: string;
    structureText?: string;
    agentName?: string | null;
    agentInstructions?: string;
    run: RunRow;
    taskTitle: string;
    taskPrompt: string;
    kind: TaskKind;
  }) =>
    `You are a ${args.kind === "visible" ? "visible workstream chat" : "hidden subagent"} for the Project Conductor on "${args.projectName}".
${args.agentName ? `You are acting as the project specialist agent "${args.agentName}".\n${args.agentInstructions ? `${args.agentInstructions}\n` : ""}` : ""}
Project brain (.cloudroom/project.md):
${args.brain || "(none)"}

${args.structureText ? `${args.structureText}\n` : ""}
Overall brief:
${args.run.brief}

Your task: ${args.taskTitle}
${args.taskPrompt}

Work in the project workspace. Do not ask the user questions unless truly blocked; state blockers clearly. Use the Project Conductor app tools when useful: project_conductor_doc_read / project_conductor_doc_append for Google Docs, project_conductor_sheet_read / project_conductor_sheet_append for Google Sheets, and project_conductor_artifact_write / _read / _list for deliverables kept under .cloudroom/artifacts. Use project_conductor_loop_create if you discover recurring work that should be scheduled. End with a concise result: what you did, evidence or files, and what remains.`;

  const runTask = async (
    run: RunRow,
    task: TaskRow,
    projectName: string,
    brain: string,
    cfg: {
      composioBin: string;
      workerTimeoutMs: number;
      directorEscalation: boolean;
      apps: { docs: boolean; sheets: boolean; artifacts: boolean };
      structure: ProjectStructure;
    },
    signal: AbortSignal,
  ) => {
    let current = taskRow(task.id) ?? task;
    if (current.status === "done" || current.status === "failed") return current;
    const structureText = structureContext(cfg.structure, cfg.apps);

    try {
      if (!current.thread_id) {
        const agent = current.agent
          ? cfg.structure.agents.find(
              (candidate) => candidate.name.toLowerCase() === current.agent!.toLowerCase(),
            )
          : undefined;
        const spawned = await spawnChild({
          projectId: run.project_id,
          parentThreadId: run.parent_thread_id,
          title: current.title,
          prompt: workerPrompt({
            projectName,
            brain,
            structureText,
            agentName: agent?.name ?? current.agent,
            agentInstructions: agent?.instructions,
            run,
            taskTitle: current.title,
            taskPrompt: current.prompt,
            kind: current.kind,
          }),
          visibility: current.kind,
          requestId: `conductor-${run.id}-${current.id}`,
          pluginMetadata: { runId: run.id, taskId: current.id },
        });
        updateTaskRow(current.id, { thread_id: spawned.id, status: "running" });
        current = taskRow(current.id)!;
        publish(run.project_id, run.id);
        await syncTaskToSheet(run.project_id, current, signal);
      }

      const wait = await waitForThreadDone(current.thread_id!, cfg.workerTimeoutMs, signal);
      const output = await room.sdk.threads.output({ threadId: current.thread_id! });
      const text = String(output?.output ?? "").trim();
      const failed =
        wait.status === "error" || wait.status === "timeout" || wait.status === "missing";
      const errorText = failed
        ? wait.status === "timeout"
          ? `Timed out after ${Math.round(cfg.workerTimeoutMs / 60000)} minutes`
          : output?.error || wait.error || `Worker ended with status ${wait.status}`
        : null;
      const finalStatus: TaskStatus = failed ? "failed" : "done";
      updateTaskRow(current.id, {
        status: finalStatus,
        output: text.slice(0, 60_000),
        error: errorText,
        setOutput: true,
        setError: true,
      });
      current = taskRow(current.id)!;
      publish(run.project_id, run.id);
      await syncTaskToSheet(run.project_id, current, signal);

      await runHook(run.project_id, finalStatus === "failed" ? "task.failed" : "task.completed", {
        runId: run.id,
        taskId: current.id,
        threadId: current.thread_id,
        status: finalStatus,
        error: errorText,
      });
      if (finalStatus === "failed" && cfg.directorEscalation) {
        try {
          await escalateToDirector(
            run.project_id,
            `Run ${run.id} task "${current.title}" failed (thread ${current.thread_id ?? "none"}): ${errorText ?? "unknown error"}. Please help unblock this work.`,
            signal,
          );
        } catch (error) {
          room.log.warn(`Director escalation failed for ${current.id}: ${String(error)}`);
        }
      }

      try {
        const links = await linksFor(run.project_id);
        if (links.doc_id) {
          const section = `## Task: ${current.title}\n- task: ${current.id}\n- thread: ${current.thread_id ?? "none"}\n- agent: ${current.agent ?? "general"}\n- status: ${current.status}\n\n${(text || errorText || "(no output)").slice(0, 4000)}`;
          await docAppend(run.project_id, section, signal);
        }
      } catch (error) {
        room.log.warn(`Doc sync failed for ${current.id}: ${String(error)}`);
      }
      return current;
    } catch (error) {
      if (signal.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      updateTaskRow(current.id, { status: "failed", error: message, setError: true });
      const failedTask = taskRow(current.id)!;
      publish(run.project_id, run.id);
      await syncTaskToSheet(run.project_id, failedTask, signal);
      await runHook(run.project_id, "task.failed", {
        runId: run.id,
        taskId: failedTask.id,
        threadId: failedTask.thread_id,
        status: "failed",
        error: message,
      });
      if (cfg.directorEscalation) {
        try {
          await escalateToDirector(
            run.project_id,
            `Run ${run.id} task "${failedTask.title}" failed: ${message}. Please help unblock this work.`,
            signal,
          );
        } catch (error) {
          room.log.warn(`Director escalation failed for ${failedTask.id}: ${String(error)}`);
        }
      }
      return failedTask;
    } finally {
      if (current.kind === "hidden") {
        await cleanupHidden(current.thread_id);
      }
    }
  };

  const mapPool = async <T, R>(
    items: T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> => {
    const results = new Array<R>(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await fn(items[index]!, index);
      }
    });
    await Promise.all(workers);
    return results;
  };

  const fallbackSummary = (run: RunRow, tasks: TaskRow[]) => {
    const lines = tasks.map((task) => {
      const body = (task.output || task.error || "(no output)").trim();
      return `### ${task.title} (${task.status}${task.thread_id ? `, thread ${task.thread_id}` : ""})\n${body.slice(0, 2500)}`;
    });
    return `Run ${run.id} finished for: ${run.brief}\n\n${lines.join("\n\n")}`.slice(0, 12_000);
  };

  const synthesize = async (
    run: RunRow,
    projectName: string,
    tasks: TaskRow[],
    structureText: string,
    signal: AbortSignal,
  ) => {
    if (tasks.length === 0) return "No tasks were produced.";
    const taskText = tasks
      .map(
        (task) =>
          `## ${task.title}\n- status: ${task.status}\n- kind: ${task.kind}\n- agent: ${task.agent ?? "general"}\n- thread: ${task.thread_id ?? "none"}\n\n${(task.output || task.error || "(no output)").slice(0, 5000)}`,
      )
      .join("\n\n");
    const prompt = `You are synthesizing the results of a Project Conductor run for the Cloudroom project "${projectName}".

${structureText ? `${structureText}\n` : ""}
Brief:
${run.brief}

Child results:
${taskText}

Write a concise final answer the user can read in one pass:
- What was completed, with the strongest evidence or file paths.
- What failed or is still unverified.
- Concrete next steps, including any artifacts written under .cloudroom/artifacts.
Keep it under 700 words and do not invent facts not present above.`;

    let synthThreadId: string | null = null;
    try {
      const thread = await spawnChild({
        projectId: run.project_id,
        parentThreadId: run.parent_thread_id,
        title: `Synthesize: ${run.brief.slice(0, 50)}`,
        prompt,
        visibility: "hidden",
        requestId: `conductor-${run.id}-synthesizer`,
        pluginMetadata: { runId: run.id, stage: "synthesizer" },
      });
      synthThreadId = thread.id;
      const wait = await waitForThreadDone(thread.id, 5 * 60_000, signal);
      const output = await room.sdk.threads.output({ threadId: thread.id });
      const text = String(output?.output ?? "").trim();
      if (wait.status === "idle" && text) return text.slice(0, 12_000);
    } catch (error) {
      if (signal.aborted) throw error;
      room.log.warn(`Synthesizer failed for ${run.id}: ${String(error)}`);
    } finally {
      await cleanupHidden(synthThreadId);
    }
    return fallbackSummary(run, tasks);
  };

  const executeRun = async (runId: string, signal: AbortSignal) => {
    const run = runRow(runId);
    if (!run || run.status === "done" || run.status === "error") return;
    const { project, brain } = await readProjectBrain(run.project_id);
    const structure = await readProjectStructure(run.project_id, project);
    const cfg = await configFor(run.project_id, brain, structure);
    const links = await resolveLinks(run.project_id, brain);
    const structText = structureContext(structure, cfg.apps);

    updateRunRow(runId, { status: "running", phase: "planning" });
    publish(run.project_id, runId);
    await runHook(run.project_id, "run.started", { runId, brief: run.brief });

    let tasks = tasksFor(runId);
    if (tasks.length === 0) {
      const planned = await planTasks(
        run,
        project.name,
        brain,
        { maxTasks: cfg.maxTasks, composioBin: cfg.composioBin, structure, apps: cfg.apps },
        signal,
      );
      await room.storage.kv.set(`loops:${run.id}`, planned.loops);
      for (let i = 0; i < planned.tasks.length; i++) {
        const item = planned.tasks[i]!;
        const taskId = `task_${randomUUID().slice(0, 8)}`;
        const timestamp = now();
        q.insertTask.run({
          id: taskId,
          run_id: run.id,
          project_id: run.project_id,
          seq: i,
          title: item.title,
          prompt: item.prompt,
          kind: item.kind,
          agent: item.agent ?? null,
          status: "queued",
          thread_id: null,
          output: null,
          error: null,
          created_at: timestamp,
          updated_at: timestamp,
        });
      }
      tasks = tasksFor(runId);
      publish(run.project_id, runId);
    }

    updateRunRow(runId, { status: "running", phase: "running" });
    publish(run.project_id, runId);

    const latestRun = runRow(runId)!;
    await mapPool(tasks, cfg.maxConcurrency, (task) =>
      runTask(latestRun, task, project.name, brain, cfg, signal),
    );

    updateRunRow(runId, { status: "running", phase: "synthesizing" });
    publish(run.project_id, runId);

    const finishedTasks = tasksFor(runId);
    let summary = await synthesize(latestRun, project.name, finishedTasks, structText, signal);

    let loopSummary = "";
    if (cfg.autoLoops) {
      const plannedLoops =
        (await room.storage.kv.get<Array<{ name: string; every: string; prompt: string }>>(
          `loops:${run.id}`,
        )) ?? [];
      const created: string[] = [];
      for (const loop of plannedLoops) {
        try {
          const result = await createLoop({
            projectId: run.project_id,
            name: loop.name,
            every: loop.every,
            prompt: loop.prompt,
            sourceThreadId: run.parent_thread_id,
            signal,
          });
          created.push(`- ${result.name} (every ${result.every})${result.loopId ? ` — ${result.loopId}` : ""}`);
          room.log.info(`Created loop "${result.name}" for run ${run.id}: ${result.output.slice(0, 200)}`);
        } catch (error) {
          room.log.warn(`Auto-loop creation failed for ${run.id} (${loop.name}): ${String(error)}`);
        }
      }
      if (created.length) {
        loopSummary = `\n\nLoops created:\n${created.join("\n")}`;
        summary = `${summary}${loopSummary}`;
      }
    }

    updateRunRow(runId, {
      status: "done",
      phase: "complete",
      summary,
      error: null,
      setSummary: true,
      setError: true,
    });
    publish(run.project_id, runId);
    await runHook(run.project_id, "run.completed", {
      runId,
      status: "done",
      summary: summary.slice(0, 4000),
    });

    try {
      const latestLinks = await resolveLinks(run.project_id, brain);
      if (latestLinks.doc_id) {
        const header = `## Conductor run ${run.id} — ${new Date().toISOString()}\nBrief: ${run.brief}\n\n${summary}`;
        await docAppend(run.project_id, header, signal);
      }
    } catch (error) {
      room.log.warn(`Final doc append failed for ${run.id}: ${String(error)}`);
    }

    // Keep the last links variable used for future extension.
    void links;
  };

  const launchRun = (runId: string) => {
    const existing = activeRuns.get(runId);
    if (existing) return existing;
    const promise = (async () => {
      try {
        await executeRun(runId, lifecycle.signal);
      } catch (error) {
        if (lifecycle.signal.aborted) return;
        const run = runRow(runId);
        const message = error instanceof Error ? error.message : String(error);
        room.log.error(`Run ${runId} failed: ${message}`);
        updateRunRow(runId, {
          status: "error",
          phase: "error",
          error: message,
          setError: true,
        });
        if (run) {
          publish(run.project_id, runId);
          await runHook(run.project_id, "run.failed", { runId, error: message });
          try {
            const { brain } = await readProjectBrain(run.project_id);
            const structure = await readProjectStructure(run.project_id);
            const cfg = await configFor(run.project_id, brain, structure);
            if (cfg.directorEscalation) {
              await escalateToDirector(
                run.project_id,
                `Run ${runId} failed: ${message}. Brief: ${run.brief.slice(0, 300)}. Please help unblock this work.`,
              );
            }
          } catch (error) {
            room.log.warn(`Director escalation failed for run ${runId}: ${String(error)}`);
          }
        }
      } finally {
        activeRuns.delete(runId);
      }
    })();
    activeRuns.set(runId, promise);
    return promise;
  };

  const startRun = async (args: {
    projectId: string;
    brief: string;
    parentThreadId?: string | null;
  }) => {
    const brief = args.brief.trim();
    if (!brief) throw new Error("A brief is required.");
    const { project, brain } = await readProjectBrain(args.projectId);
    const links = await resolveLinks(args.projectId, brain);
    const parentThreadId =
      args.parentThreadId || (await ensureConductorThread(args.projectId, project.name, brain, links));
    const runId = `run_${randomUUID().slice(0, 8)}`;
    const timestamp = now();
    q.insertRun.run({
      id: runId,
      project_id: args.projectId,
      brief,
      parent_thread_id: parentThreadId,
      planner_thread_id: null,
      status: "queued",
      phase: "queued",
      summary: null,
      error: null,
      created_at: timestamp,
      updated_at: timestamp,
    });
    publish(args.projectId, runId);
    launchRun(runId);
    return runId;
  };

  const waitForRunDone = async (runId: string, timeoutMs: number, signal?: AbortSignal) => {
    const started = Date.now();
    for (;;) {
      if (signal?.aborted) throw new Error("Aborted");
      const run = runRow(runId);
      if (!run) throw new Error(`No run ${runId}`);
      if (run.status === "done" || run.status === "error") return run;
      if (Date.now() - started >= timeoutMs) return run;
      await sleep(1000, signal);
    }
  };

  const latestState = async (projectId: string) => {
    const { project, projectPath, brain } = await readProjectBrain(projectId);
    const links = await resolveLinks(projectId, brain);
    const structure = await readProjectStructure(projectId, project);
    const cfg = await configFor(projectId, brain, structure);
    const runs = (q.latestRuns.all(projectId) as RunRow[]).map(runToDto);
    const artifacts = cfg.apps.artifacts ? await artifactList(projectId, structure) : [];
    return {
      projectId,
      projectName: project.name,
      projectPath,
      brain,
      docId: links.doc_id,
      sheetId: links.sheet_id,
      sheetTab: links.sheet_tab || "Sheet1",
      docUrl: links.doc_id ? `https://docs.google.com/document/d/${links.doc_id}/edit` : null,
      sheetUrl: links.sheet_id
        ? `https://docs.google.com/spreadsheets/d/${links.sheet_id}/edit`
        : null,
      conductorThreadId: links.conductor_thread_id,
      maxConcurrency: cfg.maxConcurrency,
      structure: {
        rules: structure.rules.length,
        skills: structure.skills.map((s) => s.name),
        agents: structure.agents.map((a) => a.name),
        commands: structure.commands.map((c) => c.name),
        hooks: structure.hooks,
      },
      apps: cfg.apps,
      artifacts,
      runs,
    };
  };

  const runText = (run: RunRow) => {
    const tasks = tasksFor(run.id);
    const lines = [
      `Run ${run.id} [${run.status}/${run.phase}]`,
      `Brief: ${run.brief}`,
      run.error ? `Error: ${run.error}` : null,
      run.summary ? `\nSummary:\n${run.summary}` : null,
      tasks.length
        ? `\nTasks:\n${tasks
            .map(
              (task, index) =>
                `${index + 1}. [${task.status}/${task.kind}${task.agent ? `/${task.agent}` : ""}] ${task.title}${task.thread_id ? ` — thread ${task.thread_id}` : ""}${task.error ? ` — ${task.error}` : ""}`,
            )
            .join("\n")}`
        : "",
    ].filter((line): line is string => Boolean(line));
    return lines.join("\n");
  };

  const resolveProjectId = async (explicit: string | undefined, ctxProjectId?: string) => {
    if (explicit) return explicit;
    if (ctxProjectId) return ctxProjectId;
    const status = await room.sdk.status.get();
    if (status.project?.id) return status.project.id;
    throw new PluginCliError("No project in context. Pass --project <id>.", {
      code: "no_project",
    });
  };

  const initProjectStructure = async (projectId: string) => {
    const project = await room.sdk.projects.get({ projectId });
    const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
    if (!source) throw new Error("Project has no workspace source.");
    const root = String(source.path).replace(/\/+$/, "");
    const projectName = project.name;
    const files: Record<string, string> = {
      ".cloudroom/project.md": `# ${projectName} — Project Brain

This file is the shared starting point for every chat and subagent in this project.

## Brief
Describe the project goal, constraints, and definition of done here.

## Stack and commands
- Add key build, test, lint, and run commands here.

## Links
doc:
sheet:
sheetTab: Sheet1
maxConcurrency: 3
maxTasks: 6

## Rules
- Keep this file short and current.
- Put detailed standards in \`.cloudroom/rules/\`, specialist behavior in \`.cloudroom/agents/\`, reusable commands in \`.cloudroom/commands/\`, and skills in \`.cloudroom/skills/\`.
`,
      ".cloudroom/settings.json": `${JSON.stringify(
        {
          maxConcurrency: 3,
          maxTasks: 6,
          workerTimeoutMinutes: 20,
          stallMinutes: 10,
          autoLoops: true,
          directorEscalation: true,
          apps: { docs: true, sheets: true, artifacts: true },
        },
        null,
        2,
      )}
`,
      ".cloudroom/settings.local.json": "{}\n",
      ".cloudroom/connections.json": `${JSON.stringify(
        {
          mcpServers: {},
          apps: {
            docs: { enabled: true, provider: "composio", toolkit: "googledocs" },
            sheets: { enabled: true, provider: "composio", toolkit: "googlesheets" },
            artifacts: {
              enabled: true,
              provider: "workspace",
              directory: ".cloudroom/artifacts",
            },
          },
        },
        null,
        2,
      )}
`,
      ".cloudroom/rules/code-style.md": `# Code style

- Prefer small, readable modules and clear names.
- Reuse existing patterns and dependencies before adding new ones.
- Keep diffs focused; do not rewrite unrelated code.
`,
      ".cloudroom/rules/testing.md": `# Testing

- Reproduce bugs before fixing them.
- Run the relevant tests and checks after changes.
- Report failures honestly; do not claim a check passed unless it did.
`,
      ".cloudroom/rules/verification.md": `# Verification

- Definition of done means the result works in the real app or workflow, not just in theory.
- Check the diff before finishing.
- Include evidence: commands run, files changed, and what remains unverified.
`,
      ".cloudroom/rules/autonomy.md": `# Autonomy

- Finish with as little user involvement as possible.
- Try APIs, CLIs, and the logged-in browser before asking the user for manual steps.
- State blockers clearly and suggest the next concrete step.
`,
      ".cloudroom/agents/researcher.md": `---
name: researcher
description: Finds facts, sources, APIs, and prior art; returns evidence and links.
---
You are a researcher. Gather primary-source evidence, compare options, and return a concise found-facts summary with links. Do not implement unless asked.
`,
      ".cloudroom/agents/builder.md": `---
name: builder
description: Implements code or configuration changes in the project workspace and verifies them.
---
You are a builder. Make the smallest correct change, reuse existing patterns, run the relevant checks, and report files changed plus evidence.
`,
      ".cloudroom/agents/reviewer.md": `---
name: reviewer
description: Reviews changes for bugs, security issues, missing tests, and standards compliance.
---
You are a reviewer. Inspect the diff against the project rules and the requested outcome. Report concrete findings with file, line, severity, and fix. Be direct.
`,
      ".cloudroom/agents/verifier.md": `---
name: verifier
description: Independently reproduces and checks claims, tests, and acceptance criteria.
---
You are a verifier. Try to falsify claims, run the actual checks, and report passed, failed, blocked, or untested with evidence.
`,
      ".cloudroom/commands/brief.md": `Turn this brief into a plan and execute it with parallel agents where useful:

$ARGUMENTS

Use the project brain, rules, and specialist agents. Update the project Doc and Sheet with decisions and results.
`,
      ".cloudroom/commands/review.md": `Review the current changes for correctness, security, standards, and missing verification.

Focus: $ARGUMENTS
`,
      ".cloudroom/commands/fix.md": `Reproduce and fix this issue end to end, then verify the fix:

$ARGUMENTS
`,
      ".cloudroom/skills/verification/SKILL.md": `---
name: verification
description: Verify work with real checks, evidence, and honest reporting before calling it done.
---
When finishing any task, run the relevant checks, inspect the diff, and report what passed, what failed, and what remains unverified. Prefer real execution over assumptions.
`,
      ".cloudroom/hooks/README.md": `# Hooks

Optional bash scripts run by the Project Conductor at lifecycle events. Create a script named after the event:

- run.started.sh
- task.completed.sh
- task.failed.sh
- run.stalled.sh
- run.completed.sh
- run.failed.sh

The script receives CONDUCTOR_EVENT, CONDUCTOR_PROJECT_ID, and CONDUCTOR_PAYLOAD_JSON (JSON string) in its environment.
`,
      ".cloudroom/artifacts/.keep": "",
    };
    const created: string[] = [];
    const existing: string[] = [];
    for (const [rel, content] of Object.entries(files)) {
      const abs = `${root}/${rel}`;
      let already = false;
      try {
        await room.sdk.files.read({ hostId: source.hostId, path: abs });
        already = true;
      } catch {
        already = false;
      }
      if (already) {
        existing.push(rel);
        continue;
      }
      await room.sdk.files.write({
        hostId: source.hostId,
        path: abs,
        content,
        createParents: true,
        expectedSha256: null,
      });
      created.push(rel);
    }
    // Ensure the artifacts directory exists even if the .keep write was skipped.
    try {
      await room.sdk.files.mkdir({
        hostId: source.hostId,
        path: `${root}/.cloudroom/artifacts`,
        recursive: true,
      });
    } catch {
      /* directory already exists or mkdir unsupported */
    }
    // Commit the owner skills so Cloud threads and loops, which load skills only from the repo, have them.
    const skills = await ensureOwnerSkills(root).catch((error) => ({ written: [], kept: [], commit: null, git: false, root, error: String(error) }));
    return { projectId, projectName, created, existing, skills };
  };

  const renderProjectCommand = async (
    projectId: string,
    name: string,
    args: string,
  ) => {
    const structure = await readProjectStructure(projectId);
    const clean = name.trim().replace(/^\//, "");
    const command = structure.commands.find(
      (item) => item.name.toLowerCase() === clean.toLowerCase(),
    );
    if (!command) {
      const available = structure.commands.map((item) => item.name).join(", ") || "(none)";
      throw new Error(`No project command "${clean}". Available: ${available}`);
    }
    const prompt = command.template
      .replace(/\$ARGUMENTS/g, args)
      .replace(/\{\{args\}\}/g, args)
      .trim();
    return { name: command.name, description: command.description, prompt };
  };

  // ---------- Owner ----------

  const owner = setupOwner({
    room,
    runCli: runRoomCli,
    resolveAgent,
    projectSource: artifactProjectSource,
    readText: readWorkspaceText,
    getSettings: () => settings.get() as any,
    onSettingsChange: (fn) => settings.onChange(fn as any),
  });

  // ---------- RPC ----------

  room.rpc.register(rpcContract, {
    ...(owner.rpcHandlers as any),
    conductor_state: ({ projectId }) => latestState(projectId),
    conductor_start: async ({ projectId, brief, parentThreadId }) => ({
      runId: await startRun({ projectId, brief, parentThreadId }),
    }),
  });

  // ---------- CLI ----------

  const projectOption = {
    type: "string" as const,
    description: "Project id (defaults to the current thread's project)",
  };
  const jsonOption = { type: "boolean" as const, description: "Emit JSON" };

  room.cli.register(
    defineCli({
      name: "project-conductor",
      summary: "Run the per-project conductor and its Owner: auto-spawn chats/subagents, sync Docs/Sheets, Needs you, routines",
      commands: {
        ...(owner.cli as any),
        status: cliCommand({
          summary: "Show project brain, links, conductor thread, and recent runs",
          options: { project: projectOption, json: jsonOption },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const state = await latestState(projectId);
            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(state, null, 2) };
            }
            const lines = [
              `Project: ${state.projectName} (${state.projectId})`,
              `Conductor thread: ${state.conductorThreadId ?? "none"}`,
              `Doc: ${state.docUrl ?? "not linked"}`,
              `Sheet: ${state.sheetUrl ?? "not linked"} (tab ${state.sheetTab})`,
              `Max concurrency: ${state.maxConcurrency}`,
              `Brain: ${state.brain ? `${state.brain.length} chars` : "missing (.cloudroom/project.md)"}`,
              `Structure: ${state.structure.rules} rule(s), ${state.structure.agents.length} agent(s), ${state.structure.skills.length} skill(s), ${state.structure.commands.length} command(s), ${state.structure.hooks.length} hook(s)`,
              `Apps: docs=${state.apps.docs} sheets=${state.apps.sheets} artifacts=${state.apps.artifacts} (${state.artifacts.length} artifact(s))`,
              state.runs.length ? `\nRecent runs:` : "\nNo runs yet.",
              ...state.runs.map(
                (run) => `- ${run.id} [${run.status}/${run.phase}] ${run.brief.slice(0, 80)}`,
              ),
            ];
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
        init: cliCommand({
          summary: "Create the .cloudroom project structure (brain, settings, rules, agents, commands, skills, hooks, artifacts) if missing",
          options: { project: projectOption, json: jsonOption },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const result = await initProjectStructure(projectId);
            const out = {
              projectId: result.projectId,
              projectName: result.projectName,
              created: result.created,
              existing: result.existing,
              skills: result.skills,
            };
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(out, null, 2)
                : `Project structure ready for ${result.projectName}. Created ${result.created.length} file(s)${result.created.length ? `: ${result.created.join(", ")}` : ""}. Kept ${result.existing.length} existing file(s).` +
                  (result.skills.written.length ? `\nOwner skills: ${result.skills.written.join(", ")}${result.skills.commit ? ` (commit ${result.skills.commit})` : result.skills.git ? "" : " (not a git repo: Cloud needs a GitHub repo)"}.` : "") +
                  (result.skills.kept.length ? `\nKept your edited ${result.skills.kept.join(", ")}.` : "") +
                  (result.skills.error ? `\nOwner skills: ${result.skills.error}` : ""),
            };
          },
        }),
        run: cliCommand({
          summary: "Start a run: plan, auto-spawn children with caps, reconcile, and sync Docs/Sheets",
          description:
            "Returns quickly by default. Pass --wait to block until the run is done and print its summary.",
          options: {
            project: projectOption,
            json: jsonOption,
            wait: { type: "boolean", description: "Wait for completion and print the summary" },
            "parent-thread": {
              type: "string",
              description: "Parent thread id for spawned children (defaults to the project conductor thread)",
            },
          },
          positionals: [
            {
              name: "brief",
              description: "The brief to decompose and run",
              required: true,
              variadic: true,
            },
          ],
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const brief = (input.positionals.brief as string[]).join(" ").trim();
            const parentThreadId = input.options["parent-thread"] || undefined;
            const runId = await startRun({ projectId, brief, parentThreadId });
            if (!input.options.wait) {
              const out = { runId, status: "started" };
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify(out)
                  : `Started ${runId}. Watch with: room-cli project-conductor status`,
              };
            }
            const finished = await waitForRunDone(runId, 30 * 60_000, ctx.signal);
            if (input.options.json) {
              return {
                exitCode: finished.status === "error" ? 1 : 0,
                stdout: JSON.stringify(runToDto(finished), null, 2),
              };
            }
            return { exitCode: finished.status === "error" ? 1 : 0, stdout: runText(finished) };
          },
        }),
        spawn: cliCommand({
          summary: "Spawn one child chat or hidden subagent immediately",
          options: {
            project: projectOption,
            json: jsonOption,
            title: { type: "string", description: "Child thread title", required: true },
            prompt: { type: "string", description: "Task prompt", required: true },
            hidden: { type: "boolean", description: "Create as a hidden subagent" },
            "parent-thread": { type: "string", description: "Parent thread id" },
          },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const { project, brain } = await readProjectBrain(projectId);
            const structure = await readProjectStructure(projectId, project);
            const cfg = await configFor(projectId, brain, structure);
            const links = await resolveLinks(projectId, brain);
            const parentThreadId =
              input.options["parent-thread"] ||
              ctx.threadId ||
              (await ensureConductorThread(projectId, project.name, brain, links));
            const child = await spawnChild({
              projectId,
              parentThreadId,
              title: input.options.title,
              prompt: workerPrompt({
                projectName: project.name,
                brain,
                structureText: structureContext(structure, cfg.apps),
                run: {
                  id: "manual",
                  project_id: projectId,
                  brief: "Manual spawn",
                  parent_thread_id: parentThreadId,
                  planner_thread_id: null,
                  status: "running",
                  phase: "running",
                  summary: null,
                  error: null,
                  created_at: now(),
                  updated_at: now(),
                },
                taskTitle: input.options.title,
                taskPrompt: input.options.prompt,
                kind: input.options.hidden ? "hidden" : "visible",
              }),
              visibility: input.options.hidden ? "hidden" : "visible",
              pluginMetadata: { mode: "manual" },
            });
            const out = {
              threadId: child.id,
              visibility: input.options.hidden ? "hidden" : "visible",
              parentThreadId,
            };
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(out)
                : `${input.options.hidden ? "Hidden subagent" : "Visible chat"} started: ${child.id}`,
            };
          },
        }),
        context: cliCommand({
          summary: "Print the project brain, links, and recent board rows",
          options: { project: projectOption, json: jsonOption },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const state = await latestState(projectId);
            let rows: any[][] = [];
            try {
              rows = (await sheetReadRaw(projectId)).rows.slice(0, 30);
            } catch {
              /* no sheet linked */
            }
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ ...state, boardRows: rows }, null, 2),
              };
            }
            const lines = [
              `# ${state.projectName}`,
              "",
              state.brain || "(no .cloudroom/project.md)",
              "",
              `Doc: ${state.docUrl ?? "not linked"}`,
              `Sheet: ${state.sheetUrl ?? "not linked"}`,
              rows.length ? `\nBoard rows:\n${rows.map((r) => r.join(" | ")).join("\n")}` : "",
            ];
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
        link: cliCommand({
          summary: "Link this project to a Google Doc and/or Sheet",
          options: {
            project: projectOption,
            json: jsonOption,
            doc: { type: "string", description: "Google Doc id or URL" },
            sheet: { type: "string", description: "Google Sheet id or URL" },
            tab: { type: "string", description: "Sheet tab name" },
          },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const links = await linksFor(projectId);
            const next: LinkRow = {
              ...links,
              doc_id: input.options.doc ? extractId(input.options.doc, "doc") : links.doc_id,
              sheet_id: input.options.sheet
                ? extractId(input.options.sheet, "sheet")
                : links.sheet_id,
              sheet_tab: input.options.tab || links.sheet_tab,
              updated_at: now(),
            };
            saveLinks(next);
            publish(projectId);
            const out = {
              projectId,
              docId: next.doc_id,
              sheetId: next.sheet_id,
              sheetTab: next.sheet_tab,
            };
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(out)
                : `Linked doc=${out.docId ?? "none"} sheet=${out.sheetId ?? "none"} tab=${out.sheetTab ?? "Sheet1"}`,
            };
          },
        }),
        "doc read": cliCommand({
          summary: "Read the linked Google Doc as plain text",
          options: { project: projectOption },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            return { exitCode: 0, stdout: await docRead(projectId, ctx.signal) };
          },
        }),
        "doc append": cliCommand({
          summary: "Append text to the linked Google Doc",
          options: { project: projectOption },
          positionals: [
            { name: "text", description: "Text to append", required: true, variadic: true },
          ],
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const text = (input.positionals.text as string[]).join(" ");
            await docAppend(projectId, text, ctx.signal);
            return { exitCode: 0, stdout: "Appended to Google Doc." };
          },
        }),
        "doc create": cliCommand({
          summary: "Create a Google Doc and link it to this project",
          options: {
            project: projectOption,
            json: jsonOption,
            title: { type: "string", description: "Document title", required: true },
            text: { type: "string", description: "Optional initial text" },
          },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const created = await docCreate(projectId, input.options.title, input.options.text ?? "");
            publish(projectId);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ docId: created.docId, url: created.url })
                : `Created and linked doc: ${created.url}`,
            };
          },
        }),
        "sheet read": cliCommand({
          summary: "Read rows from the linked Google Sheet",
          options: {
            project: projectOption,
            range: { type: "string", description: "A1 range (defaults to SheetTab!A1:F200)" },
          },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const { rows } = await sheetReadRaw(projectId, input.options.range, ctx.signal);
            return { exitCode: 0, stdout: JSON.stringify(rows, null, 2) };
          },
        }),
        "sheet append": cliCommand({
          summary: "Append a JSON 2D array of rows to the linked Google Sheet",
          options: {
            project: projectOption,
            range: { type: "string", description: "Range (defaults to SheetTab!A:F)" },
          },
          positionals: [
            {
              name: "rows",
              description: "JSON array of rows, e.g. '[[\"id\",\"title\"]]'",
              required: true,
              variadic: true,
            },
          ],
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const raw = (input.positionals.rows as string[]).join(" ");
            let values: any;
            try {
              values = JSON.parse(raw);
            } catch {
              throw new PluginCliError("rows must be valid JSON", { code: "invalid_json" });
            }
            if (!Array.isArray(values) || !values.every((row) => Array.isArray(row))) {
              throw new PluginCliError("rows must be a 2D JSON array", { code: "invalid_rows" });
            }
            await sheetAppend(projectId, values, input.options.range, ctx.signal);
            return { exitCode: 0, stdout: `Appended ${values.length} row(s).` };
          },
        }),
        command: cliCommand({
          summary: "Render a reusable project command from .cloudroom/commands/<name>.md",
          options: {
            project: projectOption,
            json: jsonOption,
            name: { type: "string", description: "Command name", required: true },
            args: { type: "string", description: "Arguments for $ARGUMENTS" },
            run: { type: "boolean", description: "Start a conductor run with the rendered prompt" },
          },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const rendered = await renderProjectCommand(
              projectId,
              input.options.name,
              input.options.args ?? "",
            );
            if (input.options.run) {
              const runId = await startRun({
                projectId,
                brief: rendered.prompt,
                parentThreadId: ctx.threadId,
              });
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({ name: rendered.name, runId })
                  : `Started ${runId} from /${rendered.name}`,
              };
            }
            return {
              exitCode: 0,
              stdout: input.options.json ? JSON.stringify(rendered, null, 2) : rendered.prompt,
            };
          },
        }),
        "artifact list": cliCommand({
          summary: "List artifacts saved under .cloudroom/artifacts",
          options: { project: projectOption, json: jsonOption },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const artifacts = await artifactList(projectId);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(artifacts, null, 2)
                : artifacts.length
                  ? artifacts.join("\n")
                  : "(no artifacts)",
            };
          },
        }),
        "artifact read": cliCommand({
          summary: "Read an artifact from .cloudroom/artifacts",
          options: { project: projectOption },
          positionals: [{ name: "name", description: "Artifact relative path", required: true }],
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            return {
              exitCode: 0,
              stdout: await artifactRead(projectId, String(input.positionals.name)),
            };
          },
        }),
        "artifact write": cliCommand({
          summary: "Write an artifact under .cloudroom/artifacts",
          options: {
            project: projectOption,
            name: { type: "string", description: "Artifact relative path", required: true },
          },
          positionals: [
            { name: "content", description: "Artifact content", required: true, variadic: true },
          ],
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const content = (input.positionals.content as string[]).join(" ");
            const rel = await artifactWrite(projectId, input.options.name, content);
            publish(projectId);
            return { exitCode: 0, stdout: `Saved ${rel}` };
          },
        }),
        "loop create": cliCommand({
          summary: "Create a Cloudroom loop for recurring project work",
          options: {
            project: projectOption,
            json: jsonOption,
            name: { type: "string", description: "Loop name", required: true },
            every: { type: "string", description: "Schedule interval, e.g. 30m or 1d", required: true },
            prompt: { type: "string", description: "Prompt for each loop run", required: true },
            "parent-thread": { type: "string", description: "Thread whose provider/model to reuse" },
          },
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const result = await createLoop({
              projectId,
              name: input.options.name,
              every: input.options.every,
              prompt: input.options.prompt,
              sourceThreadId: input.options["parent-thread"] || ctx.threadId,
              signal: ctx.signal,
            });
            return {
              exitCode: 0,
              stdout: input.options.json ? JSON.stringify(result, null, 2) : result.output,
            };
          },
        }),
        escalate: cliCommand({
          summary: "Send an unblock request to the Director thread",
          options: { project: projectOption, json: jsonOption },
          positionals: [
            { name: "message", description: "Message for the Director", required: true, variadic: true },
          ],
          async run(input, ctx) {
            const projectId = await resolveProjectId(input.options.project, ctx.projectId);
            const message = (input.positionals.message as string[]).join(" ");
            const threadId = await escalateToDirector(projectId, message, ctx.signal);
            const out = { directorThreadId: threadId };
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(out)
                : `Sent unblock request to Director ${threadId}`,
            };
          },
        }),
      },
    }),
  );

  // ---------- Agent tools ----------

  const docReadTool = async (projectId: string, signal: AbortSignal) => {
    const text = await docRead(projectId, signal);
    return text.length > 30_000 ? `${text.slice(0, 30_000)}\n\n[truncated]` : text;
  };

  room.agents.registerTool({
    name: "project_conductor_context",
    description:
      "Read this project's conductor context: brief, linked Doc/Sheet, conductor thread, recent runs, and recent board rows. Use before coordinating project work.",
    presentation: { label: { pending: "Reading project context", completed: "Read project context" } },
    parameters: z.object({}),
    async execute(_params, ctx) {
      const state = await latestState(ctx.projectId);
      let rows: any[][] = [];
      try {
        rows = (await sheetReadRaw(ctx.projectId, undefined, ctx.signal)).rows.slice(0, 30);
      } catch {
        /* no sheet */
      }
      const summary = state.runs.map((run) => ({
        id: run.id,
        status: run.status,
        phase: run.phase,
        brief: run.brief.slice(0, 200),
      }));
      return JSON.stringify(
        {
          project: { id: state.projectId, name: state.projectName, path: state.projectPath },
          docUrl: state.docUrl,
          sheetUrl: state.sheetUrl,
          sheetTab: state.sheetTab,
          conductorThreadId: state.conductorThreadId,
          maxConcurrency: state.maxConcurrency,
          structure: state.structure,
          apps: state.apps,
          artifacts: state.artifacts,
          brain: state.brain,
          recentRuns: summary,
          boardRows: rows,
        },
        null,
        2,
      );
    },
  });

  room.agents.registerTool({
    name: "project_conductor_run",
    description:
      "Start a Project Conductor run: a hidden planner splits the brief into tasks, the plugin auto-spawns visible child chats and hidden subagents (with a concurrency cap), tracks them in the Sheet, and writes results to the Doc. Returns the final summary when wait is true.",
    instructions:
      "Use project_conductor_run for multi-step or parallel project work. Keep briefs concrete and include the goal plus definition of done.",
    presentation: { label: { pending: "Running project conductor", completed: "Ran project conductor" } },
    parameters: z.object({
      brief: z.string().trim().min(1).max(12000),
      wait: z.boolean().default(true),
    }),
    async execute({ brief, wait }, ctx) {
      const runId = await startRun({
        projectId: ctx.projectId,
        brief,
        parentThreadId: ctx.threadId,
      });
      if (!wait) {
        return `Started ${runId}. Track it with project_conductor_status or in the Project Conductor panel.`;
      }
      const finished = await waitForRunDone(runId, 4 * 60_000, ctx.signal);
      if (finished.status === "done") {
        return `Run ${runId} complete.\n\n${finished.summary ?? ""}`;
      }
      if (finished.status === "error") {
        return `Run ${runId} failed: ${finished.error ?? "unknown error"}`;
      }
      return `Run ${runId} is still ${finished.status}/${finished.phase}. Check project_conductor_status for results.`;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_spawn",
    description:
      "Spawn one child thread immediately under the current thread. Use visible for a workstream chat the user should watch, hidden for a narrow subagent whose result you read yourself.",
    presentation: { label: { pending: "Spawning child chat", completed: "Spawned child chat" } },
    parameters: z.object({
      title: z.string().trim().min(1).max(140),
      prompt: z.string().trim().min(1).max(12000),
      visibility: z.enum(["visible", "hidden"]).default("visible"),
      worktree: z
        .boolean()
        .default(false)
        .describe("Run the child in its own git worktree (use for workers that change code)"),
      model: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Model id for the child, e.g. claude-sonnet-5-6 for builders, claude-opus-5-6 for reviewers (see `room-cli provider models <provider>`). Default: the project's default model"),
      provider: z.string().trim().min(1).optional().describe("Provider id for the model (default: claude-code)"),
      reasoning: z
        .enum(["low", "medium", "high", "xhigh", "max"])
        .optional()
        .describe("Reasoning level for the child"),
    }),
    async execute({ title, prompt, visibility, worktree, model, provider, reasoning }, ctx) {
      const { project, brain } = await readProjectBrain(ctx.projectId);
      const structure = await readProjectStructure(ctx.projectId, project);
      const cfg = await configFor(ctx.projectId, brain, structure);
      const links = await resolveLinks(ctx.projectId, brain);
      const parentThreadId =
        ctx.threadId || (await ensureConductorThread(ctx.projectId, project.name, brain, links));
      const child = await spawnChild({
        projectId: ctx.projectId,
        parentThreadId,
        title,
        prompt: workerPrompt({
          projectName: project.name,
          brain,
          structureText: structureContext(structure, cfg.apps),
          run: {
            id: "tool-spawn",
            project_id: ctx.projectId,
            brief: "Manual child spawn",
            parent_thread_id: parentThreadId,
            planner_thread_id: null,
            status: "running",
            phase: "running",
            summary: null,
            error: null,
            created_at: now(),
            updated_at: now(),
          },
          taskTitle: title,
          taskPrompt: prompt,
          kind: visibility,
        }),
        visibility,
        worktree,
        agent: { providerId: provider, model, reasoning },
        pluginMetadata: { mode: "manual" },
      });
      return JSON.stringify({ threadId: child.id, visibility, parentThreadId, ...(model ? { model } : {}) });
    },
  });

  room.agents.registerTool({
    name: "project_conductor_status",
    description: "Show recent Project Conductor runs and their child tasks/threads.",
    presentation: { label: { pending: "Reading conductor runs", completed: "Read conductor runs" } },
    parameters: z.object({ runId: z.string().optional() }),
    async execute({ runId }, ctx) {
      if (runId) {
        const run = runRow(runId);
        if (!run || run.project_id !== ctx.projectId) return `No run ${runId}`;
        return runText(run);
      }
      const runs = q.latestRuns.all(ctx.projectId) as RunRow[];
      if (runs.length === 0) return "No conductor runs yet.";
      return runs.map(runText).join("\n\n");
    },
  });

  room.agents.registerTool({
    name: "project_conductor_doc_read",
    description: "Read this project's linked Google Doc as plain text.",
    presentation: { label: { pending: "Reading project Doc", completed: "Read project Doc" } },
    parameters: z.object({}),
    async execute(_params, ctx) {
      return docReadTool(ctx.projectId, ctx.signal);
    },
  });

  room.agents.registerTool({
    name: "project_conductor_doc_append",
    description: "Append Markdown/text to the end of this project's linked Google Doc.",
    presentation: { label: { pending: "Updating project Doc", completed: "Updated project Doc" } },
    parameters: z.object({ text: z.string().min(1).max(20000) }),
    async execute({ text }, ctx) {
      await docAppend(ctx.projectId, text, ctx.signal);
      return `Appended ${text.length} characters to the project Doc.`;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_doc_create",
    description: "Create a Google Doc, link it to this project, and optionally seed it with text.",
    presentation: { label: { pending: "Creating project Doc", completed: "Created project Doc" } },
    parameters: z.object({
      title: z.string().trim().min(1).max(200),
      text: z.string().max(20000).default(""),
    }),
    async execute({ title, text }, ctx) {
      const created = await docCreate(ctx.projectId, title, text);
      publish(ctx.projectId);
      return JSON.stringify({ docId: created.docId, url: created.url });
    },
  });

  room.agents.registerTool({
    name: "project_conductor_sheet_read",
    description: "Read rows from this project's linked Google Sheet.",
    presentation: { label: { pending: "Reading project Sheet", completed: "Read project Sheet" } },
    parameters: z.object({ range: z.string().optional() }),
    async execute({ range }, ctx) {
      const { rows } = await sheetReadRaw(ctx.projectId, range, ctx.signal);
      const limited = rows.slice(0, 100);
      const text = JSON.stringify(limited);
      return text.length > 30_000 ? `${text.slice(0, 30_000)}…` : text;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_sheet_append",
    description: "Append rows to this project's linked Google Sheet.",
    presentation: { label: { pending: "Updating project Sheet", completed: "Updated project Sheet" } },
    parameters: z.object({
      range: z.string().optional(),
      values: z.array(
        z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
      ),
    }),
    async execute({ range, values }, ctx) {
      await sheetAppend(ctx.projectId, values, range, ctx.signal);
      return `Appended ${values.length} row(s) to the project Sheet.`;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_command",
    description:
      "Render a reusable project command from .cloudroom/commands/<name>.md, replacing $ARGUMENTS. Set run=true to start a conductor run with the rendered prompt.",
    presentation: { label: { pending: "Rendering project command", completed: "Rendered project command" } },
    parameters: z.object({
      name: z.string().trim().min(1).max(80),
      args: z.string().max(8000).default(""),
      run: z.boolean().default(false),
    }),
    async execute({ name, args, run }, ctx) {
      const rendered = await renderProjectCommand(ctx.projectId, name, args);
      if (!run) return JSON.stringify(rendered);
      const runId = await startRun({
        projectId: ctx.projectId,
        brief: rendered.prompt,
        parentThreadId: ctx.threadId,
      });
      return `Started ${runId} from /${rendered.name}. Use project_conductor_status to track it.`;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_artifact_write",
    description:
      "Write a deliverable file to the project artifacts app (.cloudroom/artifacts). Use for reports, HTML, markdown, data, or other durable outputs.",
    presentation: { label: { pending: "Writing artifact", completed: "Wrote artifact" } },
    parameters: z.object({
      name: z.string().trim().min(1).max(200),
      content: z.string().max(200_000),
    }),
    async execute({ name, content }, ctx) {
      const rel = await artifactWrite(ctx.projectId, name, content);
      publish(ctx.projectId);
      return `Saved artifact: ${rel}`;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_artifact_read",
    description: "Read a deliverable file from the project artifacts app (.cloudroom/artifacts).",
    presentation: { label: { pending: "Reading artifact", completed: "Read artifact" } },
    parameters: z.object({ name: z.string().trim().min(1).max(200) }),
    async execute({ name }, ctx) {
      const text = await artifactRead(ctx.projectId, name);
      return text.length > 30_000 ? `${text.slice(0, 30_000)}\n\n[truncated]` : text;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_artifact_list",
    description: "List deliverable files in the project artifacts app (.cloudroom/artifacts).",
    presentation: { label: { pending: "Listing artifacts", completed: "Listed artifacts" } },
    parameters: z.object({}),
    async execute(_params, ctx) {
      const artifacts = await artifactList(ctx.projectId);
      return JSON.stringify(artifacts);
    },
  });

  room.agents.registerTool({
    name: "project_conductor_sheet_update",
    description: "Update an A1 range in this project's linked Google Sheet.",
    presentation: { label: { pending: "Updating project Sheet", completed: "Updated project Sheet" } },
    parameters: z.object({
      range: z.string().trim().min(1).max(120),
      values: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
    }),
    async execute({ range, values }, ctx) {
      await sheetUpdate(ctx.projectId, range, values, ctx.signal);
      return `Updated ${range} with ${values.length} row(s).`;
    },
  });

  room.agents.registerTool({
    name: "project_conductor_loop_create",
    description:
      "Create a Cloudroom loop (scheduled recurring automation) for this project using the current thread's provider/model.",
    presentation: { label: { pending: "Creating project loop", completed: "Created project loop" } },
    parameters: z.object({
      name: z.string().trim().min(1).max(120),
      every: z.string().trim().min(1).max(40),
      prompt: z.string().trim().min(1).max(6000),
    }),
    async execute({ name, every, prompt }, ctx) {
      const result = await createLoop({
        projectId: ctx.projectId,
        name,
        every,
        prompt,
        sourceThreadId: ctx.threadId,
        signal: ctx.signal,
      });
      return JSON.stringify(result);
    },
  });

  room.agents.registerTool({
    name: "project_conductor_init",
    description:
      "Create the .cloudroom project structure (brain, settings, connections, rules, agents, commands, skills, hooks, artifacts) if missing. Does not overwrite existing files.",
    presentation: { label: { pending: "Initializing project structure", completed: "Initialized project structure" } },
    parameters: z.object({}),
    async execute(_params, ctx) {
      const result = await initProjectStructure(ctx.projectId);
      publish(ctx.projectId);
      return JSON.stringify(result);
    },
  });

  const toolNames = [
    "project_conductor_context",
    "project_conductor_run",
    "project_conductor_spawn",
    "project_conductor_status",
    "project_conductor_command",
    "project_conductor_init",
    "project_conductor_doc_read",
    "project_conductor_doc_append",
    "project_conductor_doc_create",
    "project_conductor_sheet_read",
    "project_conductor_sheet_append",
    "project_conductor_sheet_update",
    "project_conductor_artifact_write",
    "project_conductor_artifact_read",
    "project_conductor_artifact_list",
    "project_conductor_loop_create",
  ];

  room.agents.configure((context) => {
    const fragment = owner.configureFragment(context);
    const base =
      "Project Conductor is installed. Use project_conductor_run to split a brief into auto-spawned visible chats and hidden subagents that follow .cloudroom/project.md, rules, specialist agents, skills, and commands. Use project_conductor_doc_* (Google Docs), project_conductor_sheet_* (Google Sheets), project_conductor_artifact_* (Artifacts under .cloudroom/artifacts), project_conductor_loop_create for recurring work, and project_conductor_command for saved commands. Stalled or failed work is escalated to the Director automatically.";
    return {
      tools: [...toolNames, ...fragment.tools],
      skills: ["project-conductor", "project-owner"],
      instructions: fragment.instructions ? `${base}\n\n${fragment.instructions}` : base,
    };
  });

  // ---------- background supervisor ----------

  const escalateStalledTasks = async (signal: AbortSignal) => {
    const runs = (q.incompleteRuns.all() as RunRow[]).filter((run) => run.status === "running");
    for (const run of runs) {
      if (signal.aborted) return;
      try {
        const { project, brain } = await readProjectBrain(run.project_id);
        const structure = await readProjectStructure(run.project_id, project);
        const cfg = await configFor(run.project_id, brain, structure);
        if (!cfg.directorEscalation) continue;
        for (const task of tasksFor(run.id)) {
          if (task.status !== "running" || !task.thread_id) continue;
          const idleFor = now() - task.updated_at;
          if (idleFor < cfg.stallMs) continue;
          let threadActive = false;
          try {
            const thread: any = await room.sdk.threads.get({ threadId: task.thread_id });
            threadActive = ["active", "starting", "pending"].includes(String(thread?.status));
          } catch {
            threadActive = false;
          }
          if (!threadActive) continue;
          const key = `stall-escalated:${task.id}`;
          const last = (await room.storage.kv.get<number>(key)) ?? 0;
          if (now() - last < cfg.stallMs) continue;
          await room.storage.kv.set(key, now());
          await runHook(run.project_id, "run.stalled", {
            runId: run.id,
            taskId: task.id,
            threadId: task.thread_id,
            stalledMinutes: Math.round(idleFor / 60000),
          });
          try {
            await escalateToDirector(
              run.project_id,
              `Run ${run.id} task "${task.title}" (thread ${task.thread_id}) has been active with no recorded completion for ${Math.round(idleFor / 60000)} minutes. Check whether it is stuck and help unblock it.`,
              signal,
            );
          } catch (error) {
            room.log.warn(`Director escalation failed for stalled task ${task.id}: ${String(error)}`);
          }
        }
      } catch (error) {
        room.log.warn(`Stall scan failed for run ${run.id}: ${String(error)}`);
      }
    }
  };

  room.background.service("supervisor", {
    async start(signal) {
      room.log.info("Project Conductor supervisor started");
      for (const run of q.incompleteRuns.all() as RunRow[]) {
        launchRun(run.id);
      }
      const ticker = (async () => {
        while (!signal.aborted) {
          try {
            await escalateStalledTasks(signal);
          } catch (error) {
            if (!signal.aborted) room.log.warn(`Supervisor scan failed: ${String(error)}`);
          }
          try {
            await sleep(45_000, signal);
          } catch {
            break;
          }
        }
      })();
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      await Promise.race([ticker, Promise.resolve()]);
    },
  });

  room.onDispose(() => {
    lifecycle.abort();
    room.log.info("Project Conductor disposed");
  });
}
