# BantouAgent 外部 I/F 定義（Issue #103 作業 3・4・6 の前半）

- 状態: 草稿（103-IF-W1）。レビュー前。
- 基の SHA（`origin/develop`）: `25e5bc88a9cd64d611d682cc2806b58f3a27183d`
- 棚卸しの基: `e4cc39e9`（Center = `usage-center.md`・`usage-center-detail.md`、Server = `usage-server.md`、Client = `usage-clients.md`。いずれも `docs/103-inv-*` branch）
- 根拠の書き方: 棚卸しの行 ID（`C-xx`・`CD-xx`・`S-xx`・`U-xx`）。「表 2 の n」は `usage-center.md` の表 2 の項目番号。
- 対象外: 実行基盤（Kuroco・plugin）の内部設計、クラス・factory などの実装方式、実装・release。この文書は **利用側から見た契約** だけを決める。
- 関連: 層の分け方（unagents/bantou #103 の comment 7934212718）、Kuroco の設計原則（unagents/kuroco #18、参照のみ。照合はしていない）。

---

## 1 設計方針

### 1.1 目的と前提

今、Bantou は agent の CLI を spawn し、標準入出力・PID・CLI 固有の引数でやり取りしている（C-01〜C-14、C-30〜C-37、S-01〜S-12）。これを、**BantouAgent の操作を呼ぶ形**に置き換える。BantouAgent は仮称。

1. **既存の利用者向けの機能と挙動を保つ。** 画面・API・Worker の見える動きは変えない（受入条件は §5、103-IF-W2）。
2. **BantouAgent は Kuroco（の SDK）だけを知る。** 利用側の契約に、次の物を出さない。
   - エージェントの名前による分岐（`claude`・`codex`・`jai` の if。`isClaudeKind`・`agentDescriptors` 等、C-22・C-50〜C-59i・U-41〜U-43）。
   - 各社の SDK の型・CLI の生の出力・PID・process group・signal・CLI 固有の引数（`--continue`・`--append-system-prompt`・`workerArgs` 等、C-10〜C-13・C-30・C-48・S-12）。
   - 名前での分岐は、**能力の問い合わせ**（§2.5）と**宣言された設定項目**に置き換える。
3. **未対応の機能は契約上で明示する。** 値を捏造しない。0・空・既定値で代用しない（§3.3）。
4. **同一の利用コードで、agent を差し替えられる。** `agentId`（Bantou が選ぶ不透明な識別子。名前つき agent の id）を変えるだけで動く。`agentId` は選ぶ為の鍵で、分岐の材料ではない。

### 1.2 責務の境界

| 層 | 持つ物 | 持たない物 |
|---|---|---|
| **Bantou**（Center・Server・Worker・UI） | セッション（名前・登録・改名・削除）、**セッションごとの設定**（agent・モデル・許可の方式・作業 dir・追加指示・addDirs・MCP・output style。C-59c・C-59g、U-20〜U-23）、履歴の保存と画面への配信（hub・event-log・buffer。C-70〜C-76、U-05〜U-09）、画面での出し方（tool call の畳み。U-10）、承認台帳（cap の承認。U-33）、入力 lock・添付の保存と検証（C-15、U-03・U-46・U-48）、Worker への接合（launch・stop の依頼。S-32・S-33）、catalog の採用・同期（C-43、CD-18、S-22） | agent の spawn・プロトコル・出力の解釈 |
| **BantouAgent の操作**（この文書） | 起動、送信、逐次出力・確定・tool call の通知、結果の照会、Tool の許可と質問、状態・進捗・使用量、中断・停止、再開用の参照の受け渡し、Worker の 1 回実行と構造化結果、能力・モデルの問い合わせ、認証、二重起動の防止・孤児の回収 | 設定の保存、履歴の保存、画面、承認台帳、許可の**判断**（誰に聞くか） |
| **その向こう**（Kuroco の SDK・plugin・実行実体） | 各 agent の起動・制御、CLI・SDK・Native の I/O から共通の event への変換、event の検証・状態管理、複数結果の畳み、PID・signal・孤児の管理 | Bantou 固有の画面・永続化・許可の判断 |

方針の要点:

