/**
 * server → cap の送信箱（<workspace>/outbox/<id>.json、1 件 1 file、0600）。
 * 中身のある message（worker の結果・質問・承認の依頼・失敗の知らせ）は、ここに書いてから送る。
 * 保証は「少なくとも 1 回、同じ id」（本文の report-id）。受け手は同じ report-id の 2 通目を無視する。
 * - 送信が error なら残し、5 秒から 60 秒まで間隔を延ばして送り直す（cap ごと。片方が詰まっても他の cap は止めない。同じ cap 宛ては出来た順）。
 * - 送れた後: broker が 0.14.2 以後なら消す（broker が名前で預かる）。古い・不明なら 120 秒後に宛先の登録が在るか見て、在れば消し、無ければ同じ id で送り直す。
 * - 期限 7 日、1 cap 200 件・全体 1000 件（越えたら古い物から捨てて log に残す）。壊れた file は捨てて起動を止めない。
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const OUTBOX_DIR = "outbox";
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const OUTBOX_MAX_PER_CAP = 200;
export const OUTBOX_MAX_TOTAL = 1000;
export const OUTBOX_RETRY_MIN_MS = 5_000;
export const OUTBOX_RETRY_MAX_MS = 60_000;
export const OUTBOX_VERIFY_MS = 120_000;
/** broker が名前で預かる最初の版。 */
/** 同じ理由で送れない時の log の間隔。 */
export const FAIL_LOG_EVERY_MS = 10 * 60_000;
export const BROKER_HOLDS_FROM = "0.14.2";

export interface OutboxItem {
  id: string;
  to: string;
  worker_id: string;
  /** 送る本文（JSON 文字列にする前の物。report-id と worker-id を含む）。 */
  body: Record<string, unknown>;
  created_at: string;
  /** 送れた時の宛先の登録 id（古い broker の確かめ用）。 */
  sent_to_id?: string;
  /** この時刻（ms）以後に宛先の登録を確かめる。 */
  verify_at?: number;
}

export interface SendOk {
  to_id?: string;
}

export interface Outbox {
  /** file に書いてから返す（running の記録を消す前に呼ぶ）。同じ id は 1 回だけ。 */
  enqueue(o: { id: string; to: string; worker_id: string; body: Record<string, unknown> }): Promise<void>;
  /** 今送れる物を送る（直列）。 */
  flush(): Promise<void>;
  start(): void;
  close(): void;
  has(workerId: string): boolean;
  pending(): OutboxItem[];
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const ID_OK = /^[A-Za-z0-9_.-]+$/;

/** "0.14.2" 以上か。読めない版は false（古い扱い）。 */
export function brokerHolds(version: string | undefined): boolean {
  if (version === undefined) return false;
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (m === null) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [x, y, z] = BROKER_HOLDS_FROM.split(".").map(Number) as [number, number, number];
  return a !== x ? a > x : b !== y ? b > y : c >= z;
}

export async function createOutbox(o: {
  workspace: string;
  send: (to: string, text: string) => Promise<SendOk>;
  /** broker の版（分からなければ undefined）。 */
  brokerVersion: () => Promise<string | undefined>;
  /** 宛先の登録 id が今も在るか。 */
  peerAlive: (toId: string) => Promise<boolean>;
  log: (msg: string) => void;
  now?: () => number;
  retryMinMs?: number;
  retryMaxMs?: number;
  verifyMs?: number;
  tickMs?: number;
  maxAgeMs?: number;
  maxPerCap?: number;
  maxTotal?: number;
}): Promise<Outbox> {
  const dir = join(o.workspace, OUTBOX_DIR);
  const now = o.now ?? Date.now;
  const minMs = o.retryMinMs ?? OUTBOX_RETRY_MIN_MS;
  const maxMs = o.retryMaxMs ?? OUTBOX_RETRY_MAX_MS;
  const verifyMs = o.verifyMs ?? OUTBOX_VERIFY_MS;
  const maxAge = o.maxAgeMs ?? OUTBOX_MAX_AGE_MS;
  const perCap = o.maxPerCap ?? OUTBOX_MAX_PER_CAP;
  const total = o.maxTotal ?? OUTBOX_MAX_TOTAL;
  const items = new Map<string, OutboxItem>();
  /** cap ごとの送り直しの状態（メモリだけ）。 */
  const backoff = new Map<string, { delay: number; at: number }>();
  /** cap ごとの、最後に log へ出した送れない理由（同じ理由の連続は間引く）。 */
  const lastFail = new Map<string, { msg: string; at: number }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  let closed = false;
  const file = (id: string): string => join(dir, `${id}.json`);

  const write = async (it: OutboxItem): Promise<void> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.${it.id}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(tmp, JSON.stringify(it) + "\n", { mode: 0o600 });
    await rename(tmp, file(it.id));
  };
  const drop = async (it: OutboxItem, why: string, verb: "消した" | "捨てた"): Promise<void> => {
    items.delete(it.id);
    await rm(file(it.id), { force: true }).catch((e: unknown) => o.log(`送信箱の file を消せない: id=${it.id} ${errMsg(e)}`));
    o.log(`送信箱: ${verb} id=${it.id} to=${it.to} worker_id=${it.worker_id} ${why}`);
  };

