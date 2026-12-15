import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData } from "ws";
import { collectHosts, type Interfaces } from "./center-endpoint.js";
import type { Logger } from "./log.js";

/** worker の ws の口の path。server の worker の tracker が launch の `ws` の宛先（`ws://<host>:<port>/ws/worker?token=<token>`）に繋ぐ。 */
export const WORKER_WS_PATH = "/ws/worker";

/** 最後の書き込みからこれだけ無音なら「止まっている」（ws に結び付かない旧い server の判定。結び付いた ws が切れた後も、この長さは running のまま）。 */
export const SILENT_MS = 60_000;

/** 結び付いた ws が切れてから「止まっている」までの猶予（tracker のつなぎ直しのため）。 */
export const GRACE_MS = 15_000;

/** half-open の見分け: ping の間隔と、答えが無いまま続けて何回で閉じるか。 */
export const PING_MS = 30_000;
export const PING_MISSES = 2;

/** worker の tracker が 1 行書く内容（出力が在った時だけ、5 秒間隔）。 */
export interface WorkerLine {
  "parent-id": string;
  /** ISO 8601 */
  at: string;
}

export type WorkerState = "running" | "stopped";

/** parent-id（cap の名前）ごとの最後の書き込みの時刻。 */
export interface WorkerTracker {
  /** 「止まっている」と見なす無音の長さ（ms）。 */
  readonly silentMs: number;
  /** 書き込みを記録する（時刻は center が受けた時刻。tracker の `at` は検証だけに使う）。 */
  note(parentId: string): void;
  /** 記録を消す（remote_stop）。 */
  forget(parentId: string): void;
  /** 最後の書き込みの時刻（ms）。無ければ undefined。 */
  lastAt(parentId: string): number | undefined;
  /** ws を parent-id に結び付ける（1 行目が届いた時）。つながっている間は running。 */
  bind(connId: object | string, parentId: string): void;
  /** 結び付いた ws が切れた。ended = 終わりの close（code 1000）なら猶予を待たず stopped。 */
  unbind(connId: object | string, opts: { ended: boolean }): void;
  /** running = つながっている ws が 1 つでも在る / 最後の書き込みから SILENT_MS 以内 / 切れてから猶予（GRACE_MS）以内。それ以外は stopped。 */
  stateOf(parentId: string): WorkerState;
  /** 「止まっている」へ変わる時刻（ms）。つながっている間は Infinity、止まっていれば過去の時刻、何も知らなければ undefined。 */
  stopAt(parentId: string): number | undefined;
  /** 状態が変わりうる（書き込みを受けた・消えた）時に呼ぶ。 */
  onChange(fn: (parentId: string) => void): () => void;
}