- **セッションの設定は Bantou の物。** 会話の途中でモデル・許可の方式を変える口は作らない（C-08・表 2 の 12）。Bantou がセッションごとに設定を持ち、**次の `startSession` を作る時に、その時点の設定を渡す**。設定が変わったら次の start から効く。今の JAI の追加指示は「会話を保ったままの再起動」で反映している（#94）。この形をそのまま使う（§2.7 の 12〜12c）。
- **対話の start は 1 回の start の中で次の送信を受け続ける**（出力のたびに新しい start を作らない）。**Worker の start は 1 回の依頼で終わる**（`runOnce`）。**ターンの終わり**（`turn.ended`）と**実行の終わり**（`run.ended`）を分ける（C-04・C-05、U-30）。
- **Tool Call は「1 つの call に結果は最大 1 つ」を前提にする**（表 2 の 5。Center の `openCalls`・`closeLeftovers`・hub の対の引きがこの前提）。複数の結果をまとめる共通の処理は I/F の向こう側（Kuroco）が持つ。どれを畳んで何を出すかは Bantou。
- **承認は 2 系統ある。** (a) エージェントの Tool の許可・質問（`answerAsk`）は BantouAgent の操作。(b) cap の承認台帳（`resolveApproval` 等。U-33、C-66）は Bantou 自身の物で、**BantouAgent の外**。
- **クラス・factory などの実装方式は決めない。** 本文の TypeScript は操作の形を示す宣言で、実装の構造を指さない。

### 1.3 呼び出しの流れ（概念）

```
利用者 → Bantou（セッション・画面）→ BantouAgent の操作 → Kuroco SDK → plugin → 実行実体
実行実体 → plugin（正規化）→ Kuroco SDK（検証・状態・結果の管理）→ AgentEvent / 結果の照会 → Bantou（hub・画面・Worker）
```

---

## 2 I/F 定義

### 2.1 識別子

| 識別子 | 型 | 振る人 | 寿命 | 用途 |
|---|---|---|---|---|
| `agentId` | `string`（不透明） | Bantou（名前つき agent の id。C-56） | catalog に在る間 | どの agent を使うか。**分岐に使わない** |
| `sessionKey` | `string`（不透明） | Bantou | セッションの存続の間。**改名しても変えない** | 二重起動の防止・孤児の回収の鍵（PID の代わり。C-21・C-35・S-20）。1 つの `sessionKey` に同時に動く run は 1 つ |
| `runId` | `string` | BantouAgent（start が成功した時に返す） | start 1 回（`run.ended` まで） | 以降の操作の宛先。対話 = 1 セッションの 1 起動、Worker = 1 回の依頼 |
| `turnId` | `string`（run 内で一意。`turnSeq: number` も持つ） | BantouAgent | 1 ターン | ターン（モデルの 1 回の出力と、その道具の実行）の区切り。**agent が自分で始めた turn**（C-04 の `cause:"output"`）にも付く |
| `messageId` | `string` | BantouAgent | run の間 | 発言の確定と逐次出力の突き合わせ（U-08 の `messageId:index`） |
| `toolCallId` | `string` | BantouAgent | run の間 | Tool Call と結果の対（C-03 の `toolUseId`）。入れ子は `parentToolCallId`（subagent。表 2 の 5） |
| `askId` | `string` | BantouAgent | 問いが閉じるまで | 許可・質問への返事の宛先（C-06・C-16） |
| `continuation` | `ContinuationRef`（不透明） | agent 側 or Bantou（能力 `continuationId` による） | セッションの存続の間（Bantou が保存） | 続きから始める為の参照（C-01 の `resumeRef`・C-11〜C-13・S-16）。中身を Bantou は解釈しない |
| `eventSeq` | `number` | BantouAgent | run の間 | event の順序・購読の再開（`after`）。Bantou の hub の `seq`（C-74）とは別 |

決める事:

- **セッションは Bantou の概念**、**run は BantouAgent の概念**。1 セッションは時間を挟んで複数の run を持つ（起床・再起動・resession ごとに新しい run）。`runId` が変わっても `sessionKey` と `continuation` は続く。
- `continuation` を **BantouAgent が返す**（agent-assigned。codex 型。記録に id が出るまで遅れる。C-53）か、**Bantou が与える**（caller-assigned。claude 型）かは、`AgentCapabilities.continuation.assignedBy` で問い合わせる。Bantou は名前で分岐せず、「`agent` なら `continuation.assigned` event を待って保存する」と書く。
- 1 run の中で plugin が行う**自動の起こし直し**（C-05 の `divider restart`・C-01 の「落ちたら `--resume` で 1 回」）は、`runId` を変えず `run.restarted` event で知らせる。

