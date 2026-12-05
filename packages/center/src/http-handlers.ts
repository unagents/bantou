import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { ATTACHMENT_TYPES, AttachmentError, MAX_ATTACHMENT_BYTES, matchesMagic, mediaType, readBytes, saveAttachment } from "./attachments.js";
import { KEY_KINDS, KEY_PATH, type KeyKind } from "./client-keys.js";
import { clientIdentityOf, setClientIdentity, type ClientIdentity } from "./client-identity.js";
import {
  bearerMatches,
  CORE_PATH,
  EVENTS_PATH,
  GRAPHQL_PATH,
  HOOK_PATH,
  MAX_BODY_BYTES,
  MCP_PATH,
  OWNER_HEADER,
  SESSION_MCP_PATH,
  SESSION_NAME,
  SSE_KEEPALIVE_MS,
  STATUS_LINE_PATH,
} from "./http.js";
import type { HttpContext, RequestInfo } from "./http-context.js";
import { LAUNCHER_HEADER, launcherMatches } from "./launcher.js";
import { createSchemaServer, SCHEMA_MCP_PATH } from "./schema-server.js";

// center の http の口の中身（前の http.ts の startHttpServer の handle）。Nitro の middleware（server/middleware/center.ts）が guard を、
// 各 route（server/routes）が handle* を呼ぶ。状態は要求に付いた HttpContext だけに持つ

/** 口の判定の結果（guard が認証・Host の検査を通した物）。 */
export type CenterRoute =
  | { kind: "mcp"; window: "external"; launcher: boolean }
  | { kind: "mcp"; window: "session"; owner: string }
  | { kind: "schemas" }
  | { kind: "events" }
  | { kind: "graphql" }
  | { kind: "key" }
  | { kind: "session-json"; name: string; label: "statusLine" | "hook" }
  | { kind: "core"; name: string; sub: "output" | "input" | "resize" | "attachments" };

/** HTTP ステータス付きのエラー。 */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

export const rpcError = (res: ServerResponse, status: number, message: string, headers?: Record<string, string>): void =>
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);

const unauthorized = (res: ServerResponse): void => sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });

/** ボディを JSON として読む。上限（MAX_BODY_BYTES）超過は HttpError(413)、不正 JSON は Error。 */
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"]) > MAX_BODY_BYTES) {
      reject(new HttpError(413, "ボディが大きすぎる"));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        // 読むのをやめて捨てる。socket は 413 を返してから閉じる（呼び出し側が connection: close を付ける）
        req.removeAllListeners("data");
        chunks.length = 0;
        reject(new HttpError(413, "ボディが大きすぎる"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("JSON として不正"));
      }
    });
    req.on("error", reject);
  });
}

/** ボディを読む。失敗時は応答済みで undefined を返す（413 は読み捨てて connection: close）。 */
const readBody = async (req: IncomingMessage, res: ServerResponse): Promise<{ body: unknown } | undefined> => {
  try {
    return { body: await readJson(req) };
  } catch (e) {
    if (e instanceof HttpError) {
      rpcError(res, e.status, e.message, { connection: "close" });
    } else {
      rpcError(res, 400, (e as Error).message);
    }
    return undefined;
  }
};

/** loopback の bind の時だけ、Host が自分宛か（未決 #25 の推奨 A）。 */
const hostOk = (ctx: HttpContext, req: IncomingMessage): boolean => !ctx.allowed || ctx.allowed.hosts.includes(req.headers.host ?? "");

/**
 * 外向けの経路の認証: token か、発行済みの client の鍵。通ったら、鍵の種類を request に結び付ける（GraphQL の context が読む）。
 * 今の token は desktop の種類（既存の接続を壊さない。docs/design/approval-via-center.md 8.2）。起動元の鍵（launcher）が合えば、鍵の種類に関わらず desktop。
 */
export const externalAuthOk = (ctx: HttpContext, req: IncomingMessage): boolean => {
  const { opts } = ctx;
  const who: ClientIdentity | undefined = bearerMatches(req.headers.authorization, opts.token)
    ? { kind: "desktop", id: "token" }
    : opts.clientKeys?.identify(req.headers.authorization);
  if (!who) return false;
  setClientIdentity(req, launcherMatches(req.headers[LAUNCHER_HEADER], opts.launcherKey) ? { kind: "desktop", id: "launcher" } : who);
  return true;
};

