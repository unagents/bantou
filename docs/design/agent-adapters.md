# エージェントの差し替え部品（agent adapter）の設計（claude と codex）

> **0.1.102 の注**: 端末の道（pty・pty-wrapper・TerminalView・端末の画面の読み取り・statusLine の受け口を使う起動）は 0.1.102 で消えた。全 session が会話の道（claude は stream-json、codex は app-server）で動く。`packages/pty-wrapper` は外れ、`externalBin` は `bantou-center` だけ。以下の pty・wrapper・端末の画面・TerminalView の記述は、0.1.102 より前の設計の記録であり、今の作りではない。今の決定は `docs/design/conversation-view.md` の「0.1.102 の決定」。

- openspec change: `add-agent-adapters`。状態: **設計（未実装）**。コードは変えていない。
- 要求（利用者の決定、2026-12-08）: desktop で開く session（center が起こす対話の session）を claude と codex から選んで作れるようにする。remote の worker（`packages/server`）は claude のままで対象外。本体はどのエージェントかを知らずに動き、違いは差し替えの部品に閉じ込め、3 つ目を後から足せる。
- 基本方針: 設計の前提として hooks を使わない（`docs/concept.md` の原則 7）。codex の部品は hook 無し。claude の部品が今使う hook は部品の中に閉じ込め、本体の口には出さない。
- 関連: `add-agent-logins`（login を複数持ち session ごとに選ぶ。画面はこの設計の範囲外。口だけ受け皿を作る）。`docs/design/hooks-inventory.md`（hook の使用箇所の調べ）。
- 基準: **claude 側の事実の行番号は `origin/feat/startup-input-lock`（9a7b04c。次の版に入る。起動の指示を引数で渡す・transcript で動き始めを知る・入力の停止）の file:行**。`origin/merge/0.1.81` に無い file（`startup-prompt.ts`・`input-lock.ts`・`startup-input.ts`）はこの branch の物。develop 1bf6b0e からは行がずれうる。
- 凡例: 【事実】= コードか実測で確かめた。【推測】= 根拠はあるが確かめていない。【未確認】= 確かめる手段と時期が要る。codex の実測は codex-cli 0.174.0（依頼文の調べ）で、本書は再実測していない。

## 0. 要点

1. 本体（center）が持つ「claude の知識」は、`remote-control.ts` の `launch`（子 process の監視と混ざる）を中心に 10 か所に散っている（1 節の表）。これを 1 つの口 `AgentAdapter`（2 節）の裏へ移す。
2. 作業状態は **正規化 event**（2.3）だけで決める。今の 6 配り先（作業状態・最後の応答・外部記憶・承認の知らせ直し・app 再起動の確認・リセッション/スリープ。`daemon.ts:334-346`）は hook の JSON を直接読んでいる。これを event を読む形に変え、hook の JSON は claude の部品の中で event へ変換する。
3. codex は pty の形（`codex … -- "指示"`）で始め、hook を使わず、端末出力の OSC 7501（状態）と `$CODEX_HOME/sessions/**/rollout-*.jsonl`（turn・最後の応答・使用量）から event を作る。どちらも codex の安定した口ではない（記録の形式は「安定の口ではない」と明記）ので、読み取りは部品の中に閉じ、壊れた時は「不明」に落とす。
4. 段階は 6 段（7 節）。段 1〜3 は動きを変えず、今の test が回帰の守り。codex の部品は段 4 以降で、設定で隠して足す。

## 1. 今の claude への依存（調べ）

【事実】調べた範囲は `packages/center/src`。

| # | 内容 | 今の場所（file:行） | 部品へ移す対象 |
|---|---|---|---|
| D1 | 実行 file の解決 | `claude-path.ts:9-17`（`ClaudeResolveDeps`・`ResolvedClaude`）、`remote-control.ts:425-426` | `resolveExecutable` |
| D2 | 親の session の印の掃除、ANTHROPIC_API_KEY・TMUX の削除 | `claude-parent-env.ts:12-38`、`remote-control.ts:354-367`（`mergeChildEnv`） | `prepareEnv` |
| D3 | 起動の引数 | `wrapper.ts:117-153`（`buildWrapperArgs`）、`remote-control.ts:545-631` | `buildLaunch` |
| D4 | 画面の読み取り（URL・接続・login・同意・信頼の確認） | `wrapper.ts:160-171`（`findSessionUrl`・`windowConnected`）、`remote-control.ts:196-300`（文言・`fuzzyIndexOf`・`detectAuthEvent`）、`:303-304`（同意の問い）、`:716-860`（読み取りの配線）、`startup-prompt.ts:162-165` | `ScreenReader` |
| D5 | 作業状態・最後の応答・background の数（hook） | `status-line.ts:36-50`（hook の登録）、`session-activity.ts:10-26,41-67,70-82,154-243`、`daemon.ts:334-346` | `SignalSource` |
| D6 | 使用量 | statusLine: `context-usage.ts:37-66`、transcript: `:69-78,105-130,192-`、`daemon.ts:330-333` | `usage` event |
| D7 | 渡した指示が届いたか | `startup-prompt.ts:19-22,45-62,76-160`（transcript の user 行との一致）、`remote-control.ts:683-708` | `prompt-delivered` event |
| D8 | 設定の置き場・形式（output style・`--settings`・許可の語彙） | `output-style.ts:5-33`、`remote-control.ts:582-613`、`wrapper.ts:95-111`（`bantouAllowRules`）、`config.ts:9-16`（許可の段階 6 種） | `buildLaunch`・`permissions` |
| D9 | MCP の定義の変換と鍵の渡し | `wrapper.ts:51-93`（`mcpConfigJson`・messenger の entry）、`mcp-server-def.ts:116-134`（`toClaudeEntry`・`expandEnvRefs`）、`mcp-session.ts:19-107`、`remote-control.ts:624-631` | `translateMcp` |
| D10 | 文の送信（貼り付け + Enter）・login・孤児 | `first-input.ts:6-10`、`login.ts:24-29`、`reap.ts:39-60`、`remote-control.ts:120-` の kill | `sendText`・`login`・`matchOrphan` |
| D11 | 文面（agent 名・道具名） | `system-instructions.ts:101-232`（`mcp__bantou__*` `:118`、`mcp__memory__*` `:186`）、`tools.ts`（説明文に claude の語 15 か所） | `toolName`・`label` |

【事実】エージェントの種類を持つ項目は、保存した session（`sessions.ts:24-39` の `SavedSession`）にも GraphQL（`graphql/schema-types.ts:54-73` の `Session`）にも無い。
【事実】「接続（connected）」は claude の remote-control の有効を指す（`wrapper.ts:171` の `windowConnected` が URL か `/remote-control is active` で真。`remote-control.ts:724-726,817-821` で `state = "connected"`）。codex には遠隔の URL が無いので、「準備完了」と「遠隔の URL が在る」を分ける（master-cap の判断。2.3 の `ready` と `remote-url`）。
【事実】messenger の着信は claude の messaging の口に頼る（`claude-parent-env.ts:22-23` に `CLAUDE_CODE_MESSAGING_SOCKET`・`_TOKEN`。実装は agent-messenger の repo）【未確認】: 具体の経路。

## 決定の要約（実装に合わせた分）

- 会話の id が無い再開は、`resume --last` にせず、新しい会話で起こす（log と状態に残す）。`LaunchInput.mode.conversationId` が無い再開を launch は組み立てない。
- 知らせは held → handed → confirmed の状態機械（`notice-delivery.md`）で扱う。届かない知らせは捨てずに入れ直す（再送の印つき）。尽くした物は、後ろの知らせを先に通す。届いた事は、渡す時に控えた記録の位置（同じ本文の行の数）より後の行で確かめる。停止の依頼の後・起動の指示の turn が終わるまでは渡さない。
- 利用者の書きかけが在る時（`hasDraft`）と、会話の id が分からない時は、端末に送らない。
- codex の session は別の file（`agent-sessions.json`）に保存する。前の版の center は、その file を読まないので codex の session を起こさない。
- 裏の作業が不明の時は、画面からは利用者が確かめた上で眠らせ（`acknowledgeUnknownBackground`）、道具（messenger 等）からは断る。

## 2. 部品の口

### 2.1 範囲と分け方

