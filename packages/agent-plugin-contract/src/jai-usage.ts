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