### 2.2 共通の型

```ts
type AgentId = string;       // 不透明。名前での分岐に使わない
type SessionKey = string;    // 不透明。Bantou が振る
type RunId = string;
type TurnId = string;
type MessageId = string;
type ToolCallId = string;
type AskId = string;
type ContinuationRef = string; // 不透明。Bantou は保存して次の start に渡すだけ

/** 値を測れない・対応しない物は null（0・空で代用しない） */
type Maybe<T> = T | null;

/** 共通の MCP 定義（各社の書式への変換は向こう側。C-45・S-08） */
interface McpServerDef {
  name: string;
  transport: "stdio" | "http" | "sse";
  command?: string; args?: string[]; env?: Record<string, string>;
  url?: string; headers?: Record<string, string>;
}

/** 認証の置き場。中身は Bantou も BantouAgent も解釈しない（C-41・CD-13、表 2 の 15） */
interface CredentialRef {
  home?: string;                         // agent ごとの設定・認証の置き場（Bantou が決める）
  secretEnv?: Record<string, string>;    // argv・log に出さない
}

interface UserInput {
  text: string;
  attachments?: Array<{ ref: string; path: string; mime?: string; kind: "image" | "file" }>; // 画像は path 渡し（C-02・C-15）
  /** 発言元。Bantou が画面で出し分ける。agent には「発言元の説明」として渡る（C-18） */
  origin: { kind: "user" | "center" | "peer" | "system"; label?: string };
  /** busy 中の扱い。`queue` = 次のターンの頭に入れる（追加送信。C-02 の `queued`） */
  whenBusy?: "queue" | "reject";
}
```

セッション設定（モデル・許可の方式・作業 dir・追加指示ほか）は **`StartRequest` の中身**として、start のたびに渡す（§2.3）。

### 2.3 操作

呼出者は特記が無ければ Bantou の Center。非同期は全て `Promise`。「責務」は BantouAgent 側の責務。

#### 2.3.1 能力・モデル・可用性（起動前）

| 操作 | 引数 → 戻り値 | 呼出者 | 責務・根拠 |
|---|---|---|---|
| `listAgents` | `({ fresh?: boolean }) → AgentAvailability[]` | Center（一覧・起動前・restore）、Server（server-info・launch の受付） | 使える agent の一覧。`available`・理由・能力・設定項目・login の要否・実行 file の版・モデル一覧を返す。同時の呼出は合流させる（C-22・C-42・C-59d・C-59i・C-67、S-13・S-14）。`fresh` = 確かめ直し。時間切れは前の答え（無ければ「使える」。C-22 の既存挙動） |
| `getCapabilities` | `(agentId) → AgentCapabilities` | Center・UI の表示（`GET` 系） | 能力表の単独の取得（`listAgents` の一部）。名前での分岐の置き換え先（C-50〜C-59i、U-41〜U-43） |
| `listModels` | `(agentId) → ModelInfo[]` | Center（モデルの検証・既定値の補い。CD-14・CD-15）、Server（`workerCapabilities`。S-14） | 選べるモデル。`ModelInfo { id; label; recommended?: boolean; contextWindowTokens: Maybe<number> }`。更新（codex の 10 分間隔。CD-15）は向こう側 |

