# BantouAgent 外部I/F 定義 v1（設計）

Issue [#103](https://github.com/unagents/bantou/issues/103)（親 #81）。基点は develop の `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。本文の `file:行` はこの基点での位置。

## 1. 位置づけと範囲
- BantouAgent（仮称）は、Bantou の利用側（Center の会話・一時チャット・GraphQL、Server の Worker、ログイン管理）がエージェントを操作する時の**唯一の窓口**。利用側はこの文書の操作・イベント・状態・エラーだけを見る。
- この文書が決めるのは外から見える形（操作名、引数、戻り値、イベント、状態、エラー、識別子、責務の境界）。TypeScript の宣言は形を示す例で、クラス・factory・プロセス構成・plugin の読み込みなどの内部実装方式は決めない。
- 対象外: 実行基盤の内部設計、別プロジェクトの調査・仕様照合、実装、リリース。既存の `runtime/contract.ts`（`AgentPlugin`・`AgentHandle`）は実行基盤の側の契約で、この文書はそれを置き換えない。
- 条件: 既存のユーザー向け機能と挙動を保つ（8章の受入条件）。

## 2. 設計方針
1. **目的を写す。仕組みを写さない。** spawn・stdin/stdout・PID・終了コード・CLI の引数は I/F に出さない。現行の利用箇所が PID や生の行で果たしている目的（残った実行の後始末、資源の解放待ち、診断の記録）を操作として定義する。
2. **エージェントを名前で分岐しない。** 利用側の共通コードは `agentId` を不透明な値として渡すだけ。違いは `capabilities`（能力）と `availability`（使えるか）で受ける。エージェント固有の設定は `agentOptions`（Bantou の設定から来る不透明な値）で通し、共通コードは中を読まない。
3. **予期できる失敗は値で返す。** 操作は `{ ok: false, code, message }` を返し、投げない。呼び方の誤り（`invalid_request`）も値で返す。`start` は必ず `AgentRun` を返し、要求の誤りは `ready` の ok:false と `run_end`（`failed`）で出る。現行の `ControlResult`・`SupervisorStartResult`（`conversation-supervisor.ts`）と同じ考え方。
4. **対話と Worker を同じ実行（run）で扱う。** 違いは `mode` と、発言を後から送れるかだけ。
5. **Bantou が持つ物は Bantou に残す。** session の名前・画面・会話の履歴の保存（hub）・問いの回答者の記録・設定・入力の lock は Bantou の責務（7章）。

## 3. 識別子
| 名前 | 決める側 | 意味 | 現行 |
|---|---|---|---|
| `agentId` | Bantou | 使うエージェント。不透明 | manifest の id、名前つき agent の id |
| `runId` | BantouAgent | `start` 1 回の実行。`run_end` まで | 無い（handle そのもの） |
| `runToken` | BantouAgent | 実行の後始末用の札。保存でき、host の再起動をまたぐ | PID と開始時刻（`temp-chats.ts:328-329`、`running.ts:92`） |
| `conversationRef` | エージェント（指定を受けられる時は呼ぶ側） | 続きから始める為の、エージェント側の会話の参照。不透明 | `resumeRef`・`newSessionId`・`provider_session`・`providerSessionId` |
| `turnId` | BantouAgent | 発言 1 つから `turn_end` まで。run の中で一意 | plugin の中だけ（Codex の turn id） |
| `messageId` | BantouAgent | 確定前後で同じ、発言 1 つの id | `PartialGql.messageId` |
| `toolUseId` | エージェント | Tool Call と結果の対。`parentToolUseId` で入れ子 | 同じ |
| `askId` | BantouAgent | 問い 1 つ。一意。Bantou はそのまま使う | `ApprovalRequest.askId` |

Bantou の session 名は BantouAgent に渡さない（Bantou が `runId`・`conversationRef` と結び付けて持つ）。

## 4. I/F 定義

### 4.1 入口
```ts
interface BantouAgents {
  /** 使えるか。process を起こしてよいが、会話は始めない。結果の寿命（覚え）は呼ぶ側が持つ。 */
  availability(agentId: string, opts?: { profile?: string; env?: Record<string, string> }): Promise<AgentAvailability>;
  /** 選べるモデル。取れない時は ok:false。利用側は、取得済みの有効な一覧が在ればそこから選ばせ、無ければ選べなくして理由（code と message）を出す。自由入力へは落とさない（既定モデルは必須で、定義済みのモデルから選ぶ。#107）。一覧を持たないエージェントは unsupported_operation、取りに行って失敗した時は provider_error か timed_out、agentId が無ければ unknown_agent。 */
  models(agentId: string, opts?: { profile?: string }): Promise<Result<AgentModelList>>;
  /** 実行を始める。すぐ返る。起動の成否は run.ready で分かる。 */
  start(request: AgentStartRequest, signal?: AbortSignal): AgentRun;
  /** runToken の実行を止める（host の起動時・一時チャットの後始末）。runToken は全体で一意で、agentId は要らない。無ければ ok（wasRunning:false）。この host で生きている run なら close() と同じ。 */
  terminate(runToken: string): Promise<Result<{ wasRunning: boolean }>>;
  /** 過去の会話を共通の event の列で読む（履歴の取り込み）。 */
  history(agentId: string, query: { conversationRef: string; cwd: string; profile?: string; maxBytes?: number }): Promise<Result<AgentHistory>>;
  readonly auth: BantouAgentAuth;
}

type Result<T> = { ok: true; value: T } | { ok: false; code: AgentErrorCode; message: string };

type AgentAvailability =
  /** capabilities は起動の前に分かる見込み。実行ごとの確定値は run.capabilities。 */
  | { available: true; version?: string; modes: readonly AgentMode[]; capabilities: AgentCapabilities }
  | { available: false; code: AgentErrorCode; message: string };

type AgentModelList = { models: { id: string; label: string; recommended?: boolean }[]; defaultId: string | null };
type AgentMode = "interactive" | "worker";

/** 履歴は実行の外なので runId を持たない。turnId・messageId は読むたびに振り直してよい。 */
type AgentHistory = { items: AgentHistoryItem[]; /** maxBytes を超え、古い側を捨てた（新しい側を残す。現行 history-import.ts:87-91 は末尾から読む） */ truncated: boolean };
type AgentHistoryItem = { at: number; turnId: string } & (
  | { kind: "user_message"; messageId: string; text: string }
  | { kind: "message"; messageId: string; text: string; thinking?: boolean; parentToolUseId?: string }
  | { kind: "tool_call"; toolUseId: string; toolName: string; input: unknown; parentToolUseId?: string }
  | { kind: "tool_result"; toolUseId: string; outcome: "ok" | "error" | "interrupted"; content: ToolResultPart[] }
);
```
- `history` に出るのは上の 4 種だけで、古い順に並ぶ（問い・使用量・状態・逐次出力は出ない）。添付の id は付かない（履歴の文と保存済みの添付の結び付けは Bantou。現行 `history-import.ts` の `AttachmentMatcher`）。
- `capabilities.history` が false のエージェントは `unsupported_operation`、会話が無ければ `session_missing`。

### 4.2 開始の要求
```ts
type AgentStartRequest = {
  agentId: string;
  mode: AgentMode;
  cwd: string;
  /** 認証・設定の置き場の参照。値そのもの（token など）は渡さない。 */
  profile: string;
  /** null = エージェントの既定 */
  model: string | null;
  /** 呼ぶ側が filter 済みの env。BantouAgent は足し引きしない。 */
  env: Record<string, string>;
  /** 追加の指示（system の指示の後ろ） */
  instructions?: string;
  mcpServers?: McpServer[];
  additionalDirs?: string[];
  /** mode はエージェントごとの語彙の不透明な値。共通コードは値で分岐しない。 */
  permission: { mode: string; allowedTools?: string[]; disallowedTools?: string[]; sandbox?: boolean };
  /** 続きから始める。無い会話なら ready が session_missing で失敗する。 */
  resume?: string;
  /** 新しく始める時に会話の参照を呼ぶ側が決める（capabilities.assignConversationRef が true の時だけ。availability で先に分かる。false のエージェントに渡せば ready が unsupported_operation で失敗する）。true でも省いてよく、その時は BantouAgent の側が決めて conversation の event で知らせる。 */
  newConversationRef?: string;
  /** worker だけ必須。interactive は渡さない（渡せば invalid_request）。 */
  input?: AgentInput;
  /** worker の構造化結果の JSON schema */
  outputSchema?: Record<string, unknown>;
  /** 実行全体の上限。超えたら run_end が timed_out。 */
  timeoutMs?: number;
  /** close で穏やかに止めるのを待つ上限 */
  closeGraceMs?: number;
  /** エージェント固有の設定。利用者が Bantou の設定に書いた値をそのまま通す。key と値の意味は共通 I/F の約束に入らず、共通コードは key を名指ししない・値を作らない・読まない。実行 file の path は入れない。 */
  agentOptions?: Record<string, unknown>;
};

type McpServer =
  | { name: string; type: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { name: string; type: "http" | "sse"; url: string; headers?: Record<string, string> };

type AgentInput = { text: string; attachments?: { id: string; path: string; image: boolean }[] };
```
- `interactive` は発言を持たずに始め、`send` で送る。`worker` は `input` 1 つで始め、`send` は `unsupported_operation`。
- 画像を受けられないエージェント（`capabilities.images` が false）では、添付の path を相手に渡す文に足すのは BantouAgent の側（現行の plugin と同じ）。利用側は分岐しない。`user_message` の event の `text` は呼ぶ側が渡した文のままで、足した path は入らない（添付は `attachmentIds`）。
- MCP の定義をエージェントごとの形式（JSON・TOML）に直すのは BantouAgent の側。
- `agentOptions` と `permission.mode` を CLI の引数や設定 file に直すのも BantouAgent の側。利用側の共通コードは引数を組まない。
- `signal` の abort は `close()` と同じ意味（5.2）。`ready` が決まる前に `close`・abort された時、`ready` は `ok:false` の `not_running` で決まり、`run_end` の `outcome` は `closed`。`ready` は `released` を待たない。

### 4.3 実行（run）
```ts
interface AgentRun {
  readonly runId: string;
  readonly runToken: string;
  /** 起動の結末。ok の後は capabilities が確定している。 */
  readonly ready: Promise<Result<{ capabilities: AgentCapabilities }>>;
  readonly state: AgentRunState;
  readonly capabilities: AgentCapabilities | null;
  readonly conversationRef: string | null;
  /** 出来事の列。読み手は 1 つ。必ず run_end で終わり、その後は何も出ない。 */
  readonly events: AsyncIterable<AgentEvent>;
  /** 実行の結果。run_end と同じ値。 */
  readonly result: Promise<AgentRunResult>;
  /** 実行に使った資源（子の process など）が全部片付いた時。run_end より後になり得る。 */
  readonly released: Promise<void>;

  send(input: AgentInput): Promise<SendReceipt>;
  interrupt(): Promise<Result<void>>;
  setModel(model: string | null): Promise<Result<{ effective: "now" | "next_turn" }>>;
  setPermissionMode(mode: string): Promise<Result<{ effective: "now" | "next_turn" }>>;
  pendingAsks(): AgentAsk[];
  answerAsk(askId: string, answer: AskAnswer): Result<void>;
  usage(): AgentUsage | null;
  /** 止める。何度呼んでもよい。restarting = 続きから起こし直す為（途切れた Tool Call の結果の文が変わる）。 */
  close(how?: { restarting?: boolean }): Promise<void>;
}

type AgentCapabilities = {
  interrupt: boolean;
  setModel: "now" | "next_turn" | false;
  setPermissionMode: "now" | "next_turn" | false;
  /** busy 中の send が今の turn に入るか（false = 後ろに積む） */
  steer: boolean;
  images: boolean;
  usage: boolean;
  resume: boolean;
  assignConversationRef: boolean;
  history: boolean;
};

type SendReceipt =
  | { accepted: true; turnId: string; queued: boolean; started: Promise<Result<void>> }
  | { accepted: false; code: AgentErrorCode; message: string; interrupted?: true };

type AgentRunResult = {
  outcome: "completed" | "closed" | "failed" | "timed_out";
  error?: { code: AgentErrorCode; message: string };
  conversationRef: string | null;
  /** worker: 最後の文と、outputSchema に合う値 */
  finalText?: string;
  structuredOutput?: unknown;
  usage?: AgentUsage;
};

type AgentUsage = { usedTokens: number; windowTokens: number | null; updatedAt: string };
```

### 4.4 イベント
全部に `runId` と `at`（ms）が付く。turn の中の物には `turnId` が付く。`task`（背景の作業）は turn をまたいで続くので `turnId` を持たない。
```ts
type AgentEvent = { runId: string; at: number } & (
  | { kind: "state"; state: AgentRunState; /** self = 発言が無いのにエージェントが自分で始めた */ cause?: "input" | "self" }
  | { kind: "conversation"; conversationRef: string; previous: string | null }
  | { kind: "turn_start"; turnId: string; cause: "input" | "self" }
  | { kind: "user_message"; turnId: string; messageId: string; text: string; attachmentIds?: string[] }
  | { kind: "message_delta"; turnId: string; messageId: string; index: number; textDelta: string; thinking?: boolean; parentToolUseId?: string }
  | { kind: "message"; turnId: string; messageId: string; text: string; thinking?: boolean; parentToolUseId?: string }
  | { kind: "tool_call"; turnId: string; toolUseId: string; toolName: string; input: unknown; parentToolUseId?: string }
  | { kind: "tool_result"; turnId: string; toolUseId: string; outcome: "ok" | "error" | "interrupted"; content: ToolResultPart[] }
  | { kind: "task"; taskId: string; status: "running" | "completed" | "failed" | "stopped"; summary?: string }
  | { kind: "ask"; ask: AgentAsk }
  | { kind: "ask_resolved"; askId: string; resolution: "answered" | "withdrawn" | "run_ended" }
  | { kind: "usage"; usage: AgentUsage }
  | { kind: "notice"; level: "info" | "warn" | "error"; code: string; message: string }
  | { kind: "restarted"; attempt: number }
  | { kind: "log"; line: string }
  | { kind: "turn_end"; turnId: string; outcome: "completed" | "interrupted" | "failed"; error?: { code: AgentErrorCode; message: string } }
  | { kind: "run_end"; result: AgentRunResult }
);

type ToolResultPart = { type: "text"; text: string } | { type: "image"; path: string } | { type: "json"; value: unknown };
```
順序の約束:
- `message_delta` は同じ `messageId` の `message`（確定）より前。確定の後に同じ id の delta は出ない。
- `tool_call` はその `tool_result` より前。1 つの Tool Call の結果は `tool_result` 1 つで、複数の結果は `content` の配列に並ぶ。入れ子（サブエージェントの道具）は `parentToolUseId` で辿る。
- turn が終わる時（`turn_end`）は、その turn の結果の来ていない `tool_call` を `outcome: "interrupted"` の `tool_result` で閉じてから出す。続いている `task` は通常の `turn_end` では閉じず、次の turn へ残してよい（`task` は turn をまたぐ）。実行が終わる時（`run_end`）と、起こし直す時（次の項）だけ、終わっていない `task` を終わりの `task`（`stopped`）で必ず閉じる（#107）。
- 予期しない終了から起こし直す時（`restarted`）も同じに閉じる。順は、結果の無い `tool_call` の `tool_result`（`interrupted`）、終わっていない `task` の終わり（`stopped`）、残った問いの `ask_resolved`（`withdrawn`）、途中の turn の `turn_end`（`failed`・`crashed`）、`state`（`starting`）、`restarted`。この時 `run_end` は出ない。
- `ask` はその問いの元になった説明・`tool_call` より後に出る（現行の `ask_order` の目的）。
- `send` が原因の event は、`send` が `accepted` を返した後に出る。
- `notice` の `code` は記録・診断の為の文字列で、語彙は約束しない。利用側の共通コードは値で分岐せず、`level` と `message` を出すだけ（8章 1）。
- `log` は BantouAgent が出す診断の行。形式は約束しない（エージェントの出力の形式を I/F にしない）。資格情報・env の値・MCP の `env`／`headers` の値は落としてから出す。利用側は保存・表示だけで、中を解釈する code を持たない（8章 1）。

### 4.5 問い（承認・質問・計画）
```ts
type AgentAsk = {
  askId: string;
  kind: "permission" | "question" | "plan";
  turnId?: string;
  toolName: string;
  input: unknown;
  description?: string;
  /** question: 問いの文と選択肢。allowFreeText = 自由記述を受ける */
  questions?: { question: string; options: { label: string; description?: string }[]; multiSelect: boolean; allowFreeText: boolean }[];
  /** 「今後も許可」を選べるか */
  canRemember: boolean;
};

type AskAnswer =
  | { decision: "allow"; remember?: boolean; updatedInput?: Record<string, unknown>; message?: string }
  | { decision: "deny"; message?: string }
  /** question だけ。問いの文 → 選んだ label（複数可）または自由記述 */
  | { decision: "answer"; answers: Record<string, string | string[]> };
```
- `answerAsk` は答えを受け付けたかだけを同期で返す。失敗は `unknown_ask`（無い・既に片付いた）と `invalid_request`（形が違う）で、どちらも値。最初の 1 回だけ効く。受け付けた答えを相手へ渡せなかった時は、実行の失敗（`turn_end`・`run_end` の `error`）として出る。
- `worker` の実行では問いを出さず、BantouAgent が全部 deny する（現行 `agents.ts:57`）。`ask` も出ない。
- 実行が終わった時、残った問いは `ask_resolved` の `run_ended` で閉じる（現行の `ASK_RUN_ENDED`）。エージェントが取り下げた時は `withdrawn`。
- 誰が答えたか、複数の画面のうち先着を採る事、答えの履歴は Bantou（ask-broker）の責務。

### 4.6 認証
```ts
interface BantouAgentAuth {
  status(agentId: string, profile: string): Promise<Result<{ loggedIn: boolean; account?: string }>>;
  /** ログインを始める。ブラウザで開く URL や、貼り付ける code の要否を返す。 */
  beginLogin(agentId: string, profile: string): Promise<Result<AuthAttempt>>;
  submitCode(attemptId: string, code: string): Promise<Result<AuthAttempt>>;
  cancelLogin(attemptId: string): Promise<Result<AuthAttempt>>;
  attempt(attemptId: string): AuthAttempt | null;
  /** 資格情報（token・key）を置き場へ入れる。値は結果・log・message に出さない。 */
  submitCredential(agentId: string, profile: string, credential: string): Promise<Result<void>>;
  logout(agentId: string, profile: string): Promise<Result<void>>;
}
type AuthAttempt = {
  attemptId: string;
  state: "in_progress" | "needs_code" | "succeeded" | "failed" | "cancelled" | "timed_out";
  url?: string;
  /** 利用者が browser に入れる、ログイン用の表示 code（現行 AgentLoginAttemptView.deviceCode）。画面に要る時だけ返す。 */
  deviceCode?: string;
  /** 試みの期限（epoch ms。現行 AgentLoginAttemptView.expiresAt）。 */
  expiresAt?: number;
  message?: string;
};
```
`capabilities` とは別に、ログインを扱えないエージェントは全操作が `unsupported_operation`（現行 `AgentDescriptor.login` が null）。`ok:false` になるのは、未対応（`unsupported_operation`）、`agentId` が無い（`unknown_agent`）、`attemptId` が無い・要求の形が違う（`invalid_request`）、置き場に書けない（`permission_denied`）、BantouAgent の中の失敗（`internal_error`）だけ。ログインの試みそのものの失敗・時間切れ・取り消しは `ok:true` と `AuthAttempt.state`（`failed`・`timed_out`・`cancelled`）で返す。試みの数の上限・同時 1 本・結果の覚えは Bantou（`AgentLoginManager`）の責務。`deviceCode` は、利用者が browser に code を入れるのを待つ間だけ返す（ログインの子が終わって結果を確かめている間は返さない。利用側はこれで待ちと確かめを見分ける）。`deviceCode` と `expiresAt` は画面へ返す為だけの値で、`log`・`notice`・保存する記録・会話の出力には出さない。現行のログインの状態（`starting`・`waiting-code`・`waiting-device`・`verifying` など）との対応は [bantou-agent-class-design.md](./bantou-agent-class-design.md) の 5.3（#107）。

## 5. 状態・操作・エラーの意味

### 5.1 状態
`AgentRunState = "starting" | "idle" | "busy" | "closed" | "failed"`

| から | へ | きっかけ | 現行（`SupervisorState`） |
|---|---|---|---|
| （開始） | starting | `start` | starting |
| starting | idle | 起動が済んだ（`ready` が ok。対話） | ready |
| starting | busy | worker の最初の turn | busy |
| starting | failed | 起動の失敗（`ready` が ok:false） | failed |
| idle | busy | `send` が渡った／エージェントが自分で始めた（`cause: "self"`） | busy |
| busy | idle | `turn_end`（対話で、積んだ発言が無い） | ready |
| idle・busy | starting | 予期しない終了からの自動の起こし直し（`restarted` を出す。回数の上限は BantouAgent） | starting（`restarts` が増える） |
| starting・idle・busy | closed | `close`・`signal` の abort・`terminate`、worker の完了 | stopped |
| idle・busy | failed | 起こし直せない終了、上限切れ | failed |

`closed`・`failed` は終端で、`run_end` を 1 回出す。終端からは動かない（終端の後の `close` は何もしない）。worker の完了は、最後の `turn_end` の後に busy から直に `closed` へ移る（idle を経ない）。worker の完了も止めたのも状態は `closed` で、見分けは `run_end` の `outcome`（`completed`／`closed`）。時間切れは状態が `failed`、`outcome` が `timed_out`。状態が変わるたびに `state` の event が出る（現行 `onStateChange`）。

### 5.2 操作の意味
| 操作 | 呼べる状態 | 結果 | 外れた時 |
|---|---|---|---|
| `send` | interactive の starting・idle・busy。starting の間は `ready` だけを待ってから渡す（`events` の読みは待たない） | `accepted` = 相手に渡せた（始まりは待たない）。`started` = turn が始まった／始まらなかった。`queued` = 今の turn の後ろに積んだ | 全部 `accepted:false`。終端（closed・failed）と、待つ間に `ready` が失敗した・`close` された時 = `not_running`（理由は `ready`・`run_end` に在る）。worker の実行 = `unsupported_operation`。渡す前に `interrupt` が来た = `send_interrupted` と `interrupted: true`。動いているのに相手が受け取らない = `timed_out`・`provider_error` |
| `interrupt` | busy | 今の turn を止める。止まった事は `turn_end` の `interrupted` で分かる | idle と、turn の無い starting = `no_active_turn`（starting で `ready` を待っている `send` は `send_interrupted` で返る）。終端 = `not_running`。発言を渡した後で turn が始まる前 = `turn_starting`（止める指示は届いていない）。未対応 = `unsupported_operation` |
| `setModel`・`setPermissionMode` | starting・idle・busy。starting の間は `send` と同じに `ready` だけを待ってから行う | `effective` で効く時を返す | 未対応 = `unsupported_operation`（利用側は `resume` 付きの起こし直しに落とす）。終端と、待つ間に `ready` が失敗した・`close` された時 = `not_running` |
| `answerAsk` | 問いが残っている間 | 最初の 1 回が効く（受け付けたかを同期で返す） | `unknown_ask`・`invalid_request` |
| `close` | どれでも | `closeGraceMs` だけ穏やかに待ち、過ぎたら強く止める。`run_end` の `outcome` は `closed`。`signal` の abort と、生きている run への `terminate` も同じ（`run_end` は 1 回）。子の片付けまで待つ時は `released` | 終端の後は何もしない |

現行の `SendOutcome`（`ok`・`interrupted`・`refused`・`not_running`）は、`accepted:true` → `ok`、`interrupted:true` → `interrupted`、`code` が `not_running` → `not_running`、それ以外の `accepted:false`（`unsupported_operation`・`timed_out`・`provider_error` など、動いている実行の断り）→ `refused` で導く。`locked`（入力の lock）は Bantou の側で `send` を呼ぶ前に決める。

### 5.3 エラー
```ts
type AgentErrorCode =
  // 実行・使えない理由（現行 RunErrorCode と同じ値）
  | "auth_missing" | "permission_denied" | "unsupported_platform" | "executable_missing" | "session_missing"
  | "timed_out" | "crashed" | "output_invalid" | "provider_error"
  // 呼び方・状態
  | "unknown_agent" | "invalid_request" | "unsupported_mode" | "unsupported_operation"
  | "not_running" | "no_active_turn" | "turn_starting" | "send_interrupted" | "unknown_ask" | "internal_error";
```
| code | 意味 | 利用側の扱い |
|---|---|---|
| `auth_missing` | ログインしていない・資格が切れた | ログインの案内 |
| `permission_denied` | 置き場・実行の権限が無い | 理由を出す |
| `unsupported_platform` | この OS で使えない | 選べなくする |
| `executable_missing` | エージェントを動かす物が入っていない（値は現行のまま。利用側は path を知らず、code の名前をそのまま画面に出さない） | 選べなくする |
| `session_missing` | `resume` の会話が無い | 新しい会話で始め直すか確かめる |
| `timed_out` | `timeoutMs` を超えた、または起動・turn の始まりが BantouAgent の中の上限（引数に出さない。6.1 の `sendTimeoutMs`）を超えた | 結果を時間切れにする |
| `crashed` | 予期せず終わった | 失敗の知らせ |
| `output_invalid` | 出力が読めない・`outputSchema` に合わない | 失敗の知らせ |
| `provider_error` | エージェントの先のサービスの失敗 | message を出す |
| `unknown_agent` | その `agentId` が無い | 選べなくする |
| `invalid_request` | 要求の形・組み合わせが違う（値で返す。2章 3） | 呼ぶ側の誤りとして記録 |
| `unsupported_mode` | その `mode` で動かせない | 選べなくする |
| `unsupported_operation` | この実行・エージェントに無い操作（`capabilities` で先に分かる） | 代わりの道（起こし直し）に落とすか、断る |
| `not_running` | 実行が終端（closed・failed）。この意味だけに使う | 動いていないと伝える |
| `no_active_turn` | 止める turn が無い（idle・starting の `interrupt`） | 何もしない |
| `turn_starting` | 発言は渡ったが turn が始まる前で、止める指示は届いていない | 始まってから呼び直す |
| `send_interrupted` | 発言を渡す前に `interrupt` が来て、渡さなかった | 中断として伝える |
| `unknown_ask` | その問いが無い・既に片付いた | 片付いたと伝える |
| `internal_error` | BantouAgent の中の失敗（現行 `plugin_error`） | 失敗の知らせ |

`schema_version_mismatch`・`invalid_manifest`・`duplicate_agent` は実行基盤の登録の中の事で、利用側には `availability` の `available:false`（`internal_error`）として出る。message に資格情報・env の値・実行 file の path を入れない。

## 6. 現行利用箇所との対応表
この表は path を縮めて書く。`agent-conversation.ts`・`agent-events.ts`・`history-import.ts` は `center/src/conversation/` の下、`supervisor.ts` は `center/src/agents/jai/supervisor.ts`、`resolvers/conversation.ts`・`schema-conversation.ts`・`schema-mutation.ts` は `center/src/graphql/` の下、`sessions.ts` は `center/src/sessions.ts`、`descriptor.ts` は `center/src/agents/descriptor.ts`、`usage-wiring.ts` は `center/src/usage-wiring.ts`、`contract.ts` は `agent-bridge/src/runtime/contract.ts`、`temp/…` は `center/src/temp/` の下、`worker.ts` と `server/.../` は `server/server/utils/bantou/` の下、`runtime/…` は `agent-bridge/src/runtime/` の下。縮めない path は付録A。

| # | 機能 | 現行（基点での位置） | 新I/F |
|---|---|---|---|
| 1 | 使えるかの確かめ | `center/src/agents/registry.ts:73`（`plugin.create().probe`）、`server/.../agents.ts:123`（`inst.probe`）・`:176`（`check`）、`center/src/named-agents.ts:338`（`--version` を spawn） | `availability` |
| 2 | モデルの一覧 | `runtime/model-list.ts:125`（`extendCatalogFromModelList`）、`runtime/catalog.ts:33`（`resolveSelection`）、`center/src/agent-catalogs.ts:17`（`manifest(kind).catalog`）、`server/.../agents.ts:154`（`workerCapabilities`） | `models`、`availability().modes` |
| 3 | 対話の起動 | `conversation/agent-conversation.ts:424`（`inst.start`。`mode: interactive`・`input` 空）、`agents/jai/supervisor.ts:203`（`createJaiSession`）・`:278` | `start`（interactive）＋`ready` |
| 4 | 続きから・新しい会話の id | `agent-conversation.ts:123`（`resumeRef`）、`worker.ts:242`、`supervisor.ts:210` | `resume`・`newConversationRef` |
| 5 | 逐次出力・確定・Tool・task | `agent-conversation.ts:283`（`for await h.events`）・`:188-191`・`:218-275` | `events`（`message_delta`・`message`・`tool_call`・`tool_result`・`task`） |
| 6 | 会話の id の知らせ | `agent-conversation.ts:218`（`provider_session`）、`descriptor.ts` の `onSessionId` | `conversation` の event、`conversationRef` |
| 7 | 状態 | `agent-conversation.ts:255`（`status`）、`onStateChange` | `state` の event、`run.state` |
| 8 | 発言・追加の発言・添付 | `graphql/resolvers/conversation.ts:136-148`（`sendMessage`）、`supervisor.ts:246` | `send`（busy 中は `steer` で割り込み／積む） |
| 9 | 最初の発言 | `descriptor.ts` の `firstMessage`・`onFirstMessage` | `send`（`starting` の間に呼んでもよく、`ready` を待って渡る）と `started` |
| 10 | 中断 | `resolvers/conversation.ts:207` | `interrupt` |
| 11 | 承認・質問・計画 | `agent-conversation.ts:73`（`approvalBridge`）、`resolvers/conversation.ts:82`（`pending`）・`:166`（`answer`） | `ask` の event、`pendingAsks`、`answerAsk` |
| 12 | 許可の mode の変更 | `resolvers/conversation.ts:179`（`supervisor.setPermissionMode`。`:176` は一時チャットの断り）、`schema-conversation.ts:86` | `setPermissionMode` |
| 13 | モデルの変更 | `schema-mutation.ts:53`（`setSessionModel`。`restart`・`interrupt`）、`resolvers/conversation.ts:192`（`supervisor.setModel`）、`supervisor.ts:294` | `setModel`。未対応は `close({restarting})`→`start({resume})` |
| 14 | 停止・起こし直し・眠り・リセッション | `agent-conversation.ts:385`（`handle.close`）、`schema-mutation.ts:40-51`、`sessions.ts:797`（`s.stop`）・`:972-989`（区切りと、引き継げない時の新しい会話での起こし直し） | `close`、`start({resume})`／新しい会話。区切り（divider）は Bantou |
| 15 | 予期しない終了からの復帰 | `supervisor.ts:13`（resume で 1 回）、`onRestart` | `restarted` の event、`state` |
| 16 | 使用量 | `conversation/agent-events.ts:17`（`context`）、`descriptor.ts` の `onJaiUsage`、`usage-wiring.ts:12` | `usage` の event、`run.usage()` |
| 17 | 追加指示・MCP | `worker.ts:233-234`、`RunRequest.instructions`・`mcpServers` | `instructions`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | `server/.../worker.ts:226`（`inst.start`）・`:235`（`outputSchema`）・`:262-263`（`run_end` まで読む）・`:367-373` | `start`（worker）、`result`（`finalText`・`structuredOutput`・`conversationRef`） |
| 19 | Worker の中止・時間切れ | `worker.ts:127-132`（`agentAbort`）・`:244`（`timeoutMs`）・`:269` | `start` の `signal`（abort は `close` と同じ）、`timeoutMs`、`close` |
| 20 | 子の終わりを待つ | `worker.ts:191`（`onExit` で queue の枠を返す） | `run.released` |
| 21 | 診断の記録 | `RunHooks.onRawLine`（worker の log に書く生の行） | `log` の event（BantouAgent が出す診断の行。形式は約束しない） |
| 22 | 残った実行の後始末 | `temp/temp-chats.ts:328-334`（pid・開始時刻・kill）、`ConversationSupervisor.pid`、`server/.../running.ts:92` | `runToken`（保存は Bantou。7章）、`terminate` |
| 23 | 一時チャット | `temp/temp-chats.ts:314`（`sup.start`）、`schema-conversation.ts:88-90` | `start`（interactive。`permission.sandbox`）、`close` |
| 24 | ログイン | `center/src/agent-login.ts:388`（状態）・`:592`（login）・`:715`（logout）を spawn、`schema-mutation.ts:15-21` | `auth.status`・`beginLogin`・`submitCode`・`cancelLogin`・`logout` |
| 25 | 資格情報の投入 | `center/src/agent-credential.ts:136`、`schema-mutation.ts:23` | `auth.submitCredential` |
| 26 | 履歴の取り込み | `conversation/history-import.ts:35`・`:453`・`:475`、`ProviderOptions.codex.onResumed` | `history` |
| 27 | エージェント固有の起動の設定 | `ProviderOptions`（`claude.extraArgs`・`pluginDirs`・`settings`、`codex.writableRoots` など）、`schema-mutation.ts:55` | `agentOptions`（不透明。利用者の設定の値を運ぶだけで、引数への直しは BantouAgent の中）、`additionalDirs` |
| 28 | 画面（UI・Web・Desktop） | Center の GraphQL だけを呼ぶ（`schema-conversation.ts:66-91`） | 変えない（Center の中で #3〜#16 に繋ぐ） |

利用箇所ごとの入力・結果・副作用・失敗・タイミング・既存テストは付録A。

### 6.1 現行に在って I/F に出さない物
| 現行 | 理由 |
|---|---|
| `pid`（`ConversationSupervisor.pid`、`onSpawn`） | 目的は後始末と診断。`runToken`・`terminate`・`log` に置き換える |
| `CliLauncher`・`HostFs`・`AgentDeps` | 実行基盤への注入で、利用側の操作ではない |
| `sendTimeoutMs` | test が短くする為だけの値（`contract.ts` の注記）。実行基盤の設定に残す |
| `ask_order`・`send_wait` | 順序を守る為の内部の印。順序そのものを 4.4 の約束にする |
| `providerOptions` の型付きの中身 | エージェント固有。`agentOptions` で不透明に通す |
| `restarts`（回数） | `restarted` の event の `attempt` で足りる |
| `onRawLine` の生の行そのもの | 出力の形式を I/F にしない。診断の目的は `log` で受ける |
| `SupervisorStartResult` の `running`・`locked`・`gate` | Bantou が `start` を呼ぶ前に決める（二重起動の lock・関門。7章） |

## 7. Bantou の側に残す物（境界）
| Bantou が持つ | BantouAgent が持つ |
|---|---|
| session（名前・置き場・設定・眠り）と `runId`・`conversationRef` の結び付け | 実行 1 つの寿命 |
| 会話の履歴の保存・ページ・購読（`ConversationHub`。`seq`・`epoch`） | 出来事を 1 回ずつ順に出す事 |
| 問いの回答者・先着・履歴（`AskBroker`）、起動前の関門（`preflight`・`requestGate`） | 問いを出し、答えを相手に渡す事 |
| 入力の lock（`inputLocked`）、最初の発言をいつ送るか | 渡せたか・始まったか |
| 添付の保存と id | path を読んで相手に渡す事 |
| 送った発言の記録（sent-log）、区切り（divider: resession・wake） | `conversationRef`・`turnId` を返す事 |
| ログインの試みの上限・覚え、名前つき agent の置き場 | ログインの 1 回の実行 |
| Worker の queue・state の保存・log file | 実行と結果、`released` |
| env の filter、許可の mode の選び方、モデルの選び方 | 受けた値をそのまま使う事 |
| 同じ session の二重起動の断り（session の名前の lock。現行 `process-guard.ts` の `claim`）。`start` の前に決める | 関わらない（session の名前を受け取らない） |
| `runToken` の保存（session・一時チャット・Worker の記録と一緒に）と、host の起動時に `terminate` を呼ぶ事 | `runToken` の実行を残さず止める事 |

## 8. 既存互換の受入条件
実装の Issue は次を満たす事を、既存のテスト（付録A）と E2E で確かめる。
1. 利用側の共通コード（`conversation/`・`graphql/`・`temp/`・`server/server/utils/bantou/worker.ts`）に、エージェント名での分岐、PID、CLI の引数、生の出力の解釈が無い。
2. GraphQL の schema（`schema-conversation.ts`・`schema-mutation.ts` の該当の操作）と、その結果の値（`SendResult.result` の `ok`・`interrupted`・`refused`・`not_running`・`locked`、`AnswerAskResult.result` の `ok`・`already_resolved`・`invalid`・`unknown`）が変わらない。
3. 会話の event の列（hub に入る kind と順序）が、同じ入力に対して今と同じ。逐次出力→確定、Tool Call→結果、問い→答えの順が保たれる。
4. 6章の表の全行が、対応する新 I/F の操作だけで動く。表に無い経路でエージェントを起こす箇所が残らない。
5. 止めた時・落ちた時に、結果の無い Tool Call・task・問いが残らない。`run_end` が必ず 1 回出る。
6. 続きから（resume）・リセッション・眠りからの起こし・一時チャット・Worker の resume が今と同じに動く。
7. host を再起動した後、前の実行が残らない（`runToken` で止められる）。
8. 資格情報・env の値・MCP の `env`／`headers` の値・エージェントの実行 file の path が、結果・event の message・`log` の行に出ない。`user_message` の `text` は呼ぶ側が渡した文のまま。
9. 能力（`capabilities`）の値が、今の `HandleCapabilities` と同じ意味で各エージェントに付く。

## 付録A. 利用箇所の一覧
（基点 `e4cc39e9` での追跡結果。次の節で経路ごとに記す。）

### A.1 追跡の範囲と見方
- 対象の package は基点に在る `agent-bridge`・`center`・`center-app`・`center-client`・`desktop`・`server`・`ui`・`web`・`protocol`・`memory`・`legacy-wrapper-stub`。独立した CLI の package は基点に無い。
- 追った物: `spawn`・`execFile`、stdin への書き込み、stdout の読み、process の状態・終了・pid、契約の `AgentHandle`、会話の `ConversationSupervisor`、端末の道の `RemoteControlSupervisor`、エージェントごとの SDK・プロトコル。
- 位置は `package/…:行`（基点での行）。「新I/F」は 4 章の操作・event の名前。「Bantou」は BantouAgent に入れず Bantou の側に残す物。
- 経路は 5 つ: 会話（A.2）、端末の道（A.3）、Worker（A.4）、確かめ・モデル・認証・使用量・履歴（A.5）、画面（A.6）。A.7 はエージェントを動かさない子 process（対象外の根拠）、A.8 はエージェントに関わるが利用側の操作ではない子 process、A.9 は agent-bridge を import する残りの source。

### A.2 会話（Center。Claude・Codex・一時チャット・JAI）
会話 1 つの外形は `center/src/conversation/conversation-supervisor.ts` の `ConversationSupervisor`。作るのは `center/src/conversation/agent-conversation.ts`（契約の plugin の上）と `center/src/agents/jai/supervisor.ts`。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング | 新I/F |
|---|---|---|---|---|---|---|---|
| `center/src/sessions.ts:761`（`s.start()`） | session の起動・起こし直し・起床 | 会話を始める／続きから始める | cwd・profile・モデル・追加の指示・許可・MCP・続きの会話の id・最初の発言 | `SupervisorStartResult`。state が starting → ready。lock file を取る（`center/src/conversation/process-guard.ts:59` の `claim`） | `running`・`locked`・`spawn`・`initialize`・`state`・`gate`（`code` は `RunErrorCode`） | 起動が済むまで待つ。最初の turn までは `inputLocked` | `start`・`ready`。`running`・`locked`・`gate` は Bantou が `start` の前に決める |
| `center/src/sessions.ts:881`・`:924`・`:627`（`conversationLaunch`） | 同上 | 起動に使う command・args・env・cwd を組む | session の名前 | 起動の spec | `ok:false` と理由 | 起動のたび | `start` の中（利用側に出さない） |
| `center/src/sessions.ts:576`・`:3007`（`s.send`） | center（知らせ・main への送り） | 発言を会話へ入れる | text・送り手 | 受け取ったかの真偽。`user_message` を hub に入れる | 入らない時は false（`:576` は理由の文を返す） | 入力の lock では止めない | `send` |
| `center/src/graphql/resolvers/conversation.ts:148`（`supervisor.send`） | 画面の `sendMessage` | 発言・追加の発言・添付を送る | text・添付 | `ok`・`not_running`（`sendOutcome` が在れば `interrupted`・`refused` も）。busy 中は `steer` で今の turn に入るか列に積む | `:136` 動いていない、入力の lock は `locked` | 返事の上限は `DEFAULT_SEND_TIMEOUT_MS` | `send`（`accepted`・`queued`・`interrupted`）。lock は Bantou |
| `center/src/graphql/resolvers/conversation.ts:207`（`supervisor.interrupt`） | 画面の中断 | 今の turn を止める | 無し | `ControlResult` | `unsupported`・`error`・`timeout`・`exited`・`cancelled`・`not_sent` | turn が始まる前は渡らない（`undelivered`） | `interrupt`・`turn_end` の `interrupted` |
| `center/src/graphql/schema-mutation.ts:53`（`setSessionModel`）、`center/src/graphql/resolvers/conversation.ts:192`（`supervisor.setModel`）、`center/src/agents/jai/supervisor.ts:294` | 画面のモデルの変更 | モデルを変える | モデル・`restart`・`interrupt` | 効く時は `capabilities.setModel`（`now`・`next_turn`）。未対応は続きからの起こし直し | `not_sent`（`set_model`）ほか `ControlResult` | 同上 | `setModel`（`effective`）。起こし直しの判断は Bantou |
| `center/src/graphql/resolvers/conversation.ts:179`（`supervisor.setPermissionMode`。`:176` は一時チャットの断り） | 画面の許可の変更 | 許可の mode を変える | mode | `ControlResult` | 一時チャットは `temp_chat_fixed_…` で断る（Bantou の決まり） | 同上 | `setPermissionMode` |
| `center/src/graphql/resolvers/conversation.ts:82`（`askBroker.pending`）・`:166`（`askBroker.answer`） | 画面の問いの表示・答え | 承認・質問・計画の問いを出し、答えを返す | askId・答え（allow・deny・answer・remember） | 最初の 1 回が効く。誰が答えたかを記録 | 無い問い・片付いた問い | 実行が終わると残りは取り消し（`ASK_RUN_ENDED`） | `ask`・`answerAsk`・`ask_resolved`。先着・記録は Bantou（ask-broker） |
| `center/src/sessions.ts:797`（`s.stop`） | 停止・眠り・再起動・リセッション | 会話を止める | `restarting`（続きから起こし直す為か） | state が stopped。途切れた turn に印 | 投げずに済ませる | 穏やかに待つ上限は `CONVERSATION_CLOSE_GRACE_MS` | `close`・`run_end` |
| `center/src/sessions.ts:3003`（`inputLocked`）・`:3127`（`convSup.state`。`:3126` で会話の supervisor を取る） | 画面・GraphQL | 状態と入力の可否を出す | 無し | `SupervisorState`・真偽 | 無し | 状態が変わるたび | `state` の event。lock は Bantou |
| `agent-conversation.ts:218`（`provider_session`） | 会話の記録 | 続きに使う会話の id を覚える | 無し | session の記録に保存 | 無し | 起動の後・変わった時 | `conversation` の event・`conversationRef` |
| `center/src/temp/temp-chats.ts:314`（`sup.start`）・`:328`（`sup.pid ?? 0`）・`:334`（`sup.stop`） | 一時チャット（`temp-registry`） | 一時の会話を始め、置き場の記録に載せ、止める | main の起動の spec（役割 sub の token 入り） | registry に pid と kill を渡す | 起動の失敗 | 一時チャットの寿命 | `start`・`close`。pid は出さない（生き死には `state`・`run_end`） |
| `center/src/agents/jai/supervisor.ts:203`（`createJaiSession`）・`:246`（`session.send`）・`:278`（`session.start`） | JAI の会話 | 契約の plugin を通さない別の作り（SDK の session） | `resumeSessionId`・text・添付 | 上と同じ `ConversationSupervisor` の形 | 同上 | 同上 | `start`・`send`（同じ操作に寄せる） |
| `center/src/conversation/process-guard.ts:43`（`ProcessGuardOptions`）・`:59`（`claim`） | 会話の起動 | 同じ session の二重起動と残った process を防ぐ | session の名前・pid | lock の取得・残りの回収 | 取れない時は `locked` | 起動の前 | 二重起動の lock は Bantou（session の名前で持ち、`start` の前に断る。7章）。残った process の回収は、Bantou が保存した `runToken` で `terminate`（pid・argv の照合は利用側に出さない） |

既存テスト: `center/test/agent-conversation.test.ts`・`agent-conversation-control-map.test.ts`・`conversation-supervisor.test.ts`・`conversation-agent-events.test.ts`・`conversation-agent-events-supervisor.test.ts`・`conversation-ask-broker.test.ts`・`conversation-first-message-b12.test.ts`・`conversation-approval-renotice-b18.test.ts`・`conversation-process-guard.test.ts`・`conversation-close-frames.test.ts`・`conversation-parity.test.ts`・`conversation-parity-w137.test.ts`・`conversation-codex-supervisor.test.ts`・`conversation-codex-normalize.test.ts`・`conversation-model-restart-e2.test.ts`・`conversation-resession-b13.test.ts`・`graphql-conversation-c2.test.ts`・`graphql-conversation-c3.test.ts`・`jai-supervisor.test.ts`・`temp-registry.test.ts`・`temp-graphql.test.ts`・`temp-gate.test.ts`、`agent-bridge/test/runtime/guard*.test.ts`・`test/plugins/send-order.test.ts`・`close-contract.test.ts`・`claude/interactive*.test.ts`・`codex/interactive.test.ts`・`jai/session-*.test.ts`。

### A.3 端末の道（Center。`RemoteControlSupervisor`）
`center/src/remote-control.ts:142`（型）・`:360`（作る所）。エージェントごとの差は `center/src/agents/types.ts` の `InteractiveAgentAdapter`（`buildLaunch` は `:244`、`reapOrphans` は `:272`）で、実体は `agents/claude/adapter.ts:61`・`agents/codex/adapter.ts:79`・`agents/jai/adapter.ts:49`。

この節の `remote-control.ts`・`sessions.ts`・`daemon.ts`・`agents/…` は `center/src/` の下の file。

基点では端末（pty）の道でエージェントを起こさない。`launch`（`remote-control.ts:603`）が起動を必ず断り、`remote-control.ts` に `e.child` へ子を入れる箇所が無い（`:483` の `null` のまま）。この節の表は、残っている操作の目的を新I/Fのどこで受けるかを示す為の物で、「基点で到達しない」と書いた行は実装の Issue で消す対象になる。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング | 新I/F |
|---|---|---|---|---|---|---|---|
| `remote-control.ts:615`（`start`）、呼ぶのは `sessions.ts:878`・`:1429`・`:2305` | session の起動・復元・起床 | エージェントを起こす／続きから起こす | `resume`・`prompt`・`conversationId` | 基点では必ず断る。`launch`（`remote-control.ts:603`）が子を起こさず、state を `error`、`lastError` を「端末の道は 0.1.102 で無くなった」にして `RcStatus` を返す | 同左（例外は投げない） | 断る前に孤児の回収（`reap`）は走る | 無し（基点で無くなった経路。エージェントの起動は A.2 の会話の `start` だけ） |
| `remote-control.ts:710`（`conversationLaunch`）の中の `:766`（`adapter.buildLaunch`） | `sessions.ts:627`・`:881`・`:924`（会話の起動。A.2） | command・args・env・止め方・pty の要否を組む | `LaunchInput`（session・cwd・mode・startupPrompt・model・agentConfig・systemInstructions・addDirs） | `LaunchPlan` | 例外 | 起動のたび | `start` の中（実行引数は利用側に出さない） |
| `remote-control.ts:685`・`:1020`（wrapper の stdin へ `encodeStop`）、`:130`〜`:139`・`:1022`（process group へ signal）、呼ぶのは `sessions.ts:1063`・`:2683`・`:2992`・`:3047` | 停止・眠り・リセッション・削除 | エージェントを止める | 止め方（signal・close-pty） | `RcStatus`。基点で到達しない（`e.child` が `null` のままなので、stdin への書き込みも signal も走らず、state の記録だけが変わる）。残っている code の意図は「子と孫を残さない」 | 止められない時は log | code の上では wrapper は閉じて待つ 5 秒 + SIGTERM 3 秒、その後に SIGKILL | `close`（`closeGraceMs`）。会話の停止は A.2 の `handle.close` |
| `daemon.ts:610`・`:659`（`killAllSync("SIGKILL")`）、`:632`（`supervisor.shutdown()`。全部に `stop`） | center の終了 | 残さず止める | signal | 同期で全部止める（端末の道の子は基点に無いので、`remote-control.ts:1017` の `if (!e.child) continue` で何もしない） | 無し | 終了の時 | `close`（全部。同期の止めは BantouAgent の終了の処理） |
| `remote-control.ts:435`（`reap`）、`agents/claude/reap.ts:50`、`agents/claude/adapter.ts:108` | 起動の前 | 同じ session の孤児の process を回収 | session の名前 | 回収した数 | 無し | 起動の前 | Bantou が保存した `runToken` で `terminate`（session の名前は BantouAgent に渡さない。照合の仕方は BantouAgent の中） |
| `remote-control.ts:938`・`:959`（`enqueueNotice`）、呼ぶのは `daemon.ts:486`。実体は `agents/codex/notice.ts:67`・`agents/codex/queue.ts:26`（`codex queue` を spawn） | center の知らせ | 知らせを会話へ入れる | text・作業の状態・`route`（queue・terminal）・`nudge`・`enterOnly` | `NoticeResult`（`queued`・`delivered`・`recheck`・`viaQueue`） | `queued:false` と理由（`not-supported` など）、`unknown`（入ったか分からない） | queue の子は 30 秒（`QUEUE_TIMEOUT_MS`）で SIGKILL | `send`（`cause` は center）。届いたかの確かめは `user_message` の event |
| `remote-control.ts` の `status`・`list`（`sessions.ts:861`・`:1078`・`:1512`・`:1922` ほか） | session の一覧・画面 | 状態・会話の id・起動の番号を読む | session の名前 | `RcStatus` | 無し | いつでも | `state`・`conversationRef` |
| `remote-control.ts` の `noticeProbe`・`hasNotice`・`beginNotice`・`pastNotice`・`markReady`・`noteEvents`・`noteScreenBlock` | 知らせの届けの確かめ | 画面・記録から「届いたか」「turn が始まったか」を見る | text・会話の id・時刻 | 真偽・判定 | 分からない時は undefined | 知らせのたび | BantouAgent の event（`user_message`・`state`・`turn_end`）で置き換える。再送の判断は Bantou |
| `remote-control.ts` の `add`・`remove`・`setInstructions`・`setAddDirs`・`setOutputStyle`・`setMemory`・`setAgent`・`setAgentConfig`・`effectiveModel` | session の設定 | 次の起動に使う設定を覚える | 設定の値 | 記録だけ（動いている物には効かない） | 無し | 次の起動から | Bantou（session の設定）。値は次の `start` の引数で渡す |
| `remote-control.ts` の `resetLogin`・`loginCodePrompted`・`endLogin`、`agents/claude/login.ts` | ログインの画面 | 端末の出力からログインの状態を見る | session の名前 | 状態 | 無し | ログインの間 | `BantouAgentAuth` |

既存テスト: `center/test/remote-control.test.ts`・`remote-control-conversation-launch.test.ts`・`service-supervisor.test.ts`・`agents-codex-adapter.test.ts`・`agents-codex-launch.test.ts`・`agents-codex-notice.test.ts`・`agents-codex-delivery.test.ts`・`agents-codex-signals.test.ts`・`jai-adapter.test.ts`・`claude-notice-*.test.ts`・`notice-*.test.ts`・`held-notice-wake.test.ts`・`session-sleep*.test.ts`・`sleep-gate-*.test.ts`・`resession.test.ts`・`resession-description.test.ts`・`session-model*.test.ts`。

### A.4 Worker（Server）
この節の `worker.ts` は `server/server/utils/bantou/worker.ts`。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング | 新I/F |
|---|---|---|---|---|---|---|---|
| `server/server/utils/bantou/worker.ts:226`（`inst.start`） | Worker の queue | 1 回の実行を始める | `instructions`（`:233`）・`outputSchema`（`:235`）・`resumeRef`／`newSessionId`（`:242`）・`timeoutMs`（`:244`）・cwd・モデル・許可 | handle | 起動の失敗は結果の error | 実行ごと | `start`（mode は worker） |
| `worker.ts:262`（`for await (const ev of handle.events)`） | 同上 | 出力を読み、構造化の結果・最後の文・会話の id を取る | 無し | `run_end` の結果 | `timed_out`・`crashed`・`output_invalid` ほか | `timeoutMs` まで | `events`・`run_end`（`structuredOutput`・`finalText`） |
| `worker.ts:127`（`agentAbort`）・`:191`（子が終わるまで枠を返さない） | 中止・時間切れ | 実行を止め、終わりを待つ | 無し | queue の枠を返す | 無し | 子の終わりまで | `start` の `signal`・`close` と、`released`（子の片付けまで待つ。`run_end` より後になり得る。6章 #20） |
| `worker.ts:269`（`handle.close`） | 実行の終わり | 後始末 | 無し | 無し | 握りつぶす | `DEFAULT_CLOSE_GRACE_MS` | `close` |
| `worker.ts:367`（`providerSessionId` を state へ） | 次の実行 | 続きに使う会話の id を覚える | 無し | state の保存 | 無し | 実行の終わり | `conversationRef` |
| `server/server/utils/bantou/agents.ts:57` | 実行の中 | 問いを全部 deny する | 無し | deny | 無し | 問いのたび | BantouAgent の中（worker は問いを出さない） |
| `server/server/utils/bantou/running.ts:92`（`ps -o lstart= -p`） | 実行中の記録 | pid の使い回しを見分ける | pid | 起動の時刻 | 読めない時は不明 | 起動・復帰の時 | `runToken`（保存は Bantou。7章）と `terminate`。利用側は pid を持たない |

既存テスト: `server/test/server/utils/bantou/worker.test.ts`・`worker-pin.test.ts`・`worker-log-chain.test.ts`・`agent-abort.test.ts`・`agent-switch.test.ts`・`agent-switch-more.test.ts`・`agents-probe.test.ts`・`agents-capabilities.test.ts`・`running.test.ts`・`orphan-agents.test.ts`・`queue.test.ts`、`agent-bridge/test/plugins/claude/worker*.test.ts`・`codex/run*.test.ts`。

### A.5 確かめ・モデル・認証・使用量・履歴
| 位置 | 呼出元 | 目的 | 結果・失敗 | 新I/F |
|---|---|---|---|---|
| `center/src/agents/registry.ts:73`、`server/.../agents.ts:123`・`:176`、`center/src/named-agents.ts:338`（`--version` を spawn。空に近い env・shell 無し・時間切れで group ごと止める） | エージェントの一覧・設定の画面 | 使えるか・使えない理由・版 | `RunErrorCode` の理由 | `availability` |
| `agent-bridge/src/runtime/model-list.ts`・`catalog.ts`、`server/.../agents.ts:154` | モデルの選択 | モデルの一覧・mode ごとの能力 | 取れない時は固定の一覧 | `models`・`availability().modes` |
| `center/src/graphql/schema-mutation.ts:15`（`startAgentLogin`）・`:23`（`submitAgentCredential`） | ログインの画面 | ログインの開始・code の貼り付け・資格情報の登録 | 試みの状態。値は結果に出さない | `BantouAgentAuth` |
| `center/src/usage-wiring.ts:12`（`wireContextUsage`）、`center/src/conversation/agent-events.ts:17`（claude は `get_context_usage` の答え、codex は `thread/tokenUsage/updated`） | 画面の使用量 | context の使用量 | 取れない時は出さない | `usage` の event |
| `center/src/conversation/history-import.ts:35`（`findClaudeTranscript`）・`:453`・`:475` | 会話の画面の復元 | エージェントの側の記録から過去の会話を読む | 無い時は空 | `history` |
| `center/src/graphql/schema-mutation.ts:40`（`sleepSession`）・`:51`（`restartSession`）・`:55`（`setSessionAgentOption`） | 画面 | 眠り・再起動・エージェントの option | session の状態 | Bantou（`close` と `start` の組み合わせ。option は `start` の引数） |

既存テスト: `center/test/agent-auth.test.ts`・`agent-login.test.ts`・`agent-credential.test.ts`・`login.test.ts`・`named-agents.test.ts`・`agent-model.test.ts`・`agent-model-graphql.test.ts`・`agent-default-model.test.ts`・`context-usage.test.ts`・`usage-wiring.test.ts`・`usage-parity.test.ts`・`jai-context-usage.test.ts`・`conversation-history-import-e1b.test.ts`・`conversation-history-sent-m1.test.ts`・`conversation-history-images-k1.test.ts`、`agent-bridge/test/runtime/catalog*.test.ts`・`registry.test.ts`・`plugins/claude/auth-url.test.ts`・`jai/auth-*.test.ts`。

### A.6 画面（共有UI・Web・Desktop・center-client）
どれもエージェントを直接は動かさない。Center の GraphQL を呼ぶだけなので、BantouAgent を直接は使わず、A.2〜A.5 の Center の側の接続で同じ機能が保たれる。

| 位置 | 使う操作 |
|---|---|
| `ui/api/conversation.ts`・`ui/api/center.ts`・`ui/api/graphql-docs.ts`・`ui/types/conversation.ts` | 会話の GraphQL の文と型 |
| `ui/composables/conversationStore.ts`・`conversationAttachments.ts`、`ui/components/conversation/Composer.vue` | 発言・添付・中断・会話の page と購読 |
| `ui/components/conversation/AskCard.vue`・`AskSendToMain.vue` | 問いの表示と答え、main への送り |
| `ui/composables/tempChat.ts` | 一時チャット |
| `ui/components/SessionModelField.vue`・`ui/api/session-model-text.ts` | モデルの変更 |
| `web/app/tauri/transport.ts`・`session-watch.ts` | Desktop からの同じ GraphQL の運び |
| `center-client/src/graphql-guard.ts` | 操作の名前の門 |

既存テスト: `ui/test/conversation-*.test.ts`・`agent-login*.test.ts`・`agent-model-logic.test.ts`・`session-model-text.test.ts`・`temp-open-retryable.test.ts`・`composer-enter-mode.test.ts`・`login-failure.test.ts`、`web/e2e/composer-*.spec.ts`・`resession-button.spec.ts`・`temp-chat.shared.ts`・`named-agents-login.shared.ts`・`named-agents-relogin.shared.ts`・`send-to-main.shared.ts`・`choices-kept.shared.ts`・`conversation-scroll-anchor.spec.ts`・`released-center.shared.ts`。

### A.7 エージェントを動かさない子 process（対象外）
追跡で見つかった `spawn` のうち、次はエージェントの実行ではないので BantouAgent に入れない。

| 物 | 理由 |
|---|---|
| coordinator の MCP の子（`center/src/coordinator-mcp.ts:326`。`coordinator-mcp serve` を spawn） | Center 自身の部品 |
| peer の代わりの子（`center/src/stand-in.ts:807`。broker へつなぐ stand-in を spawn） | Center 自身の部品 |
| Desktop の sidecar（`desktop/src-tauri/src/center.rs:701` の `.sidecar(SIDECAR_NAME)`） | Center そのものの起動 |
| `desktop/src-tauri/src/center_snippet.rs:156`（`build_claude_command`） | 利用者が貼る接続の command の文を作るだけで、実行しない |
| `center/src/service-supervisor.ts:68`（`spawn(command, args)`） | Center 自身を launchd の下で起こす見張り |
| `center/src/center-name.ts:22`・`server/server/utils/bantou/name.ts:19`（`ioreg`） | 名前の key を作る為に機械の id を読む |
| `center/src/path-env.ts:29`（login shell への問い合わせ） | PATH を取るだけ。エージェントへ渡す env の元で、env の filter は Bantou の側（7章） |
| `server/server/utils/bantou/update.ts:41`（`npx` で最新版の確認） | Server 自身の更新 |
| `server/server/utils/bantou/workspace.ts:88`（MCP tool `prepare_workspace` の `execFile`） | Worker の作業の環境（worktree）の用意。実行の前に Bantou が済ませ、結果の `cwd` を `start` に渡す |

追加の走査（2026-12-22。基点と同じ tree。`packages/` の下の test 以外の source で、`spawn`・`spawnSync`・`execFile`・`execFileSync`・`fork`・`Command::new`・`Bun.spawn`・`child_process` を含む file）で見つかった子 process。build・検査の script、e2e、Center の app（`center-app`）、Desktop、Server の起動口の物で、エージェントの実行ではないので BantouAgent に入れない。

| 物 | 理由 |
|---|---|
| `agent-bridge/scripts/jai/build-jai-session.mjs:8`（`bun build`） | build の script |
| `agent-bridge/scripts/jai/check-no-agent-plugin.mjs:64-65`・`agent-bridge/scripts/jai/check-no-jai-sdk.mjs:113-114`（`unzip`・`tar`） | 検査の script が archive を展開する |
| `agent-bridge/scripts/jai/sdk.mjs:85`（`gh`）・`:154`（`tar`） | 開発用の script |
| `center/scripts/e2e.ts:119`（`src/cli.ts` を `tsx` で起こす） | e2e の為の起動 |
| `desktop/e2e/global-setup.ts:9`（`bun build`） | e2e の mock の bundle |
| `web/e2e/stack.ts:793`（`node .output/server/index.mjs`） | e2e の為の起動 |
| `web/scripts/pack-check.ts:33`・`:41`・`:45`・`:58`・`:86`・`:89`（nuxt の build、`npm pack`・`npm install`、入れた bin の起動、`tar`） | package の検査の script |
| `server/bin/launcher.mjs:75`（自分を `--supervise` で起こす）、`server/bin/supervisor.mjs:162`（`npx` 経由で `bantou --handoff-protocol`）・`:283`（子の起動）・`:434`（次期 supervisor の起動） | Server 自身の起動・見張り・引き継ぎ |
| `server/bin/host-lock.mjs:93`（`ps -o lstart=`） | Server の lock の為に pid の開始時刻を読む |
| `center-app/src-tauri/src/center_query.rs:68`（`curl` で `127.0.0.1` の `/graphql` へ） | Center への問い合わせ |
| `center-app/src-tauri/src/update_run.rs:64`（更新の script。起こすのは `:60`）、`center-app/src-tauri/src/update_release.rs:80`（`curl`）、`center-app/src-tauri/src/update_window.rs:45`（`scutil`） | Center の app 自身の更新 |
| `center-app/src-tauri/src/login_item.rs:430`・`:439`・`:455`・`:468`（`launchctl`）、`center-app/src-tauri/src/service.rs:171`（`launchctl`）・`:179`（`osascript`）・`:186`（`open`） | Center の app の launchd・service の扱い |
| `desktop/src-tauri/src/launch.rs:104`（`open`）・`:314`（自分の実行 file） | Desktop 自身の起動し直し |

同じ走査で名前が挙がるが、子 process を起こさない file: `center-app/src-tauri/src/settings.rs`・`tray.rs`・`update.rs`、`desktop/src-tauri/src/attachment.rs`・`center_graphql.rs`（`std::thread::spawn`・`tauri::async_runtime::spawn` で thread・task を起こすだけ）、`center/src/temp/bash-policy.ts`（`:1953` の正規表現の中の文字列）、`center-app/src-tauri/src/update_socket.rs`（`:414`・`:433` の `/usr/bin/true`・`/bin/sleep` は `:184` からの `#[cfg(test)]` の test の中。本体は thread を起こすだけ）。

別の起動の手段の走査（同じ日・同じ tree。`execSync(`・`Bun.$`・`Deno.Command`・`node-pty`・`.sidecar(`・`tauri_plugin_shell`・`execa`・`posix_spawn`・`popen` などの語と、`packages/` の下の test 以外の `.sh`・`.rb`・`.js` の file）で名前が挙がった物。どれもエージェントを起こさない。

| 物 | 理由 |
|---|---|
| `desktop/src-tauri/src/lib.rs:64`（`tauri_plugin_shell::init()`。許している権限は `desktop/src-tauri/capabilities/default.json:15` の `shell:allow-open` だけで、呼ぶのは `desktop/src/tauri/platform.ts:44` の `openExternal`） | http(s) の URL を既定のブラウザで開く（再ログインの URL）。process の起動には使っていない |
| `center-app/scripts/update-center.sh:391`（`launchctl bootout`）、`center-app/scripts/update-center.sh:523`・`center-app/scripts/update-center.sh:772`（`open` で app を開く） | Center の app 自身の更新（`center-app/src-tauri/src/update_run.rs:64` が起こす script） |
| `server/scripts/install-service.sh:214`・`server/scripts/install-service.sh:219`（`launchctl`） | Server の service の導入。`server/scripts/install-service.sh:136` はエージェントの設定の置き場を作るだけ。`server/scripts/install-service.sh:228-231` の `claude` の行は、設置者へ表示する案内の文（225 行目からの heredoc）の中で、script は実行しない |
| `desktop/scripts/release.sh:319`（`open`）、`desktop/scripts/bundle-center-app.sh:40`（`hdiutil`） | Desktop の release の script |
| `center-app/ui/settings.js:6`（`claude` は設定の欄の名前。`center-app/ui/index.html:32` の「claude の path」） | Center の app の設定画面。path を保存するだけで、起こさない |

この走査で見た残りの `.sh`・`.rb`・`.js`（`center-app/ui/update.js`、`desktop/Casks/bantou.rb`、`desktop/scripts/` の残りの 7 本）には、`spawn`・`exec`・`claude`・`codex`・`child_process`・`launchctl` の語が無い。走査から外した `test/` の下には偽のエージェント（`agent-bridge/test/plugins/` の下の `fixtures/fake-*.mjs` など）が在るが、test の為の物で利用箇所ではない。

### A.8 エージェントに関わるが、利用側の操作ではない子 process
追跡で見つかった残りの `spawn`・`execFile`。エージェントの実行に関わるが、利用側の共通コードが呼ぶ操作ではない。

| 位置 | 何をしているか | 新I/Fでの扱い |
|---|---|---|
| `agent-bridge/src/plugins/claude/run.ts:54`・`plugins/claude/stream-driver.ts:75`（claude を spawn） | Worker と会話の実行子 | 実行基盤の内側。利用側は `start` だけを見る |
| `agent-bridge/src/plugins/codex/app-server-driver.ts:113`（`codex app-server` を spawn） | 会話の実行子 | 同上 |
| `agent-bridge/src/plugins/jai/sdk-driver.ts:86`（JAI の会話の子を spawn）・`plugins/jai/descendants.ts:21`（`ps` で子孫を控える） | 会話の実行子と、残った道具の command の回収 | 同上。回収は `close`・`terminate` の約束（残さない）に含む |
| `agent-bridge/src/plugins/codex/path.ts:24`（`--version`）・`runtime/executable/index.ts:36`（login shell で実行 file を探す） | 実行 file の確かめ | `availability` の中 |
| `center/src/temp/temp-registry.ts:238`（`deps.spawn`。型は `:62`） | 一時チャットの起動（実体は A.2 の `temp-chats.ts:314` の `sup.start`） | `start`（interactive。6章 #23） |
| `center/src/temp/temp-sandbox.ts:192`（`sandbox-exec` の試し）・`:179`（`log show` で deny を読む） | 一時チャットの 2 枚目の壁（macOS）の確かめと診断 | `permission.sandbox`。壁の掛け方は実行基盤の内側、deny の診断は `log` の event |
| `center/src/temp/temp-refs.ts:76`（`/bin/sh` で参照フォルダの plugin を写す） | 一時チャットに渡す `--plugin-dir` の用意 | Bantou が写しを用意し、path を `agentOptions`／`additionalDirs` で渡す |
| `center/src/temp/temp-ps.ts:11`（`ps -o … -p`） | 残った一時チャットの process を pid と開始時刻で見分ける（`temp-chats.ts:328-334`） | `runToken`・`terminate`（6章 #22）。利用側は pid を持たない |

追加の走査（A.7 と同じ）で見つかった、実行基盤の内側の file。2 行目の 2 file は型の import だけで、子 process は起こさない。

| 位置 | 何をしているか | 新I/Fでの扱い |
|---|---|---|
| `agent-bridge/src/runtime/process/kill.ts:21`・`:28`・`:33`・`:37`（子とその group へ signal）・`:61`（group へ signal 0） | 実行子を止める・残りを確かめる | 実行基盤の内側。利用側は `interrupt`・`close`・`terminate` だけを見る |
| `agent-bridge/src/runtime/process/child-stdin.ts:13`・`agent-bridge/src/plugins/claude/plugin.ts:1`（`ChildProcess` の型の import だけ） | 子の型を受ける | 実行基盤の内側。型は I/F に出さない |

### A.9 agent-bridge を import する残りの source
基点で `@agent-hand/bantou-agent-bridge` の文字を含む source（agent-bridge 自身と test を除く）は 75 file。A.2〜A.8 に載せた 22 file の残り 53 file（import が在る 47、comment だけ 6）を、ここに全部載せる。どれも利用側の共通コードが呼ぶ「実行の操作」ではないが、実装の Issue で import の向き先を変える対象になるので、扱いを決めておく。

| 位置 | 何をしているか | 新I/Fでの扱い |
|---|---|---|
| `center/src/agents/claude/auth-url.ts`・`center/src/agents/claude/context-usage.ts`・`center/src/agents/claude/hook-config.ts`・`center/src/agents/claude/hook-events.ts`・`center/src/agents/claude/parent-env.ts`・`center/src/agents/claude/reference-plugins.ts`・`center/src/agents/claude/transcript.ts`・`center/src/agents/claude/wording.ts` | Claude の plugin の実体・定数・型を読み直すだけの薄い file（17 行以下） | 実行基盤の内側。I/F に出さない |
| `center/src/agents/codex/launch.ts`・`center/src/agents/codex/named.ts`・`center/src/agents/codex/past-notice.ts`・`center/src/agents/codex/resume.ts`・`center/src/agents/codex/rollout-file.ts`・`center/src/agents/codex/rollout.ts`・`center/src/agents/codex/toml.ts`・`center/src/agents/codex/wording.ts` | Codex の plugin について同上 | 同上 |
| `center/src/agents/jai/auth-options.ts`・`center/src/agents/jai/event-shape.ts`・`center/src/agents/jai/named.ts`・`center/src/agents/jai/normalizer.ts`・`center/src/agents/jai/options.ts`・`center/src/agents/jai/sdk-types.ts`・`center/src/agents/jai/sdk.ts`・`center/src/agents/jai/session-child.ts`・`center/src/agents/jai/think-split.ts`・`center/src/agents/jai/wording.ts` | JAI の plugin について同上 | 同上 |
| `center/src/agents/wording.ts`・`center/src/conversation/codex-launch.ts`・`center/src/conversation/codex-normalize.ts`・`center/src/conversation/normalize.ts` | 文言の型、Codex の起動の値と正規化、Claude の正規化を plugin から読み直す薄い file | 同上（正規化の結果は 4.4 の event） |
| `center/src/agents/claude/launch.ts` | Claude の起動の引数を組む（`plugins/claude/stream-args` の `buildClaudeStreamArgs`） | `start` の中（実行引数は利用側に出さない） |
| `center/src/agent-catalogs.ts`・`center/src/agent-model-input.ts`・`center/src/agents-migrate.ts`・`center/src/session-model.ts` | 種類ごとのモデルの catalog を引く、保存済みのモデルの移行、session のモデルの決まり（`runtime` の `ModelCatalog`・`classifyStoredModel`・`ModelSelectionErrorCode` ほか） | 一覧は `models`。選び方・保存・移行は Bantou（7章） |
| `center/src/context-usage.ts` | context の使用量の型（`plugins/shared` の `ContextUsage`・`UsageTarget`） | `usage` の event |
| `center/src/conversation/ask-broker.ts:15`・`:145`（`ASK_RUN_ENDED`） | 実行が終わって問いが取り消された事を、理由の印で見分ける | 4.5 の問いの取り消し。`AskBroker` は Bantou（7章） |
| `server/server/utils/bantou/result.ts:1`（`RunResult`。`:69` `interpretClaudeResult`・`:77` `interpretAgentResult`） | Worker の結果を cap への文に直す | `run_end` の結果を読む側。文への直しは Bantou |
| `server/server/utils/bantou/claude.ts:36`（`killGroup`。plugin の型・関数の再 export も持つ） | Worker の中止で process group へ signal を送る（`worker.ts:136` SIGTERM・`:142` SIGKILL。子を持つのは Claude 以外の時だけで、`worker.ts:249`） | `close`・`terminate`。利用側は pid も signal も持たない |
| `center/src/kuroco-port.ts`・`center/src/official-plugin-declarations.ts`・`center/src/plugin-catalog-admin.ts`・`center/src/plugin-catalog-bootstrap.ts`・`center/src/plugin-catalog-distribution.ts`・`center/src/plugin-catalog-store.ts`・`center/src/plugin-catalog-update.ts`、`server/server/utils/bantou/catalog-prepare.ts:3` | プラグインのカタログの検証・保存・配布と、Kuroco での事前配置（`contract`・`kuroco` の subpath） | 対象外。プラグインの配布と準備で、実行の操作ではない。この文書の I/F に入れない |
| `center/scripts/build-bin.ts`・`center/scripts/jai-sdk-check.ts`・`desktop/scripts/build-sidecar.ts`・`protocol/src/guards.ts`・`protocol/src/server.ts`・`server/server/utils/bantou/catalog-store.ts` | comment に名前が出るだけ（import は無い） | 対象外 |
