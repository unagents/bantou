# BantouAgent 外部I/F 定義 v2（設計。#107 で改訂）

親 #81、調査 #103、改訂 #107。外形と責務の詳しい表は [bantou-agent-class-design.md](./bantou-agent-class-design.md)。

2026-12-22 に #107 が全面改訂された。v1（host に 1 つの窓口へ `agentId` を毎回渡し、可用性・モデル・認証・履歴・後始末までを 1 つの I/F に載せた案）は撤回した。v1 の調査結果（6 章の現行の位置、付録A）は残し、置き場の割り当てだけを直した。

## 1. 位置づけと範囲
BantouAgent（名称は仮）は、従来の CLI の実行インスタンスを、プログラムから扱えるエージェントの実行インスタンスへ置き換える為の、Bantou の側の接合層。Center の会話・一時チャットと Server の Worker が、エージェントを同じ形で扱う為に置く。

- 1 個の BantouAgent は、論理的なエージェント実行 1 つに対応する。持つのは既存の所有者（Center は session ごとの会話、Server は Worker の 1 回の実行）。
- この文書が決めるのは、その 1 個の外から見える形と、責務の置き場だけ。
- 決めない物: 実装、公開の export、置く package、実行部の中身、外部の実行基盤との接続。

## 2. 設計方針
1. 実行部が既に共通化した物を、もう一度定義しない。型は既存の契約（`agent-bridge/src/runtime/contract.ts`・`events.ts`）の物をそのまま使う。
2. 入力の操作は 1 つ（`send`）、非同期の出力は 1 経路（`events`）。同じ意味の操作を並べない。
3. エージェントの差の吸収、event の正規化、Tool Call の集約、process と資源の寿命、認証の方式の差、モデルの定義は実行部の責務。BantouAgent は受け取るだけで、作り替えない。
4. 実行 1 つとは寿命・責務の違う操作（使えるかの確かめ、モデルの一覧、ログイン、履歴の取り込み、起動の前と復旧の管理）は BantouAgent に載せず、既存の箇所に残す。その為の新しい管理クラスは設計しない。
5. Bantou 固有でない状態の写し、独自の id、独自の event、実行の一覧は足さない。

## 3. 識別子
BantouAgent は id を発行しない。使うのは既存の物だけ。

| id | 出す所 | 使い道 |
|---|---|---|
| 会話の id（provider の側） | 実行部（`events` の `provider_session`、`run_end` の `providerSessionId`） | 次の生成の `request.resumeRef`。保存は Bantou |
| 新しい会話の id | Bantou（`request.newSessionId`） | 続きからでない生成 |
| `askId` | 実行部（`events` の `ask`） | 問いと答えの対応。待ちの管理は `AskBroker` |
| `toolUseId`・`taskId`・`messageId` | 実行部（`events`） | Tool Call と結果、task、文の対応 |
| session の名前・Worker の実行の id | Bantou | BantouAgent には渡さない |

## 4. I/F 定義

### 4.1 生成
```ts
type BantouAgentOptions = {
  /** 選択済みのエージェントの実行部。所有者が既存の registry から作って渡す */
  instance: AgentInstance;
  /** 起動の設定と最初の入力。所有者が組み立てる */
  request: RunRequest;
  /** 中止。`start` にそのまま渡す。abort で実行部が閉じ始める（`runtime/guard.ts:304` の `beginClose`）。意味は実行部の既存のまま */
  signal: AbortSignal;
};
declare function createBantouAgent(options: BantouAgentOptions): BantouAgent;
```
生成が開始を兼ねる。対話（`mode: "interactive"`）は発言を受けずに始まり、Worker（`mode: "worker"`）は最初の入力を `request.input` で渡す。エージェント・モデル・作業場所・env・追加指示・MCP・許可の方針・続きの id・エージェント固有の設定は、所有者が今と同じ所で決めて `request` に入れる。BantouAgent は選ばない。

### 4.2 操作
```ts
interface BantouAgent {
  readonly capabilities: HandleCapabilities;
  /** 非同期の出力はこの 1 経路だけ。読み手は 1 つ */
  readonly events: AsyncIterable<RuntimeEvent>;
  send(input: RunInput): Promise<SendReceipt>;
  interrupt(): Promise<void>;
  setModel(modelValue: string | null): Promise<void>;
  setPermissionMode(mode: string): Promise<void>;
  close(): Promise<void>;
}
```
操作ごとの「呼び出す Bantou 側の箇所・何が必要か・Bantou 側に残る処理・実行部から受け取る結果と委譲する責務」は、クラス設計の文書の 3 章の表。

### 4.3 出力（`events`）
流れるのは既存の `RuntimeEvent`（`events.ts`）。BantouAgent は種類を足さず、写し替えない。

| 種類 | 中身 | Bantou の側の受け |
|---|---|---|
| `status` | 実行の状態（5.1） | `SupervisorState` の導出、入力の lock |
| `user_message`・`assistant_block`・`tool_call`・`tool_result`・`task` | 発言、文と思考、Tool Call と結果、task | 会話の履歴（`ConversationHub`） |
| `ask`・`ask_resolved` | 問いが出た事・片付いた事 | `AskBroker` |
| `context` | 使用量 | 画面の使用量への繋ぎ |
| `provider_session` | 会話の id | session・Worker の state へ保存 |
| `divider` | 実行部が持つ区切り（`restart` など） | 履歴へ記録。resession・wake の区切りは Bantou が入れる |
| `turn_end`・`notice` | turn の終わり、知らせ | 履歴、最初の発言の結末 |
| `resync` | 取り直しの合図。型（`ConversationEventBody`）には含まれるが、実行部の source（`agent-bridge/src`。test を除く）に出す箇所は無い。出しているのは `ConversationHub`（`conversation-hub.ts:126-127`）で、購読者への取り直しの合図 | 購読の取り直し（`ConversationHub`）。所有者はインスタンスからの `resync` を前提にしない |
| `ask_order`・`send_wait` | 包みが取る印（`events.ts:76`・`:83`） | 会話の所有者は読んで履歴に足さない（`agent-conversation.ts:221-223`）。問いそのものは `AskBroker` が履歴に入れる |
| `run_end` | 実行の終端（1 実行に 1 回）と結果（`RunResult`） | Worker の結果の通知、終端の扱い |

