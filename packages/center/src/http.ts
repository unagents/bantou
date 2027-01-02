import { CONVERSATION_VIEW_NOTICE } from "./conversation-compat.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { attachConnGuard, type ConnGuardOptions } from "./conn-guard.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { KEY_KINDS, KEY_PATH, type ClientKeys, type KeyKind } from "./client-keys.js";
import { clientIdentityOf, setClientIdentity, type ClientIdentity } from "./client-identity.js";
import { WEB_SUBJECT_HEADER, webSubjectOf } from "./mcp-app-settings.js";
import { WEB_NAVIGATION_HEADER, WEB_NAVIGATION_VALUE } from "./mcp-auth-grant.js";
import { MCP_AUTH_PREFIX, mcpAuthMethodNotAllowed, mcpAuthNotFound, mcpAuthRefused, parseMcpAuthPath, type McpAuthRelay, type McpAuthReply } from "./mcp-auth-relay.js";
import { LAUNCHER_HEADER, launcherMatches } from "./launcher.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { MIN_TOKEN_LEN } from "./config.js";
import { createSchemaServer, SCHEMA_MCP_PATH, type SchemaSource } from "./schema-server.js";
import type { Core } from "./core.js";
import type { EventHub } from "./events.js";
import type { SessionTokens } from "./session-auth.js";
import { attachWorkerWs, type WorkerTracker } from "./worker-ws.js";
import type { Logger } from "./log.js";
import { ATTACHMENT_TYPES, AttachmentError, MAX_ATTACHMENT_BYTES, matchesMagic, mediaType, readBytes, readSavedAttachment, saveAttachment } from "./attachments.js";

export const MCP_PATH = "/mcp";
/** session（master-cap）向けの MCP 窓口。認証は session ごとの使い捨て token + header X-Bantou-Session。 */
export const EVENTS_PATH = "/events";
export const SESSION_MCP_PATH = "/mcp/session";
/** GraphQL の endpoint（graphql/server.ts）。認証は token か client の鍵（client-keys.ts）。 */
export const GRAPHQL_PATH = "/graphql";
/** 統括の道具だけを出す口。割り当てた session にだけ（呼び出しの度に判定）。認証は /mcp/session と同じ session token。 */
const OWNER_HEADER = "x-bantou-session";
const SESSION_NAME = /^[A-Za-z0-9_-]+$/;
/** core の SSE に流す keep-alive コメントの間隔。 */
export const SSE_KEEPALIVE_MS = 15_000;
/** 重複スラッシュを 1 つにし、末尾の / を除く（`//mcp`・`/mcp/` を `/mcp` として扱う）。 */
export function normalizePath(p: string): string {
  const q = p.replace(/\/{2,}/g, "/");
  return q.length > 1 && q.endsWith("/") ? q.slice(0, -1) : q;
}

const STATUS_LINE_PATH = /^\/sessions\/([A-Za-z0-9_-]+)\/status-line$/;
/** 一時チャット（sub）の PreToolUse hook の関門。認証は sub の token（handleGate）。 */
export const TEMP_GATE_PATH = "/temp-gate";
const HOOK_PATH = /^\/sessions\/([A-Za-z0-9_-]+)\/hook$/;
const CORE_PATH = /^\/sessions\/([A-Za-z0-9_-]+)\/(output|input|resize|attachments)(?:\/([^/]+))?$/;
/** POST ボディの上限。 */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** リクエストが無いまま放置された session を閉じるまでの時間（30 分）。 */
export const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
/** 同時に保持する session 数の上限。超えたら新規 initialize を 503 で断る。 */
export const MAX_SESSIONS = 32;
/** 放置 session の掃除間隔。 */
const SWEEP_INTERVAL_MS = 60 * 1000;

export interface HttpHandle {
  /** 実際に待ち受けているポート（port 0 指定時の確認用）。 */
  port: number;
  /** http server と全 MCP session を閉じる。 */
  close(): Promise<void>;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  /** どの窓口で作った MCP session か（別の窓口からは使えない）。 */
  window: "external" | "session";
  /** session 窓口の呼び出し元 session 名。 */
  owner?: string;
  /** 外向けの窓口で、center を起動した所（launcher.ts）が作った MCP session か。 */
  launcher?: boolean;
  /** session 窓口: つないだ時の owner の起動の世代（SessionTokens.generation）。 */
  gen?: number;
  /** 最後にリクエストを受けた／処理が終わった時刻。 */
  lastActive: number;
  /** 処理中のリクエスト数（開きっぱなしの SSE ストリームを含む）。 */
  inflight: number;
}