/**
 * 口の判定と、口ごとの最初の検査（認証・Host）。通れば CenterRoute、通らなければ応答済み（401 / 403 / 404）で undefined。
 * 判定の順と検査の順は前の http.ts の handle と同じ。
 */
export function guard(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, path: string): CenterRoute | undefined {
  const { opts } = ctx;
  if (path === MCP_PATH) {
    if (!externalAuthOk(ctx, req)) return void unauthorized(res);
    return { kind: "mcp", window: "external", launcher: launcherMatches(req.headers[LAUNCHER_HEADER], opts.launcherKey) };
  }
  if (path === SESSION_MCP_PATH && opts.createSessionServer && opts.sessionAuth) {
    // token はその session 名に発行された現在のものだけ通す（外向け token・他 session の token は 401）
    const h = req.headers[OWNER_HEADER];
    const name = Array.isArray(h) ? h[0] : h;
    const auth = req.headers.authorization;
    if (!name || !SESSION_NAME.test(name) || !auth?.startsWith("Bearer ") || !opts.sessionAuth.verify(name, auth.slice("Bearer ".length))) {
      return void unauthorized(res);
    }
    return { kind: "mcp", window: "session", owner: name };
  }
  if (path === SCHEMA_MCP_PATH && opts.schemas) {
    // schema の MCP server（schema-discovery）。Bearer は検査しない（Authorization の有無を問わず通す。protocol 2.2.0）
    if (!hostOk(ctx, req)) return void sendJson(res, 403, { error: "forbidden host" });
    return { kind: "schemas" };
  }
  if (path === EVENTS_PATH && opts.events) {
    if (!externalAuthOk(ctx, req)) return void unauthorized(res);
    if (!hostOk(ctx, req)) return void sendJson(res, 403, { error: "forbidden host" });
    return { kind: "events" };
  }
  if (path === GRAPHQL_PATH && opts.graphql) {
    // 画面（desktop の webview）の fetch の preflight（OPTIONS）は Authorization を載せない。yoga の CORS が答える（中身を返さない）
    if (req.method !== "OPTIONS" && !externalAuthOk(ctx, req)) return void unauthorized(res);
    // /events・core route と同じ（未決 #25 の推奨 A: loopback bind の時だけ Host を検査する）
    if (!hostOk(ctx, req)) return void sendJson(res, 403, { error: "forbidden host" });
    return { kind: "graphql" };
  }
  if (path === KEY_PATH && opts.clientKeys && opts.keyRange) return { kind: "key" };
  const statusLine = opts.onStatusLine && opts.sessionAuth ? STATUS_LINE_PATH.exec(path) : null;
  const hook = opts.onHook && opts.sessionAuth ? HOOK_PATH.exec(path) : null;
  if (statusLine || hook) {
    const name = (statusLine ?? hook)![1];
    // statusLine / hook は session token 認証（外向け token は通さない）
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ") || !opts.sessionAuth!.verify(name, auth.slice("Bearer ".length))) return void unauthorized(res);
    return { kind: "session-json", name, label: statusLine ? "statusLine" : "hook" };
  }
  const core = opts.core ? CORE_PATH.exec(path) : null;
  if (core) {
    if (!externalAuthOk(ctx, req)) return void unauthorized(res);
    if (!hostOk(ctx, req)) return void sendJson(res, 403, { error: "forbidden host" });
    return { kind: "core", name: core[1], sub: core[2] as "output" | "input" | "resize" | "attachments" };
  }
  sendJson(res, 404, { error: "not found" });
  return undefined;
}