### 4.4 問い（承認・質問・計画）
公開の操作は無い。所有者が `instance` を作る時に渡す既存の `ToolApproval` が答えの道。Center は `approvalBridge` で `AskBroker` に繋ぎ、Worker は全部 deny する。問いが出た事・片付いた事は `events` で受ける。回答者・先着・履歴は `AskBroker` のまま。

### 4.5 BantouAgent に置かない操作
| 操作 | 置き場（既存のまま） |
|---|---|
| 使えるかの確かめ | `AgentInstance.probe` を呼ぶ既存の箇所（6 章 #1） |
| モデルの一覧 | 既存の catalog（6 章 #2） |
| ログイン・資格情報の投入 | `center/src/agent-login.ts`・`center/src/agent-credential.ts`（6 章 #24・#25） |
| 履歴の取り込み | `center/src/conversation/history-import.ts`（6 章 #26） |
| 残った実行の後始末、二重起動の lock | 既存の箇所（6 章 #22） |

### 4.6 既に決まっている機能要件
次の 3 つは機能の要件として残す。BantouAgent の操作には割り当てない（置き場はクラス設計の文書の 7 章）。

- モデルの一覧が取れない時に、自由入力へ落とさない（モデルの選択の側）。
- ログインの表示 code と期限は画面へ返し、log・保存する記録・会話の出力に出さない（ログインの側）。
- 背景の task は通常の turn の終わりで閉じず、実行の終わりで閉じる（実行部の側）。

## 5. 状態・操作・エラーの意味
新しい状態・結果の型・エラーコードは定義しない。既存の契約の値をそのまま受ける。

### 5.1 状態
実行の状態は `events` の `status` の `state`（`starting`・`idle`・`running`・`waiting_ask`・`stopped`・`error`）。BantouAgent に状態の属性は無い。画面・session に出す状態（`SupervisorState`）は、所有者が今と同じに `status` から導く。終端は `run_end` で、`RunResult.outcome` は `ok`・`error`・`cancelled`。終端の 1 個は使い回さない。

### 5.2 操作の意味
| 操作 | 結果 | 外れた時 |
|---|---|---|
| `send` | 既存の `SendReceipt`（渡せたか・積んだか・始まったか） | 既存のまま `SendReceipt` の値で返る。GraphQL の結果への写しと入力の lock は Bantou |
| `interrupt` | 今の turn を止める。止まった事は `turn_end` の `interrupted` | 既存の `AgentRuntimeError` |
| `setModel`・`setPermissionMode` | 効く時は `capabilities` で先に分かる | 未対応の時は、Bantou が `close` → 続きから生成し直す |
| `close` | 穏やかに待ってから強く止める。`run_end` が出る | 終端を待つ上限は所有者 |

### 5.3 エラー
既存の `RunErrorCode`（`agent-bridge/src/runtime/errors.ts`）と `AgentRuntimeError` をそのまま返す。BantouAgent は code を足さず、包み直さない。

## 6. 現行利用箇所との対応表
この表は path を縮めて書く。`agent-conversation.ts`・`agent-events.ts`・`history-import.ts` は `center/src/conversation/` の下、`supervisor.ts` は `center/src/agents/jai/supervisor.ts`、`resolvers/conversation.ts`・`schema-conversation.ts`・`schema-mutation.ts` は `center/src/graphql/` の下、`sessions.ts` は `center/src/sessions.ts`、`descriptor.ts` は `center/src/agents/descriptor.ts`、`usage-wiring.ts` は `center/src/usage-wiring.ts`、`contract.ts` は `agent-bridge/src/runtime/contract.ts`、`temp/…` は `center/src/temp/` の下、`worker.ts` と `server/.../` は `server/server/utils/bantou/` の下、`runtime/…` は `agent-bridge/src/runtime/` の下。縮めない path は付録A。

分類: **実行** = BantouAgent の公開の操作。**管理** = 実行 1 つとは寿命・責務が違い、既存の箇所に残す。**Bantou** = 所有者の側の既存の処理。**実行部** = 共通実行部の責務で、BantouAgent は受け取るだけ。

