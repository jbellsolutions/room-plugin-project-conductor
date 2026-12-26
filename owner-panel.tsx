// Project Owner UI: one persistent owner per project. Needs you first, then work, suggestions, loops, memory.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useBbContext, useBbNavigate, useRealtime, useRpc, useSdk } from "@cloudroom-dev/plugin-sdk/app";
import type { rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

interface Item {
  id: string;
  seq: number;
  title: string;
  description: string;
  status: "needs_you" | "waiting" | "in_progress" | "planned" | "closed";
  question: string | null;
  options: string[];
  waitingReason: string | null;
  answer: string | null;
  result: string | null;
  threadId: string | null;
  source: string;
  updatedAt: number;
}
interface Loop {
  loopId: string;
  kind: string;
  name: string;
  preset: string | null;
  cloud: boolean;
  cron: string | null;
  webhookUrl: string | null;
  enabled: boolean | null;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastOutcome: string | null;
  lastReason: string | null;
  lastThreadId: string | null;
  error: string | null;
  placementNote: string | null;
}
interface Owner {
  projectId: string;
  projectName: string;
  handle: string;
  name: string;
  emoji: string;
  needsYou: number;
  inProgress: number;
  homeThreadId: string | null;
  purpose: string;
  memory: string;
  memoryVersions: number;
  slackChannels: string[];
  charter: {
    present: boolean;
    status: string;
    deadlineAt: number | null;
    lastPulseAt: number | null;
    workInFlight: number;
    onTrack: "on_track" | "at_risk" | "behind" | "unknown";
    onTrackReason: string | null;
    outcome: string | null;
    nextAction: string | null;
  };
  items: Item[];
  suggestions: { id: string; text: string; createdAt: number }[];
  loops: Loop[];
  hasGithub: boolean;
  notice: string | null;
}
interface Preset {
  id: string;
  name: string;
  emoji: string;
  description: string;
  cloudOk: boolean;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useOwnerList() {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<{ owners: any[]; slack: any } | null>(null);
  const refresh = useCallback(() => {
    rpc.call("owner_list", null).then((r) => setData(r as any), () => {});
  }, [rpc]);
  useEffect(refresh, [refresh]);
  useRealtime("owner-changed", refresh);
  return data;
}

/** Sidebar badge next to "Owners": total Needs you across projects. */
export function OwnersSidebarLabel() {
  const data = useOwnerList();
  const n = data?.owners.reduce((sum, o) => sum + o.needsYou, 0) ?? 0;
  if (!n) return null;
  return (
    <span className="ml-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold leading-4 text-white" title={`${n} need${n === 1 ? "s" : ""} you`}>
      {n}
    </span>
  );
}

function useOwner(projectId: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<{ owner: Owner | null; presets: Preset[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    (refreshLoops = false) => {
      if (!projectId) return setState(null);
      rpc.call("owner_state", { projectId, refreshLoops }).then(
        (r) => {
          setState(r as any);
          setError(null);
        },
        (e) => setError(errText(e)),
      );
    },
    [rpc, projectId],
  );
  useEffect(() => load(true), [load]);
  useRealtime("owner-changed", () => load(false));
  // Keep "next run" fresh and pick up Cloud run reports while the panel is open.
  useEffect(() => {
    const t = setInterval(() => load(true), 90_000);
    return () => clearInterval(t);
  }, [load]);
  return { rpc, state, error, setError, load };
}

// ---------- small pieces ----------

function rel(ts: number | null, now = Date.now()) {
  if (!ts) return "—";
  const d = ts - now;
  const a = Math.abs(d);
  const m = Math.round(a / 60_000);
  const txt = m < 1 ? "now" : m < 60 ? `${m}m` : m < 60 * 36 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  if (txt === "now") return txt;
  return d > 0 ? `in ${txt}` : `${txt} ago`;
}

function countdown(deadline: number | null) {
  if (!deadline) return null;
  const d = deadline - Date.now();
  const a = Math.abs(d);
  const days = Math.floor(a / 86_400_000);
  const hours = Math.floor((a % 86_400_000) / 3_600_000);
  const s = days ? `${days}d ${hours}h` : `${hours}h ${Math.floor((a % 3_600_000) / 60_000)}m`;
  return d >= 0 ? { text: `${s} left`, late: false, soon: d < 86_400_000 } : { text: `${s} overdue`, late: true, soon: true };
}

const TRACK: Record<Owner["charter"]["onTrack"], { label: string; tone: string }> = {
  on_track: { label: "On track", tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  at_risk: { label: "At risk", tone: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  behind: { label: "Behind", tone: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300" },
  unknown: { label: "No charter yet", tone: "border-border bg-muted text-muted-foreground" },
};

function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", tone)}>{children}</span>;
}

function Section({ title, count, children, right }: { title: string; count?: number; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
          {count ? <span className="ml-1.5 text-foreground">{count}</span> : null}
        </h3>
        {right}
      </div>
      {children}
    </section>
  );
}

const card = "rounded-lg border border-border bg-card p-3";
const input = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring";

// ---------- create ----------

function CreateOwner({ projectId, rpc, onDone }: { projectId: string; rpc: Rpc; onDone: (thread: string | null) => void }) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("🧭");
  const [purpose, setPurpose] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const r = (await rpc.call("owner_create", { projectId, name: name.trim(), emoji: emoji.trim() || "🧭", purpose: purpose.trim(), lookAround: true, memoryUpkeep: true })) as any;
      if (r.errors?.length) setErr(r.errors.join("\n"));
      onDone(r.homeThreadId);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className={cn(card, "space-y-3 p-5")}>
      <div>
        <h2 className="text-lg font-semibold">Give this project an Owner</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          One persistent teammate that holds the goal, keeps memory, asks you only when it must, and runs its routines as Cloudroom Loops. Reach it here, in its Home chat, or by @handle in Slack.
        </p>
      </div>
      <div className="flex gap-2">
        <input className={cn(input, "w-14 text-center text-lg")} value={emoji} onChange={(e) => setEmoji(e.target.value)} aria-label="Emoji" />
        <input className={input} placeholder="Name, e.g. Scout" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <textarea
        className="min-h-20 w-full rounded-md border border-input bg-background p-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
        placeholder="What should it own? e.g. Ship the checkout redesign by Jan 15 without breaking Safari."
        value={purpose}
        onChange={(e) => setPurpose(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        Creates <code>.cloudroom/owner/</code> (identity, memory, charter, git-tracked), a Home chat in the Owners section, and two Local loops: look around and nightly memory upkeep.
      </p>
      {err ? <p className="whitespace-pre-wrap text-xs text-red-600">{err}</p> : null}
      <Button type="submit" disabled={busy || !name.trim()}>
        {busy ? "Creating…" : "Create Owner"}
      </Button>
    </form>
  );
}

// ---------- needs you ----------

function NeedsYouCard({ item, rpc, onOpen, onError }: { item: Item; rpc: Rpc; onOpen: (t: string) => void; onError: (e: unknown) => void }) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(text);
    try {
      await rpc.call("owner_answer", { itemId: item.id, answer: text.trim() });
      setReply("");
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={cn(card, "border-amber-500/50 bg-amber-500/5")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] text-muted-foreground">
            #{item.seq} · {item.title}
          </div>
          <p className="mt-1 text-sm font-medium">{item.question ?? item.title}</p>
        </div>
        {item.threadId ? (
          <button className="shrink-0 text-xs text-muted-foreground hover:text-foreground" onClick={() => onOpen(item.threadId!)}>
            Open chat
          </button>
        ) : null}
      </div>
      {item.options.length ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {item.options.map((o) => (
            <Button key={o} size="sm" variant="outline" disabled={!!busy} onClick={() => answer(o)}>
              {busy === o ? "Sending…" : o}
            </Button>
          ))}
        </div>
      ) : null}
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void answer(reply);
        }}
      >
        <input className={cn(input, "h-8 text-xs")} placeholder={item.options.length ? "Or type a reply…" : "Reply…"} value={reply} onChange={(e) => setReply(e.target.value)} />
        <Button size="sm" type="submit" disabled={!reply.trim() || !!busy}>
          <Icon name="Send" className="size-3.5" />
        </Button>
      </form>
    </div>
  );
}

// ---------- items ----------

const STATUS_LABEL: Record<Item["status"], string> = {
  needs_you: "Needs you",
  waiting: "Waiting",
  in_progress: "In progress",
  planned: "Planned",
  closed: "Closed",
};

function Items({ items, rpc, onOpen, onError }: { items: Item[]; rpc: Rpc; onOpen: (t: string) => void; onError: (e: unknown) => void }) {
  const [showClosed, setShowClosed] = useState(false);
  const open = items.filter((i) => i.status !== "needs_you" && i.status !== "closed");
  const closed = items.filter((i) => i.status === "closed");
  const order = ["in_progress", "waiting", "planned"];
  open.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.updatedAt - a.updatedAt);
  const row = (i: Item) => (
    <li key={i.id} className="flex items-center gap-2 py-1.5">
      <span className={cn("size-2 shrink-0 rounded-full", i.status === "in_progress" ? "bg-sky-500" : i.status === "waiting" ? "bg-violet-500" : i.status === "closed" ? "bg-emerald-500" : "bg-muted-foreground/40")} />
      <button className="min-w-0 flex-1 truncate text-left text-sm hover:underline disabled:no-underline" disabled={!i.threadId} onClick={() => i.threadId && onOpen(i.threadId)} title={i.description || i.title}>
        <span className="text-muted-foreground">#{i.seq}</span> {i.title}
        {i.status === "waiting" && i.waitingReason ? <span className="text-muted-foreground"> · {i.waitingReason}</span> : null}
        {i.status === "closed" && i.result ? <span className="text-muted-foreground"> · {i.result}</span> : null}
      </button>
      <select
        className="h-7 rounded-md border border-input bg-background px-1 text-[11px]"
        value={i.status}
        onChange={(e) => rpc.call("owner_item_set", { itemId: i.id, status: e.target.value as Item["status"] }).catch(onError)}
      >
        {(Object.keys(STATUS_LABEL) as Item["status"][]).map((s) => (
          <option key={s} value={s}>
            {STATUS_LABEL[s]}
          </option>
        ))}
      </select>
    </li>
  );
  return (
    <Section title="Work" count={open.length} right={closed.length ? <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setShowClosed(!showClosed)}>{showClosed ? "Hide" : "Show"} {closed.length} closed</button> : null}>
      {open.length || showClosed ? (
        <ul className={cn(card, "divide-y divide-border py-1")}>
          {open.map(row)}
          {showClosed ? closed.slice(0, 30).map(row) : null}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing in flight.</p>
      )}
    </Section>
  );
}

