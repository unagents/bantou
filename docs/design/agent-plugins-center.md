# Center を共有 runtime へつなぎ替える設計（Issue #8・#11。code は変えない）

親 #2。対象: #8（Center を共有ローダーへ）、#11（削除時の引き継ぎ）。#13（選択 UI）と #9（Server の worker）に影響を出さない形で書く。
読んだ版: `origin/main`（Center の supervisor・registry）、`feat/agent-plugin-claude`（contract・claude の interactive / control-channel / stream-driver）、`feat/agent-plugin-codex-interactive`（codex の `session.ts`）、`feat/agent-plugin-jai`、`feat/agent-definitions-model`（`defaultModelId`）。file:行 は branch 先頭での位置。**行番号は branch が動くと古くなる。着手時に引き直す**。
「推測」と書いた所は code で確かめていない。この文書は時間の上限（約 14 分）で書いた版で、行番号の付いていない箇所は file 名までしか確認していない。

## 0. 結論（要約）

- 形は「**共通の supervisor 1 つ + provider ごとの薄い橋（bridge）**」。supervisor 本体は `AgentHandle` だけを見る。provider 固有の動き（claude の control request、codex の JSON-RPC、jai の子 process）は plugin の中に押し込む。
- 契約への追加は 5 つに絞る（§2）。`ApprovalDecision` の拡張・`RunInput` の添付の中身・`AgentHandle` の `setPermissionMode` / `contextUsage` / 能力 `capabilities`・event の「会話の id の知らせ」。1 provider にしか無い物は `ext`（能力の印つき）。
- 切り替えは provider ごと（claude → codex → jai）。旧い `createConversationSupervisor` 等は、切り替えが終わった provider から 1 つずつ消す。

## 1. 今の 3 つの supervisor と provider の間の物（全部）

「表せる」= 今の契約（`AgentHandle` / `RuntimeEvent` / `ApprovalDecision` / `RunInput`。`packages/agent-runtime/src/contract.ts`・`events.ts`）でそのまま。「足りない」= §2 で足す。

供給元の記号: C = `conversation/conversation-supervisor.ts`（claude, 409 行）、X = `conversation/codex-conversation-supervisor.ts`（448 行）、J = `agents/jai/supervisor.ts`（526 行）。plugin 側: `claude/interactive.ts`・`control-channel.ts`・`stream-driver.ts`、`codex/session.ts`。