| # | 機能 | 現行（基点での位置） | 分類と置き場 |
|---|---|---|---|
| 1 | 使えるかの確かめ | `center/src/agents/registry.ts:73`（`plugin.create().probe`）、`server/.../agents.ts:123`（`inst.probe`）・`:176`（`check`）、`center/src/named-agents.ts:338`（`--version` を spawn） | 管理。既存の `AgentInstance.probe` を呼ぶ箇所のまま |
| 2 | モデルの一覧 | `runtime/model-list.ts:125`（`extendCatalogFromModelList`）、`runtime/catalog.ts:33`（`resolveSelection`）、`center/src/agent-catalogs.ts:17`（`manifest(kind).catalog`）、`server/.../agents.ts:154`（`workerCapabilities`） | 管理。既存の catalog のまま |
| 3 | 対話の起動 | `conversation/agent-conversation.ts:424`（`inst.start`。`mode: interactive`・`input` 空）、`agents/jai/supervisor.ts:203`（`createJaiSession`）・`:278` | 実行。生成（`createBantouAgent`）。JAI の会話（`supervisor.ts:203`）は契約の plugin を通さない別の作りで、同じ外形に載せるかは未決（クラス設計の 6.1・8.2 の 3） |
| 4 | 続きから・新しい会話の id | `agent-conversation.ts:123`（`resumeRef`）、`worker.ts:242`、`supervisor.ts:210` | 実行。生成の `request.resumeRef`・`newSessionId`。どちらを渡すかは Bantou |
| 5 | 逐次出力・確定・Tool・task | `agent-conversation.ts:283`（`for await h.events`）・`:188-191`・`:218-275` | 実行。`events`。正規化と集約は実行部 |
| 6 | 会話の id の知らせ | `agent-conversation.ts:218`（`provider_session`）、`descriptor.ts` の `onSessionId` | 実行。`events` の `provider_session`。保存は Bantou |
| 7 | 状態 | `agent-conversation.ts:255`（`status`）、`onStateChange` | 実行／Bantou。`events` の `status`。`SupervisorState` は Bantou が導く |
| 8 | 発言・追加の発言・添付 | `graphql/resolvers/conversation.ts:118-148`（`sendMessage`）、`supervisor.ts:246` | 実行。`send` |
| 9 | 最初の発言 | `descriptor.ts` の `firstMessage`・`onFirstMessage` | Bantou。いつ送るか・結末の覚え。送る操作は `send` |
| 10 | 中断 | `resolvers/conversation.ts:207` | 実行。`interrupt` |
| 11 | 承認・質問・計画 | `agent-conversation.ts:73`（`approvalBridge`）、`resolvers/conversation.ts:82`（`pending`）・`:166`（`answer`） | Bantou／実行部。`AskBroker` と、生成前に渡す `ToolApproval`。出た事は `events` |
| 12 | 許可の mode の変更 | `resolvers/conversation.ts:179`（`supervisor.setPermissionMode`。`:176` は一時チャットの断り）、`schema-conversation.ts:86` | 実行。`setPermissionMode`。可否は `capabilities` の読み（`agent-conversation.ts:489`） |
| 13 | モデルの変更 | `schema-mutation.ts:53`（`setSessionModel`。`restart`・`interrupt`）、`resolvers/conversation.ts:192`（`supervisor.setModel`）、`supervisor.ts:294` | 実行。`setModel`。可否は `capabilities` の読み（`agent-conversation.ts:489`）。未対応の時の起こし直しは Bantou |
| 14 | 停止・起こし直し・眠り・リセッション | `agent-conversation.ts:385`（`handle.close`）・`:392`（`runAbort.abort()`。`:132` で作り `:426` で `start` に渡した `signal`）、`schema-mutation.ts:40-51`、`sessions.ts:797`（`s.stop`）・`:972-989`（区切りと、引き継げない時の新しい会話での起こし直し） | 実行／Bantou。`close`・生成の `signal` と新しい生成。判断と区切りは Bantou |
| 15 | 予期しない終了からの復帰 | `supervisor.ts:13`（resume で 1 回）、`onRestart` | 実行部。実行部が起こし直す。`events` の `divider`（`restart`）で受ける |
| 16 | 使用量 | `conversation/agent-events.ts:17`（`context`）、`descriptor.ts` の `onJaiUsage`、`usage-wiring.ts:12` | 実行。`events` の `context`。JAI の実測は既存の `providerOptions` の `onUsage` のまま |
| 17 | 追加指示・MCP | `worker.ts:233-234`、`RunRequest.instructions`・`mcpServers` | 実行。生成の `request.instructions`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | `server/.../worker.ts:226`（`inst.start`）・`:235`（`outputSchema`）・`:262-263`（`run_end` まで読む）・`:367-373` | 実行。生成（`mode: worker`・`input`・`outputSchema`）と `events` の `run_end` |
| 19 | Worker の中止・時間切れ | `worker.ts:127-132`（`agentAbort`）・`:244`（`timeoutMs`）・`:269` | 実行。生成の `signal`・`request.timeoutMs`、`close` |
| 20 | 子の終わりを待つ | 会話: `agent-conversation.ts:425`（`onExit`）。Worker: `worker.ts:245-253` の `hooks` は `onSpawn`・`onRawLine` だけで `onExit` は未使用。Claude の中止の後に `groupGone` で待つ（`worker.ts:271`） | 実行部。会話側は既存の `RunHooks.onExit`（`request.hooks`）のまま。queue の枠は Bantou |
| 21 | 診断の記録 | `RunHooks.onRawLine`（worker の log に書く生の行） | 実行部。既存の `RunHooks.onRawLine` のまま。log file は Bantou |
| 22 | 残った実行の後始末 | `temp/temp-chats.ts:328-334`（pid・開始時刻・kill）、`ConversationSupervisor.pid`、`server/.../running.ts:92` | 管理。既存の箇所のまま |
| 23 | 一時チャット | `temp/temp-chats.ts:314`（`sup.start`）、`schema-conversation.ts:88-90` | 実行。所有者の 1 つ。生成と `close` |
| 24 | ログイン | `center/src/agent-login.ts:388`（状態）・`:592`（login）・`:715`（logout）を spawn、`schema-mutation.ts:15-21` | 管理。既存の `AgentLoginManager` のまま |
| 25 | 資格情報の投入 | `center/src/agent-credential.ts:136`、`schema-mutation.ts:23` | 管理。既存の箇所のまま |
| 26 | 履歴の取り込み | `conversation/history-import.ts:35`・`:453`・`:475`、`ProviderOptions.codex.onResumed` | 管理。既存の箇所のまま |
| 27 | エージェント固有の起動の設定 | `ProviderOptions`（`claude.extraArgs`・`pluginDirs`・`settings`、`codex.writableRoots` など）、`schema-mutation.ts:55` | 実行。生成の `request.providerOptions`（既存の型のまま。値は Bantou の設定から） |
| 28 | 画面（UI・Web・Desktop） | Center の GraphQL だけを呼ぶ（`schema-conversation.ts:66-91`） | Bantou。変えない（Center の GraphQL だけを呼ぶ） |

