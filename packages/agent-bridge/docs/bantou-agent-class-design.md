# BantouAgent の外形と責務（#107 改訂）

親 #81、前段 #103、I/F 文書は [bantou-agent-interface.md](./bantou-agent-interface.md)。

2026-12-22 に #107 が全面改訂された。この文書の旧版（host に 1 つの `BantouAgent`、`BantouAgentRun`、`BantouAgentAuthService` の 3 クラス）は撤回した。撤回した物の一覧は 8 章。

この文書が決めるのは、個別のエージェント実行インスタンス 1 つの外形と責務だけ。実装、公開の export、置く package、実行部の中身、外部の実行基盤との接続は決めない。

## 1. 利用例

BantouAgent（名称は仮）1 個は、論理的なエージェント実行 1 つに対応する。持つのは既存の所有者（Center は session ごとの会話、Server は Worker の 1 回の実行）。エージェント・モデル・作業場所・起動の設定は、所有者が今と同じ所で決めてから渡す。

### 1.1 Center の会話（所有者は `createAgentConversation`）
```ts
// --- Bantou が決める（今のまま）---
// エージェントの選択、request（cwd・profileRef・modelValue・env・instructions・mcpServers・
// permissionPolicy・resumeRef／newSessionId・providerOptions）、問いの繋ぎ（approvalBridge → AskBroker）
const instance = makeInstance(approvalBridge(askBroker, reason));   // 既存の AgentInstance

// --- 個別実行インスタンスを生成する（生成 = 開始。interactive は発言を受けずに始まる）---
const agent = createBantouAgent({ instance, request: { ...request, mode: "interactive", hooks, input: 空 }, signal });

// --- 共通の出力を 1 経路で受け、Bantou の形へ ---
(async () => { for await (const e of agent.events) onEvent(e); })();  // hub・state・会話の id の保存は Bantou

// --- 入力 ---
const receipt = await agent.send({ text, attachments });             // 最初の発言も追加の発言も同じ操作

// --- 実行中の操作（要る時だけ）---
await agent.interrupt();
await agent.setModel(modelValue);          // capabilities.setModel が false なら、Bantou が close → 続きから生成し直す
await agent.setPermissionMode(mode);

// --- 停止 ---
await agent.close();                       // 眠り・リセッション・起こし直しは、close の後に Bantou が新しく生成する
```

### 1.2 Server の Worker（所有者は `runPlugin`）
```ts
// --- Bantou が決める（今のまま）---
// queue・tracker、作業場所の用意、エージェントとモデルの選択、request の組み立て、中止の AbortController
const instance = agents.registry.create(agentId, agents.deps);       // 既存。問いは全部 deny の approval を渡している

// --- 生成（worker は最初の入力を生成時に渡す）---
const agent = createBantouAgent({ instance, request: { ...request, mode: "worker", outputSchema, timeoutMs, hooks, input }, signal: agentAbort.signal });

// --- 共通の出力を受け、Worker の結果へ ---
for await (const e of agent.events) { /* run_end まで読む。log・state・結果の通知は Bantou */ }

// --- 停止 ---
await agent.close();
```

どちらの例にもエージェント名での分岐は無い。エージェントが替わると変わるのは、所有者に渡ってくる `instance` と `request` の値だけ。ただし今の `worker.ts` と会話の所有者は、`request` を組み立てる所と中止の後始末にエージェント名の分岐を持っている（8.2 の 1・2）。BantouAgent を置いてもそこは消えない。

## 2. 外形

```ts
// 型はすべて既存の契約（agent-bridge/src/runtime/contract.ts・events.ts）の物をそのまま使う。新しい型は下の 2 つだけ。
type BantouAgentOptions = {
  /** 選択済みのエージェントの実行部。所有者が既存の registry から作って渡す */
  instance: AgentInstance;
  /** 起動の設定と最初の入力。所有者が組み立てる */
  request: RunRequest;
  /** 中止。`start` にそのまま渡す。abort で実行部が閉じ始める（`runtime/guard.ts:304` の `beginClose`）。意味は実行部の既存のまま */
  signal: AbortSignal;
};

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

declare function createBantouAgent(options: BantouAgentOptions): BantouAgent;
```

