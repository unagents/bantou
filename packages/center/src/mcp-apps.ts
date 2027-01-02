/**
 * MCP Apps（SEP-1865）の Center 側。契約は docs/design/mcp-apps-host.md（親 #183 が固定）。
 * 登録済みの接続へ Streamable HTTP でつなぎ、`tools/list` の UI の metadata、`resources/read`、`tools/call` を仲介する。
 * - 接続の URL・header・鍵は結果に含めない。先の error の文も読まない（mcp-probe.ts の classify と同じ分類だけ返す）。
 * - 一覧（tools）と open は道具を呼ばない。道具を呼ぶのは callTool だけ。
 * - サーバーごとの分岐（名前・URL・道具名での特別扱い）は書かない。
 * - Web の利用者の要求（caller 有り）は、設定用の App の範囲だけを通す（docs/design/mcp-apps-web-settings.md 4 章、規則は mcp-app-settings.ts）。
 */
import { createHash, randomUUID } from "node:crypto";
import { directEntry, linkedScreens, ownedBy, ownerOf, settingsCallAllowed, uiBase, type McpAppCaller, type McpAppOwner } from "./mcp-app-settings.js";
import { configHash, effectiveRaw, TIMEOUT_DEFAULT_MS, validateConnection, visibleToolNames, type ConnectionsData } from "./mcp-connections.js";
import type { McpAuthGrants } from "./mcp-auth-grant.js";
import { authPagePath, formUrlsIn, parseMcpAuthPath } from "./mcp-auth-relay.js";
import { buildHeaders, classify } from "./mcp-probe.js";
import { isLegacyConnection, isStdioDef, serverDefIssues } from "./mcp-server-def.js";
import type { ProbeKind } from "./mcp-status.js";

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
  /** 直接起動の宣言（`_meta.ui.resourceUri` と `_meta.ui.entrypoints` の type=global の両方が有る）。 */
  globalEntrypoint: boolean;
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
  /** 渡した form を自動で送る許可の置き場（docs/adr/0002）。無ければ常に手動。 */
  authGrants?: McpAuthGrants;
  clientVersion?: string;
  idleMs?: number;
  maxSessions?: number;
  maxHtmlBytes?: number;
  maxResultBytes?: number;
}

/** Web の利用者の open で、上限に達していて自分の App session も無い。他の持ち主の物は閉じない。 */
export class McpAppCapacityError extends Error {
  constructor() {
    super("同時に開ける App の上限に達している。時間をおいて開き直す");
    this.name = "McpAppCapacityError";
  }
}

export interface McpApps {
  tools(target: McpAppTarget): Promise<McpAppToolsResult>;
  /** caller = Web の利用者（Desktop は省く）。settingsOnly は caller の有る時だけ、かつ必ず true。 */
  open(target: McpAppTarget, toolName: string, settingsOnly?: boolean, caller?: McpAppCaller): Promise<McpAppOpenResult>;
  callTool(input: { appSessionId: string; callId: string; name: string; arguments?: unknown; origin: McpAppCallOrigin }, caller?: McpAppCaller): Promise<McpAppJsonResult>;
  readResource(appSessionId: string, uri: string, caller?: McpAppCaller): Promise<McpAppJsonResult>;
  /** 認証用の form の URL を Web の中継の path にする。その session の道具の結果に在った、この接続の form だけで、1 つの URL に 1 回だけ。他は null（Desktop は常に null）。 */
  authPage(appSessionId: string, url: string, caller?: McpAppCaller, webOrigin?: string): string | null;
  cancel(appSessionId: string, callId: string, caller?: McpAppCaller): boolean;
  close(appSessionId: string, caller?: McpAppCaller): boolean;
  /** Center の終了時。開いている接続を全部閉じる。 */
  closeAll(): void;
  /** 開いている数（試験と診断）。 */
  size(): number;
}

/** まだ渡していない form の URL を覚える数（新しい物だけ）。 */
const MAX_FORMS = 8;
/** 1 つの session で渡せる form の数。使用済みの記録は session が終わるまで捨てないので、達したら以後は渡さない。 */
export const MAX_GIVEN_FORMS = 64;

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
  /** Web の利用者が開いた制限つきの session だけが持つ。screens = 紐付いた画面（query を除いた URI）、forms = 画面専用の道具の結果に在った form の URL（新しい物だけ）、given = 渡し済みの中継の path（session が終わるまで残す）。 */
  web?: { owner: McpAppOwner; entry: string; screens: Set<string>; forms: string[]; given: Set<string>; acts: WebActs };
}