/** HTTP ステータス付きのエラー。 */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** wildcard bind か（どのホスト名宛でも受ける待受）。 */
const isWildcard = (bind: string): boolean => bind === "" || bind === "0.0.0.0" || bind === "::";

/** loopback だけに待ち受ける bind か。 */
const isLoopback = (bind: string): boolean => ["127.0.0.1", "localhost", "::1", "[::1]"].includes(bind);

/**
 * DNS rebinding 対策で許可する Host ヘッダ値と Origin。bind が wildcard 以外ならその名前も許可する。
 * loopback 以外に bind する時は別ホストから届く前提なので、Host / Origin の絞り込みはせず null を返す（Bearer token で守る）。
 */
export function allowedHostsFor(bind: string, port: number): { hosts: string[]; origins: string[] } | null {
  if (!isLoopback(bind)) return null;
  const names = ["127.0.0.1", "localhost", "[::1]"];
  if (!isWildcard(bind)) names.push(bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind);
  const hosts = [...new Set(names)].map((n) => `${n}:${port}`);
  return { hosts, origins: hosts.map((h) => `http://${h}`) };
}

/** Authorization ヘッダが `Bearer <token>` で token と一致するか（定時間比較）。 */
export function bearerMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(header.slice("Bearer ".length)), digest(token));
}

/** 応答本文から理由を取り出す（JSON は error / error.message、他は先頭 200 文字、本文が無ければ statusMessage）。 */
const httpReason = (body: string, statusMessage: string): string => {
  let text = body;
  try {
    const j = JSON.parse(body) as { error?: unknown };
    if (typeof j.error === "string") text = j.error;
    else if (j.error && typeof (j.error as { message?: unknown }).message === "string") text = (j.error as { message: string }).message;
  } catch {
    // JSON でなければ本文そのまま
  }
  text = text.replace(/\s+/g, " ").trim().slice(0, 200);
  return text || statusMessage || "(no reason)";
};

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const rpcError = (res: ServerResponse, status: number, message: string, headers?: Record<string, string>): void =>
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);

/** ボディを JSON として読む。上限超過は HttpError(413)、不正 JSON は Error。 */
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

/**
 * Streamable HTTP で MCP を提供する（`/mcp`、`Authorization: Bearer <token>` 必須）。
 * McpServer は transport を 1 つしか持てないので、MCP session ごとに McpServer と transport を作る。
 */
