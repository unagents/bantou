/**
 * 動いている worker の記録（<workspace>/running-workers.json）。worker を起こす時に足し、終わったら消す。
 * server が想定外に終わる（SIGKILL・落ちる）と記録が残るので、次の起動でそれを読み、worker の process が居なければ cap へ失敗を 1 回知らせる。
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const RUNNING_FILE = "running-workers.json";

export interface RunningRecord {
  parent_id: string;
  worker_id: string;
  /** launch の送り手（center の名前）。 */
  sender?: string;
  started_at: string;
  /** claude の process の pid（起こせた後）。 */
  pid?: number;
}

export interface RunningBookWriter {
  add(r: RunningRecord): void;
  setPid(workerId: string, pid: number): void;
  remove(workerId: string): void;
}

export interface RunningBook extends RunningBookWriter {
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
        },
      ];
    });
  } catch {
    return [];
  }
}

/** pid の process が居るか。 */
export function processAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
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
      records.set(workerId, { ...r, pid });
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
