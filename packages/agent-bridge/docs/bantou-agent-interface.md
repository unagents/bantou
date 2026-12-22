# BantouAgent 外部 I/F 定義（Issue #103 作業 3・4・6 の前半）

- 状態: 草稿（103-IF-W1）。レビュー前。
- 基の SHA（`origin/develop`）: `25e5bc88a9cd64d611d682cc2806b58f3a27183d`
- 棚卸しの基: `e4cc39e9`（Center = `usage-center.md`・`usage-center-detail.md`、Server = `usage-server.md`、Client = `usage-clients.md`。いずれも `docs/103-inv-*` branch）
- 根拠の書き方: 棚卸しの行 ID（`C-xx`・`CD-xx`・`S-xx`・`U-xx`）。「表 2 の n」は `usage-center.md` の表 2 の項目番号。
- 対象外: 実行基盤（Kuroco・plugin）の内部設計、クラス・factory などの実装方式、実装・release。この文書は **利用側から見た契約** だけを決める。
- 棚卸しの file（同じ branch の `bantou-agent-interface/` の下。取り込んだ版）: [usage-center.md](bantou-agent-interface/usage-center.md)（C）・[usage-center-detail.md](bantou-agent-interface/usage-center-detail.md)（CD）・[usage-server.md](bantou-agent-interface/usage-server.md)（S）・[usage-clients.md](bantou-agent-interface/usage-clients.md)（U）・[usage-coverage.md](bantou-agent-interface/usage-coverage.md)（X）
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
| `sessionKey` | `string`（不透明） | Bantou（**不変の id**。セッションの名前ではない。決め U2） | セッションの存続の間。**改名しても変えない** | 二重起動の防止・孤児の回収の鍵（PID の代わり。C-21・C-35・S-20）。1 つの `sessionKey` に同時に動く run は 1 つ |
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
  notice: { inSession: boolean };                                                       // session の中の messenger MCP が知らせを会話に出せるか。false = Bantou の身代わりが `send` で入れる（C-34・C-59b・§2.8。決め U7）
  login: { kind: "none" | "url" | "device-code" | "credential" }; // C-40・U-32・U-42
  restartKeepsConversation: boolean;    // 会話を保った再起動（#94）
  restore: { wakeWithoutAvailability: boolean }; // restore で `available` を調べず起こすか（今の claude 系の特例。claude 系 = true、他 = false。決め U9）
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
  agentOptions?: Record<string, unknown>;  // 旧 `workerArgs`（生の CLI 引数。C-48・U-35）の置き換え先。既存の設定は移行で読み替える（決め U5）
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
  | { kind: "answer"; answers: Record<string, string[]> }   // 問いの文 → label の配列（選択型）。型は増やさない。現行の画面に自由記述の欄は無く `freeText` は全 agent で false（決め U6）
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
  kind: "command" | "read" | "edit" | "search" | "web" | "subagent" | "mcp" | "other";  // U-40。今の画面の 8 種（toolRun.ts の `ToolKind`。決め U11）。agent 固有の tool 名は出さない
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
  | { type: "usage.updated"; usage: UsageReport }   // 出す時機は plugin（claude = turn の終わりの後。決め U12）。古い run の遅れた値は `runId` で捨てる
  // 知らせ・診断
  | { type: "notice"; level: "info" | "warn" | "error"; code: string; text: string }   // spawn_failed 等（C-01・C-05）
  | { type: "diagnostic"; text: string }                                                // 調査用の不透明な 1 行（S-03）。解釈しない。Worker の生ログはこれで残す（決め U8）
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
  model: Maybe<string>;             // その run を始めた時に設定されていたモデル（既定なら null）。モデルが変わった時に前の値を出さない為（決め U12）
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
| `available` の時だけ restore で起こす。claude は無条件（C-59d） | `listAgents({fresh:true})` の `available`。`capabilities.restore.wakeWithoutAvailability`（claude 系 = true、他 = false。今の挙動を保つ。決め U9） |
| `capabilities.remoteUrl`（C-59a） | **端末の道の機能**（§6）。会話の道では使わない |
| `capabilities.messenger === "stand-in"`（C-59b） | `capabilities.notice.inSession`（決め U7） |
| 使用量の見せ方 `agent === "jai"`・`jaiKeyField`・`freshStart: !isClaudeKind`（C-20・C-58、U-29・U-41） | `UsageReport` の `null` と `capabilities.usage`。「前の使用量を引き継ぐか」は `usage.updated` が来るまで null として扱う |
| login の手順 `kind === "codex"`（U-42・C-40） | `capabilities.login.kind` と `beginLogin` の `instruction.kind` |
| 許可の方式を持たない JAI（S-30b） | `capabilities.permissionModes` が空 |
| tool 名での見せ方 command/read/edit…（U-40） | `ToolCallRecord.kind` |
| `DEFAULT_AGENT = "claude"`・`agentOf` の既定（C-50・C-59e） | **Bantou の既定の選び方。** 既定の `agentId` は Bantou の設定が持つ。BantouAgent は既定を持たない |
| モデルの検証・既定値の補い（CD-14・CD-15・C-59g） | `listModels` の `recommended` と `ModelInfo.id` の検証 |
| `workerArgs`（worker の claude に足す生の引数。C-48・U-35） | `agentOptions`（`AgentOptionSpec` で宣言された項目）。**生の CLI 引数の自由入力は I/F に出さない**。既存の設定は移行で読み替える（決め U5） |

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
| 7b | 自由記述の質問と回答 | `AskPayload.questions[].freeText` と `answerAsk(answer)`（型は増やさない。現行の画面に自由記述の入力欄は無く `freeText` は全 agent で false。決め U6） | 表 2 の 7b |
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
| 知らせの差し込み（20） | `send`（`origin.kind: "peer" \| "system"`）+ `SendReceipt` / `message.delivered`。端末へ書かない（会話の道では `send` に一本化済み） | C-34・C-18、CD-05。codex の queue 子 process は向こう側。`unknown` の時は入れ直さず記録で確かめる（C-34 の既存挙動）。決め U7 |
| 実行 file の確認・版（21） | `listAgents` の `available`・`unavailableReason`・`version` | C-22・C-42 |
| 一時チャット（22） | `startSession({ tempChat: { toolPolicy } })`。道具の判定（allow/deny は画面に出さず、ask だけ出す）は `toolPolicy` と `ask.opened` で受ける。`capabilities.tempChat` が前提 | C-14・C-51・C-63 |
| 使用量・context | `usage.updated`・`UsageReport` | C-20、S-28d |
| 自動の起こし直し | `run.restarted` | C-05・C-01 |
| agent が自分で始めた turn | `turn.started.byAgent` | C-04（`cause:"output"`） |
| 発言が届いた確認 | `message.delivered` | CD-05・CD-08 |
| 発言元（peer・center） | `UserInput.origin` | C-18、C-04 の `user_message(from peer)` |
| Worker の許可の問いに全て deny | `RunOnceRequest.approval: "deny-all"` | S-10 |
| Worker の生ログ（jsonl） | `diagnostic` event（不透明な 1 行。解釈しない） | S-03。決め U8 |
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
| agent の plugin の取得・配置・catalog の採用・同期 | Kuroco SDK の「取得先照会・検証・配置」と Bantou の採用の話。実行の操作ではない（決め U1。Bantou のカタログ機能が持つ） | C-43、CD-18、S-22・S-23 |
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
- **会話を保った再起動は `stop(reason:"restart")` と `startSession({continuation})` の組み合わせ**。新しい操作は作らない（決め U3）。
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
4. **名前で分岐しない**: Bantou は `agentId` を見て分岐せず、`capabilities` で分岐する。今の名前の特例（restore で claude だけ無条件に起こす等）も、能力の値（`restore.wakeWithoutAvailability`）で表す（決め U9）。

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

（103-IF-W2a）棚卸しの全ての行（C 71・CD 41・S 43・U 49・X 6 = 210 行）を 1 行ずつ。行の元は `bantou-agent-interface/` の下の 5 つの file（冒頭の link）。「対象外（agent ではない）」の節の物（C-46・C-49 ほか）は入れない（決め）。

### 4.1 基の差（棚卸し e4cc39e9 → 本文書 25e5bc88）

`git diff --stat e4cc39e9 25e5bc88` の変更は、本文書自身を除けば **`packages/agent-bridge/src/plugins/jai/` の 2 file と test 5 file だけ**（src: `run.ts` +6、`sdk-driver.ts` 23 行の増減）。Center・Server・Client の file は変わらない。行番号が動いた物:

| 行 | 旧 | 新 | 理由 |
|---|---|---|---|
| S-27 | `jai/run.ts:11` `startWorkerRun` | `:12` | `run.ts:6` の import が 1 行増えた |
| S-27・S-30a・（coverage A の表） | `jai/sdk-driver.ts:86` `spawn` | `:89` | `:8`・`:15` で +3 |
| S-27 | `sdk-driver.ts:121` write | `:124` | 同上 |
| S-27 | `sdk-driver.ts:269`・`:273` kill | `:266`・`:270` | `:227〜` で −3 など |
| S-27 | `sdk-driver.ts:289` `stdin.end` | `:285` | 同上 |
| S-27 の分岐の細かい行（`run.ts:19〜89`、`sdk-driver.ts:114〜318`） | — | **未更新**（run.ts は :6 以降 +1・:67 以降 +6、sdk-driver.ts は上の差） | 細部の行は再計算していない |

test の変更（`jai/plugin.test.ts`・`sdk-driver.test.ts`・`interactive-port.test.ts`・`session-decide-throw.test.ts`（新規）・`fake-jai-session.mjs`）は、S-27・S-30a・C-13・X-04・X-06 の「既存の test」に関わる。題は読み直していない（「既存の test」は棚卸しの記載のまま）。

### 4.2 読み方

- 区分: **I/F** = §2 の操作・イベント・照会で受ける。**Bantou が持つ** = BantouAgent に入れない（§2.9）。**置き換えの対象外** = 端末の道（§6）・plugin の内側・agent ではない物。**受け口無し** = §2 に受け口が無い（4.8）。
- 「名前での分岐の置き換え」は §2.5 の行を指す。無ければ「—」。
- 「既存の test」は棚卸しの記載のまま（題に基づく。実行していない）。「（棚卸しに記載無し）」は棚卸しの表に test の列が無い行。
- 受け口の行は、棚卸し側の目的の列を 60 文字、test を 70〜80 文字で切っている。全文は元の file。

### 4.3 C 行（`usage-center.md`。Center）

