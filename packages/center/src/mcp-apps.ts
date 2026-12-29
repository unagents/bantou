/**
 * MCP Apps（SEP-1865）の Center 側。契約は docs/design/mcp-apps-host.md（親 #183 が固定）。
 * 登録済みの接続へ Streamable HTTP でつなぎ、`tools/list` の UI の metadata、`resources/read`、`tools/call` を仲介する。
 * - 接続の URL・header・鍵は結果に含めない。先の error の文も読まない（mcp-probe.ts の classify と同じ分類だけ返す）。
 * - 一覧（tools）と open は道具を呼ばない。道具を呼ぶのは callTool だけ。
 * - サーバーごとの分岐（名前・URL・道具名での特別扱い）は書かない。
 */
import { createHash, randomUUID } from "node:crypto";
import { configHash, effectiveRaw, TIMEOUT_DEFAULT_MS, validateConnection, visibleToolNames, type ConnectionsData } from "./mcp-connections.js";
import { buildHeaders, classify } from "./mcp-probe.js";
import { isLegacyConnection, isStdioDef, serverDefIssues } from "./mcp-server-def.js";
import type { ProbeKind } from "./mcp-status.js";
import type { AuthMcpAppSource } from "@kuroco/runtime/mcp-app";

/** Kuroco の認証 App（in-process）を指す内部専用の target.name の接頭辞。続きは encodeURIComponent(登録 agent 名)。設定の接続名には使えない。 */
export const KUROCO_AUTH_TARGET_PREFIX = "__kuroco_auth__:";

export const MCP_APPS_EXTENSION = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME = "text/html;profile=mcp-app";
export const MCP_APPS_IDLE_MS = 10 * 60 * 1000;
export const MCP_APPS_MAX_SESSIONS = 8;
export const MCP_APPS_MAX_HTML_BYTES = 4 * 1024 * 1024;
export const MCP_APPS_MAX_RESULT_BYTES = 1024 * 1024;

export type McpAppStatus =
  | "OK" | "UNREACHABLE" | "TIMEOUT" | "AUTH" | "NOT_FOUND" | "PROTOCOL" | "CONFIG_ERROR"
  | "UNSUPPORTED_TRANSPORT" | "NO_UI" | "INVALID_URI" | "INVALID_RESOURCE"
  | "FORBIDDEN" | "STALE" | "CLOSED" | "TOO_LARGE" | "CANCELLED";
export type McpAppCallOrigin = "USER" | "VIEW";

export interface McpAppTarget {
  /** 省略 = Center 共通。指定 = その session の実効の接続。 */
  session?: string;
  name: string;
}
export interface McpAppTool {
  name: string;
  title: string | null;
  description: string | null;
  inputSchema: unknown;
  uiResourceUri: string | null;
  visibility: string[];
  allowed: boolean;
}
export interface McpAppToolsResult {
  status: McpAppStatus;
  httpStatus: number | null;
  serverName: string | null;
  serverVersion: string | null;
  configHash: string;
  tools: McpAppTool[];
}
export interface McpAppResource {
  uri: string;
  mimeType: string;
  html: string;
  meta: unknown;
}
export interface McpAppOpenResult {
  status: McpAppStatus;
  appSessionId: string | null;
  configHash: string;
  tool: McpAppTool | null;
  resource: McpAppResource | null;
}
export interface McpAppJsonResult {
  status: McpAppStatus;
  result: unknown;
}

export interface McpAppsDeps {
  /** その時の接続の設定（sessions.mcpConnections().data）。呼ぶたびに読み直す。 */
  connections: () => ConnectionsData;
  /** 鍵の名前 → 値（旧形式の auth がある接続だけが使う）。 */
  secret: (name: string) => string | undefined;
  /** 接続名・道具名・status だけを出す。 */
  log?: (m: string) => void;
  clientVersion?: string;
  idleMs?: number;
  maxSessions?: number;
  maxHtmlBytes?: number;
  maxResultBytes?: number;
  /** Kuroco の認証 App の供給元（kuroco の agents）。target.name が KUROCO_AUTH_TARGET_PREFIX で始まる時だけ読む。省略・null = 使えない。 */
  kurocoAuth?: () => AuthMcpAppSource | null;
}

