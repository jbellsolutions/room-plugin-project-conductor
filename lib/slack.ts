// Minimal Slack client: Web API calls plus a Socket Mode connection.
// Socket Mode needs no public URL: the plugin dials out to Slack.

export interface SlackMessageEvent {
  type: "app_mention" | "message";
  channel: string;
  channel_type?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
}

export class SlackApi {
  private botToken: string;
  private fetchImpl: typeof fetch;
  constructor(botToken: string, fetchImpl: typeof fetch = fetch) {
    this.botToken = botToken;
    this.fetchImpl = fetchImpl;
  }

  async call<T = any>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.botToken}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    });
    const json: any = await res.json();
    if (!json.ok) throw new Error(`Slack ${method} failed: ${json.error ?? res.status}`);
    return json as T;
  }

  authTest() {
    return this.call<{ user_id: string; team: string; user: string }>("auth.test", {});
  }

  post(args: { channel: string; text: string; threadTs?: string; username?: string; iconEmoji?: string }) {
    return this.call<{ ts: string; channel: string }>("chat.postMessage", {
      channel: args.channel,
      text: args.text.slice(0, 39_000),
      ...(args.threadTs ? { thread_ts: args.threadTs } : {}),
      ...(args.username ? { username: args.username } : {}),
      ...(args.iconEmoji ? { icon_emoji: args.iconEmoji } : {}),
      unfurl_links: false,
    });
  }

  ephemeral(channel: string, user: string, text: string, threadTs?: string) {
    return this.call("chat.postEphemeral", {
      channel,
      user,
      text,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    });
  }

  react(channel: string, timestamp: string, name: string) {
    return this.call("reactions.add", { channel, timestamp, name }).catch(() => undefined);
  }
}

/** Opens a Socket Mode session and calls `onEvent` for each Events API event. Resolves when `signal` aborts. */
export async function runSocketMode(opts: {
  appToken: string;
  signal: AbortSignal;
  onEvent: (event: SlackMessageEvent) => void | Promise<void>;
  log: (msg: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const f = opts.fetchImpl ?? fetch;
  let backoff = 1000;
  while (!opts.signal.aborted) {
    try {
      const res = await f("https://slack.com/api/apps.connections.open", {
        method: "POST",
        headers: { authorization: `Bearer ${opts.appToken}`, "content-type": "application/x-www-form-urlencoded" },
      });
      const json: any = await res.json();
      if (!json.ok) throw new Error(`apps.connections.open: ${json.error}`);
      await new Promise<void>((resolve) => {
        const ws = new WebSocket(json.url);
        const close = () => {
          try {
            ws.close();
          } catch {
            /* already closed */
          }
          resolve();
        };
        opts.signal.addEventListener("abort", close, { once: true });
        ws.onopen = () => {
          backoff = 1000;
          opts.log("Slack Socket Mode connected");
        };
        ws.onmessage = (msg) => {
          let data: any;
          try {
            data = JSON.parse(String(msg.data));
          } catch {
            return;
          }
          if (data.envelope_id) ws.send(JSON.stringify({ envelope_id: data.envelope_id }));
          if (data.type === "disconnect") return close();
          if (data.type === "events_api" && data.payload?.event) {
            Promise.resolve(opts.onEvent(data.payload.event)).catch((e) => opts.log(`Slack event failed: ${e}`));
          }
        };
        ws.onerror = () => close();
        ws.onclose = () => {
          opts.signal.removeEventListener("abort", close);
          resolve();
        };
      });
    } catch (error) {
      opts.log(`Slack connection error: ${String(error)}`);
    }
    if (opts.signal.aborted) return;
    await new Promise((r) => setTimeout(r, backoff));
    backoff = Math.min(backoff * 2, 60_000);
  }
}

/** Strips the app mention and finds which bot a message is for. */
export function routeSlackText(
  text: string,
  botUserId: string | null,
  handles: string[],
): { handle: string | null; text: string } {
  let t = text;
  if (botUserId) t = t.replace(new RegExp(`<@${botUserId}>`, "g"), "");
  t = t.trim();
  const first = t.split(/\s+/, 1)[0]?.replace(/^@/, "").replace(/[,:]$/, "").toLowerCase() ?? "";
  if (first && handles.includes(first)) {
    return { handle: first, text: t.slice(t.indexOf(t.split(/\s+/, 1)[0]) + t.split(/\s+/, 1)[0].length).trim() };
  }
  return { handle: null, text: t };
}

/** Slack mrkdwn is close enough to Markdown for chat replies; fix the bits that differ most. */
export function toSlackText(markdown: string): string {
  return markdown
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "<$2|$1>");
}
