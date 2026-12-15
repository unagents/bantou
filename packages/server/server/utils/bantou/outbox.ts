/**
 * server → cap の送信箱（<workspace>/outbox/<id>.json、1 件 1 file、0600）。
 * 中身のある message（worker の結果・質問・承認の依頼・失敗の知らせ）は、ここに書いてから送る。
 * 保証は「少なくとも 1 回、同じ id」（本文の report-id）。受け手は同じ report-id の 2 通目を無視する。
 * - 送信が error なら残し、5 秒から 60 秒まで間隔を延ばして送り直す（cap ごと。片方が詰まっても他の cap は止めない。同じ cap 宛ては出来た順）。
 * - 送れた後: broker が 0.14.2 以後なら消す（broker が名前で預かる）。古い・不明なら 120 秒後に宛先の登録が在るか見て、在り、その最後の heartbeat が送った時刻より後なら消し、無ければ同じ id で送り直す。
 * - 期限 7 日、1 cap 200 件・全体 1000 件（越えたら古い物から捨てて log に残す）。壊れた file は捨てて起動を止めない。
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const OUTBOX_DIR = "outbox";
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const OUTBOX_MAX_PER_CAP = 200;
export const OUTBOX_MAX_TOTAL = 1000;
export const OUTBOX_RETRY_MIN_MS = 5_000;
export const OUTBOX_RETRY_MAX_MS = 60_000;
export const OUTBOX_VERIFY_MS = 120_000;
/** 同じ理由で送れない時の log の間隔。 */
export const FAIL_LOG_EVERY_MS = 10 * 60_000;
/** broker が名前で預かる最初の版。 */
export const BROKER_HOLDS_FROM = "0.14.2";
/** 送信・宛先の確かめ・broker の版の取得、それぞれの上限。 */
export const OUTBOX_OP_TIMEOUT_MS = 30_000;
/** 受け付けられない error が続けて何回で脇に置くか。 */
export const OUTBOX_REJECT_AFTER = 5;
export const REJECTED_DIR = "rejected";
/** cap か broker の側の都合（待てば直る）。これ以外の error は「受け付けられない」と数える。 */
const TRANSIENT = /not found|no peer|ambiguous|ECONN|ENOTFOUND|EAI_AGAIN|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|connect|fetch failed|socket|network|timed? ?out|timeout|停止中|broker|unreachable|closed/i;
export const isTransientSendError = (msg: string): boolean => TRANSIENT.test(msg);

export interface OutboxItem {
  id: string;
  to: string;
  worker_id: string;
  /** 送る本文（JSON 文字列にする前の物。report-id と worker-id を含む）。 */
  body: Record<string, unknown>;
  created_at: string;
  /** 送れた時の宛先の登録 id（古い broker の確かめ用）。 */
  sent_to_id?: string;
  /** 送れた時刻（ms）。確かめで、宛先の最後の heartbeat がこれより後かを見る。 */
  sent_at?: number;
  /** この時刻（ms）以後に宛先の登録を確かめる。 */
  verify_at?: number;
  /** 質問の項目: 解けた（答え・stop・時間切れ）時に消す。値は worker_id。 */
  question_id?: string;
}

export interface SendOk {
  to_id?: string;
}