| # | 項目 | 今の中身（C / X / J） | 今の契約で | 備考 |
|---|---|---|---|---|
| 1 | 呼ぶ操作: start | C `start()`（guard.claim → preflight → driver → initialize → firstMessage）。X は initialize → `thread/start` か `thread/resume`。J は子の `query.ready` まで | 表せる（`start({mode:"interactive"})` → handle） | guard・preflight・firstMessage・入力の lock は **Center に残す**（§2.3） |
| 2 | send | C `send(text, from, attachments)`（user の JSON 行）。X は idle なら `turn/start`、busy なら `turn/steer`。J は run 中は待機の列 | 表せる（`handle.send(RunInput)`） | 「busy 中の steer」か「列」かは plugin が決める。`user_message` の event は Center が hub に入れる（今のまま） |
| 3 | interrupt | C control `interrupt`。X `turn/interrupt`。J 子へ中断 | 表せる（`handle.interrupt()`） | 戻りの `ControlResult` の失敗 kind（`not_sent` / `error`）は例外にして足りる（推測） |
| 4 | model の変更 | C control `set_model`。X は次の `turn/start` に載せる。J は run 中なら覚えて次に送る（J:156） | 表せる（`setModel`、未対応は `unsupported_operation`） | 「保留して次の turn で効く」ことの知らせが足りない → 能力 `modelChange: "now" \| "next_turn"`（§2） |
| 5 | 権限 mode の変更 | C `set_permission_mode`。X は `PERMISSION_MODE_TO_CODEX` で approvalPolicy・sandbox に変えて次の turn に載せる。J は mode が `auto`/`bypassPermissions` なら broker に問わず許す（`JAI_AUTO_ALLOW_MODES`） | **足りない**（handle に操作が無い。`RunRequest.permissionPolicy` は起動時だけ） | `setPermissionMode(mode)` を足す |
| 6 | event（受け取る物） | 3 者とも正規化して hub に push（C `createNormalizer`、X `createCodexNormalizer`、J 内蔵） | 表せる（`RuntimeEvent` = 語彙 13 種 + `run_end`） | `status`・`turn_end`・`context`・`divider`・`notice`・`task`・`tool_*`・`ask*` は既に語彙に在る |
| 7 | 許可の問い（allow / deny） | C `onCanUseTool` → `AskBroker`（`ask-broker.ts`）。X `ask(req)` → `AskReply`。J broker | 表せる（`deps.approval`） | |
| 8 | 許可の問い（allow / deny 以外） | `ask-broker.ts:22-27`: `allow` に `remember`（今後も許可 = `permission_suggestions` を `updatedPermissions` にして返す、:10）と `updatedInput`（入力の書き換え）、`deny` に `message`、`answer` に `answers`（AskUserQuestion。問い文 → label の配列。claude は `", "` で繋いだ文字、codex は配列のまま） | **足りない**（`ApprovalDecision` は `allow \| deny` と `reason` だけ） | §2 の `ApprovalDecision` 拡張。`ApprovalRequest` にも `kind` / `suggestions` が要る |
| 9 | 問いの取り消し | C は終了・停止で待ちを解く。X `onCancelAsks`。J は閉じる（J:215） | 表せる（`ApprovalRequest.signal`） | |
| 10 | 添付（path・画像） | C `claudeUserContent(text, attachments)`（`attachment-input.ts`。画像は content block、他は path の文）。X `withPathText`（path を本文に足す）。`UserAttachment = {path, image, ref}`（推測: 形） | **足りない**（`AttachmentRef = {id,name,mimeType}` に path が無い） | §2 の `RunInput.attachments` を `{ref, path, image}` に。Center が path を渡す（読むのは plugin） |
| 11 | initialize で渡す物 | C `initializeControl(ch, {}, {timeoutMs})`。X は `clientInfo` と `thread`（model・approvalPolicy・sandbox）、`writableRoots`、`workspaceWriteNetworkAccess`。J は `start`（agent・model・project・instructions・mcp） | 一部（`RunRequest` の `modelValue` / `mcpServers` / `appendInstructions` / `permissionPolicy` / `env` / `cwd` は在る） | `writableRoots`・`networkAccess` は codex だけ → `ext.codex`。`project`・`agent` は jai だけ → `ext.jai` |
| 12 | initialize から返る能力 | C `channel.capabilities`（`ClaudeCapabilities`）。X・J は無い（推測） | **足りない** | `handle.capabilities`（共通の bool の小集合）。UI の選択肢は manifest から（§3） |
| 13 | context の使用量 | C は result の後に `get_context_usage`（`createContextPoll`）。X は通知から。J は run の結果 | 表せる（`context` event。`RunResult.usage`） | poll を plugin の中に入れる。Center は event を hub に入れるだけ |
| 14 | hook | `claude/hook-config.ts` + Center の hook 受け口（`hook-events`）→ event | 表せる（event として） | hook の**受け口**は Center が持つ（login・通知と同じ層）。plugin は設定の文面だけ返す（現行どおり） |
| 15 | 起こし直し（予期しない終了） | C `maxRestarts`（既定 1）、`onRestart`、`divider restart`、途切れた turn に `interrupted` を 1 回足す（`closeOpenTurn`）。X は `thread/resume`。J は同様 | 一部（event に `divider`・`turn_end` は在る） | 起こし直しは plugin の中（今の `session.ts` の `maxRestarts`）。Center は `divider` を見るだけ。`onRestart(attempt, sessionId)` は event `divider{reason:"restart"}` に `attempt` を載せる（§2。小さい足し） |
| 16 | 会話の id の知らせ | C `onSessionId(id, prev)`（init・result の `session_id`。/clear で替わる）、X `onThread`、J 同様。guard の attach にも使う | **足りない**（`RunEnd` にしか `providerSessionId` が無い。対話は run が終わらない） | event `provider_session{id, prev}` を足す |
| 17 | 前の会話の取り込み | X `importHistoryIfEmpty` / `codexTurnsOutputs` / `createAttachmentMatcher`（`history-import.ts`。`onResumed(thread)` で呼ぶ） | **足りない** | codex だけ → `ext.codex.onResumed`（hook）。取り込み先 hub は Center。共通にしない |
| 18 | background の task | C: 終わりの知らせの来ない subagent・background の task と子の tool_call を閉じる（process 終了時） | 表せる（`task` event、`tool_result.backgrounded`） | 閉じる処理は plugin（normalizer の `closeRunning`）。`interactive.ts` が既にやっている |
| 19 | 入力の lock・firstMessage・`onFirstMessage` | C `inputLocked`、`settleFirst` | 契約の外（Center の層） | Center に残す。`handle.send` が resolve した = 渡った、で足りる |
| 20 | sent-log・guard | `sent-log.ts`・`process-guard.ts`（claim / attach / release） | 契約の外 | Center に残す。`RunHooks.onSpawn`（pid・pgid）で attach |
| 21 | stderr | C `onStderr`（起動失敗の理由） | 一部（`error` の message） | plugin が `error.message` に入れる（`interactive.ts` の `stderrTail`） |
| 22 | 起動の準備（preflight / launch gate） | `runLaunchGate` | 契約の外 | Center に残す |
| 23 | 子の起動の形 | J: center 自身 + `jai-session`（command・args）。X: `codexPath`・`prefixArgs` | 表せる（plugin の `deps.cli`） | test は `prefixArgs` / `driverFactory` の代わりに `deps.cli` を fake にする |

