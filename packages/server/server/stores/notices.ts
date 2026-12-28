/**
 * 起動の時に cap へ送る failed の知らせ（前の実行で止まった worker・起こさない待ちの job）を持つ（<workspace>/failed-notices.json）。
 * 送れた物だけ記録から消す。送れなかった物は file に残し、messenger の接続の後と一定の間隔で送り直す（最初に持ってから maxAgeMs を越えたら捨てる）。
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const NOTICES_FILE = "failed-notices.json";
/** 送り直しの間隔（ms）。 */
export const NOTICE_RETRY_MS = 60_000;
/** 送り直す期間の上限（ms）。 */
export const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface FailedNotice {
  /** 重ねないための鍵（worker_id と知らせの種類）。 */
  key: string;
  to: string;
  worker_id: string;
  content: string;
  created_at: string;
}

export interface NoticeBox {
  /** 知らせを足す（同じ key は 1 回だけ）。file に持つ。 */
  add(n: Omit<FailedNotice, "created_at"> & { created_at?: string }): Promise<void>;
  /** 持っている知らせを送る。送れた物は消す。 */
  sendAll(): Promise<void>;
  /** 一定の間隔で sendAll する timer を始める。 */
  start(): void;
  close(): void;
  pending(): FailedNotice[];
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

async function readNotices(path: string): Promise<FailedNotice[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return [];
  }
  try {
    const d = JSON.parse(raw) as { notices?: unknown };
    if (!Array.isArray(d.notices)) return [];
    return d.notices.flatMap((x: unknown) => {
      const r = x as Record<string, unknown> | null;
      if (typeof r !== "object" || r === null || !isStr(r.key) || !isStr(r.to) || !isStr(r.worker_id) || !isStr(r.content) || !isStr(r.created_at)) return [];
      return [{ key: r.key, to: r.to, worker_id: r.worker_id, content: r.content, created_at: r.created_at }];
    });
  } catch {
    return [];
  }
}

export async function createNoticeBox(o: {
  workspace: string;
  send: (to: string, body: { status: "failed"; content: string }, notice: FailedNotice) => Promise<void>;
  log: (msg: string) => void;
  retryMs?: number;
  maxAgeMs?: number;
  now?: () => number;
}): Promise<NoticeBox> {
  const path = join(o.workspace, NOTICES_FILE);
  const now = o.now ?? Date.now;
  const maxAge = o.maxAgeMs ?? NOTICE_MAX_AGE_MS;
  const items = new Map<string, FailedNotice>();
  for (const n of await readNotices(path)) items.set(n.key, n);
  let timer: ReturnType<typeof setInterval> | undefined;
  let sending: Promise<void> | undefined;
  let closed = false;

  const save = async (): Promise<void> => {
    try {
      if (items.size === 0) {
        await rm(path, { force: true });
        return;
      }
      await mkdir(o.workspace, { recursive: true });
      const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(tmp, JSON.stringify({ notices: [...items.values()] }) + "\n", { mode: 0o600 });
      await rename(tmp, path);
    } catch (e) {
      o.log(`cap への知らせを file に持てない: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const sendOnce = async (): Promise<void> => {
    let changed = false;
    for (const n of [...items.values()]) {
      if (closed) break;
      const created = Date.parse(n.created_at);
      if (Number.isNaN(created)) {
        o.log(`cap への知らせの created_at が日時として読めないので、期限切れとして捨てた: to=${n.to} worker_id=${n.worker_id} created_at=${n.created_at}`);
        items.delete(n.key);
        changed = true;
        continue;
      }
      if (now() - created > maxAge) {
        o.log(`cap への知らせを送れないまま期限を越えたので捨てた: to=${n.to} worker_id=${n.worker_id}`);
        items.delete(n.key);
        changed = true;
        continue;
      }
      try {
        await o.send(n.to, { status: "failed", content: n.content }, n);
        o.log(`cap へ返信: to=${n.to} worker_id=${n.worker_id} report status=failed`);
        items.delete(n.key);
        changed = true;
      } catch (e) {
        o.log(`cap へ返信できない（後で送り直す）: to=${n.to} worker_id=${n.worker_id} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (changed) await save();
  };

  const sendAll = async (): Promise<void> => {
    // 送りは直列（同じ知らせを重ねて送らない）
    while (sending !== undefined) await sending;
    if (items.size === 0) return;
    sending = sendOnce().finally(() => {
      sending = undefined;
    });
    await sending;
  };

  return {
    async add(n) {
      if (items.has(n.key)) return;
      items.set(n.key, { ...n, created_at: n.created_at ?? new Date(now()).toISOString() });
      await save();
    },
    sendAll,
    start() {
      if (timer !== undefined || closed) return;
      timer = setInterval(() => {
        if (items.size > 0 && sending === undefined) void sendAll();
      }, o.retryMs ?? NOTICE_RETRY_MS);
      timer.unref?.();
    },
    close() {
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
    pending: () => [...items.values()],
  };
}