/** /mcp・/mcp/session（Streamable HTTP の MCP。MCP session ごとに McpServer と transport を作る）。 */
export async function handleMcp(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, route: Extract<CenterRoute, { kind: "mcp" }>): Promise<void> {
  const { opts, sessions } = ctx;
  const window = route.window;
  const owner = route.window === "session" ? route.owner : undefined;
  const launcher = route.window === "external" ? route.launcher : false;
  const method = req.method ?? "";
  if (method !== "POST" && method !== "GET" && method !== "DELETE") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "GET, POST, DELETE" });
    return;
  }
  const header = req.headers["mcp-session-id"];
  const sid = Array.isArray(header) ? header[0] : header;

  if (sid) {
    const s = sessions.get(sid);
    // 起動元の MCP session は起動元の鍵を付けた呼び出しだけが使える（鍵の無い呼び出しが session id だけで起動元の口を使えない）
    if (!s || s.window !== window || s.owner !== owner || (s.launcher === true) !== launcher) {
      rpcError(res, 404, "session が存在しない");
      return;
    }
    s.inflight++;
    s.lastActive = Date.now();
    res.once("close", () => {
      s.inflight--;
      s.lastActive = Date.now();
    });
    if (method === "POST") {
      const r = await readBody(req, res);
      if (!r) return;
      await s.transport.handleRequest(req, res, r.body);
    } else {
      await s.transport.handleRequest(req, res);
    }
    return;
  }

  // session 無し: initialize の POST のみ新規 session を作る
  if (method !== "POST") {
    rpcError(res, 400, "mcp-session-id ヘッダが必要");
    return;
  }
  const r = await readBody(req, res);
  if (!r) return;
  if (!isInitializeRequest(r.body)) {
    rpcError(res, 400, "session 無しで受け付けるのは initialize のみ");
    return;
  }
  if (sessions.size + ctx.pending >= ctx.maxSessions) {
    rpcError(res, 503, `session 数が上限 (${ctx.maxSessions}) に達している`, { "retry-after": "30" });
    return;
  }
  ctx.pending++;
  try {
    const server = window === "session" ? opts.createSessionServer!(owner!) : opts.createServer(launcher);
    const allowed = ctx.allowed;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      // DNS rebinding 対策: Host（ポート込み）と、Origin があればそれも自分宛のものだけ通す
      ...(allowed ? { enableDnsRebindingProtection: true, allowedHosts: allowed.hosts, allowedOrigins: allowed.origins } : {}),
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, server, window, ...(owner ? { owner } : {}), ...(launcher ? { launcher } : {}), lastActive: Date.now(), inflight: 0 });
        opts.log(`MCP session 開始: ${id} (計 ${sessions.size})`);
      },
    });
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id && sessions.delete(id)) opts.log(`MCP session 終了: ${id} (計 ${sessions.size})`);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, r.body);
  } finally {
    ctx.pending--;
  }
}

/** /mcp/schemas（schema の MCP server。session 無し・JSON 応答の POST だけ）。 */
export async function handleSchemas(ctx: HttpContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
    return;
  }
  const r = await readBody(req, res);
  if (!r) return;
  const server = createSchemaServer(ctx.opts.schemas!);
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  res.once("close", () => {
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, r.body);
}

/** GET /events（session の増減・認証状態の変化の SSE。node の res に直に書く）。 */
export async function handleEvents(ctx: HttpContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const events = ctx.opts.events!;
  if (req.method !== "GET") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "GET" });
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.flushHeaders();
  res.write("event: sessions\ndata: {}\n\n");
  const unsub = events.subscribe((ev) => {
    if (!res.writableEnded) res.write(`event: sessions\ndata: ${JSON.stringify(ev)}\n\n`);
  });
  const unsubMessage = events.subscribeMessage((m) => {
    if (!res.writableEnded) res.write(`event: session-message\ndata: ${JSON.stringify(m)}\n\n`);
  });
  const ka = setInterval(() => {
    if (!res.writableEnded) res.write(": ka\n\n");
  }, ctx.opts.keepAliveMs ?? SSE_KEEPALIVE_MS);
  ka.unref();
  res.once("close", () => {
    unsub();
    unsubMessage();
    clearInterval(ka);
  });
}

/** /graphql（graphql-yoga の handleNodeRequestAndResponse へ。`//graphql`・`/graphql/` も受けるので、正規化した path を yoga に見せる）。 */
export async function handleGraphql(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, info: RequestInfo): Promise<void> {
  req.url = info.query ? `${GRAPHQL_PATH}?${info.query}` : GRAPHQL_PATH;
  await ctx.opts.graphql!(req, res);
}