```ts
interface AgentAvailability {
  agentId: AgentId;
  label: string;
  available: boolean;
  unavailableReason?: { code: "executable_missing" | "not_signed_in" | "unsupported_platform" | "probe_timeout" | "other"; message: string };
  version?: string;                 // 実行 file の版（C-42）。表示だけに使う
  capabilities: AgentCapabilities;
  options: AgentOptionSpec[];       // 設定項目（許可の方式ほか。U-21）。CLI の引数ではない
  models: ModelInfo[];
  auth: { required: boolean; status: "signed_in" | "needs_login" | "checking" | "in_progress" | "unavailable" }; // CD-12
}

interface AgentOptionSpec {
  key: string; label: string; type: "enum" | "boolean" | "string" | "number";
  choices?: Array<{ value: string; label: string }>; default?: unknown; scope: "start" | "worker";
}

interface AgentCapabilities {
  continuation: { supported: boolean; assignedBy: "caller" | "agent" | null };           // C-53・C-59g
  history: { source: "agent-record" | "provider-resume" | "self" | "none" };              // C-19（表 2 の 17）
  permissionModes: string[];            // 受けられる許可の方式の id。空 = 変更不可（JAI。S-30b）
  instructions: "every-start" | "frozen-at-session-start";                                 // C-30（表 2 の 12c）
  partialOutput: boolean;               // 逐次出力（U-07）
  attachments: { image: boolean; file: boolean };
  interrupt: boolean;
  questions: { choice: boolean; freeText: boolean; planConfirm: boolean };                // C-06・表 2 の 7c
  toolCallTree: boolean;                // 入れ子（subagent）
  backgroundCount: boolean;             // 進捗（C-20・表 2 の 8b）
  usage: { context: boolean; percent: boolean };                                           // U-29（JAI は percent なし）
  structuredOutput: boolean;            // runOnce の outputSchema（S-18）
  tempChat: boolean;                    // 読み取り専用の別会話（C-51）
  notice: { inSession: boolean; whileBusy: "queue" | "reject" | "unknown" };               // C-34・C-59b（§2.8・未決 U7）
  login: { kind: "none" | "url" | "device-code" | "credential" }; // C-40・U-32・U-42
  restartKeepsConversation: boolean;    // 会話を保った再起動（#94）
}
```

#### 2.3.2 起動

| 操作 | 引数 → 戻り値 | 呼出者 | 責務・根拠 |
|---|---|---|---|
| `startSession` | `(StartRequest) → StartResult` | Center（session の作成・起床・再起動・改名・resession・agent 切替。表 3 の `startGuarded`）、一時チャット（C-14） | **対話型の 1 回の start。** 準備完了（ready）まで待って返す。以降、同じ run が `send` を受け続ける。二重起動を断る（`locked`）。失敗時は子を止め切ってから `AgentError` を投げる（C-01 の挙動）。起動の上限は `timeouts.startMs`（既定 120 秒） |
| `runOnce` | `(RunOnceRequest) → RunHandle` | Server の Worker（S-01） | **Worker 型の 1 回の依頼。** 依頼は `prompt` を含み、実行は 1 回で終わる。終わりは `run.ended`、結果は `getRunResult` |
| `reclaimOrphans` | `({ ownerKey: SessionKey }) → { reclaimed: number }` | Center（start の前。C-35）、Server（起動時の回収。S-20） | 前の process が残した同じ `sessionKey` の孤児を止める。PID は BantouAgent の外に出さない |

```ts
interface StartRequest {
  sessionKey: SessionKey;
  agentId: AgentId;
  cwd: string;
  env?: Record<string, string>;
  model: Maybe<string>;                              // ModelInfo.id。null = agent の既定
  permissionMode: Maybe<string>;                     // AgentCapabilities.permissionModes の値。null = 既定
  agentOptions?: Record<string, unknown>;            // AgentOptionSpec.key → 値（C-59g の設定項目）
  instructions?: { user?: string; system?: string }; // 追加指示（C-30）
  addDirs?: string[];
  mcpServers?: McpServerDef[];                       // C-45
  outputStyle?: string;
  credential?: CredentialRef;
  continuation?: ContinuationRef;                    // あれば続きから（再開）。無ければ新規（resession も新規）
  firstMessage?: UserInput;                          // 引継ぎ本文を最初の発言に（C-37）。ready の後に送る
  tempChat?: { toolPolicy: { allow: string[]; deny: string[]; askOthers: boolean } }; // C-14。読み取り中心
  timeouts?: { startMs?: number; firstMessageMs?: number; stopGraceMs?: number };      // C-01・C-09
  abort?: AbortSignal;
}
interface StartResult {
  runId: RunId;
  state: RunState;                  // 通常 idle（ready）
  continuation: Maybe<ContinuationRef>;  // caller-assigned なら渡した値。agent-assigned で未確定なら null（後で continuation.assigned）
}

interface RunOnceRequest {
  ownerKey: SessionKey;             // Worker の job の鍵（孤児の回収用。S-20）
  agentId: AgentId;
  cwd: string; env?: Record<string, string>;
  model: Maybe<string>;
  permissionMode?: string;
  approval: "deny-all" | "ask";     // Worker は全て deny（S-10）
  toolPolicy?: { allow: string[]; deny: string[] };     // S-09
  mcpServers?: McpServerDef[];      // S-08
  instructions?: { system?: string };                    // S-18
  outputSchema?: object;            // JSON schema（S-18）。capabilities.structuredOutput が前提
  prompt: UserInput;
  continuation?: ContinuationRef;   // Worker の reply の起こし直し（S-16）
  credential?: CredentialRef;       // S-11（Server は渡さない）
  timeoutMs?: number;               // S-17
  agentOptions?: Record<string, unknown>;
  abort?: AbortSignal;
}
interface RunHandle { runId: RunId; ownerKey: SessionKey }
```