## 2. 足りない物の最小の追加

方針: 3 つの provider に共通の物だけ契約へ。1 つにしか無い物は `ext`（能力の印つき）。**既存の型は広げるだけ（任意項目）で、worker（#9）の読む `RunRequest` / `RunResult` / `RunEnd` は変えない。**

```ts
// events.ts
export type ProviderSessionBody = { kind: "provider_session"; id: string; prev: string | null };
// RuntimeEvent に足す（ConversationEventBody には入れない = hub / UI の語彙を増やさない）
export type RuntimeEvent = ConversationEventBody | ProviderSessionBody | RunEnd;
// DividerBody に任意項目: { kind: "divider"; reason: ...; attempt?: number }

// contract.ts: 添付（Center が path を渡す。読むのは plugin）
export type RunAttachment = { ref: AttachmentRef; path: string; image: boolean };
export type RunInput = { text: string; attachments?: AttachmentRef[]; files?: RunAttachment[] }; // files は新しい。attachments は今のまま

// 許可の問い
export type ApprovalRequest = {
  askId: string; toolName: string; input: unknown; mode: RunMode; signal: AbortSignal;
  kind?: "permission" | "question" | "plan";   // 無い = permission
  suggestions?: unknown;                        // 今後も許可の元（claude の permission_suggestions）
};
export type ApprovalDecision =
  | { decision: "allow"; reason?: string; remember?: boolean; updatedInput?: Record<string, unknown> }
  | { decision: "deny"; reason?: string }
  | { decision: "answer"; answers: Record<string, string | readonly string[]> }; // kind:"question" の時だけ
// worker の mode の問いは今も包みが deny する（変えない）。worker は "answer" を返せない（包みが deny に落とす）。

// handle の能力と、追加の操作
export type HandleCapabilities = {
  interrupt: boolean;
  setModel: "now" | "next_turn" | false;
  setPermissionMode: "now" | "next_turn" | false;
  steer: boolean;            // busy 中の send が今の turn に入るか（false = 列に積む）
  images: boolean;           // files の image を受けるか
  contextUsage: boolean;
  resume: boolean;
};
export type ModeChange = { mode: string };
export type AgentHandle = {
  events: AsyncIterable<RuntimeEvent>;
  send(input: RunInput): Promise<void>;
  interrupt(): Promise<void>;
  setModel(modelValue: string | null): Promise<void>;
  setPermissionMode(mode: string): Promise<void>;       // 新しい。未対応は unsupported_operation
  readonly capabilities: HandleCapabilities;            // 新しい。start の戻りで確定（initialize の後は events の status で知らせない）
  readonly ext?: HandleExt;                             // 型の付いた任意の拡張
  close(): Promise<void>;
};

// provider 固有（能力の印 = ext.<id> が在る時だけその機能がある）
export type RunRequestExt = {
  codex?: { writableRoots?: readonly string[]; workspaceWriteNetworkAccess?: boolean; onResumed?(thread: unknown, threadId: string): void | Promise<void> };
  jai?: { project?: string; agent?: string };
  claude?: { extraArgs?: string[]; workerArgs?: string[] };  // 今の ProviderOptions.claude。名前を `ext` に寄せるのは #8 の後（今は別名で併存）
};
export type HandleExt = { claude?: { control?(subtype: string, body?: Record<string, unknown>): Promise<unknown> } };
// RunRequest に `ext?: RunRequestExt`（任意）を足す。`providerOptions` は互換の為に残す
```

