# BantouAgent 外部I/F 定義 v1（旧設計案）

Issue [#103](https://github.com/unagents/bantou/issues/103)（親 #81）。基点は develop の `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。本文の `file:行` はこの基点での位置。

**この文書は#103時点の旧設計案。#107の設計は停止中で、ここから実装を開始しない。2026-12-22の光部さんの決定により、BantouAgentにログイン・認証管理・資格情報管理の仕組みを持たせる旧案（4.1のauth、4.6、旧対応#24/#25）は撤回済み。実行と異なる責務として別扱い。以下は旧設計の記録であり採用規約ではない。** 現行の境界・呼び出し箇所・調査証拠は [現行コード調査](./bantou-agent-survey/README.md) に分離した。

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
  /** 選べるモデル。取れない時は ok:false（利用側は自由入力に落とす）。一覧を持たないエージェントは unsupported_operation、取りに行って失敗した時は provider_error か timed_out、agentId が無ければ unknown_agent。 */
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
- 終わる時、結果の来ていない `tool_call` は `outcome: "interrupted"` の `tool_result` で、終わっていない `task` は終わりの `task` で必ず閉じてから `turn_end`・`run_end` を出す。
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
type AuthAttempt = { attemptId: string; state: "in_progress" | "needs_code" | "succeeded" | "failed" | "cancelled" | "timed_out"; url?: string; message?: string };
```
`capabilities` とは別に、ログインを扱えないエージェントは全操作が `unsupported_operation`（現行 `AgentDescriptor.login` が null）。`ok:false` になるのは、未対応（`unsupported_operation`）、`agentId` が無い（`unknown_agent`）、`attemptId` が無い・要求の形が違う（`invalid_request`）、置き場に書けない（`permission_denied`）、BantouAgent の中の失敗（`internal_error`）だけ。ログインの試みそのものの失敗・時間切れ・取り消しは `ok:true` と `AuthAttempt.state`（`failed`・`timed_out`・`cancelled`）で返す。試みの数の上限・同時 1 本・結果の覚えは Bantou（`AgentLoginManager`）の責務。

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

## 6. 旧設計案の機能別対応
以下は#103の当時の提案であり、現行実装の調査結果でも、再設計の確定仕様でもない。現行の機能・呼出元・位置は[調査索引](./bantou-agent-survey/README.md)の同じ番号を参照。

| # | 機能 | #103時点の新I/F案 |
|---|---|---|
| 1 | 使えるかの確かめ | `availability` |
| 2 | モデルの一覧 | `models`、`availability().modes` |
| 3 | 対話の起動 | `start`（interactive）＋`ready` |
| 4 | 続きから・新しい会話の id | `resume`・`newConversationRef` |
| 5 | 逐次出力・確定・Tool・task | `events`（`message_delta`・`message`・`tool_call`・`tool_result`・`task`） |
| 6 | 会話の id の知らせ | `conversation` の event、`conversationRef` |
| 7 | 状態 | `state` の event、`run.state` |
| 8 | 発言・追加の発言・添付 | `send`（busy 中は `steer` で割り込み／積む） |
| 9 | 最初の発言 | `send`（`starting` の間に呼んでもよく、`ready` を待って渡る）と `started` |
| 10 | 中断 | `interrupt` |
| 11 | 承認・質問・計画 | `ask` の event、`pendingAsks`、`answerAsk` |
| 12 | 許可の mode の変更 | `setPermissionMode` |
| 13 | モデルの変更 | `setModel`。未対応は `close({restarting})`→`start({resume})` |
| 14 | 停止・起こし直し・眠り・リセッション | `close`、`start({resume})`／新しい会話。区切り（divider）は Bantou |
| 15 | 予期しない終了からの復帰 | `restarted` の event、`state` |
| 16 | 使用量 | `usage` の event、`run.usage()` |
| 17 | 追加指示・MCP | `instructions`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | `start`（worker）、`result`（`finalText`・`structuredOutput`・`conversationRef`） |
| 19 | Worker の中止・時間切れ | `start` の `signal`（abort は `close` と同じ）、`timeoutMs`、`close` |
| 20 | 子の終わりを待つ | `run.released` |
| 21 | 診断の記録 | `log` の event（BantouAgent が出す診断の行。形式は約束しない） |
| 22 | 残った実行の後始末 | `runToken`（保存は Bantou。7章）、`terminate` |
| 23 | 一時チャット | `start`（interactive。`permission.sandbox`）、`close` |
| 24 | ログイン | `auth.status`・`beginLogin`・`submitCode`・`cancelLogin`・`logout` |
| 25 | 資格情報の投入 | `auth.submitCredential` |
| 26 | 履歴の取り込み | `history` |
| 27 | エージェント固有の起動の設定 | `agentOptions`（不透明。利用者の設定の値を運ぶだけで、引数への直しは BantouAgent の中）、`additionalDirs` |
| 28 | 画面（UI・Web・Desktop） | 変えない（Center の中で #3〜#16 に繋ぐ） |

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
実装の Issue は次を満たす事を、既存のテスト（[現行コード調査](./bantou-agent-survey/README.md)の領域別記録）と E2E で確かめる。
1. 利用側の共通コード（`conversation/`・`graphql/`・`temp/`・`server/server/utils/bantou/worker.ts`）に、エージェント名での分岐、PID、CLI の引数、生の出力の解釈が無い。
2. GraphQL の schema（`schema-conversation.ts`・`schema-mutation.ts` の該当の操作）と、その結果の値（`SendResult.result` の `ok`・`interrupted`・`refused`・`not_running`・`locked`、`AnswerAskResult.result` の `ok`・`already_resolved`・`invalid`・`unknown`）が変わらない。
3. 会話の event の列（hub に入る kind と順序）が、同じ入力に対して今と同じ。逐次出力→確定、Tool Call→結果、問い→答えの順が保たれる。
4. 6章の表の全行が、対応する新 I/F の操作だけで動く。表に無い経路でエージェントを起こす箇所が残らない。
5. 止めた時・落ちた時に、結果の無い Tool Call・task・問いが残らない。`run_end` が必ず 1 回出る。
6. 続きから（resume）・リセッション・眠りからの起こし・一時チャット・Worker の resume が今と同じに動く。
7. host を再起動した後、前の実行が残らない（`runToken` で止められる）。
8. 資格情報・env の値・MCP の `env`／`headers` の値・エージェントの実行 file の path が、結果・event の message・`log` の行に出ない。`user_message` の `text` は呼ぶ側が渡した文のまま。
9. 能力（`capabilities`）の値が、今の `HandleCapabilities` と同じ意味で各エージェントに付く。

## 付録A（移動済み）
現行コード調査は別成果物 [bantou-agent-survey](./bantou-agent-survey/README.md) に分離。分離前の設計マッピングは [元文書の固定版](https://github.com/unagents/bantou/blob/df0dae40aced47342b3737fb6cf01c1ac64283f7/packages/agent-bridge/docs/bantou-agent-interface.md#付録a-利用箇所の一覧) に保全。