#### 2.3.3 送信・制御

| 操作 | 引数 → 戻り値 | 呼出者 | 責務・根拠 |
|---|---|---|---|
| `send` | `(runId, UserInput) → SendReceipt` | Center（利用者の発言 C-15、center・他 session の発言 C-18、知らせ C-34、resession の文 U-02） | 発言を渡す。busy 中は `whenBusy` に従い追加送信にする。`SendReceipt { accepted: boolean; queued: boolean; messageId: MessageId; turnId: Maybe<TurnId> }`。starting・ended の run には `not_running` を投げる（C-18 の「入れない」） |
| `interrupt` | `(runId) → void` | Center（C-07・U-15）、モデル変更の `interrupt` 付き再起動（U-20） | 動いている turn を止め、run は続ける。未対応なら `unsupported`（`capabilities.interrupt`） |
| `stop` | `(runId, { reason: "stop" \| "sleep" \| "remove" \| "restart" \| "failure"; graceMs?: number }) → RunEnd` | Center（C-09・表 3 の `stop`）、Worker の stop（S-05・S-33） | run を止め、**終端 event を読み切るか上限まで待つ**（記録を書き終えるまでの猶予。C-05 の `conversation-stop-grace`）。`reason: "restart"` は続きから起こし直す為の停止（C-09 の `restarting`）。子と孫を止める（S-06）。PID・signal は向こう側 |
| `answerAsk` | `(runId, askId, AskDecision) → AnswerReceipt` | Center（C-16、U-11・U-12・U-14） | Tool の許可・質問への返事を agent に返す。既に閉じた問いには `already_resolved`（先着で解く。C-06 の既存挙動）。**cap の承認台帳とは別**（§1.2） |

```ts
type AskDecision =
  | { kind: "allow"; remember?: boolean; updatedInput?: unknown }
  | { kind: "deny"; reason?: string }
  | { kind: "answer"; answers: Record<string, string[]> }   // 問い → label の配列（選択型）。自由記述は text の 1 要素
  | { kind: "cancel" };                                      // stop・取り消し = deny `cancelled`
interface AnswerReceipt { accepted: boolean; reason?: "already_resolved" | "not_found" | "not_running" }
interface RunEnd { outcome: "completed" | "failed" | "stopped" | "timed_out"; error?: AgentErrorInfo; decidedBeforeStop?: boolean }
```

#### 2.3.4 結果の照会・履歴

| 操作 | 引数 → 戻り値 | 呼出者 | 責務・根拠 |
|---|---|---|---|
| `getRunStatus` | `(runId \| sessionKey) → RunStatus` | Center（表 3 の `status` 18 行。U-25・U-28） | 現在の状態・`continuation`・進捗・使用量の最新を返す（読むだけ） |
| `getToolCall` | `(runId, toolCallId) → ToolCallRecord` | Center（hub の頁の対の引き。C-71、U-09） | 1 つの Tool Call と、その**畳んだ結果（最大 1）**。複数の結果の畳みは向こう側 |
| `listToolCalls` | `(runId, { parentToolCallId?; after?: eventSeq; limit? }) → ToolCallRecord[]` | Center（頁・畳み。U-10） | 畳んだ一覧。どれを畳んで何を出すかは Bantou が決める |
| `getRunResult` | `(runId) → RunResult` | Server の Worker（S-07） | `run.ended` の後の最終結果。構造化結果・最終の発言・usage・`continuation` |
| `readHistory` | `({ continuation, cwd?: string, before?: eventSeq; limit?: number }) → { events: AgentEvent[]; hasOlder: boolean }` | Center（前の会話の取り込み。C-19・C-12、表 2 の 17） | agent 側が持つ記録を、共通の event 列で返す（claude の jsonl・codex の turns の形は向こう側）。`capabilities.history.source = "none"` なら `unsupported`。**Bantou の hub が持つ履歴（C-61）とは別物** |

