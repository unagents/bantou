/**
 * worker の session ごとに付く tracker。worker の stdout を読む側（runClaude の onLine）から touch() を受け、
 * 間隔ごとに「その間に出力が在った時だけ」center の ws へ 1 行書く: { "parent-id", "at" }。無音の間は書かない。
 * state の判定・要約はしない。
 *
 * 宛先（bantou protocol 2.1.0）: 繋ぐたびに「今の候補」（urls）を引き、全部へ同時に ws を開いて、最初に開いた 1 本を使う（残りは閉じる）。
 * 開けなかった候補は、繋ぎ直しの間隔で試し直す（1 個あたりの待ちの上限は持たない。OS の待ちで返らない候補は、その試行が終わるまで重ねて開かない）。
 * 候補が無い（旧い center の launch）時は ws 1 個が唯一の候補。
 */
import { redactIn, redactUrl } from "./log";

/** 書く間隔（ms）。 */
export const TRACKER_INTERVAL_MS = 5000;

/** 切れた ws に繋ぎ直す間隔（ms）。 */
const RECONNECT_MS = 5000;

/** tracker が使う ws の最小の形（global WebSocket と、テストの差し替えが満たす）。 */
export interface TrackerSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "error" | "close", listener: () => void): void;
}

const OPEN = 1;
const CONNECTING = 0;

export interface TrackerOptions {
  parentId: string;
  /** launch の `ws`（宛先 1 個）。urls が無い・空を返す時の、唯一の候補。 */
  ws: string;
  /** 今の候補の ws の URL（繋ぐたびに引く。center の覚えが置き換わると、次の繋ぎ直しから新しい候補になる）。省略・空なら ws 1 個。 */
  urls?: () => string[];
  /** 候補のどれかに繋がった時に呼ぶ。 */
  onOpen?: () => void;
  /** 候補の全部に繋げなかった時に呼ぶ（次に繋がるまでに 1 回だけ）。 */
  onUnreachable?: () => void;
  intervalMs?: number;
  /** 切れた ws に繋ぎ直す間隔（ms）。既定は 5 秒。繋がるまで続け、上限は無い（tracker を閉じるまで）。 */
  reconnectMs?: number;
  /** ws を開く。既定は global WebSocket。 */
  connect?: (url: string) => TrackerSocket;
  now?: () => Date;
  log?: (msg: string) => void;
}

export interface Tracker {
  /** stdout に出力が在った。 */
  touch(): void;
  /** timer を止めて ws を閉じる。 */
  close(): void;
}

