/**
 * 保存した記録を読み終えるまでの門（#11、決め D106）。作った時から閉じている = 「読み込み中」。
 * 読み終える前の手元の一覧は空なので、空を「無い」と見て書く・断る・捨てる操作は、先に wait() を通す（読み終えれば開き、以後は待たない）。
 */
export interface LoadGate {
  /** まだ読み終えていない（止めた後も true のまま = 空の一覧を信じない）。 */
  readonly loading: boolean;
  /** 読み終える前に止めた。 */
  readonly stopped: boolean;
  /** 読み込み中の理由の文（利用者に見せる）。 */
  readonly reason: string;
  /** 読み終えるまで待つ。上限（省略 = 既定。Infinity = 無し）を過ぎた・止めた時は、理由つきで投げる。待ち始めた順に進む。 */
  wait(limitMs?: number): Promise<void>;
  /** 読み終えた。 */
  open(): void;
  /** 読み終える前に center が終わる。待っている物も後から来る物も、理由つきで断る。開いた後は何もしない。 */
  stop(why: string): void;
}

/** 待つ上限の既定。止まった削除の続き（置き場の logout。定義ごとに最大 5 秒）と、読み直し（1 file で約 1.5 秒）が普通に収まる長さ。 */
export const LOAD_WAIT_MS = 30_000;

export function createLoadGate(what: string, limitMs: number = LOAD_WAIT_MS): LoadGate {
  const reason = `${what}を読み込んでいる（center の起動の途中）。少し待ってからもう一度`;
  const waiters = new Set<(e?: Error) => void>();
  let state: "loading" | "open" | "stopped" = "loading";
  let stopWhy = "";
  const release = (e?: Error): void => {
    for (const w of [...waiters]) w(e);
  };
  return {
    get loading() { return state !== "open"; },
    get stopped() { return state === "stopped"; },
    reason,
    wait(limit = limitMs) {
      if (state === "open") return Promise.resolve();
      if (state === "stopped") return Promise.reject(new Error(stopWhy));
      return new Promise<void>((ok, ng) => {
        let timer: NodeJS.Timeout | undefined;
        const w = (e?: Error): void => {
          clearTimeout(timer);
          waiters.delete(w);
          if (e) ng(e);
          else ok();
        };
        if (Number.isFinite(limit)) timer = setTimeout(() => w(new Error(reason)), limit);
        waiters.add(w);
      });
    },
    open() {
      if (state !== "loading") return;
      state = "open";
      release();
    },
    stop(why) {
      if (state !== "loading") return;
      state = "stopped";
      stopWhy = `${what}を読み終える前に止まった: ${why}`;
      release(new Error(stopWhy));
    },
  };
}
