import { closeSync, lstatSync, openSync, constants } from "node:fs";
import { createRequire } from "node:module";

/**
 * state ディレクトリの排他。
 * ロックはカーネルが fd（open file description）に付ける。PID ファイルは作らず、古い lock を消したり相手を殺したりしない。
 * プロセスが SIGKILL で落ちても fd は閉じ、次の起動が取り直せる。正常終了では状態の書き込みが終わってから閉じる。
 *
 * - Darwin: open(2) O_EXLOCK（非ブロッキング）。Node と Bun のどちらでも同じ手順で取る。
 * - Linux: open(2) の後に flock(2) LOCK_EX|LOCK_NB。libc を bun:ffi で呼ぶので Bun だけで取れる
 *   （配布物は Bun で compile した binary）。Node には flock(2) を呼ぶ手段が無いので、排他を外して起動せず起動条件不正にする。
 * - それ以外: 起動条件不正。
 *
 * 排他が効いていないランタイムでは、2 つ目の取得が成功する。その時は排他を外して起動せず、起動条件不正にする。
 */
const O_EXLOCK = 0x20;
// libuv の open は FD_CLOEXEC を付けない。子へ fd が漏れると、親が死んでも lock が残る。
// Node の fs.constants に O_CLOEXEC は無い。Darwin の値を明示する（確認済み: fcntl F_GETFD = 1、排他は維持）。
const O_CLOEXEC = 0x01000000;

const LOCK_FLAGS =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK | O_CLOEXEC;

// Linux の O_CLOEXEC（02000000）。x64 と arm64 で同じ値。他の arch は値を確認していないので扱わない。
const LINUX_O_CLOEXEC = 0x80000;
const LINUX_OPEN_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | LINUX_O_CLOEXEC;
const LOCK_EX = 2;
const LOCK_NB = 4;
const LINUX_EAGAIN = 11;
const LINUX_LIBC = ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"];

export type StateLockKind = "busy" | "invalid";

/** busy は終了 73。invalid（無い・symlink・排他未対応）は終了 78。 */
export class StateLockError extends Error {
  readonly kind: StateLockKind;
  constructor(kind: StateLockKind, message: string) {
    super(message);
    this.name = "StateLockError";
    this.kind = kind;
  }
}

export interface StateLock {
  /** 保持中の fd を閉じる。二重に呼んでもよい。相手のファイルは消さない。 */
  release(): void;
}

function errnoCode(e: unknown): string | undefined {
  return e instanceof Error && "code" in e ? String((e as NodeJS.ErrnoException).code) : undefined;
}

function busy(code: string | undefined): boolean {
  return code === "EAGAIN" || code === "EWOULDBLOCK" || code === "EDEADLK";
}

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

type LinuxFlock = (fd: number) => { rc: number; errno: number };
let linuxFlockCache: LinuxFlock | undefined;