export function createWorkerTracker(opts: { now?: () => number; silentMs?: number; graceMs?: number } = {}): WorkerTracker {
  const now = opts.now ?? Date.now;
  const silentMs = opts.silentMs ?? SILENT_MS;
  const graceMs = opts.graceMs ?? GRACE_MS;
  const last = new Map<string, number>();
  const conns = new Map<object | string, string>();
  const connected = new Map<string, number>();
  /** 結び付いた ws が最後に切れた時刻。 */
  const droppedAt = new Map<string, number>();
  /** 終わりの close を受けた（次の書き込み・結び付きまで stopped）。 */
  const ended = new Set<string>();
  const listeners = new Set<(parentId: string) => void>();
  const emit = (id: string): void => {
    for (const l of [...listeners]) l(id);
  };
  return {
    silentMs,
    note(id) {
      last.set(id, now());
      ended.delete(id);
      emit(id);
    },
    forget(id) {
      last.delete(id);
      droppedAt.delete(id);
      ended.delete(id);
      for (const [c, p] of [...conns]) if (p === id) conns.delete(c);
      connected.delete(id);
      emit(id);
    },
    lastAt: (id) => last.get(id),
    bind(c, id) {
      if (conns.has(c)) return;
      conns.set(c, id);
      connected.set(id, (connected.get(id) ?? 0) + 1);
      ended.delete(id);
      emit(id);
    },
    unbind(c, o) {
      const id = conns.get(c);
      if (id === undefined) return;
      conns.delete(c);
      const n = (connected.get(id) ?? 1) - 1;
      if (n > 0) connected.set(id, n);
      else {
        connected.delete(id);
        droppedAt.set(id, now());
        if (o.ended) ended.add(id);
      }
      emit(id);
    },
    stopAt(id) {
      if ((connected.get(id) ?? 0) > 0) return Infinity;
      const l = last.get(id);
      const d = droppedAt.get(id);
      if (l === undefined && d === undefined) return undefined;
      if (ended.has(id) && d !== undefined) return d;
      return Math.max(l !== undefined ? l + silentMs : -Infinity, d !== undefined ? d + graceMs : -Infinity);
    },
    stateOf(id) {
      const at = this.stopAt(id);
      return at !== undefined && now() < at ? "running" : "stopped";
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** text frame（1 行の JSON。改行区切りの連続も受ける）から WorkerLine を取り出す。不正な行は捨てる。 */
export function parseWorkerLines(text: string): WorkerLine[] {
  const out: WorkerLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
      const r = v as Record<string, unknown>;
      const id = r["parent-id"];
      const at = r.at;
      if (typeof id !== "string" || id.length === 0 || id.includes("\0")) continue;
      if (typeof at !== "string" || Number.isNaN(Date.parse(at))) continue;
      out.push({ "parent-id": id, at });
    } catch {
      // 行として不正: 捨てる
    }
  }
  return out;
}

/**
 * worker の ws 用の派生 token（center の token から HMAC で作る）。
 * launch に載せて別 host の server・worker へ渡る物なので、center の token（desktop の種類。確定を呼べる）そのものは渡さない。
 * この token は `/ws/worker` だけで通り、`/mcp`・`/graphql`・`/auth/key` では通らない（http.ts の externalAuthOk は center の token と発行済みの鍵だけを通す）。
 */
export const workerTokenOf = (centerToken: string): string => createHmac("sha256", centerToken).update("bantou-worker-ws/v1").digest("hex");

/**
 * launch の `ws`（center の ws の宛先 1 個。旧い 2.0.0 の server はこれだけを使う）。`ws://<host>:<port>/ws/worker?token=<派生 token>`（token には center の token を渡す。URL へは派生 token を書く）。
 * host は workerHostOf。決まらなければ undefined。
 */
export function workerWsUrl(opts: { bind: string; port: number; token: string; publicHost?: string; interfaces?: Interfaces }): string | undefined {
  const h = workerHostOf(opts);
  if (h === undefined) return undefined;
  return `ws://${h}:${opts.port}${WORKER_WS_PATH}?token=${encodeURIComponent(workerTokenOf(opts.token))}`;
}

/**
 * worker から見える center の host 1 個（URL に書ける形）。launch の `ws` と `schema` の URL に使う。
 * publicHost（config）が在ればそれ、無ければ候補（center-endpoint.ts の collectHosts）の先頭。候補が 0 個なら undefined。
 */
export function workerHostOf(opts: { bind: string; publicHost?: string; interfaces?: Interfaces }): string | undefined {
  const host = collectHosts(opts)[0];
  if (host === undefined) return undefined;
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

/** query の token が center の token と一致するか（定時間比較）。 */
export function tokenMatches(given: string | null, token: string): boolean {
  if (given === null) return false;
  return timingSafeEqual(digest(given), digest(token));
}

const reject = (socket: Duplex, status: string): void => {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
};

/**
 * http server の upgrade に WORKER_WS_PATH の ws の口を付ける。認証は派生 token（workerTokenOf。旧い形の center の token も受ける）を query `?token=`（無ければ Authorization: Bearer）で受ける。
 * 受けた 1 行ごとに tracker.note(parent-id)。返事は書かない。戻り値は後始末。
 */
export function attachWorkerWs(http: Server, opts: { token: string; tracker: WorkerTracker; log: Logger; pingMs?: number; pingMisses?: number }): { close: () => void } {
  const { token, tracker, log } = opts;
  const pingMs = opts.pingMs ?? PING_MS;
  const pingMisses = opts.pingMisses ?? PING_MISSES;
  const wss = new WebSocketServer({ noServer: true });
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      return reject(socket, "400 Bad Request");
    }
    if (url.pathname !== WORKER_WS_PATH) return reject(socket, "404 Not Found"); // center に他の ws の口は無い
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? null;
    // 派生 token（今の launch）。旧い版の server・worker が持つ center の token そのままの形も当面は受ける（受け口はこの ws だけ）
    const given = url.searchParams.get("token") ?? bearer;
    if (!tokenMatches(given, workerTokenOf(token)) && !tokenMatches(given, token)) {
      log("worker ws: 認証失敗");
      return reject(socket, "401 Unauthorized");
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // 届いた事の記録: どの address で受けたか（local）と相手（from）。届かない時に、どの候補が使われたかを log で追える
      log(`worker ws: 接続 local=${req.socket.localAddress ?? "?"} from=${req.socket.remoteAddress ?? "?"}`);
      // 1 行目で parent-id に結び付ける。この ws がつながっている間は running（旧い server は 1 行目が出力の時だけ。結び付いても判定は壊れない）
      let bound: string | undefined;
      ws.on("message", (data: RawData, isBinary: boolean) => {
        if (isBinary) return;
        missed = 0;
        for (const l of parseWorkerLines(data.toString("utf8"))) {
          if (bound === undefined) {
            bound = l["parent-id"];
            tracker.bind(ws, bound);
          }
          tracker.note(l["parent-id"]);
        }
      });
      // half-open（相手が消えて close が来ない）の見分け: ping に pong が pingMisses 回続けて無ければ閉じる
      let missed = 0;
      ws.on("pong", () => {
        missed = 0;
      });
      const pinger = setInterval(() => {
        if (missed >= pingMisses) {
          log("worker ws: ping に答えが無いので閉じる");
          ws.terminate();
          return;
        }
        missed++;
        try {
          ws.ping();
        } catch {
          // 閉じる途中
        }
      }, pingMs);
      pinger.unref?.();
      ws.on("close", (code: number) => {
        clearInterval(pinger);
        if (bound !== undefined) tracker.unbind(ws, { ended: code === 1000 });
        log("worker ws: 切断");
      });
      ws.on("error", (e) => log(`worker ws: error ${e.message}`));
    });
  };
  http.on("upgrade", onUpgrade);
  return {
    close() {
      http.off("upgrade", onUpgrade);
      for (const c of wss.clients) c.terminate();
      wss.close();
    },
  };
}
