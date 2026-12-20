import type { ContextBody } from "../../runtime/events.ts";

/**
 * JAI の直近の実測コンテキスト入力（Issue #23）。SDK の Query.getUsage() の答えのうち、この Issue に書かれた欄だけを読む。
 * 非公開の SDK は import しない（下の型は欄だけの小さい構造）。累計 total・推定 estimatedSentTokens・output は読まない。
 */
export type JaiQueryUsageLike = { getUsage?: () => unknown };

/** host へ渡す検証済みの使用量。SDK の生の答えは渡さない。 */
export type VerifiedJaiContextUsage = { usedTokens: number; windowTokens: null; percent: null };

/** `usage.context.single === true` で inputTokens が有限の非負整数の時だけ値。それ以外は null（測れない）。キャッシュ分は足さない。 */
export function normalizeJaiUsage(raw: unknown): VerifiedJaiContextUsage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const ctx = (raw as { context?: unknown }).context;
  if (typeof ctx !== "object" || ctx === null) return null;
  const c = ctx as { single?: unknown; inputTokens?: unknown };
  if (c.single !== true) return null;
  const n = c.inputTokens;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
  return { usedTokens: n, windowTokens: null, percent: null };
}

const asEvent = (u: VerifiedJaiContextUsage | null): ContextBody =>
  u ? { kind: "context", totalTokens: u.usedTokens, percentage: 0, basis: "last-input" } : { kind: "context", totalTokens: 0, percentage: 0, unmeasured: true };

export type JaiUsageProbeOptions = {
  /** 検証済みの context event（値 or 測れない）の出口。 */
  emit: (ev: ContextBody) => void;
  /** getUsage の待ち時間の上限（ms）。既定 3000。 */
  timeoutMs?: number;
};

export interface JaiUsageProbe {
  /** run の終わりに 1 行で呼ぶ（待たない・投げない）。同じ runId は 2 回目以降は何もしない。query が無い・getUsage が無い SDK は「測れない」。 */
  onRunEnd(runId: string, query: JaiQueryUsageLike | null | undefined): void;
  /** 世代を進める（モデルの変更・再開・停止）。進む前に始めた取得の答えは捨てる。 */
  advance(): void;
}

/** session（実行子）ごとに 1 つ作る。 */
export function createJaiUsageProbe(o: JaiUsageProbeOptions): JaiUsageProbe {
  const timeoutMs = o.timeoutMs ?? 3000;
  let generation = 0;
  const done = new Set<string>();
  const out = (gen: number, u: VerifiedJaiContextUsage | null): void => {
    if (gen !== generation) return;
    try {
      o.emit(asEvent(u));
    } catch {
      /* 出口の失敗で会話を止めない */
    }
  };
  return {
    advance: () => void generation++,
    onRunEnd(runId, query) {
      if (done.has(runId)) return;
      done.add(runId);
      if (done.size > 64) done.delete(done.values().next().value as string);
      const gen = generation;
      let call: Promise<unknown>;
      try {
        if (typeof query?.getUsage !== "function") return out(gen, null);
        call = Promise.resolve(query.getUsage());
      } catch {
        return out(gen, null);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((r) => {
        timer = setTimeout(() => r(null), timeoutMs);
        timer.unref?.();
      });
      void Promise.race([call.then(normalizeJaiUsage, () => null), timeout]).then((u) => {
        clearTimeout(timer);
        out(gen, u);
      });
    },
  };
}