/** libc の flock(2) を bun:ffi で引く。引けなければ投げる（呼び出し側が起動条件不正にする）。 */
function linuxFlock(): LinuxFlock {
  if (linuxFlockCache) return linuxFlockCache;
  if (process.arch !== "x64" && process.arch !== "arm64") {
    throw coded("ENOTSUP", `Linux の ${process.arch} は未確認`);
  }
  if (!(process.versions as Record<string, string | undefined>).bun) {
    throw coded("ENOTSUP", "Linux の排他は Bun のランタイムだけで取れる（Node には flock(2) を呼ぶ手段が無い）");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ffi: any = createRequire(import.meta.url)("bun:ffi");
  let last: unknown;
  for (const name of LINUX_LIBC) {
    try {
      const lib = ffi.dlopen(name, {
        flock: { args: ["i32", "i32"], returns: "i32" },
        __errno_location: { args: [], returns: "ptr" },
      });
      linuxFlockCache = (fd: number) => {
        const rc = Number(lib.symbols.flock(fd, LOCK_EX | LOCK_NB));
        if (rc === 0) return { rc, errno: 0 };
        // 失敗の直後に errno を読む。読めなければ 0（busy には分類しない）。
        let errno = 0;
        try { errno = Number(ffi.read.i32(lib.symbols.__errno_location(), 0)); } catch { /* 0 のまま */ }
        return { rc, errno };
      };
      return linuxFlockCache;
    } catch (e) { last = e; }
  }
  throw coded("ENOTSUP", `libc の flock を引けない (${last instanceof Error ? last.message : String(last)})`);
}

/**
 * 排他つきで state ディレクトリを開く。取れたら fd を返す。
 * 使用中なら code が EAGAIN の Error、それ以外の失敗はその code の Error を投げる。失敗時に fd は残さない。
 */
function openLocked(stateDir: string): number {
  if (process.platform === "darwin") return openSync(stateDir, LOCK_FLAGS);
  if (process.platform === "linux") {
    const flock = linuxFlock();
    const fd = openSync(stateDir, LINUX_OPEN_FLAGS);
    let result: { rc: number; errno: number };
    try {
      result = flock(fd);
    } catch (e) {
      try { closeSync(fd); } catch { /* 取れなかった fd は持たない */ }
      throw e;
    }
    if (result.rc === 0) return fd;
    try { closeSync(fd); } catch { /* 取れなかった fd は持たない */ }
    throw result.errno === LINUX_EAGAIN
      ? coded("EAGAIN", "flock: EAGAIN")
      : coded(`flock errno ${result.errno}`, `flock: errno ${result.errno}`);
  }
  throw coded("ENOTSUP", `${process.platform} は未対応`);
}

/**
 * config の親ディレクトリ（実際の state）を排他する。ディレクトリが無ければ作らない。
 * symlink は辿らない。失敗時に state の中身は変更しない。
 */
export function acquireStateLock(stateDir: string): StateLock {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(stateDir);
  } catch (e) {
    const code = errnoCode(e);
    if (code === "ENOENT") throw new StateLockError("invalid", `state ディレクトリが無い: ${stateDir}`);
    throw new StateLockError("invalid", `state ディレクトリを確認できない: ${stateDir} (${code ?? (e instanceof Error ? e.message : String(e))})`);
  }
  if (st.isSymbolicLink()) {
    throw new StateLockError("invalid", `state ディレクトリではない: ${stateDir}（シンボリックリンクは拒否する）`);
  }
  if (!st.isDirectory()) {
    throw new StateLockError("invalid", `state ディレクトリではない: ${stateDir}`);
  }

  let fd: number;
  try {
    fd = openLocked(stateDir);
  } catch (e) {
    const code = errnoCode(e);
    if (busy(code)) {
      throw new StateLockError("busy", `state ディレクトリは使用中で起動できない: ${stateDir}（別の center が同じ state を使っている。port が違っても同時には起動できない）`);
    }
    if (code === "ELOOP" || code === "ENOTDIR" || code === "EMLINK") {
      throw new StateLockError("invalid", `state ディレクトリではない: ${stateDir}（シンボリックリンクは拒否する）`);
    }
    throw new StateLockError("invalid", `state の排他に未対応のため起動しない（排他を無効化して成功にはしない）: ${stateDir} (${code ?? (e instanceof Error ? e.message : String(e))})`);
  }

  // 排他が実際に効いているかを、同じ手順の 2 つ目の取得が busy で断られることで確かめる。
  try {
    const probe = openLocked(stateDir);
    closeSync(probe);
    closeSync(fd);
    throw new StateLockError("invalid", `state の排他に未対応のため起動しない（排他を無効化して成功にはしない）: ${stateDir} (排他が効いていない)`);
  } catch (e) {
    if (e instanceof StateLockError) throw e;
    const code = errnoCode(e);
    if (!busy(code)) {
      try { closeSync(fd); } catch { /* 確認に失敗した fd は持ったまま起動しない */ }
      throw new StateLockError("invalid", `state の排他に未対応のため起動しない（排他を無効化して成功にはしない）: ${stateDir} (${code ?? (e instanceof Error ? e.message : String(e))})`);
    }
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      closeSync(fd);
    },
  };
}
