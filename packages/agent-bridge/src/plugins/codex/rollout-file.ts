/** codex の会話の記録 file を探し、増えた分だけを読む。書かない。 */
import { open, readdir, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_HEAD_BYTES, readHead as readHeadOf, wasReplaced } from "../shared/file-identity.js";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** `rollout-<時刻>-<会話の id>.jsonl`。前の発言に戻ってやり直した会話は、同じ id の後に `_<記録の id>` の付いた新しい file に続く。 */
const FILE_NAME = new RegExp(`^rollout-(\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2})-(${ID})(?:_(${ID}))?\\.jsonl$`);

export interface RolloutFile {
  path: string;
  threadId: string;
  /** 新しい順を決める印（file 名の時刻、同じなら記録の id。codex と同じ決め方）。 */
  order: string;
}

const names = async (dir: string): Promise<string[]> => {
  try {
    return await readdir(dir);
  } catch {
    return []; // まだ無い・読めない
  }
};

const dayDir = (ms: number): string => {
  const d = new Date(ms);
  return join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
};

const DAY = 86_400_000;

/**
 * id（先頭の一部でよい）で始まる会話の、いちばん新しい記録を探す。file 名との前方一致だけで結び、作業 dir と時刻では推し量らない。
 * 違う会話が 2 つ以上当たったら、決められないので null。
 * full = false の時は、在りそうな日（id に入っている作成の時刻（UUIDv7）と now の前後 1 日）の dir だけを見る。true は全部の日を見る。
 */
export async function findRollout(sessionsDir: string, idPrefix: string, now: number, full: boolean): Promise<RolloutFile | null> {
  let days: string[];
  if (full) {
    days = [];
    for (const y of await names(sessionsDir)) for (const m of await names(join(sessionsDir, y))) for (const d of await names(join(sessionsDir, y, m))) days.push(join(y, m, d));
  } else {
    const created = Number.parseInt(idPrefix.slice(0, 13).replace("-", ""), 16);
    days = [...new Set([created, now].flatMap((t) => (Number.isSafeInteger(t) && t < 8.6e15 ? [t - DAY, t, t + DAY].map(dayDir) : [])))];
  }
  let best: RolloutFile | null = null;
  for (const day of days) {
    for (const n of await names(join(sessionsDir, day))) {
      const m = FILE_NAME.exec(n);
      if (!m || !m[2]!.startsWith(idPrefix)) continue;
      if (best && best.threadId !== m[2]) return null;
      const order = `${m[1]}_${m[3] ?? m[2]}`;
      if (!best || order > best.order) best = { path: join(sessionsDir, day, n), threadId: m[2]!, order };
    }
  }
  return best;
}

