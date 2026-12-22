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
| `getRunStatus` | `({ runId } \| { sessionKey }) → Maybe<RunStatus>` | Center（表 3 の `status` 18 行。U-25・U-28） | 現在の状態・`continuation`・進捗・使用量の最新を返す（読むだけ） |
| `getToolCall` | `(runId, toolCallId) → ToolCallRecord` | Center（hub の頁の対の引き。C-71、U-09） | 1 つの Tool Call と、その**畳んだ結果（最大 1）**。複数の結果の畳みは向こう側 |
| `listToolCalls` | `(runId, { parentToolCallId?; after?: eventSeq; limit? }) → ToolCallRecord[]` | Center（頁・畳み。U-10） | 畳んだ一覧。どれを畳んで何を出すかは Bantou が決める |
| `getRunResult` | `(runId) → RunResult` | Server の Worker（S-07） | `run.ended` の後の最終結果。構造化結果・最終の発言・usage・`continuation` |
| `readHistory` | `({ agentId, continuation, cwd?: string, before?: number /* 返した順の位置 */; limit?: number }) → { events: AgentEvent[]; hasOlder: boolean }` | Center（前の会話の取り込み。C-19・C-12、表 2 の 17） | agent 側が持つ記録を、共通の event 列で返す（claude の jsonl・codex の turns の形は向こう側）。`capabilities.history.source = "none"` なら `unsupported`。**Bantou の hub が持つ履歴（C-61）とは別物** |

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

### 2.5 名前での分岐の置き換え

現行の名前での分岐（C-50〜C-59i、U-41〜U-43、C-20 の `jai:<model>`）は、次の問い合わせに置き換える。**agent 名の if を利用側に残さない。**

| 現行の分岐（根拠） | 置き換え |
|---|---|
| 一時チャットは claude だけ（C-51） | `capabilities.tempChat` |
| `conversationId !== "agent-assigned"` で記録に id が出るまで待つ（C-53） | `capabilities.continuation.assignedBy === "agent"` と `continuation.assigned` event |
| claude の記録は `sessions.json`、他は `agent-sessions.json`（C-54・C-55） | **BantouAgent の外。** Bantou の記録の置き場の互換（前の版の center が claude として起こさない為）。agent 種別を「記録の version」で表すのは Bantou の責務。I/F に入れない（§2.9） |
| `available` の時だけ restore で起こす。claude は無条件（C-59d） | `listAgents({fresh:true})` の `available`。claude 特例は Bantou の互換の判断（未決 U9） |
| `capabilities.remoteUrl`（C-59a） | **端末の道の機能**（§6）。会話の道では使わない |
| `capabilities.messenger === "stand-in"`（C-59b） | `capabilities.notice.inSession`（未決 U7） |
| 使用量の見せ方 `agent === "jai"`・`jaiKeyField`・`freshStart: !isClaudeKind`（C-20・C-58、U-29・U-41） | `UsageReport` の `null` と `capabilities.usage`。「前の使用量を引き継ぐか」は `usage.updated` が来るまで null として扱う |
| login の手順 `kind === "codex"`（U-42・C-40） | `capabilities.login.kind` と `beginLogin` の `instruction.kind` |
| 許可の方式を持たない JAI（S-30b） | `capabilities.permissionModes` が空 |
| tool 名での見せ方 command/read/edit…（U-40） | `ToolCallRecord.kind` |
| `DEFAULT_AGENT = "claude"`・`agentOf` の既定（C-50・C-59e） | **Bantou の既定の選び方。** 既定の `agentId` は Bantou の設定が持つ。BantouAgent は既定を持たない |
| モデルの検証・既定値の補い（CD-14・CD-15・C-59g） | `listModels` の `recommended` と `ModelInfo.id` の検証 |
| `workerArgs`（worker の claude に足す生の引数。C-48・U-35） | `agentOptions`（`AgentOptionSpec` で宣言された項目）。**生の CLI 引数の自由入力は I/F に出さない**（未決 U5） |

### 2.6 状態の照会

