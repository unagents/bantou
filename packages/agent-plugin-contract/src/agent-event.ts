// 部品が出す正規化 event の型（center の agents/types.ts から移した。center は再 export する）。
export interface UsageLimit {
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
}

/** 本体が使う turn の error の種類。 */
export type ErrorClass = "usage-limit" | "auth" | "other";

/** 部品が出す正規化 event。at は発火時刻（ms）。同じ session で at が戻る event は作業状態に反映しない。at-least-once で、冪等に扱う。 */
export type AgentEvent =
  /** 入力を受けられる（対話の画面が出た）。遠隔の URL の有無とは別。 */
  | { type: "ready"; at: number; /** 起動の種類（承認の知らせ直しは新規・続きの起動だけ見る）。 */ origin?: "startup" | "resume" | "other" }
  /** 遠隔の URL。在る時だけ出す。 */
  | { type: "remote-url"; at: number; url: string }
  | { type: "conversation"; at: number; conversationId: string }
  /** user = 利用者の発言で始まった turn（本文は要る機能（外部記憶）だけが読む。log・status・画面に出さない）。 */
  | { type: "turn-started"; at: number; user?: { text?: string; promptId?: string } }
  /**
   * 利用者の発言の本文が、turn-started より後に分かった（codex。記録の発言の行は turn の始まりの後に届く）。本文は外部記憶とリセッションの「利用者の発言か」の判定だけが読む。
   * 本文が turn-started と同時に分かる部品（claude）は、turn-started.user に入れ、これは出さない。同じ発言に両方は出さない。
   */
  | { type: "user-message"; at: number; text: string; promptId?: string }
  | {
      type: "turn-ended";
      at: number;
      outcome: "complete" | "aborted" | "error";
      lastMessage: string | null;
      promptId?: string;
      /** outcome が error の時だけ。元の名前（log 用。claude の hook の error、codex の codex_error_info の名前）。 */
      errorKind?: string;
      /** outcome が error の時、本体が使う種類（利用の上限・認証・その他）。部品が写す。無ければ本体は「その他」と見る（claude は今のまま errorKind だけ）。 */
      errorClass?: ErrorClass;
      /** outcome が aborted の時だけ。center が process を止めた為に切れた（停止・起こし直し。agent・利用者の中断ではない）。 */
      stopped?: true;
    }
  /** 待機中と分かった（turn の終わりではない。turn の終わりを待つ機能は動かさない）。 */
  | { type: "idle"; at: number }
  | { type: "awaiting-user"; at: number; kind: "permission" | "question" | "plan" | "unknown" }
  /** user = subagent の中で出た利用者の発言（turn の状態は変えない。本文は外部記憶だけが読む）。 */
  | { type: "awaiting-cleared"; at: number; user?: { text?: string; promptId?: string } }
  /**
   * 裏の作業の数。null = 分からない（0 ではない）。
   * agent 無し: 数の全置き換え（動いている subagent の id の補助記録も捨てる）。
   * agent 有り: started = id を補助記録に足す（数は null）。stopped = 数があれば全置き換え、null なら id を補助記録から外すだけ。
   */
  | { type: "background"; at: number; subagents: number | null; tasks: number | null; agent?: { id: string; phase: "started" | "stopped" } }
  | {
      type: "usage";
      at: number;
      usedTokens: number | null;
      windowTokens: number | null;
      percent: number | null;
      model?: string;
      limits?: UsageLimit[];
      /** 値の時刻を文字列で持つ部品が、そのまま渡す時だけ（無ければ at から作る）。 */
      updatedAt?: string;
      /** 値を捨てる（usedTokens は null）。 */
      clear?: true;
      /** 変化の通知の要否を部品が決める時だけ。無ければ本体が値（使用量・窓・％・モデル）の変化で決める。 */
      notify?: boolean;
      /** JAI だけ。その run を始めた時に session に設定されていたモデルの値（既定のままなら null。今の session のモデルと違えば捨てる）。 */
      runModel?: string | null;
      /** JAI だけ。その run を始めてから知らせを作るまでの経過 ms（時計の違う process の時刻は比べない。受け取った時刻から引いて run の始めを見る）。 */
      runAgeMs?: number;
    }
  | { type: "prompt-delivered"; at: number }
  | { type: "login-required"; at: number; reason: "not-logged-in" | "expired" | "keychain-locked"; /** 画面に出た失敗の文（keychain-locked の時。本体が loginError として持つ）。 */ message?: string }
  /** 認証の URL が画面に出た（部品が決めた形の完全な URL）。 */
  | { type: "login-url"; at: number; url: string }
  /** `/login` が code の入力を待っている（URL を拾えなくても code を送れる）。 */
  | { type: "login-code-prompt"; at: number }
  /** 認証のコードの失敗（message = 画面の文。本体が loginError として持つ）。 */
  | { type: "login-error"; at: number; message: string }
  /** 認証が通った。 */
  | { type: "login-ok"; at: number }
  /** 従来の remote-control の形が出す environment の URL。 */
  | { type: "environment-url"; at: number; url: string }
  /** 画面が返事を求めている物に、自動で返す入力（同意の y など）。本体がそのまま端末へ書く。会話の状態には影響しない。 */
  | { type: "send-input"; at: number; data: string }
  | { type: "screen-block"; at: number; kind: "trust" | "update" | "workdir" | "model-intro" | "consent" | "unknown"; id?: string }
  /** 止まっていた画面（screen-block）が閉じた。kind・id は閉じた screen-block と同じ。 */
  | { type: "screen-block-closed"; at: number; kind: "trust" | "update" | "workdir" | "model-intro" | "consent" | "unknown"; id?: string }
  /**
   * 作業状態が分からなくなった（読み手が端末と記録の食い違いを解けない）。待機中と言わない。reducer は状態を unknown にする。
   * 次の ready・turn-started・turn-ended・idle・awaiting-user で、また分かる。reason は log 用（本文を入れない）。
   */
  | { type: "unknown"; at: number; reason?: string }
  /** 状態を変えない通知が来た印。順序の印と「何か来た」だけを進める（claude の subagent 内の hook など）。 */
  | { type: "alive"; at: number };