/** 記録の先頭の行（会話の説明）。まだ書かれていない・読めない時は null。 */
export async function readFirstLine(path: string): Promise<string | null> {
  let fh: FileHandle | null = null;
  try {
    fh = await open(path, "r");
    const buf = Buffer.alloc(FIRST_LINE_MAX_BYTES);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a);
    return nl < 0 ? null : buf.toString("utf8", 0, nl);
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 先頭の行には codex の内蔵の指示が入る（実測 2 万字）。 */
const FIRST_LINE_MAX_BYTES = 1024 * 1024;
/** 1 行の上限。超えた行（画像の入った発言など）は、持たずに読み飛ばす。状態の行はどれも小さい。 */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
/** 最初に読む時、大きい file は末尾のこの分だけを読む（先頭の 1 行は別に読む）。 */
export const FIRST_READ_BYTES = 4 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;
/** 同じ file か見分けるために覚える、先頭の byte 数。 */
const HEAD_BYTES = DEFAULT_HEAD_BYTES;

export interface TailRead {
  /** file が在って読めた。 */
  ok: boolean;
  /** 前に読んだ file と違う物に置き換わっていたので、頭から読み直した。 */
  replaced: boolean;
  lines: string[];
}

export interface RolloutTail {
  /** 前に読んだ所から後の、完結した行を返す。末尾の途中で切れた行は持っておき、次に続きとつなぐ。投げない。 */
  read(): Promise<TailRead>;
}

export function createRolloutTail(path: string, opts: { maxLineBytes?: number; firstReadBytes?: number } = {}): RolloutTail {
  const maxLine = opts.maxLineBytes ?? MAX_LINE_BYTES;
  const firstRead = opts.firstReadBytes ?? FIRST_READ_BYTES;
  let file: { dev: number; ino: number; mtimeMs: number } | null = null;
  /** 読んだ時の先頭の byte。inode が同じでも先頭が違えば、作り直された別の file とみなす。 */
  let head: Buffer = Buffer.alloc(0);
  let offset = 0;
  let held: Buffer[] = [];
  let heldBytes = 0;
  let skipping = false;
  /** 前に読んだ file が消えた。次に読めた file は、中身が前と同じ・大きくても、別の file として `replaced` を返す。 */
  let vanished = false;

  const hold = (b: Buffer): void => {
    if (skipping || b.length === 0) return;
    if (heldBytes + b.length > maxLine) {
      skipping = true;
      held = [];
      heldBytes = 0;
      return;
    }
    held.push(Buffer.from(b));
    heldBytes += b.length;
  };
  const take = (data: Buffer, lines: string[]): void => {
    let from = 0;
    for (let nl = data.indexOf(0x0a); nl >= 0; nl = data.indexOf(0x0a, from)) {
      hold(data.subarray(from, nl));
      if (!skipping && heldBytes > 0) lines.push(Buffer.concat(held).toString("utf8"));
      skipping = false;
      held = [];
      heldBytes = 0;
      from = nl + 1;
    }
    hold(data.subarray(from));
  };
  const readTo = async (fh: FileHandle, end: number, lines: string[], firstLineOnly = false): Promise<void> => {
    const buf = Buffer.alloc(Math.min(CHUNK_BYTES, end - offset));
    while (offset < end) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, end - offset), offset);
      if (bytesRead === 0) return;
      offset += bytesRead;
      take(buf.subarray(0, bytesRead), lines);
      if (firstLineOnly && lines.length > 0) return;
    }
  };
  const readHead = (fh: FileHandle, size: number): Promise<Buffer> => readHeadOf(fh, size, HEAD_BYTES);
  const forget = (): void => {
    file = null;
    head = Buffer.alloc(0);
    restart();
  };
  const restart = (): void => {
    offset = 0;
    held = [];
    heldBytes = 0;
    skipping = false;
  };

  return {
    async read() {
      const lines: string[] = [];
      let replaced = false;
      let fh: FileHandle | null = null;
      try {
        const before = await stat(path);
        if (file && before.ino === file.ino && before.dev === file.dev && before.size === offset && before.mtimeMs === file.mtimeMs) return { ok: true, replaced, lines };
        fh = await open(path, "r");
        const st = await fh.stat();
        // inode は、消して作り直すと同じ番号が再び割り当たる事がある。先頭の byte でも照らす。
        replaced = vanished || (file !== null && wasReplaced({ dev: file.dev, ino: file.ino, head }, st, offset, await readHead(fh, st.size)));
        if (replaced) restart();
        const first = file === null || replaced;
        file = { dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs };
        if (first && st.size > firstRead) {
          const head: string[] = [];
          await readTo(fh, st.size - firstRead, head, true);
          lines.push(...head.slice(0, 1));
          restart();
          offset = st.size - firstRead;
          skipping = true; // 途中から読むので、最初の改行までは捨てる
        }
        await readTo(fh, st.size, lines);
        head = await readHead(fh, st.size);
        vanished = false;
        return { ok: true, replaced, lines };
      } catch (e) {
        // file が消えた: 次に現れる物は、同じ inode でも別の file。頭から読む。
        if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
          if (file !== null) vanished = true; // 始めから無かった file が初めて現れた時は、置き換わりではない
          forget();
        }
        return { ok: false, replaced, lines }; // 無い・読めない: 次に再試行する（読めた分は offset が進んでいる）
      } finally {
        await fh?.close().catch(() => {});
      }
    },
  };
}
