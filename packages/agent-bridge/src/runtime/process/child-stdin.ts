/**
 * 子の stdin へ行を書く口（claude の stream・codex の app-server が使う。node と bun で同じ答えにする）。
 *
 * node は、相手が閉じた口への write の失敗（EPIPE）を write の直後に stream の状態（errored）へ出す。
 * bun（1.4.2 で実測）は出さない: 16 KiB 未満の write は内側の FileSink に溜まり、後で流した時の EPIPE は捨てられる。
 * write は true、callback の err は null、error も close も出ず、writable は true のまま（子が生きている限り続く）。
 * 口が壊れた事は FileSink の flush() が投げる EPIPE でだけ分かるので、bun では 1 行ごとに flush して確かめる。
 * FileSink は公開の口に無く、stream の symbol から引く。引けない版では flush せず、stream の状態だけで答え、
 * 「この bun では入力口の故障を見分けられない」と 1 回だけ log に出す（動きは今までどおり）。
 * flush が Promise を返した時（読まない子への大きい塊）は、その時点では失敗と分からない: true と答えてよく、
 * 後の失敗は .catch で onBroken と以後の false に反映する。同期で投げた・stream が errored の時は、その場で false。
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

/**
 * 先頭に単独で書いて flush する塊の大きさ。bun（1.4.2・Linux で実測）は、4096 byte 未満の write なら FileSink に溜め、
 * 壊れた口への flush() が EPIPE を同期で投げる。4096 byte 以上の write は直に書きに行き、失敗は flush が投げず後の error でしか分からない。
 * 4096 ちょうどを先頭にすると見分けられなかった（これが元の不具合）ので、4096 未満の 1024 にする。
 * 先頭が通ってから残りを書く: 先頭が投げた時は残りを書かず、行の途中だけが届く事も起こさない。
 */
export const HEAD_BYTES = 1024;

/**
 * 子が死んでも、EPIPE は event loop が回るまで stream に出ない事がある（列に未完了の write が在ると、node は次の write を
 * 同期で試さず列へ足すだけ）。その間 write は true を返し続け、列は伸び続ける。列が次を超えたら「もう届かない」と見て false にする。
 * - 未完了の write の件数: 死んだ子へ小さい行を送り続けると何百万件にもなる。正常な子は、読むのが遅くても数件。これが主。
 * - 列の byte 数: 製品の最大の 1 行（画面の添付 20 MB を base64 にした約 27 MB）が 1 件で入っても壊れた扱いにしない。
 *   大きい 1 行を足しただけで超える値にしてはいけない（16 MiB だと、27 MB の 1 行で会話が止まった）。保険の値。
 */
export const MAX_PENDING_WRITES = 100_000;
export const MAX_PENDING_BYTES = 256 * 1024 * 1024;

type Flushable = { flush: () => unknown };

export interface ChildStdinOptions {
  /** FileSink の引き方の差し替え（test 用）。 */
  sinkOf?: (stdin: Writable) => Flushable | undefined;
  /** 入力口の故障を見分けられない bun だと分かった時に 1 回だけ呼ぶ。既定は console.error。 */
  warn?: (message: string) => void;
}

let warnedNoSink = false;
/** test 用: 「見分けられない」log の 1 回きりを戻す。 */
export function resetNoSinkWarning(): void {
  warnedNoSink = false;
}

/** bun の child.stdin の内側の FileSink。node・引けない時は undefined。 */
function bunSink(stdin: Writable): Flushable | undefined {
  if (!process.versions.bun) return undefined;
  const key = Object.getOwnPropertySymbols(stdin).find((s) => s.description === "kWriteStreamFastPath");
  const sink = key && (stdin as unknown as Record<symbol, unknown>)[key];
  return sink && typeof (sink as Flushable).flush === "function" ? (sink as Flushable) : undefined;
}

/** onBroken: 閉じる前に口が壊れた時に 1 回だけ（error の code）。 */
export function createChildStdin(child: Pick<ChildProcess, "stdin" | "on">, onBroken?: (code: string) => void, options: ChildStdinOptions = {}): ChildStdin {
  const stdin = child.stdin;
  const findSink = options.sinkOf ?? bunSink;
  const warn = options.warn ?? ((m: string) => console.error(m));
  let open = stdin !== null && stdin !== undefined;
  let pendingWrites = 0;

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
      pendingWrites++;
      s.write(data, () => {
        pendingWrites--;
      });
      const flushed = findSink(s)?.flush();
      // 相手が読まず流し切れない時は promise。後の失敗はここで受ける
      if (flushed instanceof Promise) flushed.catch(broke);
    } catch (err) {
      broke(err);
      s.destroy();
      return false;
    }
    if (s.errored) broke(s.errored);
    else if (pendingWrites > MAX_PENDING_WRITES || s.writableLength > MAX_PENDING_BYTES) broke({ code: "EBACKLOG" });
    return open && s.writable;
  };

  return {
    get open() {
      return open;
    },
    write(line) {
      if (!open || !stdin || !stdin.writable) return false;
      const data = Buffer.from(line);
      const sink = findSink(stdin);
      if (!sink && (process.versions.bun || options.sinkOf) && !warnedNoSink) {
        warnedNoSink = true;
        warn("この bun では入力口の故障を見分けられない（子の stdin の FileSink を引けない）");
      }
      if (data.length <= HEAD_BYTES || !sink) return push(stdin, data);
      // 先頭だけ届いて残りを送らない時は、以後の send を必ず false にする
      if (!push(stdin, data.subarray(0, HEAD_BYTES))) {
        open = false;
        return false;
      }
      if (!push(stdin, data.subarray(HEAD_BYTES))) {
        open = false;
        return false;
      }
      return true;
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