- 対象は **対話の session の部品**（`InteractiveAgentAdapter`）。remote の worker の 1 回の実行（`claude -p`。`packages/server`）の部品は口を分け、今回は作らない（master-cap の判断）。口の名前だけ `BatchAgentAdapter` として予約する（型は書かない）。
- 部品は **session の process の外**（center の中）で動く純粋に近い関数と、center が渡す小さな道具（`AgentHost`）だけを使う。部品が process を spawn・kill しない（監視・再起動・世代管理は本体の `launch` に残す）。
- 部品の登録は `id`（`"claude" | "codex"`、文字列。3 つ目は文字列を足すだけ）で引く。

### 2.2 型（実装の正本: `packages/center/src/agents/types.ts`）

以下は実装の型そのもの。設計書の側で型を持ち直さない（食い違いを防ぐ）。下の型は `types.ts` の写し（食い違ったら `types.ts` が正）。`AgentSignals`・`SendPlan`・`NoticeSession`・`ErrorClass` と、`InteractiveAgentAdapter` の `buildProjectLaunch`・`createProjectScreen`・`reapOrphans`・`resumeFailed` も入っている。許可の語彙（`PermissionSpec`）・`translateMcp`・`toolName` 等は、部品の中の関数として持ち、口の型には出していない。

```ts
import type { McpServerDef } from "../mcp-server-def.js";
import type { SessionActivity } from "../session-activity.js";

/** 部品の識別。保存と API ではこの文字列をそのまま使う。 */
export type AgentId = string; // "claude" | "codex" | …

/** できる事の一覧。本体と画面はこれを見て機能を出すか隠すかを決める。エージェント名では分岐しない。 */
export interface AgentCapabilities {
  label: string;
  /** 遠隔の URL を持つか（false の部品は remote-url を出さない）。 */
  remoteUrl: boolean;
  /** 裏の作業の数を出せるか（false = 常に null）。 */
  backgroundCount: boolean;
  /** 常設の指示を、いつ変えられるか。 */
  instructions: "every-launch" | "frozen-at-conversation-start";
  /** 出力の style（output style）を使えるか（false の部品の session では画面が項目を無効にする）。 */
  outputStyle: boolean;
  /** 会話の id を呼び手が決められるか（agent-assigned の時は conversation event で知らせる）。 */
  conversationId: "caller-assigned" | "agent-assigned";
  /**
   * messenger の message を受ける所。in-session = session の中の MCP が受けて会話に出す（claude）。
   * stand-in = 受け口が無いので、center の身代わりが起きている間も受け、enqueueNotice で会話に入れる（codex）。
   */
  messenger: "in-session" | "stand-in";
}

/** login の置き場。session ごとに center が決めて渡し、部品は中身を解釈しない（add-agent-logins が選ぶ。今は既定の 1 つだけ）。 */
export interface AgentHome {
  id: string;
  /** 部品の子 process の env に足す変数（claude: CLAUDE_CONFIG_DIR、codex: CODEX_HOME）。 */
  env: Record<string, string>;
  /** 設定 dir（記録を探す根）。 */
  dir: string;
}

/** 部品が使う center の道具。 */
export interface AgentHost {
  /** hook の POST 先。hook を使わない部品は呼ばない。無ければ null。 */
  hookUrl(session: string): string | null;
  log(msg: string): void;
}

export interface LaunchInput {
  session: string;
  cwd: string;
  /** resume の時、conversationId があれば特定の会話、無ければ「その dir の直近」。 */
  mode: { kind: "new" } | { kind: "resume"; conversationId?: string };
  /** 最初の turn の入力。無ければ入力なしで待機。 */
  startupPrompt?: string;
  model?: string;
  systemInstructions?: string;
  addDirs?: string[];
  /** 変換前の bantou の MCP 定義。 */
  mcp: Record<string, McpServerDef>;
  /** 許可の方式（部品が使う物だけ）。 */
  permissionMode?: string;
  /** 利用者の追加指示（system 指示とは別。部品が合わせて渡す）。 */
  userInstructions?: string;
  /** 出力 style の本文（outputStyle を使える部品だけ）。 */
  outputStyle?: string;
  /** 外部記憶の設定（部品が使う物だけ）。 */
  memory?: McpServerDef | null;
  /** 部品が渡された止め方を上書きしたい時の、呼び手の指定。 */
  stop?: StopStrategy;
  /** 設定 file の env（remoteControl.env と project.env を合わせた値）。center の env より優先し、部品の除外の対象にしない。 */
  configEnv?: Record<string, string>;
  /** この起動の secret の env。argv・log に出さない。 */
  secretEnv: Record<string, string>;
  /** login の置き場（session ごと）。 */
  home: AgentHome;
  cols: number;
  rows: number;
  host: AgentHost;
}

/**
 * 部品の止め方。既定（省略）は今の claude と同じ（wrapper の stop メッセージ = SIGTERM → 猶予 → SIGKILL）。
 * close-pty = wrapper に pty を閉じさせて待つ（{"t":"stop","how":"close"}。子には HUP と EOF が届く）。猶予の間は signal を送らず、
 * 終わらなければ wrapper が signal の順へ進む。端末へは何も書かない（codex は許可待ちの画面で文と Enter を受けると、その操作を許可してしまう）。
 * （codex は process へ signal を送ると、裏の command が孤児で残る。pty を閉じると一緒に止まる。）
 */
export type StopStrategy = { kind: "signal" } | { kind: "close-pty" };

export interface LaunchPlan {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** 起動前に部品が作った物を戻す。session 削除時に呼ぶ。 */
  cleanup?: () => Promise<void>;
  /** status・log に出す形（secret と本文を伏せた argv）。pty wrapper 経由は command から始める（wrapper の引数が前に付く）。pty: false は args と同じ並び（command を含まない）。 */
  display: string[];
  /** 止め方。省略 = signal（claude の今の止め方）。 */
  stop?: StopStrategy;
  /** true = pty wrapper の通信（1 行 1 JSON）で動かす。false = 素の stdin / stdout（従来の remote-control の形）。省略 = true。 */
  pty?: boolean;
  /** 状態の表示に出す、付けた指示の印（`<id>@<version>`）。 */
  instructionLabels?: string[];
  /** 利用者の追加指示を付けたか（status 用）。 */
  hasInstructions?: boolean;
  /** 渡せない理由（本文は入れない）。あれば起動せず error にする。 */
  refuse?: string;
}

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
    }
  | { type: "prompt-delivered"; at: number }
  | { type: "login-required"; at: number; reason: "not-logged-in" | "expired" | "keychain-locked"; /** 画面に出た失敗の文（keychain-locked の時。本体が loginError として持つ）。 */ message?: string }
  /** 認証の URL が画面に出た（部品が決めた形の完全な URL）。 */
  | { type: "login-url"; at: number; url: string }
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

/** 端末の出力と画面以外の信号の読み手の組。会話の id などを分け合うので、起動ごとに組で作る。 */
export interface AgentSignals {
  screen: ScreenReader;
  source: SignalSource;
  /**
   * 読み手の最新の状態に追いつく（記録を今すぐ読む）。送信・知らせの直前に呼び、その後で状態を読み直す。必要の無い部品（claude）は no-op。
   * 端末は文を送った後に状態を変えるのでなく、直前の変化（計画の後の選択など）が記録の読みより先に端末に出ている事がある。
   */
  refresh(): Promise<void>;
  /** 起動の指示が、会話の記録にもう書かれているか（同期。process が終わった時の最後の確かめ。持たない部品は省く）。 */
  promptDeliveredNow?(): boolean;
  /** 知らせが会話に届いた事を、記録の利用者の発言の行で確かめる（持たない部品は省く）。begin = 入れる前の同じ文の行の数、confirm = それより後に出たか。 */
  messages?: {
    begin(conversationId: string, text: string): Promise<number>;
    confirm(conversationId: string, text: string, since: number, timeoutMs: number): Promise<boolean>;
  };
}

/** 端末の出力を読む。状態を持つ（文言が chunk をまたぐ）。起動ごとに 1 つ。投げない（読めなければ event を出さない）。 */
export interface ScreenReader {
  /**
   * 何を読むか。text（既定）= wrapper が escape を除いた文。raw = 端末の byte そのまま（OSC を読む部品。wrapper の output を渡す）。
   * 本体は、どちらか片方だけを feed する（同じ出力を 2 回渡さない）。
   */
  input?: "text" | "raw";
  feed(chunk: { raw: Buffer; text: string }, now: number): AgentEvent[];
  /** 出力が終わった（改行で終わらない最後の行を読む部品だけ持つ）。 */
  end?(now: number): AgentEvent[];
  /** 利用者の入力が端末へ届けられた（center 自身の入力は渡らない）。計画の選択を閉じる Esc・Enter を見る部品だけ持つ。 */
  userInput?(data: Buffer, now: number): AgentEvent[];
  reset(): void;
}

/** 画面以外の信号（記録 file の読み・hook の POST）。投げない。読めない間は「まだ」として再試行し、永続の失敗は log に 1 回だけ出して event を出さない（状態は不明）。 */
export interface SignalSource {
  /** 起動の直後に呼ぶ。以後 onEvent で event を出す。 */
  start(ctx: { session: string; cwd: string; home: AgentHome; launchedAt: number; conversationId?: string; /** 記録を読む間隔を長くしてよいか（利用者の返事を待つ画面で長く止まっている間）。 */ slow?: () => boolean; /** poll の頭で呼ぶ。true なら読みを止める（本体が「指示が渡ったか分からない」と決めた時）。 */ promptGiveUp?: () => boolean; /** 1 回の通知で出た event を、1 つのまとまりで渡す（間に状態を見せない）。 */ onEvents: (events: readonly AgentEvent[]) => void }): void;
  /** hook を使う部品の受け口。使わない部品は no-op。壊れた本文は捨てる。 */
  ingest(kind: "hook" | "status-line", body: unknown): void;
  /** 冪等。 */
  stop(): void;
}

export interface SendPlan {
  steps: { bytes: Buffer; delayAfterMs: number }[];
}

/** 送らない理由。awaiting-user = 許可待ち（文と Enter が許可の返事になりうる）、state-unknown = 状態が分からない。 */
export type SendRefusal = "awaiting-user" | "state-unknown" | "working";
export type SendDecision = { send: true; plan: SendPlan } | { send: false; reason: SendRefusal };

/** 知らせを会話に入れた結果。queued = 部品の列に入った。delivered = 会話に届いたかどうか（届いたら true、待ち上限までに確認できなければ false）。投げない。 */
export type NoticeResult =
  | { queued: false; reason: string }
  | {
      queued: true;
      delivered: Promise<boolean>;
      /** 届いたかを、記録でもう一度だけ確かめる（列にも端末にも入れ直さない。二重に渡さない）。 */
      recheck: () => Promise<boolean>;
    };

/** enqueueNotice を呼ぶ時の session の今の様子。center が渡す。 */
export interface NoticeSession {
  /** session の process が動いている（止まっている・眠っている = false。この時は入れず center が預かる）。 */
  running: boolean;
  /** その session の今の起動の読み手（createSignals の結果）。入れる前に refresh し、届いた事の確かめ（messages）に使う。 */
  signals?: AgentSignals;
  /** 読み手の最新の状態に追いつく。signals が無い時の代わり（test 用）。入れる直前に呼ぶ。 */
  refresh?(): Promise<void>;
  /** 本体の作業状態（refresh の後に読み直した物）。 */
  state(): SessionActivity;
  /** 最初の turn が始まった後か。 */
  firstTurnStarted: boolean;
  /** 直近が Esc などの中断（記録の turn_aborted）で、その後の turn がまだ終わっていない。 */
  afterAbort: boolean;
  /** 最後の turn の開始より後に、利用者が端末に打った物（または貼ったまま残った文）が在る = 入力欄に書きかけが在るかもしれない。端末の自動応答は数えない。省くと無し。 */
  hasDraft?(): boolean;
  /** 端末に貼った文が入力欄に残った（Enter を送らなかった）。以後、次の turn の開始まで hasDraft は true。 */
  markDraft?(): void;
  /** 端末へ書く。 */
  write(plan: SendPlan): Promise<void>;
}

export interface InteractiveAgentAdapter {
  readonly id: AgentId;
  readonly capabilities: AgentCapabilities;

  /** 部品の login の置き場の既定（env の指定があればそれを見る）。 */
  defaultHome(env: NodeJS.ProcessEnv): AgentHome;

  /** session の作成・起動のたびに呼ぶ。見つからなければ null（「その agent は未導入」。投げない）。 */
  resolveExecutable(config: { path?: string }): Promise<{ path: string; source: string } | null>;

  /** 起動・再起動・resume のたびに呼ぶ。投げない（渡せない物は plan.refuse に理由を入れる）。 */
  buildLaunch(input: LaunchInput, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): Promise<LaunchPlan>;

  /**
   * 端末の読み手と画面以外の読み手を、組で作る（起動のたびに 1 組）。prompt = 起動の時に渡した指示（記録に同じ発言が出たら prompt-delivered を出す部品がある）。
   * 読み手の event は、本体が AgentEventHub に渡し、reducer が作業状態にする。
   */
  createSignals(host: AgentHost, opts?: { prompt?: string; /** 起動する process の cwd と env（記録の場所の決定と、起こす直前の記録の大きさの控え）。 */ cwd?: string; env?: NodeJS.ProcessEnv; /** 有効化の確認に自動で同意するか（設定の autoConsent）。 */ autoConsent?: boolean }): AgentSignals;

  /**
   * 端末へ文を送る手順を返す。呼ぶ側が state（本体の作業状態）を渡す。
   * needs-input（許可待ち・質問・計画の後の選択など、入力待ちのどの種類でも）と unknown の時は send: false を返せる（送ると許可の返事になる部品がある）。送れなければ呼ぶ側は書かない。
   * 呼ぶ側は、先に AgentSignals.refresh() を待ち、その後の state を渡す。
   */
  sendText(text: string, state: SessionActivity): SendDecision;

  /**
   * 知らせを、端末へ書かずに会話へ入れる口（持たない部品は省く）。端末への送信（sendText）とは別。
   * 「列に入れた」と「届いた」を分けて返す。入れられなければ queued: false（reason に理由。center が預かって次の機会に呼び直す）。投げない。
   */
  enqueueNotice?(input: { conversationId?: string; text: string; home: AgentHome; session: NoticeSession }): Promise<NoticeResult>;

  /**
   * 従来の形（config の project を、対話の wrapper なしで直に起こす）の起動。持たない部品は省く。
   * 動きは変えずに部品の別の起動の形として持つ（claude の `claude remote-control`）。
   */
  buildProjectLaunch?(input: { name: string; cwd: string; permissionMode: string; spawn?: string; capacity?: number; resume: boolean; configEnv?: Record<string, string> }, exe: { path: string }, baseEnv: NodeJS.ProcessEnv): LaunchPlan;
  /** 従来の形の画面の読み手。 */
  createProjectScreen?(opts: { autoConsent: boolean }): ScreenReader;

  /** 前の center が残した同じ session の孤児 process を止める（持たない部品は省く）。start の前に呼ぶ。 */
  reapOrphans?(session: string, log: (msg: string) => void): Promise<unknown>;

  /** 起動の指示の長さの検査（OS の引数の上限など）。 */
  canPassPrompt(prompt: string, platform: NodeJS.Platform): boolean;

  /** 続きの起動の前に呼ぶ。false なら呼ぶ側が新規に切り替える（起動の失敗にしない）。 */
  canResume(input: { cwd: string; home: AgentHome; conversationId?: string }): Promise<boolean>;

  /**
   * 続きの起動（resume）が、会話を復帰できずに早く終わった時の判定（--continue の失敗）。呼ぶ側が起動から終了までの時間と、準備完了・確認の画面の有無を渡す。
   * true なら呼ぶ側は新しい会話で起こし直す。
   */
  resumeFailed(info: { elapsedMs: number; ready: boolean; screenBlocked: boolean }): boolean;
}
```