### 追加しない物（Center に残す）と理由

| 物 | 理由 |
|---|---|
| guard・pid の登録・孤児の掃除 | host の process 管理。`RunHooks.onSpawn` で足りる |
| 入力の lock（`inputLocked`）・firstMessage の結末 | 「渡った」は `send` の resolve で決まる。会話の UX で provider に依らない |
| sent-log・`user_message` の event・hub・budget | Center が持つ（Issue #8 の「session・log・GraphQL・許可・知らせは Center」） |
| login・認証の取得 | `CredentialAdapter` の外。Center の login I/F はそのまま |
| 前の会話の取り込みの本体（hub への書き込み） | codex だけで、hub を要る。`ext.codex.onResumed` から Center の関数を呼ぶ |
| hook の受け口 | Center の HTTP の受け口。plugin は event の語彙だけ知る |
| `PERMISSION_MODE_TO_CODEX` の表 | codex plugin の中へ移す（mode は文字列のまま運ぶ。意味は plugin が決める。contract.ts:61 の方針どおり） |
| claude の control request の全部（`control()` の汎用 API） | 1 provider だけ。`ext.claude.control` は試験・診断用に限る（推測: 無くても足りる。足さない選択もできる） |

## 3. つなぎ替えの形

**選ぶ: 共通の supervisor 1 つ（`createAgentConversation`）+ provider ごとの薄い橋。** 橋 = plugin の `create(deps)` と、Center 側の「deps を作る」関数（`deps.cli` / `credentials` / `approval` を Center の物へつなぐ）だけ。

比較:
- A（共通 1 つ）: 状態機械（starting / ready / busy / stopped / failed）・起こし直し・入力の lock・firstMessage・guard・hub への push が 1 か所になる。今は 3 つの supervisor が似た処理を別々に持つ（C:300 行、X:448 行、J:526 行の多くが重複。推測）。
- B（provider ごとの supervisor を残し、中身だけ handle に替える）: 3 つの状態機械が残り、#8 の「コピーを除去」を満たさない。
- A の危険: 3 者の「busy」の定め方が違う（C は output で busy になる `cause:"output"`、X は `turn/started`、J は `run.started`）。→ 共通の supervisor は **plugin の `status` event を信じる**（busy・idle を plugin が出す）。Center は自分で推測しない。これが最大の差で、test で守る（§6）。

→ A を選ぶ。ただし **一度に替えない**。`ConversationSupervisor` の既存の interface（`start/send/interrupt/setModel/setPermissionMode/stop/state/sessionId/capabilities/pid/restarts/inputLocked`）を外から見える形として保ち、中身を `AgentHandle` 駆動の実装に provider 単位で差し替える（アダプタ `handleSupervisor(plugin)`）。`descriptor.createConversation`（`agents/descriptor.ts`）が provider ごとの工場を返しているので、その戻りを替えるだけで他の呼び元（`sessions.ts`）は変わらない。