```ts
interface RunStatus {
  runId: RunId; sessionKey: Maybe<SessionKey>;
  state: RunState;                                  // §3.1
  endedAs: Maybe<RunEnd>;                            // state === "ended" の時
  continuation: Maybe<ContinuationRef>;
  currentTurn: Maybe<{ turnId: TurnId; turnSeq: number; startedAt: string; byAgent: boolean }>;
  pendingAsks: Array<{ askId: AskId; ask: AskPayload }>;  // 開いた時に待ちの問いを引く（C-62・U-13）
  progress: { background: Maybe<number>; subagents: Maybe<number> };
  usage: Maybe<UsageReport>;
  lastEventSeq: number;
  lastError: Maybe<AgentErrorInfo>;
}
```

- 戻りは**読むだけ**。副作用なし（表 3 の `status`）。
- `sessionKey` から引いた時、動いている run が無ければ `not_running` を投げず、`state: "ended"`・`endedAs` の最後の値を返す（保持の範囲）。run が 1 度も無ければ `null`（呼出側が `RcStatus` の stopped とする）。
- Bantou の状態（starting/ready/busy/stopped/failed。C-04 の `STATE_OF`）への写しは **Bantou の責務**: `starting→starting`、`idle→ready`、`running`・`waiting_ask`→`busy`、`ended(failed)→failed`、`ended(その他)→stopped`。

### 2.7 作業 4 の項目ごとの受け方

「操作」は §2.3〜2.4 の名前。根拠は表 2 の項目番号と行 ID。

| # | 項目 | 受け方 | 根拠・備考 |
|---|---|---|---|
| 1 | 起動 | `startSession`（対話）・`runOnce`（Worker）。再開 = `continuation` を渡す。リセッション = `continuation` 無し + `firstMessage` | C-01・C-10〜C-14・C-37、S-01 |
| 2 | 送信 | `send` | C-02・C-15・C-18 |
| 2b | 追加送信（busy 中） | `send` の `whenBusy: "queue"` と `SendReceipt.queued` | C-02 の `queued`。codex の端末の queue（CD-05・CD-06）は向こう側 |
| 2c | 添付 | `UserInput.attachments`（path 渡し。保存・検証は Bantou） | C-02・C-15、U-03・U-46・U-48 |
| 3 | 逐次出力 | `message.partial` | C-03・C-60、U-05〜U-07。`capabilities.partialOutput` |
| 4 | メッセージ確定 | `message.committed`（と `message.delivered`） | C-03・C-70、U-08、CD-05・CD-08（発言が届いた確認） |
| 5 | Tool Call と結果・複数結果 | `toolcall.started`・`toolcall.result`・`getToolCall`・`listToolCalls`。**1 call に結果は最大 1。複数の畳みは向こう側、どれを畳んで出すかは Bantou** | 表 2 の 5、C-03・C-71、U-09・U-10 |
| 6 | 承認 yes/no | `ask.opened(kind:"permission")` と `answerAsk(allow\|deny)` | C-06・C-16、U-11 |
| 7 | 選択型の質問と回答 | `ask.opened(kind:"question")` と `answerAsk(answer)` | C-06、U-12 |
| 7b | 自由記述の質問と回答 | `AskPayload.questions[].freeText` と `answerAsk(answer)`（label の配列の 1 要素として text を運ぶ。現行の細部は未精査、未決 U6） | 表 2 の 7b |
| 7c | 計画の確認 | `ask.opened(kind:"plan")` と `answerAsk(allow\|deny)` | 表 2 の 7c |
| 8 | 状態 | `state.changed`・`getRunStatus` | C-04・C-20、U-25・U-28 |
| 8b | 進捗 | `progress.changed` | C-20（backgroundCount）、U-25 |
| 8c | 使用量 | `usage.updated`・`RunStatus.usage`・`RunResult.usage`。測れない = `null` | C-20、U-29 |
| 9 | ターン終了 | `turn.ended` | C-04・C-20、U-30 |
| 9b | 実行終了 | `run.ended`（`RunEnd`） | C-05、U-30 |
| 10 | 中断 | `interrupt` | C-07・C-17、U-15 |
| 10b | 停止 | `stop` | C-09・C-33、U-16・U-17 |
| 11 | 再開 | `startSession({continuation})`・`continuation.assigned` | C-01・C-12・C-36、S-16 |
| 11b | リセッション | `startSession`（`continuation` 無し・`firstMessage` あり）。区切り（divider resession）は Bantou の hub に入れる | C-37、U-02 |
| 12 | モデルの変更 | **操作を作らない。** Bantou がセッション設定に持ち、次の `startSession` の `model` に渡す。反映は「stop(reason:"restart") → startSession」。`listModels` で選べる値を知る | C-08・C-44・C-17、U-20 |
| 12b | 許可の方式の変更 | 同上（`permissionMode`）。選べる値は `capabilities.permissionModes` | C-08、S-30b |
| 12c | 追加指示の変更 | 同上（`instructions`）。`capabilities.instructions === "frozen-at-session-start"` の agent は、反映に「会話を保った再起動」が要る（#94）。保った再起動が出来るかは `capabilities.restartKeepsConversation`。これを見て再起動するかは Bantou | C-30、U-22 |
| 13 | Worker での実行 | `runOnce` | S-01〜S-02・S-15〜S-19 |
| 13b | 構造化結果 | `RunOnceRequest.outputSchema` と `RunResult.structured`。Center では未使用（表 2 の 13b）。Server の Worker で使う | S-07・S-18 |
| 14 | MCP 設定 | `StartRequest.mcpServers`・`RunOnceRequest.mcpServers`（共通形の `McpServerDef`） | C-45、S-08 |
| 15 | 認証参照 | `CredentialRef`（start に渡す）と §2.3.5 の login 系 | C-40・C-41、S-11 |
| 16 | タイムアウト | `timeouts`（start・最初の発言・停止の猶予）、`RunOnceRequest.timeoutMs`。上限を越えたら `AgentError(kind:"timed_out")` か `RunEnd(outcome:"timed_out")` | C-01・C-09・C-22・C-34、S-17。Center と plugin の二重の保険は残す |
| 17 | 履歴取得 | `readHistory`（agent 側の記録）。Bantou の履歴（画面）は Bantou の hub | C-19・C-12・C-61、`capabilities.history` |