export function createTracker(o: TrackerOptions): Tracker {
  const log = o.log ?? (() => {});
  const now = o.now ?? (() => new Date());
  const connect = o.connect ?? ((url: string): TrackerSocket => new WebSocket(url) as unknown as TrackerSocket);
  /** 使っている 1 本（最初に開いた物）。切れている間は undefined（その間の書き込みは捨てる）。 */
  let active: { url: string; sock: TrackerSocket } | undefined;
  /** 開くのを待っている試行（候補の URL ごとに 1 本）。 */
  const pending = new Map<string, TrackerSocket>();
  /** 「候補の全部に繋げない」を知らせた（次に繋がるまで繰り返さない）。 */
  let reported = false;
  let closed = false;
  let output = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const candidates = (): string[] => {
    let urls: string[] = [];
    try {
      urls = o.urls?.() ?? [];
    } catch {
      urls = [];
    }
    return urls.length > 0 ? [...new Set(urls)] : [o.ws];
  };
  /** log に出す文言から、候補の URL（token 付きの生の値）を伏せる。 */
  const redact = (text: string, urls: string[]): string => urls.reduce((t, u) => redactIn(t, u), redactIn(text, o.ws));

  const closeQuietly = (s: TrackerSocket): void => {
    try {
      if (s.readyState === OPEN || s.readyState === CONNECTING) s.close();
    } catch {
      // 閉じる時の失敗は握る
    }
  };

  /** 繋がっていない間、間隔を置いて候補を試し直す（繋がるまで続ける）。 */
  const schedule = (): void => {
    if (closed || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      if (!closed && active === undefined) openAll();
    }, o.reconnectMs ?? RECONNECT_MS);
    retry.unref?.();
  };

  /** 試行の区切り: 繋がっておらず、待っている試行も無ければ「全部に繋げない」。どちらにせよ試し直しを予約する。 */
  const settle = (): void => {
    if (closed || active !== undefined) return;
    if (pending.size === 0 && !reported) {
      reported = true;
      log(`tracker: center の候補の全部に繋げない: ${candidates().map(redactUrl).join(", ")}`);
      try {
        o.onUnreachable?.();
      } catch {
        // 知らせの失敗は握る
      }
    }
    schedule();
  };

  /** 最初に開いた 1 本を使う。残りの試行は閉じる。 */
  const promote = (url: string, s: TrackerSocket): void => {
    if (pending.get(url) !== s) return;
    if (closed || active !== undefined) {
      pending.delete(url);
      closeQuietly(s);
      return;
    }
    pending.delete(url);
    active = { url, sock: s };
    reported = false;
    const rest = [...pending.values()];
    pending.clear();
    for (const other of rest) closeQuietly(other);
    if (retry !== undefined) clearTimeout(retry);
    retry = undefined;
    log(`tracker: ws が開いた: ${redactUrl(url)}`);
    try {
      o.onOpen?.();
    } catch {
      // 知らせの失敗は握る
    }
  };

  /** s が終わった（切れた・開けなかった）。使っている 1 本なら繋ぎ直しへ、試行なら区切りへ。 */
  const ended = (url: string, s: TrackerSocket): void => {
    if (active?.sock === s) {
      active = undefined;
      schedule();
      return;
    }
    if (pending.get(url) !== s) return;
    pending.delete(url);
    if (!opening) settle();
  };

  /** openAll が候補を順に開いている間（その間に終わった試行の区切りは、最後にまとめて見る）。 */
  let opening = false;
  const openAll = (): void => {
    const urls = candidates();
    opening = true;
    try {
      for (const url of urls) {
        if (active !== undefined) break;
        if (pending.has(url)) continue; // 前の試行がまだ返っていない
        let s: TrackerSocket;
        try {
          s = connect(url);
        } catch (e) {
          log(`tracker: ws を開けない: ${redactUrl(url)} ${redact(e instanceof Error ? e.message : String(e), urls)}`);
          continue;
        }
        pending.set(url, s);
        let errored = false;
        s.addEventListener("open", () => promote(url, s));
        s.addEventListener("error", () => {
          if (!errored && !closed && (pending.get(url) === s || active?.sock === s)) log(`tracker: ws の接続エラー: ${redactUrl(url)}`);
          errored = true;
          ended(url, s);
        });
        s.addEventListener("close", () => ended(url, s));
        if (s.readyState === OPEN) promote(url, s);
      }
    } finally {
      opening = false;
    }
    settle();
  };
  openAll();

  const timer = setInterval(() => {
    if (!output) return;
    output = false;
    if (closed) return;
    const s = active?.sock;
    if (s === undefined || s.readyState !== OPEN) return; // 繋がっていない間の書き込みは捨てる
    try {
      s.send(JSON.stringify({ "parent-id": o.parentId, at: now().toISOString() }));
    } catch (e) {
      log(`tracker: ws へ書けない: ${redact(e instanceof Error ? e.message : String(e), [active?.url ?? o.ws])}`);
      active = undefined;
      closeQuietly(s);
      schedule();
    }
  }, o.intervalMs ?? TRACKER_INTERVAL_MS);
  timer.unref?.();

  return {
    touch() {
      output = true;
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (retry !== undefined) clearTimeout(retry);
      retry = undefined;
      const all = [...(active ? [active.sock] : []), ...pending.values()];
      active = undefined;
      pending.clear();
      for (const s of all) closeQuietly(s);
    },
  };
}
