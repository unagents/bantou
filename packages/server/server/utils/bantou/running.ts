/**
 * 動いている worker の記録（<workspace>/running-workers.json）。worker を起こす時に足し、終わったら消す。
 * server が想定外に終わる（SIGKILL・落ちる）と記録が残るので、次の起動でそれを読み、worker の process が居なければ cap へ失敗を 1 回知らせる。
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const RUNNING_FILE = "running-workers.json";

/** worker（claude）を起こす時に server が環境に付ける印。値はその worker の id。前の worker の group の残りを見分ける。 */
export const WORKER_MARK_ENV = "BANTOU_WORKER_ID";

export interface RunningRecord {
  parent_id: string;
  worker_id: string;
  /** launch の送り手（center の名前）。 */
  sender?: string;
  started_at: string;
  /** claude の process の pid（起こせた後）。 */
  pid?: number;
  /** pid の process の起動時刻（pid の使い回しを見分ける。読めなければ無い）。 */
  pid_started?: string;
  /** server の stop の訳（update・SIGTERM など）。想定外の終わり（落ちた・SIGKILL）では無い。 */
  stop_reason?: string;
}

export interface RunningBookWriter {
  add(r: RunningRecord): void;
  setPid(workerId: string, pid: number): void;
  remove(workerId: string): void;
}

export interface RunningBook extends RunningBookWriter {
  /** server の stop の訳を、残っている記録の全部に書く（次の起動の知らせの文に使う）。 */
  setStopReason(reason: string): void;
  /** 書き込みが全部終わるまで待つ。 */
  flush(): Promise<void>;
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** 前の実行が残した記録を読む（無い・壊れていれば空）。 */
export async function readRunning(workspace: string): Promise<RunningRecord[]> {
  let raw: string;
  try {
    raw = await readFile(join(workspace, RUNNING_FILE), "utf8");
  } catch {
    return [];
  }
  try {
    const d = JSON.parse(raw) as { workers?: unknown };
    if (!Array.isArray(d.workers)) return [];
    return d.workers.flatMap((x: unknown) => {
      const r = x as Record<string, unknown> | null;
      if (typeof r !== "object" || r === null || !isStr(r.parent_id) || !isStr(r.worker_id) || !isStr(r.started_at)) return [];
      return [
        {
          parent_id: r.parent_id,
          worker_id: r.worker_id,
          ...(isStr(r.sender) ? { sender: r.sender } : {}),
          started_at: r.started_at,
          ...(typeof r.pid === "number" && Number.isInteger(r.pid) && r.pid > 0 ? { pid: r.pid } : {}),
          ...(isStr(r.pid_started) ? { pid_started: r.pid_started } : {}),
          ...(isStr(r.stop_reason) ? { stop_reason: r.stop_reason } : {}),
        },
      ];
    });
  } catch {
    return [];
  }
}

/**
 * pid の process の起動時刻（pid の使い回しを見分ける印）。Linux は boot id と /proc/<pid>/stat の 22 番目の欄（starttime）、
 * macOS ほかは `ps -o lstart= -p <pid>`。読めなければ undefined。
 */
export function processStartTime(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // 2 番目の欄（comm）は括弧の中に空白を含みうるので、最後の ")" の後から数える（")" の後の 1 個目が 3 番目の欄）
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const start = rest[22 - 3];
      if (start === undefined || start === "") return undefined;
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return `${boot}:${start}`;
    }
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out === "" ? undefined : out;
  } catch {
    return undefined;
  }
}

/** pid の process が居るか。started（記録の起動時刻）が在り、今の起動時刻と違えば、pid が使い回された別の process なので居ないと見なす。 */
export function processAlive(pid: number | undefined, started?: string, startTime: (pid: number) => string | undefined = processStartTime): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  if (started === undefined) return true;
  const now = startTime(pid);
  return now === undefined || now === started;
}

