import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ClientKeys } from "./client-keys.js";
import { MIN_TOKEN_LEN } from "./config.js";
import type { Core } from "./core.js";
import type { EventHub } from "./events.js";
import { allowedHostsFor, MAX_SESSIONS, SESSION_IDLE_TTL_MS, SWEEP_INTERVAL_MS } from "./http.js";
import type { Logger } from "./log.js";
import type { SchemaSource } from "./schema-server.js";
import type { SessionTokens } from "./session-auth.js";
import type { WorkerTracker } from "./worker-ws.js";

/**
 * center の http の口の設定（前の startHttpServer の引数と同じ）。
 * 入口（src/http-serve.ts）が node:http の server と、この設定から作る HttpContext を持ち、要求ごとに Nitro の listener へ渡す。
 * Nitro の側（server/middleware・server/routes → src/http-handlers.ts）は、要求に付いた HttpContext だけを見る（module の状態を持たない）。
 */
export interface HttpOptions {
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
  /** 添付画像の置き場所の親（<workspace>/<session 名>/attachments/）。省略時、添付は 409 で断る。 */
  workspace?: string;
  /** session の claude の statusLine が渡した JSON（POST /sessions/<name>/status-line、session token 認証）。渡すと提供する。sessionAuth と一緒に渡す。 */
  onStatusLine?: (name: string, payload: unknown) => void;
  /** session の claude の hook が渡した JSON（POST /sessions/<name>/hook、session token 認証）。渡すと提供する。sessionAuth と一緒に渡す。 */
  onHook?: (name: string, payload: unknown) => void;
  /** guardrail の schema 定義の元。渡すと SCHEMA_MCP_PATH（schema の MCP server。stateless・JSON 応答の POST だけ。Bearer の検査は無い: Authorization の有無を問わず通す。protocol 2.2.0）を提供する。 */
  schemas?: SchemaSource;
  /** セッション増減の通知。渡すと GET /events（外向け token）を提供する。 */
  events?: EventHub;
  /** 渡すと worker の ws の口（WORKER_WS_PATH。認証は token の query）を提供し、受けた書き込みをここへ記録する。口は入口が node:http の server に付ける。 */
  workerTracker?: WorkerTracker;
  /** GraphQL の handler（graphql/server.ts）。渡すと POST・GET /graphql を外向け token で提供する（subscription は SSE）。 */
  graphql?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** client の鍵（client-keys.ts）。渡すと、外向けの経路（/mcp・/events・/graphql・core route）は token に加えて発行済みの鍵も通す。 */
  clientKeys?: ClientKeys;
  /** 鍵を渡してよい接続元か（client-keys.ts の createRangeCheck）。clientKeys と一緒に渡すと POST KEY_PATH を提供する。 */
  keyRange?: (remote: string | undefined) => boolean;
  /** SSE の keep-alive 間隔（テスト用）。 */
  keepAliveMs?: number;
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
}

/** MCP の session（McpServer は transport を 1 つしか持てないので、MCP session ごとに McpServer と transport を作る）。 */
export interface McpSessionEntry {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  /** どの窓口で作った MCP session か（別の窓口からは使えない）。 */
  window: "external" | "session";
  /** session 窓口の呼び出し元 session 名。 */
  owner?: string;
  /** 外向けの窓口で、center を起動した所（launcher.ts）が作った MCP session か。 */
  launcher?: boolean;
  /** 最後にリクエストを受けた／処理が終わった時刻。 */
  lastActive: number;
  /** 処理中のリクエスト数（開きっぱなしの SSE ストリームを含む）。 */
  inflight: number;
}

/** 1 つの待受（node:http の server 1 つ）の状態。MCP session の表・上限・放置の掃除。 */
export interface HttpContext {
  readonly opts: HttpOptions;
  readonly sessions: Map<string, McpSessionEntry>;
  /** initialize 処理中（まだ sessions に入っていない）の数。上限判定に含める。 */
  pending: number;
  /** DNS rebinding 対策で許可する Host / Origin（loopback の bind の時だけ。待受の port が決まったら setPort で作り直す）。 */
  allowed: { hosts: string[]; origins: string[] } | null;
  readonly maxSessions: number;
  setPort(port: number): void;
  closeSession(id: string, s: McpSessionEntry, reason: string): Promise<void>;
  /** 放置の掃除を止め、全 MCP session を閉じる。 */
  close(): Promise<void>;
}

export function createHttpContext(opts: HttpOptions): HttpContext {
  if (opts.token.length < MIN_TOKEN_LEN) throw new Error(`token は ${MIN_TOKEN_LEN} 文字以上が必要`);
  const { log } = opts;
  const idleTtlMs = opts.sessionIdleTtlMs ?? SESSION_IDLE_TTL_MS;
  const sessions = new Map<string, McpSessionEntry>();
  const ctx: HttpContext = {
    opts,
    sessions,
    pending: 0,
    allowed: allowedHostsFor(opts.bind, opts.port),
    maxSessions: opts.maxSessions ?? MAX_SESSIONS,
    setPort(port) {
      ctx.allowed = allowedHostsFor(opts.bind, port);
    },
    async closeSession(id, s, reason) {
      if (!sessions.delete(id)) return;
      log(`MCP session 終了: ${id} (${reason}, 計 ${sessions.size})`);
      await s.server.close().catch(() => {});
    },
    async close() {
      clearInterval(sweep);
      for (const s of [...sessions.values()]) {
        await s.server.close().catch(() => {});
      }
      sessions.clear();
    },
  };
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of [...sessions]) {
      if (s.inflight === 0 && now - s.lastActive >= idleTtlMs) {
        void ctx.closeSession(id, s, `${Math.round(idleTtlMs / 1000)} 秒リクエスト無し`);
      }
    }
  }, opts.sweepIntervalMs ?? SWEEP_INTERVAL_MS);
  sweep.unref();
  return ctx;
}

/**
 * 要求に付ける印（入口が付け、Nitro の側が読む）。入口と Nitro の .output は別々に bundle される（同じ module の写しが 2 つある）ので、
 * module の中の WeakMap ではなく、process で 1 つの Symbol.for の key で要求そのものに載せる。
 */
const REQUEST_KEY = Symbol.for("bantou.center.http.request");

export interface RequestInfo {
  ctx: HttpContext;
  /** 正規化した path（normalizePath。重複スラッシュ・末尾の / を除いた物。query は含まない）。口の判定はこれで行う（Nitro が decode する前の形）。 */
  path: string;
  /** `?` の後ろ（`?` は含まない）。 */
  query: string;
}

export const attachRequest = (req: IncomingMessage, info: RequestInfo): void => {
  (req as unknown as Record<symbol, RequestInfo>)[REQUEST_KEY] = info;
};

export const requestInfoOf = (req: IncomingMessage): RequestInfo | undefined => (req as unknown as Record<symbol, RequestInfo | undefined>)[REQUEST_KEY];
