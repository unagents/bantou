import { closeSync, lstatSync, openSync, constants } from "node:fs";

/**
 * state ディレクトリの排他。
 * Darwin の open(2) O_EXLOCK（非ブロッキング）を、Node と Bun のどちらでも同じ手順で取る。
 * ロックはカーネルが fd に付ける。PID ファイルは作らず、古い lock を消したり相手を殺したりしない。
 * プロセスが SIGKILL で落ちても fd は閉じ、次の起動が取り直せる。正常終了では状態の書き込みが終わってから閉じる。
 *
 * このフラグが無視されるランタイムでは、2 つ目の open が成功する。その時は排他を外して起動せず、起動条件不正にする。
 */
const O_EXLOCK = 0x20;
// libuv の open は FD_CLOEXEC を付けない。子へ fd が漏れると、親が死んでも lock が残る。
// Node の fs.constants に O_CLOEXEC は無い。Darwin の値を明示する（確認済み: fcntl F_GETFD = 1、排他は維持）。
const O_CLOEXEC = 0x01000000;

const LOCK_FLAGS =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK | O_CLOEXEC;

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
    fd = openSync(stateDir, LOCK_FLAGS);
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

  try {
    const probe = openSync(stateDir, LOCK_FLAGS);
    closeSync(probe);
    closeSync(fd);
    throw new StateLockError("invalid", `state の排他に未対応のため起動しない（排他を無効化して成功にはしない）: ${stateDir} (O_EXLOCK が効いていない)`);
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