### 2.3 正規化 event の一覧

| event | 意味 | 使う側 |
|---|---|---|
| `ready` | agent が入力を受けられる（対話の画面が出た）。「遠隔の URL が在る」とは別 | `RcState: starting → connected`（画面表示の「起動中」から「接続」への切替の意味は 5.1 で「準備完了」に改める）、入力の停止の解除、外部記憶・承認の知らせの起動後の処理 |
| `remote-url` | 遠隔の URL（claude の session URL）。`url: null` は無い | `sessionUrl`。`remoteUrl: false` の部品は出さない |
| `conversation` | 会話の id が決まった（codex。新規の id は呼び手が決められない） | `SavedSession.agent` の会話の id を保存（4.1） |
| `turn-started` | turn の開始。`user` = 利用者の発言で始まった turn の `{ text?, promptId? }`（本文は外部記憶だけが読む。無ければ利用者の発言ではない／分からない） | 作業状態 working、スリープの依頼の turn の開始の印（`resession.ts:473-475,482`） |
| `turn-ended` | turn の終了。`outcome`（complete / aborted / error）と最後の応答（無ければ null）。error の時は `errorKind`（log 用の元の名前）と `errorClass`（usage-limit / auth / other。部品が写す。無ければ本体は「その他」） | 作業状態 idle、最後の応答（`session-message`）、リセッション・スリープの実行、外部記憶 |
| `idle` | 待機中と分かった（turn の終わりではない。turn の終わりを待つ機能は動かさない） | 作業状態 idle |
| `alive` | 状態を変えない通知が来た印。順序と「何か来た」だけを進める | 順序の印（claude の subagent 内の hook など） |
| `awaiting-user` / `awaiting-cleared` | 利用者の入力待ち（許可・質問・plan 承認）と、その解消。`awaiting-cleared.user` = subagent の中で出た利用者の発言（0.1.81 の外部記憶が書いていた。状態は変えず、本文は外部記憶だけが読む） | 作業状態 needs-input、外部記憶 |
| `background` | 裏の作業の数。**分からない時は `null`**（0 ではない） | session 一覧の表示。リセッション・スリープの安全確認は null を「不明＝断る」にしない扱い（3.3） |
| `user-message` | 利用者の発言の本文が turn-started より後に分かった（codex）。外部記憶とリセッションの判定だけが読む。同じ発言に `turn-started.user` と両方は出さない | 外部記憶、リセッション |
| `usage` | 使用量（token・窓・割合・model・利用の枠）。`updatedAt` = 値の時刻を文字列で持つ部品がそのまま渡す時だけ（無ければ `at` から作る）、`clear` = 値を捨てる（`usedTokens` は null）、`notify` = 変化の通知の要否を部品が決める時だけ（無ければ本体が値の変化で決める） | desktop の使用量（`contextUsage`） |
| `prompt-delivered` | 渡した起動の指示が届いた（会話に書かれた） | 入力の停止の解除（`remote-control.ts:702-706` の `onSeen` の置き換え） |
| `login-required` / `login-url` / `login-error` / `login-ok` | login が要る（`reason`・画面の文 `message`）・認証の URL・コードの失敗（`message`）・通った | `auth`・`loginUrl`・`loginError`、入力の停止の解除 |
| `environment-url` | 従来の remote-control の形が出す environment の URL | `environmentUrl` |
| `send-input` | 画面が返事を求めている物に、自動で返す入力（同意の y など）。会話の状態には影響しない | 本体が端末へそのまま書く |
| `screen-block-closed` | 止まっていた画面が閉じた（`kind`・`id` は `screen-block` と同じ） | 止まっている印を外す |
| `unknown` | 作業状態が分からなくなった（`reason` は log 用）。次の ready・turn-started・turn-ended・idle・awaiting-user で、また分かる | 作業状態 unknown |
| `screen-block` | 利用者の操作が要る止まる画面（信頼・更新・作業 dir・model の案内・同意） | 入力の停止を解く（`startup-prompt.ts:162-165` の信頼の確認の扱いを一般化） |