### 2.8 棚卸しで見つかった追加項目の受け方

| 項目 | 受け方 | 根拠・備考 |
|---|---|---|
| 能力表・モデル一覧（18） | `listAgents`・`getCapabilities`・`listModels` | C-22・C-50〜C-59i、CD-14・CD-15、S-13・S-14 |
| 二重起動の防止（19） | `startSession` の `sessionKey` の排他（`AgentError(kind:"locked")`）。Bantou の `process-guard`（lock file・`kill(pid,0)`）は **BantouAgent の向こう側へ移る**。鍵は `sessionKey`。他の center が生きて持つ lock の扱いも向こう側 | C-21。PID は出さない |
| 孤児の回収（19） | `reclaimOrphans({ownerKey})`。start の前に呼ぶ（Center）、Server 起動時に呼ぶ（S-20）。`startSession`・`runOnce` が内部でも呼んでよいかは向こう側 | C-35、S-20 |
| 知らせの差し込み（20） | `send`（`origin.kind: "peer" \| "system"`）+ `SendReceipt` / `message.delivered`。端末へ書かない（会話の道では `send` に一本化済み） | C-34・C-18、CD-05。codex の queue 子 process は向こう側。`unknown` の時は入れ直さず記録で確かめる（C-34 の既存挙動）。未決 U7 |
| 実行 file の確認・版（21） | `listAgents` の `available`・`unavailableReason`・`version` | C-22・C-42 |
| 一時チャット（22） | `startSession({ tempChat: { toolPolicy } })`。道具の判定（allow/deny は画面に出さず、ask だけ出す）は `toolPolicy` と `ask.opened` で受ける。`capabilities.tempChat` が前提 | C-14・C-51・C-63 |
| 使用量・context | `usage.updated`・`UsageReport` | C-20、S-28d |
| 自動の起こし直し | `run.restarted` | C-05・C-01 |
| agent が自分で始めた turn | `turn.started.byAgent` | C-04（`cause:"output"`） |
| 発言が届いた確認 | `message.delivered` | CD-05・CD-08 |
| 発言元（peer・center） | `UserInput.origin` | C-18、C-04 の `user_message(from peer)` |
| Worker の許可の問いに全て deny | `RunOnceRequest.approval: "deny-all"` | S-10 |
| Worker の生ログ（jsonl） | `diagnostic` event（不透明な 1 行。解釈しない） | S-03。未決 U8 |
| Worker の job の孤児・停止 | `runOnce.ownerKey`・`stop`・`reclaimOrphans` | S-04〜S-06・S-20 |
| 計画の確認 | `ask.opened(kind:"plan")` | 表 2 の 7c |

