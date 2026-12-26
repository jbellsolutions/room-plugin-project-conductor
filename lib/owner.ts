// Project Owner: one persistent, Slack-reachable owner per project.
// Identity and memory are files in the repo (.cloudroom/owner/), so Cloud runs see them.
// Items, Needs you and suggestions live in this plugin. Every schedule is a real
// Cloudroom Loop created with `room-cli loop create`; the plugin keeps no cron.
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cliCommand, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";

const execFileP = promisify(execFile);
import {
  CHARTER_STUB,
  DEFAULT_CRON,
  GATE_SCRIPT,
  OWNER_AGENT_DEFAULT,
  DORMANT_CRON,
  LOCAL_TRIGGER_SCRIPT,
  PULSE_MD,
  ROUTINE_PRESETS,
  loopName,
  loopPrompt,
  parseCharter,
  parseNeedsYouReason,
  type LoopPlacement,
  type OwnerIdentity,
  type OwnerLoopKind,
} from "./owner-presets.ts";
import { ensureOwnerSkills, ensurePushedForCloud, type SkillSyncResult } from "./skills-sync.ts";
import { SlackApi, routeSlackText, runSocketMode, toSlackText, type SlackMessageEvent } from "./slack.ts";

export const ITEM_STATUSES = ["needs_you", "waiting", "in_progress", "planned", "closed"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const OWNER_DIR = ".cloudroom/owner";
const OWNER_JSON = `${OWNER_DIR}/owner.json`;
const MEMORY_MD = `${OWNER_DIR}/MEMORY.md`;
const OWNER_MD = `${OWNER_DIR}/OWNER.md`;
const MAX_MEMORY = 16_000;
export const OWNER_TOPIC = "owner-changed";
const HANDLE_RE = /^[a-z][a-z0-9-]{1,23}$/;

interface OwnerRow {
  project_id: string;
  handle: string;
  name: string;
  emoji: string;
  purpose: string;
  memory: string;
  slack_channels: string;
  home_thread_id: string | null;
  last_activity_at: number;
  last_upkeep_at: number;
  charter_json: string;
  notice: string | null;
  created_at: number;
  updated_at: number;
}
interface ItemRow {
  id: string;
  project_id: string;
  seq: number;
  title: string;
  description: string;
  status: ItemStatus;
  question: string | null;
  options: string;
  waiting_reason: string | null;
  answer: string | null;
  result: string | null;
  thread_id: string | null;
  source: string;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
}
interface LoopRow {
  loop_id: string;
  project_id: string;
  kind: OwnerLoopKind;
  name: string;
  preset: string | null;
  cloud: number;
  cron: string | null;
  webhook_url: string | null;
  status_json: string | null;
  status_at: number;
  placement_note: string | null;
  created_at: number;
}

export interface OwnerDeps {
  room: RoomPluginApi;
  runCli: (args: string[], opts?: { timeout?: number }) => Promise<string>;
  resolveAgent: (projectId: string, threadId?: string | null) => Promise<{ providerId: string; model: string; reasoning: string }>;
  projectSource: (projectId: string) => Promise<{ project: any; source: { hostId: string; path: string } }>;
  readText: (projectId: string, rel: string, source?: { hostId: string; path: string }) => Promise<string | null>;
  getSettings: () => Promise<{ slackBotToken?: string; slackAppToken?: string; slackAllowedUsers?: string; slackDefaultOwner?: string }>;
  onSettingsChange: (fn: (next: any, prev: any) => void) => void;
  now?: () => number;
}

const itemOut = z.object({
  id: z.string(),
  seq: z.number(),
  title: z.string(),
  description: z.string(),
  status: z.enum(ITEM_STATUSES),
  question: z.string().nullable(),
  options: z.array(z.string()),
  waitingReason: z.string().nullable(),
  answer: z.string().nullable(),
  result: z.string().nullable(),
  threadId: z.string().nullable(),
  source: z.string(),
  updatedAt: z.number(),
});
const loopOut = z.object({
  loopId: z.string(),
  kind: z.string(),
  name: z.string(),
  preset: z.string().nullable(),
  cloud: z.boolean(),
  cron: z.string().nullable(),
  webhookUrl: z.string().nullable(),
  enabled: z.boolean().nullable(),
  nextRunAt: z.number().nullable(),
  lastRunAt: z.number().nullable(),
  lastOutcome: z.string().nullable(),
  lastReason: z.string().nullable(),
  lastThreadId: z.string().nullable(),
  error: z.string().nullable(),
  placementNote: z.string().nullable(),
});
const ownerSummary = z.object({
  projectId: z.string(),
  projectName: z.string(),
  handle: z.string(),
  name: z.string(),
  emoji: z.string(),
  needsYou: z.number(),
  inProgress: z.number(),
  homeThreadId: z.string().nullable(),
});
const charterOut = z.object({
  present: z.boolean(),
  status: z.string(),
  deadlineAt: z.number().nullable(),
  lastPulseAt: z.number().nullable(),
  workInFlight: z.number(),
  onTrack: z.enum(["on_track", "at_risk", "behind", "unknown"]),
  onTrackReason: z.string().nullable(),
  outcome: z.string().nullable(),
  nextAction: z.string().nullable(),
});
const ok = z.object({ ok: z.literal(true) });
const placement = z.enum(["auto", "cloud", "local"]);

export const ownerRpcContract = {
  owner_list: { input: z.null(), output: z.object({ owners: z.array(ownerSummary), slack: z.object({ configured: z.boolean(), connected: z.boolean(), botUser: z.string().nullable(), error: z.string().nullable() }) }) },
  owner_state: {
    input: z.object({ projectId: z.string(), refreshLoops: z.boolean().default(false) }),
    output: z.object({
      owner: ownerSummary
        .extend({
          purpose: z.string(),
          memory: z.string(),
          memoryVersions: z.number(),
          slackChannels: z.array(z.string()),
          charter: charterOut,
          items: z.array(itemOut),
          suggestions: z.array(z.object({ id: z.string(), text: z.string(), createdAt: z.number() })),
          loops: z.array(loopOut),
          hasGithub: z.boolean(),
          notice: z.string().nullable(),
        })
        .nullable(),
      presets: z.array(z.object({ id: z.string(), name: z.string(), emoji: z.string(), description: z.string(), cloudOk: z.boolean() })),
    }),
  },
  owner_create: {
    input: z.object({
      projectId: z.string(),
      name: z.string().min(1).max(60),
      handle: z.string().optional(),
      emoji: z.string().min(1).max(8).default("🧭"),
      purpose: z.string().max(4000).default(""),
      lookAround: z.boolean().default(true),
      memoryUpkeep: z.boolean().default(true),
    }),
    output: z.object({ homeThreadId: z.string().nullable(), loops: z.array(z.string()), errors: z.array(z.string()), skills: z.string().nullable().optional() }),
  },
  owner_update: {
    input: z.object({
      projectId: z.string(),
      name: z.string().min(1).max(60).optional(),
      emoji: z.string().min(1).max(8).optional(),
      purpose: z.string().max(4000).optional(),
      slackChannels: z.array(z.string().regex(/^[CGD][A-Z0-9]+$/)).max(50).optional(),
    }),
    output: ok,
  },
  owner_ask: { input: z.object({ projectId: z.string(), text: z.string().min(1).max(20_000) }), output: z.object({ threadId: z.string() }) },
  owner_answer: { input: z.object({ itemId: z.string(), answer: z.string().min(1).max(8000) }), output: ok },
  owner_item_set: { input: z.object({ itemId: z.string(), status: z.enum(ITEM_STATUSES) }), output: ok },
  owner_memory_set: { input: z.object({ projectId: z.string(), content: z.string().max(MAX_MEMORY) }), output: ok },
  owner_memory_undo: { input: z.object({ projectId: z.string() }), output: z.object({ restored: z.boolean() }) },
  owner_suggestion: { input: z.object({ id: z.string(), action: z.enum(["do", "dismiss"]) }), output: ok },
  owner_routine_add: {
    input: z.object({
      projectId: z.string(),
      kind: z.enum(["pulse", "inbox", "look", "upkeep", "routine"]).default("routine"),
      preset: z.string().optional(),
      name: z.string().max(120).optional(),
      prompt: z.string().max(8000).optional(),
      cron: z.string().max(80).optional(),
      webhook: z.boolean().default(false),
      placement: placement.default("auto"),
    }),
    output: z.object({ loopId: z.string().nullable(), webhookUrl: z.string().nullable(), cloud: z.boolean(), output: z.string(), placementNote: z.string().nullable().optional() }),
  },
  owner_notice_dismiss: { input: z.object({ projectId: z.string() }), output: ok },
  owner_loop_action: { input: z.object({ projectId: z.string(), loopId: z.string(), action: z.enum(["run", "pause", "resume", "delete"]) }), output: ok },
} as const;

/** Appended to Project Conductor's migration list (one list per plugin: append, never edit). */
export const OWNER_MIGRATIONS = [
    `CREATE TABLE IF NOT EXISTS owners (
      project_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT '',
      memory TEXT NOT NULL DEFAULT '',
      slack_channels TEXT NOT NULL DEFAULT '[]',
      home_thread_id TEXT,
      last_activity_at INTEGER NOT NULL DEFAULT 0,
      last_upkeep_at INTEGER NOT NULL DEFAULT 0,
      charter_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS owner_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      question TEXT,
      options TEXT NOT NULL DEFAULT '[]',
      waiting_reason TEXT,
      answer TEXT,
      result TEXT,
      thread_id TEXT,
      source TEXT NOT NULL DEFAULT 'chat',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      closed_at INTEGER
    )`,
    `CREATE INDEX IF NOT EXISTS owner_items_project ON owner_items(project_id, status)`,
    `CREATE TABLE IF NOT EXISTS owner_loops (
      loop_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      preset TEXT,
      cloud INTEGER NOT NULL DEFAULT 0,
      cron TEXT,
      webhook_url TEXT,
      status_json TEXT,
      status_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS owner_suggestions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      dismissed INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS owner_memory_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      content TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS owner_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      role TEXT NOT NULL,
      slack_key TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS owner_slack_threads (
      key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      thread_id TEXT,
      item_id TEXT,
      channel TEXT NOT NULL,
      thread_ts TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS owner_ingested (run_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`,
    // 0.3.1: why a loop runs Local instead of Cloud, and a one-time notice for the panel.
    `ALTER TABLE owner_loops ADD COLUMN placement_note TEXT`,
    `ALTER TABLE owners ADD COLUMN notice TEXT`,
];

export function setupOwner(deps: OwnerDeps) {
  const { room } = deps;
  const now = deps.now ?? (() => Date.now());
  const db = room.storage.database();

  const publish = (projectId?: string) => {
    try {
      room.realtime.publish(OWNER_TOPIC, { projectId: projectId ?? null });
    } catch {
      /* best effort */
    }
  };
  const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
    try {
      return s ? (JSON.parse(s) as T) : fallback;
    } catch {
      return fallback;
    }
  };

  // ---------- data ----------
  const getOwner = (projectId: string) => db.prepare(`SELECT * FROM owners WHERE project_id = ?`).get(projectId) as OwnerRow | undefined;
  const ownerByHandle = (h: string) => db.prepare(`SELECT * FROM owners WHERE handle = ?`).get(h.toLowerCase().replace(/^@/, "")) as OwnerRow | undefined;
  const listOwners = () => db.prepare(`SELECT * FROM owners ORDER BY created_at`).all() as OwnerRow[];
  const mustOwner = (projectId: string) => {
    const o = getOwner(projectId);
    if (!o) throw new Error("This project has no Owner yet. Create one with project_conductor_owner_setup or on the Owners page.");
    return o;
  };
  const getItem = (id: string) => db.prepare(`SELECT * FROM owner_items WHERE id = ?`).get(id) as ItemRow | undefined;
  const findItem = (projectId: string, ref: string | number) =>
    (/^\d+$/.test(String(ref))
      ? db.prepare(`SELECT * FROM owner_items WHERE project_id = ? AND seq = ?`).get(projectId, Number(ref))
      : db.prepare(`SELECT * FROM owner_items WHERE project_id = ? AND id = ?`).get(projectId, String(ref))) as ItemRow | undefined;
  const itemsFor = (projectId: string) =>
    db
      .prepare(
        `SELECT * FROM owner_items WHERE project_id = ? AND (status != 'closed' OR closed_at > ?) ORDER BY
         CASE status WHEN 'needs_you' THEN 0 WHEN 'waiting' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'planned' THEN 3 ELSE 4 END, updated_at DESC LIMIT 200`,
      )
      .all(projectId, now() - 14 * 86_400_000) as ItemRow[];
  const counts = (projectId: string) => {
    const rows = db.prepare(`SELECT status, COUNT(*) AS n FROM owner_items WHERE project_id = ? AND status != 'closed' GROUP BY status`).all(projectId) as { status: ItemStatus; n: number }[];
    const c = Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
    return { needsYou: c.needs_you ?? 0, inProgress: (c.in_progress ?? 0) + (c.waiting ?? 0) };
  };
  const loopsFor = (projectId: string) => db.prepare(`SELECT * FROM owner_loops WHERE project_id = ? ORDER BY created_at`).all(projectId) as LoopRow[];
  const identity = (o: OwnerRow): OwnerIdentity => ({ name: o.name, handle: o.handle, emoji: o.emoji, purpose: o.purpose });

  // ---------- files (.cloudroom/owner/, git-tracked) ----------
  const writeFile = async (projectId: string, rel: string, content: string) => {
    const { source } = await deps.projectSource(projectId);
    await room.sdk.files.write({ hostId: source.hostId, path: `${source.path.replace(/\/+$/, "")}/${rel}`, content, createParents: true } as any);
  };
  const readFile = async (projectId: string, rel: string) => {
    try {
      const { source } = await deps.projectSource(projectId);
      return await deps.readText(projectId, rel, source);
    } catch {
      return null;
    }
  };
  const ownerJson = (o: OwnerRow) =>
    JSON.stringify({ name: o.name, handle: o.handle, emoji: o.emoji, purpose: o.purpose, slackChannels: parseJson<string[]>(o.slack_channels, []) }, null, 2) + "\n";

  /** Re-reads owner.json, MEMORY.md and OWNER.md into the cache configure() reads synchronously. */
  const refreshFromFiles = async (projectId: string) => {
    const o = getOwner(projectId);
    if (!o) return;
    const [json, memory, charter] = await Promise.all([readFile(projectId, OWNER_JSON), readFile(projectId, MEMORY_MD), readFile(projectId, OWNER_MD)]);
    const ident = parseJson<Partial<OwnerIdentity> & { slackChannels?: string[] }>(json, {});
    const cols: Record<string, unknown> = { charter_json: JSON.stringify(parseCharter(charter)) };
    if (memory !== null) cols.memory = memory;
    if (ident.name) cols.name = ident.name;
    if (ident.emoji) cols.emoji = ident.emoji;
    if (typeof ident.purpose === "string") cols.purpose = ident.purpose;
    if (Array.isArray(ident.slackChannels)) cols.slack_channels = JSON.stringify(ident.slackChannels);
    const keys = Object.keys(cols);
    db.prepare(`UPDATE owners SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE project_id = @project_id`).run({ ...cols, project_id: projectId });
  };

  const setMemory = async (projectId: string, content: string, reason: string) => {
    const o = mustOwner(projectId);
    const next = content.slice(0, MAX_MEMORY);
    if (o.memory === next) return;
    db.prepare(`INSERT INTO owner_memory_history (project_id, content, reason, created_at) VALUES (?, ?, ?, ?)`).run(projectId, o.memory, reason, now());
    db.prepare(`DELETE FROM owner_memory_history WHERE project_id = ? AND id NOT IN (SELECT id FROM owner_memory_history WHERE project_id = ? ORDER BY id DESC LIMIT 30)`).run(projectId, projectId);
    db.prepare(`UPDATE owners SET memory = ?, updated_at = ? WHERE project_id = ?`).run(next, now(), projectId);
    if (reason === "upkeep") db.prepare(`UPDATE owners SET last_upkeep_at = ? WHERE project_id = ?`).run(now(), projectId);
    await writeFile(projectId, MEMORY_MD, next);
    publish(projectId);
  };

  // ---------- items ----------
  const createItem = (projectId: string, a: { title: string; description?: string; status?: ItemStatus; threadId?: string | null; source?: string }) => {
    const seq = ((db.prepare(`SELECT MAX(seq) AS m FROM owner_items WHERE project_id = ?`).get(projectId) as { m: number | null }).m ?? 0) + 1;
    const id = randomUUID();
    const t = now();
    db.prepare(
      `INSERT INTO owner_items (id, project_id, seq, title, description, status, thread_id, source, created_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, projectId, seq, a.title.slice(0, 200), a.description ?? "", a.status ?? "in_progress", a.threadId ?? null, a.source ?? "chat", t, t, a.status === "closed" ? t : null);
    changed(projectId);
    return getItem(id)!;
  };
  const patchItem = (id: string, patch: Partial<Omit<ItemRow, "id" | "project_id" | "seq">>) => {
    const t = now();
    const full: Record<string, unknown> = { ...patch, updated_at: t };
    if (patch.status === "closed") full.closed_at = t;
    if (patch.status && patch.status !== "needs_you") {
      full.question = patch.question ?? null;
      full.options = patch.options ?? "[]";
    }
    const cols = Object.keys(full);
    db.prepare(`UPDATE owner_items SET ${cols.map((c) => `${c} = @${c}`).join(", ")} WHERE id = @id`).run({ ...full, id });
    const item = getItem(id);
    if (item) changed(item.project_id);
  };
  const itemDto = (i: ItemRow) => ({
    id: i.id,
    seq: i.seq,
    title: i.title,
    description: i.description,
    status: i.status,
    question: i.question,
    options: parseJson<string[]>(i.options, []),
    waitingReason: i.waiting_reason,
    answer: i.answer,
    result: i.result,
    threadId: i.thread_id,
    source: i.source,
    updatedAt: i.updated_at,
  });

  // The Home chat title carries the Needs you count, so the sidebar shows a per-owner badge.
  const titleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const changed = (projectId: string) => {
    publish(projectId);
    clearTimeout(titleTimers.get(projectId));
    titleTimers.set(
      projectId,
      setTimeout(() => {
        titleTimers.delete(projectId);
        // The plugin may have been unloaded in the meantime; a stale title is harmless.
        syncTitle(projectId).catch(() => {});
      }, 300),
    );
  };
  const homeTitle = (o: OwnerRow) => {
    const n = counts(o.project_id).needsYou;
    return `${o.emoji} ${o.name}${n ? ` · ${n} need${n === 1 ? "s" : ""} you` : ""}`;
  };
  const syncTitle = async (projectId: string) => {
    const o = getOwner(projectId);
    if (!o?.home_thread_id) return;
    await room.sdk.threads.update({ threadId: o.home_thread_id, title: homeTitle(o) } as any).catch(() => undefined);
  };

  // ---------- threads ----------
  let sectionId: string | null | undefined;
  const ownersSection = async () => {
    if (sectionId !== undefined) return sectionId;
    try {
      const saved = await room.storage.kv.get<string>("ownersSectionId");
      const list: any = await room.sdk.threadSections.list();
      const sections: any[] = Array.isArray(list) ? list : (list?.sections ?? []);
      const found = sections.find((s) => s.id === saved) ?? sections.find((s) => s.name === "Owners");
      sectionId = found ? found.id : ((await room.sdk.threadSections.create({ name: "Owners" })) as any)?.id ?? null;
      if (sectionId) await room.storage.kv.set("ownersSectionId", sectionId);
    } catch (error) {
      room.log.warn(`Owners section unavailable: ${String(error)}`);
      sectionId = null;
    }
    return sectionId;
  };
  const recordThread = (threadId: string, projectId: string, role: string, slackKey: string | null = null) =>
    db.prepare(`INSERT OR REPLACE INTO owner_threads (thread_id, project_id, role, slack_key, created_at) VALUES (?, ?, ?, ?, ?)`).run(threadId, projectId, role, slackKey, now());
  const sendText = (threadId: string, text: string) => room.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] } as any);

  /**
   * The Owner's agent. A new project's remembered default is often a fast, cheap model, which is
   * wrong for an owner that plans, judges and reviews. Default: Claude Code's default model at
   * high effort. owner.json can set {"agent": {"providerId", "model", "reasoning"}}.
   * Returns null when nothing can be resolved, so the thread falls back to the project default.
   */
  let defaultOwnerModel: string | null | undefined;
  const ownerAgent = async (o: OwnerRow): Promise<{ providerId: string; model: string; reasoning: string } | null> => {
    const ident = parseJson<{ agent?: { providerId?: string; model?: string; reasoning?: string } }>(await readFile(o.project_id, OWNER_JSON).catch(() => null), {});
    const providerId = ident.agent?.providerId || OWNER_AGENT_DEFAULT.providerId;
    const reasoning = ident.agent?.reasoning || OWNER_AGENT_DEFAULT.reasoning;
    let model = ident.agent?.model || "";
    if (!model && providerId === OWNER_AGENT_DEFAULT.providerId) {
      if (defaultOwnerModel === undefined) {
        try {
          const list = JSON.parse(await deps.runCli(["provider", "models", providerId, "--json"], { timeout: 60_000 }));
          defaultOwnerModel = (Array.isArray(list) ? list : []).find((m: any) => m?.isDefault)?.id ?? null;
        } catch {
          defaultOwnerModel = null;
        }
      }
      model = defaultOwnerModel ?? "";
    }
    return model ? { providerId, model, reasoning } : null;
  };

  const spawnOwnerThread = async (o: OwnerRow, a: { role: string; prompt: string; title: string; parentThreadId?: string | null; slackKey?: string | null }) => {
    const sid = a.role === "owner-home" ? await ownersSection() : null;
    const agent = a.role === "owner-home" ? await ownerAgent(o).catch(() => null) : null;
    // The Owner works in the project checkout, where its charter, ledger and gate live and where
    // its Local pulse runs. A project whose default is "new worktree" would otherwise put the
    // charter on a side branch the gate never reads. Workers still get their own worktrees.
    const checkout = await deps
      .projectSource(o.project_id)
      .then(({ source }) => (source?.path ? { type: "host", hostId: source.hostId, workspace: { type: "unmanaged", path: source.path } } : null))
      .catch(() => null);
    const base: any = {
      ...(agent
        ? {
            providerId: agent.providerId,
            model: agent.model,
            reasoningLevel: agent.reasoning,
            executionInputSources: { providerId: "explicit", model: "explicit", reasoningLevel: "explicit" },
          }
        : {}),
      projectId: o.project_id,
      environment: checkout ?? { type: "project-default" },
      prompt: a.prompt,
      title: a.title.slice(0, 120),
      visibility: "visible",
      ...(a.parentThreadId ? { parentThreadId: a.parentThreadId } : {}),
      pluginMetadata: { role: a.role, projectId: o.project_id, owner: o.handle },
    };
    let thread: { id: string };
    try {
      thread = await room.sdk.threads.spawn({ ...base, ...(sid ? { sectionId: sid } : {}) });
    } catch (error) {
      if (!sid) throw error;
      thread = await room.sdk.threads.spawn(base);
    }
    recordThread(thread.id, o.project_id, a.role, a.slackKey ?? null);
    db.prepare(`UPDATE owners SET last_activity_at = ? WHERE project_id = ?`).run(now(), o.project_id);
    return thread.id;
  };

  /** Sends to the Owner's Home chat, re-creating it if it was deleted. */
  const askHome = async (o: OwnerRow, text: string): Promise<string> => {
    if (o.home_thread_id) {
      try {
        const t: any = await room.sdk.threads.get({ threadId: o.home_thread_id });
        if (t && !t.deletedAt) {
          if (t.archivedAt) await room.sdk.threads.unarchive({ threadId: o.home_thread_id } as any).catch(() => undefined);
          await sendText(o.home_thread_id, text);
          db.prepare(`UPDATE owners SET last_activity_at = ? WHERE project_id = ?`).run(now(), o.project_id);
          return o.home_thread_id;
        }
      } catch {
        /* make a new Home chat */
      }
    }
    const id = await spawnOwnerThread(o, { role: "owner-home", prompt: text, title: homeTitle(o) });
    db.prepare(`UPDATE owners SET home_thread_id = ? WHERE project_id = ?`).run(id, o.project_id);
    return id;
  };

  const answerItem = async (itemId: string, answer: string) => {
    const item = getItem(itemId);
    if (!item) throw new Error("No such item");
    const o = mustOwner(item.project_id);
    patchItem(item.id, { status: "in_progress", answer });
    const text = `[Answer to #${item.seq} "${item.title}"] ${answer}`;
    if (item.thread_id) await sendText(item.thread_id, text).catch(() => askHome(o, text));
    else await askHome(o, text);
  };

  // ---------- owner skills travel with the repo (Cloud threads and loops load skills only from it) ----------
  const lastSkillSync = new Map<string, number>();
  const setNotice = (projectId: string, notice: string) => {
    db.prepare(`UPDATE owners SET notice = ? WHERE project_id = ?`).run(notice, projectId);
    publish(projectId);
  };
  /** Copies and commits the owner skills when they changed. Returns a one-line summary for tool results. */
  const syncSkills = async (projectId: string, opts: { force?: boolean } = {}): Promise<{ result: SkillSyncResult | null; summary: string | null }> => {
    if (!opts.force && now() - (lastSkillSync.get(projectId) ?? 0) < 30_000) return { result: null, summary: null };
    lastSkillSync.set(projectId, now());
    let path: string;
    try {
      path = (await deps.projectSource(projectId)).source.path;
    } catch (error) {
      return { result: null, summary: `Owner skills not synced: ${String((error as Error)?.message ?? error)}` };
    }
    const r = await ensureOwnerSkills(path);
    const parts: string[] = [];
    if (r.written.length) parts.push(r.commit ? `Owner skills synced to ${r.written.join(", ")} (commit ${r.commit}).` : `Owner skills copied to ${r.written.join(", ")}.`);
    if (r.error) parts.push(r.error);
    // Say these once: the flag lives in kv so a dismissed notice stays dismissed.
    const notes: string[] = [];
    if (!r.git && !r.error && !(await room.storage.kv.get<boolean>(`notice-nogit:${projectId}`))) {
      await room.storage.kv.set(`notice-nogit:${projectId}`, true);
      notes.push("Cloud needs a GitHub repo: this project isn't a git repo, so Cloud threads and loops can't load the owner skills. Its loops run Local.");
    }
    for (const k of r.kept) {
      if (await room.storage.kv.get<boolean>(`notice-kept:${projectId}:${k}`)) continue;
      await room.storage.kv.set(`notice-kept:${projectId}:${k}`, true);
      notes.push(`Kept your edited ${k}; it differs from the shared version.`);
    }
    if (notes.length && getOwner(projectId)) setNotice(projectId, notes.join(" "));
    parts.push(...notes);
    return { result: r, summary: parts.length ? parts.join(" ") : null };
  };

  // ---------- loops (real Cloudroom Loops via room-cli) ----------
  const hasGithub = (project: any) => /github\.com[:/]/i.test(String(project?.gitRemoteUrl ?? ""));
  const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  const createLoop = async (projectId: string, a: { kind: OwnerLoopKind; name: string; prompt: string; cron?: string; webhook?: boolean; placement: LoopPlacement; cloudOk: boolean; preset?: string | null; threadId?: string | null }) => {
    const o = mustOwner(projectId);
    const { project, source } = await deps.projectSource(projectId);
    const name = loopName(o.handle, a.name);
    const existing = db.prepare(`SELECT * FROM owner_loops WHERE project_id = ? AND name = ?`).get(projectId, name) as LoopRow | undefined;
    if (existing) return { loopId: existing.loop_id, webhookUrl: existing.webhook_url, cloud: !!existing.cloud, output: `Loop already exists: ${existing.loop_id}`, placementNote: existing.placement_note };
    let cloud = a.placement === "cloud" || (a.placement === "auto" && a.cloudOk && hasGithub(project));
    let placementNote: string | null = null;
    if (cloud) {
      // A Cloud run clones the repo: the owner skills must be committed and on the remote first.
      const why = !hasGithub(project)
        ? "Cloud needs a GitHub repo"
        : await (async () => {
            const sync = await syncSkills(projectId, { force: true });
            if (sync.result?.error) return sync.result.error;
            const ready = await ensurePushedForCloud(source.path);
            return ready.ok ? null : ready.reason;
          })();
      if (why) {
        cloud = false;
        placementNote = `Runs Local instead of Cloud: ${why}.`;
      }
    }
    // The pulse and inbox are the Owner thinking: same strong default as its Home chat.
    const agent =
      ((a.kind === "pulse" || a.kind === "inbox") && (await ownerAgent(o).catch(() => null))) ||
      (await deps.resolveAgent(projectId, a.threadId ?? o.home_thread_id));
    const dir = mkdtempSync(join(tmpdir(), "owner-loop-"));
    try {
      const promptFile = join(dir, "prompt.md");
      writeFileSync(promptFile, loopPrompt(a.kind, identity(o), { cloud, task: a.prompt }));
      const args = ["loop", "create", ...(cloud ? ["--cloud"] : []), "--project", projectId, "--name", name];
      // A Local loop runs an agent or a script, not both. A Local pulse is therefore an agent loop on a
      // dormant schedule plus a free script loop on the real schedule that runs the gate and starts
      // the agent only when there is something to do (see skills/project-owner/scripts/local-trigger.sh).
      const freeGate = a.kind === "pulse" && !cloud && !a.webhook && !!source?.path;
      if (a.webhook) args.push("--webhook");
      else args.push("--cron", freeGate ? DORMANT_CRON : (a.cron ?? "0 9 * * 1-5"), "--timezone", timezone());
      args.push("--prompt-file", promptFile, "--provider", agent.providerId, "--model", agent.model, "--reasoning", agent.reasoning);
      if (cloud) {
        args.push("--new-thread", "--secrets", "none", "--no-allow-mac");
        if (a.kind === "pulse") {
          const gate = join(dir, "gate.sh");
          writeFileSync(gate, GATE_SCRIPT);
          args.push("--script-file", gate, "--backoff", "--max-interval", "6h");
        }
      } else {
        args.push("--permission-mode", "auto");
        // Local owner loops run in the checkout too, so each pulse reads and commits the real charter.
        if (source?.path) args.push("--environment", source.path);
      }
      if (a.kind === "pulse") args.push("--priority", "2");
      const output = (await deps.runCli(args, { timeout: 120_000 })).trim();
      const loopId = output.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? output.match(/\b(?:auto|loop)_[A-Za-z0-9_]+/)?.[0] ?? null;
      const webhookUrl = a.webhook ? (output.match(/https?:\/\/\S+/)?.[0] ?? null) : null;
      if (!loopId) throw new Error(`room-cli loop create gave no loop id: ${output.slice(0, 300)}`);
      db.prepare(
        `INSERT OR REPLACE INTO owner_loops (loop_id, project_id, kind, name, preset, cloud, cron, webhook_url, placement_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(loopId, projectId, a.kind, name, a.preset ?? null, cloud ? 1 : 0, a.webhook ? null : (a.cron ?? null), webhookUrl, placementNote, now());
      if (a.kind === "pulse" || a.kind === "inbox") await recordLoopInCharter(projectId, a.kind, loopId);
      let gateLoopId: string | null = null;
      if (freeGate) {
        const trigger = join(dir, "local-trigger.sh");
        writeFileSync(trigger, LOCAL_TRIGGER_SCRIPT);
        const gateName = loopName(o.handle, `${a.name} gate`);
        const gateOut = (
          await deps.runCli(
            [
              "loop", "create", "--project", projectId, "--name", gateName,
              "--cron", a.cron ?? "0 9 * * 1-5", "--timezone", timezone(),
              "--script-file", trigger, "--interpreter", "bash", "--timeout", "2m",
              "--env-json", JSON.stringify({ OWNER_CHECKOUT: source.path, OWNER_PULSE_LOOP: loopId }),
              "--priority", "2",
            ],
            { timeout: 120_000 },
          )
        ).trim();
        gateLoopId = gateOut.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? gateOut.match(/\b(?:auto|loop)_[A-Za-z0-9_]+/)?.[0] ?? null;
        if (gateLoopId) {
          db.prepare(
            `INSERT OR REPLACE INTO owner_loops (loop_id, project_id, kind, name, preset, cloud, cron, webhook_url, placement_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(gateLoopId, projectId, "gate", gateName, null, 0, a.cron ?? null, null, "Free gate: starts the pulse only when there is something to do.", now());
        } else {
          placementNote = `${placementNote ? placementNote + " " : ""}The free gate loop could not be created; the pulse runs on a dormant schedule until it is fixed: ${gateOut.slice(0, 200)}`;
        }
      }
      publish(projectId);
      return { loopId, webhookUrl, cloud, output, placementNote, ...(gateLoopId ? { gateLoopId } : {}) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const recordLoopInCharter = async (projectId: string, kind: "pulse" | "inbox", loopId: string) => {
    const text = await readFile(projectId, OWNER_MD);
    if (!text) return;
    const key = kind === "pulse" ? "pulse_loop_id" : "inbox_loop_id";
    const next = text.replace(new RegExp(`^${key}:.*$`, "m"), `${key}: ${loopId}`);
    if (next !== text) await writeFile(projectId, OWNER_MD, next);
  };

  const addRoutine = async (projectId: string, a: { kind?: OwnerLoopKind; preset?: string; name?: string; prompt?: string; cron?: string; webhook?: boolean; placement?: LoopPlacement; threadId?: string | null }) => {
    const kind = a.kind ?? "routine";
    if (kind !== "routine") {
      const names: Record<string, string> = { pulse: "pulse", inbox: "inbox", look: "look around", upkeep: "memory upkeep" };
      return createLoop(projectId, {
        kind,
        name: names[kind],
        prompt: "",
        cron: a.cron ?? (kind === "inbox" ? undefined : DEFAULT_CRON[kind as "pulse" | "look" | "upkeep"]),
        webhook: kind === "inbox" || !!a.webhook,
        placement: a.placement ?? "auto",
        // Pulse, inbox, look-around and upkeep use the Owner tools, which live on this computer.
        cloudOk: false,
        threadId: a.threadId,
      });
    }
    const preset = a.preset ? ROUTINE_PRESETS.find((p) => p.id === a.preset) : undefined;
    if (a.preset && !preset) throw new Error(`Unknown routine preset ${a.preset}. Presets: ${ROUTINE_PRESETS.map((p) => p.id).join(", ")}`);
    const name = a.name || preset?.name;
    const prompt = a.prompt || preset?.prompt;
    if (!name || !prompt) throw new Error("A custom routine needs a name and a prompt.");
    return createLoop(projectId, {
      kind: "routine",
      name,
      prompt,
      cron: a.cron || preset?.cron,
      webhook: !!a.webhook,
      placement: a.placement ?? "auto",
      cloudOk: preset?.cloudOk ?? false,
      preset: preset?.id ?? null,
      threadId: a.threadId,
    });
  };

  const loopCliArgs = (l: LoopRow, sub: string[]) => [...sub, ...(l.cloud ? [] : ["--project", l.project_id])];
  const loopAction = async (projectId: string, loopId: string, action: "run" | "pause" | "resume" | "delete") => {
    const l = db.prepare(`SELECT * FROM owner_loops WHERE loop_id = ? AND project_id = ?`).get(loopId, projectId) as LoopRow | undefined;
    if (!l) throw new Error(`No Owner loop ${loopId} in this project.`);
    await deps.runCli(loopCliArgs(l, ["loop", action, l.loop_id, ...(action === "delete" ? ["--yes"] : [])]));
    if (action === "delete") db.prepare(`DELETE FROM owner_loops WHERE loop_id = ?`).run(l.loop_id);
    else db.prepare(`UPDATE owner_loops SET status_at = 0 WHERE loop_id = ?`).run(l.loop_id);
    publish(projectId);
  };

  const iso = (v: unknown) => {
    if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
    if (typeof v === "string" && v) {
      const t = Date.parse(v);
      return Number.isFinite(t) ? t : null;
    }
    return null;
  };

  /**
   * Adopts loops that follow the Owner's naming ("Owner · @handle · …") but were created outside the
   * plugin, for example with `room-cli loop create` when a tool failed, so they show in the panel and
   * their needs-you reports still become cards.
   */
  let adoptedAt = 0;
  const adoptLoops = async (projectId: string, force = false) => {
    const o = getOwner(projectId);
    if (!o || (!force && now() - adoptedAt < 5 * 60_000)) return;
    adoptedAt = now();
    try {
      const parsed = parseJson<any>(await deps.runCli(["loop", "list", "--project", projectId, "--json"], { timeout: 60_000 }), []);
      const items: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.loops) ? parsed.loops : [];
      const prefix = loopName(o.handle, "");
      const kinds: Record<string, OwnerLoopKind> = { pulse: "pulse", "pulse gate": "gate", inbox: "inbox", "look around": "look", "memory upkeep": "upkeep" };
      for (const it of items) {
        const id = String(it?.id ?? "");
        const name = String(it?.name ?? "");
        if (!id || !name.startsWith(prefix)) continue;
        if (db.prepare(`SELECT 1 FROM owner_loops WHERE loop_id = ?`).get(id)) continue;
        const kind = kinds[name.slice(prefix.length).trim()] ?? "routine";
        db.prepare(
          `INSERT OR REPLACE INTO owner_loops (loop_id, project_id, kind, name, preset, cloud, cron, webhook_url, placement_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(id, projectId, kind, name, null, it?.cloud ? 1 : 0, it?.cron ?? null, null, "Created outside the plugin; adopted by name.", now());
      }
    } catch {
      /* listing is best effort */
    }
  };

  /** Reads each Owner loop's next run and last `loop report`, and turns needs-you reports into Needs you items. */
  const refreshLoops = async (projectId: string, force = false) => {
    await adoptLoops(projectId, force);
    for (const l of loopsFor(projectId)) {
      if (!force && now() - l.status_at < 60_000) continue;
      const status: Record<string, unknown> = { error: null };
      try {
        const show = parseJson<any>(await deps.runCli(loopCliArgs(l, ["loop", "show", l.loop_id, "--json"])), {});
        const s = show.loop ?? show;
        status.enabled = typeof s.enabled === "boolean" ? s.enabled : s.status ? s.status === "active" : null;
        status.nextRunAt = iso(s.next_run_at ?? s.nextRunAt);
        status.lastRunAt = iso(s.last_run_at ?? s.lastRunAt);
      } catch (error) {
        status.error = String(error).slice(0, 200);
      }
      try {
        const runsOut = parseJson<any>(await deps.runCli(loopCliArgs(l, ["loop", "runs", l.loop_id, "--limit", "3", "--json"])), []);
        const runs: any[] = Array.isArray(runsOut) ? runsOut : (runsOut.runs ?? []);
        const last = runs[0];
        if (last) {
          status.lastOutcome = String(last.outcome ?? last.report?.outcome ?? "") || null;
          status.lastReason = String(last.reason ?? last.report?.reason ?? "") || null;
          status.lastThreadId = last.thread_id ?? last.threadId ?? null;
        }
        for (const r of runs) ingestRun(projectId, l, r);
      } catch (error) {
        status.error = status.error ?? String(error).slice(0, 200);
      }
      db.prepare(`UPDATE owner_loops SET status_json = ?, status_at = ? WHERE loop_id = ?`).run(JSON.stringify(status), now(), l.loop_id);
    }
  };

  const ingestRun = (projectId: string, l: LoopRow, r: any) => {
    const outcome = String(r.outcome ?? r.report?.outcome ?? "").replace("-", "_");
    if (outcome !== "needs_you") return;
    const key = `${l.loop_id}:${r.started_at ?? r.startedAt ?? r.id ?? ""}`;
    if (db.prepare(`SELECT 1 FROM owner_ingested WHERE run_key = ?`).get(key)) return;
    db.prepare(`INSERT INTO owner_ingested (run_key, created_at) VALUES (?, ?)`).run(key, now());
    const { question, options } = parseNeedsYouReason(String(r.reason ?? r.report?.reason ?? "Needs your decision"));
    const short = l.name.replace(/^Owner · @[^·]+· /, "");
    const item = createItem(projectId, { title: `${short}: ${question.slice(0, 80)}`, status: "planned", threadId: r.thread_id ?? r.threadId ?? null, source: l.cloud ? "cloud-loop" : "loop" });
    patchItem(item.id, { status: "needs_you", question, options: JSON.stringify(options) });
    void mirrorNeedsYouToSlack(projectId, item.id);
  };

  const loopDto = (l: LoopRow) => {
    const s = parseJson<any>(l.status_json, {});
    return {
      loopId: l.loop_id,
      kind: l.kind,
      name: l.name.replace(/^Owner · @[^·]+· /, ""),
      preset: l.preset,
      cloud: !!l.cloud,
      cron: l.cron,
      webhookUrl: l.webhook_url,
      enabled: s.enabled ?? null,
      nextRunAt: s.nextRunAt ?? null,
      lastRunAt: s.lastRunAt ?? null,
      lastOutcome: s.lastOutcome ?? null,
      lastReason: s.lastReason ?? null,
      lastThreadId: s.lastThreadId ?? null,
      error: s.error ?? null,
      placementNote: l.placement_note ?? null,
    };
  };

  // ---------- owner lifecycle ----------
  const uniqueHandle = (raw: string) => {
    let base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) || "owner";
    if (!/^[a-z]/.test(base)) base = `o${base}`;
    if (base.length < 2) base = `${base}owner`;
    let h = base;
    for (let i = 2; ownerByHandle(h); i++) h = `${base}${i}`;
    return h;
  };

  const createOwner = async (a: { projectId: string; name: string; handle?: string; emoji: string; purpose: string; lookAround: boolean; memoryUpkeep: boolean; threadId?: string | null; memory?: string; intro?: string }) => {
    if (getOwner(a.projectId)) throw new Error("This project already has an Owner.");
    const { project } = await deps.projectSource(a.projectId);
    const existingJson = parseJson<Partial<OwnerIdentity>>(await readFile(a.projectId, OWNER_JSON), {});
    const handle = uniqueHandle(a.handle || existingJson.handle || a.name);
    if (!HANDLE_RE.test(handle)) throw new Error(`Invalid handle ${handle}`);
    const t = now();
    const existingMemory = (await readFile(a.projectId, MEMORY_MD)) ?? "";
    db.prepare(
      `INSERT INTO owners (project_id, handle, name, emoji, purpose, memory, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(a.projectId, handle, a.name, a.emoji, a.purpose, a.memory ?? existingMemory, t, t);
    const o = getOwner(a.projectId)!;
    // Files the skill and Cloud runs read. Never overwrite a charter the skill already wrote.
    await writeFile(a.projectId, OWNER_JSON, ownerJson(o));
    if (a.memory !== undefined || !existingMemory) await writeFile(a.projectId, MEMORY_MD, o.memory);
    if (!(await readFile(a.projectId, OWNER_MD))) await writeFile(a.projectId, OWNER_MD, CHARTER_STUB(identity(o)));
    if (!(await readFile(a.projectId, `${OWNER_DIR}/gate.sh`))) await writeFile(a.projectId, `${OWNER_DIR}/gate.sh`, GATE_SCRIPT);
    if (!(await readFile(a.projectId, `${OWNER_DIR}/pulse.md`))) await writeFile(a.projectId, `${OWNER_DIR}/pulse.md`, PULSE_MD);
    await refreshFromFiles(a.projectId);
    const skills = (await syncSkills(a.projectId, { force: true })).summary;
    const errors: string[] = [];
    const loops: string[] = [];
    let homeThreadId: string | null = null;
    try {
      homeThreadId = await askHome(
        getOwner(a.projectId)!,
        a.intro ??
        `You were just created as ${o.name} (@${o.handle}), the Owner of the project "${project.name}". Use the project-owner skill: greet the user in one line, then run the intake interview (section 1) in ONE message with your recommended defaults. After intake, write the charter at .cloudroom/owner/OWNER.md and start your pulse with project_conductor_owner_routine (kind "pulse").`,
      );
    } catch (error) {
      errors.push(`Home chat: ${String(error)}`);
    }
    for (const [on, kind] of [
      [a.lookAround, "look"],
      [a.memoryUpkeep, "upkeep"],
    ] as const) {
      if (!on) continue;
      try {
        loops.push((await addRoutine(a.projectId, { kind, threadId: homeThreadId })).loopId!);
      } catch (error) {
        errors.push(`${kind} loop: ${String(error).slice(0, 300)}`);
      }
    }
    changed(a.projectId);
    return { homeThreadId, loops, errors, skills };
  };

  const updateOwner = async (projectId: string, p: { name?: string; emoji?: string; purpose?: string; slackChannels?: string[] }) => {
    mustOwner(projectId);
    const cols: Record<string, unknown> = {};
    if (p.name !== undefined) cols.name = p.name;
    if (p.emoji !== undefined) cols.emoji = p.emoji;
    if (p.purpose !== undefined) cols.purpose = p.purpose;
    if (p.slackChannels !== undefined) cols.slack_channels = JSON.stringify(p.slackChannels);
    const keys = Object.keys(cols);
    if (keys.length) db.prepare(`UPDATE owners SET ${keys.map((k) => `${k} = @${k}`).join(", ")}, updated_at = @t WHERE project_id = @p`).run({ ...cols, t: now(), p: projectId });
    await writeFile(projectId, OWNER_JSON, ownerJson(getOwner(projectId)!));
    changed(projectId);
  };

  // ---------- agent instructions (configure is synchronous: reads the DB cache) ----------
  const OWNER_TOOLS = [
    "project_conductor_owner_setup",
    "project_conductor_owner_context",
    "project_conductor_owner_item_create",
    "project_conductor_owner_item_update",
    "project_conductor_owner_ask",
    "project_conductor_owner_memory_append",
    "project_conductor_owner_memory_write",
    "project_conductor_owner_suggestions_set",
    "project_conductor_owner_routine",
    "project_conductor_owner_loops",
    "project_conductor_owner_slack_post",
  ];

  const personaBlock = (o: OwnerRow) => {
    const charter = parseJson<ReturnType<typeof parseCharter>>(o.charter_json, parseCharter(null));
    const open = itemsFor(o.project_id)
      .filter((i) => i.status !== "closed")
      .slice(0, 25)
      .map((i) => `- #${i.seq} [${i.status}] ${i.title}${i.waiting_reason ? ` (waiting: ${i.waiting_reason})` : ""}`)
      .join("\n");
    const loops = loopsFor(o.project_id)
      .map((l) => `- ${l.name} (${l.cloud ? "Cloud" : "Local"}${l.cron ? `, ${l.cron}` : l.webhook_url ? ", webhook" : ""})`)
      .join("\n");
    const deadline = charter.deadlineAt ? new Date(charter.deadlineAt).toISOString() : "not set";
    return [
      `## You are ${o.name} (@${o.handle}) ${o.emoji}, this project's Owner`,
      o.purpose ? `Purpose: ${o.purpose}` : "No purpose yet: agree it in intake and save it with project_conductor_owner_setup.",
      `Charter: ${OWNER_MD} (status ${charter.status}, deadline ${deadline}, on track: ${charter.onTrack}).`,
      "",
      `### Memory (${MEMORY_MD})`,
      o.memory.trim() || "(empty)",
      "",
      "### Open items",
      open || "(none)",
      loops ? `\n### Your loops\n${loops}` : "",
      "",
      "### How you work",
      "- Use the project-owner skill. One item per job: project_conductor_owner_item_create, then _item_update (in_progress → waiting with a reason → closed with a one-line result).",
      "- Need the user? project_conductor_owner_ask with 2-4 short replies (your default first), then keep going on everything that doesn't depend on it. It shows as a Needs you card and goes to Slack.",
      "- Code changes go to workers: project_conductor_spawn with worktree: true, or project_conductor_run for several.",
      "- Durable facts and lessons: project_conductor_owner_memory_append.",
      "- Schedules: project_conductor_owner_routine (presets or custom cron, or webhook). Every schedule is a Cloudroom Loop.",
      "- Slack: replies in a chat that came from Slack go back to that Slack thread automatically.",
      "- Be brief. Lead with the result.",
    ].join("\n");
  };

  /** Fragment merged into Project Conductor's agents.configure(). */
  const configureFragment = (context: any): { tools: string[]; instructions: string | null } => {
    const projectId = context?.project?.id as string | undefined;
    const o = projectId ? getOwner(projectId) : undefined;
    if (!o) return { tools: ["project_conductor_owner_setup"], instructions: null };
    const meta = (context?.pluginMetadata ?? {}) as Record<string, unknown>;
    const row = db.prepare(`SELECT role FROM owner_threads WHERE thread_id = ?`).get(context?.thread?.id) as { role: string } | undefined;
    const role = String(meta.role ?? row?.role ?? "");
    const full = role.startsWith("owner") || role === "conductor";
    return {
      tools: OWNER_TOOLS,
      instructions: full
        ? personaBlock(o)
        : `This project's Owner is ${o.name} (@${o.handle}) ${o.emoji}. When the user asks for the Owner, or a decision needs them, use the project_conductor_owner_* tools (call project_conductor_owner_context first).`,
    };
  };

  // ---------- agent tools ----------
  const json = (v: unknown) => JSON.stringify(v, null, 1).slice(0, 12_000);
  const tool = (def: any) => room.agents.registerTool(def);
  const itemRef = z.union([z.number().int(), z.string()]).describe("Item number (#) or id");

  tool({
    name: "project_conductor_owner_setup",
    description: "Create this project's Owner (name, handle, emoji, purpose) or update its identity. Creates .cloudroom/owner/ (owner.json, MEMORY.md, charter stub), a Home chat, and look-around + memory-upkeep loops.",
    presentation: { label: { pending: "Setting up the Owner", completed: "Set up the Owner" } },
    parameters: z.object({
      name: z.string().min(1).max(60),
      emoji: z.string().min(1).max(8).default("🧭"),
      purpose: z.string().max(4000).default(""),
      handle: z.string().optional(),
    }),
    async execute(p: any, ctx: any) {
      if (getOwner(ctx.projectId)) {
        await updateOwner(ctx.projectId, { name: p.name, emoji: p.emoji, purpose: p.purpose });
        return "Owner identity updated.";
      }
      const r = await createOwner({ projectId: ctx.projectId, ...p, lookAround: true, memoryUpkeep: true, threadId: ctx.threadId });
      return json({ created: true, handle: getOwner(ctx.projectId)!.handle, ...r });
    },
  });

  tool({
    name: "project_conductor_owner_context",
    description: "Read the Owner's identity, memory, charter status, open items, loops and suggestions. Call it first in any Owner run.",
    presentation: { label: { pending: "Reading Owner context", completed: "Read Owner context" }, suppress: true },
    parameters: z.object({}),
    async execute(_p: any, ctx: any) {
      await refreshFromFiles(ctx.projectId);
      const o = mustOwner(ctx.projectId);
      const skills = (await syncSkills(ctx.projectId)).summary;
      return json({
        ...(skills ? { skills } : {}),
        owner: identity(o),
        charter: parseJson(o.charter_json, {}),
        memory: o.memory,
        activitySinceLastUpkeep: o.last_activity_at > o.last_upkeep_at,
        items: itemsFor(o.project_id).filter((i) => i.status !== "closed").map((i) => ({ seq: i.seq, status: i.status, title: i.title, waiting: i.waiting_reason })),
        loops: loopsFor(o.project_id).map(loopDto),
      });
    },
  });

  tool({
    name: "project_conductor_owner_item_create",
    description: "Track a job as an Owner item.",
    presentation: { label: { pending: "Adding item", completed: "Added item" } },
    parameters: z.object({ title: z.string().min(1).max(200), description: z.string().max(4000).optional(), status: z.enum(["planned", "in_progress"]).default("in_progress") }),
    async execute(p: any, ctx: any) {
      mustOwner(ctx.projectId);
      const row = db.prepare(`SELECT role FROM owner_threads WHERE thread_id = ?`).get(ctx.threadId) as { role: string } | undefined;
      const item = createItem(ctx.projectId, { ...p, threadId: ctx.threadId, source: row?.role === "owner-slack" ? "slack" : "chat" });
      return `Item #${item.seq} created (${item.status}).`;
    },
  });

  tool({
    name: "project_conductor_owner_item_update",
    description: "Move an Owner item: planned, in_progress, waiting (with a reason), closed (with a one-line result).",
    presentation: { label: { pending: "Updating item", completed: "Updated item" } },
    parameters: z.object({
      item: itemRef,
      status: z.enum(["planned", "in_progress", "waiting", "closed"]).optional(),
      title: z.string().min(1).max(200).optional(),
      waitingReason: z.string().max(300).optional(),
      result: z.string().max(2000).optional(),
    }),
    async execute(p: any, ctx: any) {
      const item = findItem(ctx.projectId, p.item);
      if (!item) return `No item ${p.item}.`;
      patchItem(item.id, {
        ...(p.status ? { status: p.status } : {}),
        ...(p.title ? { title: p.title } : {}),
        ...(p.waitingReason !== undefined ? { waiting_reason: p.waitingReason } : p.status && p.status !== "waiting" ? { waiting_reason: null } : {}),
        ...(p.result ? { result: p.result } : {}),
        ...(item.thread_id ? {} : { thread_id: ctx.threadId }),
      });
      return `Item #${item.seq} updated.`;
    },
  });

  tool({
    name: "project_conductor_owner_ask",
    description:
      "Ask the user a decision, sign-in or approval. It shows as a Needs you card with one-tap replies (and in Slack); the answer comes back to this chat as a message. Give 2-4 short replies, your recommended default first. Keep working on everything that doesn't depend on it.",
    presentation: { label: { pending: "Asking you", completed: "Asked you" } },
    parameters: z.object({
      question: z.string().min(1).max(2000),
      options: z.array(z.string().min(1).max(120)).max(4).default([]),
      item: itemRef.optional(),
      title: z.string().max(200).optional(),
    }),
    async execute(p: any, ctx: any) {
      mustOwner(ctx.projectId);
      let item = p.item !== undefined ? findItem(ctx.projectId, p.item) : undefined;
      if (!item) item = createItem(ctx.projectId, { title: p.title ?? p.question.slice(0, 80), threadId: ctx.threadId, status: "planned" });
      patchItem(item.id, { status: "needs_you", question: p.question, options: JSON.stringify(p.options), thread_id: ctx.threadId, answer: null });
      await mirrorNeedsYouToSlack(ctx.projectId, item.id);
      return `Needs you #${item.seq} posted. The answer will arrive here as a message.`;
    },
  });

  tool({
    name: "project_conductor_owner_memory_append",
    description: "Add a durable note to the Owner's MEMORY.md.",
    presentation: { label: { pending: "Remembering", completed: "Remembered" } },
    parameters: z.object({ note: z.string().min(1).max(2000) }),
    async execute({ note }: any, ctx: any) {
      await refreshFromFiles(ctx.projectId);
      const o = mustOwner(ctx.projectId);
      const next = `${o.memory.trimEnd()}\n- ${note.trim()}`.trimStart() + "\n";
      if (next.length > MAX_MEMORY) return "Memory is full. Rewrite it shorter with project_conductor_owner_memory_write first.";
      await setMemory(ctx.projectId, next, "append");
      return "Saved to memory.";
    },
  });

  tool({
    name: "project_conductor_owner_memory_write",
    description: "Replace the Owner's whole MEMORY.md. The previous version is kept for Undo.",
    presentation: { label: { pending: "Rewriting memory", completed: "Rewrote memory" } },
    parameters: z.object({ content: z.string().max(MAX_MEMORY), reason: z.string().max(80).default("edit") }),
    async execute({ content, reason }: any, ctx: any) {
      await setMemory(ctx.projectId, content, reason);
      return "Memory updated.";
    },
  });

  tool({
    name: "project_conductor_owner_suggestions_set",
    description: "Replace the Owner's Suggestions (look-around): up to 5 concrete one-line next steps.",
    presentation: { label: { pending: "Saving suggestions", completed: "Saved suggestions" } },
    parameters: z.object({ suggestions: z.array(z.string().min(1).max(300)).max(5) }),
    async execute({ suggestions }: any, ctx: any) {
      setSuggestions(ctx.projectId, suggestions);
      return `Saved ${suggestions.length} suggestion(s).`;
    },
  });

  tool({
    name: "project_conductor_owner_routine",
    description:
      `Create one of the Owner's loops as a real Cloudroom Loop named "Owner · @handle · <name>". kind: pulse (the heartbeat), inbox (webhook-triggered pulse), look (look around), upkeep (memory), or routine with a preset (${ROUTINE_PRESETS.map((p) => p.id).join(", ")}) or a custom name + prompt + 5-field cron (local time) or webhook. placement auto = Cloud when the project has a GitHub remote and the job doesn't need this Mac.`,
    presentation: { label: { pending: "Creating loop", completed: "Created loop" } },
    parameters: z.object({
      kind: z.enum(["pulse", "inbox", "look", "upkeep", "routine"]).default("routine"),
      preset: z.string().optional(),
      name: z.string().max(120).optional(),
      prompt: z.string().max(8000).optional(),
      cron: z.string().max(80).optional(),
      webhook: z.boolean().default(false),
      placement: placement.default("auto"),
    }),
    async execute(p: any, ctx: any) {
      const r = await addRoutine(ctx.projectId, { ...p, threadId: ctx.threadId });
      return json({ ...r, note: r.webhookUrl ? "The webhook URL is secret. Don't put it in the charter." : undefined });
    },
  });

  tool({
    name: "project_conductor_owner_loops",
    description: "List the Owner's loops with next run and last report, or run/pause/resume/delete one.",
    presentation: { label: { pending: "Checking loops", completed: "Checked loops" }, suppress: true },
    parameters: z.object({ loopId: z.string().optional(), action: z.enum(["run", "pause", "resume", "delete"]).optional() }),
    async execute(p: any, ctx: any) {
      if (p.loopId && p.action) await loopAction(ctx.projectId, p.loopId, p.action);
      await refreshLoops(ctx.projectId, true);
      return json(loopsFor(ctx.projectId).map(loopDto));
    },
  });

  tool({
    name: "project_conductor_owner_slack_post",
    description: "Post to Slack as the Owner (channel ID C…, or a user ID for a DM). Optional threadTs to reply in a thread.",
    presentation: { label: { pending: "Posting to Slack", completed: "Posted to Slack" } },
    parameters: z.object({ channel: z.string().min(1), text: z.string().min(1).max(30_000), threadTs: z.string().optional() }),
    async execute(p: any, ctx: any) {
      const o = mustOwner(ctx.projectId);
      if (!slack.api) return "Slack isn't connected. Add the tokens in Project Conductor's settings.";
      const res = await slack.api.post({ channel: p.channel, text: toSlackText(p.text), threadTs: p.threadTs, username: `${o.emoji} ${o.name}` });
      return `Posted (ts ${res.ts}).`;
    },
  });

  const setSuggestions = (projectId: string, suggestions: string[]) => {
    mustOwner(projectId);
    db.prepare(`UPDATE owner_suggestions SET dismissed = 1 WHERE project_id = ? AND dismissed = 0`).run(projectId);
    const ins = db.prepare(`INSERT INTO owner_suggestions (id, project_id, text, created_at) VALUES (?, ?, ?, ?)`);
    for (const s of suggestions) ins.run(randomUUID(), projectId, s, now());
    publish(projectId);
  };

  // ---------- Slack ----------
  const slack: { api: SlackApi | null; connected: boolean; botUserId: string | null; botUser: string | null; error: string | null } = {
    api: null,
    connected: false,
    botUserId: null,
    botUser: null,
    error: null,
  };
  const seen = new Set<string>();

  const mirrorNeedsYouToSlack = async (projectId: string, itemId: string) => {
    const item = getItem(itemId);
    const o = getOwner(projectId);
    if (!item || !o || !slack.api) return;
    const opts = parseJson<string[]>(item.options, []);
    const text = `*Needs you* #${item.seq}: ${item.question}${opts.length ? `\n${opts.map((x, i) => `${i + 1}. ${x}`).join("\n")}` : ""}\n_Reply in this thread with a number or your own words._`;
    const fromSlack = item.thread_id
      ? (db.prepare(`SELECT s.* FROM owner_threads t JOIN owner_slack_threads s ON s.key = t.slack_key WHERE t.thread_id = ?`).get(item.thread_id) as any)
      : undefined;
    const channel = fromSlack?.channel ?? parseJson<string[]>(o.slack_channels, [])[0];
    if (!channel) return;
    try {
      const res = await slack.api.post({ channel, text, threadTs: fromSlack?.thread_ts, username: `${o.emoji} ${o.name}` });
      const ts = fromSlack?.thread_ts ?? res.ts;
      db.prepare(`INSERT OR REPLACE INTO owner_slack_threads (key, project_id, thread_id, item_id, channel, thread_ts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        `${channel}:${ts}`,
        projectId,
        fromSlack?.thread_id ?? item.thread_id,
        item.id,
        channel,
        ts,
        now(),
      );
    } catch (error) {
      room.log.warn(`Slack Needs you post failed: ${String(error)}`);
    }
  };

  const handleSlackEvent = async (event: SlackMessageEvent) => {
    if (!slack.api || event.bot_id || event.subtype || !event.user || !event.text) return;
    const dedupe = `${event.channel}:${event.ts}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    if (seen.size > 2000) seen.clear();
    const isDm = event.channel_type === "im";
    const rootTs = event.thread_ts ?? event.ts;
    const key = `${event.channel}:${rootTs}`;
    const link = db.prepare(`SELECT * FROM owner_slack_threads WHERE key = ?`).get(key) as any;
    if (event.type === "message" && !isDm) {
      if (!link || !event.thread_ts) return;
      if (slack.botUserId && event.text.includes(`<@${slack.botUserId}>`)) return; // app_mention handles it
    }
    const s = await deps.getSettings();
    const allowed = String(s.slackAllowedUsers ?? "").split(/[\s,]+/).filter(Boolean);
    if (!allowed.includes(event.user)) {
      await slack.api
        .ephemeral(event.channel, event.user, `You're not on the Owner's *Who can ask* list. To allow it, add your Slack ID \`${event.user}\` in Project Conductor's settings.`, event.thread_ts)
        .catch(() => undefined);
      return;
    }
    const owners = listOwners();
    const routed = routeSlackText(event.text, slack.botUserId, owners.map((o) => o.handle));
    let o = link ? getOwner(link.project_id) : undefined;
    if (routed.handle) o = ownerByHandle(routed.handle) ?? o;
    if (!o) o = owners.find((x) => parseJson<string[]>(x.slack_channels, []).includes(event.channel));
    if (!o && s.slackDefaultOwner) o = ownerByHandle(String(s.slackDefaultOwner));
    if (!o) o = owners[0];
    if (!o) {
      await slack.api.post({ channel: event.channel, threadTs: rootTs, text: "No project Owners yet. Create one on the Owners page in Cloudroom." });
      return;
    }
    await slack.api.react(event.channel, event.ts, "eyes");
    const text = routed.text || event.text;
    // A reply in a Needs you thread answers it.
    if (link?.item_id) {
      const item = getItem(link.item_id);
      if (item?.status === "needs_you") {
        const opts = parseJson<string[]>(item.options, []);
        const n = Number(text.trim());
        await answerItem(item.id, Number.isInteger(n) && n >= 1 && n <= opts.length ? opts[n - 1] : text);
        return;
      }
    }
    const prompt = `[Slack — <@${event.user}> in ${isDm ? "a DM" : `channel ${event.channel}`}, thread ${rootTs}] ${text}`;
    if (link?.thread_id && link.project_id === o.project_id) {
      // Follow-up in a known Slack thread: this turn's reply posts back there.
      db.prepare(`UPDATE owner_threads SET slack_key = ? WHERE thread_id = ?`).run(key, link.thread_id);
      await sendText(link.thread_id, prompt).catch(() => undefined);
      return;
    }
    // New Slack conversation: it goes to the Owner's Home chat, and replies post back to this thread.
    const homeId = await askHome(o, prompt);
    db.prepare(`UPDATE owner_threads SET slack_key = ? WHERE thread_id = ?`).run(key, homeId);
    db.prepare(`INSERT OR REPLACE INTO owner_slack_threads (key, project_id, thread_id, item_id, channel, thread_ts, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)`).run(
      key,
      o.project_id,
      homeId,
      event.channel,
      rootTs,
      now(),
    );
  };

  let slackRestart: AbortController | null = null;
  deps.onSettingsChange((next, prev) => {
    if (next.slackBotToken !== prev.slackBotToken || next.slackAppToken !== prev.slackAppToken) slackRestart?.abort();
  });
  room.background.service("owner-slack", {
    async start(signal) {
      while (!signal.aborted) {
        const s = await deps.getSettings();
        slackRestart = new AbortController();
        const inner = AbortSignal.any([signal, slackRestart.signal]);
        slack.api = null;
        slack.connected = false;
        slack.error = null;
        if (s.slackBotToken && s.slackAppToken) {
          try {
            const api = new SlackApi(String(s.slackBotToken));
            const auth = await api.authTest();
            slack.api = api;
            slack.botUserId = auth.user_id;
            slack.botUser = `@${auth.user} in ${auth.team}`;
            slack.connected = true;
            publish();
            await runSocketMode({ appToken: String(s.slackAppToken), signal: inner, onEvent: handleSlackEvent, log: (m) => room.log.info(m) });
          } catch (error) {
            slack.error = String(error);
            room.log.warn(`Slack: ${slack.error}`);
          }
        }
        slack.connected = false;
        publish();
        await new Promise<void>((resolve) => {
          if (inner.aborted) return resolve();
          const timer = setTimeout(resolve, slack.error ? 60_000 : 2_147_000_000);
          inner.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
        });
      }
    },
  });

  // ---------- thread events ----------
  const lastSync = new Map<string, number>();
  room.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const row = db.prepare(`SELECT * FROM owner_threads WHERE thread_id = ?`).get(thread.id) as { project_id: string; slack_key: string | null } | undefined;
    // A Slack conversation's reply goes back to its Slack thread, as the Owner.
    if (row?.slack_key && slack.api && lastAssistantText) {
      const link = db.prepare(`SELECT * FROM owner_slack_threads WHERE key = ?`).get(row.slack_key) as any;
      const o = getOwner(row.project_id);
      if (link && o) {
        await slack.api.post({ channel: link.channel, threadTs: link.thread_ts, text: toSlackText(lastAssistantText), username: `${o.emoji} ${o.name}` }).catch((e) => room.log.warn(`Slack reply failed: ${String(e)}`));
      }
      // One Slack conversation per turn: the next Home chat message may come from elsewhere.
      db.prepare(`UPDATE owner_threads SET slack_key = NULL WHERE thread_id = ?`).run(thread.id);
    }
    // Any finished turn in an owned project: pick up new loop reports (Cloud needs-you included), at most once a minute.
    const projectId = (thread as any).projectId as string | undefined;
    if (projectId && getOwner(projectId) && now() - (lastSync.get(projectId) ?? 0) > 60_000) {
      lastSync.set(projectId, now());
      db.prepare(`UPDATE owners SET last_activity_at = ? WHERE project_id = ?`).run(now(), projectId);
      await refreshFromFiles(projectId).catch(() => undefined);
      await refreshLoops(projectId).catch(() => undefined);
      publish(projectId);
    }
  });
  room.events.on("thread.deleted", ({ thread }) => {
    db.prepare(`DELETE FROM owner_threads WHERE thread_id = ?`).run(thread.id);
    db.prepare(`UPDATE owners SET home_thread_id = NULL WHERE home_thread_id = ?`).run(thread.id);
  });

  // ---------- RPC handlers ----------
  const projectName = async (projectId: string) => {
    try {
      return String((await deps.projectSource(projectId)).project?.name ?? projectId);
    } catch {
      return projectId;
    }
  };
  const summary = async (o: OwnerRow) => ({
    projectId: o.project_id,
    projectName: await projectName(o.project_id),
    handle: o.handle,
    name: o.name,
    emoji: o.emoji,
    homeThreadId: o.home_thread_id,
    ...counts(o.project_id),
  });

  const rpcHandlers = {
    owner_list: async () => {
      const s = await deps.getSettings();
      return {
        owners: await Promise.all(listOwners().map(summary)),
        slack: { configured: !!(s.slackBotToken && s.slackAppToken), connected: slack.connected, botUser: slack.botUser, error: slack.error },
      };
    },
    owner_state: async ({ projectId, refreshLoops: force }: { projectId: string; refreshLoops: boolean }) => {
      const presets = ROUTINE_PRESETS.map((p) => ({ id: p.id, name: p.name, emoji: p.emoji, description: p.description, cloudOk: p.cloudOk }));
      if (!getOwner(projectId)) return { owner: null, presets };
      await refreshFromFiles(projectId).catch(() => undefined);
      await refreshLoops(projectId, force).catch(() => undefined);
      const o = getOwner(projectId)!;
      let gh = false;
      try {
        gh = hasGithub((await deps.projectSource(projectId)).project);
      } catch {
        /* no project source */
      }
      return {
        owner: {
          ...(await summary(o)),
          purpose: o.purpose,
          memory: o.memory,
          memoryVersions: (db.prepare(`SELECT COUNT(*) AS n FROM owner_memory_history WHERE project_id = ?`).get(projectId) as { n: number }).n,
          slackChannels: parseJson<string[]>(o.slack_channels, []),
          charter: parseJson(o.charter_json, parseCharter(null)),
          items: itemsFor(projectId).map(itemDto),
          suggestions: (db.prepare(`SELECT * FROM owner_suggestions WHERE project_id = ? AND dismissed = 0 ORDER BY created_at`).all(projectId) as any[]).map((s) => ({ id: s.id, text: s.text, createdAt: s.created_at })),
          loops: loopsFor(projectId).map(loopDto),
          hasGithub: gh,
          notice: o.notice ?? null,
        },
        presets,
      };
    },
    owner_create: (input: any) => createOwner(input),
    owner_update: async ({ projectId, ...p }: any) => {
      await updateOwner(projectId, p);
      return { ok: true as const };
    },
    owner_ask: async ({ projectId, text }: any) => ({ threadId: await askHome(mustOwner(projectId), text) }),
    owner_answer: async ({ itemId, answer }: any) => {
      await answerItem(itemId, answer);
      return { ok: true as const };
    },
    owner_item_set: ({ itemId, status }: any) => {
      patchItem(itemId, { status });
      return { ok: true as const };
    },
    owner_memory_set: async ({ projectId, content }: any) => {
      await setMemory(projectId, content, "edited by you");
      return { ok: true as const };
    },
    owner_memory_undo: async ({ projectId }: any) => {
      const last = db.prepare(`SELECT * FROM owner_memory_history WHERE project_id = ? ORDER BY id DESC LIMIT 1`).get(projectId) as { id: number; content: string } | undefined;
      if (!last) return { restored: false };
      db.prepare(`UPDATE owners SET memory = ? WHERE project_id = ?`).run(last.content, projectId);
      db.prepare(`DELETE FROM owner_memory_history WHERE id = ?`).run(last.id);
      await writeFile(projectId, MEMORY_MD, last.content);
      publish(projectId);
      return { restored: true };
    },
    owner_suggestion: async ({ id, action }: any) => {
      const s = db.prepare(`SELECT * FROM owner_suggestions WHERE id = ?`).get(id) as any;
      if (!s) throw new Error("No such suggestion");
      db.prepare(`UPDATE owner_suggestions SET dismissed = 1 WHERE id = ?`).run(id);
      if (action === "do") await askHome(mustOwner(s.project_id), `Go ahead with your suggestion: ${s.text}`);
      publish(s.project_id);
      return { ok: true as const };
    },
    owner_routine_add: async ({ projectId, ...a }: any) => addRoutine(projectId, a),
    owner_notice_dismiss: async ({ projectId }: any) => {
      db.prepare(`UPDATE owners SET notice = NULL WHERE project_id = ?`).run(projectId);
      publish(projectId);
      return { ok: true as const };
    },
    owner_loop_action: async ({ projectId, loopId, action }: any) => {
      await loopAction(projectId, loopId, action);
      return { ok: true as const };
    },
  };

  // ---------- migration from the retired Bots plugin ----------
  // Bots kept everything in its own SQLite file (<dataDir>/plugins/bots/data.db). We read it with the
  // system sqlite3, read-only, so this works even after Bots is uninstalled, as long as the file is kept.
  const BOT_STATUS: Record<string, ItemStatus> = { needs_you: "needs_you", waiting: "waiting", in_progress: "in_progress", planned: "planned", closed: "closed", done: "closed" };
  const defaultBotsDb = () => {
    const own = String((db as any).name ?? "");
    return own ? join(dirname(dirname(own)), "bots", "data.db") : null;
  };
  const sqliteJson = async (file: string, sql: string) => {
    const { stdout } = await execFileP("sqlite3", ["-readonly", "-json", file, sql], { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    return stdout.trim() ? (JSON.parse(stdout) as any[]) : [];
  };
  const importBots = async (a: { dbPath?: string; dryRun?: boolean }) => {
    const file = a.dbPath || defaultBotsDb();
    if (!file) throw new Error("Pass --db <path to the Bots plugin's data.db>.");
    const bots = await sqliteJson(file, `SELECT id, handle, name, emoji, purpose, project_id, memory, home_thread_id, slack_channels FROM bots ORDER BY created_at`);
    const items = await sqliteJson(file, `SELECT bot_id, seq, title, description, status, question, options, waiting_reason, result, thread_id, closed_at FROM items ORDER BY bot_id, seq`);
    const suggestions = await sqliteJson(file, `SELECT bot_id, text FROM suggestions WHERE dismissed = 0 ORDER BY created_at`);
    const automations = await sqliteJson(file, `SELECT bot_id, name, trigger, schedule, enabled FROM automations ORDER BY created_at`);
    const byProject = new Map<string, any[]>();
    for (const b of bots) byProject.set(b.project_id, [...(byProject.get(b.project_id) ?? []), b]);
    const report: any[] = [];
    for (const [projectId, group] of byProject) {
      const first = group[0];
      const memory = group
        .filter((b) => String(b.memory ?? "").trim())
        .map((b) => (group.length > 1 ? `## From ${b.emoji} ${b.name} (@${b.handle})\n\n${String(b.memory).trim()}` : String(b.memory).trim()))
        .join("\n\n");
      const its = items
        .filter((i) => group.some((b) => b.id === i.bot_id))
        // Keep everything open and the 20 most recent closed items per bot.
        .filter((i, _, all) => i.status !== "closed" || all.filter((j) => j.bot_id === i.bot_id && j.status === "closed" && (j.closed_at ?? 0) > (i.closed_at ?? 0)).length < 20);
      const sugg = suggestions.filter((x) => group.some((b) => b.id === x.bot_id)).map((x) => String(x.text));
      const autos = automations.filter((x) => group.some((b) => b.id === x.bot_id));
      const entry: any = {
        projectId,
        bots: group.map((b) => ({ handle: b.handle, name: `${b.emoji} ${b.name}`, homeThreadId: b.home_thread_id })),
        owner: getOwner(projectId) ? "existing" : `${first.emoji} ${first.name} (@${first.handle})`,
        memoryChars: memory.length,
        items: its.length,
        suggestions: sugg.length,
        automationsNotMigrated: autos.map((x) => `${x.name} (${x.trigger}${x.schedule ? ` ${x.schedule}` : ""}${x.enabled ? "" : ", off"})`),
      };
      report.push(entry);
      if (a.dryRun) continue;
      // An Owner needs a workspace folder for its files. Skip a project without one and say so,
      // instead of failing the whole import.
      try {
        await deps.projectSource(projectId);
      } catch (error) {
        entry.skipped = `No Owner created: ${String((error as Error)?.message ?? error)}. Nothing was imported for this project.`;
        continue;
      }
      let o = getOwner(projectId);
      const label = group.map((b) => `${b.emoji} ${b.name}`).join(" and ");
      if (!o) {
        await createOwner({
          projectId,
          name: first.name,
          handle: first.handle,
          emoji: first.emoji,
          purpose: group.map((b) => String(b.purpose ?? "").trim()).filter(Boolean).join("\n\n"),
          lookAround: false,
          memoryUpkeep: false,
          memory: memory ? memory + "\n" : "",
          intro: `You are ${first.name} (@${first.handle}), this project's Owner, carried over from the Bots plugin (${label}). Your memory and items were imported. Greet the user in one line, list what needs them, and offer to set up your charter and pulse with the project-owner skill. Don't start work yet.`,
        });
        o = getOwner(projectId)!;
      } else if (memory) {
        await setMemory(projectId, `${o.memory.trimEnd()}\n\n${memory}\n`.trimStart(), "import from Bots");
      }
      for (const i of its) {
        const status = BOT_STATUS[String(i.status)] ?? "planned";
        const item = createItem(projectId, { title: String(i.title), description: String(i.description ?? ""), status: status === "needs_you" ? "planned" : status, threadId: i.thread_id ?? null, source: "bots-import" });
        patchItem(item.id, {
          ...(status === "needs_you" ? { status: "needs_you", question: i.question ?? i.title, options: String(i.options ?? "[]") } : {}),
          ...(i.waiting_reason ? { waiting_reason: i.waiting_reason } : {}),
          ...(i.result ? { result: i.result } : {}),
        });
      }
      if (sugg.length) setSuggestions(projectId, sugg.slice(0, 5));
      const channels = [...new Set(group.flatMap((b) => parseJson<string[]>(b.slack_channels, [])))];
      if (channels.length) await updateOwner(projectId, { slackChannels: channels });
      entry.homeThreadId = getOwner(projectId)?.home_thread_id ?? null;
      changed(projectId);
    }
    return { db: file, projects: report };
  };

  // ---------- CLI (`room-cli project-conductor owner …`) ----------
  const projectOpt = { type: "string" as const, description: "Project id (defaults to the current thread's project)" };
  const pid = (input: any, ctx: any) => {
    const id = input.options.project ?? ctx?.projectId;
    if (!id) throw new Error("Pass --project <id>.");
    return String(id);
  };
  const joinPos = (v: unknown) => ([] as string[]).concat(v as any).join(" ");
  const cli = {
    "owner status": cliCommand({
      summary: "Show the project's Owner: Needs you, items, loops",
      options: { project: projectOpt, json: { type: "boolean", description: "Emit JSON" } },
      async run(input: any, ctx: any) {
        const projectId = pid(input, ctx);
        const st: any = await rpcHandlers.owner_state({ projectId, refreshLoops: true });
        if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(st.owner, null, 2) };
        if (!st.owner) return { exitCode: 0, stdout: "No Owner in this project. Create one: room-cli project-conductor owner create --name <name>" };
        const o = st.owner;
        const lines = [
          `${o.emoji} ${o.name} (@${o.handle}) — ${o.charter.status}, on track: ${o.charter.onTrack}${o.charter.deadlineAt ? `, deadline ${new Date(o.charter.deadlineAt).toISOString()}` : ""}`,
          ...o.items.filter((i: any) => i.status !== "closed").map((i: any) => `#${i.seq} [${i.status}] ${i.title}${i.question ? `\n    ? ${i.question}${i.options.length ? ` (${i.options.join(" / ")})` : ""}` : ""}`),
          ...o.loops.map((l: any) => `loop ${l.loopId.slice(0, 8)} ${l.name} (${l.cloud ? "Cloud" : "Local"}) next ${l.nextRunAt ? new Date(l.nextRunAt).toISOString() : "?"} last ${l.lastOutcome ?? "-"}`),
        ];
        return { exitCode: 0, stdout: lines.join("\n") };
      },
    }),
    "owner create": cliCommand({
      summary: "Create the project's Owner",
      options: {
        project: projectOpt,
        name: { type: "string", description: "Owner name", required: true },
        emoji: { type: "string", description: "Emoji", default: "🧭" },
        purpose: { type: "string", description: "What it owns", default: "" },
        handle: { type: "string", description: "Handle (default: from the name)" },
        "no-loops": { type: "boolean", description: "Skip the look-around and memory-upkeep loops" },
      },
      async run(input: any, ctx: any) {
        const o = input.options;
        const r = await createOwner({ projectId: pid(input, ctx), name: o.name, emoji: o.emoji, purpose: o.purpose, handle: o.handle, lookAround: !o["no-loops"], memoryUpkeep: !o["no-loops"] });
        return { exitCode: r.errors.length ? 1 : 0, stdout: JSON.stringify(r, null, 2) };
      },
    }),
    "owner ask": cliCommand({
      summary: "Send a message to the Owner's Home chat",
      options: { project: projectOpt },
      positionals: [{ name: "text", description: "Message", required: true, variadic: true }],
      async run(input: any, ctx: any) {
        const threadId = await askHome(mustOwner(pid(input, ctx)), joinPos(input.positionals.text));
        return { exitCode: 0, stdout: `Sent (thread ${threadId}).` };
      },
    }),
    "owner needs-you": cliCommand({
      summary: "Post a Needs you question (from a script or loop run)",
      options: { project: projectOpt, option: { type: "string", description: "A suggested reply (repeat, 2-4)", repeatable: true }, thread: { type: "string", description: "Chat the answer should go to" } },
      positionals: [{ name: "question", description: "Question", required: true, variadic: true }],
      async run(input: any, ctx: any) {
        const projectId = pid(input, ctx);
        mustOwner(projectId);
        const question = joinPos(input.positionals.question);
        const item = createItem(projectId, { title: question.slice(0, 80), status: "planned", threadId: input.options.thread ?? ctx?.threadId ?? null, source: "cli" });
        patchItem(item.id, { status: "needs_you", question, options: JSON.stringify((input.options.option ?? []).slice(0, 4)) });
        await mirrorNeedsYouToSlack(projectId, item.id);
        return { exitCode: 0, stdout: `Needs you #${item.seq} posted.` };
      },
    }),
    "owner answer": cliCommand({
      summary: "Answer a Needs you item",
      options: { project: projectOpt },
      positionals: [
        { name: "item", description: "Item number", required: true },
        { name: "answer", description: "Answer", required: true, variadic: true },
      ],
      async run(input: any, ctx: any) {
        const item = findItem(pid(input, ctx), String(input.positionals.item));
        if (!item) return { exitCode: 1, stdout: "", stderr: "No such item" };
        await answerItem(item.id, joinPos(input.positionals.answer));
        return { exitCode: 0, stdout: `Answered #${item.seq}.` };
      },
    }),
    "owner item": cliCommand({
      summary: "Add or move an Owner item: owner item <title> | owner item <#> --status closed",
      options: { project: projectOpt, status: { type: "enum", values: ["planned", "in_progress", "waiting", "closed"], description: "New status" }, reason: { type: "string", description: "Waiting reason or result" } },
      positionals: [{ name: "ref", description: "Item number, or a new item's title", required: true, variadic: true }],
      async run(input: any, ctx: any) {
        const projectId = pid(input, ctx);
        mustOwner(projectId);
        const ref = joinPos(input.positionals.ref);
        const existing = /^\d+$/.test(ref) ? findItem(projectId, ref) : undefined;
        if (existing) {
          const st = input.options.status;
          patchItem(existing.id, { ...(st ? { status: st } : {}), ...(input.options.reason ? (st === "waiting" ? { waiting_reason: input.options.reason } : { result: input.options.reason }) : {}) });
          return { exitCode: 0, stdout: `Item #${existing.seq} updated.` };
        }
        const item = createItem(projectId, { title: ref, status: input.options.status === "planned" ? "planned" : "in_progress", source: "cli" });
        return { exitCode: 0, stdout: `Item #${item.seq} created.` };
      },
    }),
    "owner memory": cliCommand({
      summary: "Print the Owner's memory, or append a note with --add",
      options: { project: projectOpt, add: { type: "string", description: "Note to append" } },
      async run(input: any, ctx: any) {
        const projectId = pid(input, ctx);
        await refreshFromFiles(projectId);
        const o = mustOwner(projectId);
        if (input.options.add) {
          await setMemory(projectId, `${o.memory.trimEnd()}\n- ${String(input.options.add).trim()}`.trimStart() + "\n", "append");
          return { exitCode: 0, stdout: "Saved." };
        }
        return { exitCode: 0, stdout: o.memory || "(empty)" };
      },
    }),
    "owner suggest": cliCommand({
      summary: "Replace the Owner's Suggestions",
      options: { project: projectOpt },
      positionals: [{ name: "suggestion", description: "One quoted suggestion each", required: true, variadic: true }],
      async run(input: any, ctx: any) {
        const list = ([] as string[]).concat(input.positionals.suggestion as any).slice(0, 5);
        setSuggestions(pid(input, ctx), list);
        return { exitCode: 0, stdout: `Saved ${list.length} suggestion(s).` };
      },
    }),
    "owner routine": cliCommand({
      summary: "Create an Owner loop: --kind pulse|inbox|look|upkeep, or --preset standup|…, or --name/--prompt/--cron",
      options: {
        project: projectOpt,
        kind: { type: "enum", values: ["pulse", "inbox", "look", "upkeep", "routine"], description: "Loop kind", default: "routine" },
        preset: { type: "string", description: `Preset: ${ROUTINE_PRESETS.map((p) => p.id).join(", ")}` },
        name: { type: "string", description: "Custom routine name" },
        prompt: { type: "string", description: "Custom routine prompt" },
        cron: { type: "string", description: "5-field cron, local time" },
        webhook: { type: "boolean", description: "Run on a webhook instead of a schedule" },
        placement: { type: "enum", values: ["auto", "cloud", "local"], description: "Where it runs", default: "auto" },
      },
      async run(input: any, ctx: any) {
        const r = await addRoutine(pid(input, ctx), { ...input.options, threadId: ctx?.threadId });
        return { exitCode: 0, stdout: JSON.stringify(r, null, 2) };
      },
    }),
    "owner import-bots": cliCommand({
      summary: "Move the retired Bots plugin's memory, items and suggestions into each project's Owner (reads its data.db read-only)",
      options: { db: { type: "string", description: "Path to the Bots data.db (default: next to this plugin's data)" }, "dry-run": { type: "boolean", description: "Only show what would move" } },
      async run(input: any) {
        const r = await importBots({ dbPath: input.options.db, dryRun: !!input.options["dry-run"] });
        return { exitCode: 0, stdout: JSON.stringify(r, null, 2) };
      },
    }),
    "owner loops": cliCommand({
      summary: "List the Owner's loops (next run, last report)",
      options: { project: projectOpt },
      async run(input: any, ctx: any) {
        const projectId = pid(input, ctx);
        await refreshLoops(projectId, true);
        return { exitCode: 0, stdout: JSON.stringify(loopsFor(projectId).map(loopDto), null, 2) };
      },
    }),
  };

  // Reconcile after a reload.
  room.background.service("owner-reconcile", {
    async start(signal) {
      for (const o of listOwners()) {
        if (signal.aborted) return;
        await refreshFromFiles(o.project_id).catch(() => undefined);
      }
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  });

  return {
    configureFragment,
    rpcHandlers,
    cli,
    importBots,
  };
}