置き換え:
- **registry**（`agents/registry.ts`: `agentDescriptors` / `listAgents` / `probeAgents` / `agentAvailability` / `executableFor` / `findExecutable`）: 固定の registry（`agent-runtime/src/registry.ts`）の manifest + `instance.probe(host)` から作る。`AgentAvailability`（id・label・available・reason・capabilities・options・login）は manifest（label・options・capabilities）と probe（available・reason）から導出。形は変えない（GraphQL・UI が読む）。`setProbeForTest` 系の hook は残す（test の差し替え口）。
- **descriptor**（`agents/descriptor.ts`）: `createConversation` だけを共通の工場に差し替え。login（`AgentLoginSpec`）・wording・TUI 用の `adapter` は触らない。
- **named-agents**（`named-agents.ts`）: `kind` = plugin id。`defaultModelId` は `feat/agent-definitions-model` で入る（`named-agents.ts:79`・`create/update` の `defaultModelId`）。model の検証は #4 の catalog。Center の側は `modelValue` を解決して `RunRequest.modelValue` に入れるだけ。
- **UI の選択肢**: manifest（`options`・`models`）+ probe。UI 側の固定の表は #13 で外す（この文書の範囲外）。
- **旧 path の再 export**: `conversation/claude-stream-driver.ts`・`control-channel.ts`・`normalize.ts`・`codex-app-server-driver.ts` 等は、plugin 側へ移した後、旧 path に `export * from "@agent-hand/bantou-agent-plugins/..."` を置く（import の書き換えを後にできる）。**消す時期: 3 provider を全部切り替え、`grep` で旧 path の import が test 以外に無くなった次の PR**（#8 の最後の step。#11・#13 より後ろにはしない = 旧 path が残ると #13 が二重に直す）。移行用 export は 1 リリース分は残さない（内部 package で外部の利用者が無い。推測）。
- **端末用（TUI）の部品**（codex の signals・`agents/*/adapter.ts` の TUI 起動・`reap`・`feat/agent-plugin-codex-tui`）: 今回は触らない。

## 4. step の列（1 step ≒ 14 分）

「develop が動く」= 各 step の最後で全 test が通り、他の provider は旧実装のまま動く。flag `BANTOU_SHARED_RUNTIME=claude,codex,jai`（推測: 名前。無ければ設定の項目）で provider ごとに新旧を切り替える。

| step | 内容 | 完了の条件 | 流す test | 並行 |
|---|---|---|---|---|
| S1 | 契約の追加（§2 の型のみ。実装は dummy）・`agent-runtime` の contract test の更新 | 型検査と既存 contract test が通る。`RunRequest` / `RunEnd` が不変（#9 の build が通る） | `packages/agent-runtime` の test、server の型検査 | 先行 |
| S2 | 共通 supervisor `handleSupervisor`（状態機械・起こし直しは plugin 任せ・guard・hub・firstMessage・lock）+ fake plugin の test | fake 1 つで start・send・interrupt・stop・失敗・firstMessage の結末が旧 test と同じ結果 | 新 `handle-supervisor.test.ts`、旧 `conversation-supervisor.test.ts` の同名の case を移植 | S1 の後 |
| S3a | claude を切り替え（plugin の `interactive.ts` に許可の拡張・`setPermissionMode`・`provider_session`・添付 files を実装。flag で新旧） | 旧 claude の supervisor の test が新経路でも通る（flag on） | claude の conversation 系 test 全部、`ask-broker` | S3b・S3c と並行（別 file） |
| S3b | codex を切り替え（`session.ts` を handle に包む。`PERMISSION_MODE_TO_CODEX` を plugin へ。`ext.codex`） | codex の supervisor test が新経路で通る | codex の supervisor / history-import / codex-normalize test | 並行 |
| S3c | jai を切り替え（対話の側は別担当が作成中。**それが main に入ってから**） | jai の supervisor test が新経路で通る | jai の supervisor test | 並行（依存: jai の対話の側） |
| S4 | registry / descriptor / `listAgents` を manifest + probe から導出 | `listAgents()` の戻りが現行と深く等しい（snapshot） | `registry.test`、GraphQL の agents の snapshot | S3 のどれかの後 |
| S5 | 3 fake で作成・再開・送信・停止・sleep / wake・障害（#8 の受入） | 受入の一覧が全部緑。flag を既定 on | e2e（fake の CLI） | S3a-c・S4 の後 |
| S6 | 旧 supervisor と旧 path の再 export を削除 | `grep` で旧 path が 0。全 test 緑 | 全 test、`bun run typecheck` | S5 の後 |
| S7 | #11: journal・移し替え・未割当（§5） | #11 の受入の test 一覧 | 下記 §5・§6 | S5 の後（#10 と同時に可） |

## 5. #11 削除の引き継ぎ

目的: 定義（`agents.json`）の削除と、その定義を使う session の更新を、**回復できる 1 つの手順**にする。自動送信・自動停止はしない。