### 2.1 寿命と所有
- 1 個 = 生成から終端（`run_end`）までの 1 実行。turn ごとには作らない。対話では何回 `send` しても同じ 1 個。
- 予期しない終了からの自動の起こし直しは実行部が持つ（`agent-bridge/src/runtime/events.ts` の `DividerBody` の `restart`・`attempt`）。同じ 1 個のまま続く。
- 眠りからの起こし・リセッション・モデル変更に伴う起こし直しは、所有者が `close` してから `resumeRef` を付けて新しく生成する。終端の 1 個は使い回さない。
- 所有者は 4 か所。`center/src/agents/claude/conversation.ts:47`・`center/src/agents/codex/conversation.ts:57`・`center/src/temp/temp-chats.ts:267`（いずれも `createAgentConversation` を呼ぶ）と、`server/server/utils/bantou/worker.ts:225`（`registry.create`。`start` は `:226`）。host に 1 つの窓口や、実行の一覧は置かない。

### 2.2 BantouAgent が持つ責務
1. 所有者が選んだ実行部と起動の設定を受け、実行 1 つを始める事。
2. 入力・中断・実行中の設定変更・停止を、実行部の共通の操作へそのまま渡す事。
3. 実行部の共通の出力を、変えずに 1 経路で所有者へ渡す事。

持つのはこの 3 つだけで、中で値を作り替えない。エラーの表し方も既存のまま（`SendReceipt` の値、`AgentRuntimeError`）。

### 2.3 足さない物と理由
| 足さない物 | 理由 |
|---|---|
| `query` など `send` と同じ意味の操作 | 入力は `send` 1 つ。worker の最初の入力は生成時の `request.input` |
| `answerAsk`・`pendingAsks` | 問いの答えは、既存の `ToolApproval`（`instance` を作る時に所有者が渡す）で実行部へ戻っている。待ちの一覧・先着・記録は `AskBroker` |
| `runId`・`runToken`・`turnId` などの独自の id | Bantou 固有でない id を増やさない。続きに使う id は実行部が出す `provider_session` |
| 独自の event の型（旧 I/F 文書 4.4） | 実行部が既に共通化した `RuntimeEvent` を受ける。写し替えると正規化の二重化になる |
| `state`・`usage()`・`conversationRef` などの写しの属性 | 値は `events` に出る。所有者（`ConversationSupervisor`）が既に自分の状態として持っている |
| `ready`・`released` | 起動が済んだ事は最初の `status: idle`、子の終わりは会話側が既存の `RunHooks.onExit`（`agent-conversation.ts:425`）で受けている。Worker は `onExit` を登録していない |
| `availability`・`models`・`auth`・`history`・`terminate` | 実行 1 つとは寿命も責務も違う管理の操作。既存の箇所に残す（5 章） |
| 結果を包む独自の `Result`・エラーコードの表 | 既存の `RunErrorCode`・`AgentRuntimeError` をそのまま返す |

## 3. 操作ごとの対応表
位置は基点 `df0dae40`（I/F 文書の付録A と同じ基点）。`agent-conversation.ts` は `center/src/conversation/` の下、`worker.ts` は `server/server/utils/bantou/` の下、`resolvers/conversation.ts` は `center/src/graphql/` の下。

