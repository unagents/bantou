/**
 * 一時チャット（sub）の状態機械・上限・掃除。1 session に 1 つ。
 *   (none) → starting → active ⇄ parked → closing → closed
 * 起動・停止・時計・記録の置き場は全部引数で受ける（test は偽の物を渡す）。center の他の部品に依存しない。
 * 画面が消えた（購読 0）→ parked、10 分で閉じる。明示の close・main の停止/削除/リセッションでも閉じる。
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isTempKey, mainOf, tempKey, type TempChatInfo, type TempState } from "./types.js";

export const TEMP_MAX = 4;
export const TEMP_PARK_MS = 10 * 60 * 1000;
export const TEMP_SWEEP_MS = 30 * 1000;
export const TEMP_STOP_TIMEOUT_MS = 15 * 1000;

/** 起こした claude の process の持ち手。 */
export interface TempProcess {
  pid: number;
  /** stdin 閉じ → TERM → KILL の順の停止（今の会話の停止 = claude-stream-driver の stop と同じ）。 */
  stop(): Promise<void>;
  /** 打ち切り用の即時 KILL（process group）。 */
  kill(): void;
  /** 予期しない終了の通知（1 回）。 */
  onExit(cb: () => void): void;
  /** 孤児掃除の手がかり（起動時刻）。取れなければ undefined。 */
  startTime?: string;
}

export interface TempSpawnRequest {
  session: string;
  key: string;
  claudeSessionId: string;
}

/** 閉じる時の後片付け（記録の jsonl・添付・待ちの許可の依頼・token・hub の buffer）。失敗しても閉じる。 */
export interface TempCleanupInfo {
  session: string;
  key: string;
  claudeSessionId: string;
}

export interface TempTraceRec {
  key: string;
  session: string;
  claudeSessionId: string;
  pid: number;
  startTime?: string;
}

export interface TempTraceStore {
  load(): TempTraceRec[];
  save(recs: TempTraceRec[]): void;
}

export interface TempClock {
  now(): number;
  /** 単発の timer。戻り値は取り消し。 */
  setTimer(fn: () => void, ms: number): () => void;
}

export interface TempRegistryDeps {
  spawn(req: TempSpawnRequest): Promise<TempProcess>;
  cleanup(info: TempCleanupInfo): Promise<void> | void;
  clock: TempClock;
  trace?: TempTraceStore;
  newId?: () => string;
  max?: number;
  parkMs?: number;
  sweepMs?: number;
  stopTimeoutMs?: number;
  log?: (msg: string) => void;
}

/** startFailed = center が断った物でなく、起動の失敗・時間切れ（開き直せば開ける事が在る）。 */
export type TempOpenResult = { ok: true; info: TempChatInfo } | { ok: false; reason: string; startFailed?: true };
export type TempCloseWhy = "explicit" | "idle" | "evicted" | "main-stop" | "main-delete" | "main-resession" | "exit" | "shutdown" | "start-failed";

interface Entry {
  key: string;
  session: string;
  claudeSessionId: string;
  state: TempState;
  subscribers: number;
  openedAt: number;
  deadline?: number;
  parkedAt?: number;
  proc?: TempProcess;
  ready: Promise<TempOpenResult>;
  closed: Promise<void>;
  closing?: boolean;
  /** 起動の途中（spawn の完了待ち）。閉じる側は終わるまで待ち、上限の数にも数える。 */
  starting?: boolean;
}

export interface TempRegistry {
  open(session: string): Promise<TempOpenResult>;
  attach(key: string): TempChatInfo | undefined;
  detach(key: string): TempChatInfo | undefined;
  close(session: string, why?: TempCloseWhy): Promise<void>;
  /** main の停止・削除・リセッションの時に呼ぶ（一緒に閉じる）。 */
  closeForMain(session: string, why: "main-stop" | "main-delete" | "main-resession"): Promise<void>;
  closeAll(): Promise<void>;
  /** 期限切れを閉じる（timer から呼ばれる。test は直接呼べる）。 */
  sweep(): Promise<void>;
  get(session: string): TempChatInfo | undefined;
  list(): TempChatInfo[];
  /** 今在る sub の claude session id（history-import の除外用）。 */
  claudeSessionIds(): string[];
}

const uuid = (): string => globalThis.crypto.randomUUID();