### 5.1 保存の 2 つの file
- `sessions.json`: claude の session（`daemon.ts:362` の `store`）。`agent-sessions.json`: それ以外（codex・jai。`agentStore`、`sessions.ts:299`）。`sessions.ts:1006-1009` が両方を `store.save` / `agentStore.save` の順に書く（**2 つは 1 つの原子的な書き込みでは無い**）。
- 種類が変わる時（claude → codex など）は、記録を **片方の file から他方へ移す**。今の `setAgent`（`sessions.ts:273`）の移し方は未確認（推測: 先に書いて後で消す）。

### 5.2 journal
- 置き場: Center の設定 dir に `agent-delete-journal.json`（1 件ずつ。鍵 = 削除する agentId）。書き方は tmp → rename（`agents-removed.json` と同じ流儀。`named-agents.ts:502`）。
- 手順（状態を journal に書き、各段は冪等）:
  1. `planned`: 削除する agentId・新既定の agentId・kind・`defaultModelId`・対象 session 名の一覧・移す前の各記録の写し（切り戻しの元）を書く。
  2. `sessions_written`: 対象 session の記録を新しい形で **移し先の file に先に追加**（同じ session 名の行が 2 つの file に在る間は、読む側が「journal の `planned` が在る → 移し先を優先」で 1 件に畳む = 重複なし）。
  3. `source_removed`: 移し元の file から行を消す。
  4. `agent_removed`: `agents.json` から定義を消す（既定なら残りの作成日時が最古へ、同順位は ID 昇順で既定を付け替え = #2 の決定）。
  5. `credentials_released`: 資格情報の掃除（5.4）。
  6. journal を消す。
- 起動時に journal が在れば、状態の次の段から再開（`planned` のままなら 2 から全部やり直し。冪等）。ロックは `named-agents.ts:546` の直列の列に載せる（同時の create・update・remove と衝突しない）。
- 記録の写しを journal に持つ事で、`planned` / `sessions_written` で落ちた時は **元に戻す**（移し先の行を消す）選択もできる。既定は「進める」。

### 5.3 旧 `providerSessionId` を履歴専用にする
- 新しい項目 `previousSessions: { agentId, kind, providerSessionId, at }[]`（記録に追加。任意項目）に旧い id を **移す**。`providerSessionId`（再開に使う項目）は消す（新しい定義では新しい会話を始める）。
- 再開の引数を作る所（`sessions.ts:502` `startConversation` の `resumeSessionId`・`conversationLaunch`）は `previousSessions` を一切読まない。test で「`previousSessions` だけ在る記録の起動引数に resume が無い」を固定する。
- 会話ログ・session id（bantou の）・path・手順・許可モード・sleep の状態は **そのまま持ち越す**。ログには `divider{reason:"migrated"}`（既に語彙に在る）を 1 回入れる。

### 5.4 実行中の turn と資格情報
- 実行中（`busy`）の session は、記録を **旧いまま** 保ち、journal に `deferred: [session名]` と書く。turn が終わる（`status: idle` / `turn_end`）まで旧い定義の資格情報（`agent-homes/<id>/`）を消さない。次の `send` の前（`sessions.send` の入口）で切り替えを適用してから送る（自動送信はしない）。
- 資格情報を消してよい条件（全部満たす時だけ）: ① `agent-homes/<id>/` が Center が作った物（所有範囲の印がある。推測: marker file）② その定義を参照する session が 0（`sessionsUsingAgent(id)` が空。`sessions.ts:265`）かつ実行中の process が無い（`launchDirsUsingAgent`・guard）③ 他の定義が同じ path を共用していない ④ 利用者が指定した外部の path でない。1 つでも満たさなければ **消さずに残して notice**。

### 5.5 0 件・自動の再割当
- 定義が 0 件になる削除: 対象 session の `agentId` を `null`（**未割当**）にし、`unassignedBy: {agentId, at}` を付ける。起動は「割り当てが無い」で断る（`unavailable` の理由）。
- 最初の定義の追加（`create`）で、`unassignedBy` が **ある** session だけ新しい定義に自動で再割当（kind・`defaultModelId`・履歴は §5.3）。利用者が自分で未割当にした物・元から未割当の物は触らない。再割当も journal を通す。

