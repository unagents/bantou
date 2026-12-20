/**
 * JAI の直近の実測コンテキスト入力（Issue #23）。SDK の Query.getUsage() の答えのうち、この Issue に書かれた欄だけを読む。
 * 非公開の SDK は import しない（下の型は欄だけの小さい構造）。累計 total・推定 estimatedSentTokens・output は読まない。
 */
export type JaiQueryUsageLike = { getUsage?: () => unknown };

/** host へ渡す検証済みの使用量。SDK の生の答えは渡さない。 */
export type VerifiedJaiContextUsage = { usedTokens: number; windowTokens: null; percent: null };

/**
 * host へ渡す使用量の知らせ。会話の stream の event（ContextBody）とは別の型で、会話の stream・履歴・保存には載せない（使用量の経路だけ）。
 * 「測れない」は数値の欄を持たない。runModel = その run を始めた時のモデル、runAgeMs = その run を始めてから知らせを作るまでの経過（ms。
 * 時計の違う process の間で時刻を比べない為、host は受け取った時刻から引いて run の始めを見積もる）。
 */
export type JaiUsageReport = { measured: true; usedTokens: number; runModel?: string; runAgeMs?: number } | { measured: false; runModel?: string; runAgeMs?: number };

/** `usage.context.single === true` で inputTokens が有限の非負整数の時だけ値。それ以外は null（測れない）。キャッシュ分は足さない。 */
export function normalizeJaiUsage(raw: unknown): VerifiedJaiContextUsage | null {
  try {
    return normalizeUnsafe(raw);
  } catch {
    return null; // getter が投げる答えも測れない
  }
}
function normalizeUnsafe(raw: unknown): VerifiedJaiContextUsage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const ctx = (raw as { context?: unknown }).context;
  if (typeof ctx !== "object" || ctx === null) return null;
  const c = ctx as { single?: unknown; inputTokens?: unknown };
  if (c.single !== true) return null;
  const n = c.inputTokens;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
  return { usedTokens: n, windowTokens: null, percent: null };
}

export type JaiUsageProbeOptions = {
  /** 検証済みの使用量の知らせの出口（使用量の経路だけ。会話の stream へは流さない）。 */
  emit: (r: JaiUsageReport) => void;
  /** getUsage の待ち時間の上限（ms）。既定 3000。 */
  timeoutMs?: number;
  /** 時計（試験用）。既定 Date.now。 */
  now?: () => number;
};

/** run の始めの情報（#7 の実行子が渡す）。model = その run を始めた時のモデル、startedAtMs = その run の始めの now()（同じ process の時計）。 */
export type JaiRunInfo = { model?: string | null; startedAtMs?: number };

export interface JaiUsageProbe {
  /** run の終わりに 1 行で呼ぶ（待たない・投げない）。同じ runId は 2 回目以降は何もしない。前の run とモデルが違えば自分で世代を進める。 */
  onRunEnd(runId: string, query: JaiQueryUsageLike | null | undefined, run?: JaiRunInfo): void;
  /** 世代を進める（再開・停止。モデル変更は onRunEnd が見る）。進む前に始めた取得の答えは捨てる。 */
  advance(): void;
}

/** session（実行子）ごとに 1 つ作る。1 回の取得で知らせは必ず 1 回だけ（値か測れない）。 */
export function createJaiUsageProbe(o: JaiUsageProbeOptions): JaiUsageProbe {
  const timeoutMs = o.timeoutMs ?? 3000;
  const now = o.now ?? Date.now;
  let generation = 0;
  let lastModel: string | null | undefined;
  const done = new Set<string>();
  return {
    advance: () => void generation++,
    onRunEnd(runId, query, run) {
      if (done.has(runId)) return;
      done.add(runId);
      if (done.size > 64) done.delete(done.values().next().value as string);
      const model = run?.model;
      if (model !== undefined && lastModel !== undefined && model !== lastModel) generation++;
      if (model !== undefined) lastModel = model;
      const gen = generation;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (u: VerifiedJaiContextUsage | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (gen !== generation) return;
        const meta = {
          ...(typeof model === "string" ? { runModel: model } : {}),
          ...(run?.startedAtMs !== undefined ? { runAgeMs: Math.max(0, now() - run.startedAtMs) } : {}),
        };
        try {
          o.emit(u ? { measured: true, usedTokens: u.usedTokens, ...meta } : { measured: false, ...meta });
        } catch {
          /* 出口の失敗で会話を止めない */
        }
      };
      let call: Promise<unknown>;
      try {
        if (typeof query?.getUsage !== "function") return settle(null);
        call = Promise.resolve(query.getUsage());
      } catch {
        return settle(null);
      }
      timer = setTimeout(() => settle(null), timeoutMs);
      timer.unref?.();
      call.then(
        (raw) => settle(normalizeJaiUsage(raw)),
        () => settle(null),
      );
    },
  };
}