export function createTempRegistry(deps: TempRegistryDeps): TempRegistry {
  const max = deps.max ?? TEMP_MAX;
  const parkMs = deps.parkMs ?? TEMP_PARK_MS;
  const sweepMs = deps.sweepMs ?? TEMP_SWEEP_MS;
  const stopTimeout = deps.stopTimeoutMs ?? TEMP_STOP_TIMEOUT_MS;
  const log = deps.log ?? (() => {});
  const entries = new Map<string, Entry>(); // key → entry（closed になったら外す）
  let cancelSweep: (() => void) | undefined;

  const info = (e: Entry): TempChatInfo => ({
    key: e.key,
    session: e.session,
    state: e.state,
    claudeSessionId: e.claudeSessionId,
    subscribers: e.subscribers,
    openedAt: e.openedAt,
    ...(e.deadline !== undefined ? { parkedUntil: e.deadline } : {}),
  });

  const persist = (): void => {
    if (!deps.trace) return;
    const recs: TempTraceRec[] = [];
    for (const e of entries.values()) if (e.proc) recs.push({ key: e.key, session: e.session, claudeSessionId: e.claudeSessionId, pid: e.proc.pid, ...(e.proc.startTime ? { startTime: e.proc.startTime } : {}) });
    try {
      deps.trace.save(recs);
    } catch {
      log("一時チャットの記録を書けない");
    }
  };

  const armSweep = (): void => {
    if (cancelSweep || entries.size === 0) return;
    cancelSweep = deps.clock.setTimer(() => {
      cancelSweep = undefined;
      void sweep().finally(armSweep);
    }, sweepMs);
  };

  const setIdle = (e: Entry): void => {
    e.deadline = deps.clock.now() + parkMs;
  };

  const doClose = (e: Entry, why: TempCloseWhy): Promise<void> => {
    if (e.closing) return e.closed;
    e.closing = true;
    e.state = "closing";
    e.deadline = undefined;
    log(`一時チャットを閉じる: session=${e.session} why=${why}`);
    let done!: () => void;
    e.closed = new Promise<void>((r) => (done = r));
    void (async () => {
      let cancelT: (() => void) | undefined;
      try {
        if (e.starting) await e.ready.catch(() => {}); // 起動が終わるまで待つ（その間も表に残り、上限に数える）
        if (e.proc) {
          const p = e.proc;
          const timeout = new Promise<void>((r) => {
            cancelT = deps.clock.setTimer(() => {
              try {
                p.kill();
              } catch {
                // もう居ない
              }
              r();
            }, stopTimeout);
          });
          await Promise.race([p.stop().catch(() => {}), timeout]);
        }
      } finally {
        cancelT?.();
        try {
          await deps.cleanup({ session: e.session, key: e.key, claudeSessionId: e.claudeSessionId });
        } catch {
          log(`一時チャットの後片付けに失敗: session=${e.session}`);
        }
        e.state = "closed";
        if (entries.get(e.key) === e) entries.delete(e.key);
        persist();
        if (entries.size === 0) {
          cancelSweep?.();
          cancelSweep = undefined;
        }
        done();
      }
    })();
    return e.closed;
  };

  async function sweep(): Promise<void> {
    const now = deps.clock.now();
    const due = [...entries.values()].filter((e) => !e.closing && e.deadline !== undefined && e.deadline <= now);
    await Promise.all(due.map((e) => doClose(e, "idle")));
  }

  async function open(session: string): Promise<TempOpenResult> {
    if (!session || session.includes("#")) return { ok: false, reason: "session 名が不正です" };
    const key = tempKey(session);
    const cur = entries.get(key);
    if (cur) {
      if (cur.closing) {
        await cur.closed; // 閉じ終わるのを待ち、新しく開く
        return open(session);
      }
      return cur.ready;
    }
    const live = [...entries.values()]; // 閉じている途中の物も（起動の途中で閉じた物を含む）まだ数える
    if (live.length >= max) {
      const parked = live.filter((e) => !e.closing && e.state === "parked").sort((a, b) => (a.parkedAt ?? 0) - (b.parkedAt ?? 0));
      if (parked.length === 0) return { ok: false, reason: `一時チャットは同時に ${max} 件までです。どれかを閉じてから開いてください。` };
      await doClose(parked[0], "evicted");
      return open(session);
    }
    const e: Entry = {
      key,
      session,
      claudeSessionId: (deps.newId ?? uuid)(),
      state: "starting",
      starting: true,
      subscribers: 0,
      openedAt: deps.clock.now(),
      ready: undefined as unknown as Promise<TempOpenResult>,
      closed: Promise.resolve(),
    };
    e.ready = (async (): Promise<TempOpenResult> => {
      try {
        const proc = await deps.spawn({ session, key, claudeSessionId: e.claudeSessionId });
        if (e.closing) {
          // 起動の途中で閉じられた
          try {
            await proc.stop();
          } catch {
            try {
              proc.kill();
            } catch {
              // もう居ない
            }
          }
          e.starting = false;
          return { ok: false, reason: "開く途中で閉じられました", startFailed: true };
        }
        e.starting = false;
        e.proc = proc;
        proc.onExit(() => {
          if (!e.closing) void doClose(e, "exit");
        });
        e.state = "active";
        if (e.subscribers === 0) setIdle(e); // 開く途中に画面がつながっていれば期限は付けない
        else e.deadline = undefined;
        persist();
        return { ok: true, info: info(e) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "原因不明";
        log(`一時チャットの起動に失敗: session=${session} ${msg.replace(/\s+/g, " ").slice(0, 400)}`);
        e.starting = false;
        void doClose(e, "start-failed");
        return { ok: false, reason: `一時チャットを起動できませんでした: ${msg}`, startFailed: true };
      }
    })();
    entries.set(key, e);
    armSweep();
    return e.ready;
  }

  return {
    open,
    attach(key) {
      const e = entries.get(key);
      if (!e || e.closing) return undefined;
      e.subscribers++;
      if (e.state === "parked" || e.state === "active") {
        e.state = "active";
        e.deadline = undefined;
        e.parkedAt = undefined;
      }
      return info(e);
    },
    detach(key) {
      const e = entries.get(key);
      if (!e || e.closing) return undefined;
      e.subscribers = Math.max(0, e.subscribers - 1);
      if (e.subscribers === 0 && e.state === "active") {
        e.state = "parked";
        e.parkedAt = deps.clock.now();
        setIdle(e);
      }
      return info(e);
    },
    async close(session, why = "explicit") {
      const e = entries.get(tempKey(session));
      if (e) await doClose(e, why);
    },
    async closeForMain(session, why) {
      const e = entries.get(tempKey(session));
      if (e) await doClose(e, why);
    },
    async closeAll() {
      await Promise.all([...entries.values()].map((e) => doClose(e, "shutdown")));
    },
    sweep,
    get(session) {
      const e = entries.get(tempKey(session));
      return e ? info(e) : undefined;
    },
    list: () => [...entries.values()].map(info),
    claudeSessionIds: () => [...entries.values()].map((e) => e.claudeSessionId),
  };
}

/* ---- center 再起動時の孤児掃除 ---- */

export interface ProcInspect {
  /** 引数の列 */
  args: string[];
  /** 起動時刻の印（/proc/<pid>/stat の starttime など） */
  startTime?: string;
}

export interface ReapDeps {
  trace: TempTraceStore;
  /** pid の process の引数と起動時刻。居なければ undefined。 */
  inspect(pid: number): ProcInspect | undefined;
  /** signal を子の process group へ。 */
  signal(pid: number, sig: "SIGTERM" | "SIGKILL"): void;
  /** 記録（jsonl）の後片付け。 */
  cleanup(info: TempCleanupInfo): Promise<void> | void;
  clock: TempClock;
  killGraceMs?: number;
  log?: (msg: string) => void;
}

/** 自分の記録に在る物だけを対象にする。pid の使い回しで別の process を止めない（session id の引数と起動時刻が合う時だけ止める）。 */
export async function reapStaleTemps(deps: ReapDeps): Promise<{ killed: number; skipped: number }> {
  const recs = deps.trace.load();
  let killed = 0;
  let skipped = 0;
  for (const r of recs) {
    const p = deps.inspect(r.pid);
    const sameArgs = p !== undefined && p.args.some((a, i) => (a === "--session-id" && p.args[i + 1] === r.claudeSessionId) || a === `--session-id=${r.claudeSessionId}`);
    // 起動時刻の記録が無い・合わない物は止めない（pid の使い回しで別の process を止めない）
    const sameTime = r.startTime !== undefined && p?.startTime === r.startTime;
    if (p && sameArgs && sameTime) {
      try {
        deps.signal(r.pid, "SIGTERM");
        killed++;
        deps.clock.setTimer(() => {
          const q = deps.inspect(r.pid);
          if (q && q.args.includes(r.claudeSessionId) && q.startTime === r.startTime) {
            try {
              deps.signal(r.pid, "SIGKILL");
            } catch {
              // 居ない
            }
          }
        }, deps.killGraceMs ?? 3000);
      } catch {
        // 居ない
      }
    } else if (p) skipped++;
    try {
      await deps.cleanup({ session: r.session, key: r.key, claudeSessionId: r.claudeSessionId });
    } catch {
      deps.log?.("孤児の後片付けに失敗");
    }
  }
  deps.trace.save([]);
  return { killed, skipped };
}

/** 記録を file（600）に置く。壊れていれば空として読む。 */
export function fileTraceStore(path: string): TempTraceStore {
  return {
    load() {
      try {
        const v: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!Array.isArray(v)) return [];
        return v.filter((r): r is TempTraceRec => typeof r === "object" && r !== null && typeof (r as TempTraceRec).pid === "number" && Number.isInteger((r as TempTraceRec).pid) && (r as TempTraceRec).pid > 1 && typeof (r as TempTraceRec).claudeSessionId === "string" && typeof (r as TempTraceRec).key === "string" && isTempKey((r as TempTraceRec).key) && mainOf((r as TempTraceRec).key) === (r as TempTraceRec).session);
      } catch {
        return [];
      }
    },
    save(recs) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(recs), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, path);
    },
  };
}