// ---------- loops ----------

function outcomeTone(o: string | null) {
  if (!o) return "border-border bg-muted text-muted-foreground";
  if (/needs/.test(o)) return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  if (/fail|error/.test(o)) return "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300";
  return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
}

function Loops({ owner, presets, rpc, onOpen, onError, reload }: { owner: Owner; presets: Preset[]; rpc: Rpc; onOpen: (t: string) => void; onError: (e: unknown) => void; reload: () => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const act = (loopId: string, action: "run" | "pause" | "resume" | "delete") =>
    rpc
      .call("owner_loop_action", { projectId: owner.projectId, loopId, action })
      .then(reload)
      .catch(onError);
  const add = async (args: { kind?: "pulse" | "inbox" | "routine"; preset?: string }) => {
    const key = args.preset ?? args.kind ?? "";
    setAdding(key);
    try {
      const r = (await rpc.call("owner_routine_add", { projectId: owner.projectId, kind: args.kind ?? "routine", preset: args.preset, webhook: false, placement: "auto" })) as any;
      if (!r.loopId) onError(r.output || "room-cli loop create failed");
      reload();
    } catch (e) {
      onError(e);
    } finally {
      setAdding(null);
    }
  };
  const have = new Set(owner.loops.map((l) => l.preset ?? l.kind));
  const missingCore = [
    { kind: "pulse" as const, label: "Pulse", hint: "drives the charter every 2h (Local, gated)" },
    { kind: "inbox" as const, label: "Webhook inbox", hint: "CI, deploys, forms → the owner" },
  ].filter((c) => !have.has(c.kind));
  return (
    <Section title="Loops" count={owner.loops.length}>
      {owner.loops.length ? (
        <ul className="space-y-2">
          {owner.loops.map((l) => (
            <li key={l.loopId} className={card}>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{l.name.replace(/^Owner · @[^·]+· /, "")}</span>
                <Pill tone="border-border bg-muted text-muted-foreground">
                  <Icon name={l.cloud ? "Cloud" : "Laptop"} className="size-3" />
                  {l.cloud ? "Cloud" : "Local"}
                </Pill>
                {l.enabled === false ? <Pill tone="border-border bg-muted text-muted-foreground">Paused</Pill> : null}
              </div>
              {l.placementNote ? <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{l.placementNote}</p> : null}
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{l.webhookUrl ? "Webhook" : l.cron ?? "—"}</span>
                <span>Next: {l.enabled === false ? "paused" : rel(l.nextRunAt)}</span>
                <span>Last: {rel(l.lastRunAt)}</span>
              </div>
              {l.lastOutcome || l.error ? (
                <div className="mt-2 flex items-start gap-2 text-xs">
                  <Pill tone={outcomeTone(l.error ? "error" : l.lastOutcome)}>{l.error ? "error" : l.lastOutcome!.replace("_", " ")}</Pill>
                  <button className="min-w-0 flex-1 truncate text-left text-muted-foreground hover:text-foreground" disabled={!l.lastThreadId} onClick={() => l.lastThreadId && onOpen(l.lastThreadId)} title={l.error ?? l.lastReason ?? ""}>
                    {l.error ?? (l.lastReason ?? "").replace(/^Q:\s*/, "").replace(/\s*\|\s*Options:.*$/, "")}
                  </button>
                </div>
              ) : null}
              <div className="mt-2 flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => act(l.loopId, "run")}>
                  <Icon name="Play" className="size-3.5" /> Run now
                </Button>
                <Button size="sm" variant="ghost" onClick={() => act(l.loopId, l.enabled === false ? "resume" : "pause")}>
                  <Icon name={l.enabled === false ? "Play" : "Pause"} className="size-3.5" /> {l.enabled === false ? "Resume" : "Pause"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={confirm === l.loopId ? "text-red-600" : ""}
                  onClick={() => {
                    if (confirm !== l.loopId) return setConfirm(l.loopId);
                    setConfirm(null);
                    void act(l.loopId, "delete");
                  }}
                >
                  <Icon name="Trash2" className="size-3.5" /> {confirm === l.loopId ? "Confirm delete" : "Delete"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No loops yet.</p>
      )}
      <div className={cn(card, "space-y-2")}>
        <div className="text-xs font-medium">Add a routine</div>
        <div className="flex flex-wrap gap-1.5">
          {missingCore.map((c) => (
            <span key={c.kind} title={c.hint}>
              <Button size="sm" variant="outline" disabled={!!adding} onClick={() => add({ kind: c.kind })}>
                <Icon name="Repeat" className="size-3.5" /> {adding === c.kind ? "Adding…" : c.label}
              </Button>
            </span>
          ))}
          {presets
            .filter((p) => !have.has(p.id))
            .map((p) => (
              <span key={p.id} title={p.description}>
                <Button size="sm" variant="outline" disabled={!!adding} onClick={() => add({ preset: p.id })}>
                  {p.emoji} {adding === p.id ? "Adding…" : p.name}
                </Button>
              </span>
            ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {owner.hasGithub
            ? "Report-style routines run in the Cloud (no secrets, no Mac). Anything that needs the Owner's tools runs Local on this Mac."
            : "No GitHub remote, so routines run Local on this Mac."}
        </p>
      </div>
    </Section>
  );
}

// ---------- memory ----------

function Memory({ owner, rpc, onError }: { owner: Owner; rpc: Rpc; onError: (e: unknown) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  return (
    <Section
      title="Memory"
      right={
        <div className="flex gap-1">
          {owner.memoryVersions > 0 && !editing ? (
            <Button size="sm" variant="ghost" onClick={() => rpc.call("owner_memory_undo", { projectId: owner.projectId }).catch(onError)}>
              Undo last change
            </Button>
          ) : null}
          {editing ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  rpc
                    .call("owner_memory_set", { projectId: owner.projectId, content: draft! })
                    .then(() => setDraft(null))
                    .catch(onError)
                }
              >
                Save
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setDraft(owner.memory)}>
              Edit
            </Button>
          )}
        </div>
      }
    >
      {editing ? (
        <textarea className="min-h-48 w-full rounded-md border border-input bg-background p-3 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring" value={draft!} onChange={(e) => setDraft(e.target.value)} />
      ) : owner.memory.trim() ? (
        <pre className={cn(card, "max-h-64 overflow-y-auto whitespace-pre-wrap font-sans text-xs")}>{owner.memory}</pre>
      ) : (
        <p className="text-sm text-muted-foreground">Empty. The Owner writes here as it learns. File: .cloudroom/owner/MEMORY.md</p>
      )}
    </Section>
  );
}

// ---------- the owner view ----------

export function OwnerView({ projectId, compact = false }: { projectId: string; compact?: boolean }) {
  const { rpc, state, error, setError, load } = useOwner(projectId);
  const list = useOwnerList();
  const navigate = useBbNavigate();
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const onError = (e: unknown) => setError(errText(e));
  const open = (t: string) => navigate.toThread(t, { split: !compact });

  if (!state) return <p className="text-sm text-muted-foreground">{error ?? "Loading…"}</p>;
  const owner = state.owner;
  if (!owner)
    return (
      <CreateOwner
        projectId={projectId}
        rpc={rpc}
        onDone={(t) => {
          load(true);
          if (t) open(t);
        }}
      />
    );

  const track = TRACK[owner.charter.present ? owner.charter.onTrack : "unknown"];
  const due = countdown(owner.charter.deadlineAt);
  const needs = owner.items.filter((i) => i.status === "needs_you");
  const slack = list?.slack;

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!ask.trim() || asking) return;
    setAsking(true);
    try {
      const r = (await rpc.call("owner_ask", { projectId, text: ask.trim() })) as any;
      setAsk("");
      open(r.threadId);
    } catch (err) {
      onError(err);
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* identity + health */}
      <div className={cn(card, "p-4")}>
        <div className="flex items-start gap-3">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-2xl">{owner.emoji}</div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h2 className="text-lg font-semibold">{owner.name}</h2>
              <span className="text-sm text-muted-foreground">@{owner.handle}</span>
            </div>
            {owner.purpose ? <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{owner.purpose}</p> : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Pill tone={track.tone}>{track.label}</Pill>
              {due ? (
                <Pill tone={due.late ? TRACK.behind.tone : due.soon ? TRACK.at_risk.tone : "border-border bg-muted text-foreground"}>
                  <Icon name="Clock" className="size-3" /> {due.text}
                </Pill>
              ) : null}
              {owner.needsYou ? <Pill tone={TRACK.at_risk.tone}>{owner.needsYou} need{owner.needsYou === 1 ? "s" : ""} you</Pill> : null}
              {owner.inProgress ? <Pill tone="border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300">{owner.inProgress} in progress</Pill> : null}
            </div>
            {owner.charter.onTrackReason && owner.charter.onTrack !== "unknown" ? <p className="mt-2 text-xs text-muted-foreground">{owner.charter.onTrackReason}</p> : null}
            {owner.charter.nextAction ? (
              <p className="mt-1 text-xs">
                <span className="text-muted-foreground">Next:</span> {owner.charter.nextAction}
              </p>
            ) : null}
          </div>
          {owner.homeThreadId && !compact ? (
            <Button size="sm" variant="outline" onClick={() => open(owner.homeThreadId!)}>
              <Icon name="MessageSquare" className="size-3.5" /> Home chat
            </Button>
          ) : null}
        </div>
        <form onSubmit={send} className="mt-3 flex gap-2">
          <input className={input} placeholder={`Tell ${owner.name} anything…`} value={ask} onChange={(e) => setAsk(e.target.value)} />
          <Button type="submit" disabled={!ask.trim() || asking}>
            <Icon name="Send" className="size-4" />
          </Button>
        </form>
      </div>

      {error ? (
        <div className="flex items-start justify-between gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-2 text-xs text-red-700 dark:text-red-300">
          <span className="whitespace-pre-wrap">{error}</span>
          <button onClick={() => setError(null)}>
            <Icon name="X" className="size-3.5" />
          </button>
        </div>
      ) : null}

      {owner.notice ? (
        <div className="flex items-start justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
          <span>{owner.notice}</span>
          <button onClick={() => rpc.call("owner_notice_dismiss", { projectId }).catch(onError)} aria-label="Dismiss">
            <Icon name="X" className="size-3.5" />
          </button>
        </div>
      ) : null}

      <Section title="Needs you" count={needs.length}>
        {needs.length ? (
          <div className="space-y-2">
            {needs.map((i) => (
              <NeedsYouCard key={i.id} item={i} rpc={rpc} onOpen={open} onError={onError} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing needs you. {owner.name} will ask here and in Slack when it does.</p>
        )}
      </Section>

      <Items items={owner.items} rpc={rpc} onOpen={open} onError={onError} />

      {owner.suggestions.length ? (
        <Section title="Suggestions" count={owner.suggestions.length}>
          <ul className="space-y-2">
            {owner.suggestions.map((s) => (
              <li key={s.id} className={cn(card, "flex items-center gap-2")}>
                <span className="min-w-0 flex-1 text-sm">{s.text}</span>
                <Button size="sm" variant="outline" onClick={() => rpc.call("owner_suggestion", { id: s.id, action: "do" }).catch(onError)}>
                  Do it
                </Button>
                <Button size="sm" variant="ghost" onClick={() => rpc.call("owner_suggestion", { id: s.id, action: "dismiss" }).catch(onError)}>
                  Dismiss
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Loops owner={owner} presets={state.presets} rpc={rpc} onOpen={open} onError={onError} reload={() => load(true)} />

      <Memory owner={owner} rpc={rpc} onError={onError} />

      <Section title="Slack">
        <p className="text-sm text-muted-foreground">
          {!slack?.configured
            ? "Not connected. Add the Slack bot and app tokens in Settings → Plugins → Project Conductor, then mention @" + owner.handle + " or DM the app."
            : slack.connected
              ? `Connected as ${slack.botUser ?? "the app"}. Mention @${owner.handle} or reply in a Needs you thread.${owner.slackChannels.length ? ` Channels: ${owner.slackChannels.join(", ")}.` : ""}`
              : `Configured but not connected${slack.error ? `: ${slack.error}` : ""}.`}
        </p>
      </Section>
    </div>
  );
}

// ---------- surfaces ----------

export function OwnersPanel() {
  const context = useBbContext();
  const sdk = useSdk();
  const list = useOwnerList();
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectId, setProjectId] = useState<string | null>(context.projectId);
  useEffect(() => {
    if (context.projectId) setProjectId(context.projectId);
  }, [context.projectId]);
  useEffect(() => {
    sdk.projects
      .list()
      .then((all: any[]) => {
        const opts = (Array.isArray(all) ? all : []).filter((p) => p?.kind !== "personal").map((p) => ({ id: String(p.id), name: String(p.name) }));
        setProjects(opts);
        setProjectId((cur) => cur ?? opts[0]?.id ?? null);
      })
      .catch(() => {});
  }, [sdk]);
  const owners = list?.owners ?? [];
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-6">
        {owners.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {owners.map((o) => (
              <button
                key={o.projectId}
                onClick={() => setProjectId(o.projectId)}
                className={cn("flex items-center gap-2 rounded-full border px-3 py-1 text-sm", o.projectId === projectId ? "border-foreground bg-muted" : "border-border hover:bg-state-hover")}
              >
                <span>{o.emoji}</span>
                <span className="font-medium">{o.name}</span>
                <span className="text-xs text-muted-foreground">{o.projectName}</span>
                {o.needsYou ? <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold text-white">{o.needsYou}</span> : null}
              </button>
            ))}
          </div>
        ) : null}
        {projects.length > 1 ? (
          <select className="h-8 rounded-md border border-input bg-background px-2 text-sm" value={projectId ?? ""} onChange={(e) => setProjectId(e.target.value || null)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {owners.some((o) => o.projectId === p.id) ? "" : " (no owner)"}
              </option>
            ))}
          </select>
        ) : null}
        {projectId ? <OwnerView key={projectId} projectId={projectId} /> : <p className="text-sm text-muted-foreground">Open a project to give it an Owner.</p>}
      </div>
    </div>
  );
}

/** Side panel beside any chat in a project, most useful next to the Owner's Home chat. */
export function OwnerThreadPanel() {
  const { projectId } = useBbContext();
  if (!projectId) return <p className="p-4 text-sm text-muted-foreground">This chat has no project.</p>;
  return (
    <div className="h-full overflow-y-auto p-3">
      <OwnerView projectId={projectId} compact />
    </div>
  );
}
