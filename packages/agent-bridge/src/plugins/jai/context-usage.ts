/**
 * JAI の直近の実測コンテキスト入力（Issue #23）。SDK の Query.getUsage() の答えのうち、この Issue に書かれた欄だけを読む。
 * 非公開の SDK は import しない（下の型は欄だけの小さい構造）。累計 total・推定 estimatedSentTokens・output は読まない。
 */
export type JaiQueryUsageLike = { getUsage?: () => unknown };

/** host へ渡す検証済みの使用量。SDK の生の答えは渡さない。 */
export type VerifiedJaiContextUsage = { usedTokens: number; windowTokens: null; percent: null };

/**
 * host へ渡す使用量の知らせ。会話の stream の event（ContextBody）とは別の型で、会話の stream・履歴・保存には載せない（使用量の経路だけ）。
 * 「測れない」は数値の欄を持たない。runModel / runAgeMs は必須（欠けた知らせは host が値として受けない）。
 * runModel = 「その run を始めた時に、その session に設定されていたモデルの値。既定のままなら null」。実行子が解決した実モデル名ではない。
 * runAgeMs = その run を始めてから知らせを作るまでの経過（有限で 0 以上の ms。時計の違う process の間で時刻を比べない為、host は受け取った時刻から引いて run の始めを見積もる）。
 */
export type JaiUsageReport =
  | { measured: true; usedTokens: number; runModel: string | null; runAgeMs: number }
  /** run の情報が不正だった時は、その欄を載せない（置き物の値を入れると、host が別の run の物と見て捨て、前の値が残る）。 */
  | { measured: false; runModel?: string | null; runAgeMs?: number };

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

/**
 * run の始めの情報（#7 の実行子が渡す。必須）。model = その run を始めた時に session に設定されていたモデルの値（既定のままなら null。実行子が解決した実モデル名ではない）、
 * startedAtMs = その run の始めの now()（同じ process の時計）。startedAtMs が有限の数でない・未来なら「測れない」にする。
 */
export type JaiRunInfo = { model: string | null; startedAtMs: number };

export interface JaiUsageProbe {
  /**
   * run の終わりに 1 行で呼ぶ（待たない・投げない）。同じ runId は 2 回目以降は何もしない。前の run とモデルが違えば自分で世代を進める。
   * 正しい run の情報で呼ばれると、それより前の run の取得でまだ答えの来ていない物は捨てる（遅れて届いた前の run の値で、後の run の値を上書きしない）。
   */
  onRunEnd(runId: string, query: JaiQueryUsageLike | null | undefined, run: JaiRunInfo): void;
  /** 世代を進める（再開・停止。モデル変更は onRunEnd が見る）。進む前に始めた取得の答えは捨てる。 */
  advance(): void;
}

/**
 * session（実行子）ごとに 1 つ作る。1 回の取得の知らせは多くても 1 回（値か測れない）。
 * 世代が進んだ後と、後の run（正しい run の情報の物）が終わった後に届いた答えは知らせない。
 */
export function createJaiUsageProbe(o: JaiUsageProbeOptions): JaiUsageProbe {
  const timeoutMs = o.timeoutMs ?? 3000;
  const now = o.now ?? Date.now;
  let generation = 0;
  let lastModel: string | null | undefined;
  /** 正しい run の情報で終わった run の通し番号。答えが来た時にこれが進んでいれば、後の run が在るので捨てる。 */
  let lastRun = 0;
  const done = new Set<string>();
  return {
    advance: () => void generation++,
    onRunEnd(runId, query, run) {
      if (done.has(runId)) return;
      done.add(runId);
      if (done.size > 64) done.delete(done.values().next().value as string);
      const model = run?.model === null || typeof run?.model === "string" ? run.model : undefined;
      const startedAtMs = run?.startedAtMs;
      const startValid = typeof startedAtMs === "number" && Number.isFinite(startedAtMs) && now() >= startedAtMs;
      // 不正な run の情報では、覚えているモデルも世代も run の通し番号も動かさない（前の正しい run の答えを捨てない。不正な run の知らせは host が値として受けない）
      if (model !== undefined && startValid) {
        if (lastModel !== undefined && model !== lastModel) generation++;
        lastModel = model;
        lastRun++;
      }
      const gen = generation;
      const seq = lastRun;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (u: VerifiedJaiContextUsage | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // 世代が進んだ・後の run が終わった後の答え（時間切れを含む）は捨てる。後の run の知らせ（値・測れない）を前の run の物で上書きしない
        if (gen !== generation || seq !== lastRun) return;
        // 経過は、知らせを作る今までの物（getUsage を待った分も入れる。host は受け取った時刻から引いて run の始めを見積もる）
        const runAgeMs = startValid ? Math.max(0, now() - startedAtMs) : undefined;
        try {
          if (u && model !== undefined && runAgeMs !== undefined) o.emit({ measured: true, usedTokens: u.usedTokens, runModel: model, runAgeMs });
          else o.emit({ measured: false, ...(model !== undefined ? { runModel: model } : {}), ...(runAgeMs !== undefined ? { runAgeMs } : {}) });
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