### 5.6 古い版の Center が読んだ時（切り戻し）
- 新しい項目（`previousSessions`・`unassignedBy`）は **任意項目で、旧版は読まずに保つか無視する**（旧版の zod は `.passthrough` か未知の項目を捨てるかを要確認 = 推測。捨てるなら、旧版が一度書くと `previousSessions` が消える。履歴専用の情報だけなので致命ではない）。
- 未割当（`agentId: null`）: 旧版は `agentId` 無し = 暗黙の既定（claude）として読む（`sessions.ts:140`）。→ **見え方: 未割当の session が claude の session に見える**。これを避けるため、未割当は `agentId` を消さず `agent: "unassigned"` の印を付ける案がある（§7 の判断）。
- 切り戻しの手順: journal が `agent_removed` より前なら journal の写しで復元。後なら `agents.json` に旧定義を戻す必要がある → `planned` に **旧定義の写し（資格情報を含まない）** も持つ。

## 6. 壊れ易い所（上から 10 件）

| # | 壊れ易い所 | 守る test（在る / 新） |
|---|---|---|
| 1 | busy・idle の定め方が 3 者で違う（C は output で busy、X は turn/started、J は run.started）。共通 supervisor が推測すると状態が食い違う | 新: 3 fake で「status event の通りに state が変わる」。在: 各 supervisor の state test を移植 |
| 2 | 許可の問いの答え（`answers`・`remember`・`updatedInput`）が落ちる。claude は `", "` 連結、codex は配列 | 在: `ask-broker.test`。新: `ApprovalDecision` → claude / codex の返答の変換（契約 test の fixture） |
| 3 | 添付: image の content block と path の文の違い。path が無いと画像が消える | 在: `attachment-input.test`。新: files → 3 plugin の入力 |
| 4 | 会話の id が替わる（/clear）時の guard attach・保存。`provider_session` を落とすと再開の id が古い | 在: `onSessionId` の test。新: `provider_session` で記録が更新される |
| 5 | 起こし直しで turn が途切れる（`interrupted` の 1 回足し・`divider restart`・2 回目は failed と notice） | 在: `interrupted-turn.test`、codex の restart test。新: handle 経由でも 1 回だけ |
| 6 | 権限 mode の変更が「今」か「次の turn」か。codex は次の turn。jai は auto 系だけ broker を飛ばす | 在: `PERMISSION_MODE_TO_CODEX` test、jai の auto-allow test。新: `capabilities.setPermissionMode` の通りに動く |
| 7 | model の保留（jai は run 中は覚えて次に送る） | 在: jai の model 保留 test。新: 3 者の `setModel` の効く時期 |
| 8 | `listAgents()` の戻りが変わる（GraphQL・UI が読む。「利用者に見える動きを変えない」） | 新: 導出前後の snapshot（深い等価） |
| 9 | 削除の途中で落ちる・2 つの file の重複・実行中の session の資格情報を消す（#11） | 新: journal の各段で落として再起動（重複 0・切り戻せる）、busy 中の削除、共用 path、`previousSessions` を resume に使わない、0 件 → 追加の再割当（削除由来だけ） |
| 10 | worker（#9）の契約を壊す（`RunRequest`・`RunEnd`・worker mode の問いの deny） | 在: `agent-runtime` の contract test。新: S1 で server の型検査と worker の fake test を CI に |

## 7. 判断が要る点

1. **未割当の旧版での見え方**（§5.6）。案 A: `agentId` を消す（旧版は claude に見える。危険）。案 B（**おすすめ**）: `agentId` は旧定義の id のまま残し、別の項目 `unassignedBy` で未割当を表す。旧版は「定義が無い id」として断る（今と同じ動き。推測）。
2. **flag の置き場**（S3）。案 A: 環境変数。案 B（おすすめ）: 設定 file（center-settings.json）の項目。provider ごとに戻せる。
3. **`ext.claude.control` を足すか**。おすすめ: 足さない（必要になってから）。
4. 旧い path の再 export は S6 で消す（§3）。もっと残したい場合は #13 の後ろへ。
5. jai の対話の側が未 merge。S3c はそれ待ち（S3a・S3b・S4 を先に）。