export async function startHttpServer(opts: {
  /** /mcp 用の MCP server。launcher = 呼び出し元が center を起動した所（header の鍵が launcherKey と一致。launcher.ts）。 */
  createServer: (launcher?: boolean) => McpServer;
  /** center を起動した所の鍵（launcher.ts）。省略時は /mcp の呼び出し元を起動元として扱わない。 */
  launcherKey?: string;
  /** /mcp/session 用の MCP server。owner = 認証済みの呼び出し元 session 名。省略時は /mcp/session を提供しない。 */
  createSessionServer?: (owner: string) => McpServer;
  /** /mcp/session の認証（session ごとの使い捨て token）。createSessionServer と一緒に渡す。 */
  sessionAuth?: SessionTokens;
  /** pty 出力の core。渡すと /sessions/<name>/{output,input,resize} を外向け token で提供する。 */
  core?: Core;
  /** 会話の表示の session か（C3）。渡すと、その session の input・resize は 409、output は案内の 1 行を流して閉じ、attachments は core に無くても受ける。 */
  isConversation?: (name: string) => boolean;
  /** 添付画像の置き場所の親（<workspace>/<session 名>/attachments/）。省略時、添付は 409 で断る。 */
  workspace?: string;
  /** session の claude の statusLine が渡した JSON（POST /sessions/<name>/status-line、session token 認証）。渡すと提供する。sessionAuth と一緒に渡す。 */
  onStatusLine?: (name: string, payload: unknown) => void;
  /** session の claude の hook が渡した JSON（POST /sessions/<name>/hook、session token 認証）。渡すと提供する。sessionAuth と一緒に渡す。 */
  onHook?: (name: string, payload: unknown) => void;
  /** 一時チャットの関門（POST /temp-gate）。渡すと提供する。認証は handler（sub の token だけ通す。main の token は 401）。 */
  tempGate?: (req: { session: string | undefined; authorization: string | undefined; body: string }) => { status: number; json: unknown };
  /** guardrail の schema 定義の元。渡すと SCHEMA_MCP_PATH（schema の MCP server。stateless・JSON 応答の POST だけ。Bearer の検査は無い: Authorization の有無を問わず通す。protocol 2.2.0）を提供する。 */
  schemas?: SchemaSource;
  /** セッション増減の通知。渡すと GET /events（外向け token）を提供する。 */
  events?: EventHub;
  /** 渡すと worker の ws の口（WORKER_WS_PATH。認証は token の query）を提供し、受けた書き込みをここへ記録する。 */
  workerTracker?: WorkerTracker;
  /** GraphQL の handler（graphql/server.ts）。渡すと POST・GET /graphql を外向け token で提供する（subscription は SSE）。 */
  graphql?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** 登録済みの MCP 接続の認証用の page の中継（mcp-auth-relay.ts、#286）。渡すと GET /mcp-auth/... を外向け token で提供する。 */
  mcpAuth?: McpAuthRelay;
  /** client の鍵（client-keys.ts）。渡すと、外向けの経路（/mcp・/events・/graphql・core route）は token に加えて発行済みの鍵も通す。 */
  clientKeys?: ClientKeys;
  /** 鍵を渡してよい接続元か（client-keys.ts の createRangeCheck）。clientKeys と一緒に渡すと POST KEY_PATH を提供する。 */
  keyRange?: (remote: string | undefined) => boolean;
  /** SSE の keep-alive 間隔（テスト用）。 */
  keepAliveMs?: number;
  /** 外向けの接続の守り（conn-guard.ts）。既定の値で常に有効。 */
  connGuard?: ConnGuardOptions;
  port: number;
  bind: string;
  /** Bearer token（MIN_TOKEN_LEN 文字以上）。合わない・無いリクエストは 401。 */
  token: string;
  log: Logger;
  /** 放置 session を閉じるまでの時間。 */
  sessionIdleTtlMs?: number;
  /** 放置 session の掃除間隔。 */
  sweepIntervalMs?: number;
  /** 同時 session 数の上限。 */
  maxSessions?: number;
}): Promise<HttpHandle> {
  const { log, token } = opts;
  if (token.length < MIN_TOKEN_LEN) throw new Error(`token は ${MIN_TOKEN_LEN} 文字以上が必要`);
  const idleTtlMs = opts.sessionIdleTtlMs ?? SESSION_IDLE_TTL_MS;
  const maxSessions = opts.maxSessions ?? MAX_SESSIONS;
  const sessions = new Map<string, Session>();
  /** initialize 処理中（まだ sessions に入っていない）の数。上限判定に含める。 */
  let pending = 0;
  let capacityLogged = false;
  let allowed = allowedHostsFor(opts.bind, opts.port);

  /**
   * 外向けの経路の認証: token か、発行済みの client の鍵。通ったら、鍵の種類を request に結び付ける（GraphQL の context が読む）。
   * 今の token は desktop の種類（既存の接続を壊さない。docs/design/approval-via-center.md 8.2）。起動元の鍵（launcher）が合えば、鍵の種類に関わらず desktop。
   */
  const externalAuthOk = (req: IncomingMessage): boolean => {
    const who: ClientIdentity | undefined = bearerMatches(req.headers.authorization, token)
      ? { kind: "desktop", id: "token" }
      : opts.clientKeys?.identify(req.headers.authorization);
    if (!who) return false;
    setClientIdentity(req, launcherMatches(req.headers[LAUNCHER_HEADER], opts.launcherKey) ? { kind: "desktop", id: "launcher" } : who);
    return true;
  };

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

  /** 鍵を取る接続（認証なし）。接続元が設定した IP の範囲に入る時だけ鍵を渡す。 */
  const handleKeyIssue = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
      return;
    }
    if (allowed && !allowed.hosts.includes(req.headers.host ?? "")) {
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
      if (kind === "mcp" && externalAuthOk(req) && clientIdentityOf(req)?.kind === "desktop") {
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
  };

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

  const closeSession = async (id: string, s: Session, reason: string): Promise<void> => {
    if (!sessions.delete(id)) return;
    log(`MCP session 終了: ${id} (${reason}, 計 ${sessions.size})`);
    await s.server.close().catch(() => {});
  };

  /** session の process が終わった・起こし直された: その session の鍵でつないだ、upTo 以下の世代の接続を閉じる（新しい process の接続は閉じない）。 */
  const unsubscribeTokens = opts.sessionAuth?.subscribe((name, upTo) => {
    for (const [id, s] of [...sessions]) {
      if (s.window === "session" && s.owner === name && (s.gen ?? 0) <= upTo) void closeSession(id, s, `session の process が終わった（世代 ${s.gen ?? 0}）`);
    }
  });

  /** 上限に当たった時の空け方: 終わった session の接続 → 一番古く使われていない session の接続。session でない client の接続は閉じない。空けられたら true。 */
  const makeRoom = (): boolean => {
    if (!capacityLogged) {
      capacityLogged = true;
      log(`MCP session 数が上限 (${maxSessions}) に達した。終わった session・古い session の接続から閉じて空ける`);
    }
    const cands = [...sessions].filter(([, s]) => s.window === "session" && s.inflight === 0);
    const ended = cands.filter(([, s]) => !(opts.sessionAuth?.has(s.owner ?? "") || opts.sessionAuth?.hasSub(s.owner ?? "")));
    const pool = ended.length > 0 ? ended : cands;
    if (pool.length === 0) return false;
    pool.sort((a, b) => a[1].lastActive - b[1].lastActive);
    const [id, s] = pool[0];
    void closeSession(id, s, ended.length > 0 ? "上限: 終わった session の接続" : "上限: 一番古く使われていない接続");
    return true;
  };

  /** 画像の添付（認証済み・session 確認済み）。本文はログに残さない。 */
  const handleAttachment = async (req: IncomingMessage, res: ServerResponse, name: string): Promise<void> => {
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
  };

  /** 保存済みの画像 1 枚を返す（認証済み・session 確認済み）。その session の attachments 直下の画像だけ。 */
  const handleAttachmentRead = async (req: IncomingMessage, res: ServerResponse, name: string, file: string): Promise<void> => {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "method not allowed" }, { allow: "GET" });
      return;
    }
    if (!opts.workspace) {
      sendJson(res, 409, { error: "center に workspace が無い" });
      return;
    }
    const got = await readSavedAttachment({ workspace: opts.workspace, session: name, file });
    if (!got) {
      sendJson(res, 404, { error: "無い" });
      return;
    }
    res.writeHead(200, { "content-type": got.type, "content-length": got.body.length, "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" });
    res.end(got.body);
  };

  /** statusLine / hook の JSON の受信（session token 認証。外向け token は通さない）。 */
  const handleSessionJson = async (
    req: IncomingMessage,
    res: ServerResponse,
    name: string,
    label: string,
    sink: (name: string, payload: unknown) => void,
  ): Promise<void> => {
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ") || !opts.sessionAuth!.verify(name, auth.slice("Bearer ".length))) {
      sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      return;
    }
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
  };

  /** core の SSE / 入力 / サイズ変更（認証済み）。 */
  const handleCore = async (
    req: IncomingMessage,
    res: ServerResponse,
    name: string,
    kind: "output" | "input" | "resize" | "attachments",
    query: string,
    file?: string,
  ): Promise<void> => {
    const method = req.method ?? "";
    if (kind === "attachments") {
      // 添付は会話の道の物。印の無い session は前と同じく core に在る時だけ
      if (!opts.isConversation?.(name) && !opts.core?.has(name)) {
        sendJson(res, 404, { error: "未定義の session" });
        return;
      }
      if (file !== undefined) await handleAttachmentRead(req, res, name, file);
      else await handleAttachment(req, res, name);
      return;
    }
    if (file !== undefined) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    // E2-1: 端末の口はどの session にも案内の 1 行だけを返す（古い client が失敗で止まらない様に）
    if (kind === "output") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "method not allowed" }, { allow: "GET" });
        return;
      }
      // R35 M2: 案内を 1 つ送った後も stream を開いたままにする（閉じると古い client はつなぎ直し、1 秒ごとに案内を書き続ける）。
      // 途切れた後のつなぎ直し（Last-Event-ID: 0 = 案内を受け取り済み）には案内を書き直さない。
      const lei = req.headers["last-event-id"];
      const seen = (Array.isArray(lei) ? lei[0] : lei) === "0";
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.flushHeaders();
      if (!seen) res.write(`id: 0\nevent: output\ndata: ${Buffer.from(CONVERSATION_VIEW_NOTICE + "\r\n").toString("base64")}\n\n`);
      const nka = setInterval(() => {
        if (!res.writableEnded) res.write(": ka\n\n");
      }, opts.keepAliveMs ?? SSE_KEEPALIVE_MS);
      nka.unref();
      res.once("close", () => clearInterval(nka));
      return;
    }
    if (method !== "POST") {
      sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
      return;
    }
    // input・resize: 本文は読み捨てて、web の route と同じ {ok:false, notice} を 200 で返す
    req.resume();
    sendJson(res, 200, { ok: false, notice: CONVERSATION_VIEW_NOTICE });
  };

  /** 認証用の page の中継（#286）。Web の backend（desktop の種類の認証）だけが使う。path は正規化しない生の形で見る。 */
  const handleMcpAuth = async (req: IncomingMessage, res: ServerResponse, rawPath: string, relay: McpAuthRelay): Promise<void> => {
    if (!externalAuthOk(req)) {
      sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      return;
    }
    if (clientIdentityOf(req)?.kind !== "desktop" || (allowed && !allowed.hosts.includes(req.headers.host ?? ""))) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    const url = req.url ?? "";
    const q = url.indexOf("?");
    const route = parseMcpAuthPath(rawPath);
    let r: McpAuthReply;
    if (req.method !== "GET") r = mcpAuthMethodNotAllowed();
    else if (!route) r = mcpAuthNotFound();
    else {
      const mark = req.headers[WEB_NAVIGATION_HEADER];
      const subject = mark === WEB_NAVIGATION_VALUE ? webSubjectOf(req.headers[WEB_SUBJECT_HEADER]) : undefined;
      if (mark !== undefined && !subject) r = mcpAuthRefused();
      else r = await relay(route, q < 0 ? "" : url.slice(q + 1), subject ? { key: clientIdentityOf(req)?.id ?? null, subject } : undefined);
    }
    if (res.destroyed) return;
    res.writeHead(r.status, r.headers);
    res.end(r.body);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const [rawPath, query = ""] = (req.url ?? "").split("?", 2);
    const path = normalizePath(rawPath);
    if (opts.mcpAuth && rawPath.startsWith(MCP_AUTH_PREFIX)) {
      await handleMcpAuth(req, res, rawPath, opts.mcpAuth);
      return;
    }
    const coreMatch = opts.core ? CORE_PATH.exec(path) : null;
    const statusLineMatch = opts.onStatusLine && opts.sessionAuth ? STATUS_LINE_PATH.exec(path) : null;
    const hookMatch = opts.onHook && opts.sessionAuth ? HOOK_PATH.exec(path) : null;
    let window: "external" | "session";
    let owner: string | undefined;
    let launcher = false;
    if (path === MCP_PATH) {
      window = "external";
      if (!externalAuthOk(req)) {
        sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
        return;
      }
      launcher = launcherMatches(req.headers[LAUNCHER_HEADER], opts.launcherKey);
    } else if (path === SESSION_MCP_PATH && opts.createSessionServer && opts.sessionAuth) {
      window = "session";
      // token はその session 名に発行された現在のものだけ通す（外向け token・他 session の token は 401）
      const h = req.headers[OWNER_HEADER];
      const name = Array.isArray(h) ? h[0] : h;
      const auth = req.headers.authorization;
      // 一時チャット（sub）の鍵 `<session>#temp` は SESSION_NAME に合わない。役割は authenticate が決める（sub の表 / main の表）
      if (!name || !auth?.startsWith("Bearer ") || !opts.sessionAuth.authenticate(name, auth.slice("Bearer ".length))) {
        sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
        return;
      }
      owner = name;
    } else if (path === SCHEMA_MCP_PATH && opts.schemas) {
      // schema の MCP server（schema-discovery）。session 無し・JSON 応答の POST だけ。Bearer は検査しない（Authorization の有無を問わず通す。protocol 2.2.0）
      if (allowed && !allowed.hosts.includes(req.headers.host ?? "")) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
        return;
      }
      const r = await readBody(req, res);
      if (!r) return;
      const server = createSchemaServer(opts.schemas);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      res.once("close", () => {
        void transport.close().catch(() => {});
        void server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, r.body);
      return;
    } else if (path === EVENTS_PATH && opts.events) {
      if (!externalAuthOk(req)) {
        sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
        return;
      }
      if (allowed && !allowed.hosts.includes(req.headers.host ?? "")) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "method not allowed" }, { allow: "GET" });
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      res.flushHeaders();
      res.write("event: sessions\ndata: {}\n\n");
      const unsub = opts.events.subscribe((ev) => {
        if (!res.writableEnded) res.write(`event: sessions\ndata: ${JSON.stringify(ev)}\n\n`);
      });
      const unsubMessage = opts.events.subscribeMessage((m) => {
        if (!res.writableEnded) res.write(`event: session-message\ndata: ${JSON.stringify(m)}\n\n`);
      });
      const ka = setInterval(() => {
        if (!res.writableEnded) res.write(": ka\n\n");
      }, opts.keepAliveMs ?? SSE_KEEPALIVE_MS);
      ka.unref();
      res.once("close", () => {
        unsub();
        unsubMessage();
        clearInterval(ka);
      });
      return;
    } else if (path === GRAPHQL_PATH && opts.graphql) {
      // 画面（desktop の webview）の fetch の preflight（OPTIONS）は Authorization を載せない。yoga の CORS が答える（中身を返さない）
      const preflight = req.method === "OPTIONS";
      if (!preflight && !externalAuthOk(req)) {
        sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
        return;
      }
      // /events・core route と同じ（未決 #25 の推奨 A: loopback bind の時だけ Host を検査する）
      if (allowed && !allowed.hosts.includes(req.headers.host ?? "")) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
      // `//graphql`・`/graphql/` も受けるので、正規化した path を yoga に見せる
      req.url = query ? `${GRAPHQL_PATH}?${query}` : GRAPHQL_PATH;
      await opts.graphql(req, res);
      return;
    } else if (path === KEY_PATH && opts.clientKeys && opts.keyRange) {
      await handleKeyIssue(req, res);
      return;
    } else if (statusLineMatch) {
      await handleSessionJson(req, res, statusLineMatch[1], "statusLine", opts.onStatusLine!);
      return;
    } else if (path === TEMP_GATE_PATH && opts.tempGate) {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method not allowed" }, { allow: "POST" });
        return;
      }
      const r = await readBody(req, res);
      if (!r) return;
      const h = req.headers["x-bantou-session"];
      const out = opts.tempGate({ session: Array.isArray(h) ? h[0] : h, authorization: req.headers.authorization, body: JSON.stringify(r.body) });
      sendJson(res, out.status, out.json, { "cache-control": "no-store" });
      return;
    } else if (hookMatch) {
      await handleSessionJson(req, res, hookMatch[1], "hook", opts.onHook!);
      return;
    } else if (coreMatch) {
      if (!externalAuthOk(req)) {
        sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
        return;
      }
      if (allowed && !allowed.hosts.includes(req.headers.host ?? "")) {
        sendJson(res, 403, { error: "forbidden host" });
        return;
      }
      await handleCore(req, res, coreMatch[1], coreMatch[2] as "output" | "input" | "resize" | "attachments", query, coreMatch[3]);
      return;
    } else {
      sendJson(res, 404, { error: "not found" });
      return;
    }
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
    while (sessions.size + pending >= maxSessions && window === "session" && makeRoom()) { /* 空くまで */ }
    if (sessions.size + pending >= maxSessions) {
      rpcError(res, 503, `session 数が上限 (${maxSessions}) に達している`, { "retry-after": "30" });
      return;
    }
    pending++;
    try {
      const server = window === "session" ? opts.createSessionServer!(owner!) : opts.createServer(launcher);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        // DNS rebinding 対策: Host（ポート込み）と、Origin があればそれも自分宛のものだけ通す
        ...(allowed
          ? { enableDnsRebindingProtection: true, allowedHosts: allowed.hosts, allowedOrigins: allowed.origins }
          : {}),
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, server, window, ...(owner ? { owner, gen: opts.sessionAuth?.generation(owner) ?? 0 } : {}), ...(launcher ? { launcher } : {}), lastActive: Date.now(), inflight: 0 });
          log(`MCP session 開始: ${id} (計 ${sessions.size})`);
        },
      });
      transport.onclose = () => {
        const id = transport.sessionId;
        if (id && sessions.delete(id)) log(`MCP session 終了: ${id} (計 ${sessions.size})`);
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, r.body);
    } finally {
      pending--;
    }
  };

  /** 2xx 以外を返した応答を method・path・status・理由で log に残す（SSE などの 2xx は残さない）。 */
  const logNon2xx = (req: IncomingMessage, res: ServerResponse): void => {
    const origEnd = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
    let reason = "";
    // 本文の先頭（JSON なら error の文言）を理由として拾う。応答自体は変えない
    (res as { end: unknown }).end = (...args: unknown[]): ServerResponse => {
      const chunk = args[0];
      if ((res.statusCode < 200 || res.statusCode >= 300) && (typeof chunk === "string" || Buffer.isBuffer(chunk))) {
        reason = chunk.toString("utf8");
      }
      return origEnd(...args);
    };
    res.once("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) return;
      // 認証用の page は、path（form の id）も本文も残さない（#286）
      if ((req.url ?? "").startsWith(MCP_AUTH_PREFIX)) {
        log(`HTTP ${req.method ?? "?"} ${MCP_AUTH_PREFIX}… -> ${res.statusCode}`);
        return;
      }
      log(`HTTP ${req.method ?? "?"} ${(req.url ?? "").split("?", 1)[0]} -> ${res.statusCode}: ${httpReason(reason, res.statusMessage)} (from ${req.socket.remoteAddress ?? "?"})`);
    });
  };

  const http: Server = createServer((req, res) => {
    logNon2xx(req, res);
    handle(req, res).catch((e: unknown) => {
      log(`HTTP 処理エラー: ${e instanceof Error ? e.message : String(e)}`);
      rpcError(res, 500, "internal error");
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port, opts.bind, () => {
      http.off("error", reject);
      resolve();
    });
  });
  const port = (http.address() as AddressInfo).port;
  allowed = allowedHostsFor(opts.bind, port);
  log(`MCP http 待受: http://${opts.bind.includes(":") ? `[${opts.bind}]` : opts.bind}:${port}${MCP_PATH} (Bearer 認証${allowed ? "" : "、Host 検査なし"})`);

  const guard = attachConnGuard(http, opts.connGuard ?? {}, log);
  const workerWs = opts.workerTracker ? attachWorkerWs(http, { token, tracker: opts.workerTracker, log }) : undefined;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of [...sessions]) {
      if (s.inflight === 0 && now - s.lastActive >= idleTtlMs) {
        void closeSession(id, s, `${Math.round(idleTtlMs / 1000)} 秒リクエスト無し`);
      }
    }
  }, opts.sweepIntervalMs ?? SWEEP_INTERVAL_MS);
  sweep.unref();

  return {
    port,
    close: async () => {
      clearInterval(sweep);
      unsubscribeTokens?.();
      workerWs?.close();
      guard.close();
      // 接続を切ってから close する。bun の node:http は close() で中の server を手放し、その後の closeAllConnections() は何もしない
      // （開いたままの SSE が残り、close の callback が client の切断まで来ない）。2 つの呼び出しの間に await は無いので、新しい接続は入らない。
      // bun では close の callback に ERR_SERVER_NOT_RUNNING が来る（もう止まっている）ので、error は見ない
      http.closeAllConnections();
      const closed = new Promise<void>((resolve) => http.close(() => resolve()));
      for (const s of [...sessions.values()]) {
        await s.server.close().catch(() => {});
      }
      sessions.clear();
      await closed;
    },
  };
}