約束:
- 全 event に発火時刻 `at`（ms）。**同じ session では `at` が戻る event は捨てる**（今の `bantou_ts` の扱い。`session-activity.ts:7,128-129`）。
- event は at-least-once で良い。**冪等**に扱う（同じ `turn-started` が 2 回来ても状態は同じ）。
- 部品は event の欠落を想定して良い（file の読み損ない等）。本体は「turn-started を受けたが turn-ended が長く来ない」状態を、2.9 の失効で扱う。

### 2.4 操作ごとの約束

| 操作 | いつ呼ばれる | 返す物 | 失敗の伝え方 |
|---|---|---|---|
| `resolveExecutable` | session の作成・起動のたび | 実行 file か null | null = 「その agent は未導入」。作成は理由つきの error（どの agent か明記）。投げない |
| `validateOptions` | 作成・更新 | 正規化した options | 理由つきで投げる（作成・更新の error になる） |
| `buildLaunch` | 起動・再起動・resume・wake・リセッションのたび（`launch`） | `LaunchPlan` | 投げない。渡せない物は `refuse` に理由（本文は入れない）。`launch` は `state = "error"`・`lastError` に出す（`remote-control.ts:641-642` と同じ） |
| `translateMcp` | `buildLaunch` の中 | 引数・env・許可規則 | 変換できない定義は含めず、理由を log（今の `buildSessionMcp` の「取れなければ付けずに起動」と同じ） |
| `createSignals`（`screen`・`source`・`refresh`） | 起動のたび（状態を持つので 1 起動 1 組） | `AgentSignals` | 投げない。読めなければ event を出さない |
| `source.start` | 起動の直後 | 1 回の通知で出た event を、1 つのまとまりで `onEvents` に渡す | 投げない。file が無い・読めないは「まだ」として再試行（起動直後は file が無い。codex は最初の turn まで rollout が無い）。永続の失敗は log に 1 回だけ出し、event を出さない（状態は「不明」） |
| `ingest` | hook・statusLine の POST の受け口（`/sessions/<name>/hook`）が呼ぶ | なし | 壊れた本文は捨てる（今も `activityFromHook` は null） |
| `sendText` | 最初の入力・知らせ・login のコード | 送信の手順 | 本体が `core.input` で書く。書けなければ本体が「session が実行中でない」を投げる（`first-input.ts:6-9`） |
| `login.*` | `session_login` 系の操作 | URL・結果 | 待ち上限で `null` → 理由つき error |
| `matchOrphan` | center の起動時の孤児の回収 | boolean | 判断できなければ false（回収しない） |
| `canResume` | `resume` の起動の前 | boolean | false なら新規に切り替え（今の `--continue` の失敗の fallback。`remote-control.ts:922-927`）。「前の会話が無い」を起動の失敗にしない |

### 2.5 MCP

- 本体は agent に依らない定義（`McpServerDef`。`mcp-server-def.ts:14`）を `AgentMcpSet` で渡す。変換は部品（`translateMcp`）。
- claude: 今の `mcpConfigJson` と `toClaudeEntry` をそのまま移す（`--mcp-config <JSON>`、鍵は `${VAR}`）。
- codex【事実】: 起動と再開のたびに `-c 'mcp_servers.NAME={url="…",bearer_token_env_var="ENV名",env_http_headers={"H"="ENV名"}}'` を渡す。鍵は env 名で参照し、値は子の env にだけ入れる（claude と同じ原則）。stdio の定義は `command`/`args`/`env`【未確認】（codex の config の形。実装時に実測）。
- codex の既定では、TOKEN などの名前の環境変数も model の command（shell の道具）に渡る【事実】。部品が `shell_environment_policy`（`-c`）で、center が渡す secret の env 名（`BANTOU_SESSION_TOKEN`・`BANTOU_MCP_SECRET_n`・`BANTOU_MEMORY_SECRET_n`・`AGENT_MESSENGER_*`）を `exclude` に入れる。【未確認】: `exclude` の書式（glob）と、MCP の子 process への env は `shell_environment_policy` の対象外か（codex の MCP の起動が別経路のはず）。段 4 の最初に実測する。
- 道具の名前: claude の道具名は `mcp__<server>__<tool>`（`wrapper.ts:107-109`）。codex の model に見える名前は【未確認】。部品の `toolName` で吸収し、system 指示の文面は 2.8 の置換語を使う。

### 2.6 許可