| 公開の操作 | 呼び出す Bantou 側の箇所 | 何が必要か | Bantou 側に残る処理 | 実行部から受け取る共通の結果・委譲する責務 |
|---|---|---|---|---|
| 生成（`createBantouAgent`） | `agent-conversation.ts:424`（`inst.start`）、`worker.ts:226` | 選んだエージェントで実行 1 つを始める。続きから始める。Worker は入力と結果の schema を渡す | エージェント・モデルの選択、`request` の組み立て、env の filter、二重起動の lock、起動前の関門、起動を待つ上限、作業場所の用意 | 起動、process と資源の寿命、エージェントごとの起動の差。受け取るのは `capabilities` と `events` |
| `events` | `agent-conversation.ts:283`、`worker.ts:262` | 発言・逐次出力・Tool Call と結果・task・問い・状態・使用量・会話の id・終端を順に受ける | hub への記録（`seq`・`epoch`）、`SupervisorState` の導出、会話の id の保存、最初の発言の結末、Worker の log と結果の通知 | event の正規化、Tool Call の集約、順序、終わる時に task・Tool Call を閉じる事、`run_end` を 1 回出す事 |
| `send` | `agent-conversation.ts:366`（`h.send`）。画面からは `resolvers/conversation.ts:148`、center の知らせは `sessions.ts:576`・`:3007` | 発言・追加の発言・添付を渡す | 入力の lock、添付の保存と id、送った発言の記録（sent-log）、`SendReceipt` から GraphQL の結果への写し、知らせの再送の判断 | 渡せたか（`accepted`）、積んだか（`queued`）、始まったか（`started`）。busy 中に割り込むか積むか（`capabilities.steer`） |
| `interrupt` | `agent-conversation.ts:479`（画面からは `resolvers/conversation.ts:207`） | 今の turn を止める | `ControlResult` への写し | turn を止める事。止まった事は `turn_end` の `interrupted`。止める turn が無い時は `AgentRuntimeError` |
| `setModel` | `agent-conversation.ts:480`（画面からは `resolvers/conversation.ts:192`、`schema-mutation.ts:53`） | 動いている実行のモデルを変える | 選べるモデルの決まり、未対応の時に `close` → 続きから生成し直す判断、区切り（divider） | 効く時（`capabilities.setModel` の `now`・`next_turn`・`false`） |
| `setPermissionMode` | `agent-conversation.ts:481`（画面からは `resolvers/conversation.ts:179`） | 許可の mode を変える | 一時チャットでは断る決まり、mode の選び方 | 効く時（`capabilities.setPermissionMode`） |
| `close` | `agent-conversation.ts:385`・`:447`、`worker.ts:269` | 実行を止める | 停止・眠り・リセッション・削除の判断、終端を待つ上限、queue の枠を返す事 | 穏やかに待ってから強く止める事、子と孫を残さない事、`run_end` |
| `capabilities` | `agent-conversation.ts:489` | 中断・設定変更・割り込み・画像・使用量・続きの可否を知る | 画面に出す可否、代わりの道の選び | `HandleCapabilities`（生成の時に決まり、後から変わらない） |
| `signal`（生成の引数） | `agent-conversation.ts:132`（`runAbort`）・`:426`（`start` へ渡す）・`:392`（`stopNow` の中の `abort`）、`worker.ts:127`（`agentAbort`）・`:260`（`start` へ渡す）・`:132`（`abort`） | 会話の停止、Worker の中止 | 中止の判断 | abort で実行部が閉じ始める事（`runtime/guard.ts:304`。意味は実行部の既存のまま） |
| `request.hooks`（生成の引数の中） | `agent-conversation.ts:425`（`onSpawn`・`onExit`）、`worker.ts:245-253`（`onSpawn`・`onRawLine`。`onExit` は登録していない） | 子の pid、子の終わり、診断の生の行 | pid の記録、queue の枠、log file | 既存の `RunHooks` のまま。BantouAgent は別の操作を足さない |

問いには公開の操作が無い。所有者が `instance` を作る時に渡す `ToolApproval` が答えの道で、Center は `approvalBridge`（`agent-conversation.ts:73`）で `AskBroker` に繋ぎ、Worker は全部 deny する（`server/server/utils/bantou/agents.ts:57`）。問いが出た事・片付いた事は `events`（`ask`・`ask_resolved`）で受ける。