```ts
interface ToolCallRecord {
  toolCallId: ToolCallId; parentToolCallId?: ToolCallId; turnId: TurnId;
  kind: "command" | "read" | "edit" | "search" | "web" | "subagent" | "other";  // U-40。agent 固有の tool 名は出さない
  displayName: string;                // 画面用の文字。分岐に使わない
  input: unknown;
  state: "pending" | "running" | "done";
  result: Maybe<{ status: "ok" | "error" | "interrupted" | "cancelled"; content: unknown; truncated?: boolean }>; // 最大 1
}
interface RunResult {
  outcome: RunEnd["outcome"]; error?: AgentErrorInfo;
  text: Maybe<string>;                // 最終の発言（S-07・C-20 の lastMessage）
  structured: Maybe<unknown>;         // outputSchema に従う最終出力。未対応・無しは null（捏造しない）
  continuation: Maybe<ContinuationRef>;
  usage: Maybe<UsageReport>;
}
```

#### 2.3.5 認証

| 操作 | 引数 → 戻り値 | 呼出者 | 責務・根拠 |
|---|---|---|---|
| `getAuthStatus` | `(agentId, CredentialRef) → AuthStatus` | Center（C-40、CD-12、U-31） | login の状態 |
| `beginLogin` | `(agentId, CredentialRef) → LoginSession` | Center（U-31・U-32・U-42） | login を始める。`LoginSession { loginId; instruction: { kind: "url" \| "device-code"; url?: string; code?: string } }`。CLI の出力の解析は向こう側 |
| `submitLoginCode` | `(loginId, code) → AuthStatus` | Center（U-31） | 貼り付けた code を渡す |
| `verifyCredential` | `(agentId, CredentialRef) → { ok: boolean; reason?: string }` | Center（C-41） | 入れた credential を実際に確かめる（置き場への書き込みは Bantou。CD-13） |
| `logout` | `(agentId, CredentialRef) → void` | Center（C-40） | 外す |

### 2.4 イベント

#### 2.4.1 購読

```ts
interface AgentEventStream {
  /** `after` より後の event から。run が終わった後も、保持の範囲で読める */
  subscribe(runId: RunId, opts?: { after?: number; signal?: AbortSignal }): AsyncIterable<AgentEvent>;
}
```

- event は `eventSeq` の昇順。購読は run の間ずっと開き、`run.ended` の後に閉じる。
- 出力のたびに新しい start を作らない（1 つの run の購読で、複数のターンを受ける）。
- `runOnce` でも同じ購読ができる。Worker は逐次の中身を使わず、**進捗の印**（`eventSeq` が進んだ事）にだけ使う（S-02）。

#### 2.4.2 event の種類