利用箇所ごとの入力・結果・副作用・失敗・タイミング・既存テストは付録A。現行に在って BantouAgent に足さない物と理由は、クラス設計の文書の 2.3。

## 7. 責務の境界
| Bantou（既存の所有者・管理） | BantouAgent | 実行部 |
|---|---|---|
| session（名前・置き場・設定・眠り）、Worker の queue・tracker | 実行 1 つを始め、持つ | 起動、process と資源の寿命 |
| エージェント・モデルの選択、`request` の組み立て、env の filter | 受けた `instance` と `request` をそのまま使う | エージェントごとの起動の差、モデルの定義 |
| 会話の履歴の保存・ページ・購読（`ConversationHub`） | `events` を変えずに 1 経路で渡す | event の正規化、Tool Call の集約、順序、`run_end` を 1 回出す事 |
| 問いの回答者・先着・履歴（`AskBroker`）、起動前の関門 | 無し（4.4） | 問いを出し、答えを相手に渡す事 |
| 入力の lock、最初の発言をいつ送るか、添付の保存と id、送った発言の記録 | `send` を渡す | 渡せたか・積んだか・始まったか |
| 停止・眠り・リセッション・起こし直しの判断、区切り（resession・wake） | `close` を渡す。終端の後は新しく生成される | 穏やかな止めと強い止め、子と孫を残さない事、予期しない終了からの起こし直し |
| 使えるかの確かめ、モデルの一覧、ログイン、資格情報、履歴の取り込み、残った実行の後始末、二重起動の lock | 無し（4.5） | 認証の方式の差、配布物の取得・検証・ロード |

利用側にエージェントごとの実行 file・引数・pid・エージェント名の分岐が残っている箇所が在り、BantouAgent を置くだけでは無くならない。位置と扱いはクラス設計の文書の 8.2。

## 8. 既存互換の受入条件
この章は後続の実装の Issue へ引き継ぐ受入条件で、今回の外形の定義では実装も下層の接続も決めない。実装の Issue は次を満たす事を、既存のテスト（付録A）と E2E で確かめる。1 は BantouAgent を置くだけでは満たせない箇所が在る（クラス設計の文書の 8.2 の 1・2。実行部の側の対応が要り、扱いは未決）。
1. 利用側の共通コード（`conversation/`・`graphql/`・`temp/`・`server/server/utils/bantou/worker.ts`）に、エージェント名での分岐、PID、CLI の引数、生の出力の解釈が無い。
2. GraphQL の schema（`schema-conversation.ts`・`schema-mutation.ts` の該当の操作）と、その結果の値（`SendResult.result` の `ok`・`interrupted`・`refused`・`not_running`・`locked`、`AnswerAskResult.result` の `ok`・`already_resolved`・`invalid`・`unknown`）が変わらない。
3. 会話の event の列（hub に入る kind と順序）が、同じ入力に対して今と同じ。逐次出力→確定、Tool Call→結果、問い→答えの順が保たれる。
4. 6章の表で分類が「実行」の行は、BantouAgent の公開の操作（4 章）だけで動く。「管理」「Bantou」「実行部」の行は既存の箇所のまま動く。表に無い経路でエージェントを起こす箇所が残らない。
5. 止めた時・落ちた時に、結果の無い Tool Call・task・問いが残らない。`run_end` が必ず 1 回出る。
6. 続きから（resume）・リセッション・眠りからの起こし・一時チャット・Worker の resume が今と同じに動く。
7. host を再起動した後、前の実行が残らない（既存の後始末のまま。6章 #22）。
8. 資格情報・env の値・MCP の `env`／`headers` の値・エージェントの実行 file の path が、結果・event の message・診断の記録の行に出ない。`user_message` の `text` は呼ぶ側が渡した文のまま。
9. 能力（`capabilities`）の値が、今の `HandleCapabilities` と同じ意味で各エージェントに付く。

## 付録A. 利用箇所の一覧
（基点 `df0dae40` での位置。追跡した `e4cc39e9` から `df0dae40` までの変更は文書だけで、source は同じ。次の節で経路ごとに記す。）

### A.1 追跡の範囲と見方
- 対象の package は基点に在る `agent-bridge`・`center`・`center-app`・`center-client`・`desktop`・`server`・`ui`・`web`・`protocol`・`memory`・`legacy-wrapper-stub`。独立した CLI の package は基点に無い。
- 追った物: `spawn`・`execFile`、stdin への書き込み、stdout の読み、process の状態・終了・pid、契約の `AgentHandle`、会話の `ConversationSupervisor`、端末の道の `RemoteControlSupervisor`、エージェントごとの SDK・プロトコル。
- 位置は `package/…:行`（基点での行）。各行の置き場の分類（実行・管理・Bantou・実行部）は、クラス設計の文書の 6 章。v1 に在った「新I/F」の列は撤回して外した。
- 経路は 5 つ: 会話（A.2）、端末の道（A.3）、Worker（A.4）、確かめ・モデル・認証・使用量・履歴（A.5）、画面（A.6）。A.7 はエージェントを動かさない子 process（対象外の根拠）、A.8 はエージェントに関わるが利用側の操作ではない子 process、A.9 は agent-bridge を import する残りの source。