/**
 * 自動の送信（docs/adr/0002）を、今の操作だけに結ぶための記録。count = 道具の呼び出し・中止・form の受け渡しの数、
 * latest = 一番新しい操作の結果に在った form の URL、revoke = 渡した許可の取り消し。
 */
interface WebActs {
  count: number;
  latest: readonly string[];
  revoke?: () => void;
}
/** 次の操作が始まった・session が終わった: 前の操作の許可と、まだ渡していない資格を無くす。 */
function nextAct(s: { web?: { acts: WebActs } }): number {
  const a = s.web?.acts;
  if (!a) return 0;
  a.latest = [];
  a.revoke?.();
  a.revoke = undefined;
  return ++a.count;
}

/** UI resource の URI として開ける形か（`ui://` で始まる）。`mcpAppOpen` の INVALID_URI と直接起動の宣言で同じ検査を使う。 */
const isUiUri = (uri: string): boolean => uri.startsWith("ui://");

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
    // 直接起動の宣言は標準の形だけを読む（非推奨の `_meta["ui/resourceUri"]` だけの道具は対象にしない）
    globalEntrypoint: typeof ui.resourceUri === "string" && isUiUri(ui.resourceUri) && Array.isArray(ui.entrypoints) && ui.entrypoints.some((e) => isRec(e) && e.type === "global"),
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
    nextAct(s);
    clearTimeout(s.timer);
    for (const ac of s.calls.values()) ac.abort();
    s.calls.clear();
    void s.client.close().catch(() => {});
  }

  /**
   * 1 つ開ける様に、上限を超える分を古い物から閉じる。Web の利用者が閉じるのは自分の物だけで、無ければ断る。
   * Desktop は今までどおり、持ち主を問わず古い物から閉じる（Web の利用者が上限まで開いても、Desktop は開ける）。
   */
  function makeRoom(caller: McpAppCaller | undefined, dryRun = false): void {
    while (sessions.size >= maxSessions) {
      const oldest = [...sessions.values()].find((s) => !caller || ownedBy(s.web?.owner, caller));
      if (!oldest) throw new McpAppCapacityError();
      if (dryRun) return;
      drop(oldest);
      note("evict", oldest.target, "CLOSED");
    }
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

  /** 呼び出し元が扱える session。持ち主が違う物は無い物と同じ（期限にも触れない）。 */
  function owned(id: string, caller: McpAppCaller | undefined): AppSession | undefined {
    const s = sessions.get(id);
    return s && ownedBy(s.web?.owner, caller) ? s : undefined;
  }

  /** appSessionId から接続を引く。閉じた・知らない・持ち主の違う ID は CLOSED、設定が変わっていたら閉じて STALE。 */
  function live(id: string, caller: McpAppCaller | undefined): AppSession | "CLOSED" | "STALE" {
    const s = owned(id, caller);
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

    async open(target, toolName, settingsOnly, caller) {
      const r = resolve(target);
      const done = (status: McpAppStatus, tool: McpAppTool | null = null): McpAppOpenResult => {
        note("open", target, status, toolName);
        return { status, appSessionId: null, configHash: r.hash, tool, resource: null };
      };
      const owner = caller && ownerOf(caller);
      // Web の利用者と settingsOnly は必ず組。片方だけ・識別が不正な要求は、先へつながずに断る
      if (caller ? !owner || settingsOnly !== true : settingsOnly === true) return done("FORBIDDEN");
      if (r.status !== "OK") return done(r.status);
      // 断ると分かっている open では、先へつながない（何も閉じない。閉じるのは開ける時だけ）
      makeRoom(caller, true);
      const { connect, fail } = await loadSdk();
      let client: AppClient | undefined;
      let keep = false;
      try {
        client = await connect(r.conn);
        const tools = await listAll(client, r.conn);
        const entry = owner && directEntry(tools);
        if (owner && entry?.name !== toolName) return done("FORBIDDEN");
        const tool = entry ?? tools.find((t) => t.name === toolName);
        if (!tool) return done("NOT_FOUND");
        if (!tool.allowed) return done("FORBIDDEN", tool);
        if (tool.uiResourceUri === null) return done("NO_UI", tool);
        if (!isUiUri(tool.uiResourceUri)) return done("INVALID_URI", tool);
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
        makeRoom(caller);
        const s: AppSession = { id: randomUUID(), target: { ...target }, hash: r.hash, timeoutMs: r.conn.timeoutMs, client, tools: new Map(tools.map((t) => [t.name, t])), calls: new Map() };
        if (owner) s.web = { owner, entry: tool.name, screens: new Set([uiBase(tool.uiResourceUri)].filter((u) => u !== null)), forms: [], given: new Set(), acts: { count: 0, latest: [] } };
        sessions.set(s.id, s);
        touch(s);
        keep = true;
        note("open", target, "OK", toolName);
        return { status: "OK", appSessionId: s.id, configHash: r.hash, tool, resource: { uri: tool.uiResourceUri, mimeType: MCP_APP_MIME, html, meta } };
      } catch (e) {
        if (e instanceof McpAppCapacityError) throw e;
        return done(fail(e).status);
      } finally {
        if (!keep) void client?.close().catch(() => {});
      }
    },

    async callTool({ appSessionId, callId, name, arguments: args, origin }, caller) {
      const s = live(appSessionId, caller);
      if (typeof s === "string") return { status: s, result: null };
      const act = nextAct(s);
      const done = (status: McpAppStatus, result: unknown = null): McpAppJsonResult => {
        note(`call(${origin})`, s.target, status, name);
        return { status, result };
      };
      const tool = s.tools.get(name);
      if (s.web && (!tool || !settingsCallAllowed(s.web.entry, s.web.screens, tool, args, origin))) return done("FORBIDDEN");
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
        // 画面を紐付けるのは、利用者の起点で呼んだ直接起動の道具の結果だけ（docs/adr/0001）
        if (s.web && origin === "USER" && name === s.web.entry) for (const u of linkedScreens(result)) s.web.screens.add(u);
        if (s.web && name !== s.web.entry) {
          const urls = formUrlsIn(result);
          s.web.forms = [...new Set([...s.web.forms, ...urls])].slice(-MAX_FORMS);
          // 待つ間に次の操作が始まっていたら、遅れて届いたこの結果の form は自動にしない
          if (s.web.acts.count === act) s.web.acts.latest = urls;
        }
        return done("OK", result);
      } catch (e) {
        if (ac.signal.aborted) return done(sessions.get(s.id) === s ? "CANCELLED" : "CLOSED");
        return done(fail(e).status);
      } finally {
        if (s.calls.get(callId) === ac) s.calls.delete(callId);
      }
    },

    async readResource(appSessionId, uri, caller) {
      const s = live(appSessionId, caller);
      if (typeof s === "string") return { status: s, result: null };
      if (s.web) {
        const screen = uiBase(uri);
        if (screen === null || !s.web.screens.has(screen)) {
          note("read", s.target, "FORBIDDEN");
          return { status: "FORBIDDEN", result: null };
        }
      }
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

    authPage(appSessionId, url, caller, webOrigin) {
      const s = live(appSessionId, caller);
      if (typeof s === "string" || !s.web) return null;
      const { forms, given, acts } = s.web;
      const auto = acts.latest.includes(url);
      nextAct(s);
      const path = forms.includes(url) ? authPagePath(deps.connections(), s.target, url, webOrigin) : undefined;
      // 同じ form は内部の URL でも公開の URL でも同じ path になるので、path で 1 回だけにする
      const ok = path !== undefined && !given.has(path) && given.size < MAX_GIVEN_FORMS;
      if (ok) {
        given.add(path);
        const form = parseMcpAuthPath(path.slice("/api".length));
        if (auto && form && caller) acts.revoke = deps.authGrants?.give(form, caller);
      }
      // url と path は form の id を含むので log に出さない
      note("auth-page", s.target, ok ? "OK" : "FORBIDDEN");
      return ok ? path : null;
    },

    cancel(appSessionId, callId, caller) {
      const s = owned(appSessionId, caller);
      if (!s) return false;
      nextAct(s);
      const ac = s.calls.get(callId);
      if (!ac) return false;
      // SDK が中止の時に先へ notifications/cancelled を送る
      ac.abort();
      return true;
    },

    close(appSessionId, caller) {
      const s = owned(appSessionId, caller);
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