| 行 ID | file:line | 今の目的 | 新しい I/F の受け口（区分: 受け口） | 名前での分岐の置き換え（§2.5） | 既存の test |
|---|---|---|---|---|---|
| C-01 | `conversation/agent-conversation.ts:401`（`start`）、`:424`（`inst.start(...)`） | 会話を 1 つ起こし、準備完了（ready）まで待つ | I/F: `startSession`（`continuation` で再開・`timeouts`） | `launch.args` の CLI 引数 → `agentOptions`・`StartRequest` の項目（§2.5 `workerArgs`） | `agent-conversation.test.ts`・`conversation-supervisor.test.ts`: 起動→ini… |
| C-02 | `agent-conversation.ts:362`（`deliver`）、`:474`（`send`）、`:459`（firstMessage） | 利用者・center の発言を agent に渡す。画像等の添付も渡す | I/F: `send`・`SendReceipt`・`UserInput.attachments` | — | `conversation-send-result.test.ts`: 中断で取りやめた発言は interrupted、他の断りは refu… |
| C-03 | `agent-conversation.ts:283`（`pump`）、`:213`（`onEvent` の default 枝） | agent の出力（assistant の発言・tool_call・tool_result・task・notice・pa… | I/F: `message.partial`・`message.committed`・`toolcall.started/result` | 正規化（claude/codex の生出力 → 共通 event）は向こう側 | `conversation-hub.test.ts`: 頁（latest は最新 40 件、before で重ならず始まりまで、buffer… |
| C-04 | `agent-conversation.ts:255`（`case "status"`）、`:111`（`STATE_OF`） | agent の状態（starting/idle/running/waiting_ask/stopped/error）を … | I/F: `state.changed`・`turn.started/ended`・`getRunStatus` | `STATE_OF` の写しは Bantou（§2.6） | `conversation-agent-events.test.ts`: 1 turn で turn-started→turn-ended（… |
| C-05 | `agent-conversation.ts:224`（`run_end`）、`:244`（`divider` restart） | run の終了（正常・失敗・停止）と、plugin が行った起こし直し（restart）を Bantou の画面と状態に… | I/F: `run.ended`・`run.restarted`・`AgentErrorInfo.kind` | エラー code の agent 別の語 → `AgentError.kind`（§3.2） | `conversation-interrupted-turn-e3.test.ts`: 途中の turn に tool_result(err… |
| C-06 | `agent-conversation.ts:34-105`（`approvalBridge`）、`conversation/ask-broker.ts:97`（`createAskBroker`） | 道具の許可・選択型の質問・計画の確認・自由記述の質問を画面に出し、利用者の返事（yes/no・選択・文）を agent … | I/F: `ask.opened`・`answerAsk` | — | `conversation-ask-broker.test.ts`: 同時の 2 返事は 1 つだけ通り他は already_resolve… |
| C-07 | `agent-conversation.ts:479`（`interrupt`） | 動いている turn を止める（会話は続ける） | I/F: `interrupt` | — | `conversation-interrupt-states.test.ts`: 待機中・走行中・stop 開始後・発言直後で interr… |
| C-08 | `agent-conversation.ts:480-481`（`setModel`・`setPermissionMode`） | 会話の途中でモデル・許可の方式を変える | I/F: 操作を作らない。`stop(reason:"restart")` → `startSession`（§2.7 12・§2.9） | モデル名・mode 名 → `listModels`・`capabilities.permissionModes` | `conversation-model-restart-e2.test.ts`: 安全な状態なら起こし直す（pid が替わる）、眠り・bus… |
| C-09 | `agent-conversation.ts:381`（`stopNow`）、`:482`（`stop`） | 会話を止める。続きから起こし直す為の停止（`restarting`）も同じ口 | I/F: `stop`・`timeouts.stopGraceMs` | — | `conversation-stop-grace.test.ts`: 作業中の停止で CLI の書き終えを待つ。`conversation-… |
| C-10 | `sessions.ts:732`（`conversationFactoryFor(...)({...})`）、`:761` | agent ごとの会話の工場を引いて supervisor を作る。launch の引数・env・cwd・firstMe… | I/F: `startSession({agentId})`。工場の選択は向こう側 | `conversationFactoryFor(agent)` → `agentId`（既定の選びは Bantou。§2.5） | `conversation-launch-race.test.ts`: 工場で組み立て中の stop・投げた時。`conversation-… |
| C-11 | `agents/claude/conversation.ts:39`（`createClaudeConversation`）、`:29`（`claudeInteractivePlugin`） | claude の会話の工場。agent-bridge の `startInteractive` を plugin として… | I/F: `startSession`（各 agent の工場・SDK・子 process は向こう側） | agent 名ごとの工場 → `agentId` | `conversation-bare-claude.test.ts`: 裸の名前・絶対 path の claude が PATH 上に在る時… |
| C-12 | `agents/codex/conversation.ts:30`（`createCodexConversation`） | codex の会話の工場。`startInteractive`（app-server）で動かす。再開時、`thread/… | I/F: `startSession`（各 agent の工場・SDK・子 process は向こう側） | agent 名ごとの工場 → `agentId` | `conversation-codex-supervisor.test.ts`: 起動→thread/start→ready→turn/st… |
| C-13 | `agents/jai/conversation.ts:21`、`agents/jai/supervisor.ts`（328 行。送信 `:246`、interrupt `:289`、setModel… | JAI の会話。center 自身の `jai-session` を子として起こし、その中で JAI の SDK が動く… | I/F: `startSession`（各 agent の工場・SDK・子 process は向こう側） | agent 名ごとの工場 → `agentId` | `jai-supervisor.test.ts`: 起動→hello→start→ready→最初の発言、MCP は stdio だけ、続き… |
| C-14 | `temp/temp-chats.ts:245-335`（`claudeInteractivePlugin` + `createAgentConversation` を直に組む） | main の session とは別に、読み取り中心の一時チャット（sub cap）を起こす。道具の判定（allow/d… | I/F: `startSession({tempChat:{toolPolicy}})`・`capabilities.tempChat` | claude 専用の import → `capabilities.tempChat` | `temp-launch.test.ts`: 鍵（tempKey）、main の引数から外す・足す物、settings の allow 規則… |
| C-15 | `graphql/resolvers/conversation.ts:112-150`（`sendMessage`） | 利用者の発言と添付の受け口。入力 lock・添付の検証・保留の適用を経て C-02 へ | Bantou が持つ: Bantou が持つ（入力 lock・添付の検証・保存・分割。§2.9）。中の送信は `send` | — | `graphql-conversation*.test.ts`・`conversation-attachments-b14.test.ts`… |
| C-16 | `graphql/resolvers/conversation.ts:150`（`answerAsk`）、`conversation/ask-broker.ts` | ask への返事（allow/deny/answer、remember、answers）を C-06 に渡す。複数人・複… | I/F: `ask.opened`・`answerAsk` | — | `conversation-ask-broker.test.ts`（先着で解く・already_resolved）、`graphql-con… |
| C-17 | `graphql/resolvers/conversation.ts:172-210`（`setPermissionMode`・`setSessionModel`・`interrupt`） | C-07・C-08 の GraphQL の入口 | I/F: 操作を作らない。`stop(reason:"restart")` → `startSession`（§2.7 12・§2.9） | モデル名・mode 名 → `listModels`・`capabilities.permissionModes` | `conversation-model-restart-e2.test.ts`（model 変更の再起動の可否と理由）、`agent-con… |
| C-18 | `sessions.ts:570-576`（main への送信）、`:3003-3008`（`conversationSend`） | center・他の session からの発言を main の会話へ入れる | I/F: `send`（`origin.kind:"peer"`） | — | `temp-send-to-main.test.ts`: main へ入れる文の制御文字・bidi・zero-width を除き、card … |
| C-19 | `sessions.ts:953-957`（claude の記録の取り込み）、`conversation/history-import.ts:35,87,453,475,528`、`codex/con… | 前の会話（agent 側が持つ記録）を Bantou の hub に取り込み、画面で履歴を見られるようにする。切れた t… | I/F: `readHistory`・`capabilities.history` | claude の jsonl の形 → `capabilities.history.source` | `conversation-history-import-e1b.test.ts`: claude の jsonl から user・assi… |
| C-20 | `conversation/agent-events.ts:50`、`usage-wiring.ts:12`、`context-usage.ts:33`、`agents/claude/context-… | 状態・進捗・使用量（コンテキストの使用）を、画面・通知・外部記憶の購読者へ流す | I/F: `usage.updated`・`progress.changed`・`state.changed` | `jaiKeyField`・`freshStart` → `UsageReport` の `null`・`capabilities.usage`（§2.5） | `conversation-agent-events*.test.ts`（C-04 と同じ）。`usage-wiring.test.ts`:… |
| C-21 | `conversation/process-guard.ts:90,158`、`agent-conversation.ts:157`（`attachNow`） | 同じ会話の process を 2 つ動かさない。死んだ lock を消す（pid の生死を見る） | I/F: `startSession` の `sessionKey` 排他（`locked`）。PID は出さない（§2.8） | — | `conversation-process-guard.test.ts`: 同じ session の 2 回目は断り別 session は取… |
| C-22 | `agents/registry.ts:126,131,162`（`probeAgents`・`probeAgentsFresh`）、`:69`（`codexProbeWith`）、`:79`（`ja… | 使える agent の一覧（available・理由・能力・設定項目・login の有無）を作る。起動前に、実行 fil… | I/F: `listAgents`・`getCapabilities`・`listModels` | agent 名ごとの表 → `listAgents` | `agents-registry-probe.test.ts`: probe 前は「使える」、失敗は理由つき、同時 10 回でも確かめは 1… |
| C-30 | `remote-control.ts:433`（`spawnImpl`＝`node:child_process.spawn`）、`:766`（`adapter.buildLaunch`）、`agent… | 端末の道で agent を起動する（pty wrapper 経由の対話型、または従来の `claude remote-c… | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `remote-control.test.ts`、`remote-agent-lifecycle.test.ts`、`remote-cont… |
| C-31 | `agents/types.ts:InteractiveAgentAdapter.sendText`（`agents/claude/adapter.ts`・`agents/codex/adapter.… | 端末へ文を送る手順（bytes と間隔）を作る。許可待ち・質問・状態不明の時は送らない（Enter が許可の返事になる為… | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `agents-codex-delivery.test.ts`、`codex-delivery-review.test.ts`、`codex… |
| C-32 | `agents/types.ts:AgentSignals`（`ScreenReader`・`SignalSource`）、`agents/codex/signals.ts`（390 行）、`agen… | 端末の出力・記録 file・hook の POST から、作業状態（working/needs-input/idle）・… | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `agents-codex-signals.test.ts`、`agents-codex-osc.test.ts`、`agents-code… |
| C-33 | `remote-control.ts:682-690,1020`（stop）、`agents/stop.ts:5`（`wrapperStopHow`）、`wrapper.ts:30`（`encodeS… | 端末の道の agent を止める。`signal`（SIGTERM→SIGKILL）か `close-pty`（pty … | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `remote-control.test.ts`、`remote-agent-lifecycle.test.ts` |
| C-34 | `remote-control.ts:938`（`enqueueNotice`）、`agents/codex/notice.ts`、`agents/codex/queue.ts:43`（`spawn(… | 他の cap・利用者からの知らせを、端末へ書かずに会話へ入れる（届いたかも確かめる） | I/F: `send`（`origin.kind:"peer"\|"system"`）・`message.delivered`（§2.8 知らせの差し込み） | `capabilities.notice.inSession`（未決 U7）。codex の queue 子 process は向こう側 | `agents-codex-notice.test.ts`、`conversation-notice-*.test.ts`、`notice-… |
| C-35 | `agents/claude/reap.ts:1-52`（`matchesRc` は `remote-control … --name`）、`agents/types.ts:reapOrphans`、… | 前の center が残した同じ session の孤児 process を止める | I/F: `reclaimOrphans({ownerKey})`・`stop` | argv の形・PID は向こう側 | `remote-control.test.ts` |
| C-36 | `agents/types.ts:canResume`・`resumeFailed`、`agents/claude/adapter.ts`、`agents/codex/adapter.ts` | 続きから起動できるか（`--continue` の前提）と、続きが失敗した時に新規で起こし直すかの判定 | I/F: `startSession`（`continuation` あり = 再開、無し + `firstMessage` = resession） | — | `agents-codex-adapter.test.ts` |
| C-37 | `resession.ts:458`（`restartFresh`）、`sessions.ts` の restartFresh | 新しい会話で起こし直す（`--continue` なし）。引継ぎの本文を起動の指示（firstMessage）にする | I/F: `startSession`（`continuation` あり = 再開、無し + `firstMessage` = resession） | — | `resession.test.ts`、`conversation-resession-b13.test.ts`、`resession-de… |
| C-40 | `agent-login.ts:388`（auth status）、`:592`（login）、`:649`（stdin に code）、`:715`（logout）、`:325`（`kill(-pg… | 名前つき agent の login の URL（と codex の device code）を拾い、貼り付けた cod… | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | `agent-login.test.ts`、`login.test.ts` |
| C-41 | `agent-credential.ts:133`（`runChild`）、`:215`（`classifyClaudeResult`）、`:290`（`classifyCodexExec`） | 入れた credential を、実際に agent を 1 回走らせて検証し、置き場へ書く | I/F: `verifyCredential`・`CredentialRef` | — | `agent-credential.test.ts` |
| C-42 | `named-agents.ts:338`（`spawn(p, ["--version"])`）、`agents/descriptor.ts` の `version` | 実行 file の版を取る | I/F: `listAgents` の `version`・`available`・`unavailableReason` | — | `named-agents-version-limit.test.ts`、`named-agents*.test.ts` |
| C-43 | `agents-migrate.ts`、`agent-catalogs.ts`、`plugin-catalog-*.ts`、`official-plugin-declarations.ts`（`age… | agent の plugin の宣言（manifest・catalog）を読む | 置き換えの対象外: agent の plugin の取得・採用・配置（§2.9。未決 U1） | — | `catalog-sync*.test` ほか |
| C-44 | `session-model.ts`（import agent-bridge）、`graphql/resolvers/mutation.ts:227`（`sessions.setModel(name,… | モデルを記録し、必要なら再起動して反映する | I/F: `listModels`（`recommended`）・`startSession`/`runOnce` の `model` | モデルの検証・既定値の補い → `ModelInfo.id`・`recommended` | `conversation-model-restart-e2.test.ts` |
| C-45 | `agents/claude/mcp.ts:11-62`、`agents/codex/mcp.ts`、`coordinator-mcp.ts`、`mcp-session.ts`、`mcp-json-f… | Bantou 自身の MCP（messenger・coordinator・memory）と利用者の MCP を、agen… | I/F: `StartRequest.mcpServers`・`RunOnceRequest.mcpServers`（`McpServerDef`） | 各社の MCP の書式は向こう側 | `coordinator.test.ts` ほか |
| C-48 | `server-link.ts:94-96`（`workerArgs`・`agentSelection`）、`daemon.ts:583-584`（`launchWorkerArgsOf`）、`wor… | Worker の起動の依頼（launch メッセージ）に、worker の claude へ足す引数と、動かす agen… | Bantou が持つ: Bantou が持つ（launch の protocol。§2.9）。`workerArgs` の中身は `agentOptions` へ | `workerArgs` → `agentOptions`（§2.5。未決 U5） | `remote-agent-link.test.ts`、`remote-agents.test.ts`、`remote-agent-pers… |
| C-50 | `sessions.ts:53`（`agentCaps`） | agent 名 → 能力表を引く小関数。以下の C 分岐の入口 | I/F: `getCapabilities`・`listAgents` | agent 名 → 能力表 → `capabilities` | （棚卸しに記載無し） |
| C-51 | `:564` | 一時チャットは `capabilities.tempChat === false` の agent では断る。文言は「c… | I/F: `capabilities.tempChat` | 一時チャットは claude だけ → `capabilities.tempChat`（§2.5） | （棚卸しに記載無し） |
| C-52 | `:676`（`descriptorOf(...).launchTrust`）、`:716`・`:732`（`launchKind`・`conversationFactoryFor(agentOf(r… | 起動前の関門（codex の信頼設定）と、会話の工場の選択（claude/codex/jai） | 受け口無し: 受け口無し（codex の信頼設定の関門 `launchTrust`）。会話の工場の選択は `startSession({agentId})` | — | （棚卸しに記載無し） |
| C-53 | `:1078-1079`（`conversationId !== "agent-assigned"`） | 停止前に会話 id を待つか。codex 等の agent-assigned だけ、記録に id が出るまで（上限 id… | I/F: `capabilities.continuation.assignedBy`・`continuation.assigned` | `conversationId !== "agent-assigned"` → 同左（§2.5） | （棚卸しに記載無し） |
| C-54 | `:1140`（`agentFileUnreadable && !isClaudeKind`） | `agent-sessions.json` が読めない間、claude 以外の記録を書き換えない（claude は `s… | 置き換えの対象外: Bantou の記録の置き場の互換（§2.5・§2.9） | agent 種別を「記録の version」で表すのは Bantou | （棚卸しに記載無し） |
| C-55 | `:1223`（`isClaude`） | 保存時に claude の記録は `sessions.json`、それ以外は `agent-sessions.json`… | 置き換えの対象外: Bantou の記録の置き場の互換（§2.5・§2.9） | agent 種別を「記録の version」で表すのは Bantou | （棚卸しに記載無し） |
| C-56 | `:1271`・`:1276`（`agentIdent`） | 記録の `agentId`（名前つき agent の id）が無ければ、種類名（claude/codex/jai）が i… | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | （棚卸しに記載無し） |
| C-57 | `:1298` | claude 以外で停止中の session は、一覧に `agentAvailability` の理由（使えない理由）… | I/F: `listAgents({fresh:true})` の `available`・`unavailableReason` | `isClaudeKind` の特例 → `available`。claude 特例は Bantou の互換判断（未決 U9） | （棚卸しに記載無し） |
| C-58 | `:1320`（`contextUsage` の `freshStart: !isClaudeKind`、`jaiKeyField`）、`:1330`・`:1336` | 一覧の 1 行に agent 名・能力・使用量を載せる。claude 以外は「新しく始めた」扱いで前の使用量を引き継がず… | I/F: `UsageReport`（`null`）・`capabilities.usage`・`usage.updated` | `agent === "jai"` → `capabilities.usage`（§2.5） | （棚卸しに記載無し） |
| C-59 | `:1349`・`:1361`・`:1376`・`:1388`・`:1401`・`:1420`・`:1451`・`:1461` | 一覧・設定表示・起動前の門（`launchRefusal`）・設定項目（`agentAvailability(...).… | I/F: `getCapabilities`・`listAgents` | agent 名 → 能力表 → `capabilities` | （棚卸しに記載無し） |
| C-59a | `:1508`（`capabilities.remoteUrl !== false`） | 起動後に remote の URL を待つか。URL を出さない agent では待たない | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | （棚卸しに記載無し） |
| C-59b | `:1808`（`capabilities.messenger === "stand-in"`） | 身代わり（stand-in）が常に登録されている session か。眠る時に孫の登録解除を待つかの判断に使う | I/F: `capabilities.notice.inSession` | `messenger === "stand-in"` → 同左（未決 U7） | （棚卸しに記載無し） |
| C-59c | `:1871`・`:1876`・`:1879` | session の agent の種類が変わった時（`setAgent`）に、supervisor の agent・設定… | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | （棚卸しに記載無し） |
| C-59d | `:1896-1901`（`claude |  | I/F: `listAgents({fresh:true})` の `available`・`unavailableReason` | `isClaudeKind` の特例 → `available`。claude 特例は Bantou の互換判断（未決 U9） | （棚卸しに記載無し） |
| C-59e | `:2219`・`:2230-2259` | create で agent の種類を確かめる（名前つき agent の kind と指定が食い違えば拒否）。claud… | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | （棚卸しに記載無し） |
| C-59f | `:2450`（`keepSleep`）、`:3198-3199`（`toKind` が claude なら `next.agent` を消す） | 改名・種類の変更で、claude 以外は眠ったまま付け替える（claude は起きて元の会話で起動し直す。0.1.81 … | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | （棚卸しに記載無し） |
| C-59g | `:2716`・`:2736`・`:2830`・`:3101`・`:3119-3121` | `setModel`（`resolveExplicit`・`launchRefusal`）・`setOption`（設定… | I/F: `listModels`・`AgentOptionSpec`・`capabilities` | モデル・設定項目の可否を agent の記述表で見る → `listModels`・`agentOptions` | （棚卸しに記載無し） |
| C-59h | `:3440-3446` | 起動（start）前に、claude 以外で使えない物は理由つきで断る（設定の保存・別 agent への切り替えは通す）… | I/F: `listAgents({fresh:true})` の `available`・`unavailableReason` | `isClaudeKind` の特例 → `available`。claude 特例は Bantou の互換判断（未決 U9） | （棚卸しに記載無し） |
| C-59i | `:3452` | 使えない記録の起動が来たら `probeAgentsFresh` で確かめ直す | I/F: `listAgents({fresh:true})` の `available`・`unavailableReason` | `isClaudeKind` の特例 → `available`。claude 特例は Bantou の互換判断（未決 U9） | （棚卸しに記載無し） |
| C-60 | `graphql/resolvers/conversation.ts:216-239`（`Subscription.conversation`） | 画面が会話の出力・状態を逐次受ける（hub の購読）。`after`（seq）と `epoch` から差分を流してから … | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `graphql-conversation*.test.ts`・`conversation-hub.test.ts`（file 名・hub … |
| C-61 | `conversation.ts:84-98`（`Query.conversationPage`） | 履歴の頁の取得。`latest`（最新）か `before`（古い側へ）で、limit は既定・上限あり | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `conversation-hub.test.ts`（latest 40 件・before で重ならず始まりまで・buffer が捨てた境で… |
| C-62 | `conversation.ts:77-83`（`Query.pendingAsks`） | 画面を開いた時、未解決の ask（許可・質問・計画）を取り直す。一時チャットは送信待ちの ask も足す | I/F: `getRunStatus().pendingAsks` | — | `conversation-ask-broker.test.ts`・`graphql-conversation-c2.test.ts`（pe… |
| C-63 | `conversation.ts:73-76`（`Query.tempChat`）、`:100-117`（`openTempChat`・`closeTempChat`） | 一時チャットの状態・作成・終了 | I/F: `startSession({tempChat})`・`stop`（一時チャットの状態の写しは Bantou） | — | `temp-graphql.test.ts`（file 名のみ対応） |
| C-64 | `graphql/resolvers/subscription.ts:130-135`（`sessionsChanged`・`sessionMessage`）、`:152`（`remotesChang… | session の一覧・状態・作業状態の変化を画面に流す（`services.events`）。agent の状態は C… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `graphql-subscription.test.ts`: sessionsChanged が 10 種の reason を運ぶ・sle… |
| C-65 | `subscription.ts:136-148`（`terminalOutput`） | 端末の出力の購読。今は **会話の案内の 1 行（`CONVERSATION_VIEW_NOTICE`）を 1 回流し、… | 置き換えの対象外: 端末の入力・出力（§2.9・§6）。今は案内の 1 行だけ | — | `graphql-conversation-c3.test.ts`: 古い client が購読すると案内の 1 行が 1 回来て end … |
| C-66 | `subscription.ts:159`（`approvalsChanged`）、`:178-199`（`namedAgentChanged`・`centerStatus`） | 承認（Messenger の承認）の変化、名前つき agent の追加・変更・login の進み、center の状態（… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `agent-login.test.ts`ほか（file 名のみ） |
| C-67 | `graphql/resolvers/query.ts`（`agents` 等） | 使える agent の一覧（C-22）と session の一覧を返す | I/F: `listAgents`・`getCapabilities`・`listModels` | agent 名ごとの表 → `listAgents` | `agents-registry-*.test.ts` |
| C-70 | `conversation/conversation-hub.ts:134`（`push`） | normalize の出力を受け、**確定した event**（assistant_block・tool_call・to… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `graphql-conversation-c4.test.ts`: 1 万件を流しても buffer は上限の中・最新の N 件だけ返す（… |
| C-71 | `conversation-hub.ts:81-93`（`partnerKeys`・`ownKey`）、`:165-195`（`page`） | 画面の頁（新しい方から limit 件。既定 40）を作る。**Tool Call と結果の対**（tool_resul… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `graphql-conversation-c4.test.ts`: 1 万件を流しても buffer は上限の中・最新の N 件だけ返す（… |
| C-72 | `conversation-hub.ts:216-240`（`subscribe`） | 購読。`after` より後の差分が buffer に在れば先に流し、無い（捨てられた）・500 件か 1 MiB 超・… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | `graphql-conversation-c4.test.ts`: 1 万件を流しても buffer は上限の中・最新の N 件だけ返す（… |
| C-73 | `conversation-hub.ts:253-273`（`rename`・`remove`） | 改名で index・partial・購読者を新しい名前へ移し、購読者に resync を送る。削除で捨て、resync … | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | 未読 |
| C-74 | `conversation/event-log.ts:122`（`append`）、`:94-103`（`evict`）、`:41-49`（`shrink`） | session ごとの確定 event の配列。seq を 1 から振る。上限（2 MiB か 2000 件）を越えたら… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | 未読 |
| C-75 | `conversation/buffer-budget.ts:84-97`（`enforce`）、`:117-125`（`resume`）、`:126-140`（`setState`・`remove`… | 全 session の合計の上限（64 MiB）を守る。越えたら、眠っている・止まっている session の古い方から… | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | 未読 |
| C-76 | `conversation/agent-conversation.ts:283`（`pump`）→ `agent-events.ts:50`（C-20） | **確定・状態・使用量の流れの分岐**: 出力の event は hub（→画面）へ、状態・turn の終わり・使用量は… | I/F: `usage.updated`・`state.changed` | 使用量の出所の違い（claude/codex/JAI）は向こう側 | C-20 参照 |

### 4.4 CD 行（`usage-center-detail.md`。Center の詳細）

| 行 ID | file:line | 今の目的 | 新しい I/F の受け口（区分: 受け口） | 名前での分岐の置き換え（§2.5） | 既存の test |
|---|---|---|---|---|---|
| CD-01 | `agents/claude/adapter.ts:111`（`sendText`） | claude の端末へ文を書く手順を作る | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | test 無し（`sendText` を claude の adapter に当てる test は `test/` に無い。表 B） |
| CD-02 | `agents/claude/adapter.ts:116`（`canResume`）、`:118`（`resumeFailed`）、`:32`（`CONTINUE_FAILURE_WINDOW_MS… | `--continue` の可否と失敗の判定 | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | test 無し（`canResume`・`resumeFailed` を claude に当てる test が無い。表 B） |
| CD-03 | `agents/claude/adapter.ts:61`（`buildLaunch`）、`:103`（`buildProjectLaunch`）、`:17`（`CLAUDE_CAPABILITIES… | pty wrapper 越しの argv・env を組む | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `remote-control.test.ts`（`buildRcArgs`・`mergeChildEnv`） |
| CD-04 | `agents/codex/notice.ts:36`（`codexSendText`） | codex の端末へ文を送る手順。待機中だけ送る | I/F: `send`（`origin.kind:"peer"\|"system"`）・`message.delivered`（§2.8 知らせの差し込み） | `capabilities.notice.inSession`（未決 U7）。codex の queue 子 process は向こう側 | `agents-codex-notice.test.ts`、`agents-codex-adapter.test.ts` |
| CD-05 | `agents/codex/notice.ts:65`（`createCodexEnqueueNotice`）、`adapter.ts:213` | 知らせを会話へ入れる。route は端末（paste+Enter）か queue | I/F: `send`（`origin.kind:"peer"\|"system"`）・`message.delivered`（§2.8 知らせの差し込み） | `capabilities.notice.inSession`（未決 U7）。codex の queue 子 process は向こう側 | `agents-codex-notice.test.ts`、`codex-paste-hold*.test.ts`、`notice-*.te… |
| CD-06 | `agents/codex/queue.ts:43`（`spawn(exe,["queue","--thread",id,"--message",text])`） | codex の queue に知らせを積む（子 process） | I/F: `send`（`origin.kind:"peer"\|"system"`）・`message.delivered`（§2.8 知らせの差し込み） | `capabilities.notice.inSession`（未決 U7）。codex の queue 子 process は向こう側 | `agents-codex-adapter.test.ts`（queue の題） |
| CD-07 | `agents/codex/osc.ts`（`createOscScanner`、`:252` `parseCodexOsc`） | 端末の出力から OSC を切り出す。code `0`/`2`（題名の会話 id）と `7501`（状態 idle/wor… | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | `agents-codex-osc.test.ts` |
| CD-08 | `agents/codex/signals.ts:72`（`createCodexSignals`）、`:21`（`ROLLOUT_POLL_MS`=200） | 端末（OSC）と会話の記録（rollout）から作業状態・turn・会話 id・許可待ち・subagent の数を読む。… | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | `agents-codex-signals.test.ts`、`agents-codex-rollout.test.ts`、`agents-… |
| CD-09 | `agents/codex/{rollout,rollout-file,resume,path}.ts`（各 2 行）、`codex/merge.ts`（244 行） | 記録の解析・探索・再開可否・実行 file の解決 | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | `agents-codex-rollout.test.ts`、`agents-codex-adapter.test.ts`（reducer） |
| CD-10 | `agents/codex/adapter.ts:171`（`createCodexAdapter`）、`:185`（`defaultHome`）、`:190`（`resumeFailed:()=>f… | codex の部品を 1 つにまとめる | I/F: `getCapabilities`・`AgentOptionSpec` | `instructions:"frozen-at-conversation-start"` 等 → `capabilities.instructions` | `agents-codex-adapter.test.ts`（capabilities・messenger MCP を付けない・OS ごとの… |
| CD-11 | `agents/jai/adapter.ts:262`（`createJaiAdapter`）、`:284`（`sendText`→`{send:false,reason:"state-unknown… | JAI は端末の道が無い。会話の道だけ | I/F: `getCapabilities`・`AgentOptionSpec` | `instructions:"frozen-at-conversation-start"` 等 → `capabilities.instructions` | `jai-adapter.test.ts`（`canResume` は conversationId が空なら false・在れば true… |
| CD-12 | `agent-auth.ts:95`（`createAgentAuthState`）、`:11`（`AgentAuthStatus`: SIGNED_IN/NEEDS_LOGIN/CHECKING/U… | login の状態の導出と通知。token は持たない。`agents.json` v2 の型（`AgentRecord… | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | `agent-auth.test.ts`（CD-38）、`agent-login.test.ts`、`agent-credential.te… |
| CD-13 | `agent-home-switch.ts:48,70`（`copyClaudeSettings`）、`:103`（`stripOauthToken`）、`:241`（`copyCodexHome`）… | 端末側（`~/.claude`・`~/.codex`）を読むだけで、置き場（`agent-homes/<id>/`）の中… | Bantou が持つ: Bantou が持つ（agent の置き場 `CredentialRef.home` への書き込み・移行。§2.3.5） | — | `agent-home-switch.test.ts`（claude の terminal の行: 成功で own に替わり setting… |
| CD-14 | `agent-model-input.ts:9`（`modelForCreate`）、`:20`〜（編集） | defaultModelId の補い。項目が無い時だけ plugin の推奨 id を補い、在る値（null・空）は保存… | I/F: `listModels`（`recommended`）・`startSession`/`runOnce` の `model` | モデルの検証・既定値の補い → `ModelInfo.id`・`recommended` | 直接の test は未確認（`named-agents*.test.ts` が間接） |
| CD-15 | `agent-catalogs.ts:14`（`catalogFor`）、`:33`（`refreshCodexCatalog`、10 分間隔）、`:20`（`selectionSourceOf`） | kind ごとのモデル一覧を 1 か所から引く。codex だけ app-server の `model/list` で… | I/F: `listModels`（`recommended`）・`startSession`/`runOnce` の `model` | モデルの検証・既定値の補い → `ModelInfo.id`・`recommended` | `agent-catalog-refresh.test.ts` |
| CD-16 | `agents-migrate.ts:39`（`migrateAgentsV2`）、`:109`（`fillDefaultModels`）、`:86`（`codexExecutableExists`）… | `agents.json` v1→v2 の移行。実行 file の在否と、保存済みモデルの分類で既定モデルを埋める | 置き換えの対象外: agent 定義の削除・移行の記録の整合（§2.9） | — | `named-agents-v2.test.ts`、`named-agents-0112.test.ts` |
| CD-17 | `agent-delete-handover.ts`（728 行。`:8` で `agentOf, isClaudeKind` を import）、journal の状態 `planned→sessi… | agent 定義の削除と、その定義を使う session の記録（`agentId`・`kind`・`providerS… | 置き換えの対象外: agent 定義の削除・移行の記録の整合（§2.9） | — | `agent-delete-handover*.test.ts`（27 本。表 B の CD-17） |
| CD-18 | `catalog-sync.ts:29`、`catalog-sync-check.ts:24,55`、`plugin-catalog-store.ts:78`、`-bootstrap.ts:44`、`… | 外部の agent plugin のカタログ（CatalogV1・revision・差分）の保存・採用・取得と準備（Ku… | 置き換えの対象外: agent の plugin の取得・採用・配置（§2.9。未決 U1） | — | 表 B の C-43 |
| CD-19 | `conversation-compat.ts:1-10` | 古い client・center との互換: `PROTOCOL_FEATURES=["conversation-v1"… | 置き換えの対象外: 古い client との互換（`conversation-compat`。§2.9） | — | 未確認 |
| CD-20 | `conversation/normalize.ts`・`codex-normalize.ts`（再 export） | claude / codex の生の出力を `RuntimeEvent` に直す。`askReplyToCodex`・`… | I/F: `message.partial`・`message.committed`・`toolcall.started/result` | 正規化（claude/codex の生出力 → 共通 event）は向こう側 | `conversation-codex-normalize.test.ts` |
| CD-21 | `agents/claude/launch.ts:48`（`buildClaudeWrapperLaunch`）、`:140`（`buildClaudeArgs`）、`:168`（`buildWrap… | claude の argv・env・`--settings` を 1 回で組む。系統指示（`--append-syste… | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `remote-control.test.ts`、`remote-control-conversation-launch.test.ts`、… |
| CD-22 | `agents/claude/mcp.ts:30`（`mcpConfigJson`）、`:55`（`bantouAllowRules`） | `--mcp-config` の JSON と `--settings` の `permissions.allow` を… | I/F: `StartRequest.mcpServers`・`RunOnceRequest.mcpServers`（`McpServerDef`） | 各社の MCP の書式は向こう側 | `mcp-assign.test.ts`、`mcp-connections.test.ts`（表 B の C-45） |
| CD-23 | `agents/claude/settings.ts:9`（`statusLineCommand`）、`:19`（`hookCommand`）、`:30`（`statusLineSettings`）、… | claude の作業状態を hook で受ける設定。`statusLine.command` と `hooks.<eve… | 置き換えの対象外: plugin の内側（statusLine の hook 設定）。§2.9 | — | `conversation-hooks-b16.test.ts`（会話の session の turn-ended が 1 回・TUI は … |
| CD-24 | `agents/claude/output-style.ts:12`（`outputStyleFile`）、`:22`（`outputStyleContent`）、`:36`（`syncOutputS… | 出力スタイル（利用者が設定に貼った本文）を project の `.claude/output-styles/banto… | I/F: `StartRequest.outputStyle` | — | `output-style.test.ts`（`outputStyleContent` は name を `bantou` に差し替え他の … |
| CD-25 | `agents/claude/login.ts:57`（`createClaudeLoginFlow`）、`:7,:36`（`LOGIN_SAVE_FAILED_TEXT`・`LOGIN_INVALI… | 動いている claude の端末に `/login` を打ち込んで再ログインさせる。Esc → `/login\r` →… | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | `login.test.ts`（start: Esc → `/login` → Enter の順に打ち URL が出れば返す・前の URL … |
| CD-26 | `agents/claude/named.ts:15,22,27,32`（`CLAUDE_HOME`・`CLAUDE_SHARED`・`CLAUDE_VERSION`・`CLAUDE_LOGIN`）、… | 名前つきの claude の置き場・共通物・版・login の記述 | Bantou が持つ: Bantou が持つ（名前つき agent の置き場の記述）。`CredentialRef.home` に入れて渡す | — | `named-agents-shared.test.ts`、`named-agents.test.ts`、`agent-login.test… |
| CD-27 | `agents/claude/conversation.ts:49`（`createClaudeConversation`）、`:20`（`hostDeps`）、`:31`（`claudeIntera… | 会話の道（TUI でない）の claude を起こす。agent-bridge の `startInteractive`… | I/F: `startSession`（各 agent の工場・SDK・子 process は向こう側） | agent 名ごとの工場 → `agentId` | `conversation-launch-race.test.ts`（claude の adapter の `buildLaunch` を使… |
| CD-28 | `agents/claude/reap.ts:33`（`matchesRc`）、`:49`（`matchOrphan`）、`:52`（`reapOrphans`）、`parent-env.ts:12`… | 孤児の claude の照合と、子の env の合成。孤児 = argv[0] の basename が `claude… | I/F: `reclaimOrphans({ownerKey})`・`stop` | argv の形・PID は向こう側 | `reap.test.ts`、`remote-control.test.ts` |
| CD-29 | `agents/jai/launch.ts:18`（`jaiLaunchArgs`）、`:22`（`jaiStartFromArgs`）、`:50`（`jaiStartOf`）、`:60`（`buil… | JAI の起動の組み立て。SDK の start の中身（model・instructions・mcp）を `--ban… | I/F: `startSession`（model・instructions・MCP の組み立ては向こう側） | — | `jai-adapter.test.ts`（「start の中身は args に入り、拾い直すと同じ物になる。読めない args は空」・「… |
| CD-30 | `agents/jai/conversation.ts:25,32`（`createJaiConversation`、`jaiSessionCommand`）、`supervisor.ts:129`（… | JAI の会話の supervisor。子 process は center 自身の `jai-session`（`se… | I/F: `startSession`（各 agent の工場・SDK・子 process は向こう側） | agent 名ごとの工場 → `agentId` | `jai-supervisor.test.ts`（題 16 本: 起動 → hello → start → ready → 最初の発言・st… |
| CD-31 | `agents/jai/named.ts:6,9,12`、`options.ts:7`、`adapter.ts:56`（`defaultHome`） | JAI の置き場・共通物・版・設定項目 | I/F: `getCapabilities`・`AgentOptionSpec` | `instructions:"frozen-at-conversation-start"` 等 → `capabilities.instructions` | `jai-adapter.test.ts`（「置き場・続き・端末向けの口」「記述表: jai が 3 件目に在り、会話の作り方を持ち、log… |
| CD-32 | `agents/codex/merge.ts:52`（`createCodexMerge`）、`:20`（`MISMATCH_GRACE_MS`=3000）、`:23`（`PLAN_ENTER_GRA… | 端末の列（OSC）と記録（rollout）の 2 本の事実を 1 本の `AgentEvent` 列にする reduce… | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | `agents-codex-signals.test.ts`、`agents-codex-adapter.test.ts`（reducer） |
| CD-33 | `agents/codex/signals.ts:72`（`createCodexSignals`）、`:21`（`ROLLOUT_POLL_MS`）、`:30`（`isNoticeText`） | CD-08 の細部。記録の探し方・知らせの届きの確かめ | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | `agents-codex-signals.test.ts`、`agents-codex-delivery.test.ts`、`codex-… |
| CD-34 | `agents/codex/launch.ts:14`（`buildCodexArgs`）、`:17`（`buildCodexLaunch`）、`mcp.ts:12`（`toCodexMcp`） | codex の起動。実体は agent-bridge の `plugins/codex/tui`（`createCode… | 置き換えの対象外: 端末（pty）の道（§6）。会話の道の I/F の対象外 | — | `agents-codex-adapter.test.ts`、`named-agents-launch.test.ts`（既定は 1 byt… |
| CD-35 | `agents/codex/conversation.ts:40`（`createCodexConversation`）、`:22`（`codexLaunchTrust`）、`:16`（`codexH… | codex の会話の道。agent-bridge の `startInteractive`（app-server）に、T… | I/F: `startSession`（各 agent の工場・SDK・子 process は向こう側） | agent 名ごとの工場 → `agentId` | 未確認 |
| CD-36 | `agent-delete-handover.ts:153`（`migrateRow`）、`:203`（`moveRow`）、`:227`（`noteOldConversation`）、`:253`（… | 削除の引き継ぎの記録の書き換え（純関数）。旧い `conversationId` を `previousSessions… | 置き換えの対象外: agent 定義の削除・移行の記録の整合（§2.9） | — | 表 B の CD-17 |
| CD-37 | `agent-home-switch.ts:22`（`sanitizeClaudeSettings`）、`:103`（`stripOauthToken`）、`:241`（`copyCodexHome`… | 端末側のログイン（terminal）から Center 専用の置き場（own）へ切り替える時の複製。claude: se… | Bantou が持つ: Bantou が持つ（agent の置き場 `CredentialRef.home` への書き込み・移行。§2.3.5） | — | `agent-home-switch.test.ts`、`codex-config-sanitize.test.ts`、`codex-cop… |
| CD-38 | `agent-auth.ts:95`（`createAgentAuthState`）、`:43`（`AgentAuthState` の操作） | login の状態の導出。`probe`（agent-login の確認）の結果・会話の認証失敗の印・login の進行… | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | `agent-auth.test.ts`（直接。題 14 本: 結果の無い行は CHECKING・確認の後に通知・60 秒以内は再確認しない… |
| CD-39 | `agent-login.ts:586`（login の起動）、`:386`（状態の確認）、`:715`（logout）、`DEFAULT_AGENT_LOGIN_TIMINGS`、`logoutAr… | 画面からの login。session に紐づかない短命の子（pipe・自分の process group・shell … | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | `agent-login.test.ts`（表 B の C-40） |
| CD-40 | `agent-credential.ts:164`（検証の流れ）、`:133`（`runChild`）、`:283`（codex の `exec` による確かめ）、`:308,:318`（`codex… | token・API key の貼り付けを検証して保存する。claude: `sk-ant-oat…`（512 文字まで）… | I/F: `verifyCredential`・`CredentialRef` | — | 利用者の貼り付け |
| CD-41 | `plugin-catalog-distribution.ts:64`（`createCenterPluginDistribution`）、`:157`（`discover`）、`:179`（`ado… | 外部 plugin の採用と更新。`pick` で版の候補を順に `kuroco.preparePlugin({sour… | 置き換えの対象外: agent の plugin の取得・採用・配置（§2.9。未決 U1） | — | `plugin-catalog-{store,admin,bootstrap,distribution,update,real-kuroco… |

### 4.5 S 行（`usage-server.md`。Server・Worker・agent-bridge）

| 行 ID | file:line | 今の目的 | 新しい I/F の受け口（区分: 受け口） | 名前での分岐の置き換え（§2.5） | 既存の test |
|---|---|---|---|---|---|
| S-01 | server/utils/bantou/worker.ts:225 `agents.registry.create(plug, agents.deps)` → `inst.start(RunReque… | worker に 1 回分の仕事（prompt）をさせ、構造化結果を得る | I/F: `runOnce` | — | server/test/.../bantou/worker.test.ts「launch の worker を起こし report（succ… |
| S-02 | worker.ts:262 `for await (ev of handle.events)` | 実行の終わりと結果（run_end）を待つ。逐次の event は読み捨て、進捗の印（tracker.touch）にだけ… | I/F: `run.ended`・`getRunResult` | — | worker-pin.test.ts「ask は session-id つきの message」等で run_end の結果が report… |
| S-03 | worker.ts:253 `onRawLine` → `rawLog`（:200） | provider の生の 1 行を log file（jsonl）に残す（調査用） | I/F: `diagnostic` event（不透明な 1 行。未決 U8） | — | worker-log-chain.test.ts「遅い書き込みでも最後の行まで file に在る」「溜まりが上限を越えたら捨て、捨てた行数を… |
| S-04 | worker.ts:246 `onSpawn`／agent-bridge `runtime/contract.ts` RunHooks | 子の pid を記録し、停止・孤児回収に使う | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | running.test.ts「setPid は起動時刻も持ち…」（記録）。onSpawn で child を差し替える所の直接の test… |
| S-05 | worker.ts:130〜146 `abort()`（:132 agentAbort.abort、:136・:142 killGroup、:146 STOP_GRACE_MS）、queue.ts:1… | cap 単位・server 停止で worker を止める | I/F: `stop`（`ownerKey` 単位） | — | abort-claude-jai.test.ts「動いている worker を止めると claude の子と孫が残らず、結果は cap へ送… |
| S-06 | worker.ts:269 `handle.close()` | 実行の後始末（子と孫を止める） | I/F: `stop`（`ownerKey` 単位） | — | agent-bridge/test/plugins/close-contract.test.ts・close-decided.test.ts… |
| S-07 | worker.ts:375 `interpretAgentResult`／`interpretClaudeResult`（result.ts:69・:77） | worker の最終出力（structuredOutput）を cap への message（質問・承認の依頼）か re… | I/F: `RunOnceRequest.outputSchema`・`RunResult.structured`（解釈は Bantou） | — | result.test.ts「interpretClaudeResult: message（ask / request_approve）は … |
| S-08 | worker.ts:357〜360 McpServerDef の組立、:363 `runPlugin` への受渡、:351 `mcpConfig`（旧形式の JSON） | worker から Bantou の MCP（bash・prepare_workspace）・追加 MCP・opensp… | I/F: `StartRequest.mcpServers`・`RunOnceRequest.mcpServers`（`McpServerDef`） | 各社の MCP の書式は向こう側 | worker.test.ts「config の extraMcp は bantou と同じ --mcp-config の JSON に入り」… |
| S-09 | worker.ts:236〜239 `permissionPolicy`、:24・:26 SERVER_ALLOWED_TOOLS／DISALLOWED | worker に許す・禁じる道具、許可の mode、sandbox を渡す | I/F: `RunOnceRequest.permissionMode`（と道具の許可の項目） | — | codex-allow.test.ts「Codex へ渡す許可は server 単位。道具ごと・* は server に畳み、重複しない」「… |
| S-10 | agents.ts:57 `makeAgentDeps.approval`（makeAgentDeps は :51） | worker では許可の問いに答えない（全て deny） | I/F: `RunOnceRequest.approval:"deny-all"` | — | approval-flow.test.ts は worker 自身の質問（cap への ask）の流れで、plugin の Approval… |
| S-11 | agents.ts:56 `credentials.resolve: async () => null` | 認証の参照を Server は持たない（CLI 側の認証に任せる） | I/F: `CredentialRef`（Server は渡さない） | — | test 無し（`resolve: async () => null` を直接確かめる test は無い。agents-probe.test… |
| S-12 | agents.ts:35〜48 `nodeCli.launch`（:37 `spawn(cmd,args,{detached:true,stdio:[pipe,pipe,ignore]})`、:44 … | plugin に「CLI を起こして stdin 書込・stdout 読取・kill・終了待ち」を貸す | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | worker-pin.test.ts・abort-claude-jai.test.ts が偽の CLI（fixtures/fake-clau… |
| S-13 | agents.ts:92〜150 `createAgentHost`（:113 probeAll、:123 `inst.probe({platform, env})`、:149 起動時 15 秒、:1… | 各 plugin が今この host で使えるか（実行 file・認証・版）を確かめ、使える物だけ cap に知らせる | I/F: `listAgents`・`listModels`（`WorkerCapabilities` の protocol は Bantou） | — | agents-probe.test.ts「起動時の probe が遅い間は『使える』と言わず server-info は止まらない」「取り直… |
| S-14 | agents.ts:154 `workerCapabilities()`／:176 `check()` | 使える plugin・model の一覧を protocol で知らせ、launch の plugin・model を起… | I/F: `listAgents`・`listModels`（`WorkerCapabilities` の protocol は Bantou） | — | agents-capabilities.test.ts「defaultModelId…」「崩れた model 1 つで能力全体が無効にならな… |
| S-15 | worker.ts:307 `modelValue`、:319 `chk.modelValue`、:231 RunRequest.modelValue | cap が選んだ model（catalogの値）を run に渡す | I/F: `listModels`（`recommended`）・`startSession`/`runOnce` の `model` | モデルの検証・既定値の補い → `ModelInfo.id`・`recommended` | agent-switch.test.ts「許可した codex の launch: 結果は 1 回、state に plugin・model… |
| S-16 | worker.ts:242 `resumeRef`／`newSessionId`、:332 `provider_session_id`（state の初期値）、:367 `pr.providerSes… | 前の会話の続きで再実行する／新しい会話 id を指定する | I/F: `RunOnceRequest.continuation` | — | worker-pin.test.ts「reply(resume) は --resume と state の session」「session… |
| S-17 | worker.ts:244 `timeoutMs` | worker 1 回の時間切れ（既定 config.session.timeoutMs） | I/F: `RunOnceRequest.timeoutMs` | — | timeoutMs を worker 経由で渡す所の test 無し。plugin 側の時間切れは agent-bridge/test/pl… |
| S-18 | worker.ts:235 `outputSchema`、:233 `instructions=WORKER_GUIDE` | worker に最終出力を JSON schema で返させる／追加指示を足す | I/F: `RunOnceRequest.outputSchema`・`instructions` | — | worker.test.ts「launch の schema…」は openspec の schema（別物）。WORKER_SCHEMA_… |
| S-19 | agents.ts:37 の env／worker.ts:232 `env`（`stripNpxEnv`・`config.session.env`・WORKER_MARK_ENV） | worker の環境変数を Server が決める | I/F: `RunOnceRequest.env` | — | child-env.test.ts「stripNpxEnv: npx が自分の起動のために入れた物は外し…」「実 npx: server の… |
| S-20 | running.ts:384 `setPid`、daemon.ts:561〜600、running.ts:276 `killWorkerGroup` | server が落ちた後に残った worker の process（と孫）を安全に止める | I/F: `reclaimOrphans({ownerKey})`・`stop` | argv の形・PID は向こう側 | running.test.ts「killWorkerGroup は detached の process group に SIGTERM、終… |
| S-21 | server/utils/bantou/claude.ts:40 `export { runClaude }`、:36 `killGroup`（:2 は共有の import） | 旧 runner の再 export と killGroup の窓口 | 置き換えの対象外: 旧 runner の再 export・killGroup の窓口（agent の実行の受け口ではない） | — | claude.test.ts「runClaude・純関数は plugin と同一の実体」「killGroup は pid 無しの子を 1 本… |
| S-22 | server/utils/bantou/catalog-prepare.ts:3（import）・:127（host 作成）・:153・:201（preparePlugin） `createKuroc… | catalog の enabled の plugin の配布物を Kuroco で用意する（実行ではなく準備） | 置き換えの対象外: agent の plugin の取得・採用・配置（§2.9。未決 U1） | — | catalog-prepare.test.ts「合う artifacts の行で準備し ready」「同じ（pluginId・版・対象・sh… |
| S-23 | agent-bridge/src/kuroco/host.ts:56 `buildKurocoOptions`／prepare.ts:24 `createKurocoPrepareHost` | Kuroco に渡す host の方針（配布元の許可・資格の解決窓口・上限） | 置き換えの対象外: agent の plugin の取得・採用・配置（§2.9。未決 U1） | — | agent-bridge/test/kuroco（host 方針・許可 origin の検査）。実行側が無い事を確かめる test は無し |
| S-24 | agent-bridge/src/runtime/registry.ts:15 `createRegistry`、runtime/guard.ts:198 `guardHandle`・:424 `gu… | plugin の共通の包み: run_end を 1 回、close 後は出さない、send の返事の順、deadlin… | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | agent-bridge/test/runtime の guard・contract（run_end を 1 回だけ出す・close 後は出… |
| S-25 | agent-bridge/src/plugins/claude/worker.ts:106 `buildClaudeArgs`、plugins/claude/run.ts:54 `spawn(clau… | `claude -p --output-format stream-json …` で 1 run。最後の result… | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/worker-argv.test.ts「argv golden: <case>」（golden/argv.json と arg… |
| S-26 | agent-bridge/src/plugins/codex/run.ts:106 `startCodexWorker`、app-server-driver.ts:113 `spawn(codex, … | `codex app-server`（JSON-RPC）で initialize→thread/start | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | S-01 の中 |
| S-27 | agent-bridge/src/plugins/jai/run.ts:**12** `startWorkerRun`、sdk-driver.ts:**89** `spawn`。分岐の詳細の行は基の差で動く（run.ts は :6 以降 +1・:67 以降 +6、sdk-driver.ts は write :124、killGroup :263〜、stdin.end :285。下の「基の差」） | JAI の SDK（動的に load）で query。許可の問いは断る | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | jai/sdk-driver.test.ts（query.ready を待つ・二重 start を送らない／resume と発言／許可の入れ… |
| S-28a | claude/plugin.ts:204 `startInteractive`→interactive.ts:73、stream-driver.ts:75 `spawn(claudePath, [--… | Claude の対話の会話の起動 | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/interactive.test.ts・interactive-contract.test.ts・interactive-su… |
| S-28b | claude/normalize.ts `createNormalizer`（interactive.ts:99・:313 が呼ぶ） | CLI の出力 1 行を共通 event（assistant_block・tool_call・tool_result・t… | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/normalize.test.ts（stream-json の行→共通 event の写し） |
| S-28c | claude/control-channel.ts `createControlChannel`・`initializeControl`（interactive.ts:330・:337） | control request（setModel・setPermissionMode・interrupt・許可の問い）の… | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/control-channel.test.ts「initialize→capabilities を覚え interrupt・s… |
| S-28d | claude/context-poll.ts:46 `createContextPoll`（interactive.ts:175） | control で context 使用量を定期に取り、context event を出す | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/context-poll.test.ts「古い呼びの答えは捨て、timeout・exited で落ちず、unsupported… |
| S-28e | claude/context-usage.ts・transcript.ts（`index.ts:16〜17` が公開するだけ。plugin 内の呼出は transcript.ts:10 が conte… | 履歴 file（~/.claude の jsonl）の読み・context 使用量の算出 | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/transcript.test.ts（履歴 jsonl の読み）。context-usage の算出単体の test は無し（… |
| S-28f | claude/auth-url.ts・hook-events.ts・reference-plugins.ts（`index.ts:2・:14・:15` の公開のみ） | login の URL 抽出・hook 事象・参照 plugin の扱い | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | claude/auth-url.test.ts（URL 抽出）・reference-plugins.test.ts。hook-events … |
| S-29a | codex/interactive.ts:73 `startInteractive`、:139 `createCodexSession`、session.ts:141、app-server-drive… | codex の対話。thread・turn・承認 | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | codex/interactive.test.ts（対話の起動・発言・承認）・send-{random,reasons,waits}.tes… |
| S-29b | codex/normalize.ts `createCodexNormalizer`（session.ts:150・:180、run.ts:133）、`codexRequestToAsk`（sessi… | app-server の通知・server request を共通 event・ask にする | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | codex の normalize 単体の test 無し。turn-ids.test.ts・turn-threads.test.ts が通… |
| S-29c | codex/rollout-file.ts・rollout.ts・resume.ts:2（`findRollout`）、past-notice.ts:7 | rollout（履歴 file）の探索と過去の読み | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | codex/rollout-file.test.ts（rollout の探索・読み）・past-notice-large.test.ts（大… |
| S-30a | jai/interactive.ts:21 `startInteractive`、common.ts:95 `createJaiSession`、session.ts:107、sdk-driver.ts:**89** `spawn` | JAI の対話。実行子に query を送り続ける | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | jai/interactive-port.test.ts・session-*.test.ts・sdk-driver.test.ts |
| S-30b | jai/interactive.ts:160 `setPermissionMode`→`unsupported_operation`（:128） | 許可 mode の変更は JAI で未対応 | I/F: `capabilities.permissionModes` が空 | 許可の方式を持たない JAI → `permissionModes: []`（§2.5） | jai/interactive-port.test.ts:84「setPermissionMode が `unsupported_opera… |
| S-30c | jai/normalizer.ts・think-split.ts・context-usage.ts（SDK event→共通 event） | SDK の event・思考の分離・使用量 | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | plugins/jai-context-usage.test.ts（使用量）・jai/think-normalizer.test.ts・th… |
| S-31 | agent-bridge/src/runtime/process/{kill.ts:17 killGroup、reap.ts:27、child-stdin.ts:71}、runtime/executa… | 子の process group の停止、孤児の回収（`ps` の列挙）、stdin の書込、実行 file の版の確認 | 置き換えの対象外: PID・spawn・plugin の内部（§2.8・§2.9） | — | agent-bridge/test/runtime/process（kill・reap・child-stdin）。実行 file の版の確認… |
| S-32 | protocol/src/envelope.ts:58〜114 launch の `agentSelection`（version 1・2）・`workerArgs`、:145 `WorkerCapa… | 何の plugin・model で worker を起こすかの指定と、使える物の通知。CLI の引数・env・実行 pa… | Bantou が持つ: Bantou が持つ（launch の protocol）。`agentSelection` の中の値は `agentId`・`model` へ | — | protocol/test/compat.test.mjs（launch の新旧の読み分け）・catalog-sync.test.mjs（c… |
| S-33 | protocol/src/envelope.ts:283 `order:"stop"`、daemon.ts:203 | cap 配下の worker をまとめて止める | I/F: `stop`（`ownerKey` 単位） | — | daemon.test.ts（stop の受信→queue.stop）・queue.test.ts（stop が待ちと実行中を止める） |
| S-34 | server/bin/supervisor.mjs:162・:283・:434、bin/launcher.mjs:75 | **Server 自身**（と更新版 `npx … bantou --handoff-protocol`）を子として起動… | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | supervisor.test.ts・launcher.test.ts・handoff.test.ts・host-lock.test.ts（… |

### 4.6 U 行（`usage-clients.md`。UI・Desktop・Web・center-client）

| 行 ID | file:line | 今の目的 | 新しい I/F の受け口（区分: 受け口） | 名前での分岐の置き換え（§2.5） | 既存の test |
|---|---|---|---|---|---|
| U-01 | ui/api/conversation.ts:90（文書 :14） | 発言の送信・追加送信（busy 中は Center が queue）・添付 id を載せる | I/F: `send`（`whenBusy:"queue"`・`attachments`） | — | ui/test/conversation-attachments.test.ts（「saved ids go with the next s… |
| U-02 | ui/components/conversation/Composer.vue:440 | 再セッション（リセッション）を発言で行う | I/F: `startSession`（`continuation` 無し・`firstMessage`） | — | ui/test/conversation-input.test.ts（`resessionBlockOf` の押せない理由のみ。RESESS… |
| U-03 | ui/api/attachment.ts:25（文書 graphql-docs.ts:82） | 画像の貼付け・添付を Center に保存し path を得る | Bantou が持つ: Bantou が持つ（入力 lock・添付の検証・保存・分割。§2.9）。中の送信は `send` | — | ui/test/conversation-attachments.test.ts（保存 id の扱い・画像 URL）; web/e2e/co… |
| U-04 | center-client/src/graphql.ts:12 `MAX_GRAPHQL_BYTES` | 画像 20MB の base64 を通す上限 | Bantou が持つ: Bantou が持つ（入力 lock・添付の検証・保存・分割。§2.9）。中の送信は `send` | — | center-client/test/graphql.test.ts:92（`MAX_GRAPHQL_BYTES + 1` の本文は 413… |
| U-05 | ui/api/conversation.ts:83（文書 :13） | 逐次出力・確定済みの event を受ける（購読） | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | ui/test/conversation-store.test.ts（latest の頁→after で続きから受け重ならない・epoch … |
| U-06 | ui/api/conversation.ts:9,70-80 | 履歴の取得（頁。最新から遡る）。partial（途中の文・thinking）も返る | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | ui/test/conversation-older.test.ts（最新 40 件→上へ scroll で古い分・取得中は重ねない・省略の… |
| U-07 | ui/api/conversation.ts:36-44 `fromGql` | 逐次出力（partial の textDelta、thinking）の写し | I/F: `message.partial` | — | ui/test/conversation-thinking.test.ts（fromGql が partial の thinking を写す… |
| U-08 | ui/composables/conversationView.ts:141-171 | メッセージ確定（assistant_block を messageId:index で partial と突き合わせ、確… | I/F: `message.committed` | — | ui/test/conversation-view.test.ts（partial を 1 行に足し、確定で落とす）; real-strea… |
| U-09 | ui/composables/conversationView.ts:77-78,128,157, :558-560,650 | Tool Call と Tool Result の対（toolUseId）を 1 行にする。複数結果・`truncate… | I/F: `toolcall.started/result`・`getToolCall` | — | ui/test/conversation-tool.test.ts（call と result が 1 行・結果が無ければ running・… |
| U-10 | ui/composables/toolRun.ts:14-134,177,295-306 `groupToolRuns` | Tool Call の畳み（連続する呼出を 1 組に）、ask 等で区切る、`task`（subagent）、種類別の見… | Bantou が持つ: Bantou が持つ（tool call の畳み・見せ方。§2.9） | — | ui/test/tool-run.test.ts（連続する呼出を 1 組・assistant 文で区切る・thinking の吸収・ask … |
| U-11 | ui/api/conversation.ts:98（文書 :16） | 承認 yes/no（permission）・plan の承認・差し戻し | I/F: `ask.opened`・`answerAsk` | — | ui/test/conversation-ask.test.ts（permission の返事 allow/deny/今後も許可、plan … |
| U-12 | ui/components/conversation/AskQuestion.vue（呼出は AskCard.vue:33） | 選択型／自由記述の質問に答える | I/F: `ask.opened`・`answerAsk` | — | ui/test/conversation-ask.test.ts（question の返事: answers は 質問文→label の配列… |
| U-13 | ui/api/conversation.ts:102（文書 :17） | 開いた時に待ちの問いを引く（`pendingAsks`）。event の ask と重なる物は除く | I/F: `getRunStatus().pendingAsks` | — | ui/test/conversation-ask.test.ts（「store: 開くと pendingAsks を引き、event の a… |
| U-14 | ui/components/conversation/AskSendToMain.vue:26 | 一時チャットの許可を `answerAsk` で返す | I/F: `ask.opened`・`answerAsk` | — | web/e2e/send-to-main.shared.ts（カードを 1 回押すと main へ印つきの発言が行く・取消は何も送らない・m… |
| U-15 | ui/api/conversation.ts:94（文書 :15） | 中断（現在の turn を止める） | I/F: `interrupt` | — | web/e2e/composer-interrupt.spec.ts（待機中は押せず送らない・作業中は 1 回 interrupt・終われば… |
| U-16 | ui/api/stop-session.ts:8（文書 graphql-docs.ts:68） | 停止（handoff 無しでエージェントを止める。会話は残る） | I/F: `stop`・`timeouts.stopGraceMs` | — | ui/test/session-stop.test.ts（押せる条件・確かめ→承諾で stop・stopSession の mutation… |
| U-17 | ui/api/sessions.ts:240（文書 graphql-docs.ts:66-67） | スリープ（handoff を書いて止める。背景作業が不明なら確認） | I/F: `stop`＋Bantou の handoff。背景作業は `progress.changed`・`RunStatus.progress` | — | ui/test/sleep-button.test.ts（作業中は押せず理由・待機中は押せる）, sleep-notice.test.ts（… |
| U-18 | ui/api/sessions.ts:247 / ui/composables/useSessionBoard.ts:116-150 | 再開（起こす）。停止（sleep ではない）の session は wake が何もしないので restart する | I/F: `startSession({continuation})` | — | ui/test/wake-marks.test.ts（走行中の印・時間切れで印が外れる）; session-board-sleep-fail… |
| U-19 | ui/api/center.ts:114（文書 graphql-docs.ts:75） | 再起動（設定・ログイン後に新しい設定で起動し直す） | I/F: 操作を作らない。`stop(reason:"restart")` → `startSession`（§2.7 12・§2.9） | モデル名・mode 名 → `listModels`・`capabilities.permissionModes` | desktop/e2e/login.spec.ts（再ログインで URL→コード送信→ダイアログが閉じる）, named-agents-re… |
| U-20 | ui/api/center.ts:129（文書 graphql-docs.ts:77-81）、呼出 ui/components/SessionModelField.vue:104 | モデルの変更（保存のみ／今すぐ再起動／`interrupt` 付き）。古い Center は `_OLD`・`_INTE… | I/F: 操作を作らない。`stop(reason:"restart")` → `startSession`（§2.7 12・§2.9） | モデル名・mode 名 → `listModels`・`capabilities.permissionModes` | ui/test/session-model-text.test.ts（拒否の文・自動移行の通知・_OLD の文書に落ちる）, agent-m… |
| U-21 | ui/api/agent-options.ts:39,49（文書 graphql-docs.ts:32,38,39） | エージェントごとの設定項目（許可の方式など。`key label kind choices`）を読み、1 項目ずつ保存。… | I/F: `AgentOptionSpec`（`listAgents`）・`agentOptions` | — | ui/test/agent-options.test.ts（extraOptionsOf・optionValueMap・文書が別の問合せ）。… |
| U-22 | ui/api/agent-instructions.ts:22（文書 graphql-docs.ts:41-42） | 追加指示（エージェントごと `agentInstructions`） | I/F: `StartRequest.instructions`・`capabilities.instructions` | — | ui/test/agent-instructions.test.ts（map・patch・上限・別の問合せ）; desktop/e2e/se… |
| U-23 | ui/api/sessions.ts:263,267（文書 graphql-docs.ts:24,48,70） | セッションの設定（instructions・addDirs・outputStyle・mcpServers・memory・… | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | ui/test/session-fields-util.test.ts（Session の任意 field を全部頼む・古い center … |
| U-24 | ui/api/sessions.ts:190-209（文書 graphql-docs.ts:60-63） | セッション作成（起動はここでは別。agent / agentId / model を渡せる） | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | ui/test/add-session-target.test.ts（作成先が在るかの無効の理由のみ）; desktop/e2e/sessi… |
| U-25 | ui/api/sessions.ts:78-80（文書 graphql-docs.ts:19-28 `sessionFields`） | 状態・進捗・使用量の取得（`state activity activityAt background contextUs… | I/F: `getRunStatus`・`state.changed`・`progress.changed`・`usage.updated` | — | ui/test/session-status.test.ts（cap の 3 状態・作業中の印）, session-status-unkno… |
| U-26 | ui/api/sessions-stream.ts:35（文書 graphql-docs.ts:86-90） | 一覧の変化の通知。古い Center は `cause`・`detail` 無しの文書へ落とす | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | ui/test/sessions-stream.test.ts（detail を頼む文書で開く・detail の検証 error で det… |
| U-27 | ui/api/sessions.ts:142（文書 graphql-docs.ts:91） | turn 末の最後の発言（通知用）を受ける | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | test 無し（ui/test に sessionMessage の題は無い。web/e2e/message-drawer.spec.ts … |
| U-28 | ui/components/conversation/StatusBar.vue:3-60（`statusOf` 等 conversationInput.ts） | 状態の表示: 会話の event（`status`・`context`）を先に、無ければ Session の field… | I/F: `getRunStatus`・`state.changed`・`progress.changed`・`usage.updated` | — | ui/test/conversation-input.test.ts（status bar: event が Session の field… |
| U-29 | ui/components/ContextUsage.vue:18-49, StatusBar.vue:22-29, ui/composables/jaiContext.ts | 使用量の表示。**jai は別の形**（`jaiContextView`、percent を出さず警告も出さない） | I/F: `UsageReport`（`null`）・`capabilities.usage`・`usage.updated` | `agent === "jai"` → `capabilities.usage`（§2.5） | ui/test/jai-context.test.ts（1,000 単位の短縮・値が無ければ空・Claude/Codex の形は変えない）;… |
| U-30 | ui/composables/conversationView.ts:89,544 / toolRun.ts:54 | ターン終了（`turn_end` result=success/error/interrupted）と実行終了（`sta… | I/F: `turn.ended`・`run.ended` | — | ui/test/conversation-input.test.ts（「real sequence: status running → as… |
| U-31 | ui/api/center.ts:96,103（文書 graphql-docs.ts:71-74） | 認証: ブラウザのログイン URL を得て、コードを送る（エージェントの `/login`） | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | ui/test/login-failure.test.ts（失敗の種類は center の reason が勝ち、無い時だけ文を読む）; d… |
| U-32 | ui/composables/agentLogin.ts, agentLoginStep.ts:8-19, ui/components/AgentLoginStep.vue:51, AgentRelo… | エージェント（名前付き）単位のログインの確認・手順 | I/F: `getAuthStatus`・`beginLogin`・`submitLoginCode`・`logout`（§2.3.5） | `kind === "codex"` → `capabilities.login.kind`・`instruction.kind` | ui/test/agent-login.test.ts（終わった状態で poll を止める・間隔 1.5 秒）, agent-login-s… |
| U-33 | ui/api/approvals.ts:11-26,55（文書 ui/api/approval-docs.ts） | cap が利用者に聞く承認台帳（pending/履歴・承認・却下・取消）。エージェントの Tool 許可（U-11）とは… | Bantou が持つ: Bantou が持つ（cap の承認台帳。Tool の許可 `answerAsk` とは別系統。§2.9） | — | ui/test/approval-util.test.ts（残す物・取消を出す条件・approved を承認と書かない）; desktop/… |
| U-34 | ui/api/graphql-docs.ts:19-28 / ui/api/session-changes-util.ts / ui/composables/sessionChangesPoller.… | 変更ファイル一覧 | 置き換えの対象外: agent の実行ではない（git の差分。§2.9） | — | ui/test/session-changes-poller.test.ts（15 秒ごと・隠れている間は取らない・失敗で前の一覧を保つ）,… |
| U-35 | ui/composables/workerArgs.ts:1-37 / ui/api/graphql-docs.ts:49 | Worker（remote）に渡す追加引数 `workerArgs`（Center 全体） | Bantou が持つ: Bantou が持つ（launch の protocol。§2.9）。`workerArgs` の中身は `agentOptions` へ | `workerArgs` → `agentOptions`（§2.5。未決 U5） | ui/test/worker-args.test.ts（読込は center の 1 行・変えた時だけ保存・空は削除）。引数が claude… |
| U-36 | ui/api/graphql-docs.ts:54-56,158-159 / ui/api/remote-agents.ts / ui/api/remote-agent-docs.ts / cente… | Worker（remote）の一覧・状態・server の max_parallel・rc の状態 | Bantou が持つ: Bantou が持つ（hub・event-log・buffer・購読・一覧の通知。§2.9）。入力は `events.subscribe`・`message.*`・`turn.ended` | — | ui/test/remote-agent-text.test.ts（Center の各 state の短文・知らない state は Cen… |
| U-37 | center-client/src/mcp.ts（`center_call`、commands.ts:122-126）、tool-policy.ts | Center の MCP tool を呼ぶ（session_create/list/sleep/wake/setting… | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | center-client/test/commands.test.ts（許可表・404/400/502）, mcp.test.ts（呼出し・… |
| U-38 | center-client/src/graphql.ts:97-190（`forward`） | Web の relay: 許可表・Center 専用設定の拒否・秘密の伏せ・SSE の転送 | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | center-client/test/graphql.test.ts（forward の転送・413 等）, graphql-guard.t… |
| U-39 | desktop/src-tauri/src/center_graphql.rs:135（fetch_graphql）, :396, :805 | Desktop の GraphQL 中継（Rust。購読は task で流す） | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | Rust: center_graphql.rs の #[cfg(test)]（401 で新しい key を 1 度だけ再送・redirect… |
| U-40 | ui/composables/toolRun.ts:295-306, ui/components/conversation/ToolCall.vue | Tool 名（command/read/edit/search/web/subagent）で見せ方を変える | I/F: `ToolCallRecord.kind` | tool 名での見せ方 → `ToolCallRecord.kind`（§2.5） | ui/test/conversation-tool.test.ts（「one-line summary: Bash, Read, Edit,… |
| U-41 | ui/components/ContextUsage.vue:18-49, SessionBar.vue:50, StatusBar.vue:22, ui/composables/jaiContext… | `agent === "jai"` の分岐（使用量の見せ方） | I/F: `UsageReport`（`null`）・`capabilities.usage`・`usage.updated` | `agent === "jai"` → `capabilities.usage`（§2.5） | ui/test/jai-context.test.ts（U-29 と同じ）。`agent === "jai"` の分岐（ContextUsa… |
| U-42 | ui/composables/agentLoginStep.ts:8,19, AgentLoginStep.vue:51 | `kind === "codex"` のログイン手順 | I/F: `capabilities.login.kind`・`beginLogin` | `kind === "codex"` → 同左（§2.5） | ui/test/agent-login-step.test.ts（「what to paste; codex says the API ke… |
| U-43 | ui/composables/agentView.ts:6,26,53,183, namedAgents.ts:9, tempChat.ts:22, conversationAsk.ts:123-12… | 既定 `claude`、表示名（Claude/Codex/JAI）、model の例文、一時チャットは claude の… | Bantou が持つ: Bantou が持つ（session の設定・agentId の既定と表示名。§2.9）。次の `startSession` に渡す | `DEFAULT_AGENT`・`agentOf` の既定 → Bantou の設定（§2.5） | ui/test/agent-view.test.ts（選択肢が在る時だけ picker・capabilities の無い agent は使え… |
| U-44 | ui/api/agent-plugin-docs.ts:4-9 / ui/api/agent-plugins.ts / center-client/src/agent-plugins.ts / ui/… | エージェントのプラグイン（catalog・追加・有効化・削除・実行方式）の管理 | 置き換えの対象外: agent の plugin の取得・採用・配置（§2.9。未決 U1） | — | ui/test/agent-plugins.test.ts（文書が center-client と同じ文・一覧に id/enabled/so… |
| U-45 | desktop/src-tauri/src/center.rs:706（`cmd.spawn()`）, :725-843 | Center の sidecar を spawn し、終了を監視して再起動（エージェントではない） | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | Rust: center.rs の #[cfg(test)]（題は start_own_when_gone の猶予等を確認。再起動の間隔・世… |
| U-46 | desktop/src-tauri/src/attachment.rs:17,137,181,188（`UPLOAD_TIMEOUT` 120 秒、`session_attach_paths`・`se… | 画像（drop した path・file dialog）を Center の `POST /sessions/<name… | Bantou が持つ: Bantou が持つ（入力 lock・添付の検証・保存・分割。§2.9）。中の送信は `send` | — | Rust: attachment.rs の test（4 型の判別・20MB 境界・outcome が添付 id を持つ・URL は MCP… |
| U-47 | center-client/src/events.ts:21（`READ_TIMEOUT_MS` 45 秒）, :250-257 `toMessage`, :294 `subscribeMessage… | Center の `sessions` event と `session-message` event（session … | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | center-client/test/events.test.ts（`toMessage` が session/text/at を読み不正は… |
| U-48 | web/server/api/sessions/[name]/attachments.post.ts, attachments/uploads.post.ts, uploads/[id]/parts/… | 画像の添付を分割で受け、Center の `attachments` へ渡す／保存した画像を返す | Bantou が持つ: Bantou が持つ（入力 lock・添付の検証・保存・分割。§2.9）。中の送信は `send` | — | web/e2e の添付系（composer-image-input.shared.ts, composer-large-images.spe… |
| U-49 | desktop/src-tauri/src/center.rs:44（`STOP_GRACE` 15 秒）, :679（`CommandChild::kill()` = SIGKILL）, :960（… | Center の sidecar を SIGTERM し、15 秒待って kill。エージェントを直接止める操作ではない… | 置き換えの対象外: agent の実行ではない（Server/Center/Desktop/Web の自身の process・中継。§2.9） | — | Rust: center.rs の test 群（停止の猶予・再起動間隔の題は未確認） |

### 4.7 X 行（`usage-coverage.md`。漏れの行）

| 行 ID | file:line | 今の目的 | 新しい I/F の受け口（区分: 受け口） | 名前での分岐の置き換え（§2.5） | 既存の test |
|---|---|---|---|---|---|
| X-01 | `temp/tool-gate.ts:101`（`handleGate`、`judgeTool`）、`temp/gate-hook.ts:20`（`runTempGateHook`、`GATE_TIM… | 一時チャットのエージェントが道具を使う前に allow / deny / ask を決める（BantouAgent の「… | I/F: `ask.opened`・`startSession({tempChat:{toolPolicy}})`（道具の判定。§2.8 一時チャット） | — | `temp-gate.test.ts`、`temp-bash-policy*.test.ts`、`temp-path-policy.test… |
| X-02 | `temp/temp-registry.ts:172`（close の `p.stop()`→kill）、`:238-245`、`reapStaleTemps`（`daemon.ts:354`）、`t… | 一時チャットのエージェントの停止（timeout 後に kill）、前の center が残した孤児の回収（記録の pi… | I/F: `reclaimOrphans({ownerKey})`・`stop` | argv の形・PID は向こう側 | `temp-registry.test.ts`、`temp-lifetime.test.ts`、`temp-daemon.test.ts`、… |
| X-03 | `cli.ts:36-47`（`status-line`・`hook`）、`status-line.ts` の `runStatusLine`・`runHook` | claude の状態・hook の通知を stdin の JSON で受け、center へ POST する（C-32・… | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | `status-line.test.ts` |
| X-04 | `cli.ts`（`jai-session` の分岐。「JAI の会話 1 件の子 process。center が子として起動」） | JAI の会話の実行子の入口 | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | 未確認（C-13・S-27 と同じ実体の入口。重複かもしれない） |
| X-05 | `path-env.ts:29`（`defaultPathResolveDeps.exec` = `execFile`）、`:93`（`resolveSessionPath`）、`daemon.ts:… | エージェントの CLI を探す PATH を、login shell（上限 `PATH_LOGIN_SHELL_TIME… | Bantou が持つ: Bantou が持つ（daemon の PATH の決め方。`available` の前提） | — | `path-env.test.ts` |
| X-06 | `agent-bridge/src/plugins/jai/auth-options.ts:6`（`jaiAuthOptions`）、`named.ts:10`（`jaiDefaultDir`）、`p… | JAI の認証 config（`$XDG_CONFIG_HOME` か `~/.config` の `jai-tui/c… | 置き換えの対象外: plugin の内側（OSC・rollout・hook・実行子の入口・認証 config）。利用側に出さない（§2.9） | — | 未確認 |

### 4.8 件数と受け口無し

| 行 | 計 | I/F | Bantou が持つ | 置き換えの対象外 | 受け口無し |
|---|---|---|---|---|---|
| C | 71 | 45 | 16 | 9 | 1 |
| CD | 41 | 21 | 3 | 17 | 0 |
| S | 43 | 20 | 1 | 22 | 0 |
| U | 49 | 26 | 15 | 8 | 0 |
| X | 6 | 2 | 1 | 3 | 0 |
| 計 | 210 | 114 | 36 | 59 | 1 |

**受け口無し（§2 を直す候補。§4 では直さない）**

| 行 | 内容 | 候補 |
|---|---|---|
| C-52 | codex の起動前の関門（信頼設定。`descriptorOf(...).launchTrust`）。§2 に「起動前に利用者の同意・信頼設定が要る」を表す所が無い | `capabilities` に `launchTrust` を足すか、`startSession` の `AgentError(kind:"needs_trust")`＋解消の操作（作業 3 の再検討） |

**判定が弱い行（受け口はあるが、細部が §2 に書かれていない）**: C-59g（設定項目の可否）・S-09（道具の許可の項目。`RunOnceRequest` に `permissionMode` はあるが allow/deny の道具の一覧の項目は無い）・U-27（turn 末の最後の発言を `turn.ended` が運ぶか）・CD-26（名前つき agent の置き場の記述）。棚卸しの深さ（「未確認」「題のみ」）に依存する。

## 5 既存互換の受入条件

「既存の利用者向けの機能と挙動が、BantouAgent 経由でも同じに動く」事を、観測できる形で書く。**確かめ方**は、基 `25e5bc88` に在る test の名前（`packages/` の下。`c:` = `center/test/`、`s:` = `server/test/server/utils/bantou/`、`b:` = `agent-bridge/test/`、`u:` = `ui/test/`、`web:` = `web/e2e/`、`dsk:` = `desktop/e2e/`）。**新しく要る test**は、BantouAgent 経由に切り替える作業の中で足す（名前は仮）。

進め方の約束:
- 「既存の test が、BantouAgent 経由に切り替えた後も、期待値を変えずに通る」事が基本の条件。期待値を変えないと通らない test が出たら、挙動が変わった印なので、変えずに原因を直す（文書か実装）。
- 「新しい test」は、既存の test が agent の実物（CLI・SDK）に結びついていて、契約の観点で見えない所に足す。

### 5.1 #103 の完了条件

| # | 条件 | 観測の仕方 | 確かめ方（既存） | 新しく要る test |
|---|---|---|---|---|
| A1 | **同じ操作でエージェントを差し替えられる** | 同じ利用コード（`startSession`・`send`・`answerAsk`・`stop`、`runOnce`）で、`agentId` だけ変えて claude・codex・JAI（と試験用の dummy）が動く。利用側に agent の名前による分岐が無い | `b:runtime/contract.test.ts`・`b:runtime/guard-contract.test.ts`（plugin の共通の契約試験）、`c:conversation-parity.test.ts`・`c:conversation-parity-w137.test.ts`（agent 間の同じ動き） | **N1** BantouAgent の契約試験: dummy の agent 2 種に、同一の script（起動 → 送信 → 質問 → 中断 → 停止 → 再起動）を流し、`AgentEvent` の列が同じ形になる。**N2** 名前の分岐の検査: Center・Server の利用側の src に、`agentId`・agent の名前の文字での分岐（`isClaudeKind`・`=== "jai"` 等。§2.5 の表）が残っていない事を検査する（grep の test） |
| A2 | **未対応は契約で明示し、値を捏造しない** | 能力が false の操作は `AgentError(kind:"unsupported")`。測れない値は `null`（0・空で代用しない）。画面は「この agent では使えない」を出す | `c:jai-context-usage.test.ts`・`b:plugins/jai-context-usage.test.ts`（JAI は窓・割合が `null`）、`s:agents-capabilities.test.ts`（許可の方式を持たない JAI。`permissionModes` が空）、`c:agent-model.test.ts` | **N3** 能力 × 操作の表の test: 各能力が false の時、対応する操作が `unsupported` を投げ、event・戻りに偽の値が出ない（`usage.percent`・`history.source:"none"`・`structuredOutput:false` ほか §3.3） |
| A3 | **既存のセッション・設定・履歴の意味を保つ** | 前の版が書いた記録・設定を読ませ、BantouAgent 経由でも、起動の入力（モデル・許可の方式・追加指示・addDirs・MCP・output style・`continuation`）が同じになり、会話が続く。`workerArgs` は `agentOptions` に読み替わり、同じ引数が worker の claude に渡る | `c:conversation-migrate-e1.test.ts`・`c:conversation-migrate-e1d.test.ts`（記録の引継ぎ）、`c:conversation-history-import-e1b.test.ts`、`c:session-model-restore.test.ts`、`c:worker-args.test.ts`、`s:prev-version-compat.test.ts`・`s:state-prev-compat.test.ts`・`s:pending-prev-compat.test.ts` | **N4** 設定の読み替えの test: 旧い設定（`workerArgs` の文字・`sessions.json`・`agent-sessions.json`・`agent` 欄の無い記録）から作る `StartRequest`・`RunOnceRequest` が、旧い起動の引数の組み立てと意味で一致する（golden 比較。`c:` の既存 golden の流儀）。**N5** `sessionKey` の不変の id: 改名しても同じ鍵で二重起動が断られ、孤児の回収が効く（決め U2） |

### 5.2 対話（Center・UI）

| # | 機能・挙動 | 観測の仕方 | 確かめ方（既存） | 新しく要る test |
|---|---|---|---|---|
| B1 | **起動・二重起動の防止・孤児の回収**。会話の道で全ての起動が通る（pty の道は使わない。U10） | 起動で ready になる。同じ session は 2 つ目の起動を断る。前の process の孤児が start の前に止まる | `c:conversation-launch-gate.test.ts`・`c:conversation-launch-race.test.ts`・`c:conversation-process-guard.test.ts`・`c:rc-orphan.test.ts`・`c:reap.test.ts`・`c:remote-control-conversation-launch.test.ts` | — |
| B2 | **送信・追加送信・最初の発言・添付** | 発言が agent に届く。busy 中は次の turn の頭に入る。引継ぎ本文が最初の発言になる。画像・file が path で渡る | `c:conversation-send-result.test.ts`・`c:conversation-first-message-b12.test.ts`・`c:conversation-attachments-b14.test.ts`・`c:conversation-undelivered-o1.test.ts`、`u:conversation-attachments.test.ts`・`u:conversation-input.test.ts`、`web:composer-image-input.spec.ts`・`web:conversation-message-images.spec.ts` | — |
| B3 | **逐次出力・確定・履歴の配信**（hub の `seq`・buffer・再同期） | 逐次の文字と確定の発言が、今と同じ順・同じ内容で画面に出る | `c:conversation-hub.test.ts`・`c:conversation-event-log.test.ts`・`c:conversation-agent-events.test.ts`・`c:conversation-agent-events-supervisor.test.ts`・`c:conversation-buffer-budget.test.ts`、`web:phone-conversation-session.spec.ts`、`dsk:conversation-session.spec.ts` | **N6** `AgentEvent` → hub の event の写しの test（`message.partial`・`message.committed`・`turn.*`・`run.restarted`・自発の turn）。今の `agent-events.ts` の写しと同じ出力になる |
| B4 | **Tool Call と結果（1 call に最大 1 結果）・畳み・中断** | 結果の無い call は中断で閉じる。2 つ目の結果は捨てて `notice`。畳んだ表示（種類ごとの要約）が今と同じ | `c:conversation-interrupted-turn-e3.test.ts`・`c:conversation-close-frames.test.ts`・`c:conversation-self-turn-e2.test.ts`・`c:conversation-peer-turn.test.ts`、`u:tool-run.test.ts`（種類の分類・要約） | **N7** `toolcall.result` の重複と `interrupted` の契約試験（§2.4 の約束）。**N8** 種類と対象の写し（決め U11・未決 U13）: 8 種の kind と、1 行の対象が、今の `toolRun.ts` と同じになる（claude・codex・JAI の道具の実例で） |
| B5 | **Tool の許可・質問・計画の確認**（先着で解く） | 許可（allow/deny）、選択型の質問、計画の確認を画面から答えられ、2 つ目の返事は `already_resolved`。cap の承認台帳は別系統のまま | `c:conversation-ask-broker.test.ts`・`c:conversation-ask-order.test.ts`・`c:conversation-approval-renotice-b18.test.ts`、`u:conversation-ask.test.ts`、`b:runtime/guard-ask-order.test.ts`、`dsk:approval.spec.ts` | **N9** `answerAsk` の契約試験: `answers[問いの文] = string[]` が claude には `", "` 繋ぎ、codex には配列で届く（決め U6） |
| B6 | **中断・停止（猶予）** | 中断で turn だけ止まり run は続く。停止は終端 event を読み切るまで待つ | `c:conversation-interrupt-states.test.ts`・`c:conversation-stop-grace.test.ts`、`b:plugins/close-contract.test.ts`・`b:runtime/guard-close.test.ts` | — |
| B7 | **再開・リセッション・セッションの管理** | 続きから起動できる。リセッションは新しい会話に引継ぎ本文を渡し、区切りが画面に出る。眠り・起床・改名・削除が今と同じ | `c:conversation-resession-b13.test.ts`・`c:resession.test.ts`・`c:conversation-session-mgmt-e2.test.ts`・`c:conversation-codex-sessions-x4.test.ts`、`web:resession-button.spec.ts`・`web:session-wake.spec.ts`・`dsk:session-sleep.spec.ts`・`dsk:session-rename.spec.ts` | — |
| B8 | **モデル・許可の方式・追加指示の変更が次の起動で効く**（会話を保った再起動 = `stop` + `startSession({continuation})`。決め U3） | 設定を変えると、会話を保ったまま新しい設定で起き直す。JAI の追加指示も同じ（#94） | `c:conversation-model-restart-e2.test.ts`・`c:agent-instructions.test.ts`・`c:session-model-restore-reason.test.ts`、`b:plugins/jai/session-restart-ask.test.ts`、`web:session-model.spec.ts`・`web:session-model-pick.spec.ts`・`dsk:session-instructions.spec.ts`・`dsk:session-model.spec.ts` | **N10** `restartKeepsConversation` が false の agent で、再起動で会話が切れる事が画面に出る（今の挙動の確認を含む） |
| B9 | **状態・進捗（background 数）・使用量** | 状態（starting/ready/busy/stopped/failed）の写しが今と同じ。使用量は turn の終わりの後に更新され、JAI は割合なし。モデルが変わると古い値を見せない | `c:context-usage.test.ts`・`c:conversation-context-poll.test.ts`・`c:jai-context-usage.test.ts`・`c:conversation-background-count-e2.test.ts`、`b:plugins/claude/context-poll.test.ts`・`b:plugins/jai/usage-wiring.test.ts`、`dsk:context-usage.spec.ts`・`dsk:session-activity.spec.ts` | **N11** `usage.updated` の契約試験: 古い `runId` の遅れた値を捨てる。`model` が変わると前の値を出さない（決め U12） |
| B10 | **知らせ（messenger・center の知らせ）の差し込みと届いた確認** | 起きている session には `send` で入る。身代わり（codex・JAI）は起こして渡す。記録に無ければ渡し直し、`unknown` の時は入れ直さず記録で確かめる | `c:conversation-notice-wiring.test.ts`・`c:conversation-notice-ready-e2.test.ts`・`c:conversation-notice-restore-e2.test.ts`・`c:notice-delivery-*.test.ts`・`c:claude-notice-*.test.ts`・`c:agents-codex-notice.test.ts`・`c:held-notice-wake.test.ts`・`c:notice-restore.test.ts` | **N12** `notice.inSession` による MCP の付け外し: `false` の agent に `bantou-messenger` を付けない（今の `JAI_EXCLUDED_MCP` と同じ。決め U7） |
| B11 | **前の会話の取り込み**（`readHistory`） | 前の会話の発言・画像・tool call が、今と同じ形で画面に出る | `c:conversation-history-import-e1b.test.ts`・`c:conversation-history-images-k1.test.ts`・`c:conversation-history-sent-m1.test.ts`、`u:conversation-history-k1.test.ts` | **N13** `readHistory` が返す `AgentEvent` 列を hub に積んだ結果が、今の取り込みの結果と一致する（決め U4） |
| B12 | **一時チャット**（読み取り中心。許可の判定は画面に出さず、ask だけ出す） | 道具の allow/deny/ask が今と同じ。claude 以外は能力で無効 | `c:temp-launch.test.ts`・`c:temp-bash-policy*.test.ts`・`c:temp-path-policy.test.ts`・`c:temp-tools.test.ts`・`c:temp-gate.test.ts`、`web:pc-temp-chat.spec.ts`・`web:phone-temp-chat.spec.ts` | — |
| B13 | **能力・可用性・restore** | 使えない agent は起こさず理由を出す。claude 系は使えるか調べず起こす（決め U9）。モデル一覧・既定値が今と同じ | `c:agents-registry-probe.test.ts`・`c:agents-registry-list-wait.test.ts`・`c:restore-failed-record.test.ts`・`c:restore-bringup-event.test.ts`・`c:agent-default-model.test.ts`・`c:agent-catalog-refresh.test.ts`、`s:agents-probe.test.ts`・`s:agents-capabilities.test.ts` | **N14** `capabilities.restore.wakeWithoutAvailability` による restore の分岐: claude 系 = `true` で `available` が false でも起こす。他は起こさない。能力の値を書き換えると挙動が変わる事（名前の分岐が残っていない確認） |
| B14 | **認証（login・credential）** | login の手順（url・device-code）と credential の確認・外しが、今と同じ | `c:agent-login.test.ts`・`c:agent-auth.test.ts`・`c:agent-credential.test.ts`・`c:agent-home-switch.test.ts`、`dsk:login.spec.ts`・`dsk:named-agents-login.spec.ts`・`dsk:named-agents-credential.spec.ts`・`dsk:named-agents-relogin.spec.ts` | — |
| B15 | **agent の切替・削除の引継ぎ** | 切替・削除で、セッションの記録と会話が今と同じ扱い | `c:agent-delete-handover*.test.ts`、`s:agent-switch.test.ts`・`s:agent-switch-more.test.ts`、`dsk:agent-delete.spec.ts`・`dsk:session-agent.spec.ts` | — |

### 5.3 Worker（Server）

| # | 機能・挙動 | 観測の仕方 | 確かめ方（既存） | 新しく要る test |
|---|---|---|---|---|
| C1 | **1 回の実行と結果**（構造化結果・最終の発言・`continuation`） | 依頼 → 実行 → 結果の保存が今と同じ。reply の起こし直しで続きから動く | `s:worker.test.ts`・`s:result.test.ts`・`s:queue.test.ts`・`s:retry-limit.test.ts`・`s:worker-pin.test.ts`、`b:plugins/claude/worker.test.ts`・`b:plugins/claude/worker-parity.test.ts` | — |
| C2 | **許可は全て deny・MCP・許可の方式・追加指示** | Worker は許可の問いに全て deny。追加 MCP・許可の方式・system の追加指示が今と同じ | `s:approval-flow.test.ts`・`s:extra-mcp.test.ts`・`s:codex-allow.test.ts`・`s:claude.test.ts`・`c:worker-args.test.ts` | **N15** `workerArgs` → `agentOptions` の移行（N4）で、worker の claude の引数が同じになる（`b:plugins/claude/worker-argv.test.ts` の期待値を変えない） |
| C3 | **中断・停止・孤児・進捗の印** | 停止で子と孫まで止まる。再起動で孤児が回収される。逐次の中身を使わず進捗の印だけ使う | `s:abort-claude-jai.test.ts`・`s:agent-abort.test.ts`・`s:orphan-agents.test.ts`・`s:supervisor.test.ts`・`s:tracker.test.ts`・`s:running.test.ts` | — |
| C4 | **生ログ**（決め U8） | 調査用の jsonl に、今と同じ行が残る。内容は解釈されない | `s:worker-log-chain.test.ts` | **N16** `diagnostic` event の列から jsonl を作り、今の行と同じになる |

### 5.4 通しの確認

| # | 条件 | 確かめ方 |
|---|---|---|
| D1 | 画面の通し（作成 → 起動 → 発言 → 質問 → 中断 → 再起動 → 停止）が、BantouAgent 経由でも、期待値を変えずに通る | `dsk:conversation-session.spec.ts`・`web:phone-conversation-session.spec.ts`・`web:session-list.spec.ts`・`dsk:session-add.spec.ts`。新しく **N17**: 同じ通しを、claude・codex・JAI の dummy で 1 つずつ流す（A1 の画面版） |
| D2 | 利用者向けの API（GraphQL・MCP の tool）の戻りの形が変わらない | `c:graphql-conversation.test.ts`・`c:graphql-conversation-c2.test.ts`・`c:graphql-conversation-c3.test.ts`・`c:graphql-conversation-c4.test.ts`・`c:conversation-types.test.ts` |
| D3 | 古い client・古い版の記録との互換 | `s:protocol-compat.test.ts`・`s:prev-version-compat.test.ts`、`c:conversation-parity.test.ts`、`web:released-center.spec.ts`・`dsk:released-center.spec.ts` |

### 5.5 件数と新しく要る test の一覧

- 条件: 25 件（A: 3、B: 15、C: 4、D: 3。A1〜A3 は #103 の完了条件）。全ての条件に既存の test を 1 つ以上挙げた。既存の test だけでは足りない所が、下の新しい test。
- 新しく要る test: **17 件**

| 番号 | 内容 | 条件 |
|---|---|---|
| N1 | 契約試験: dummy の agent 2 種に同一の script を流し、`AgentEvent` の列が同じ形になる | A1 |
| N2 | 利用側に agent の名前の分岐が残っていない事の検査（grep） | A1 |
| N3 | 能力 × 操作の表: 能力 false の操作は `unsupported`、値は `null` | A2 |
| N4 | 旧い設定・記録から作る起動の入力が、旧い起動と意味で一致する（golden） | A3 |
| N5 | `sessionKey` が改名で変わらず、二重起動の防止・孤児の回収が効く | A3 |
| N6 | `AgentEvent` → hub の event の写し | B3 |
| N7 | `toolcall.result` の重複と `interrupted` の契約 | B4 |
| N8 | `kind` と対象の写し（claude・codex・JAI の道具の実例） | B4 |
| N9 | `answerAsk` の `answers` が agent ごとの形で届く | B5 |
| N10 | `restartKeepsConversation: false` の再起動で、会話が切れる事を画面に出す | B8 |
| N11 | `usage.updated` の古い `runId`・変わったモデルの値を捨てる | B9 |
| N12 | `notice.inSession` が false の agent に messenger の MCP を付けない | B10 |
| N13 | `readHistory` の `AgentEvent` 列と、今の取り込みの結果が一致する | B11 |
| N14 | `restore.wakeWithoutAvailability` による restore の分岐 | B13 |
| N15 | `workerArgs` → `agentOptions` で worker の引数が同じ | C2 |
| N16 | `diagnostic` event から jsonl を作り、今の行と同じになる | C4 |
| N17 | 画面の通しを、agent 3 種の dummy で流す | D1 |

- 表の `*` は、同じ名前の始まりの test を全て指す（`c:notice-delivery-*.test.ts` など）。
- この節の test 名は基 `25e5bc88` の一覧から拾った名前。中身は 1 件ずつ読んでいない（期待値が条件を満たすかの確認は、切り替えの作業で行う）。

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

確認: `remote-control.ts` の `launch` は起動せず error にするだけで、呼び手は `start` の 1 行だけ（基 `25e5bc88`）。経路の全部と根拠は §7.1 の U10。コードの実行での確認はしていない。

---

## 7 決めと未決

番号（U1〜）は 103-IF-W1 で付けた物。根拠の `file:行` は基 `25e5bc88`（`origin/develop`）の実物。

### 7.1 決め

**bantou-cap が決めた物**（U1〜U5・U8・U9。§2・§3 は、これに合わせて直してある）:

| 番号 | 決め | 文書の反映先 |
|---|---|---|
| U1 | plugin の取得・配置・カタログの採用は BantouAgent に入れない。Bantou のカタログ機能が持つ | §2.9 |
| U2 | `sessionKey` は不変の id。セッションの名前は改名があるので鍵にしない | §2.1 |
| U3 | 会話を保った再起動は `stop(reason:"restart")` と `startSession({continuation})` の組み合わせ。新しい操作は作らない | §2.7 の 12〜12c、§3.1 |
| U4 | `readHistory` は共通の `AgentEvent` 列で返す | §2.3.4 |
| U5 | `workerArgs`（生の CLI 引数）は `agentOptions` に置き換える。**既存の設定は移行で読み替え、意味を保つ** | §2.5、§2.3.2（`RunOnceRequest.agentOptions`）、§5 の A3 |
| U8 | Worker の生ログは `diagnostic` event（解釈しない文字列、記録の為だけ）で残す | §2.4.2、§2.8 |
| U9 | restore で claude だけを無条件に起こす特例は、能力の値 `capabilities.restore.wakeWithoutAvailability` に置き換える。今の挙動は保つ（claude 系 = `true`、他 = `false`） | §2.3.1、§2.5 |

**実物のコードを読んで決めた物**（U6・U7・U10・U11・U12）:

**U6. 自由記述の質問の運び方 → 型を足さない。`answers[問いの文] = string[]` のまま。`freeText` は全 agent で `false`（今の画面に自由記述の欄は無い）**
- 根拠:
  - 画面の質問は選択肢の釦だけ。`AskQuestion.vue:22,29`（`v-for` で質問と選択肢を出す。入力欄の要素は無い）。
  - 返事は「質問の文 → 選んだ label の配列」。`conversationAsk.ts:90`（`questionsComplete` は全質問に 1 つ以上の選択を要求）、`:98`（`questionReply`。`answers[q.question] = [...選んだ label]`）。
  - Center は配列を保ち（`ask-broker.ts:42` の `ASK_ANSWER_LISTS`）、claude へは `", "` で繋いだ文字にして渡す（`ask-broker.ts:192-201`）。
- 帰結: 案 B（`{kind:"text"}` を足す）は、現行に無い機能を契約に先に入れる事になるので採らない。自由記述の欄を画面に足す時は、`ask.opened` の `freeText: true` と、`answers` の値に文字を入れる形（案 A）で受ける。今の挙動は変わらない。

**U7. 知らせの届き方と身代わり（stand-in）の能力の扱い → `send` に一本化。届いたかは `message.delivered` と記録の照合。`messenger` の 2 値は `capabilities.notice.inSession`（boolean）に写す。`whileBusy` は能力から外す**
- 根拠:
  - 会話の道の知らせは `send` で渡し、`running`（`ready`/`busy` で入力 lock が無い）の時だけ入れる。`conversation-notice.ts:21`（`running`）、`:38`（`enqueue`）。端末の受け口は使わない。
  - 届いたかは、会話の記録に同じ文の `user_message` が在るかで確かめる。`conversation-notice.ts:44`（`alreadyDelivered`）。無ければ渡し直す。これが契約の `message.delivered`（`delivered|queued|unknown`）と、`unknown` の時の「記録で確かめる」に当たる。
  - `messenger` は agent の「記述表」の値で、`in-session`（claude。session の中の messenger MCP が受ける）と `stand-in`（codex・JAI。Center の身代わりが受ける）の 2 値。`agents/types.ts:25-28`、`agents/claude/adapter.ts:23`、`agents/codex/adapter.ts:25`、`agents/jai/adapter.ts:19`、Center が読む所 `daemon.ts:339`。
  - この値が起動に効くのは、MCP の付け外し。JAI は `bantou-messenger` を付けない（`agents/jai/launch.ts:14` の `JAI_EXCLUDED_MCP`、`:53` で除く）。つまり「session の中で messenger を受けられるか」は agent の能力で、Bantou が `mcpServers` を組む時に問い合わせる物。
  - 身代わりの起こし方（`wakeOnHeld`、`conversation-notice.ts:37` → `stand-in-bridge.ts:40` の `wakeOnHeldPolicy`）は Bantou の身代わりの方針で、BantouAgent の外。
  - 「busy 中に入れる／断る」を能力で表す必要は、今の挙動に無い（`running` が `busy` も含めて `send` に渡す。busy 中の扱いは `send` の `whenBusy`）。よって `whileBusy` は能力から外した（§2.3.1）。
- 案 B（`enqueueNotice` を別の操作）は採らない。会話の道は既に `send` に一本化済み。

**U10. pty の道 → 使われていない。「置き換えの対象外」を確定する**
- 根拠（起動する経路を全部たどった）:
  - pty の道の起動は `remote-control.ts` の `launch` ただ 1 つ（`remote-control.ts:603`）。その本体は、起動せず `state = "error"`・`lastError = "端末の道は 0.1.102 で無くなった"` にして返すだけ（`:605-610`）。pty を起こす行は無い。
  - `launch` の呼び手は `start` の 1 行（`remote-control.ts:641`）だけ。`start` の呼び手は、`sessions.ts:878`（端末の道の session）・`:1429`（`startGuarded`）・`:2305`・`:3409` と `tools.ts:337`。いずれも `supervisor.start` に着き、同じ `launch` で error になる。
  - `sessions.ts:873-878`: 会話の道に出来る session（`conv`（`:500`）かつ能力 `conversation === true`、端末が動いていない物）は会話の道へ移す。移せない物だけが `t.start`（= 上の error）に着く。
  - 生き残る参照: `sessions.ts:1496` の `wrapper: true` は渡されるが、`launch` が読まない。
- 帰結: §6 の判断を確定する。ただし `remote-control.ts` の他の部分（`RcStatus`・孤児の回収・`add`/`remove`）は、セッションの登録と状態に今も使われている。**§6 の表の「対象外」は pty の起動・入力の部分だけで、`remote-control.ts` の全体を消す話ではない。**
- 実行での確認はしていない（コードの読みだけ）。受入条件 B1 で、会話の道で全ての起動が通る事を確かめる。

**U11. `ToolCallRecord.kind` の語彙 → 8 種: `command | read | edit | search | web | subagent | mcp | other`（`mcp` を足す）**
- 根拠: 今の画面の分類は `ToolKind = "command" | "read" | "edit" | "search" | "web" | "subagent" | "mcp" | "other"`（`toolRun.ts:200`）。道具の名前から決め（`:202-220` の `KIND_OF` と `toolKindOf`）、`mcp__` で始まる名前は `mcp`（`:219`）。まとまりの要約は 8 種それぞれの文言を持つ（`toolRun.ts:222-232` の `KIND_ORDER`・`KIND_PHRASE`）。7 種だと `mcp` が `other` に混ざり、画面の要約（「MCP n 回」）が変わる。
- 分類の元は「agent 固有の道具名」。契約では、名前から kind への写しを向こう側（plugin）が持ち、Bantou は kind を読むだけにする。`displayName` は画面の `${name}: ${対象}`（`toolRun.ts:314` の `toolShortLineOf`）に使う文字。
- 残る点は U13（`input` の欄名）。

**U12. 使用量の更新の出し方 → `usage.updated` を event で出す（案 A）。出す時機は plugin が決める。`UsageReport` に `model` を足す**
- 根拠（今の出し方）:
  - claude: turn の終わり（`result` の行）の後に 1 回だけ `get_context_usage` を聞く。turn 中は聞かない。遅れた答えは最後に呼んだ物だけ採る。`unsupported` なら以後呼ばない。`context-poll.ts:2-13`、`:24`（`afterTurn`）、`:57`。
  - codex: `thread/tokenUsage/updated` の context の event（`context-poll.ts:4` の記述）。
  - JAI: SDK の `getUsage()` から、`usage.context.single === true` で `inputTokens` が非負整数の時だけ値を取り、窓の大きさ・割合は `null`（`jai/context-usage.ts:22`、型 `VerifiedJaiContextUsage = { usedTokens; windowTokens: null; percent: null }`）。測れない時は数値の欄を持たない報告（`jai/context-usage.ts:16` の `JaiUsageReport`）。報告には `runModel`・`runAgeMs` が付き、Center は「別の run・別のモデルの古い値」を捨てる（`center/context-usage.ts:44`、`jaiUsageKey` `:14`）。
  - 共通の event の形は `usedTokens | windowTokens | percent`（いずれも null 可）と `model?`（`shared/agent-event.ts:50-`）。
  - 起動し直した session の古い値の扱いは Center 側（`freshStart`。`context-usage-types.ts:28`、`center/context-usage.ts:79`。claude 系だけ前の値を残す `sessions.ts:1320`）。
- 帰結: 取得の操作（案 B）は足さない（最新は `getRunStatus.usage` で引ける）。`UsageReport.model`（その run を始めた時に設定されていたモデル。既定なら null）を足す。Bantou は `usage.updated` が `runId` を持つので、古い run の遅れた値を `runId` で捨てられる（JAI の `runAgeMs` の代わり）。「前の使用量を引き継ぐか」は `usage.updated` が来るまで null として扱う（§2.5）。

### 7.2 決められずに残した未決

**U13（新規）. `ToolCallRecord.input` の欄名を契約で保証するか**
- 背景: 画面の 1 行の対象は、`input` の欄から作る（`toolRun.ts:289-`）。`command`: `description`→`command`、`read`/`edit`: `file_path`→`notebook_path`、`search`: `pattern`、`web`: `query`→`url`、`subagent`: `description`→`prompt`。今はこの欄名が claude の道具の形。
- 案 A: 契約で kind ごとの欄名（上の物）を決め、plugin が写して出す。Bantou は名前の分岐を持たずに今と同じ行を出せる。
- 案 B: `input` は不透明にして、対象の文字は plugin が `displayName` に入れる。Bantou は欄を読まない（画面の `toolTargetOf` を使わなくなる。画面の変更）。
- 案 C: 現状維持（claude の形のまま。他 agent の欄名は未確認）。
- **推奨 A**（画面を変えずに済む）。
- 決められない理由: codex・JAI の道具の `input` が今どんな欄名で届くかは、この作業で調べていない（調べる範囲外）。案 A は plugin 側の写しを増やすので、codex・JAI で `file_path` 等に写せるかの確認が要る。確認は作業 5（受入条件の新しい test「kind と対象の写し」）で見える形にする。

U1〜U12 で、残った未決は無い。