- 本体は許可の語彙を持たない。`PermissionSpec`（2.2）を部品が出し、保存は 4.2。
- claude: 今の 6 段（`acceptEdits`・`auto`・`bypassPermissions`・`default`・`dontAsk`・`plan`。`config.ts:9-16`）を `kind: "enum"` で出す。
- codex【事実】: sandbox（`read-only` / `workspace-write` / `danger-full-access`）と approval（`on-request` / `never`）の 2 軸 → `kind: "matrix"`。追加の dir は `--add-dir`（`addDirs: true`）。
- bantou の MCP の許可（**決定**）: claude は `allow` 規則（`bantouAllowRules`）で事前許可する。codex は **bantou の MCP の server にだけ** `default_tools_approval_mode="approve"` を `-c` で渡す。他の MCP・shell の許可は緩めない（approval は `on-request` のまま）。

### 2.7 文の送信と外から入れる指示

【事実】codex の pty への送信は、文字と `\r` を 1 回で書くと送信されない。bracketed paste + `\r` なら送信される（依頼文の実測）。claude の今の手順も bracketed paste + 少し置いて `\r`（`first-input.ts:6-10`）で、**手順の形は同じ**。
- `sendText(text, state)`: 両部品とも「`ESC[200~` + 本文 + `ESC[201~`」の後、`\r` を別に送る（待ちは部品が決める）。応答中（`working`）の codex は Enter が今の turn への**割り込み**になる【事実】ので、`state = "working"` の時の送信は **Tab**（順番待ち）を使う。claude の応答中の送信は今と同じ（入力欄に貼って Enter。claude は待ち行列に入る【未確認】）。この「working の時に送って良いか」は本体が決める（知らせは idle を待つ。今の承認の知らせ直しと同じ）。
- 先頭が `!` の指示は codex では shell で実行される【事実】。部品の `sendText` と `buildLaunch`（起動の指示）が、先頭に無害な文字（例: 空行ではなく `> ` のような引用）を足して防ぐ。足した文字は `prompt-delivered` の照合（transcript・rollout の一致）にも使うので、部品の中で照合も同じ変換を通す。
- `externalInput: "queue-command"`（codex）: `codex queue --thread <会話 id> --message "…"` で、待機中の TUI で turn が始まる【事実】。pty に書かずに指示を入れる手段で、**messenger の着信（5 節）で使う**。会話 id が分かっていない間は使えない（pty の送信に落とす）。
- **決定（送信）**: 許可待ち（`awaiting-user`）と状態が分からない時（`unknown`）は、端末へ何も送らない。codex は許可待ちの画面で文と Enter を受けると、その操作を許可してしまうため。`sendText(text, state)` は `{ send: false, reason: "awaiting-user" | "state-unknown" }` を返し、呼ぶ側は書かない。
- **決定（知らせ）**: 知らせは端末へ書かず、部品の `enqueueNotice` が `codex queue` で会話に入れる。「列に入れた」と「届いた」を分けて返し、届いたかは記録（rollout）に書かれた事で確かめる。待ち上限までに確認できなければ `delivered: false`。会話の id が分からない時は `queued: false`。center 側の配送は、結果の `delivered` でなく状態機械（`notice-delivery.md`）が記録を見て決める（列に入れる command が時間切れでも、入っているかもしれないので held に戻さず記録で確かめる）。

### 2.8 system 指示と道具の説明文

- 文面は今、`system-instructions.ts:101-232`（部分ごとの文字列）・`packages/center/instructions/common.md`・`master-cap.md` と、`tools.ts` の説明文（claude の語が 15 か所）。agent 名・道具名・「claude の process」の語が混ざる。
- 決定: 文面の中の agent 依存の語を **置換語**にする。`{{agent}}`（label）・`{{tool:memory_recall}}`（`toolName("memory","recall")`）・`{{tool:*}}`（server 全体。`mcp__memory__*` の形）。置換は `buildSystemInstructions`（`:244`）の出口で 1 回。`tools.ts` の説明文は、他の agent の利用者・model にも見える物なので「claude の」を「agent の」に直す（意味の変わる箇所は無い想定。段 2 で全件を確かめる）。
- 部分ごとの `version`（`partLabel`。`:241`）は文面が変わるので上げる。claude の session には今と同じ文面が出る（置換後が今の文字列と一致する test を段 2 に置く）。
- codex の `-c developer_instructions="…"` は **会話を作った時の内容で固定**（再開で変えても届かない）【事実】。AGENTS.md は変えた差分が届く【事実】。→ capabilities `instructions: "frozen-at-conversation-start"`。扱いは 6 節。

### 2.9 本体の作業状態の決め方（reducer）

部品の event から、本体が 1 つの状態機械で `activity`（working / needs-input / idle / unknown）を決める。`session-activity.ts:133` の `activityOf`（`needsInput ? needs-input : turn ? working : idle`）と同じ式で、入力が hook から event に変わるだけ。
- `turn-started` → turn = true。`turn-ended` → turn = false、needsInput = false。`awaiting-user` → needsInput = true。`awaiting-cleared` → needsInput = false。`ready` → idle（今の `SessionStart` の扱い。`session-activity.ts:45-46`）。
- `background` は別の欄（`SessionBackground`）。null は null のまま持ち、`SessionBackground` の型を `{ subagents: number | null; tasks: number | null }` にする（4.3）。
- 失効: `turn = true` のまま、部品が「信号が取れない」状態（`SignalSource` が file を見失った）なら `unknown` に落とす（working の誤表示を残さない）。具体の秒数は決めない（実測してから）。【推測】
- 起動し直したら前の状態を捨てる（今の `startedAt` の比較。`session-activity.ts:104,153`）。

## 3. 本体の変更の範囲

### 3.1 変わる所（file 単位）

| file | 変更 |
|---|---|
| 新規 `packages/center/src/agents/types.ts` | 2.2 の型 |
| 新規 `agents/registry.ts` | id → 部品。未知の id は claude に落とさず error（保存の `agent` が未知なら session を「使えない」と表示） |
| 新規 `agents/claude/*` | D1〜D11 の移設先（`claude-path.ts`・`claude-parent-env.ts`・`output-style.ts`・hook の登録と変換・statusLine・transcript の読み）。hook 由来の event 変換は `agents/claude/hook-events.ts` に閉じる |
| 新規 `agents/codex/*` | 段 4 以降。`osc7501.ts`（画面）・`rollout.ts`（記録）・`launch.ts`・`mcp.ts`・`queue.ts` |
| 新規 `agent-activity.ts`（reducer） | 2.9。`session-activity.ts` の `createSessionActivityTracker` の中身を event 入力に置き換えた物（外向きの `get`・`apply` の形は残す） |
| `remote-control.ts` | `launch`（`:503-`）から D1〜D10 の知識を抜き、部品の呼び出しに置き換える。process の spawn・kill・世代・再起動・`--continue` の fallback の骨格は残す。`RcStatus` に `agent`・`conversationId` を足す |
| `wrapper.ts` | `buildWrapperArgs` の claude 固有部分は部品へ。wrapper の引数（`--cols`・`--rows`・`--`）だけ残す。`resolveWrapperPath`・`parseWrapperLine`・`encode*` は残す |
| `daemon.ts` `:330-346` | `onHook`・`onStatusLine` を「部品の `ingest` へ渡す」に変え、6 配り先は event の購読にする |
| `session-activity.ts` | hook の読み（`activityFromHook`・`lastMessageFromHook`・`backgroundTasksOf`）は `agents/claude/hook-events.ts` へ移る |
| `resession.ts:462-495`・`approval-notify.ts:79-83`・`memory-events.ts:124-141` | hook の payload を読む `onHook(session, payload)` を、event を読む `onEvent(session, event)` にする（意味は同じ。下の 3.3） |
| `context-usage.ts` | `parseStatusLine`・`parseAssistantUsage`・transcript の探索は claude の部品へ。`ContextUsage` の型と tracker は残し、`usage` event を入力にする |
| `startup-prompt.ts` | 照合の部品（`watchPromptSent`）は claude の部品へ。`canPassPromptAsArg` は部品の `canPassPrompt`。信頼の確認の文言は部品の画面の読みへ |
| `login.ts` | `LoginFlow` は残し、`/login` を打つ部分を部品の `AgentLoginDriver` にする |
| `config.ts:9-16`・`sessions.ts`・`store.ts` | 許可の語彙を `PermissionSpec` に。`SavedSession` に agent の項目（4 節） |
| `graphql/schema-types.ts`・resolvers | 項目の追加だけ（4.3） |
| `system-instructions.ts`・`tools.ts`・`instructions/*.md` | 2.8 |
| `mcp-session.ts`・`mcp-server-def.ts`・`wrapper.ts` の MCP | 変換の部分（`toClaudeEntry`・`mcpConfigJson`）は claude の部品へ。定義・検証（`serverDefIssues` など）は本体に残す |
| desktop・web・ui（`packages/ui/api/graphql*.ts`・`TerminalView.vue`・`pages/index.vue`・作成の画面） | agent の選択・capabilities による出し分け。**作成の画面の詳細は別の change** とせず、この change の段 6 の範囲（codex は registry に入れば画面に出る。設定の旗は作らない。8 節） |