### A.2 会話（Center。Claude・Codex・一時チャット・JAI）
会話 1 つの外形は `center/src/conversation/conversation-supervisor.ts` の `ConversationSupervisor`。作るのは `center/src/conversation/agent-conversation.ts`（契約の plugin の上）と `center/src/agents/jai/supervisor.ts`。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング |
|---|---|---|---|---|---|---|
| `center/src/sessions.ts:761`（`s.start()`） | session の起動・起こし直し・起床 | 会話を始める／続きから始める | cwd・profile・モデル・追加の指示・許可・MCP・続きの会話の id・最初の発言 | `SupervisorStartResult`。state が starting → ready。lock file を取る（`center/src/conversation/process-guard.ts:59` の `claim`） | `running`・`locked`・`spawn`・`initialize`・`state`・`gate`（`code` は `RunErrorCode`） | 起動が済むまで待つ。最初の turn までは `inputLocked` |
| `center/src/sessions.ts:881`・`:924`・`:627`（`conversationLaunch`） | 同上 | 起動に使う command・args・env・cwd を組む | session の名前 | 起動の spec | `ok:false` と理由 | 起動のたび |
| `center/src/sessions.ts:576`・`:3007`（`s.send`） | center（知らせ・main への送り） | 発言を会話へ入れる | text・送り手 | 受け取ったかの真偽。`user_message` を hub に入れる | 入らない時は false（`:576` は理由の文を返す） | 入力の lock では止めない |
| `center/src/graphql/resolvers/conversation.ts:148`（`supervisor.send`） | 画面の `sendMessage` | 発言・追加の発言・添付を送る | text・添付 | `ok`・`not_running`（`sendOutcome` が在れば `interrupted`・`refused` も）。busy 中は `steer` で今の turn に入るか列に積む | `:136` 動いていない、入力の lock は `locked` | 返事の上限は `DEFAULT_SEND_TIMEOUT_MS` |
| `center/src/graphql/resolvers/conversation.ts:207`（`supervisor.interrupt`） | 画面の中断 | 今の turn を止める | 無し | `ControlResult` | `unsupported`・`error`・`timeout`・`exited`・`cancelled`・`not_sent` | turn が始まる前は渡らない（`undelivered`） |
| `center/src/graphql/schema-mutation.ts:53`（`setSessionModel`）、`center/src/graphql/resolvers/conversation.ts:192`（`supervisor.setModel`）、`center/src/agents/jai/supervisor.ts:294` | 画面のモデルの変更 | モデルを変える | モデル・`restart`・`interrupt` | 効く時は `capabilities.setModel`（`now`・`next_turn`）。未対応は続きからの起こし直し | `not_sent`（`set_model`）ほか `ControlResult` | 同上 |
| `center/src/graphql/resolvers/conversation.ts:179`（`supervisor.setPermissionMode`。`:176` は一時チャットの断り） | 画面の許可の変更 | 許可の mode を変える | mode | `ControlResult` | 一時チャットは `temp_chat_fixed_…` で断る（Bantou の決まり） | 同上 |
| `center/src/graphql/resolvers/conversation.ts:82`（`askBroker.pending`）・`:166`（`askBroker.answer`） | 画面の問いの表示・答え | 承認・質問・計画の問いを出し、答えを返す | askId・答え（allow・deny・answer・remember） | 最初の 1 回が効く。誰が答えたかを記録 | 無い問い・片付いた問い | 実行が終わると残りは取り消し（`ASK_RUN_ENDED`） |
| `center/src/sessions.ts:797`（`s.stop`） | 停止・眠り・再起動・リセッション | 会話を止める | `restarting`（続きから起こし直す為か） | state が stopped。途切れた turn に印 | 投げずに済ませる | 穏やかに待つ上限は `CONVERSATION_CLOSE_GRACE_MS` |
| `center/src/sessions.ts:3003`（`inputLocked`）・`:3127`（`convSup.state`。`:3126` で会話の supervisor を取る） | 画面・GraphQL | 状態と入力の可否を出す | 無し | `SupervisorState`・真偽 | 無し | 状態が変わるたび |
| `agent-conversation.ts:218`（`provider_session`） | 会話の記録 | 続きに使う会話の id を覚える | 無し | session の記録に保存 | 無し | 起動の後・変わった時 |
| `center/src/temp/temp-chats.ts:314`（`sup.start`）・`:328`（`sup.pid ?? 0`）・`:334`（`sup.stop`） | 一時チャット（`temp-registry`） | 一時の会話を始め、置き場の記録に載せ、止める | main の起動の spec（役割 sub の token 入り） | registry に pid と kill を渡す | 起動の失敗 | 一時チャットの寿命 |
| `center/src/agents/jai/supervisor.ts:203`（`createJaiSession`）・`:246`（`session.send`）・`:278`（`session.start`） | JAI の会話 | 契約の plugin を通さない別の作り（SDK の session） | `resumeSessionId`・text・添付 | 上と同じ `ConversationSupervisor` の形 | 同上 | 同上 |
| `center/src/conversation/process-guard.ts:43`（`ProcessGuardOptions`）・`:59`（`claim`） | 会話の起動 | 同じ session の二重起動と残った process を防ぐ | session の名前・pid | lock の取得・残りの回収 | 取れない時は `locked` | 起動の前 |