## 4. インスタンスが受ける物と、Bantou 固有の管理の分け
| インスタンスから受ける（実行部の共通の出力） | Bantou 固有の管理（既存の持ち主） |
|---|---|
| `status`（starting・idle・running・waiting_ask・stopped・error） | `SupervisorState`・入力の lock・二重起動の lock（会話の supervisor、`process-guard.ts`） |
| `user_message`・`assistant_block`・`tool_call`・`tool_result`・`task` | 会話の履歴の保存・ページ・購読（`ConversationHub`） |
| `ask`・`ask_resolved` | 回答者・先着・履歴（`AskBroker`） |
| `context`（使用量） | 画面の使用量への繋ぎ（`usage-wiring.ts`） |
| `provider_session`（会話の id） | session・Worker の state への保存 |
| `divider`（`restart`） | 区切りのうち resession・wake（`sessions.ts`） |
| `turn_end`・`run_end`・`notice` | Worker の結果の通知、queue・tracker、log file |
| `resync`（型（`ConversationEventBody`）には含まれるが、実行部の source（`agent-bridge/src`。test を除く）に出す箇所は無い。出しているのは `ConversationHub`（`conversation-hub.ts:126-127`）で、購読者への取り直しの合図） | 購読の取り直し（`ConversationHub`）。所有者はインスタンスからの `resync` を前提にしない |
| `ask_order`・`send_wait`（包みが取る印。`events.ts:76`・`:83`） | 会話の所有者は読んで履歴に足さない（`agent-conversation.ts:221-223`）。問いそのものは `AskBroker` が履歴に入れる |

## 5. 旧 I/F 文書の 28 項目の再分類
分類: **実行** = BantouAgent の公開の操作。**管理** = 実行 1 つとは寿命・責務が違い、既存の箇所に残す（新しい管理クラスは設計しない）。**Bantou** = 所有者の側の既存の処理。**実行部** = 共通実行部の責務で、BantouAgent は受け取るだけ。

| # | 機能 | 分類 | 置き場 |
|---|---|---|---|
| 1 | 使えるかの確かめ | 管理 | 既存の `AgentInstance.probe`（`center/src/agents/registry.ts:73`、`server/.../agents.ts:123`・`:176`）、`center/src/named-agents.ts:338` |
| 2 | モデルの一覧 | 管理 | 既存の catalog（`runtime/model-list.ts`・`runtime/catalog.ts`、`center/src/agent-catalogs.ts`、`server/.../agents.ts:154`） |
| 3 | 対話の起動 | 実行 | 生成 |
| 4 | 続きから・新しい会話の id | 実行 | 生成の `request.resumeRef`・`newSessionId`。どちらを渡すかは Bantou |
| 5 | 逐次出力・確定・Tool・task | 実行 | `events`。正規化と集約は実行部 |
| 6 | 会話の id の知らせ | 実行 | `events` の `provider_session`。保存は Bantou |
| 7 | 状態 | 実行／Bantou | `events` の `status`。`SupervisorState` は Bantou が導く |
| 8 | 発言・追加の発言・添付 | 実行 | `send` |
| 9 | 最初の発言 | Bantou | いつ送るか・結末の覚え（`firstMessage`・`onFirstMessage`）。送る操作は `send` |
| 10 | 中断 | 実行 | `interrupt` |
| 11 | 承認・質問・計画 | Bantou／実行部 | `AskBroker` と、生成前に渡す `ToolApproval`。出た事は `events` |
| 12 | 許可の mode の変更 | 実行 | `setPermissionMode` |
| 13 | モデルの変更 | 実行 | `setModel`。未対応の時の起こし直しは Bantou |
| 14 | 停止・起こし直し・眠り・リセッション | 実行／Bantou | `close`・生成の `signal` と新しい生成。判断と区切りは Bantou |
| 15 | 予期しない終了からの復帰 | 実行部 | 実行部が起こし直す。`events` の `divider`（`restart`）で受ける |
| 16 | 使用量 | 実行 | `events` の `context`。JAI の実測は既存の `providerOptions` の `onUsage` のまま |
| 17 | 追加指示・MCP | 実行 | 生成の `request.instructions`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | 実行 | 生成（`mode: worker`・`input`・`outputSchema`）と `events` の `run_end` |
| 19 | Worker の中止・時間切れ | 実行 | 生成の `signal`・`request.timeoutMs`、`close` |
| 20 | 子の終わりを待つ | 実行部 | 会話側は既存の `RunHooks.onExit`（`request.hooks`）のまま。Worker は `onExit` を使わず、`onSpawn` で控えた pid を Claude の中止の後に `groupGone` で待つ（`worker.ts:271`）。queue の枠は Bantou |
| 21 | 診断の記録 | 実行部 | 既存の `RunHooks.onRawLine` のまま。log file は Bantou |
| 22 | 残った実行の後始末 | 管理 | 既存の箇所（`temp/temp-chats.ts:328-334`、`server/.../running.ts:92`、`process-guard.ts`） |
| 23 | 一時チャット | 実行 | 所有者の 1 つ。生成と `close` |
| 24 | ログイン | 管理 | 既存の `center/src/agent-login.ts`（`AgentLoginManager`） |
| 25 | 資格情報の投入 | 管理 | 既存の `center/src/agent-credential.ts` |
| 26 | 履歴の取り込み | 管理 | 既存の `center/src/conversation/history-import.ts` |
| 27 | エージェント固有の起動の設定 | 実行 | 生成の `request.providerOptions`（既存の型のまま。値は Bantou の設定から） |
| 28 | 画面（UI・Web・Desktop） | Bantou | 変えない（Center の GraphQL だけを呼ぶ） |

