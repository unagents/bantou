// The one assembly of the center-facing parts: settings, MCP, sessions, events, terminal, attachments.
// A process builds this once and reuses it (design 5.4: one MCP session and one events subscription for all browsers).
// The route layer (web) only calls `rpc`, `health` and `openEventStream`. No Nuxt / Nitro / Tauri import.

import { PassThrough, type Readable } from "node:stream";
import { homedir } from "node:os";
import { join } from "node:path";
import { createAttachments } from "./attachment.ts";
import { MAX_BODY_BYTES } from "./body.ts";
import { createCenterSettings, type CenterSettingsHandle } from "./center-settings.ts";
import { CommandError, createCommands, toCommandError, type CommandHandler, type CommandTable } from "./commands.ts";
import { CENTER_SESSION_MESSAGE_EVENT, createCenterEvents, type CenterEvents } from "./events.ts";
import { createFileSettingsStore } from "./file-store.ts";
import { createGraphqlRelay, type GraphqlRelay } from "./graphql.ts";
import { createCenterMcp, NO_TARGET, type CenterMcp, type McpLogger } from "./mcp.ts";
import { createRedactor, type Redactor } from "./redact.ts";
import { createTerminals, type Terminals } from "./terminal.ts";
import { createSessionService, SESSIONS_CHANGED_EVENT, type SessionService } from "./sessions.ts";
import type { SettingsStore } from "./store.ts";
import { allowWebTool } from "./tool-policy.ts";

export interface CenterClientOptions {
  /** Where the settings live. Default: a file at `settingsFile` (env `WEB_SETTINGS_FILE`, else the default path). */
  settingsStore?: SettingsStore;
  settingsFile?: string;
  /** Default `process.env`. Read: `WEB_SETTINGS_FILE`, `CENTER_URL`, `CENTER_TOKEN`. */
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  logger?: McpLogger;
  /** Timings, for tests. */
  keepAliveMs?: number;
}

/** What `rpc` hands to a route: a status and a JSON body. Failures are `{ error }` (the desktop's rejection is a string). */
export interface RpcReply {
  status: number;
  body: unknown;
}

export interface Health {
  status: "ok" | "no-target" | "unreachable";
  connected: boolean;
  source?: "remote" | "sidecar";
  /** Why it is not connected, as a kind (no address, host or error text from the connection). */
  kind?: HealthKind;
  /** A fixed sentence for `kind` (shown by the screen). Never carries the destination or the raw error. */
  reason?: string;
}

export type HealthKind = "no-target" | "refused" | "timeout" | "dns" | "host-unreachable" | "auth" | "error";

const HEALTH_REASON: Record<HealthKind, string> = {
  "no-target": NO_TARGET,
  refused: "center に接続を拒まれた",
  timeout: "center の応答が時間内に無い",
  dns: "center の名前を引けない",
  "host-unreachable": "center の host に届かない",
  auth: "center に認証を拒まれた",
  error: "center とつながらない",
};

/** The connection error text to a kind. The text itself (it can name the address) never leaves the backend. */
export function healthKind(lastError: string): HealthKind {
  const t = lastError.toUpperCase();
  if (/ECONNREFUSED/.test(t)) return "refused";
  if (/ETIMEDOUT|TIMEOUT|TIMED OUT|ABORT/.test(t)) return "timeout";
  if (/ENOTFOUND|EAI_AGAIN/.test(t)) return "dns";
  if (/EHOSTUNREACH|ENETUNREACH/.test(t)) return "host-unreachable";
  if (/\b401\b|\b403\b|UNAUTHORI[ZS]ED|FORBIDDEN/.test(t)) return "auth";
  return "error";
}

// Address-looking forms: a URL, an IPv4 (with or without port), a bracketed IPv6, `localhost`, a `name:port`.
const ADDRESS_FORMS = [
  /[a-z][a-z0-9+.-]*:\/\//i,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  /\[[0-9a-f:.]*:[0-9a-f:.]*\]/i,
  /\blocalhost\b/i,
  /\b[a-z0-9][a-z0-9.-]*:\d{1,5}\b/i,
  /\b[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}\b/i,
];

/**
 * A text for the browser that cannot name the center: if it carries an address form (or one of `hosts`, the target's
 * host names), the whole text becomes the fixed sentence of its kind (as `/api/health`). Other texts pass unchanged.
 */
export function hideAddress(text: string, hosts: string[] = []): string {
  const lower = text.toLowerCase();
  const named = hosts.some((h) => h !== "" && lower.includes(h.toLowerCase()));
  if (!named && !ADDRESS_FORMS.some((r) => r.test(text))) return text;
  return HEALTH_REASON[healthKind(text)];
}

/** `center_connection.url` on the web when there is a target: not the address, a fixed text. */
export const HIDDEN_URL = "（web では表示しない）";