/** 鍵を取る接続の body から鍵の種類を読む。body が無ければ desktop（今の呼び方のまま）。不正なら undefined（400 を返し済み）。 */
const readKeyKind = async (req: IncomingMessage, res: ServerResponse): Promise<KeyKind | undefined> => {
  // 技術上の上限（鍵の種類を言う小さな JSON だけを読む。設計の数値ではない。approval-via-center.md 8.2）。超えたら読むのをやめて 413（readJson と同じ扱い）
  const chunks = await new Promise<Buffer[] | undefined>((resolve, reject) => {
    const acc: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 1024) {
        req.removeAllListeners("data");
        resolve(undefined);
        return;
      }
      acc.push(c);
    });
    req.on("end", () => resolve(acc));
    req.on("error", reject);
  });
  if (!chunks) {
    sendJson(res, 413, { error: "ボディが大きすぎる" }, { connection: "close" });
    return undefined;
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text === "") return "desktop";
  try {
    const kind = (JSON.parse(text) as { kind?: unknown }).kind;
    if (kind === undefined) return "desktop";
    if (typeof kind === "string" && (KEY_KINDS as readonly string[]).includes(kind)) return kind as KeyKind;
  } catch {
    // 下で 400
  }
  sendJson(res, 400, { error: `kind は ${KEY_KINDS.join(" / ")} のいずれか` });
  return undefined;
};

/** POST /auth/key（鍵を取る接続。認証なし）。接続元が設定した IP の範囲に入る時だけ鍵を渡す。 */
export async function handleKeyIssue(ctx: HttpContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { opts } = ctx;
  const log = opts.log;
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
    return;
  }
  if (!hostOk(ctx, req)) {
    sendJson(res, 403, { error: "forbidden host" });
    return;
  }
  const remote = req.socket.remoteAddress;
  const inRange = opts.keyRange!(remote);
  // 範囲の外で Authorization が無い呼び出しは、body を読まずに今までどおり 403
  if (!inRange && !req.headers.authorization) {
    log(`鍵を渡さない: 接続元 ${remote ?? "?"} は設定した IP の範囲の外`);
    sendJson(res, 403, { error: "forbidden" });
    return;
  }
  const kind = await readKeyKind(req, res);
  if (!kind) return;
  if (!inRange) {
    // 範囲の外でも、desktop の種類で認証済みの呼び出し（今の token・desktop の鍵・起動元）には、権限の低い mcp の鍵だけ渡す
    // （範囲が空の sidecar の形でも desktop が MCP 用の snippet の鍵を得られる。何も広げず、利用者の操作も足さない。approval-via-center.md 8.2）
    if (kind === "mcp" && externalAuthOk(ctx, req) && clientIdentityOf(req)?.kind === "desktop") {
      // 下で発行する
    } else {
      log(`鍵を渡さない: 接続元 ${remote ?? "?"} は設定した IP の範囲の外`);
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
  }
  const key = await opts.clientKeys!.issue(kind);
  log(`鍵を渡した: 接続元 ${remote ?? "?"} 種類=${kind}`);
  sendJson(res, 200, { key, kind }, { "cache-control": "no-store" });
}

/** POST /sessions/<name>/{status-line,hook}（認証は guard で済み）。 */
export async function handleSessionJson(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, route: Extract<CenterRoute, { kind: "session-json" }>): Promise<void> {
  const { name, label } = route;
  const { log } = ctx.opts;
  const sink = label === "statusLine" ? ctx.opts.onStatusLine! : ctx.opts.onHook!;
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
    return;
  }
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (e) {
    if (e instanceof HttpError) {
      sendJson(res, e.status, { error: e.message }, { connection: "close" });
    } else {
      log(`${label} の JSON が不正: session=${name}`);
      sendJson(res, 400, { error: (e as Error).message });
    }
    return;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    log(`${label} の JSON が object でない: session=${name}`);
    sendJson(res, 400, { error: "JSON object が必要" });
    return;
  }
  sink(name, body);
  res.writeHead(204);
  res.end();
}