既存テスト: `center/test/agent-conversation.test.ts`・`agent-conversation-control-map.test.ts`・`conversation-supervisor.test.ts`・`conversation-agent-events.test.ts`・`conversation-agent-events-supervisor.test.ts`・`conversation-ask-broker.test.ts`・`conversation-first-message-b12.test.ts`・`conversation-approval-renotice-b18.test.ts`・`conversation-process-guard.test.ts`・`conversation-close-frames.test.ts`・`conversation-parity.test.ts`・`conversation-parity-w137.test.ts`・`conversation-codex-supervisor.test.ts`・`conversation-codex-normalize.test.ts`・`conversation-model-restart-e2.test.ts`・`conversation-resession-b13.test.ts`・`graphql-conversation-c2.test.ts`・`graphql-conversation-c3.test.ts`・`jai-supervisor.test.ts`・`temp-registry.test.ts`・`temp-graphql.test.ts`・`temp-gate.test.ts`、`agent-bridge/test/runtime/guard*.test.ts`・`test/plugins/send-order.test.ts`・`close-contract.test.ts`・`claude/interactive*.test.ts`・`codex/interactive.test.ts`・`jai/session-*.test.ts`。

### A.3 端末の道（Center。`RemoteControlSupervisor`）
`center/src/remote-control.ts:142`（型）・`:360`（作る所）。エージェントごとの差は `center/src/agents/types.ts` の `InteractiveAgentAdapter`（`buildLaunch` は `:244`、`reapOrphans` は `:272`）で、実体は `agents/claude/adapter.ts:61`・`agents/codex/adapter.ts:79`・`agents/jai/adapter.ts:49`。

この節の `remote-control.ts`・`sessions.ts`・`daemon.ts`・`agents/…` は `center/src/` の下の file。

基点では端末（pty）の道でエージェントを起こさない。`launch`（`remote-control.ts:603`）が起動を必ず断り、`remote-control.ts` に `e.child` へ子を入れる箇所が無い（`:483` の `null` のまま）。この節の表は、残っている操作の目的と現行の位置を示す為の物で（置き場の分類はクラス設計の文書の 6.2）、「基点で到達しない」と書いた行は実装の Issue で消す対象になる。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング |
|---|---|---|---|---|---|---|
| `remote-control.ts:615`（`start`）、呼ぶのは `sessions.ts:878`・`:1429`・`:2305` | session の起動・復元・起床 | エージェントを起こす／続きから起こす | `resume`・`prompt`・`conversationId` | 基点では必ず断る。`launch`（`remote-control.ts:603`）が子を起こさず、state を `error`、`lastError` を「端末の道は 0.1.102 で無くなった」にして `RcStatus` を返す | 同左（例外は投げない） | 断る前に孤児の回収（`reap`）は走る |
| `remote-control.ts:710`（`conversationLaunch`）の中の `:766`（`adapter.buildLaunch`） | `sessions.ts:627`・`:881`・`:924`（会話の起動。A.2） | command・args・env・止め方・pty の要否を組む | `LaunchInput`（session・cwd・mode・startupPrompt・model・agentConfig・systemInstructions・addDirs） | `LaunchPlan` | 例外 | 起動のたび |
| `remote-control.ts:685`・`:1020`（wrapper の stdin へ `encodeStop`）、`:130`〜`:139`・`:1022`（process group へ signal）、呼ぶのは `sessions.ts:1063`・`:2683`・`:2992`・`:3047` | 停止・眠り・リセッション・削除 | エージェントを止める | 止め方（signal・close-pty） | `RcStatus`。基点で到達しない（`e.child` が `null` のままなので、stdin への書き込みも signal も走らず、state の記録だけが変わる）。残っている code の意図は「子と孫を残さない」 | 止められない時は log | code の上では wrapper は閉じて待つ 5 秒 + SIGTERM 3 秒、その後に SIGKILL |
| `daemon.ts:610`・`:659`（`killAllSync("SIGKILL")`）、`:632`（`supervisor.shutdown()`。全部に `stop`） | center の終了 | 残さず止める | signal | 同期で全部止める（端末の道の子は基点に無いので、`remote-control.ts:1017` の `if (!e.child) continue` で何もしない） | 無し | 終了の時 |
| `remote-control.ts:435`（`reap`）、`agents/claude/reap.ts:50`、`agents/claude/adapter.ts:108` | 起動の前 | 同じ session の孤児の process を回収 | session の名前 | 回収した数 | 無し | 起動の前 |
| `remote-control.ts:938`・`:959`（`enqueueNotice`）、呼ぶのは `daemon.ts:486`。実体は `agents/codex/notice.ts:67`・`agents/codex/queue.ts:26`（`codex queue` を spawn） | center の知らせ | 知らせを会話へ入れる | text・作業の状態・`route`（queue・terminal）・`nudge`・`enterOnly` | `NoticeResult`（`queued`・`delivered`・`recheck`・`viaQueue`） | `queued:false` と理由（`not-supported` など）、`unknown`（入ったか分からない） | queue の子は 30 秒（`QUEUE_TIMEOUT_MS`）で SIGKILL |
| `remote-control.ts` の `status`・`list`（`sessions.ts:861`・`:1078`・`:1512`・`:1922` ほか） | session の一覧・画面 | 状態・会話の id・起動の番号を読む | session の名前 | `RcStatus` | 無し | いつでも |
| `remote-control.ts` の `noticeProbe`・`hasNotice`・`beginNotice`・`pastNotice`・`markReady`・`noteEvents`・`noteScreenBlock` | 知らせの届けの確かめ | 画面・記録から「届いたか」「turn が始まったか」を見る | text・会話の id・時刻 | 真偽・判定 | 分からない時は undefined | 知らせのたび |
| `remote-control.ts` の `add`・`remove`・`setInstructions`・`setAddDirs`・`setOutputStyle`・`setMemory`・`setAgent`・`setAgentConfig`・`effectiveModel` | session の設定 | 次の起動に使う設定を覚える | 設定の値 | 記録だけ（動いている物には効かない） | 無し | 次の起動から |
| `remote-control.ts` の `resetLogin`・`loginCodePrompted`・`endLogin`、`agents/claude/login.ts` | ログインの画面 | 端末の出力からログインの状態を見る | session の名前 | 状態 | 無し | ログインの間 |