### 2.9 I/F に入れない物

| 物 | 理由 | 根拠 |
|---|---|---|
| 会話の途中でモデル・許可の方式を変える口（`setModel`・`setPermissionMode`） | 決定済み。Bantou が設定を持ち、次の start に渡す | C-08・C-17、表 2 の 12・12b |
| セッションの設定の保存・登録（`supervisor.add/remove/list`・`setAgentConfig` 等） | Bantou の物。BantouAgent は run を持つだけ | 表 3 |
| 履歴の保存・頁・購読・buffer・resync（hub・event-log） | Bantou の物 | C-60〜C-62・C-70〜C-76、U-05・U-06 |
| tool call の畳み・画面での出し方 | Bantou の物（共通の結果照会は向こう側） | U-10 |
| cap の承認台帳（`resolveApproval`・`approvalsChanged`） | Bantou 自身の物。Tool の許可（`answerAsk`）とは別系統 | U-33、C-66 |
| 入力 lock・添付の検証と保存・アップロードの分割 | Bantou の物 | C-15、U-03・U-46〜U-48 |
| 変更ファイル一覧 | agent の実行ではない（git の差分） | U-34 |
| agent の plugin の取得・配置・catalog の採用・同期 | Kuroco SDK の「取得先照会・検証・配置」と Bantou の採用の話。実行の操作ではない（未決 U1） | C-43、CD-18、S-22・S-23 |
| agent の削除の引継ぎ・移行（`agent-delete-handover`・`agents-migrate`） | Bantou の記録の整合。agent の実行ではない | CD-16・CD-17 |
| 記録 file の置き場の分け（`sessions.json` と `agent-sessions.json`） | Bantou の互換の問題 | C-54・C-55 |
| 古い client との互換（`conversation-compat`） | Bantou の protocol | CD-19、U-26 |
| Desktop が Center の sidecar を spawn・終了を監視 | agent ではない | U-45・U-49 |
| `bantou` CLI が Server 自身を子として起動・引継ぎ | agent ではない | S-34 |
| Web の relay・SSE・Center の MCP tool | agent ではない（Center への呼び出し） | U-37〜U-39・U-47 |
| Server・Center 間の launch の protocol（`agentSelection`・`workerArgs`・`order:"stop"`・`WorkerCapabilities`） | Bantou 自身の protocol。中の値（`agentSelection` = `agentId` + モデル）は BantouAgent への入力に使うが、protocol 自体は BantouAgent の外 | S-32・S-33、C-48 |
| plugin の共通の包み・guard・registry・各 plugin の spawn（claude/codex/jai の `run.ts`・`stream-driver`・`app-server-driver`・`sdk-driver`） | Kuroco・plugin の内部。実行基盤の内部設計は対象外 | S-24〜S-31 |
| `packages/legacy-wrapper-stub` | 届く物 0 件（廃止済み） | `usage-server.md` の「packages/legacy-wrapper-stub」の記載 |
| `claude remote-control` の URL 待ち（`capabilities.remoteUrl`） | 端末の道の機能。§6 | C-59a・C-30 |
| 端末の入力・リサイズ（`terminalInput`・`terminalResize`・`terminalOutput`） | 今は案内の 1 行を流すだけ・何もしない。§6 | C-65 |
| CLI の生の出力・OSC・hook の POST・rollout file の解析 | plugin の内側（利用側に出さない） | C-32・CD-07〜CD-09・S-28b〜S-28f |
| PID・process group・signal・spawn の引数・env の組み立て | 利用側の契約に出さない（BantouAgent の外の責務） | C-33・C-30・S-04・S-12・S-31 |

---

## 3 状態遷移とエラー

### 3.1 状態（run）