### 3.2 変わらない所

- 入力の停止（`input-lock.ts`・`startup-input.ts`）の状態機械と、利用者の入力の口（`terminalInput`）。解ける理由（`InputUnlockReason`。`input-lock.ts:15-`）の入口が event になるだけ。
- スリープ・リセッションの**流れ**（引継ぎを書かせる → turn の終わりで止める → 起こす時に引継ぎを起動の指示として渡す）。安全確認 `check`（`resession.ts:243-`）。
- messenger の peer・stand-in（`stand-in.ts`）の仕組み。server への依頼・承認の台帳（`approvals.ts`）。
- wrapper（Rust。`packages/pty-wrapper`）。端末の中継（`session_output_*`）。
- `packages/server`（remote の worker）。protocol。

### 3.3 作業状態を使う機能が、正規化 event だけで動く事の確認

| 機能 | 今の入力 | event での入力 | 同じ動きになる理由 |
|---|---|---|---|
| 作業状態の表示 | hook 12 種（`session-activity.ts:10-24`） | `ready`・`turn-*`・`awaiting-*` | 状態の決め方が `activityOf`（`:133`）と同じ。claude の部品は hook 12 種を event へ変換（`PermissionRequest`・`PreToolUse` の `AskUserQuestion`・`Notification` の 4 種 → `awaiting-user`。`PostToolUse` 等 → `turn-started`（冪等））。この変換表を段 1 の test に固定する |
| 最後の応答 | `Stop` の `last_assistant_message`（`:70-82`） | `turn-ended.lastMessage` | claude: 同じ値を渡す。codex: `task_complete.last_agent_message` |
| リセッション・スリープ | `Stop` で再起動・停止、`UserPromptSubmit` で依頼の turn の開始の印（`resession.ts:462-495`） | `turn-ended`・`turn-started` | 印の立て方・外し方はそのまま（`prompted`・`waiting-stop`）。`outcome = aborted` の `turn-ended` は「Stop が来た」と同じに扱う **のではなく**、見送る（中断した turn の後で再起動しない。claude では `Stop` が中断でも来るかは【未確認】。今の挙動を変えないため、claude の部品は中断の `Stop` を `complete` で出す） |
| 安全確認（背景作業がある時は眠らせない。`resession.ts:384`） | `SessionBackground` の数 | `background` | 数が null の部品（codex）では**不明**。**決定**: 裏の作業は記録から数える（8 節） |
| 外部記憶 | `UserPromptSubmit` の `prompt`・`Stop` の応答（`memory-events.ts:124-141`） | `turn-started`（利用者の入力の本文）・`turn-ended.lastMessage` | **要確認**: event に利用者の入力の本文が無い。外部記憶が利用者の発言を要る（`kind: "user_prompt"`）ので、`turn-started` に `text?: string` を足す（claude: hook の `prompt`、codex: rollout の `item_completed` UserMessage）。2.3 の `turn-started.text` がそれ。【推測】起動の指示（`origin: "startup-prompt"`）は今も記憶に送っているか未確認 |
| 承認の知らせ直し | `SessionStart` の `startup`・`resume`（`approval-notify.ts:79-83`） | `ready`（起動し直し後 1 回目） | 「起動し直した session」の判定は、`ready` が `startedAt` の世代で最初の 1 回かどうか。`source` の区別（startup / resume / compact）は `compact` を `ready` として出さない事で足りる |
| app 再起動の確認・起床・リセッション後の最初の入力 | 起動の引数（`startup-input-wiring`）と `prompt-delivered` | 同じ | 引数で渡す方式は agent に依らない（codex も `-- "指示"` が可能。2.7 の `!` の防ぎだけ追加） |
| 入力の停止の解除 | 動き始め（transcript）・信頼の確認・login・終了・error | `prompt-delivered`・`screen-block`・`login-required`・終了 | 入口の置き換えだけ |


## 4. 保存と API

### 4.1 保存（`SavedSession`。`sessions.ts:24-39`）

- 足す項目（すべて任意。**無ければ claude の session**）:
  - `agent?: string`（無い = `"claude"`）
  - `agentOptions?: Record<string, unknown>`（部品が検証する。4.2）
  - `conversationId?: string`（codex。`conversation` event で書く。resume は `codex resume <id>`。claude は今どおり `--continue` で、使わない）
  - `home?: string`（`add-agent-logins` の login の識別。この change では書かず、型の口だけ。部品へ渡す `AgentHome` の元）
- 読み込み: 項目が無い保存は claude として読む。**書き戻しの時だけ** `agent` を書く（古い center が新しい保存を読んでも、未知の項目は無視される事を `store.ts` の読み込みで確認する。今の `settings` が「未知の項目も保持」している（`sessions.ts:28`）のと同じ扱いを `SavedSession` 全体に適用する）【未確認】: 古い center が未知の項目をどう扱うか（zod の strip か、保持か）。段 3 の最初に確かめる。strip なら、古い center が書き戻すと codex の項目が消える（codex の session を古い center で開くと claude として起動してしまう危険）。→ 対策: codex の session は `permissionMode` を持たせず、古い center が読んだ時に不正として落ちる形にはしない代わりに、**保存の `version` を 1 つ上げる**（古い center は新しい version の保存を読まない）。この対策の要否は段 3 で確かめて決める（利用者の選択ではなく、実装の安全策）。
- 保存の移し方: 既存の session の保存は書き換えない。新しい項目は新規の codex の session だけが書く。→ 古い版へ戻しても、claude の session は無傷。

### 4.2 エージェントごとに違う設定

- `permissionMode`（`SavedSession.permissionMode`。claude の 6 段）は **claude の項目として残す**。codex の session では使わず、`agentOptions.permissions`（`{ sandbox, approval }`）を持つ。理由: 既存の保存・API・画面（claude の許可の選択）を一切変えないため。
- `ProjectSettings` の `outputStyle`（`project-settings.ts:46`）は claude 固有として残す。capabilities の `outputStyle: false` の agent では画面に出さず、保存されていても無視する（「無い事が画面で分かる」→ 5.1）。
- `instructions`・`addDirs`・`servers`・MCP・memory は agent 共通の設定のまま。

### 4.3 GraphQL（項目の追加だけ）

- `Session` に足す: `agent: String!`（claude の session は `"claude"` を返す）、`conversationId: String`、`capabilities: AgentCapabilities!`（型は 2.2 に対応する GraphQL の型。`permissions` は JSON）、`agentOptions: JSON`。
- `SessionBackground`（`subagents`・`tasks`）は `Int` → null を許す（既に non-null なら変更になる。**これは項目の「追加」ではない**）。→ 古い desktop が null で落ちる。対策: `Session.backgroundKnown: Boolean!`（追加）を足し、`background` の数は不明の時 0 を返す。古い desktop は 0 と見て（今の「unknown の時は 0 / 0」と同じ。`sessions.ts:69`）、新しい desktop だけ `backgroundKnown` を見て「不明」と出す。
- 作成の mutation: 入力に `agent: String`・`agentOptions: JSON` を足す（任意。無ければ claude と今の入力）。
- 古い desktop × 新しい center: 追加の項目は読まれないだけ。codex の session の一覧は出る（`permissionMode` は古い desktop が見る項目だが、codex では今の既定値を返す。実際の許可は `agentOptions`）。**古い desktop が codex の session を開くとき**、画面は claude の前提で出る（許可の表示・output style の欄）。誤操作を避けるため、`SessionList` は変えず、古い desktop が `permissionMode` を書き戻す操作は codex の session では center が **断る**（`OPERATION_FAILED`。理由「この session の agent は許可の変更に対応しない版」）。
- 新しい desktop × 古い center: `agent`・`capabilities` が返らない。desktop は `agent ?? "claude"`、`capabilities` が無ければ claude の既定の物を使う（`packages/ui/api/session-fields-util.ts` に既に同じ型の補完がある）。作成の画面は agent の選択を `capabilities` を返す center のときだけ出す（`center の版` の判定は既存の `serverVersion` 系を使う【未確認】: どの項目か）。
- 一覧が落ちない事の確認: `packages/ui/test/graphql-docs.test.ts`・`session-fields-util.test.ts`（起動の停止の branch で追加された物。`origin/feat/startup-input-lock` の `packages/ui/test/session-fields-util.test.ts`）に、新旧どちらの形の応答でも一覧が出る test を足す。

