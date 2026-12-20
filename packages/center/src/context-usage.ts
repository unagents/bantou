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
  /** JAI だけ（jaiUsageKey）。値を取った時と違う（モデル・agent が変わった）と、前の値は見せない。また古い run の遅れた値で戻らない。 */
  key?: string;
}

/** JAI の session の使用量の鍵（agent と model）。JAI 以外は undefined（従来どおり）。 */
export const jaiUsageKey = (agent: string | undefined, model: string | null | undefined): string | undefined => (agent === "jai" ? `jai:${model ?? ""}` : undefined);
/** `{ key }` か `{}`（JAI 以外は何も足さない）。 */
export const jaiKeyField = (agent: string | undefined, model: string | null | undefined): { key?: string } => {
  const key = jaiUsageKey(agent, model);
  return key === undefined ? {} : { key };
};

/** 正規化 event の usage を受けて、session ごとの最新の使用量を持ち、変わった時に知らせる。agent の名前も記録の形も知らない。 */
export interface ContextUsageTracker {
  /** now を渡すと、起動し直した freshStart の session の古い値を出さない。一覧を作る口は呼ばない（info() の中から呼ばれるため、呼ぶと無限再帰になる）。 */
  get(name: string, now?: { startedAt: string | null; freshStart: boolean; key?: string }): ContextUsage | null;
  /** hub の event を受ける。解除する関数を返す。 */
  attach(hub: AgentEventHub): () => void;
  /** JAI: 起動・モデル変更の世代を進める（この時刻より前に始めた run の答えは捨てる。A→B→A の旧い A も）。 */
  bump(name: string): void;
  /** 起動し直した session の値を捨てる（古い起動の値を見せない）。消えた session は黙って捨てる。 */
  sweep(): void;
}

export function createContextUsageTracker(opts: { targets: () => UsageTarget[]; onChange: (name: string) => void; now?: () => number }): ContextUsageTracker {
  const now = opts.now ?? Date.now;
  const seen = new Map<string, { startedAt: string | null; usage: ContextUsage; key?: string }>();
  /** JAI: session ごとの、起動・モデル変更を Center が知った時刻（Center の時計）。この前に始めた run の答えは捨てる。 */
  const since = new Map<string, number>();
  /** JAI: 旧い run の答え（別のモデル・起動・モデル変更より前に始めた run）か。時刻は Center が受け取った時刻 e.at と、event の経過 runAgeMs だけで見る。 */
  const stale = (name: string, t: UsageTarget, e: Extract<AgentEvent, { type: "usage" }>): boolean => {
    const modelOk = e.runModel === null || typeof e.runModel === "string";
    const ageOk = typeof e.runAgeMs === "number" && Number.isFinite(e.runAgeMs) && e.runAgeMs >= 0;
    // 値（測れた）は run の情報が揃い世代が合う時だけ受ける。欠けた・不正な物は出さない。測れないは、欠けていれば前の値を消す側（旧い run の物と分かる時だけ捨てる）
    if (!e.clear && !(modelOk && ageOk)) return true;
    if (modelOk && jaiUsageKey("jai", e.runModel as string | null) !== t.key) return true;
    if (!ageOk) return false;
    const runStart = e.at - (e.runAgeMs as number);
    const started = t.startedAt ? Date.parse(t.startedAt) : NaN;
    return runStart < Math.max(since.get(name) ?? -Infinity, Number.isNaN(started) ? -Infinity : started);
  };
  const handle = (name: string, e: AgentEvent): void => {
    if (e.type !== "usage") return;
    const tgt = opts.targets().find((t) => t.name === name);
    if (tgt?.key !== undefined && stale(name, tgt, e)) return;
    if (e.clear) {
      const had = seen.delete(name);
      if (e.notify ?? had) opts.onChange(name);
      return;
    }
    if (e.usedTokens === null) return;
    const startedAt = tgt?.startedAt ?? null;
    const usage: ContextUsage = {
      usedTokens: e.usedTokens,
      windowTokens: e.windowTokens,
      percent: e.percent,
      updatedAt: e.updatedAt ?? new Date(e.at).toISOString(),
      ...(e.model ? { model: e.model } : {}),
    };
    const prev = seen.get(name);
    const before = prev && prev.startedAt === startedAt ? prev.usage : null;
    seen.set(name, { startedAt, usage, ...(tgt?.key !== undefined ? { key: tgt.key } : {}) });
    const same = !!before && before.usedTokens === usage.usedTokens && before.windowTokens === usage.windowTokens && before.percent === usage.percent && before.model === usage.model;
    if (e.notify ?? !same) opts.onChange(name);
  };
  return {
    get: (name, now) => {
      const v = seen.get(name);
      if (!v) return null;
      if (v.key !== now?.key && (v.key !== undefined || now?.key !== undefined)) return null; // JAI: モデル・agent が変わった
      return now?.freshStart && now.startedAt !== v.startedAt ? null : v.usage;
    },
    bump: (name) => {
      if (opts.targets().find((t) => t.name === name)?.key === undefined) return; // JAI だけ
      since.set(name, now());
      seen.delete(name); // 前の世代の値は、同じモデルへ戻しても見せない（A→B→A）
    },
    attach: (hub) => hub.subscribe((name, events) => events.forEach((e) => handle(name, e))),
    sweep() {
      const targets = opts.targets();
      for (const name of [...since.keys()]) if (!targets.some((x) => x.name === name)) since.delete(name);
      for (const [name, v] of [...seen]) {
        const t = targets.find((x) => x.name === name);
        if (!t) {
          seen.delete(name);
          since.delete(name);
        } else if (t.startedAt !== v.startedAt || t.key !== v.key) {
          seen.delete(name);
          opts.onChange(name);
        }
      }
    },
  };
}