/** 画像の添付（認証済み・session 確認済み）。本文はログに残さない。 */
async function handleAttachment(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, name: string): Promise<void> {
  const { opts } = ctx;
  const log = opts.log;
  const refuse = (status: number, reason: string, headers: Record<string, string> = {}): void => {
    log(`添付を拒否: session=${name} reason=${reason}`);
    sendJson(res, status, { error: reason }, headers);
  };
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
    return;
  }
  if (!opts.workspace) {
    refuse(409, "center に workspace が無い（config の workspace を設定する）");
    return;
  }
  const raw = req.headers["content-type"];
  const type = mediaType(Array.isArray(raw) ? raw[0] : raw);
  if (!ATTACHMENT_TYPES[type]) {
    refuse(415, `未対応の型: ${type || "(なし)"}（png / jpeg / gif / webp のみ）`, { connection: "close" });
    return;
  }
  try {
    const body = await readBytes(req, MAX_ATTACHMENT_BYTES);
    if (body.length === 0) {
      refuse(400, "本文が空");
      return;
    }
    if (!matchesMagic(type, body)) {
      refuse(415, `中身が ${type} の画像でない`);
      return;
    }
    const saved = await saveAttachment({ workspace: opts.workspace, session: name, type, body });
    log(`添付を保存: session=${name} bytes=${saved.bytes} path=${saved.path}`);
    sendJson(res, 201, saved);
  } catch (e) {
    if (e instanceof AttachmentError) {
      refuse(e.status, e.message, e.status === 413 ? { connection: "close" } : {});
    } else {
      log(`添付の保存失敗: session=${name} ${e instanceof Error ? e.message : String(e)}`);
      sendJson(res, 500, { error: "保存に失敗した" });
    }
  }
}

/** /sessions/<name>/{output,input,resize,attachments}（core の SSE / 入力 / サイズ変更 / 添付。認証・Host は guard で済み）。 */
export async function handleCore(ctx: HttpContext, req: IncomingMessage, res: ServerResponse, route: Extract<CenterRoute, { kind: "core" }>, query: string): Promise<void> {
  const core = ctx.opts.core!;
  const { name, sub: kind } = route;
  const method = req.method ?? "";
  if (!core.has(name)) {
    sendJson(res, 404, { error: "未定義の session" });
    return;
  }
  if (kind === "attachments") {
    await handleAttachment(ctx, req, res, name);
    return;
  }
  if (kind === "output") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "method not allowed" }, { allow: "GET" });
      return;
    }
    // 続きの位置: Last-Event-ID（再接続で自動付与）が先、無ければ ?after=
    const parseId = (v: string | null | undefined): number | undefined => (v !== null && v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined);
    const lei = req.headers["last-event-id"];
    const after = parseId(Array.isArray(lei) ? lei[0] : lei) ?? parseId(new URLSearchParams(query).get("after"));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.flushHeaders();
    let ka: NodeJS.Timeout | null = null;
    const unsub = core.subscribe(name, after, (ev) => {
      if (res.writableEnded) return;
      if (ev.type === "reset") res.write("event: reset\ndata: {}\n\n");
      else if (ev.type === "chunk") res.write(`id: ${ev.id}\nevent: output\ndata: ${ev.data.toString("base64")}\n\n`);
      else {
        if (ka) clearInterval(ka);
        res.end();
      }
    });
    if (!unsub) {
      res.end();
      return;
    }
    ka = setInterval(() => {
      if (!res.writableEnded) res.write(": ka\n\n");
    }, ctx.opts.keepAliveMs ?? SSE_KEEPALIVE_MS);
    ka.unref();
    res.once("close", () => {
      unsub();
      if (ka) clearInterval(ka);
    });
    return;
  }
  if (method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
    return;
  }
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (e) {
    sendJson(res, e instanceof HttpError ? e.status : 400, { error: (e as Error).message }, e instanceof HttpError ? { connection: "close" } : {});
    return;
  }
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (kind === "input") {
    if (typeof b.data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.data)) {
      sendJson(res, 400, { error: "data は base64 文字列" });
      return;
    }
    if (!core.input(name, Buffer.from(b.data, "base64"))) {
      sendJson(res, 409, { error: "session が実行中でない" });
      return;
    }
  } else {
    const ok = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1000;
    if (!ok(b.cols) || !ok(b.rows)) {
      sendJson(res, 400, { error: "cols / rows は 1〜1000 の整数" });
      return;
    }
    if (!core.resize(name, b.cols, b.rows)) {
      sendJson(res, 409, { error: "session が実行中でない" });
      return;
    }
  }
  res.writeHead(204);
  res.end();
}