/**
 * 前の実行の worker を止めた結果。gone: 居ない・止めた。orphan: 頭は居ないが group の残り（前の worker の子）が居たので止めた。
 * stuck: 止められない。unverified: 起動時刻を確かめられないので kill しなかった。
 * orphan_unverified: 頭は居ないが group が居り、前の worker の物と確かめられないので kill しなかった。
 */
export type KillResult = "gone" | "orphan" | "stuck" | "unverified" | "orphan_unverified";

/** pid を頭にする process group に、まだ process が居るか（EPERM は居ると見なす）。 */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * 頭（pid）の process は居ないが、pid を id にする process group にまだ process が居るか。
 * group の id は、group に process が居る間は別の process に使い回されないので、これは前の worker の group の残り。
 */
export function orphanGroupAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EPERM") return false;
  }
  return groupAlive(pid);
}

/** /proc を読む道（test で差し替える）。読めなければ undefined。 */
export interface ProcReader {
  platform: NodeJS.Platform;
  bootId(): string | undefined;
  pids(): number[] | undefined;
  stat(pid: number): string | undefined;
  environ(pid: number): string | undefined;
}

const tryRead = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

export const procReader: ProcReader = {
  platform: process.platform,
  bootId: () => tryRead("/proc/sys/kernel/random/boot_id")?.trim() || undefined,
  pids: () => {
    try {
      return readdirSync("/proc").flatMap((n) => (/^\d+$/.test(n) ? [Number(n)] : []));
    } catch {
      return undefined;
    }
  },
  stat: (pid) => tryRead(`/proc/${pid}/stat`),
  environ: (pid) => tryRead(`/proc/${pid}/environ`),
};

/** /proc/<pid>/stat の pgrp（5 番目）と starttime（22 番目）。comm は括弧の中に空白を含みうるので最後の ")" の後から数える。 */
function parseStat(stat: string): { pgrp: number; start: bigint } | undefined {
  const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const pgrp = Number(rest[5 - 3]);
  const start = rest[22 - 3];
  if (!Number.isInteger(pgrp) || start === undefined || !/^\d+$/.test(start)) return undefined;
  return { pgrp, start: BigInt(start) };
}

/**
 * 頭（pgid）の居ない group が、前の実行の worker（workerId）の group の残りだと確かめられるか。全部を満たす時だけ true:
 * Linux で /proc が読める。記録の起動時刻（started = "<boot id>:<starttime>"）が在り、その boot id が今と同じ。
 * pgrp が pgid の process が 1 つ以上居て、どれの starttime も記録の starttime 以上（記録より古い process は前の worker の子でない）。
 * そのうち少なくとも 1 つの環境に、server が worker を起こす時に付ける印（BANTOU_WORKER_ID=<workerId>）が在る。
 */
export function orphanGroupVerified(pgid: number, started: string | undefined, workerId: string | undefined, proc: ProcReader = procReader): boolean {
  if (proc.platform !== "linux" || started === undefined || workerId === undefined) return false;
  const i = started.lastIndexOf(":");
  if (i <= 0) return false;
  const recBoot = started.slice(0, i);
  const recStart = started.slice(i + 1);
  if (!/^\d+$/.test(recStart)) return false;
  const boot = proc.bootId();
  if (boot === undefined || boot !== recBoot) return false;
  const pids = proc.pids();
  if (pids === undefined) return false;
  const members: number[] = [];
  for (const p of pids) {
    const raw = proc.stat(p);
    if (raw === undefined) continue;
    const st = parseStat(raw);
    if (st === undefined || st.pgrp !== pgid) continue;
    if (st.start < BigInt(recStart)) return false;
    members.push(p);
  }
  if (members.length === 0) return false;
  const mark = `${WORKER_MARK_ENV}=${workerId}`;
  return members.some((p) => (proc.environ(p) ?? "").split("\0").includes(mark));
}

