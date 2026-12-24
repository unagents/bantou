/**
 * worker の起こし方の負荷管理。
 * - 同時に動かす worker は maxParallel 本まで（reply の起こし直しも数える）。
 * - 負荷平均（1 分）が CPU 数を超えている間は、空きが在っても新しく起こさない。
 * - launch は来た順の queue。空きが在ればすぐ起こし、worker が終わるたびに先頭を 1 本起こす。
 * - reply の起こし直しは queue では新しい launch より先（reply 同士は来た順）。同じ worker の run が終わっていること。
 * - stop は queue で待っている物も外す。
 */

import type { WorkerRunInput } from "./worker";

export const QUEUE_POLL_MS = 5000;

export interface Job {
  kind: "launch" | "reply";
  /** 起こした cap の名前（stop の照合用）。 */
  parentId: string;
  /** worker の id（reply の起こし直しは、同じ worker の run が終わってから）。 */
  workerId: string;
  /** 起こす入力（自己更新の再起動をまたいで queue の待ちを続けるため file に持つ）。 */
  input?: WorkerRunInput;
  /** 起こす。返った Promise が終わった時が、その worker の終わり。reject しない。 */
  start(): Promise<void>;
  /** 動いている worker を止める。 */
  abort(): void;
  /** queue で待っているうちに外された（stop）。 */
  cancelled?(): void;
  /** queue に入った（submit）。起こされる前に呼ぶ。 */
  queued?(): void;
  /** 待ちのまま server が止まる（file に持って次の起動で続ける）。開いている資源（tracker の ws）を閉じる。 */
  release?(): void;
  /** 待ちに入った時刻（ISO）。file に持ち、次の起動で待ちの長さを測る。 */
  queuedAt?: string;
}

/** 負荷の制限: 1 分の負荷平均が CPU 数 × これ以下の間だけ新しく起こす。 */
export const LOAD_FACTOR = 2;

export interface QueueOptions {
  maxParallel: number;
  /** CPU 数。負荷の上限は CPU 数 × LOAD_FACTOR（これを超えた 1 分の負荷平均の間は起こさない）。 */
  cpus: () => number;
  /** 1 分の負荷平均。 */
  loadavg1: () => number;
  pollMs?: number;
  log?: (msg: string) => void;
  /** 待っている物が変わった（入った・取り出された・外された）。file に持つため。 */
  onChange?: () => void;
}

export interface WorkQueue {
  submit(job: Job): void;
  /** parent-id の cap が起こした作業を全部止める（動いている物と queue で待っている物）。 */
  stop(parentId: string): { running: number; queued: number };
  /** 今の数。 */
  counts(): { running: number; queued: number };
  /** 新しい launch を queue から取り出すのをやめる（動いている worker と reply の起こし直しはそのまま。submit は受けて待たせる）。自己更新の待ちで使う。 */
  pause(): void;
  /** pause を解く（自己更新を取りやめた時）。 */
  resume(): void;
  /** queue で待っている物（取り出される順。reply が先）。 */
  waiting(): Job[];
  /** 動いている worker を全部止める。 */
  abortRunning(): number;
  /** timer を止める（動いている worker は止めない）。 */
  close(): void;
  /** 同時実行の上限を変える。次に起こす判断から効く。下げても動いている worker は止めない。上げたら待ちをすぐ見直す。 */
  setMaxParallel(n: number): void;
  /** 今の同時実行の上限。 */
  maxParallel(): number;
}

export function createWorkQueue(o: QueueOptions): WorkQueue {
  const log = o.log ?? (() => {});
  const replies: Job[] = [];
  const launches: Job[] = [];
  const running = new Set<Job>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let paused = false;
  let maxParallel = o.maxParallel;

  const waiting = (): number => replies.length + launches.length;

  /** 同じ worker の run が動いている間は、その reply の起こし直しは起こせない。 */
  const workerRunning = (workerId: string): boolean => [...running].some((j) => j.workerId === workerId);

  /** 起こす物: reply（同じ worker の run が終わっている物の先頭。待っている reply は飛ばす）、無ければ launch の先頭。 */
  const next = (): Job | undefined => {
    const i = replies.findIndex((r) => !workerRunning(r.workerId));
    if (i >= 0) return replies.splice(i, 1)[0];
    // pause 中は新しい launch だけ取り出さない（reply は取り出す）
    return paused ? undefined : launches.shift();
  };

  /** 空きと負荷が許す限り先頭から起こす。 */
  const changed = (): void => {
    try {
      o.onChange?.();
    } catch (e) {
      log(`queue の変化の知らせで例外: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const pump = (): void => {
    let took = false;
    while (!closed && waiting() > 0 && running.size < maxParallel && o.loadavg1() <= o.cpus() * LOAD_FACTOR) {
      const job = next();
      if (job === undefined) break;
      took = true;
      running.add(job);
      void job
        .start()
        .catch((e: unknown) => log(`worker の実行で例外: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => {
          running.delete(job);
          pump();
        });
    }
    if (took) changed();
    // 待っていて動かせない（負荷が高い・満席）間は、再確認の timer を持つ。満席は worker の終了で pump される
    if (!closed && (paused ? replies.length > 0 : waiting() > 0)) {
      if (timer === undefined) {
        timer = setInterval(pump, o.pollMs ?? QUEUE_POLL_MS);
        timer.unref?.();
      }
    } else if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  return {
    submit(job) {
      // 同じ cap の同じ requestId の launch が待ちか稼働中なら、後から来た方は入れない（二重起動の防止。requestId の無い launch は今のまま）
      const rid = job.kind === "launch" ? job.input?.requestId : undefined;
      if (rid !== undefined && [...launches, ...running].some((j) => j !== job && j.kind === "launch" && j.parentId === job.parentId && j.input?.requestId === rid)) {
        log(`同じ requestId の launch は queue に入れない: worker_id=${job.workerId} parent_id=${job.parentId}`);
        try {
          job.cancelled?.();
        } catch (e) {
          log(`queue に入れなかった知らせで例外: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      (job.kind === "reply" ? replies : launches).push(job);
      try {
        job.queued?.();
      } catch (e) {
        log(`queue に入れた知らせで例外: ${e instanceof Error ? e.message : String(e)}`);
      }
      changed();
      pump();
    },
    stop(parentId) {
      let queued = 0;
      for (const list of [replies, launches]) {
        for (let i = list.length - 1; i >= 0; i--) {
          const j = list[i] as Job;
          if (j.parentId !== parentId) continue;
          list.splice(i, 1);
          j.cancelled?.();
          queued++;
        }
      }
      let stopped = 0;
      for (const j of running) {
        if (j.parentId !== parentId) continue;
        j.abort();
        stopped++;
      }
      if (queued > 0) changed();
      pump();
      return { running: stopped, queued };
    },
    counts: () => ({ running: running.size, queued: waiting() }),
    pause() {
      paused = true;
      pump();
    },
    resume() {
      paused = false;
      pump();
    },
    waiting: () => [...replies, ...launches],
    abortRunning() {
      for (const j of running) j.abort();
      return running.size;
    },
    close() {
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
    setMaxParallel(n) {
      const before = maxParallel;
      maxParallel = n;
      log(`worker の同時実行の上限を変えた: ${before} → ${n}`);
      if (n > before) pump();
    },
    maxParallel: () => maxParallel,
  };
}
