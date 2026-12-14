/**
 * 1 session = 1 process を守る（計画の単位 B8。設計 2.1 の process-guard.ts、1 節の実測 9）。
 *
 * 同じ claude の会話を 2 つの process で resume すると、CLI は止めず同じ jsonl に両方書いて壊れる。
 * これを center の側で止める。守りは 2 段:
 *   1. memory の map（session → 予約）。同じ center の中の 2 回目の起動を断る。
 *   2. session の置き場の lock file（`conversation.lock`、本人だけ読み書き 0600）。別の center・前の center の残りを見る。
 *      形: `{"v":1,"centerPid":<起こした center の pid>,"pid":<claude の pid か null>,"startedAt":<起動の時刻 ms>,"sessionId":<claude の session_id か null>}`
 *      pid は起こす前は null（予約だけ）。起こした後に `attach(pid)` で書く。
 *
 * 流れ: `claim(session)` → 起こす → `attach(pid, sessionId)` → 止めたら `release()`。
 *   claim は lock に生きた pid（無ければ centerPid）が在れば断る（"locked"）。死んでいれば lock を消して取る。
 * center の起動の時は `reapStale(session)`: 残った lock の pid が生きていて、argv が stream の claude なら止める
 *   （`agents/claude/reap.ts` の決まり: SIGTERM → graceMs → SIGKILL の直前に argv を照合し直す）。死んでいれば lock を消すだけ。
 *   pid が別の物に使い回されている（argv が合わない）時は signal を送らず lock だけ消す。
 * 今の TUI の道（remote-control の孤児の回収 `reapOrphans`）は変えない。
 */
import { mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, closeSync, renameSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { isPidAlive, listProcesses, type ProcInfo } from "../agents/claude/reap.js";

export const LOCK_FILE_NAME = "conversation.lock";

export type GuardLock = {
  v: 1;
  centerPid: number;
  pid: number | null;
  startedAt: number;
  sessionId: string | null;
};

export type GuardRefusal = { ok: false; reason: "running" | "locked"; pid?: number };
export type GuardClaim = {
  ok: true;
  /** 起こした claude の pid（と分かっていれば session_id）を lock に書く */
  attach(pid: number, sessionId?: string | null): void;
  /** 予約と lock を外す（何度呼んでもよい） */
  release(): void;
};

export type ReapResult = "none" | "removed" | "reaped" | "kept";

export interface ProcessGuardOptions {
  /** session の lock file の置き場（session の dir の `conversation.lock`） */
  lockPath(session: string): string;
  isAlive?: (pid: number) => boolean;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  list?: () => Promise<ProcInfo[] | null>;
  /** 残った pid が stream の claude か（pid の使い回しを見分ける）。既定は argv に `stream-json` が在る */
  isStreamProcess?: (proc: ProcInfo, lock: GuardLock) => boolean;
  graceMs?: number;
  pollMs?: number;
  selfPid?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface ProcessGuard {
  claim(session: string): GuardClaim | GuardRefusal;
  isRunning(session: string): boolean;
  readLock(session: string): GuardLock | null;
  /** center の起動の時に呼ぶ。前の center が残した process を片づける */
  reapStale(session: string): Promise<ReapResult>;
}

export const lockFileIn = (sessionDir: string): string => join(sessionDir, LOCK_FILE_NAME);

const defaultIsStream = (p: ProcInfo): boolean => p.command.split(/\s+/).includes("stream-json");

function parseLock(text: string): GuardLock | null {
  try {
    const v = JSON.parse(text) as Partial<GuardLock>;
    if (typeof v !== "object" || v === null || typeof v.centerPid !== "number") return null;
    return {
      v: 1,
      centerPid: v.centerPid,
      pid: typeof v.pid === "number" ? v.pid : null,
      startedAt: typeof v.startedAt === "number" ? v.startedAt : 0,
      sessionId: typeof v.sessionId === "string" ? v.sessionId : null,
    };
  } catch {
    return null;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createProcessGuard(o: ProcessGuardOptions): ProcessGuard {
  const isAlive = o.isAlive ?? isPidAlive;
  const kill = o.kill ?? ((pid: number, sig: NodeJS.Signals) => void process.kill(pid, sig));
  const list = o.list ?? listProcesses;
  const isStream = o.isStreamProcess ?? defaultIsStream;
  const selfPid = o.selfPid ?? process.pid;
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  const graceMs = o.graceMs ?? 3000;
  const pollMs = o.pollMs ?? 50;
  const running = new Map<string, symbol>();

  const readLock = (session: string): GuardLock | null => {
    let text: string;
    try {
      text = readFileSync(o.lockPath(session), "utf8");
    } catch {
      return null;
    }
    return parseLock(text);
  };
  const readRaw = (session: string): string | null => {
    try {
      return readFileSync(o.lockPath(session), "utf8");
    } catch {
      return null;
    }
  };
  /** 読んだ時と中身が同じ時だけ消す（2 つの center が同じ死んだ lock を見た時、後の方が先の方の新しい lock を消さない）。 */
  const removeLockIfSame = (session: string, seen: string): boolean => {
    if (readRaw(session) !== seen) return false;
    removeLock(session);
    return true;
  };
  const removeLock = (session: string) => {
    try {
      unlinkSync(o.lockPath(session));
    } catch {
      /* 無い */
    }
  };
  /** lock を本人だけ（0600）で書く。新しく作る時は排他（wx）、書き換えは一時の file から rename。 */
  const writeLock = (session: string, lock: GuardLock, exclusive: boolean): boolean => {
    const path = o.lockPath(session);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const body = JSON.stringify(lock) + "\n";
    if (exclusive) {
      let fd: number;
      try {
        fd = openSync(path, "wx", 0o600);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e;
      }
      try {
        writeFileSync(fd, body);
      } finally {
        closeSync(fd);
      }
      chmodSync(path, 0o600);
      return true;
    }
    const tmp = `${path}.${selfPid}.tmp`;
    writeFileSync(tmp, body, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
    return true;
  };
  /** lock の持ち主が生きているか（claude の pid、無ければ予約した center の pid）。 */
  const holderAlive = (lock: GuardLock): number | null => {
    const holder = lock.pid ?? lock.centerPid;
    if (lock.pid === null && lock.centerPid === selfPid) return null; // 自分の予約の残り（map に無い）
    return isAlive(holder) ? holder : null;
  };

  return {
    claim(session) {
      if (running.has(session)) return { ok: false, reason: "running" };
      const raw = readRaw(session);
      const lock = raw === null ? null : parseLock(raw);
      if (raw !== null && lock) {
        const alive = holderAlive(lock);
        if (alive !== null) return { ok: false, reason: "locked", pid: alive };
        log(`process-guard: 死んだ lock を消す session=${session} pid=${lock.pid ?? lock.centerPid}`);
        // 消す直前に読み直し、別の center が書き換えていれば消さない（下の排他の作成で断られる）
        removeLockIfSame(session, raw);
      } else if (raw !== null) {
        removeLockIfSame(session, raw);
      }
      const base: GuardLock = { v: 1, centerPid: selfPid, pid: null, startedAt: now(), sessionId: null };
      if (!writeLock(session, base, true)) {
        // 読んだ後に別の center が取った
        const other = readLock(session);
        return { ok: false, reason: "locked", pid: other?.pid ?? other?.centerPid };
      }
      const token = Symbol(session);
      running.set(session, token);
      let released = false;
      return {
        ok: true,
        attach(pid, sessionId = null) {
          if (released) return;
          writeLock(session, { ...base, pid, startedAt: now(), sessionId }, false);
        },
        release() {
          if (released) return;
          released = true;
          if (running.get(session) === token) running.delete(session);
          const cur = readLock(session);
          if (cur && cur.centerPid === selfPid) removeLock(session);
        },
      };
    },
    isRunning: (session) => running.has(session),
    readLock,
    async reapStale(session) {
      if (running.has(session)) return "kept";
      const lock = readLock(session);
      if (!lock) return "none";
      // 別の生きた center が持つ lock（その center の claude）は止めない
      if (lock.centerPid !== selfPid && isAlive(lock.centerPid)) {
        log(`process-guard: lock は生きた別の center (pid=${lock.centerPid}) の物。止めない session=${session}`);
        return "kept";
      }
      if (lock.pid === null || !isAlive(lock.pid)) {
        removeLock(session);
        return "removed";
      }
      const pid = lock.pid;
      let groupLeader = false;
      const match = async (): Promise<boolean> => {
        const p = (await list())?.find((x) => x.pid === pid);
        if (p === undefined || !isStream(p, lock)) return false;
        groupLeader = p.pgid === pid;
        return true;
      };
      if (!(await match())) {
        log(`process-guard: lock の pid=${pid} は stream の claude でない（使い回し）。signal を送らず lock を消す session=${session}`);
        removeLock(session);
        return "removed";
      }
      const send = (sig: NodeJS.Signals) => {
        // group の leader なら group へ（孫の MCP server 等も止める）
        if (groupLeader) {
          try {
            kill(-pid, sig);
            return;
          } catch {
            /* group が無ければ pid へ */
          }
        }
        try {
          kill(pid, sig);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH") log(`process-guard: signal 送信失敗 pid=${pid} ${(e as Error).message}`);
        }
      };
      log(`process-guard: 残った claude を止める SIGTERM session=${session} pid=${pid}`);
      send("SIGTERM");
      const deadline = now() + graceMs;
      while (isAlive(pid) && now() < deadline) await sleep(pollMs);
      if (isAlive(pid) && (await match())) {
        log(`process-guard: SIGKILL session=${session} pid=${pid}（${graceMs}ms 以内に終わらず）`);
        send("SIGKILL");
      }
      removeLock(session);
      return "reaped";
    },
  };
}