## 5. messenger の着信と、できない物の見え方

### 5.1 エージェントに無い機能の見え方

- 本体は `capabilities` だけで画面を決める。agent 名では分けない。
- 「無い事が画面で分かる」: 欄を**消すのでなく**、無効の表示と理由（例: 「遠隔の URL: Codex CLI にはありません」）を出す。出し分けは次の表:

| 機能 | claude | codex | codex の画面 |
|---|---|---|---|
| 遠隔の URL（`sessionUrl`） | ある | 無い | URL のボタンを無効にし、理由を出す |
| 「接続」の表示 | remote-control の有効 | 無い（`ready` のみ） | 「接続」でなく「準備完了」。遠隔の URL の表示は別の欄 |
| subagent・background の数 | 数える | 不明（null） | 「不明」の表示（0 と区別） |
| 使用量の窓 | ある | `token_count` が出す（無ければ不明） | 割合が出せない時は token 数だけ |
| 利用の枠（limits） | 無い | `token_count` の枠 | 欄を出す（claude は欄なし） |
| output style | ある | 無い | 欄を無効にし理由 |
| 許可の段階 | 6 段 | sandbox × approval | `permissions` の `kind` で入力部品を切り替え |
| 常設の指示の変更 | 次の起動で効く | 再開では効かない | 6 節 |
| login の操作 | center が仲介 | 仲介（`login: "in-app"` にするか別 change）。【未確認】 | 「Codex の login は端末で行う」（`login: "external"` の場合） |

### 5.2 messenger の着信

【事実】今の claude: session ごとに `bantou-messenger` の stdio MCP（`@unagents/messenger`）が `--mcp-config` で付く（`wrapper.ts:72-93`）。peer 名は `<session>-cap`（`AGENT_MESSENGER_NAME`）。着信を claude が動き出す入力にするのは agent-messenger の側（claude 向けの口。`CLAUDE_CODE_MESSAGING_SOCKET`。`claude-parent-env.ts:22`）【未確認】: 具体の経路。
【事実】スリープ中は center が `bantou-center stand-in --name <peer 名>` の子 process で身代わりの peer を出し、届いた message を stdout の JSON 行で受け、session を起こす（`stand-in.ts:1-17`）。broker は同じ名前の peer を 2 つ許さない（`stand-in.ts:28-30`）。

案（codex の session に message が届いた時に動き出す）:
- **案 M1（bantou だけで足りる。推奨）**: codex の session では、起動中も **身代わり（stand-in）を peer として常設**する。着信の JSON 行を center が受け、`conversationId` が分かっていて TUI が待機中なら `codex queue --thread <id> --message "<着信の本文>"`（2.7）、それ以外（working・会話 id 未定）は pty の送信（`sendText`。working なら Tab の順番待ち）。codex の中の model が messenger へ**送る**道は、`bantou-messenger` の stdio MCP を付けず（peer 名が衝突するため）、center の MCP（`/mcp/session`）の送信の道具を使う。【未確認】: center の MCP に「任意の peer へ送る」道具が今あるか（`tools.ts:265` 付近は `deps.link` を要する別の道具に見える。実装時に確かめ、無ければ足す。これは bantou の範囲）。
- 案 M2（agent-messenger の側を変える）: agent-messenger の MCP に「着信を外部の command（例: `codex queue …`）へ渡す」口を足す。peer 名の衝突が無く model 向けの道具もそのまま残る。**agent-messenger の repo の変更と release が要る**。
- bantou だけでできる事: M1 のすべて（stand-in の常設・`codex queue`・pty 送信）。
- agent-messenger の側に要る事: M1 では**不要**。M2 を選ぶ時だけ（着信の転送の口）。M1 でも、`stand-in` が受け取った message に **既読・取りこぼしの扱い**（codex に入れた事を broker に返す）が要るなら、agent-messenger の側の確認の口が要る【未確認】。
- M1 の欠点: 起動中の peer が center の子 process になる（今はスリープの時だけ。常設は「peer が center の再起動で消える」影響が出る）。center が落ちている間の着信は取れない（今も claude の messenger は session の子なので、session だけ生きていれば取れる点が違う）。推奨の理由: agent-messenger の変更を待たず段 5 に入れる。

## 6. system 指示の再開時の扱い（codex）

【事実】`-c developer_instructions="…"` は会話を作った時の内容で固定。再開しても変えられない。AGENTS.md は変えた差分が届く。
- 決定（仕様から決まる）: **AGENTS.md は使わない**。理由: ファイルを置く場所は利用者の作業 dir（git の repo であり得る）で、利用者の repo を汚し、`docs/design/master-cap-session.md` の「設定ファイルの書き換えはしない」と、設定 dir の hook・設定を有効にする副作用（信頼の確認の扱い）に反する。
- 新しい会話（新規・wake・リセッション）: 毎回 `-c developer_instructions` に最新の文面を渡す（claude の `--append-system-prompt` と同じ手順）。
- 再開（`resume <id>`）で、文面が会話を作った時と違う時（instructions の設定変更・system 指示の版の更新・MCP の追加）:
  - 部品は、会話を作った時の文面の **hash** を `agentOptions.instructionsHash` に保存し、再開の時に比べる。
  - **決定**: codex の system 指示は会話を作った時の物で固定する。再開で違っても何も足さない（変更は次の新しい会話から反映）。画面は `capabilities.instructions` が frozen の session に「常設の指示の変更は次の新しい会話から反映」と出す。
- 文面が変わらない時は何も足さない（再開の起動の指示も付けない）。

## 7. 移し方の段階

各段は 1 つの PR 相当で、**戻せる**（直前の段の commit へ戻して動く）。段 1〜3 は claude の session の動きを変えない（回帰の守りは今の test）。

| 段 | 内容 | 動く物・戻し方 | 確認方法（回帰の守り） |
|---|---|---|---|
| 1 | 口の型（2.2）・event・reducer（2.9）を足す。claude の hook → event の変換（`agents/claude/hook-events.ts`）を作り、`daemon.ts:334-346` の 6 配り先を event の購読にする（`onHook` は `claude.ingest` を呼ぶだけ） | claude の session は今と同じ。新しい file の追加と配線の差し替えだけ | `session-activity` の test（`activityFromHook` の表を hook→event の表にそのまま写す）、`resession`・`session-sleep`・`startup-input-wiring`・`approval-notify`・`memory-events` の既存の test が**無改変で通る**。reducer と旧 tracker を並走させ、同じ入力で同じ `activity`・`background` になる事を比べる test（hook の列を食わせる）を足す |
| 2 | D1〜D11 を `agents/claude` へ移す（起動の組み立て・env・画面の読み・login・孤児・MCP の変換・文面の置換語）。`launch` は部品を呼ぶ | claude だけ。移した関数の**出力の完全一致**（argv・env・`--mcp-config`・system 指示の文字列）を test で固定してから移す | `wrapper` の argv の test、`mergeChildEnv`、`startup-prompt`・`startup-prompt-supervisor` の test、`system-instructions` の文面の snapshot（置換後が今の文字列と一致）、`mcp-session` の test。`remote-control` の既存の test（`spawnImpl` 注入）が通る |
| 3 | 保存と API: `agent`・`conversationId`・`capabilities` の追加（4 節）。desktop は `capabilities` を読んで出し分けるが、claude しか出ないので見た目は変わらない | claude のみ。保存は項目が無ければ claude。古い版へ戻しても読める（4.1 の確認） | graphql の schema test・`session-fields-util.test.ts`（新旧の形の応答）、保存の読み書きの test（項目無しの保存 → claude）。desktop の e2e（`packages/desktop/e2e`）が通る |
| 4 | codex の部品（起動・画面・記録の読み・送信・使用量）。registry に登録しない間は画面に出ない（設定の旗は作らない）。pty の形、`--no-daemon`・`check_for_update_on_startup=false`・`-C`・信頼の確認の扱いを入れる | registry に入れるまで何も変わらない。戻すのは registry から外す | 部品の単体の test（OSC 7501 の列・rollout の jsonl の fixture → event。実測した file を fixture にして、壊れた行・途中の行・file が無い時を含む）。実機の確認は 9 節の手順（codex を入れた環境で、起動 → turn → idle → resume → 使用量） |
| 5 | codex の MCP・system 指示・messenger（M1）・承認の知らせ・スリープ/復帰/リセッション・app 再起動後の確認。`shell_environment_policy` の secret の除外を実測して入れる | registry に入れて内部で試す。claude には影響しない | 段 1 の event の test に codex の列を足す（同じ reducer）。リセッション・スリープ・起床・app 再起動の 4 つの流れを、codex の部品を差した統合 test（偽の pty）で回す |
| 6 | 作成の画面で agent を選べる（codex は registry に入れば出る。設定の旗は作らない）。無い機能の無効表示・理由 | claude の session は変わらない。戻すのは registry から外す | desktop の e2e に「agent の選択」「無効の表示」を足す |