## 6. 付録A（I/F 文書）の再分類
行は I/F 文書の付録A の順。

### 6.1 A.2 会話（14 行）
| 位置 | 分類 | 置き場 |
|---|---|---|
| `sessions.ts:761`（`s.start()`） | 実行／Bantou | 所有者の中で生成。`running`・`locked`・`gate` は Bantou |
| `sessions.ts:881`・`:924`・`:627`（`conversationLaunch`） | Bantou | 生成に渡す設定を決める所。8 章の未検証 1 |
| `sessions.ts:576`・`:3007`（`s.send`） | 実行 | `send` |
| `resolvers/conversation.ts:148` | 実行／Bantou | `send`。lock と結果の写しは Bantou |
| `resolvers/conversation.ts:207` | 実行 | `interrupt` |
| `schema-mutation.ts:53`、`resolvers/conversation.ts:192`、`agents/jai/supervisor.ts:294` | 実行／Bantou | `setModel`。起こし直しの判断は Bantou |
| `resolvers/conversation.ts:179` | 実行／Bantou | `setPermissionMode`。一時チャットの断りは Bantou |
| `resolvers/conversation.ts:82`・`:166` | Bantou | `AskBroker` |
| `sessions.ts:797`（`s.stop`） | 実行 | `close` |
| `sessions.ts:3003`・`:3127` | Bantou | 会話の supervisor の状態 |
| `agent-conversation.ts:218` | 実行 | `events` の `provider_session` |
| `temp/temp-chats.ts:314`・`:328`・`:334` | 実行／管理 | 生成・`close`。pid の記録は既存のまま（8 章の未検証 2） |
| `agents/jai/supervisor.ts:203`・`:246`・`:278` | 実行部 | 契約の plugin を通さない別の作り。同じ外形に載せるのは実行部の側の仕事で、今回決めない（8 章の未検証 3） |
| `process-guard.ts:43`・`:59` | 管理 | 二重起動の lock と残りの回収。既存のまま |

### 6.2 A.3 端末の道（10 行）
基点ではこの道でエージェントを起こさない（I/F 文書 A.3）。

| 位置 | 分類 | 置き場 |
|---|---|---|
| `remote-control.ts:615`（`start`） | 無し | 基点で必ず断る経路 |
| `remote-control.ts:710`・`:766`（`buildLaunch`） | Bantou | A.2 の `conversationLaunch` と同じ |
| `remote-control.ts:685`・`:1020` ほか（止め） | 無し | 基点で到達しない。会話の停止は `close` |
| `daemon.ts:610`・`:659`・`:632` | Bantou | 終了の時に所有者が `close`。同期の止めは既存のまま |
| `remote-control.ts:435`（`reap`）ほか | 管理 | 既存の後始末 |
| `remote-control.ts:938`・`:959`（`enqueueNotice`） | 実行／Bantou | `send`。道の選びと再送の判断は Bantou |
| `status`・`list` | Bantou | session の一覧 |
| `noticeProbe` ほか | Bantou | `events`（`user_message`・`status`・`turn_end`）を見て決める |
| `add`・`remove`・`setInstructions` ほか | Bantou | session の設定。次の生成の `request` に入る |
| `resetLogin` ほか、`agents/claude/login.ts` | 管理 | ログインの既存の箇所 |