/**
 * 頭の居ない group の残りを止める。group に SIGTERM、graceMs の間に居なくならなければ SIGKILL。
 * SIGKILL の直前に、group が居るか・前の worker の物と今も確かめられるかを見直し、確かめられなければ送らない（stuck）。
 */
async function killOrphanGroup(
  pid: number,
  graceMs: number,
  log: (msg: string) => void,
  kill: (pid: number, sig: NodeJS.Signals) => void,
  verify: () => boolean,
  alive: (pid: number) => boolean,
): Promise<KillResult> {
  log(`前の実行の worker の頭は居ないが group の残りが居るので止める: pid=${pid}`);
  const sendGroup = (sig: NodeJS.Signals): void => {
    try {
      kill(-pid, sig);
    } catch {
      // 既に居ない
    }
  };
  sendGroup("SIGTERM");
  const until = Date.now() + graceMs;
  while (Date.now() < until) {
    await sleep(50);
    if (!alive(pid)) return "orphan";
  }
  // SIGKILL の直前にもう一度見て、居なければ送らない。前の worker の物と確かめられなくなっていれば送らない
  if (!alive(pid)) return "orphan";
  if (!verify()) {
    log(`前の実行の worker の group の残りを SIGKILL の直前に確かめられないので送らない: pid=${pid}`);
    return "stuck";
  }
  log(`前の実行の worker の group の残りが SIGTERM で終わらないので group に SIGKILL: pid=${pid}`);
  sendGroup("SIGKILL");
  for (let i = 0; i < 20; i++) {
    await sleep(50);
    if (!alive(pid)) return "orphan";
  }
  return "stuck";
}

/** killWorkerGroup の頭の居ない group の道の差し替え（test 用）。 */
export interface OrphanOptions {
  /** 記録の worker の id（印の確かめに使う）。無ければ orphan の道では止めない。 */
  workerId?: string;
  /** 前の worker の group の残りと確かめる関数。 */
  verify?: (pgid: number, started: string | undefined, workerId: string | undefined) => boolean;
  /** 頭の居ない group が居るか。 */
  orphanAlive?: (pid: number) => boolean;
  /** group に process が居るか。 */
  groupAlive?: (pid: number) => boolean;
}

/**
 * 前の実行の worker（claude は detached で、pid が process group の頭）を止める。
 * 記録の起動時刻（started）が在り、今読んだ起動時刻と一致した時だけ kill する（pid の使い回しで別の process を止めない）。
 * 記録に起動時刻が無い・今の起動時刻を読めない時は kill せず unverified を返す。
 * group に SIGTERM を送り、graceMs の間に居なくならなければ SIGKILL。頭が消えても group が残っていれば group に SIGKILL を送る。
 * 頭が既に居なくても group の残りが居れば（orphanGroupAlive）、前の worker の group の残りと確かめられた時（orphanGroupVerified）だけ止めて orphan を返す。
 * 確かめられなければ止めず orphan_unverified を返す（頭の居ない group は、pid が使い回された無関係の group かもしれない）。
 * kill は signal を送る関数（test で差し替える）。
 */
