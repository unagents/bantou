/**
 * 実行子の子孫の控え。SDK は道具の command を別の process group で起こすので、実行子が落ちる（kill される）と、group への signal が届かず command が残る。
 * 実行子が死ぬと親子のつながりは消える（ppid が 1 になる）為、道具が動いている間に控えておき、落ちた時に止める。
 * 控えるのは pid・group・始まりの時刻だけ（argv・env は読まない）。止める前に始まりの時刻を照らし、pid の使い回しの別の process には送らない。
 * 起きてから次の一覧が始まるまで（始まりの直後で 20 ms ほど）に実行子が落ちた command だけは追えない。
 */
import { execFile } from "node:child_process";

export type ProcRow = { pid: number; ppid: number; pgid: number; started: string };

const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/;
export const parseProcRows = (out: string): ProcRow[] =>
  out.split("\n").flatMap((l) => {
    const m = ROW.exec(l);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), started: m[4]! }] : [];
  });

/** process の一覧（取れなければ null = 何もしない）。 */
export const listProcRows = (ps = "ps"): Promise<ProcRow[] | null> =>
  new Promise((resolve) => {
    execFile(ps, ["-A", "-o", "pid=,ppid=,pgid=,lstart="], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : parseProcRows(stdout)));
  });

/**
 * 道具の始まりからの、見る間隔（ms。前の一覧が済んでから数える）。最後の値を、道具が動いている間くり返す。
 * command は始まりの合図の数十 ms 後に起きるので、初めの数回は続けて見る（一覧 1 回は 20 ms ほど）。
 */
export const TRACK_DELAYS_MS: readonly number[] = [0, 0, 0, 0, 0, 20, 40, 80, 160, 320, 640, 1000];

export type DescendantsOptions = {
  /** 実行子の pid（= その process group）。 */
  root: number;
  list?: () => Promise<ProcRow[] | null>;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  killGraceMs?: number;
  log?: (msg: string) => void;
};

export interface Descendants {
  /** 道具が始まった・終わった。動いている道具が在る間だけ控える。 */
  toolStarted(id: string): void;
  toolFinished(id: string): void;
  /** run が終わった（終わりの来なかった道具も閉じる）。 */
  runEnded(): void;
  /** 控えている pid（test・log 用）。 */
  pids(): number[];
  /** 控えるのをやめる。kill = 残っている物を止める（SIGTERM → 猶予 → SIGKILL）。止めに行った数を返す。 */
  stop(kill: boolean): Promise<number>;
}

export function createDescendants(o: DescendantsOptions): Descendants {
  const list = o.list ?? listProcRows;
  const kill = o.kill ?? ((pid, signal) => void process.kill(pid, signal));
  const log = o.log ?? (() => {});
  const tools = new Set<string>();
  let known = new Map<number, ProcRow>();
  let timer: NodeJS.Timeout | null = null;
  let step = 0;
  let looking: Promise<void> | null = null;
  let stopped = false;
  /** 実行子の始まりの時刻（最初の一覧で控える）。後で同じ pid の別の process が居ても、その子は数えない。取れなければ pid だけで見る（今までどおり）。 */
  let rootStarted: string | undefined;

  /** 実行子と、控えた物の子孫を足し、居なくなった物を落とす。 */
  const look = async (): Promise<void> => {
    const rows = await list();
    if (!rows) return;
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const next = new Map<number, ProcRow>();
    for (const [pid, was] of known) {
      const now = byPid.get(pid);
      if (now && now.started === was.started) next.set(pid, now);
    }
    const children = new Map<number, ProcRow[]>();
    for (const r of rows) children.set(r.ppid, [...(children.get(r.ppid) ?? []), r]);
    const rootNow = byPid.get(o.root);
    if (rootStarted === undefined && rootNow?.started) rootStarted = rootNow.started;
    const rootIsOurs = !rootNow || rootStarted === undefined || rootNow.started === rootStarted;
    const queue = [...(rootIsOurs ? [o.root] : []), ...next.keys()];
    for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
      for (const c of children.get(pid) ?? []) {
        if (c.pid === o.root || next.has(c.pid)) continue;
        next.set(c.pid, c);
        queue.push(c.pid);
      }
    }
    known = next;
  };

  const schedule = () => {
    if (timer || looking || stopped || tools.size === 0) return;
    const delay = TRACK_DELAYS_MS[Math.min(step, TRACK_DELAYS_MS.length - 1)]!;
    step++;
    timer = setTimeout(() => {
      timer = null;
      looking = look().finally(() => {
        looking = null;
        schedule();
      });
    }, delay);
    timer.unref?.();
  };
  const halt = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  /** 今も同じ process の物だけに送る。group の先頭なら group ごと。 */
  const signalAll = (signal: NodeJS.Signals): number => {
    let n = 0;
    for (const p of known.values()) {
      if (p.pid <= 1 || p.pid === process.pid) continue;
      try {
        kill(p.pgid === p.pid ? -p.pid : p.pid, signal);
        n++;
      } catch {
        /* 終わっている */
      }
    }
    return n;
  };

  return {
    toolStarted(id) {
      if (stopped) return;
      tools.add(id);
      // 新しい道具の command も、起きた直後に控える
      step = 0;
      halt();
      schedule();
    },
    toolFinished(id) {
      tools.delete(id);
      if (tools.size === 0) halt();
    },
    runEnded() {
      tools.clear();
      halt();
    },
    pids: () => [...known.keys()],
    async stop(killRest) {
      if (stopped) return 0;
      stopped = true;
      halt();
      if (!killRest) return 0;
      if (looking) await looking; // 落ちる前に取り始めた一覧には、まだ親子のつながりが在る
      if (known.size === 0) return 0;
      await look(); // 終わった物・pid の使い回しを除き、控えた物が起こした子を足す
      const n = signalAll("SIGTERM");
      if (n === 0) return 0;
      log(`実行子が落ちたので、残った道具の process を止める: ${n} 件`);
      const t = setTimeout(() => void look().then(() => signalAll("SIGKILL")), o.killGraceMs ?? 3000);
      t.unref?.();
      return n;
    },
  };
}