```
        startSession / runOnce
              │
          starting ──(失敗)──────────────▶ ended(failed)
              │ ready
              ▼
   ┌────────▶ idle ◀───────────────┐
   │   send(or 自発の turn)        │ turn.ended
   │          ▼                    │
   │       running ──ask.opened──▶ waiting_ask
   │          │ ◀──ask.closed──────┘
   │          │ interrupt → turn.ended(interrupted) → idle
   │          │ stop / 異常 / timeout
   │          ▼
   └──── stopping ──────────────▶ ended(completed | failed | stopped | timed_out)
```

- `run.restarted`（plugin の自動の起こし直し）の間は `starting` に戻る。`runId` は変えない（C-05）。
- 起動中の `running` の記録は表示用で、状態を動かさない（C-04）。`ended` の後の status は無視する。
- `runOnce` は `idle` を持たない: `starting → running → (waiting_ask) → ended`。1 回の依頼が終わる = `run.ended`。
- **ターンの状態**: `turn.started → (toolcall.* / message.* / ask.*)* → turn.ended(success | error | interrupted)`。1 run に複数のターン。agent が自分で始めるターン（`byAgent`）がある。**ターンの終わりは run の終わりではない。**
- **セッションの状態は Bantou の物**（登録済み・眠り・停止・起床中。表 3、U-16〜U-18）。BantouAgent は run の状態だけを持つ。

遷移の所有:

| 遷移 | 起こす物 |
|---|---|
| `starting → idle`・`running → idle` | BantouAgent（Kuroco の状態管理） |
| `idle → running`（`send`）| `send` |
| `running → waiting_ask → running` | agent の問い ↔ `answerAsk` |
| `* → stopping → ended` | `stop`・timeout・異常 |
| セッションの `sleep`・`wake`・`restart` | Bantou（`stop` と `startSession` の組み合わせ） |

### 3.2 エラー

```ts
interface AgentErrorInfo {
  kind: AgentErrorKind;
  code: string;                  // 小さな閉じた集合（下の表）。CLI の終了 code・生の出力は入れない
  message: string;               // 人が読む文。log・画面用
  phase: "start" | "send" | "run" | "stop" | "query";
  retryable: boolean;
  capability?: string;           // kind:"unsupported" の時、足りない能力の名前
}
type AgentErrorKind =
  | "unsupported" | "unavailable" | "auth_required" | "locked" | "invalid_request"
  | "not_running" | "already_resolved" | "timed_out" | "aborted" | "spawn_failed"
  | "initialize_failed" | "permission_denied" | "agent_failed" | "internal";
```

操作の失敗は、`AgentError`（`AgentErrorInfo` を持つ Error）を **reject** する。run の途中の失敗は `run.ended`（`error` つき）と `notice` で届く。

| kind | 意味 | 誰が受けて何をするか |
|---|---|---|
| `unsupported` | その agent は機能を持たない（`capability` に能力名）。例: 許可の方式の変更が無い、`readHistory` が無い | 利用側は **先に `capabilities` を見て** 口を出さない。呼ばれたら Bantou は画面に「この agent では使えない」を出し、**代わりの値を作らない**（C-08・S-30b） |
| `unavailable` | 実行 file が無い・SDK が無い・probe が時間切れ。`executable_missing` 等 | Center は起動を断り、一覧に `unavailableReason` を出す（C-59h・C-22） |
| `auth_required` | login が要る | Center が login の流れを出す（U-31・U-32） |
| `locked` | 同じ `sessionKey` が既に動いている | Center は起動を断る（二重起動の防止。C-21）。他の center が生きて持つ場合も同じ |
| `invalid_request` | 引数が不正（未知の model・許可の方式・outputSchema を持てない agent 等） | 呼出側の誤り。Bantou は設定の検証で先に弾く（C-59g） |
| `not_running` | run が starting・ended | `send` の呼出側が断る（C-18） |
| `already_resolved` | 先着で閉じた問い | 無視する（C-06） |
| `timed_out` | start・最初の発言・停止の上限 | start の失敗 → `RcStatus` の error。停止 → 強制の停止へ。Center の上限と plugin の上限の二重（表 2 の 16） |
| `aborted` | `abort` signal・`stop` | 正常の停止として扱う |
| `spawn_failed`・`initialize_failed`・`permission_denied` | 起動の段階の失敗（C-05 の code） | Center は `RcStatus` の error と `notice` を 1 件。起動を再試行するかは Bantou の方針（自動の起こし直しは向こう側が 1 回。C-01） |
| `agent_failed` | 実行中の異常 | `run.ended(failed)`。Bantou は `failed` とし、`notice` を 1 件（plugin の `FAILURE_NOTICES` と重ねない。C-05） |
| `internal` | 契約違反・予期しない状態 | log。run を `failed` に |