### 6.3 A.4 Worker（7 行）
| 位置 | 分類 | 置き場 |
|---|---|---|
| `worker.ts:226` | 実行 | 生成 |
| `worker.ts:262` | 実行 | `events` |
| `worker.ts:127`・`:191` | 実行／実行部 | 生成の `signal`。子の終わりは `onExit` を使わず、Claude の中止の後に `groupGone` で待つ（`:271`。`:191` のコメントは `onExit` と書くが、登録は `onSpawn`・`onRawLine` だけ） |
| `worker.ts:269` | 実行 | `close` |
| `worker.ts:367` | Bantou | `events` で受けた会話の id を state へ保存 |
| `server/.../agents.ts:57` | Bantou | 全部 deny の `ToolApproval` を渡す |
| `server/.../running.ts:92` | 管理 | 実行中の記録。既存のまま |

### 6.4 A.5（6 行）
| 位置 | 分類 | 置き場 |
|---|---|---|
| 使えるかの確かめ | 管理 | 5 章 #1 |
| モデルの一覧 | 管理 | 5 章 #2 |
| ログイン・資格情報（`schema-mutation.ts:15`・`:23`） | 管理 | 5 章 #24・#25 |
| 使用量（`usage-wiring.ts:12`、`agent-events.ts:17`） | 実行／Bantou | `events` の `context`。画面への繋ぎは Bantou |
| 履歴（`history-import.ts`） | 管理 | 5 章 #26 |
| 眠り・再起動・option（`schema-mutation.ts:40`・`:51`・`:55`） | Bantou | `close` と新しい生成の組み合わせ |

### 6.5 A.6〜A.9
- A.6（画面）: 変えない。BantouAgent を直接は使わない。
- A.7（エージェントを動かさない子 process）: 対象外のまま。
- A.8・A.9: 実行部の内側か対象外。BantouAgent が足す操作は無い。

## 7. 既に決まっている機能要件の置き場
3 つとも機能の要件として残す。BantouAgent には割り当てない。

| 要件 | 置き場 |
|---|---|
| モデルの一覧が取れない時に自由入力へ落とさない | モデルの選択（管理。5 章 #2 と画面）。BantouAgent は選ばれた `modelValue` を受けるだけ |
| ログインの表示 code と期限を画面へ返し、log・保存する記録・会話の出力に出さない | ログイン（管理。5 章 #24） |
| 背景の task は通常の turn の終わりで閉じず、実行の終わりで閉じる | 実行部（`contract.ts` の `AgentHandle` の注記にある plugin の責任）。BantouAgent は `events` の `task` を受けるだけ |

## 8. 撤回した物・未検証の事

### 8.1 撤回した旧設計
- host に 1 つの `BantouAgent`（`agentId` を毎回渡す窓口）、`BantouAgentRun`、`BantouAgentAuthService`、生成窓口と注入の型（`BantouAgentDeps`）。
- 旧 I/F 文書の `availability`・`models`・`history`・`terminate`・`auth` を BantouAgent の操作とした割り当て。
- 独自の event の型、`runId`・`runToken`・`turnId`、`ready`・`released`・`usage()`・`pendingAsks`・`answerAsk`、独自の状態（`AgentRunState`）とエラーコード（`AgentErrorCode`）。
- 旧版の 9 章（受入条件 C1〜C12）と、ログインの状態の対応表。

### 8.2 未検証・判断を仰ぐ事
1. `conversationLaunch`（`sessions.ts:627` ほか）が組む command・args を、所有者が今も読んでいる（`agents/claude/conversation.ts:41`・`:43`、`agents/codex/conversation.ts:35`、`temp/temp-chats.ts:239`・`:251`・`:255`・`:256`）。エージェントごとの実行 file と引数が利用側に残っている箇所で、BantouAgent を置くだけでは無くならない。実行部へ寄せるかは今回決めていない。
2. 利用側に pid とエージェント名の分岐が残る箇所は、既存の `RunHooks.onSpawn` のまま残る。pid は `temp/temp-chats.ts:328`・`agent-conversation.ts:425`・`worker.ts:247`。エージェント名の分岐は `worker.ts:186` の `isClaude`（`:221`・`:238`・`:242`・`:243` の `request` の組み立て、`:249` の子の止め、`:271` の中止の後の待ち、`:367`・`:373` の会話の id の保存）。BantouAgent に代わりの操作を足していないので、「利用側にエージェント名の分岐と pid を残さない」を満たすには実行部の側の対応が要る。今回は決めていない。
3. JAI の会話（`agents/jai/supervisor.ts`）は契約の plugin を通さない。同じ外形に載せる道筋は今回決めていない。
4. 外形は既存の `AgentHandle` とほぼ同じ形になった。足しているのは、所有者が Center と Server で同じ 1 つの型を持つ事と、生成の入口が 1 つになる事だけ。別の型として置く価値が在るか、`AgentHandle` をそのまま使うかは、サムの判断を仰ぐ。
5. 置く package と export は決めていない。