export interface McpApps {
  tools(target: McpAppTarget): Promise<McpAppToolsResult>;
  open(target: McpAppTarget, toolName: string): Promise<McpAppOpenResult>;
  callTool(input: { appSessionId: string; callId: string; name: string; arguments?: unknown; origin: McpAppCallOrigin }): Promise<McpAppJsonResult>;
  readResource(appSessionId: string, uri: string): Promise<McpAppJsonResult>;
  cancel(appSessionId: string, callId: string): boolean;
  close(appSessionId: string): boolean;
  /** Center の終了時。開いている接続を全部閉じる。 */
  closeAll(): void;
  /** 開いている数（試験と診断）。 */
  size(): number;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const hashOf = (v: unknown): string => createHash("sha256").update(JSON.stringify(v) ?? "").digest("hex").slice(0, 32);

const STATUS_OF: Record<ProbeKind, McpAppStatus> = {
  ok: "OK",
  unreachable: "UNREACHABLE",
  timeout: "TIMEOUT",
  auth: "AUTH",
  "not-found": "NOT_FOUND",
  protocol: "PROTOCOL",
  "config-error": "CONFIG_ERROR",
};

interface Resolved {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
  allowed: (toolName: string) => boolean;
  hash: string;
  /** Kuroco の認証 App（in-process）。在る時は url・headers を使わない。 */
  local?: { agent: string; auth: AuthMcpAppSource["agents"][string]["auth"] };
}
type Resolution = { status: "OK"; conn: Resolved; hash: string } | { status: Exclude<McpAppStatus, "OK">; hash: string };

/** SDK の Client のうち、ここで使う分だけ。 */
interface AppClient {
  getServerVersion(): { name?: string; version?: string } | undefined;
  listTools(params?: { cursor: string }, options?: { timeout?: number }): Promise<{ tools: unknown[]; nextCursor?: string }>;
  readResource(params: { uri: string }, options?: { timeout?: number }): Promise<Record<string, unknown>>;
  callTool(params: { name: string; arguments?: Record<string, unknown> }, schema?: undefined, options?: { timeout?: number; signal?: AbortSignal }): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

interface AppSession {
  id: string;
  target: McpAppTarget;
  hash: string;
  timeoutMs: number;
  client: AppClient;
  tools: Map<string, McpAppTool>;
  calls: Map<string, AbortController>;
  timer?: NodeJS.Timeout;
}

/** Kuroco の認証 App を process の中で開く（外へは接続しない）。見せるのは対象の agent だけ。close でその App の試行が終わる。 */
async function connectKurocoAuth(local: NonNullable<Resolved["local"]>): Promise<AppClient> {
  const { createAuthMcpApp } = await import("@kuroco/runtime/mcp-app");
  const app = createAuthMcpApp({ agents: { [local.agent]: { auth: local.auth } } });
  return {
    getServerVersion: () => undefined,
    listTools: async () => ({ tools: [...app.tools] }),
    readResource: async ({ uri }) => ({ ...app.readResource(uri) }),
    callTool: async ({ name, arguments: args }) => ({ ...(await app.callTool(name, args)) }),
    close: () => app.close(),
  };
}

/** 道具の `_meta` から UI の metadata を読む（`_meta.ui.resourceUri`、無ければ非推奨の `_meta["ui/resourceUri"]`）。 */
export function toAppTool(raw: unknown, allowed: (name: string) => boolean): McpAppTool | undefined {
  if (!isRec(raw) || typeof raw.name !== "string") return undefined;
  const meta = isRec(raw._meta) ? raw._meta : {};
  const ui = isRec(meta.ui) ? meta.ui : {};
  const legacy = meta["ui/resourceUri"];
  const uri = typeof ui.resourceUri === "string" ? ui.resourceUri : typeof legacy === "string" ? legacy : null;
  const vis = Array.isArray(ui.visibility) ? ui.visibility.filter((v): v is string => v === "model" || v === "app") : ["model", "app"];
  return {
    name: raw.name,
    title: typeof raw.title === "string" ? raw.title : null,
    description: typeof raw.description === "string" ? raw.description : null,
    inputSchema: raw.inputSchema ?? null,
    uiResourceUri: uri,
    visibility: vis,
    allowed: allowed(raw.name),
  };
}

export function createMcpApps(deps: McpAppsDeps): McpApps {
  const idleMs = deps.idleMs ?? MCP_APPS_IDLE_MS;
  const maxSessions = Math.max(1, deps.maxSessions ?? MCP_APPS_MAX_SESSIONS);
  const maxHtml = deps.maxHtmlBytes ?? MCP_APPS_MAX_HTML_BYTES;
  const maxResult = deps.maxResultBytes ?? MCP_APPS_MAX_RESULT_BYTES;
  const log = deps.log ?? (() => {});
  const sessions = new Map<string, AppSession>();

  const note = (op: string, target: McpAppTarget, status: McpAppStatus, tool?: string): void =>
    log(`mcp-apps ${op}: 接続 ${target.name}${tool !== undefined ? ` 道具 ${tool}` : ""} → ${status}`);

  /** 設定から接続を解決する。対象外・不正は status で返す。 */
  function resolve(target: McpAppTarget): Resolution {
    const raw = effectiveRaw(deps.connections(), target.session)[target.name];
    if (target.name.startsWith(KUROCO_AUTH_TARGET_PREFIX)) {
      // 内部専用の名前。設定に同じ名前の接続が在る・session 付き・正規の形でない・登録に無い agent は拒否する
      if (raw !== undefined || target.session !== undefined) return { status: "CONFIG_ERROR", hash: "" };
      const enc = target.name.slice(KUROCO_AUTH_TARGET_PREFIX.length);
      let agent: string;
      try {
        agent = decodeURIComponent(enc);
      } catch {
        return { status: "CONFIG_ERROR", hash: "" };
      }
      if (agent === "" || encodeURIComponent(agent) !== enc) return { status: "CONFIG_ERROR", hash: "" };
      const source = deps.kurocoAuth?.() ?? null;
      if (!source) return { status: "UNREACHABLE", hash: "" };
      const info = Object.hasOwn(source.agents, agent) ? source.agents[agent] : undefined;
      if (!info || !isRec(info.auth)) return { status: "CONFIG_ERROR", hash: "" };
      const hash = hashOf({ kurocoAuth: agent });
      return { status: "OK", hash, conn: { url: "", headers: {}, timeoutMs: TIMEOUT_DEFAULT_MS, allowed: () => true, hash, local: { agent, auth: info.auth } } };
    }
    if (!isRec(raw)) return { status: "CONFIG_ERROR", hash: "" };
    const rawHash = hashOf(raw);
    if (isLegacyConnection(raw)) {
      const v = validateConnection(raw, { allowPlainHttp: true });
      if (!v.ok) return { status: "CONFIG_ERROR", hash: rawHash };
      const conn = v.value;
      const hash = configHash(conn);
      let secret: string | undefined;
      if (conn.auth) {
        secret = deps.secret(conn.auth.secret ?? target.name);
        if (secret === undefined || secret === "") return { status: "CONFIG_ERROR", hash };
      }
      return {
        status: "OK",
        hash,
        conn: {
          url: conn.url,
          headers: buildHeaders(conn, secret, target.session ?? "bantou-center"),
          timeoutMs: conn.timeoutMs ?? TIMEOUT_DEFAULT_MS,
          allowed: (n) => visibleToolNames(conn, [n]).length === 1,
          hash,
        },
      };
    }
    if (serverDefIssues(raw).length) return { status: "CONFIG_ERROR", hash: rawHash };
    // stdio と sse は初版の対象外（設定画面の操作で Center の host に process を起動する経路を作らない）
    if (isStdioDef(raw) || raw.type !== "http") return { status: "UNSUPPORTED_TRANSPORT", hash: rawHash };
    let url: URL;
    try {
      url = new URL(String(raw.url));
    } catch {
      return { status: "CONFIG_ERROR", hash: rawHash };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { status: "CONFIG_ERROR", hash: rawHash };
    const headers: Record<string, string> = {};
    if (isRec(raw.headers)) for (const [k, v] of Object.entries(raw.headers)) if (typeof v === "string") headers[k] = v;
    return { status: "OK", hash: rawHash, conn: { url: url.href, headers, timeoutMs: TIMEOUT_DEFAULT_MS, allowed: () => true, hash: rawHash } };
  }

  let sdk: Promise<{ connect: (c: Resolved) => Promise<AppClient>; fail: (e: unknown) => { status: McpAppStatus; httpStatus: number | null } }> | undefined;
  const loadSdk = () =>
    (sdk ??= (async () => {
      const [{ Client }, { StreamableHTTPClientTransport, StreamableHTTPError }, { McpError }] = await Promise.all([
        import("@modelcontextprotocol/sdk/client/index.js"),
        import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
        import("@modelcontextprotocol/sdk/types.js"),
      ]);
      return {
        connect: async (c: Resolved): Promise<AppClient> => {
          if (c.local) return connectKurocoAuth(c.local);
          const client = new Client(
            { name: "bantou-center", version: deps.clientVersion ?? "1" },
            { capabilities: { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } } as never },
          );
          const transport = new StreamableHTTPClientTransport(new URL(c.url), { requestInit: { headers: c.headers } });
          try {
            await client.connect(transport, { timeout: c.timeoutMs });
          } catch (e) {
            void client.close().catch(() => {});
            throw e;
          }
          return client as unknown as AppClient;
        },
        fail: (e: unknown) => {
          const c = classify(e, StreamableHTTPError as never, McpError as never);
          return { status: STATUS_OF[c.kind], httpStatus: c.httpStatus ?? null };
        },
      };
    })());

  async function listAll(client: AppClient, c: Resolved): Promise<McpAppTool[]> {
    const out: McpAppTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const res = await client.listTools(cursor ? { cursor } : undefined, { timeout: c.timeoutMs });
      for (const t of res.tools) {
        const a = toAppTool(t, c.allowed);
        if (a) out.push(a);
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  function drop(s: AppSession): void {
    sessions.delete(s.id);
    clearTimeout(s.timer);
    for (const ac of s.calls.values()) ac.abort();
    s.calls.clear();
    void s.client.close().catch(() => {});
  }

  function touch(s: AppSession): void {
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (sessions.get(s.id) === s) {
        drop(s);
        note("idle", s.target, "CLOSED");
      }
    }, idleMs);
    s.timer.unref();
  }

  /** appSessionId から接続を引く。閉じた・知らない ID は CLOSED、設定が変わっていたら閉じて STALE。 */
  function live(id: string): AppSession | "CLOSED" | "STALE" {
    const s = sessions.get(id);
    if (!s) return "CLOSED";
    const r = resolve(s.target);
    if (r.status !== "OK" || r.hash !== s.hash) {
      drop(s);
      note("stale", s.target, "STALE");
      return "STALE";
    }
    touch(s);
    return s;
  }

  const tooLarge = (v: unknown, max: number): boolean => Buffer.byteLength(JSON.stringify(v) ?? "", "utf8") > max;

  return {
    async tools(target) {
      const r = resolve(target);
      const empty = (status: McpAppStatus, httpStatus: number | null = null): McpAppToolsResult => {
        note("tools", target, status);
        return { status, httpStatus, serverName: null, serverVersion: null, configHash: r.hash, tools: [] };
      };
      if (r.status !== "OK") return empty(r.status);
      const { connect, fail } = await loadSdk();
      let client: AppClient | undefined;
      try {
        client = await connect(r.conn);
        const info = client.getServerVersion();
        const tools = await listAll(client, r.conn);
        note("tools", target, "OK");
        return { status: "OK", httpStatus: 200, serverName: info?.name ?? null, serverVersion: info?.version ?? null, configHash: r.hash, tools };
      } catch (e) {
        const f = fail(e);
        return empty(f.status, f.httpStatus);
      } finally {
        void client?.close().catch(() => {});
      }
    },

    async open(target, toolName) {
      const r = resolve(target);
      const done = (status: McpAppStatus, tool: McpAppTool | null = null): McpAppOpenResult => {
        note("open", target, status, toolName);
        return { status, appSessionId: null, configHash: r.hash, tool, resource: null };
      };
      if (r.status !== "OK") return done(r.status);
      const { connect, fail } = await loadSdk();
      let client: AppClient | undefined;
      let keep = false;
      try {
        client = await connect(r.conn);
        const tools = await listAll(client, r.conn);
        const tool = tools.find((t) => t.name === toolName);
        if (!tool) return done("NOT_FOUND");
        if (!tool.allowed) return done("FORBIDDEN", tool);
        if (tool.uiResourceUri === null) return done("NO_UI", tool);
        if (!tool.uiResourceUri.startsWith("ui://")) return done("INVALID_URI", tool);
        const res = await client.readResource({ uri: tool.uiResourceUri }, { timeout: r.conn.timeoutMs });
        const contents = Array.isArray(res.contents) ? res.contents.filter(isRec) : [];
        const c = contents.find((x) => x.uri === tool.uiResourceUri) ?? contents[0];
        if (!c || c.mimeType !== MCP_APP_MIME) return done("INVALID_RESOURCE", tool);
        let html: string;
        if (typeof c.text === "string") html = c.text;
        else if (typeof c.blob === "string") html = Buffer.from(c.blob, "base64").toString("utf8");
        else return done("INVALID_RESOURCE", tool);
        if (Buffer.byteLength(html, "utf8") > maxHtml) return done("TOO_LARGE", tool);
        const meta = isRec(c._meta) && isRec(c._meta.ui) ? c._meta.ui : null;
        // 上限を超える分は古い物から閉じる
        while (sessions.size >= maxSessions) {
          const oldest = sessions.values().next().value as AppSession;
          drop(oldest);
          note("evict", oldest.target, "CLOSED");
        }
        const s: AppSession = { id: randomUUID(), target: { ...target }, hash: r.hash, timeoutMs: r.conn.timeoutMs, client, tools: new Map(tools.map((t) => [t.name, t])), calls: new Map() };
        sessions.set(s.id, s);
        touch(s);
        keep = true;
        note("open", target, "OK", toolName);
        return { status: "OK", appSessionId: s.id, configHash: r.hash, tool, resource: { uri: tool.uiResourceUri, mimeType: MCP_APP_MIME, html, meta } };
      } catch (e) {
        return done(fail(e).status);
      } finally {
        if (!keep) void client?.close().catch(() => {});
      }
    },

    async callTool({ appSessionId, callId, name, arguments: args, origin }) {
      const s = live(appSessionId);
      if (typeof s === "string") return { status: s, result: null };
      const done = (status: McpAppStatus, result: unknown = null): McpAppJsonResult => {
        note(`call(${origin})`, s.target, status, name);
        return { status, result };
      };
      const tool = s.tools.get(name);
      if (!tool) return done("NOT_FOUND");
      if (!tool.allowed) return done("FORBIDDEN");
      if (origin === "VIEW" && !tool.visibility.includes("app")) return done("FORBIDDEN");
      if (args !== undefined && args !== null && !isRec(args)) return done("PROTOCOL");
      if (s.calls.has(callId)) return done("PROTOCOL");
      const { fail } = await loadSdk();
      const ac = new AbortController();
      s.calls.set(callId, ac);
      try {
        const result = await s.client.callTool({ name, ...(isRec(args) ? { arguments: args } : {}) }, undefined, { timeout: s.timeoutMs, signal: ac.signal });
        if (ac.signal.aborted) return done("CANCELLED");
        if (tooLarge(result, maxResult)) return done("TOO_LARGE");
        return done("OK", result);
      } catch (e) {
        if (ac.signal.aborted) return done(sessions.get(s.id) === s ? "CANCELLED" : "CLOSED");
        return done(fail(e).status);
      } finally {
        if (s.calls.get(callId) === ac) s.calls.delete(callId);
      }
    },

    async readResource(appSessionId, uri) {
      const s = live(appSessionId);
      if (typeof s === "string") return { status: s, result: null };
      const { fail } = await loadSdk();
      try {
        const result = await s.client.readResource({ uri }, { timeout: s.timeoutMs });
        const status: McpAppStatus = tooLarge(result, maxResult) ? "TOO_LARGE" : "OK";
        note("read", s.target, status);
        return { status, result: status === "OK" ? result : null };
      } catch (e) {
        const f = fail(e);
        note("read", s.target, f.status);
        return { status: f.status, result: null };
      }
    },

    cancel(appSessionId, callId) {
      const ac = sessions.get(appSessionId)?.calls.get(callId);
      if (!ac) return false;
      // SDK が中止の時に先へ notifications/cancelled を送る
      ac.abort();
      return true;
    },

    close(appSessionId) {
      const s = sessions.get(appSessionId);
      if (!s) return false;
      drop(s);
      note("close", s.target, "CLOSED");
      return true;
    },

    closeAll() {
      for (const s of [...sessions.values()]) drop(s);
    },

    size: () => sessions.size,
  };
}