### 3.3 未対応の機能の表し方

1. **能力で先に分かる**: `capabilities` の値で表す。`permissionModes: []`（変更不可）、`usage.percent: false`、`history.source: "none"` など。
2. **値は `null`**: 測れない・対応しない値は `null`。`0`・空文字・既定値で代用しない（`UsageReport`・`RunResult.structured`・`RunStatus`）。
3. **呼ばれたら `AgentError(kind:"unsupported")`**。黙って無視しない。暗黙の代替（別の方法で近い事をする）もしない。
4. **名前で分岐しない**: Bantou は `agentId` を見て分岐せず、`capabilities` で分岐する。

---

### 3.4 順序と保証（利用側が頼ってよい物）

- 1 つの run の event は `seq` の昇順で、欠けも重複も無い。`subscribe(after)` で再開できる。
- `turn.started` と `turn.ended` は対で出る（`run.ended` の前に開いた turn は閉じる。`interrupted`）。
- 同じ `toolCallId` の `toolcall.started` は `toolcall.result` より先。`toolcall.result` は最大 1 回。
- `ask.opened` は同じ `askId` の `ask.closed` で必ず閉じる。`run.ended` の前に、開いた問いは全て `ask.closed(by:"stop")`。
- `run.ended` は run の最後の event（1 回だけ）。その後 `send`・`answerAsk` は `not_running`。
- `send` を並べて呼んだ場合、受けた順に処理する（追加送信の順序。C-02）。
- `stop` は冪等。`ended` の run に呼んでも `RunEnd` を返す。

### 3.5 使い方の例（概念。Bantou 側の呼び出しの流れ）

対話（1 セッション）:

```ts
// Bantou がセッションの設定から組む。agent 名の分岐は無い
const run = await agent.startSession({ sessionKey, agentId, cwd, model, permissionMode, instructions, mcpServers, continuation, firstMessage });
(async () => { for await (const ev of events.subscribe(run.runId)) hub.push(toBantouEvent(ev)); })();
await agent.send(run.runId, { text, origin: { kind: "user" } });         // 出力のたびに startSession しない
await agent.answerAsk(run.runId, askId, { kind: "allow" });
// 設定の変更（モデル等）: Bantou が設定を保存 → 反映が要るなら
await agent.stop(run.runId, { reason: "restart" });
await agent.startSession({ ...nextRequestFromCurrentSettings, continuation });  // その時点の設定を渡す
```

Worker（1 回の依頼）:

```ts
const h = await agent.runOnce({ ownerKey: jobId, agentId, cwd, model, approval: "deny-all", prompt, outputSchema, timeoutMs });
for await (const ev of events.subscribe(h.runId)) tracker.touch();     // 進捗の印
const result = await agent.getRunResult(h.runId);                       // structured・text・continuation
```

## 4 現行利用箇所と新 I/F の対応表

103-IF-W2 が書く。

## 5 既存互換の受入条件

103-IF-W2 が書く。

## 6 pty の道の扱い

棚卸しの C-30〜C-37 は、`remote-control.ts` と `InteractiveAgentAdapter`（pty wrapper 越しに CLI を起こし、画面・記録 file・hook から状態を読み、端末へ文を書く道）。

**判断: 利用者向けの機能としては使われていない。BantouAgent の操作では受けず、「置き換えの対象外」とする。** ただし、その道が果たしていた**目的**のうち、会話の道にも要る物は §2 の操作で受ける。

根拠:

