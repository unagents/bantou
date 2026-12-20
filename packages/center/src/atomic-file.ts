// 設定 file の原子的な保存: 一時 file → fsync → rename。権限（mode）と所有は元の file のまま。
import { chmodSync, chownSync, closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, renameSync, statSync, unlinkSync, writeSync, constants as fsc } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/** 書き込みに使う関数。test が差し替えて、途中で落ちた時を再現する。 */
export interface AtomicOps {
  openSync: typeof openSync;
  writeSync: typeof writeSync;
  fsyncSync: typeof fsyncSync;
  closeSync: typeof closeSync;
  renameSync: typeof renameSync;
}
const realOps: AtomicOps = { openSync, writeSync, fsyncSync, closeSync, renameSync };

/**
 * symlink を実体まで辿った path。symlink でなければそのまま。
 * 先が無い（宙に浮いた link）時は、link が指す path（まだ無い file）を返す = そこに作る。
 * 輪（40 段超）は投げる。実体の dir が無ければ書く側が投げる（link の先の dir は作らない）。
 */
export function resolveWriteTarget(file: string): string {
  let cur = file;
  for (let i = 0; i < 40; i++) {
    let st;
    try { st = lstatSync(cur); } catch { return cur; }
    if (!st.isSymbolicLink()) return cur;
    const l = readlinkSync(cur);
    cur = isAbsolute(l) ? l : resolve(dirname(cur), l);
  }
  throw new Error(`symlink が深すぎる・輪になっている: ${file}`);
}

/**
 * 元の file が在ればその mode・uid・gid を引き継ぐ。無ければ 0o600。
 * file が symlink なら、指す先の実体に書く（link は残る）。一時 file は実体と同じ dir に作るので、rename は同じ file system の中で済む
 * （link の先が別の file system でも、実体の dir の中で原子的）。先の dir が無い・書けない時は投げ、link も元の内容も変えない。
 */
export function atomicWriteSync(link: string, content: string, ops: AtomicOps = realOps): void {
  const file = resolveWriteTarget(link);
  const dir = dirname(file);
  if (file === link) mkdirSync(dir, { recursive: true });
  else if (!existsSync(dir)) throw new Error(`symlink の先の dir が無い: ${dir}`);
  let mode = 0o600;
  let owner: { uid: number; gid: number } | null = null;
  try { const st = statSync(file); mode = st.mode & 0o7777; owner = { uid: st.uid, gid: st.gid }; } catch { /* 新規 */ }
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = ops.openSync(tmp, "wx", 0o600);
  try {
    const buf = Buffer.from(content, "utf8");
    let off = 0;
    while (off < buf.length) off += ops.writeSync(fd, buf, off);
    try { chmodSync(tmp, mode); } catch { /* 続ける */ }
    if (owner) { try { chownSync(tmp, owner.uid, owner.gid); } catch { /* 権限が無ければそのまま（同じ user なら元々同じ） */ } }
    ops.fsyncSync(fd);
  } catch (e) {
    try { ops.closeSync(fd); } catch { /* 閉じられない */ }
    try { unlinkSync(tmp); } catch { /* 無い */ }
    throw e;
  }
  ops.closeSync(fd);
  try { ops.renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch { /* 無い */ } throw e; }
  try { const d = openSync(dir, "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* dir の fsync が出来ない環境 */ }
}

/** 落ちた書き込みが残した一時 file（<名前>.<pid>.<hex>.tmp）を消す。消した数を返す。 */
export function sweepStaleTmp(file: string): number {
  const dir = dirname(file);
  const re = new RegExp(`^${basename(file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+\\.[0-9a-f]+\\.tmp$`);
  let n = 0;
  try { for (const f of readdirSync(dir)) if (re.test(f)) { try { unlinkSync(join(dir, f)); n++; } catch { /* 無い */ } } } catch { /* dir が無い */ }
  return n;
}

/** 元と同じ mode の backup を 1 つ作る。先に在れば作らない（上書きして元の内容を失わない）。作ったら true。 */
export function backupOnce(file: string, bak: string): boolean {
  if (!existsSync(file) || existsSync(bak)) return false;
  try {
    copyFileSync(file, bak, fsc.COPYFILE_EXCL);
    try { chmodSync(bak, statSync(file).mode & 0o7777); } catch { /* 続ける */ }
    return true;
  } catch { return false; }
}