export interface Outbox {
  /** file に書いてから返す（running の記録を消す前に呼ぶ）。同じ id は 1 回だけ。 */
  enqueue(o: { id: string; to: string; worker_id: string; body: Record<string, unknown>; question_id?: string }): Promise<void>;
  /** 質問が解けた: その worker の質問の項目を消す（送っている最中の物は、送り終わった後に消す）。消した数を返す。 */
  cancelQuestion(workerId: string): Promise<number>;
  /** cap 宛ての質問を全部消す（stop）。 */
  cancelQuestionsTo(to: string): Promise<number>;
  /** 今送れる物を送る（直列）。 */
  flush(): Promise<void>;
  start(): void;
  close(): void;
  /** run の単位（worker_id と起動時刻 ISO）で見る。startedAt 省略時は worker_id だけ。 */
  has(workerId: string, startedAt?: string): boolean;
  pending(): OutboxItem[];
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const ID_OK = /^[A-Za-z0-9_.-]+$/;

/**
 * 宛先の登録が在り、その最後の heartbeat（listPeers の last_seen、ISO 8601 文字列）が送った時刻（ms）より後か。
 * last_seen が無い・読めない時は id だけで見る。PC のスリープ等で heartbeat が遅れた時は、送り直して二重に届く側に倒れる。
 */
export function peerHeardAfter(peers: ReadonlyArray<{ id?: string; last_seen?: string }>, toId: string, sentAtMs: number): boolean {
  const p = peers.find((x) => x.id === toId);
  if (p === undefined) return false;
  const t = typeof p.last_seen === "string" ? Date.parse(p.last_seen) : Number.NaN;
  return Number.isNaN(t) ? true : t > sentAtMs;
}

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
  /** 宛先の登録 id が今も在り、その最後の heartbeat が sentAtMs より後か。 */
  peerAlive: (toId: string, sentAtMs: number) => Promise<boolean>;
  log: (msg: string) => void;
  now?: () => number;
  retryMinMs?: number;
  retryMaxMs?: number;
  verifyMs?: number;
  tickMs?: number;
  maxAgeMs?: number;
  maxPerCap?: number;
  maxTotal?: number;
  opTimeoutMs?: number;
  questionMaxAgeMs?: number;
  /** file を書く前の遅れ（ms。テストで書き込みの遅れを作る）。 */
  writeDelayMs?: number;
}): Promise<Outbox> {
  const dir = join(o.workspace, OUTBOX_DIR);
  const now = o.now ?? Date.now;
  const minMs = o.retryMinMs ?? OUTBOX_RETRY_MIN_MS;
  const maxMs = o.retryMaxMs ?? OUTBOX_RETRY_MAX_MS;
  const verifyMs = o.verifyMs ?? OUTBOX_VERIFY_MS;
  const maxAge = o.maxAgeMs ?? OUTBOX_MAX_AGE_MS;
  const perCap = o.maxPerCap ?? OUTBOX_MAX_PER_CAP;
  const total = o.maxTotal ?? OUTBOX_MAX_TOTAL;
  const opMs = o.opTimeoutMs ?? OUTBOX_OP_TIMEOUT_MS;
  const questionAge = o.questionMaxAgeMs ?? 24 * 60 * 60 * 1000;
  const rejects = new Map<string, number>();
  const sending = new Set<string>();
  const cancelled = new Set<string>();
  const items = new Map<string, OutboxItem>();
  /** cap ごとの送り直しの状態（メモリだけ）。 */
  const backoff = new Map<string, { delay: number; at: number }>();
  /** cap ごとの、最後に log へ出した送れない理由（同じ理由の連続は間引く）。 */
  const lastFail = new Map<string, { msg: string; at: number }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const capRunning = new Map<string, Promise<void>>();
  let closed = false;
  const file = (id: string): string => join(dir, `${id}.json`);

  const write = async (it: OutboxItem): Promise<void> => {
    if (o.writeDelayMs !== undefined && o.writeDelayMs > 0) await new Promise<void>((r) => setTimeout(r, o.writeDelayMs));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => {});
    const tmp = join(dir, `.${it.id}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(tmp, JSON.stringify(it) + "\n", { mode: 0o600 });
    await rename(tmp, file(it.id));
  };
  const drop = async (it: OutboxItem, why: string, verb: "消した" | "捨てた"): Promise<void> => {
    items.delete(it.id);
    await rm(file(it.id), { force: true }).catch((e: unknown) => o.log(`送信箱の file を消せない: id=${it.id} ${errMsg(e)}`));
    o.log(`送信箱: ${verb} id=${it.id} to=${it.to} worker_id=${it.worker_id} ${why}`);
  };

  const withTimeout = <T>(p: Promise<T>, what: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${what}が ${Math.round(opMs / 1000)} 秒で終わらない（timeout）`)), opMs);
      p.then(
        (v) => {
          clearTimeout(t);
          resolve(v);
        },
        (e: unknown) => {
          clearTimeout(t);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
  const rejDir = join(dir, REJECTED_DIR);
  const pruneRejected = async (): Promise<void> => {
    try {
      const entries: Array<{ n: string; t: number }> = [];
      for (const n of await readdir(rejDir)) {
        if (!n.endsWith(".json")) continue;
        let t = 0;
        try {
          t = Date.parse((JSON.parse(await readFile(join(rejDir, n), "utf8")) as { created_at?: string }).created_at ?? "");
        } catch {
          t = 0;
        }
        entries.push({ n, t: Number.isNaN(t) ? 0 : t });
      }
      entries.sort((a, b) => a.t - b.t);
      const old = entries.filter((e) => now() - e.t > maxAge);
      for (const e of old) await rm(join(rejDir, e.n), { force: true }).catch(() => {});
      const rest = entries.filter((e) => !old.includes(e));
      while (rest.length > perCap) await rm(join(rejDir, rest.shift()!.n), { force: true }).catch(() => {});
    } catch {
      // dir が無い
    }
  };
  const setAside = async (it: OutboxItem, msg: string): Promise<void> => {
    items.delete(it.id);
    rejects.delete(it.id);
    try {
      await mkdir(rejDir, { recursive: true, mode: 0o700 });
      await rename(file(it.id), join(rejDir, `${it.id}.json`));
    } catch (e) {
      await rm(file(it.id), { force: true }).catch(() => {});
      o.log(`送信箱: 脇に置けない id=${it.id} ${errMsg(e)}`);
    }
    o.log(`送信箱: 受け付けられない物を脇に置いた（${OUTBOX_REJECT_AFTER} 回続けた） id=${it.id} to=${it.to} worker_id=${it.worker_id} ${msg}`);
    await pruneRejected();
    // 脇に置いた事を cap に知らせる（短く。知らせ自体が脇に置かれる時は知らせない）
    if (!it.id.startsWith("x-")) {
      const nid = `x-${it.id}`.slice(0, 120);
      await enqueueRaw({ id: nid, to: it.to, worker_id: it.worker_id, body: { status: "failed", content: `送れない報告を脇に置いた: report-id=${it.id} worker-id=${it.worker_id} 理由=${msg.slice(0, 200)}`, "report-id": nid, "worker-id": it.worker_id } });
    }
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
          ...(typeof d.sent_at === "number" ? { sent_at: d.sent_at } : {}),
          ...(isStr(d.question_id) ? { question_id: d.question_id } : {}),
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
  await pruneRejected();

  const sendItem = async (it: OutboxItem, resend: boolean): Promise<boolean> => {
    let r: SendOk;
    sending.add(it.id);
    try {
      r = await withTimeout(o.send(it.to, JSON.stringify(it.body)), "送信");
    } catch (e) {
      sending.delete(it.id);
      if (cancelled.delete(it.id)) {
        await drop(it, "質問が解けた（送れていない）", "消した");
        return true;
      }
      const emsg = errMsg(e);
      if (!isTransientSendError(emsg)) {
        const c = (rejects.get(it.id) ?? 0) + 1;
        rejects.set(it.id, c);
        if (c >= OUTBOX_REJECT_AFTER) {
          await setAside(it, emsg);
          return true;
        }
      } else {
        rejects.delete(it.id);
      }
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
    sending.delete(it.id);
    rejects.delete(it.id);
    backoff.delete(it.to);
    lastFail.delete(it.to);
    o.log(`送信箱: ${resend ? "送り直した" : "送った"} id=${it.id} to=${it.to} worker_id=${it.worker_id}`);
    let ver: string | undefined;
    try {
      ver = await withTimeout(o.brokerVersion(), "broker の版の取得");
    } catch {
      ver = undefined;
    }
    if (cancelled.delete(it.id) || !items.has(it.id)) {
      await drop(it, "質問が解けた（送った後）", "消した");
    } else if (brokerHolds(ver)) {
      await drop(it, `broker=${ver} が名前で預かる`, "消した");
    } else if (r.to_id === undefined) {
      // 宛先の登録が分からない: 確かめられないので 120 秒後に同じ id で送り直す形にはせず、期限まで残さず消す
      await drop(it, "宛先の登録 id が不明で確かめられない", "消した");
    } else {
      it.sent_to_id = r.to_id;
      it.sent_at = now();
      it.verify_at = it.sent_at + verifyMs;
      await write(it).catch((e: unknown) => o.log(`送信箱: 書けない id=${it.id} ${errMsg(e)}`));
    }
    return true;
  };

  const runCap = async (to: string, list: OutboxItem[]): Promise<void> => {
    for (const it of list) {
      if (closed) return;
      if (!items.has(it.id)) continue;
      const b = backoff.get(to);
      if (b !== undefined && b.at > now()) return;
      if (it.verify_at !== undefined && it.sent_to_id !== undefined) {
        if (it.verify_at > now()) continue;
        let alive = false;
        try {
          alive = await withTimeout(o.peerAlive(it.sent_to_id, it.sent_at ?? it.verify_at - verifyMs), "宛先の確かめ");
        } catch {
          // 確かめられない: 次の周回で
          continue;
        }
        if (alive) {
          await drop(it, "宛先の登録が在り、送った後に heartbeat が在った", "消した");
          continue;
        }
        delete it.verify_at;
        delete it.sent_to_id;
        delete it.sent_at;
        if (!(await sendItem(it, true))) return;
        continue;
      }
      if (!(await sendItem(it, false))) return;
    }
  };

  /** cap ごとに独立に進める。1 つの cap の待ち（最大 30 秒 × 件数）が、他の cap・期限の処理を遅らせない。 */
  const flush = async (): Promise<void> => {
    if (closed) return;
    for (const it of [...items.values()]) {
      const limit = it.question_id !== undefined ? Math.min(maxAge, questionAge) : maxAge;
      if (sending.has(it.id)) continue;
      if (now() - Date.parse(it.created_at) > limit) await drop(it, it.question_id !== undefined ? "質問の期限を越えた" : "期限（7 日）を越えた", "捨てた");
    }
    const caps = new Map<string, OutboxItem[]>();
    for (const it of [...items.values()].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))) {
      caps.set(it.to, [...(caps.get(it.to) ?? []), it]);
    }
    const started: Promise<void>[] = [];
    for (const [to, list] of caps) {
      if (capRunning.has(to)) continue;
      const p = runCap(to, list)
        .catch((e: unknown) => o.log(`送信箱: 周回の例外 to=${to} ${errMsg(e)}`))
        .finally(() => capRunning.delete(to));
      capRunning.set(to, p);
      started.push(p);
    }
    await Promise.all(started);
  };

  const cancelWhere = async (pred: (it: OutboxItem) => boolean, why: string): Promise<number> => {
    let n = 0;
    for (const it of [...items.values()]) {
      if (it.question_id === undefined || !pred(it)) continue;
      n++;
      if (sending.has(it.id)) cancelled.add(it.id);
      else await drop(it, why, "消した");
    }
    return n;
  };

  const enqueueRaw = async (n: { id: string; to: string; worker_id: string; body: Record<string, unknown>; question_id?: string }): Promise<void> => {
    if (!ID_OK.test(n.id)) throw new Error(`送信箱の id が不正: ${n.id}`);
    if (items.has(n.id)) return;
    const it: OutboxItem = { id: n.id, to: n.to, worker_id: n.worker_id, body: n.body, created_at: new Date(now()).toISOString(), ...(n.question_id !== undefined ? { question_id: n.question_id } : {}) };
    await write(it);
    items.set(it.id, it);
    await enforceLimits();
  };

  return {
    enqueue: enqueueRaw,
    cancelQuestion: (w) => cancelWhere((it) => it.question_id === w, "質問が解けた（答え・stop・時間切れ）"),
    cancelQuestionsTo: (to) => cancelWhere((it) => it.to === to, "質問が解けた（stop）"),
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
    has: (w, startedAt) => [...items.values()].some((i) => i.worker_id === w && (startedAt === undefined || i.id === `r-${w}-${Date.parse(startedAt)}`)),
    pending: () => [...items.values()],
  };
}