const hostsOf = (url: string | undefined): string[] => {
  if (!url) return [];
  try {
    const u = new URL(url);
    return [u.host, u.hostname.replace(/^\[|\]$/g, "")];
  } catch {
    return [];
  }
};

/** An event for the browsers: the desktop's event name and its payload. */
export interface ClientEvent {
  event: string;
  data: unknown;
}

export interface CenterClient {
  readonly settings: CenterSettingsHandle;
  readonly mcp: CenterMcp;
  readonly sessions: SessionService;
  readonly events: CenterEvents;
  /** Terminal relay (output / input / resize) to the target `settings` select. */
  readonly terminal: Terminals;
  /** Image attachments typed into a terminal (built on `terminal`). */
  readonly attachments: ReturnType<typeof createAttachments>;
  /** `POST /api/graphql`: the browser's GraphQL document forwarded to the center's `/graphql` with the center's token. */
  readonly graphql: GraphqlRelay;
  /** Command table (name -> handler). Its keys are the allow-list of `rpc`. */
  readonly commands: CommandTable;
  readonly redactor: Redactor;
  /** A failure / reason text for the browser: the secrets cleaned and, if it names an address, a fixed sentence (`hideAddress`). */
  safeText(text: string): Promise<string>;
  /** `safeText` with the secrets and hosts known so far (no settings read). */
  safeTextSync(text: string): string;
  /** `POST /api/rpc/:cmd`: the whole job, to the status and the (cleaned) body. Never throws. */
  rpc(cmd: string, bodyText: string): Promise<RpcReply>;
  health(): Promise<Health>;
  /** Listen to the browsers' events (`center-sessions-changed`, `bantou://sessions-changed`). Starts the center subscription on the first call. */
  subscribe(listener: (e: ClientEvent) => void): () => void;
  /** An SSE byte stream of the events for one browser; `close()` ends it (also on `readable` end). */
  openEventStream(): { readable: Readable; close(): void };
  /** Stop the center subscription. */
  close(): Promise<void>;
}

/** The settings file when `WEB_SETTINGS_FILE` is not set: the backend's state dir. */
export function defaultSettingsFile(env: Record<string, string | undefined>): string {
  const state = env.XDG_STATE_HOME?.trim() || join(homedir(), ".local", "state");
  return join(state, "bantou-web", "settings.json");
}

const KEEP_ALIVE_MS = 15_000;

