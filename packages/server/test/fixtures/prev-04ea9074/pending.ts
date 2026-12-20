// @ts-nocheck
// 前の公開版の code の写し（test の為。変えない）。出どころ: commit 04ea9074 の packages/server/server/utils/bantou/pending.ts（git show 04ea9074:packages/server/server/utils/bantou/pending.ts）
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isCenterEndpoint, isSchemaDiscovery, isWorkerArgs } from "@agent-hand/bantou-protocol";
import { isValidCapName, isValidWorkerId, workerDir } from "./paths";
import type { Job } from "./queue";
import type { WorkerRunInput } from "./worker";

/** 自己更新の再起動をまたいで続ける、queue で待っている launch / reply を持つ file（<workspace> 直下）。 */
export const PENDING_FILE = "pending-jobs.json";

export interface PendingJob {
  kind: "launch" | "reply";
  input: WorkerRunInput;
  /** 待ちに入った時刻（ISO）。旧い file には無い。 */
  queuedAt?: string;
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function parseJob(v: unknown): PendingJob | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as { kind?: unknown; input?: unknown; queuedAt?: unknown };
  const i = o.input as Record<string, unknown> | null | undefined;
  if ((o.kind !== "launch" && o.kind !== "reply") || typeof i !== "object" || i === null) return undefined;
  if (
    !isStr(i.workerId) || !isStr(i.dir) || !isStr(i.parentId) || !isStr(i.ws) || !isStr(i.sessionId) || typeof i.prompt !== "string" ||
    (i.mode !== "new" && i.mode !== "resume") ||
    (i.model !== undefined && !isStr(i.model)) ||
    (i.workerArgs !== undefined && !isWorkerArgs(i.workerArgs)) ||
    (i.schema !== undefined && !isSchemaDiscovery(i.schema)) ||
    (i.centerName !== undefined && !isStr(i.centerName)) ||
    (i.center !== undefined && !isCenterEndpoint(i.center))
  ) {
    return undefined;
  }
  return { kind: o.kind, input: i as unknown as WorkerRunInput, ...(isStr(o.queuedAt) && !Number.isNaN(Date.parse(o.queuedAt)) ? { queuedAt: o.queuedAt } : {}) };
}

/** 待っている Job を file に書く（原子的）。ws の token（2.1.0 の center から来た launch では schema の Authorization の値も）が生で入るので本人だけが読める mode（0600）。 */
export async function writePending(workspace: string, jobs: Job[]): Promise<number> {
  const items: PendingJob[] = jobs.flatMap((j) => (j.input !== undefined ? [{ kind: j.kind, input: j.input, ...(j.queuedAt !== undefined ? { queuedAt: j.queuedAt } : {}) }] : []));
  const path = join(workspace, PENDING_FILE);
  await mkdir(dirname(path), { recursive: true });
  // 一時 file の名前は書くたびに変える（変化のたびの持ち出しと、自己更新の持ち出しが重なっても互いに壊さない）
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify({ jobs: items }) + "\n", { mode: 0o600 });
  await rename(tmp, path);
  return items.length;
}

/** file から読む（読めた分だけ返す。壊れた項目は読み飛ばす）。無ければ空。file は消さない: 続きの job を全部 submit し終えてから clearPending で消す。 */
export async function takePending(workspace: string): Promise<{ jobs: PendingJob[]; skipped: number }> {
  const path = join(workspace, PENDING_FILE);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return { jobs: [], skipped: 0 };
  }
  let list: unknown[] = [];
  try {
    const d = JSON.parse(raw) as { jobs?: unknown };
    if (Array.isArray(d.jobs)) list = d.jobs;
  } catch {
    return { jobs: [], skipped: 1 };
  }
  const jobs = list.flatMap((x) => {
    const j = parseJob(x);
    // dir は cap の名前（parent-id）と worker id から今の作り方で導いた物だけ（file が書き換えられても workspace の外を worker の dir にしない。
    // 旧い作り方（<workspace>/workers/<id>/）の待ちは合わないので捨てる）
    return j && isValidCapName(j.input.parentId) && isValidWorkerId(j.input.workerId) && j.input.dir === workerDir(workspace, j.input.parentId, j.input.workerId) ? [j] : [];
  });
  return { jobs, skipped: list.length - jobs.length };
}

/** file を消す（読んだ待ちを全部 submit し終えた後）。 */
export async function clearPending(workspace: string): Promise<void> {
  await rm(join(workspace, PENDING_FILE), { force: true });
}

export interface PendingPersister {
  /** 待ちが変わった（書き直しを予約する）。 */
  changed(): void;
  /** 予約した書き直しが全部終わるまで待つ。 */
  flush(): Promise<void>;
}

/**
 * queue の待ちを、変わるたびに file に持つ（想定外に server が終わっても、次の起動で続ける）。書き込みは直列で、続けて変わった分はまとめて 1 回書く。
 * 待ちが空なら file を消す。
 */
export function createPendingPersister(workspace: string, waiting: () => Job[], log: (msg: string) => void): PendingPersister {
  let dirty = false;
  let writing: Promise<void> | undefined;
  const write = async (): Promise<void> => {
    // 同じ tick の続けての変化（起動時の戻しの submit など）をまとめる
    await Promise.resolve();
    while (dirty) {
      dirty = false;
      try {
        const jobs = waiting();
        if (jobs.length === 0) await clearPending(workspace);
        else await writePending(workspace, jobs);
      } catch (e) {
        log(`queue の待ちを file に持てない: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  return {
    changed() {
      dirty = true;
      if (writing !== undefined) return;
      writing = write().finally(() => {
        writing = undefined;
      });
    },
    async flush() {
      while (writing !== undefined) await writing;
    },
  };
}
