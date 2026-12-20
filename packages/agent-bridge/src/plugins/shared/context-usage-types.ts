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