## 9. 独立レビューの結果
2026-12-22、#107 の改訂後の本文を基準に、経緯を渡さない別セッションでレビューした（対象は修正前の作業ツリー）。

判定は「必須の指摘を直せば受入可」。第一判定の 3 点（1 実行 1 インスタンスの細い接合層か、下層の共通機能を複製していないか、既存の呼び出しが対応表に在るか）は、いずれも違反なし。

| 重さ | 指摘 | 対応 |
|---|---|---|
| 必須 | 対応表の基点の commit が 2 文書で違う（`df0dae40` と `e4cc39e9`） | `df0dae40` に揃えた。`e4cc39e9` からの変更は文書だけで source は同じ、と I/F 文書の付録A に記した |
| 必須 | Worker が `RunHooks.onExit` で子の終わりを待つ、と書いていた。source の登録は `onSpawn`・`onRawLine` だけ | 3 章に `request.hooks` の行を足し、5 章 #20・6.3、I/F 文書の 6 章 #20 を source に合わせた |
| 推奨 | `resync` が I/F 文書に在り、4 章の表に無い | 両方の表に同じ行を入れた。実行部は出さず、出すのは `ConversationHub` と記した |
| 推奨 | 「abort は close と同じ」は契約に無い同値 | 「`start` にそのまま渡す。意味は実行部の既存のまま」に弱め、`runtime/guard.ts:304` を示した |
| 任意 | I/F 文書の 8 章が実装の受入条件まで書く | 後続の Issue へ引き継ぐ条件で、今回は決めない、と章の頭に記した |
| 推奨 | 5 章 #28 の項目名が I/F 文書と違う | 「画面（UI・Web・Desktop）」に揃えた |

修正の後に、作者の側で機械的に照合した（独立レビューではない）。

- 両文書が引く `file:行` 355 件: file が在り、行は範囲内。script が挙げた 6 件は誤検出（`.mjs` を拾えず直前の file に結び付けた物と、関数の先頭行を指す引用）で、引用先の行を読んで説明と合う事を確かめた。
- 5 章の 28 行と I/F 文書の 6 章の 28 行は 1 対 1 で、分類の食い違いは無い。
- 利用側（`center/src`・`server/server`。test を除く）で `start`・`events`・`send`・`close` を直に呼ぶ 6 箇所は、すべて 3 章に在る。
- 表の列数の不揃い、閉じていない code fence、切れた節参照は無い。

残っている事。

- 修正の後の文書（commit `1d9fe5ca`）は、経緯を渡さない別セッションで再レビューした。前回の 6 件は直っているとの判定。第一判定の 3 点目に違反が 1 件在り、判定は「差し戻し」。会話側も `start` に `AbortSignal` を渡す（`agent-conversation.ts:426`）のに、3 章の `signal` の行と I/F 文書の 6 章が Worker だけを挙げていた。3 章の `signal` の行と I/F 文書の 6 章 #14 に会話側を足した。
- この再レビューは、`df0dae40` と `e4cc39e9` の source が同じ事、付録A の `file:行` の網羅、I/F 文書の 1〜5 章の全文は確かめていない。
- 上の 1 件の修正の確認の結果は、文書でなく PR #109 のコメントに記す。
- レビューは `agent-conversation.ts`・`worker.ts`・`contract.ts`・`events.ts` の全文を読んで行った。付録A のほかの file は、上の機械的な照合だけ。
- 8.2 の 5 点は未決のまま。とくに 4（`AgentHandle` と別の型にする価値）はサムの判断を仰ぐ。