既存テスト: `center/test/remote-control.test.ts`・`remote-control-conversation-launch.test.ts`・`service-supervisor.test.ts`・`agents-codex-adapter.test.ts`・`agents-codex-launch.test.ts`・`agents-codex-notice.test.ts`・`agents-codex-delivery.test.ts`・`agents-codex-signals.test.ts`・`jai-adapter.test.ts`・`claude-notice-*.test.ts`・`notice-*.test.ts`・`held-notice-wake.test.ts`・`session-sleep*.test.ts`・`sleep-gate-*.test.ts`・`resession.test.ts`・`resession-description.test.ts`・`session-model*.test.ts`。

### A.4 Worker（Server）
この節の `worker.ts` は `server/server/utils/bantou/worker.ts`。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング |
|---|---|---|---|---|---|---|
| `server/server/utils/bantou/worker.ts:226`（`inst.start`） | Worker の queue | 1 回の実行を始める | `instructions`（`:233`）・`outputSchema`（`:235`）・`resumeRef`／`newSessionId`（`:242`）・`timeoutMs`（`:244`）・cwd・モデル・許可 | handle | 起動の失敗は結果の error | 実行ごと |
| `worker.ts:262`（`for await (const ev of handle.events)`） | 同上 | 出力を読み、構造化の結果・最後の文・会話の id を取る | 無し | `run_end` の結果 | `timed_out`・`crashed`・`output_invalid` ほか | `timeoutMs` まで |
| `worker.ts:127`（`agentAbort`）・`:191`（子が終わるまで枠を返さない） | 中止・時間切れ | 実行を止め、終わりを待つ | 無し | queue の枠を返す | 無し | 子の終わりまで |
| `worker.ts:269`（`handle.close`） | 実行の終わり | 後始末 | 無し | 無し | 握りつぶす | `DEFAULT_CLOSE_GRACE_MS` |
| `worker.ts:367`（`providerSessionId` を state へ） | 次の実行 | 続きに使う会話の id を覚える | 無し | state の保存 | 無し | 実行の終わり |
| `server/server/utils/bantou/agents.ts:57` | 実行の中 | 問いを全部 deny する | 無し | deny | 無し | 問いのたび |
| `server/server/utils/bantou/running.ts:92`（`ps -o lstart= -p`） | 実行中の記録 | pid の使い回しを見分ける | pid | 起動の時刻 | 読めない時は不明 | 起動・復帰の時 |

既存テスト: `server/test/server/utils/bantou/worker.test.ts`・`worker-pin.test.ts`・`worker-log-chain.test.ts`・`agent-abort.test.ts`・`agent-switch.test.ts`・`agent-switch-more.test.ts`・`agents-probe.test.ts`・`agents-capabilities.test.ts`・`running.test.ts`・`orphan-agents.test.ts`・`queue.test.ts`、`agent-bridge/test/plugins/claude/worker*.test.ts`・`codex/run*.test.ts`。

### A.5 確かめ・モデル・認証・使用量・履歴
| 位置 | 呼出元 | 目的 | 結果・失敗 |
|---|---|---|---|
| `center/src/agents/registry.ts:73`、`server/.../agents.ts:123`・`:176`、`center/src/named-agents.ts:338`（`--version` を spawn。空に近い env・shell 無し・時間切れで group ごと止める） | エージェントの一覧・設定の画面 | 使えるか・使えない理由・版 | `RunErrorCode` の理由 |
| `agent-bridge/src/runtime/model-list.ts`・`catalog.ts`、`server/.../agents.ts:154` | モデルの選択 | モデルの一覧・mode ごとの能力 | 取れない時は固定の一覧 |
| `center/src/graphql/schema-mutation.ts:15`（`startAgentLogin`）・`:23`（`submitAgentCredential`） | ログインの画面 | ログインの開始・code の貼り付け・資格情報の登録 | 試みの状態。値は結果に出さない |
| `center/src/usage-wiring.ts:12`（`wireContextUsage`）、`center/src/conversation/agent-events.ts:17`（claude は `get_context_usage` の答え、codex は `thread/tokenUsage/updated`） | 画面の使用量 | context の使用量 | 取れない時は出さない |
| `center/src/conversation/history-import.ts:35`（`findClaudeTranscript`）・`:453`・`:475` | 会話の画面の復元 | エージェントの側の記録から過去の会話を読む | 無い時は空 |
| `center/src/graphql/schema-mutation.ts:40`（`sleepSession`）・`:51`（`restartSession`）・`:55`（`setSessionAgentOption`） | 画面 | 眠り・再起動・エージェントの option | session の状態 |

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

| 位置 | 何をしているか |
|---|---|
| `agent-bridge/src/plugins/claude/run.ts:54`・`plugins/claude/stream-driver.ts:75`（claude を spawn） | Worker と会話の実行子 |
| `agent-bridge/src/plugins/codex/app-server-driver.ts:113`（`codex app-server` を spawn） | 会話の実行子 |
| `agent-bridge/src/plugins/jai/sdk-driver.ts:86`（JAI の会話の子を spawn）・`plugins/jai/descendants.ts:21`（`ps` で子孫を控える） | 会話の実行子と、残った道具の command の回収 |
| `agent-bridge/src/plugins/codex/path.ts:24`（`--version`）・`runtime/executable/index.ts:36`（login shell で実行 file を探す） | 実行 file の確かめ |
| `center/src/temp/temp-registry.ts:238`（`deps.spawn`。型は `:62`） | 一時チャットの起動（実体は A.2 の `temp-chats.ts:314` の `sup.start`） |
| `center/src/temp/temp-sandbox.ts:192`（`sandbox-exec` の試し）・`:179`（`log show` で deny を読む） | 一時チャットの 2 枚目の壁（macOS）の確かめと診断 |
| `center/src/temp/temp-refs.ts:76`（`/bin/sh` で参照フォルダの plugin を写す） | 一時チャットに渡す `--plugin-dir` の用意 |
| `center/src/temp/temp-ps.ts:11`（`ps -o … -p`） | 残った一時チャットの process を pid と開始時刻で見分ける（`temp-chats.ts:328-334`） |

