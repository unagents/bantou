import type { AgentEvent } from "./agents/types.js";
import type { AgentEventHub } from "./agents/events-hub.js";

/** session のコンテキスト使用状況（desktop に見せる）。 */
export interface ContextUsage {
  /** 最後の assistant message の usage（input + cache_creation + cache_read + output）の合計。 */
  usedTokens: number;
  /** コンテキスト窓の大きさ。モデルから決められない時は null。 */
  windowTokens: number | null;
  /** usedTokens / windowTokens の % （小数 1 桁）。windowTokens が null なら null。 */
  percent: number | null;
  /** 値を取った時刻（ISO）。transcript 方式は最後の assistant message の時刻（無ければ読んだ時刻）、statusLine 方式は最後に値が変わった時刻。 */
  updatedAt: string;
  /** 部品が報告したモデル id（usage event に在る時だけ）。 */
  model?: string;
}

export function makeUsage(usedTokens: number, windowTokens: number | null, updatedAt: string): ContextUsage {
  const percent = windowTokens ? Math.round((usedTokens / windowTokens) * 1000) / 10 : null;
  return { usedTokens, windowTokens, percent, updatedAt };
}


/** 追跡する session。 */
export interface UsageTarget {
  name: string;
  /** agent の cwd。 */
  path: string;
  /** 今回の起動の時刻（ISO）。これより古い記録は別の起動のものとして見ない。 */
  startedAt: string | null;
  /** 起動中か（stopped / error は更新しない。直前の値は残す）。 */
  running: boolean;
  /**
   * true = 起動し直した（startedAt が変わった）session は、新しい会話の使用量が届くまで「分からない」（null）にする。
   * 省略 = 従来どおり（定期の sweep が消すまで前の値が残る。claude）。
   */
  freshStart?: boolean;
}

/** 正規化 event の usage を受けて、session ごとの最新の使用量を持ち、変わった時に知らせる。agent の名前も記録の形も知らない。 */
export interface ContextUsageTracker {
  /** now を渡すと、起動し直した freshStart の session の古い値を出さない。一覧を作る口は呼ばない（info() の中から呼ばれるため、呼ぶと無限再帰になる）。 */
  get(name: string, now?: { startedAt: string | null; freshStart: boolean }): ContextUsage | null;
  /** hub の event を受ける。解除する関数を返す。 */
  attach(hub: AgentEventHub): () => void;
  /** 起動し直した session の値を捨てる（古い起動の値を見せない）。消えた session は黙って捨てる。 */
  sweep(): void;
}

export function createContextUsageTracker(opts: { targets: () => UsageTarget[]; onChange: (name: string) => void }): ContextUsageTracker {
  const seen = new Map<string, { startedAt: string | null; usage: ContextUsage }>();
  const handle = (name: string, e: AgentEvent): void => {
    if (e.type !== "usage") return;
    if (e.clear) {
      const had = seen.delete(name);
      if (e.notify ?? had) opts.onChange(name);
      return;
    }
    if (e.usedTokens === null) return;
    const startedAt = opts.targets().find((t) => t.name === name)?.startedAt ?? null;
    const usage: ContextUsage = {
      usedTokens: e.usedTokens,
      windowTokens: e.windowTokens,
      percent: e.percent,
      updatedAt: e.updatedAt ?? new Date(e.at).toISOString(),
      ...(e.model ? { model: e.model } : {}),
    };
    const prev = seen.get(name);
    const before = prev && prev.startedAt === startedAt ? prev.usage : null;
    seen.set(name, { startedAt, usage });
    const same = !!before && before.usedTokens === usage.usedTokens && before.windowTokens === usage.windowTokens && before.percent === usage.percent && before.model === usage.model;
    if (e.notify ?? !same) opts.onChange(name);
  };
  return {
    get: (name, now) => {
      const v = seen.get(name);
      if (!v) return null;
      return now?.freshStart && now.startedAt !== v.startedAt ? null : v.usage;
    },
    attach: (hub) => hub.subscribe((name, events) => events.forEach((e) => handle(name, e))),
    sweep() {
      const targets = opts.targets();
      for (const [name, v] of [...seen]) {
        const t = targets.find((x) => x.name === name);
        if (!t) seen.delete(name);
        else if (t.startedAt !== v.startedAt) {
          seen.delete(name);
          opts.onChange(name);
        }
      }
    },
  };
}