export function createCenterClient(opts: CenterClientOptions = {}): CenterClient {
  const env = opts.env ?? process.env;
  const file = opts.settingsFile ?? (env.WEB_SETTINGS_FILE?.trim() || defaultSettingsFile(env));
  const store = opts.settingsStore ?? createFileSettingsStore(file);
  // Web: tokens are hidden from `get`, the web tool list applies, `enabled: true` is refused until work unit S.
  const redactor = createRedactor({ selectTarget: () => settings.selectTarget() });
  // every log line (mcp, sessions, events, rpc) is cleaned of the secrets known so far
  const logger: McpLogger | undefined = opts.logger && {
    info: (m) => opts.logger!.info(redactor.textSync(m)),
    warn: (m) => opts.logger!.warn(redactor.textSync(m)),
  };
  const settings = createCenterSettings({ settingsStore: store, redactSecrets: true, env, policy: { allowEnabled: false } });
  const mcp = createCenterMcp({ settings, fetch: opts.fetch, logger, policy: { allowTool: allowWebTool } });
  const sessions = createSessionService({ mcp, logger });
  const events = createCenterEvents({ settings, fetch: opts.fetch, logger });
  const terminal = createTerminals({ getTarget: () => settings.selectTarget(), fetch: opts.fetch, log: logger });
  const attachments = createAttachments(terminal, { fetch: opts.fetch, log: logger });
  const graphql = createGraphqlRelay({ getTarget: () => settings.selectTarget(), fetch: opts.fetch, log: logger, redactor });

  const hosts = new Set<string>();
  const safeText = async (text: string): Promise<string> => {
    try {
      for (const h of hostsOf((await settings.selectTarget())?.url)) hosts.add(h);
    } catch {
      // the settings cannot be read now: the hosts known so far are used
    }
    return hideAddress(await redactor.text(text), [...hosts]);
  };
  const safeTextSync = (text: string): string => hideAddress(redactor.textSync(text), [...hosts]);

  const raw: Record<string, CommandHandler> = {
    ...createCommands({
      settings,
      mcp,
      sessions,
    }),
  };
  // Web: no command answer names the center. The connection carries no URL (a fixed marker when there is a target: the
  // screen tells "つながらない" from "接続先なし" by a non-empty `url`) and its
  // error as a fixed sentence; a session list's `reason` (the connection error) likewise.
  const isSessionList = (v: unknown): v is { reason: string | null } =>
    v !== null && typeof v === "object" && "reachable" in v && "reason" in v && "sessions" in v;
  for (const [name, handler] of Object.entries(raw)) {
    raw[name] = async (args) => {
      const out: unknown = await handler(args);
      if (name === "center_connection") {
        const c = out as { url?: string; source?: string; connected: boolean; lastError?: string };
        const r: { url?: string; source?: string; connected: boolean; lastError?: string } = { connected: c.connected };
        if (c.url !== undefined) r.url = HIDDEN_URL;
        if (c.source !== undefined) r.source = c.source;
        if (c.lastError !== undefined) r.lastError = c.url === undefined ? await safeText(c.lastError) : HEALTH_REASON[healthKind(c.lastError)];
        return r;
      }
      if (isSessionList(out) && typeof out.reason === "string") return { ...out, reason: await safeText(out.reason) };
      return out;
    };
  }

  // browsers' events: one internal subscription each, fanned out to every listener
  const listeners = new Set<(e: ClientEvent) => void>();
  const emit = (e: ClientEvent) => {
    for (const l of [...listeners]) {
      try {
        l(e);
      } catch {
        // one browser must not break the others
      }
    }
  };
  events.subscribe((c) => emit({ event: "center-sessions-changed", data: { reason: c.reason ?? null, name: c.name ?? null } }));
  events.subscribeMessage((m) => emit({ event: CENTER_SESSION_MESSAGE_EVENT, data: m }));
  sessions.onChanged(() => emit({ event: SESSIONS_CHANGED_EVENT, data: null }));

  const subscribe: CenterClient["subscribe"] = (l) => {
    listeners.add(l);
    events.start();
    return () => listeners.delete(l);
  };

  async function rpc(cmd: string, bodyText: string): Promise<RpcReply> {
    // Own keys only: `constructor`, `__proto__` and the like are not commands.
    if (!Object.hasOwn(raw, cmd)) return { status: 404, body: { error: "unknown command" } };
    if (Buffer.byteLength(bodyText) > MAX_BODY_BYTES) return { status: 413, body: { error: "body が大きすぎる" } };
    let args: Record<string, unknown> = {};
    if (bodyText.trim() !== "") {
      let v: unknown;
      try {
        v = JSON.parse(bodyText);
      } catch {
        return { status: 400, body: { error: "body は JSON で渡す" } };
      }
      if (v === null) v = {};
      if (typeof v !== "object" || Array.isArray(v)) return { status: 400, body: { error: "body は JSON のオブジェクトで渡す" } };
      args = v as Record<string, unknown>;
    }
    try {
      const out = await raw[cmd]!(args);
      // `undefined` (a command with no result) is `null`, like a Tauri command returning `()`.
      return { status: 200, body: await redactor.value(out ?? null) };
    } catch (e) {
      const ce = toCommandError(e);
      logger?.warn(`rpc ${cmd} failed (${ce.status}): ${await redactor.text(ce.message)}`);
      return { status: ce.status, body: { error: await safeText(ce.message) } };
    }
  }

  async function health(): Promise<Health> {
    const c = await mcp.connection();
    const out: Health = { status: c.connected ? "ok" : c.url === undefined ? "no-target" : "unreachable", connected: c.connected };
    if (c.source !== undefined) out.source = c.source;
    // Neither the destination nor the error text (it can name the address) goes to the browser: a kind only.
    let kind: HealthKind | undefined;
    if (c.url === undefined) kind = "no-target";
    else if (!c.connected) kind = c.lastError !== undefined ? healthKind(c.lastError) : "error";
    if (kind !== undefined) {
      out.kind = kind;
      out.reason = HEALTH_REASON[kind];
    }
    return out;
  }

  function openEventStream() {
    const out = new PassThrough();
    const frame = (e: ClientEvent) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;
    // Headers go out with the first bytes: a comment line first.
    out.write(": ok\n\n");
    // The secrets are read from the settings for each event (an event can come before any rpc). One chain keeps the order.
    let chain: Promise<void> = Promise.resolve();
    const unsubscribe = subscribe((e) => {
      chain = chain.then(async () => {
        const text = await redactor.text(frame(e));
        if (!out.destroyed && !out.writableEnded) out.write(text);
      });
    });
    const ka = setInterval(() => out.write(": ka\n\n"), opts.keepAliveMs ?? KEEP_ALIVE_MS);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(ka);
      unsubscribe();
      out.end();
    };
    out.on("close", close);
    return { readable: out as Readable, close };
  }

  return {
    settings,
    mcp,
    sessions,
    events,
    terminal,
    attachments,
    graphql,
    commands: raw,
    redactor,
    safeText,
    safeTextSync,
    rpc,
    health,
    subscribe,
    openEventStream,
    close: async () => {
      terminal.close();
      await events.stop();
    },
  };
}

export { CommandError };