追加の走査（A.7 と同じ）で見つかった、実行基盤の内側の file。2 行目の 2 file は型の import だけで、子 process は起こさない。

| 位置 | 何をしているか |
|---|---|
| `agent-bridge/src/runtime/process/kill.ts:21`・`:28`・`:33`・`:37`（子とその group へ signal）・`:61`（group へ signal 0） | 実行子を止める・残りを確かめる |
| `agent-bridge/src/runtime/process/child-stdin.ts:13`・`agent-bridge/src/plugins/claude/plugin.ts:1`（`ChildProcess` の型の import だけ） | 子の型を受ける |

### A.9 agent-bridge を import する残りの source
基点で `@agent-hand/bantou-agent-bridge` の文字を含む source（agent-bridge 自身と test を除く）は 75 file。A.2〜A.8 に載せた 22 file の残り 53 file（import が在る 47、comment だけ 6）を、ここに全部載せる。どれも利用側の共通コードが呼ぶ「実行の操作」ではないが、実装の Issue で import の向き先を変える対象になるので、扱いを決めておく。

| 位置 | 何をしているか |
|---|---|
| `center/src/agents/claude/auth-url.ts`・`center/src/agents/claude/context-usage.ts`・`center/src/agents/claude/hook-config.ts`・`center/src/agents/claude/hook-events.ts`・`center/src/agents/claude/parent-env.ts`・`center/src/agents/claude/reference-plugins.ts`・`center/src/agents/claude/transcript.ts`・`center/src/agents/claude/wording.ts` | Claude の plugin の実体・定数・型を読み直すだけの薄い file（17 行以下） |
| `center/src/agents/codex/launch.ts`・`center/src/agents/codex/named.ts`・`center/src/agents/codex/past-notice.ts`・`center/src/agents/codex/resume.ts`・`center/src/agents/codex/rollout-file.ts`・`center/src/agents/codex/rollout.ts`・`center/src/agents/codex/toml.ts`・`center/src/agents/codex/wording.ts` | Codex の plugin について同上 |
| `center/src/agents/jai/auth-options.ts`・`center/src/agents/jai/event-shape.ts`・`center/src/agents/jai/named.ts`・`center/src/agents/jai/normalizer.ts`・`center/src/agents/jai/options.ts`・`center/src/agents/jai/sdk-types.ts`・`center/src/agents/jai/sdk.ts`・`center/src/agents/jai/session-child.ts`・`center/src/agents/jai/think-split.ts`・`center/src/agents/jai/wording.ts` | JAI の plugin について同上 |
| `center/src/agents/wording.ts`・`center/src/conversation/codex-launch.ts`・`center/src/conversation/codex-normalize.ts`・`center/src/conversation/normalize.ts` | 文言の型、Codex の起動の値と正規化、Claude の正規化を plugin から読み直す薄い file |
| `center/src/agents/claude/launch.ts` | Claude の起動の引数を組む（`plugins/claude/stream-args` の `buildClaudeStreamArgs`） |
| `center/src/agent-catalogs.ts`・`center/src/agent-model-input.ts`・`center/src/agents-migrate.ts`・`center/src/session-model.ts` | 種類ごとのモデルの catalog を引く、保存済みのモデルの移行、session のモデルの決まり（`runtime` の `ModelCatalog`・`classifyStoredModel`・`ModelSelectionErrorCode` ほか） |
| `center/src/context-usage.ts` | context の使用量の型（`plugins/shared` の `ContextUsage`・`UsageTarget`） |
| `center/src/conversation/ask-broker.ts:15`・`:145`（`ASK_RUN_ENDED`） | 実行が終わって問いが取り消された事を、理由の印で見分ける |
| `server/server/utils/bantou/result.ts:1`（`RunResult`。`:69` `interpretClaudeResult`・`:77` `interpretAgentResult`） | Worker の結果を cap への文に直す |
| `server/server/utils/bantou/claude.ts:36`（`killGroup`。plugin の型・関数の再 export も持つ） | Worker の中止で process group へ signal を送る（`worker.ts:136` SIGTERM・`:142` SIGKILL。子を持つのは Claude 以外の時だけで、`worker.ts:249`） |
| `center/src/kuroco-port.ts`・`center/src/official-plugin-declarations.ts`・`center/src/plugin-catalog-admin.ts`・`center/src/plugin-catalog-bootstrap.ts`・`center/src/plugin-catalog-distribution.ts`・`center/src/plugin-catalog-store.ts`・`center/src/plugin-catalog-update.ts`、`server/server/utils/bantou/catalog-prepare.ts:3` | プラグインのカタログの検証・保存・配布と、Kuroco での事前配置（`contract`・`kuroco` の subpath） |
| `center/scripts/build-bin.ts`・`center/scripts/jai-sdk-check.ts`・`desktop/scripts/build-sidecar.ts`・`protocol/src/guards.ts`・`protocol/src/server.ts`・`server/server/utils/bantou/catalog-store.ts` | comment に名前が出るだけ（import は無い） |