- UI・API の経路は全て会話の道（`ConversationSupervisor`）。`sessions.ts` の `supervisor.*` の呼び出し 86 行は全て会話の supervisor（表 3）。UI の送信・中断・承認・停止は会話の道を通る（U-01・U-11・U-15・U-16）。
- 端末の購読は **案内の 1 行を 1 回流して開いたままにするだけ**。`terminalInput`・`terminalResize` は何もせず false を返す（C-65、CD-19）。端末の出力を使う画面は無い。
- pty-wrapper は廃止済み。`packages/legacy-wrapper-stub` は stderr に 1 行書いて exit 1 するだけで、届く物は 0 件（usage-server.md、S 範囲）。
- `agents/types.ts` の端末の道の部品（`sendText`・`createSignals`・`canResume`・`resumeFailed`・`wrapperStopHow`）は、JAI にそもそも無い（CD-11）。会話の道の hook は `routeHookEvents` が捨てる（C-32 の「二重を避ける」）。
- 棚卸しの注記: 「会話の道に置き換わりつつあるが、基の SHA では両方在る」（`usage-center.md` の全体像）。

| 行 | 内容 | 判断 | 目的が残る物の行き先 |
|---|---|---|---|
| C-30 | 端末の道で起動（pty wrapper・CLI の全引数） | **置き換えの対象外**（CLI の引数・wrapper・`CLAUDE_CONFIG_DIR` は契約に出さない） | 起動 = `startSession` |
| C-31 | 端末へ文を書く手順（bytes・間隔・Enter） | **対象外**（pty の byte） | 送信 = `send`、追加送信 = `whenBusy:"queue"` |
| C-32 | 画面・OSC・rollout・hook から作業状態を読む | **対象外**（画面の文言・OSC は plugin の内側） | 状態 = `state.changed`、会話 id = `continuation.assigned` |
| C-33 | 端末の道の停止（`signal`・`close-pty`） | **対象外**（PID・signal） | 停止 = `stop` |
| C-34 | 知らせを会話へ入れる（codex の queue 子 process） | **操作で受ける**（会話の道は `send` に一本化済み。表 2 の 20） | `send(origin: peer/system)`・`message.delivered` |
| C-35 | 孤児 process の回収（`--name` の照合・PID） | **操作で受ける**（PID の代わりの鍵） | `reclaimOrphans({ownerKey: sessionKey})` |
| C-36 | 続きから起動できるか・失敗の判定（`--continue`） | **対象外**（`--continue` の挙動）。目的（続きの可否）は能力で受ける | `capabilities.continuation`・`startSession({continuation})`・`run.restarted` |
| C-37 | 新しい会話で起こし直す（restartFresh） | **操作で受ける**（会話の道でも使う） | `startSession`（`continuation` 無し・`firstMessage`） |
| C-59a | remote の URL を待つ | **対象外**（端末の道だけ） | — |
| C-65 | `terminalOutput`・`terminalInput`・`terminalResize` | **対象外**（今は案内の 1 行・何もしない） | Bantou の GraphQL の互換のまま（BantouAgent に関係しない） |

注意: 「使われていない」の判断は棚卸し（基 `e4cc39e9`）の行からの判断で、`remote-control.ts` が起動する経路が本当に 0 かは、コードの実行での確認をしていない（未決 U10）。

---

## 7 未決

各案と推奨。番号は文書の中で参照する（U1〜）。

**U1. plugin の取得・配置・catalog の採用を BantouAgent の操作に入れるか（C-43、CD-18、S-22・S-23）**
- 案 A: 入れない。Kuroco SDK の取得・配置は「実行の操作」とは別の窓口で、Bantou が catalog の採用・同期の時に直接呼ぶ。
- 案 B: `listAgents` の延長として BantouAgent に置く。
- **推奨 A**。実行の操作と取得の操作は呼出者・時機が違う（daemon 起動時・admin の操作）。#103 の範囲は「agent の実行」。

**U2. `sessionKey` を何にするか。改名の扱い（表 3 の改名 `:2535`・`:2587`）**
- 案 A: セッションの名前をそのまま使う。改名 = `stop` → 新名で `startSession`（現行の `remove`/`add` と同じ）。
- 案 B: Bantou が不変の id を振る。改名しても変わらない。
- **推奨 B**。lock・孤児の回収の鍵が改名で変わると、二重起動の防止（C-21）が切れる。なお現行の記録は名前が鍵なので、記録に id を足す互換の作業が Bantou に出る。

