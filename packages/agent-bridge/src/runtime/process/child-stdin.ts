/**
 * 子の stdin へ行を書く口（claude の stream・codex の app-server が使う。node と bun で同じ答えにする）。
 *
 * node は、相手が閉じた口への write の失敗（EPIPE）を write の直後に stream の状態（errored）へ出す。
 * bun（1.4.2 で実測）は出さない: 16 KiB 未満の write は内側の FileSink に溜まり、後で流した時の EPIPE は捨てられる。
 * write は true、callback の err は null、error も close も出ず、writable は true のまま（子が生きている限り続く）。
 * 口が壊れた事は FileSink の flush() が投げる EPIPE でだけ分かるので、bun では 1 行ごとに flush して確かめる。
 * FileSink は公開の口に無く、stream の symbol から引く。引けない版では flush せず、stream の状態だけで答える
 * （その時は test/runtime/child-stdin.test.ts が bun で落ちて知らせる）。
 */
import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";

export interface ChildStdin {
  /**
   * 1 行（改行込み）を渡す。
   * false = もう届かない（閉じた・壊れた・子が終わった）。この行は子に読まれない。
   * true = OS に渡した、または渡す列に入れた。子が読んだ印ではない（渡した直後に子が死ぬ事は、ここでは分からない）。
   */
  write(line: string): boolean;
  /** 閉じる。何度呼んでもよく、投げない。 */
  end(): void;
  /** まだ書けると見ているか。 */
  readonly open: boolean;
}

/** bun は大きい write の失敗を後の microtask でしか知らせない（flush も投げない）。先頭のこの大きさだけ先に流して、壊れた口を見分ける。 */
const HEAD_BYTES = 4096;

type Flushable = { flush: () => unknown };

/** bun の child.stdin の内側の FileSink。node・引けない時は undefined。 */
function bunSink(stdin: Writable): Flushable | undefined {
  if (!process.versions.bun) return undefined;
  const key = Object.getOwnPropertySymbols(stdin).find((s) => s.description === "kWriteStreamFastPath");
  const sink = key && (stdin as unknown as Record<symbol, unknown>)[key];
  return sink && typeof (sink as Flushable).flush === "function" ? (sink as Flushable) : undefined;
}

/** onBroken: 閉じる前に口が壊れた時に 1 回だけ（error の code）。 */
export function createChildStdin(child: Pick<ChildProcess, "stdin" | "on">, onBroken?: (code: string) => void): ChildStdin {
  const stdin = child.stdin;
  let open = stdin !== null && stdin !== undefined;

  const broke = (err: unknown) => {
    if (!open) return;
    open = false;
    onBroken?.((err as NodeJS.ErrnoException | null)?.code ?? "unknown");
  };
  const closed = () => {
    open = false;
  };
  stdin?.on("error", broke);
  stdin?.on("close", closed);
  child.on("exit", closed);
  child.on("close", closed);

  /** 渡して、壊れていないかをその場で見る。 */
  const push = (s: Writable, data: Buffer): boolean => {
    try {
      s.write(data);
      const flushed = bunSink(s)?.flush();
      // 相手が読まず流し切れない時は promise。後の失敗はここで受ける
      if (flushed instanceof Promise) flushed.catch(broke);
    } catch (err) {
      broke(err);
      s.destroy();
      return false;
    }
    if (s.errored) broke(s.errored);
    return open && s.writable;
  };

  return {
    get open() {
      return open;
    },
    write(line) {
      if (!open || !stdin || !stdin.writable) return false;
      const data = Buffer.from(line);
      if (data.length <= HEAD_BYTES || !bunSink(stdin)) return push(stdin, data);
      return push(stdin, data.subarray(0, HEAD_BYTES)) && push(stdin, data.subarray(HEAD_BYTES));
    },
    end() {
      if (!open) return;
      open = false;
      try {
        stdin?.end();
      } catch {
        /* 壊れた口 */
      }
    },
  };
}
