// 外向けの接続の守り: 読まれない SSE の接続を持ち続けない・1 つの相手が全部を使わない。
// 相手が悪くても host ごと巻き込まない（mbuf が尽きると ssh も切れる）。loopback と ws（upgrade）は数えず、閉じない。
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";

export interface ConnGuardOptions {
  /** 書き込み待ちの byte の上限。越えたら destroy。 */
  maxWritable?: number;
  /** 書き込み待ちがあるのに 1 byte も進まない時間の上限（ms）。越えたら destroy。 */
  stallMs?: number;
  /** 1 address あたりの SSE の同時数。 */
  perAddress?: number;
  /** 全体の SSE の同時数。 */
  total?: number;
  /** 点検の間隔（ms）。 */
  checkMs?: number;
  /** 数を log に出す間隔（ms）。 */
  logMs?: number;
  /** TCP keepalive の初回の待ち（ms）。 */
  keepAliveMs?: number;
  /** loopback かの判定（テスト用に差し替え可）。 */
  isLocal?: (addr: string | undefined) => boolean;
}

export const CONN_MAX_WRITABLE = 1024 * 1024;
export const CONN_STALL_MS = 60_000;
export const CONN_PER_ADDRESS = 512;
export const CONN_TOTAL = 1024;
export const CONN_LOG_MS = 10 * 60_000;

export function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  return a === "::1" || a.startsWith("127.");
}

interface Entry {
  addr: string;
  opened: number;
  sse: number; // SSE になった時刻（0 = まだ）
  /** 最後に見た、相手へ出ていった byte（書いた byte − 待ちの byte）。 */
  flushed: number;
  lastProgress: number;
  /** 今の応答（終われば外す）。bun の node:http では socket.writableLength が常に 0 で、待ちの byte は応答の writableLength にだけ出る。 */
  res?: ServerResponse;
}

export function attachConnGuard(http: Server, o: ConnGuardOptions, log: (m: string) => void): { close: () => void; count: () => number } {
  const maxWritable = o.maxWritable ?? CONN_MAX_WRITABLE;
  const stallMs = o.stallMs ?? CONN_STALL_MS;
  const perAddress = o.perAddress ?? CONN_PER_ADDRESS;
  const total = o.total ?? CONN_TOTAL;
  const local = o.isLocal ?? isLoopback;
  const entries = new Map<Socket, Entry>();

  http.on("connection", (s: Socket) => {
    const addr = s.remoteAddress;
    s.setKeepAlive(true, o.keepAliveMs ?? 60_000);
    if (local(addr)) return;
    const now = Date.now();
    entries.set(s, { addr: addr ?? "?", opened: now, sse: 0, flushed: 0, lastProgress: now });
    s.once("close", () => entries.delete(s));
  });
  // ws は長い接続なので守りの外に出す
  http.on("upgrade", (_req, s: Socket) => void entries.delete(s));

  const evict = (): void => {
    const sse = [...entries].filter(([, e]) => e.sse > 0);
    const byAddr = new Map<string, [Socket, Entry][]>();
    for (const x of sse) {
      const l = byAddr.get(x[1].addr) ?? [];
      l.push(x);
      byAddr.set(x[1].addr, l);
    }
    for (const l of byAddr.values()) {
      l.sort((a, b) => a[1].sse - b[1].sse);
      while (l.length > perAddress) l.shift()![0].destroy();
    }
    const rest = [...entries].filter(([s, e]) => e.sse > 0 && !s.destroyed).sort((a, b) => a[1].sse - b[1].sse);
    while (rest.length > total) rest.shift()![0].destroy();
  };

  const markSse = (req: IncomingMessage, res: ServerResponse): void => {
    const e = entries.get(req.socket);
    if (!e) return;
    // keep-alive の次の要求で付け替え、終われば外す（終わった応答を持ち続けない）
    e.res = res;
    const done = (): void => {
      if (e.res === res) e.res = undefined;
    };
    res.once("close", done);
    res.once("finish", done);
    const wh = res.writeHead.bind(res) as (...a: unknown[]) => ServerResponse;
    (res as { writeHead: unknown }).writeHead = (...a: unknown[]): ServerResponse => {
      const h = a.find((x) => x && typeof x === "object" && !Array.isArray(x)) as Record<string, unknown> | undefined;
      let ct = res.getHeader("content-type");
      if (h) for (const k of Object.keys(h)) if (k.toLowerCase() === "content-type") ct = String(h[k]);
      if (e.sse === 0 && typeof ct === "string" && ct.startsWith("text/event-stream")) {
        e.sse = Date.now();
        evict();
      }
      return wh(...a);
    };
  };
  // createServer の handler より先に付ける（handler が同期で writeHead する）
  http.prependListener("request", (req, res) => markSse(req, res));

  const checkTimer = setInterval(() => {
    const now = Date.now();
    for (const [s, e] of entries) {
      const w = Math.max(s.writableLength, e.res?.writableLength ?? 0);
      // 量の上限は購読だけ（画像などの 1 つの大きい応答は、読み始めた時から上限を越えている）
      if (e.sse > 0 && w > maxWritable) {
        s.destroy();
        continue;
      }
      const flushed = s.bytesWritten - w;
      if (w === 0 || flushed !== e.flushed) {
        e.flushed = flushed;
        e.lastProgress = now;
      } else if (now - e.lastProgress >= stallMs) s.destroy();
    }
  }, o.checkMs ?? 5_000);
  checkTimer.unref();

  const logTimer = setInterval(() => {
    const per = new Map<string, number>();
    let sse = 0;
    for (const e of entries.values()) {
      per.set(e.addr, (per.get(e.addr) ?? 0) + 1);
      if (e.sse) sse++;
    }
    const list = [...per].map(([a, n]) => `${a}=${n}`).join(" ");
    const msg = `接続 ${entries.size} 本（購読 ${sse}）: ${list || "なし"}`;
    const half = [...per.values()].some((n) => n > perAddress / 2) || sse > total / 2;
    log(half ? `warn: ${msg}（上限の半分を越えた）` : msg);
  }, o.logMs ?? CONN_LOG_MS);
  logTimer.unref();

  return {
    close: () => {
      clearInterval(checkTimer);
      clearInterval(logTimer);
    },
    count: () => entries.size,
  };
}