**U3. 対話の 1 起動（run）と「会話を保った再起動」の関係（#94、C-05）**
- 案 A: 再起動は `stop(reason:"restart")` → 新しい `startSession({continuation})`（run が変わる）。
- 案 B: 1 つの run の中で設定を差し替える `restart` 操作を足す。
- **推奨 A**。決定済みの方針（会話の途中で設定を変える口は作らない）に沿う。`capabilities.restartKeepsConversation` が false の agent は、再起動で会話が切れる事を Bantou が画面で出す。

**U4. `readHistory` の戻りと、Bantou の hub への取り込みの境界（C-19、表 2 の 17）**
- 案 A: 共通の `AgentEvent` 列で返す（`message.committed`・`toolcall.*`）。
- 案 B: 取り込み専用の形（`HistoryTurn[]`）を作る。
- **推奨 A**。hub は確定 event を積む（C-70）ので、同じ形で受けられる。claude の jsonl 末尾 16MB の制限は向こう側。

**U5. `workerArgs`（worker の claude に足す生の引数。C-48・U-35・U-36）の置き換え**
- 案 A: `agentOptions`（宣言された設定項目）に置き換え、生の引数は廃止する（互換の移行が要る）。
- 案 B: 不透明な `providerOptions: Record<string, unknown>` を足す（agent ごとに意味が違う）。
- 案 C: 現行どおり生の引数（契約に CLI 固有の引数が出る。方針に反する）。
- **推奨 A**。既存の利用者の設定（Center 全体の `workerArgs`）の読み替えが要るので、**挙動を保つ条件**と衝突しないか、103-IF-W2 の受入条件で扱う。

**U6. 自由記述の質問の運び方（表 2 の 7b。現行は「label の配列」で運ぶ細部が未精査）**
- 案 A: `answer.answers[問い id] = [text]`（現行に合わせる）。
- 案 B: `AskDecision` に `{kind:"text"; text}` を足す。
- **推奨 B**。選択と自由記述が型で分かれる。ただし現行の挙動を確かめた上で決める（未精査）。

**U7. 知らせ（notice）の `whileBusy` の挙動と、`messenger: "stand-in"` の能力（C-34・C-59b、CD-04〜CD-06）**
- 案 A: `send` に一本化し、届き方は `message.delivered`（`delivered|queued|unknown`）で返す。`messenger` の能力は Bantou の登録の話として別（BantouAgent に入れない）。
- 案 B: `enqueueNotice` を別の操作として足す。
- **推奨 A**。会話の道は既に `send` に一本化されている。`messenger` が agent の能力か Bantou の登録の方式かは、C-47（対象外の節）の確認が要る。

**U8. Worker の生ログ（jsonl。S-03）**
- 案 A: `diagnostic` event（不透明な 1 行）を残す。
- 案 B: 入れない（Kuroco 側の診断に任せ、Bantou の jsonl は無くなる）。
- **推奨 A**。調査に使う既存の挙動を保つ。形は解釈しない。

**U9. restore で claude だけ無条件で起こす特例（C-59d・C-59e・C-59f）**
- 案 A: Bantou が互換の特例として残す（`agentId` ではなく「記録に `agent` 欄が無い物」で判断する）。
- 案 B: 全 agent を `available` で判断する。
- **推奨 A**（記録の有無で判断）。挙動を保つ為。名前の if は消せる。

**U10. pty の道の最終確認（§6）**
- 案 A: 103-IF-W2 の対応表の作成時に `remote-control.ts` の呼び出し経路を確かめ、0 なら「対象外」を確定する。
- 案 B: 今の判断で確定する。
- **推奨 A**。

**U11. `kind` の分類（`ToolCallRecord.kind`）が Bantou の画面の見せ方（U-40）を満たすか**
- 案 A: `command/read/edit/search/web/subagent/other` の 7 種を共通の語彙として Kuroco に求める。
- 案 B: Bantou が `displayName` と `input` から見せ方を決める。
- **推奨 A**。Bantou に名前の分岐が戻る事を避ける。

**U12. 使用量の更新の頻度・出所（C-20、S-28d）**
- 案 A: `usage.updated` を event で出す。取得の頻度は向こう側。
- 案 B: `getUsage` の取得の操作を足す。
- **推奨 A**。`getRunStatus.usage` で最新が引ける。

（103-IF-W1 で書き切れなかった物は report に書く。）