```ts
type AgentEvent = { runId: RunId; seq: number; at: string /* ISO。BantouAgent が受けた時刻 */ } & (
  // 実行
  | { type: "run.started" }
  | { type: "run.ready" }                                            // 最初の ready（startSession が返る時点）
  | { type: "run.restarted"; reason: "crash" | "resume"; attempt: number; continuation: Maybe<ContinuationRef> } // C-05 の divider
  | { type: "run.ended"; end: RunEnd }
  | { type: "continuation.assigned"; continuation: ContinuationRef }  // agent-assigned の確定（C-53・C-19）
  // 状態
  | { type: "state.changed"; state: RunState; prev: RunState; cause: "input" | "agent" | "ask" | "stop" | "error" }  // cause:"agent" = 発言なしに agent が自分で turn を始めた（C-04）
  // ターン
  | { type: "turn.started"; turnId: TurnId; turnSeq: number; byAgent: boolean }
  | { type: "turn.ended"; turnId: TurnId; outcome: "success" | "error" | "interrupted"; lastText: Maybe<string> }
  // 発言
  | { type: "message.partial"; turnId: TurnId; messageId: MessageId; index: number; channel: "text" | "thinking"; delta: string }
  | { type: "message.committed"; turnId: TurnId; messageId: MessageId; index: number; role: "assistant" | "user"; origin?: UserInput["origin"]; blocks: ContentBlock[] }
  | { type: "message.delivered"; messageId: MessageId; status: "delivered" | "queued" | "unknown" }  // send の発言が agent に届いた事（CD-05・CD-08）
  // Tool Call
  | { type: "toolcall.started"; turnId: TurnId; toolCallId: ToolCallId; parentToolCallId?: ToolCallId; kind: ToolCallRecord["kind"]; displayName: string; input: unknown }
  | { type: "toolcall.result"; toolCallId: ToolCallId; result: NonNullable<ToolCallRecord["result"]> }  // 畳んだ結果（call あたり最大 1。Kuroco が畳む）
  // 承認・質問
  | { type: "ask.opened"; askId: AskId; turnId: Maybe<TurnId>; ask: AskPayload }
  | { type: "ask.closed"; askId: AskId; by: "answer" | "cancel" | "stop" | "timeout" }
  // 進捗・使用量
  | { type: "progress.changed"; background: Maybe<number>; subagents: Maybe<number> }
  | { type: "usage.updated"; usage: UsageReport }
  // 知らせ・診断
  | { type: "notice"; level: "info" | "warn" | "error"; code: string; text: string }   // spawn_failed 等（C-01・C-05）
  | { type: "diagnostic"; text: string }                                                // 調査用の不透明な 1 行（S-03）。解釈しない
);

type RunState = "starting" | "idle" | "running" | "waiting_ask" | "stopping" | "ended";

type ContentBlock =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "image"; ref: string };

type AskPayload =
  | { kind: "permission"; toolCallId: Maybe<ToolCallId>; toolKind: ToolCallRecord["kind"]; displayName: string; input: unknown; description?: string; suggestions?: Array<{ id: string; label: string }> }
  | { kind: "question"; questions: Array<{ id: string; text: string; options?: Array<{ label: string; description?: string }>; multiple?: boolean; freeText?: boolean }> }
  | { kind: "plan"; plan: string };

interface UsageReport {
  contextUsedTokens: Maybe<number>; contextWindowTokens: Maybe<number>;
  percent: Maybe<number>;           // 測れない・未対応は null（JAI は percent を持たない。U-29）
  measuredAt: string;               // BantouAgent が受けた時刻（C-20）
  source: "reported" | "derived";
}
```

呼出側の約束:

- **`toolcall.result` は 1 つの `toolCallId` に最大 1 回。** 向こう側が複数を畳んでから出す。もし 2 回目が来たら、それは契約違反で `notice`（`code: "duplicate_tool_result"`）。Bantou は最初の結果を採る（現行 C-03 と同じ）。
- `interrupted`: 途中の turn で結果の無い call には、`turn.ended(outcome: "interrupted")` の直前に `toolcall.result(status: "interrupted")` を向こう側が出す（現行は Center が足している。C-05・`interrupted-turn.ts`）。**Center の `closeLeftovers` は残す**（保険）。
- `message.partial` は `capabilities.partialOutput` が false なら出ない。Bantou は `message.committed` だけで画面を作れる。
- 画面の hub（`seq`・buffer・resync）は Bantou の物。BantouAgent の `eventSeq` は購読の再開の為だけに使う。

### 2.5 名前での分岐の置き換え（103-IF-W1 で追記中）

### 2.6 状態の照会

### 2.7 作業 4 の項目ごとの受け方

### 2.8 棚卸しで見つかった追加項目の受け方

### 2.9 I/F に入れない物

---

## 3 状態遷移とエラー

（追記中）

## 4 現行利用箇所と新 I/F の対応表

103-IF-W2 が書く。

## 5 既存互換の受入条件

103-IF-W2 が書く。

## 6 pty の道の扱い

（追記中）

## 7 未決

（追記中）