  const enforceLimits = async (): Promise<void> => {
    const byAge = [...items.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const caps = new Map<string, OutboxItem[]>();
    for (const it of byAge) caps.set(it.to, [...(caps.get(it.to) ?? []), it]);
    for (const list of caps.values()) {
      while (list.length > perCap) await drop(list.shift()!, "1 cap の上限を越えた", "捨てた");
    }
    const rest = [...items.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    while (items.size > total && rest.length > 0) await drop(rest.shift()!, "全体の上限を越えた", "捨てた");
  };

  // 起動の時に読み直す。壊れた file は log に残して捨てる（起動は止めない）
  try {
    const names = await readdir(dir);
    for (const n of names) {
      if (n.endsWith(".tmp")) {
        await rm(join(dir, n), { force: true }).catch(() => {});
        continue;
      }
      if (!n.endsWith(".json")) continue;
      try {
        const d = JSON.parse(await readFile(join(dir, n), "utf8")) as Record<string, unknown>;
        const body = d.body as Record<string, unknown> | null;
        if (!isStr(d.id) || !ID_OK.test(d.id) || `${d.id}.json` !== n || !isStr(d.to) || !isStr(d.worker_id) || !isStr(d.created_at) || Number.isNaN(Date.parse(d.created_at as string)) || typeof body !== "object" || body === null || Array.isArray(body)) {
          throw new Error("形が不正");
        }
        items.set(d.id, {
          id: d.id,
          to: d.to,
          worker_id: d.worker_id,
          body,
          created_at: d.created_at as string,
          ...(isStr(d.sent_to_id) ? { sent_to_id: d.sent_to_id } : {}),
          ...(typeof d.verify_at === "number" ? { verify_at: d.verify_at } : {}),
        });
      } catch (e) {
        o.log(`送信箱: 壊れた file を捨てた file=${n} ${errMsg(e)}`);
        await rm(join(dir, n), { force: true }).catch(() => {});
      }
    }
  } catch {
    // dir が無い
  }
  await enforceLimits();

  const sendItem = async (it: OutboxItem, resend: boolean): Promise<boolean> => {
    let r: SendOk;
    try {
      r = await o.send(it.to, JSON.stringify(it.body));
    } catch (e) {
      const b = backoff.get(it.to);
      const delay = b === undefined ? minMs : Math.min(maxMs, b.delay * 2);
      backoff.set(it.to, { delay, at: now() + delay });
      const msg = errMsg(e);
      const lf = lastFail.get(it.to);
      if (lf === undefined || lf.msg !== msg || now() - lf.at >= FAIL_LOG_EVERY_MS) {
        lastFail.set(it.to, { msg, at: now() });
        o.log(`送信箱: 送れない（${Math.round(delay / 1000)} 秒後に送り直す。同じ理由は ${FAIL_LOG_EVERY_MS / 60_000} 分に 1 回だけ log） id=${it.id} to=${it.to} ${msg}`);
      }
      return false;
    }
    backoff.delete(it.to);
    lastFail.delete(it.to);
    o.log(`送信箱: ${resend ? "送り直した" : "送った"} id=${it.id} to=${it.to} worker_id=${it.worker_id}`);
    let ver: string | undefined;
    try {
      ver = await o.brokerVersion();
    } catch {
      ver = undefined;
    }
    if (brokerHolds(ver)) {
      await drop(it, `broker=${ver} が名前で預かる`, "消した");
    } else if (r.to_id === undefined) {
      // 宛先の登録が分からない: 確かめられないので 120 秒後に同じ id で送り直す形にはせず、期限まで残さず消す
      await drop(it, "宛先の登録 id が不明で確かめられない", "消した");
    } else {
      it.sent_to_id = r.to_id;
      it.verify_at = now() + verifyMs;
      await write(it).catch((e: unknown) => o.log(`送信箱: 書けない id=${it.id} ${errMsg(e)}`));
    }
    return true;
  };

  const pass = async (): Promise<void> => {
    const t = now();
    for (const it of [...items.values()]) {
      if (now() - Date.parse(it.created_at) > maxAge) await drop(it, "期限（7 日）を越えた", "捨てた");
    }
    const caps = new Map<string, OutboxItem[]>();
    for (const it of [...items.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))) {
      caps.set(it.to, [...(caps.get(it.to) ?? []), it]);
    }
    await Promise.all(
      [...caps.entries()].map(async ([to, list]) => {
        for (const it of list) {
          if (closed) return;
          const b = backoff.get(to);
          if (b !== undefined && b.at > t) return;
          if (it.verify_at !== undefined && it.sent_to_id !== undefined) {
            if (it.verify_at > now()) continue;
            let alive = false;
            try {
              alive = await o.peerAlive(it.sent_to_id);
            } catch {
              // 確かめられない: 次の周回で
              continue;
            }
            if (alive) {
              await drop(it, "宛先の登録が在った", "消した");
              continue;
            }
            delete it.verify_at;
            delete it.sent_to_id;
            if (!(await sendItem(it, true))) return;
            continue;
          }
          if (!(await sendItem(it, false))) return;
        }
      }),
    );
  };

  const flush = async (): Promise<void> => {
    while (running !== undefined) await running;
    if (items.size === 0 || closed) return;
    running = pass().finally(() => {
      running = undefined;
    });
    await running;
  };

  return {
    async enqueue(n) {
      if (!ID_OK.test(n.id)) throw new Error(`送信箱の id が不正: ${n.id}`);
      if (items.has(n.id)) return;
      const it: OutboxItem = { id: n.id, to: n.to, worker_id: n.worker_id, body: n.body, created_at: new Date(now()).toISOString() };
      await write(it);
      items.set(it.id, it);
      await enforceLimits();
    },
    flush,
    start() {
      if (timer !== undefined || closed) return;
      timer = setInterval(() => void flush().catch(() => {}), o.tickMs ?? 1000);
      timer.unref?.();
    },
    close() {
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
    has: (w) => [...items.values()].some((i) => i.worker_id === w),
    pending: () => [...items.values()],
  };
}