段の順の理由: 1〜3 で「本体が agent を知らない」状態を claude だけで先に証明し、4 以降は部品を足すだけにする。

## 8. 決定（旧: 利用者が決める事 U1〜U4）

U1〜U4 は決まった。決定として以下を実装の前提にする。

- **画面への出し方（旧 U1）**: codex は registry に入れば作成の画面に出る。`agents.codex.enabled` のような設定の旗は作らない。
- **再開で指示が変わった時（旧 U2）**: codex の system 指示（`developer_instructions`）は、会話を作った時の物で固定する。再開で変わっていても何も足さない（hash の保存・差分の指示の再送は行わない）。画面は `capabilities.instructions` が `frozen-at-conversation-start` の session に「常設の指示の変更は次の新しい会話から反映」と出す。
- **裏の作業の数（旧 U3）**: 裏の作業は記録から数える（`background` event）。数が分からない（null）時の扱いは、眠らせない側ではなく、記録から数えた値を使う。
- **bantou の道具の承認（旧 U4）**: bantou の MCP の server にだけ `default_tools_approval_mode="approve"` を渡す（2.6）。
- **許可待ち・状態不明の送信**: 端末に送らない（2.7）。知らせは `codex queue` で入れ、記録で確かめる。
- **会話の id**: 端末の題名（`tui.terminal_title` に `thread-id`）で結ぶ。`conversation` event で center が知る（`conversationId: "agent-assigned"`）。
- **止め方**: pty を閉じて止める（`StopStrategy: close-pty`。wrapper の `{"t":"stop","how":"close"}`）。signal は猶予の後。
- **保存**: claude 以外の session は別の file に保存する（既存の claude の保存は書き換えない。4.1 の version の上げ方より優先）。

（login の選択は `add-agent-logins`、remote の worker の agent は対象外。）

## 9. 実機の確認の手順（段 4・5）

【未確認】を潰す順:
1. OSC 7501 が `output`（生の bytes）に届くか。`strip.rs:2` は OSC を除くのは text 側で、output は生。center の読み取りが生を見ているか。
2. rollout の `session_meta` の id と、起こした session を結ぶ方法（cwd + 起動時刻 + 起動の指示の一致）。同じ dir に 2 つの session が居る時の取り違え。
3. `token_count` の使用量の欄（どれが「窓の中の使用量」か）と、窓の大きさ。
4. `codex queue` が working の TUI にどう入るか。
5. `shell_environment_policy` の secret の除外と、MCP の子への env の渡り方。
6. 道具の名前の見え方・bantou の道具の承認の外し方。
7. `--no-daemon` を付けた時の孤児（TUI を止めた後の process）。`matchOrphan` の条件。
8. 同じ file を resume が追記する時の、`prompt-delivered` の照合（前の会話の同じ文との区別。起動前の file の大きさを覚える今の方式が使える）。

## 10. 自信が無い所

- 外部記憶が利用者の入力の本文を hook の `prompt` から取っている（`memory-events.ts:130`）ので、event に `text` が要る。`turn-started.text` として 2.3 に入れた。claude の起動の指示（`origin: "startup-prompt"`）の本文を記憶へ送るかは今の挙動を段 1 で確かめて合わせる。
- 中断した turn で claude が `Stop` を出すか。
- GraphQL の `SessionBackground` を null 許可にする所は「項目の追加だけ」に収まらない（4.3 の対策で収めた）。
- 古い center が新しい保存の未知の項目をどう扱うか（4.1）。
- messenger の claude 側の着信の経路（agent-messenger の repo の中。bantou の repo からは見えていない）。
- codex の rollout・OSC は安定の口ではない。読み取りが壊れた時は「不明」に落ちるだけで済むように、すべて部品の中に閉じた（本体は event の欠落を前提にする）。

## 実装との対応（add-agent-adapters task 2.2 の仕上げ時点）

設計の文より、実装を正とする。差の在る所だけ。

- **本体が呼ぶ口**（`remote-control.ts`）: `buildLaunch`（wrapper 経由。async）・`buildProjectLaunch`（従来の `claude remote-control`。pty なし。`display` は command を含まない引数列）・`createSignals`（`screen` の読み手 + `source` + `promptDeliveredNow`）・`createProjectScreen`（従来の形の stdout の読み手）・`canPassPrompt`・`resumeFailed`・`reapOrphans`・`defaultHome`。`sendText`・`enqueueNotice` は、今の本体はまだ通らない（貼り付けは `resession.ts` の `pasteInput` と `approval-notify.ts` が `core.input` で直に書く。claude の `sendText` は同じ列と間隔 400ms を返す）。
- **起動の組み立ては async**: 組み立ての間も「起動している」（`pendingGen`）と見なす。stop・shutdown・後から来た起動があれば spawn しない（後から来た起動の token は消さない）。組み立てで投げたら error にして token を消す。起動の指示（`start` の prompt）は組み立ての前から持ち、stop されたら `failed` を知らせる。
- **`LaunchPlan.display`**: pty 経由は command から始める（wrapper の引数が前に付く）。`pty: false` は args と同じ並び。
- **語**: `AgentWording` の型は `agents/wording.ts`、claude の語は `agents/claude/wording.ts`、codex の語は `agents/codex/wording.ts`、選ぶのは `agents/registry.ts` の `wordingFor`（部品を足す所）。
- **agents/ の外から部品への道**: claude の部品の file を agents/ の外から直に import しない。`agents/registry.ts` が再 export する（`resolveClaude`・`eventsFromHook`・`createClaudeUsageSource`・MCP の書式など）。部品を選ばない時の既定は `DEFAULT_AGENT`・`defaultCapabilities()`・`DEFAULT_WORDING`（`agents/wording.ts`）・`defaultClaudeExecutable`。`login.ts` の `createLoginFlow`・`LOGIN_CODE` だけは、型の依存（`agents/claude/login.ts` が `login.ts` の型を読む）があるので `login.ts` が再 export する。
- **0.1.81 と同じである事の確認**（test として残す）: 眠り・起動・引継ぎ（`lifecycle-parity.test.ts`）、使用量の通知、外部記憶へ書く event（id・本文・順番）と承認の知らせ（`memory-approval-parity.test.ts`、期待値は 0.1.81 に同じ台本を流して取った `fixtures/memory-approval-parity.json`）。外部記憶は 0.1.81 と違いが 2 つあり直した: 空の `prompt_id` は無いのと同じ（id の部分は `-`）、subagent の中の `UserPromptSubmit` も書く（`awaiting-cleared.user`）。
- **古い世代の出力**: 起こし直しの前の process の出力は、今は新しい起動の状態へ混ぜない（`remote-control.ts` の `onAgentEvents` の頭で `e.gen !== gen` なら捨てる）。0.1.81 は接続・URL・認証を混ぜていた。端末の中身（`core.push`）とログは今も世代を問わない。0.1.81 のこの動きに頼る所は無い（`remote-control.test.ts` の「古い世代の child の出力は…」）。
