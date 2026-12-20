// 設定 file の原子的な保存: 一時 file → fsync → rename。権限（mode）と所有は元の file のまま。
import { chmodSync, chownSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, statSync, unlinkSync, writeSync, constants as fsc } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

/** 元の file が在ればその mode・uid・gid を引き継ぐ。無ければ 0o600。 */
export function atomicWriteSync(file: string, content: string): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  let mode = 0o600;
  let owner: { uid: number; gid: number } | null = null;
  try { const st = statSync(file); mode = st.mode & 0o7777; owner = { uid: st.uid, gid: st.gid }; } catch { /* 新規 */ }
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    const buf = Buffer.from(content, "utf8");
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off);
    try { chmodSync(tmp, mode); } catch { /* 続ける */ }
    if (owner) { try { chownSync(tmp, owner.uid, owner.gid); } catch { /* 権限が無ければそのまま（同じ user なら元々同じ） */ } }
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    try { unlinkSync(tmp); } catch { /* 無い */ }
    throw e;
  }
  closeSync(fd);
  try { renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch { /* 無い */ } throw e; }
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