export async function killWorkerGroup(
  pid: number,
  started: string | undefined,
  graceMs = 3000,
  log: (msg: string) => void = () => {},
  startTime: (pid: number) => string | undefined = processStartTime,
  kill: (pid: number, sig: NodeJS.Signals) => void = (p, sig) => void process.kill(p, sig),
  orphan: OrphanOptions = {},
): Promise<KillResult> {
  if (!processAlive(pid, started, startTime)) {
    if (!(orphan.orphanAlive ?? orphanGroupAlive)(pid)) return "gone";
    const verify = (): boolean => (orphan.verify ?? orphanGroupVerified)(pid, started, orphan.workerId);
    if (!verify()) {
      log(`前の実行の worker の頭は居ないが group が居る。前の worker の物と確かめられないので kill しない: pid=${pid}`);
      return "orphan_unverified";
    }
    return killOrphanGroup(pid, graceMs, log, kill, verify, orphan.groupAlive ?? groupAlive);
  }
  if (started === undefined) {
    log(`前の実行の worker の記録に起動時刻が無いので kill しない: pid=${pid}`);
    return "unverified";
  }
  const now = startTime(pid);
  if (now === undefined) {
    log(`前の実行の worker の今の起動時刻を読めないので kill しない: pid=${pid}`);
    return "unverified";
  }
  if (now !== started) return "gone";
  // ここから先は、確かめの通った group だけに送る
  const headAlive = (): boolean => processAlive(pid, started, startTime);
  const send = (sig: NodeJS.Signals): void => {
    try {
      kill(-pid, sig);
    } catch {
      // group が無い（頭が group を作っていない）時は、確かめの通った頭が今も同じ process の時だけ、その process に送る
      if (!headAlive()) return;
      try {
        kill(pid, sig);
      } catch {
        // 既に居ない
      }
    }
  };
  const gone = (): boolean => !headAlive() && !groupAlive(pid);
  send("SIGTERM");
  const until = Date.now() + graceMs;
  while (Date.now() < until) {
    await sleep(50);
    if (gone()) return "gone";
  }
  // SIGKILL の直前にもう一度見て、頭も group も居なければ送らない
  if (gone()) return "gone";
  if (headAlive()) {
    log(`前の実行の worker が SIGTERM で終わらないので SIGKILL: pid=${pid}`);
    send("SIGKILL");
  } else {
    // 頭は消えたが group の残りが居る（頭が消えたので process 単体への fallback はしない）
    log(`前の実行の worker の頭は終わったが group が残っているので group に SIGKILL: pid=${pid}`);
    try {
      kill(-pid, "SIGKILL");
    } catch {
      // 既に居ない
    }
  }
  for (let i = 0; i < 20; i++) {
    await sleep(50);
    if (gone()) return "gone";
  }
  return "stuck";
}

/** 記録を持つ。変わるたびに file を書き直す（一時 file から rename。書き込みは直列、続けて変わった分はまとめる）。空なら file を消す。 */
export function createRunningBook(workspace: string, log: (msg: string) => void): RunningBook {
  const path = join(workspace, RUNNING_FILE);
  const records = new Map<string, RunningRecord>();
  let dirty = false;
  let writing: Promise<void> | undefined;

  const write = async (): Promise<void> => {
    while (dirty) {
      dirty = false;
      try {
        if (records.size === 0) {
          await rm(path, { force: true });
        } else {
          await mkdir(workspace, { recursive: true });
          const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
          await writeFile(tmp, JSON.stringify({ workers: [...records.values()] }) + "\n", { mode: 0o600 });
          await rename(tmp, path);
        }
      } catch (e) {
        log(`動いている worker の記録を書けない: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  const changed = (): void => {
    dirty = true;
    if (writing !== undefined) return;
    writing = write().finally(() => {
      writing = undefined;
    });
  };

  return {
    add(r) {
      records.set(r.worker_id, r);
      changed();
    },
    setPid(workerId, pid) {
      const r = records.get(workerId);
      if (r === undefined) return;
      const started = processStartTime(pid);
      records.set(workerId, { ...r, pid, ...(started !== undefined ? { pid_started: started } : {}) });
      changed();
    },
    setStopReason(reason) {
      if (records.size === 0) return;
      for (const [k, r] of records) records.set(k, { ...r, stop_reason: reason });
      changed();
    },
    remove(workerId) {
      if (records.delete(workerId)) changed();
    },
    async flush() {
      // 書き込みの途中で増えた分も書き終えるまで待つ
      while (writing !== undefined) await writing;
    },
  };
}

/** 前の実行が残した file を、今の記録（起動直後なので空）で置き換える。 */
export async function clearRunning(workspace: string): Promise<void> {
  await rm(join(workspace, RUNNING_FILE), { force: true });
}
