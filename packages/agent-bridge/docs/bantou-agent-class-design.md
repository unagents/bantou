# BantouAgent の外形と責務（#107 改訂 2）

親 #81、前段 #103、I/F 文書は [bantou-agent-interface.md](./bantou-agent-interface.md)。型の定義は I/F 文書の 4 章に置き、この文書は責務・対応表・利用例を書く。

経過。
- 2026-12-22 に #107 が全面改訂され、旧版（host に 1 つの `BantouAgent`、`BantouAgentRun`、`BantouAgentAuthService` の 3 クラス）を撤回した。
- 続く版（既存の `AgentHandle` と同じ形を作り、そのまま転送する外形）は、サムの再レビュー（PR #109 のコメント 7940145153）で差し戻された。理由は、Bantou 固有の接合を持たない事と、利用側に `providerOptions`・command／args・pid・エージェント名の分岐を残す事。
- この版は、同じコメントの確定 5 点に沿って書き直した物。確定と反映先は 8.2。

決めない物: 実装、実行部の中身と下層の契約、外部の実行基盤との接続。実コードは変えない。

## 1. 利用例

BantouAgent（名称は仮）1 個は、論理的なエージェント実行 1 つに対応する。持つのは既存の所有者（Center は session ごとの会話、Server は Worker の 1 回の実行）。所有者は、選んだエージェントと意味の設定を渡して生成し、入力を渡し、Bantou 用の出力を 1 経路で受けて、自分の持ち物（hub・lock・queue・state）へ入れる。

### 1.1 Center の会話（所有者は `createAgentConversation`）
```ts
// --- Bantou が決める（session の設定から。今と同じ所）---
const agent = createBantouAgent({
  agentId,                               // 選択済みのエージェント。この後にエージェント名の分岐は無い
  mode: "interactive",
  cwd, profileRef, modelValue, env,
  instructions, mcpServers, permissionPolicy,
  conversation: resumeSessionId ? { resume: resumeSessionId } : { fresh: newSessionId },
  settings,                              // 意味の設定（3.2）。command・args・providerOptions は渡さない
  approval: approvalBridge(askBroker),   // 問いの答えの道。待ち・先着・履歴は AskBroker
});

// --- Bantou 用の出力を 1 経路で受け、所有者が自分の持ち物へ入れる（別の task で読み続ける）---
for await (const o of agent.outputs) {
  switch (o.kind) {
    case "record": stamp(o.body); break;                   // ConversationHub へ保存
    case "state": setState(o.state, o.cause); break;       // 入力の lock・budget・画面の状態
    case "conversation": rememberSessionId(o.id); break;   // session へ保存
    case "restart": onRestart(o.attempt); break;
    case "resource": remember(o.ref); break;               // 二重起動の lock の記録
    case "end": finishRun(o.result); break;                // 実行が止まった
  }
}

// --- 入力（最初の発言も追加の発言も同じ操作）---
const receipt = await agent.send({ text, attachments });

// --- 実行中の操作（要る時だけ）---
await agent.interrupt();
await agent.setModel(modelValue);          // capabilities.setModel が false なら、Bantou が stop → 続きから生成し直す
await agent.setPermissionMode(mode);

// --- 停止 ---
await agent.stop();                        // 返った時点 = 資源の解放まで済んだ。ここで lock を外す
```

### 1.2 Server の Worker（所有者は `createWorkerJob` の中の `runPlugin`）
```ts
// --- Bantou が決める（今と同じ所）: queue・tracker、作業場所、エージェントとモデルの選択 ---
const agent = createBantouAgent({
  agentId, mode: "worker",
  cwd, profileRef: "default", modelValue, env,
  instructions: WORKER_GUIDE, mcpServers, permissionPolicy,
  conversation: resume ? { resume: providerSessionId } : { fresh: sessionId },
  settings,
  approval: denyAll,
  worker: { input: { text: prompt }, outputSchema, timeoutMs },
  diagnostics: true,
});
onAbort(() => void agent.stop());          // queue からの中止

let result;
for await (const o of agent.outputs) {
  if (o.kind === "end") { result = o.result; break; }
  if (o.kind === "diagnostic") rawLog(o.line);                     // log file
  else if (o.kind === "resource") recordRunning(workerId, o.ref);  // 実行中の記録
  tracker.touch();
}
await agent.stop();                        // 資源の解放まで待ってから queue の枠を返す
notify(interpretAgentResult(result, sid)); // 結果の通知は Bantou
```

どちらの例にも、エージェント名での分岐・command／args・`providerOptions`・pid を使った止めは無い。エージェントが替わると変わるのは `agentId` と設定の値だけ。

## 2. 外形と責務

型の定義は I/F 文書の 4 章。外へ出すのは、実行インスタンスの型（`BantouAgent`・`BantouAgentOptions`・`BantouAgentSettings`・`BantouAgentOutput` と、その中で使う小さい型）と、生成の窓口 `createBantouAgent` だけ。置き場は `packages/agent-bridge/src/bantou-agent/` を予定し、既存の `runtime/`・`plugins/` とは混ぜない（今回は作らない）。

| 操作・属性 | 引数 | 結果 | 用途 |
|---|---|---|---|
| `createBantouAgent` | `BantouAgentOptions`（選択済みの `agentId`、mode、作業場所、profile、モデル、env、追加指示、MCP、許可、会話の続き、意味の設定、問いの答えの道、Worker の入力） | `BantouAgent`。生成が開始を兼ねる | 実行 1 つを始める |
| `outputs` | 無し | `AsyncIterable<BantouAgentOutput>`。読み手は 1 つ。`end` が最後の 1 件 | Bantou 用の出力を 1 経路で受ける |
| `send` | `RunInput`（文・添付） | 既存の `SendReceipt` | 発言・追加の発言 |
| `interrupt` | 無し | `BantouControlResult` | 今の turn を止める |
| `setModel` | `modelValue` | `BantouControlResult` | 動いている実行のモデルを変える |
| `setPermissionMode` | `mode` | `BantouControlResult` | 許可の mode を変える |
| `stop` | `{ restarting? }` | `Promise<void>`。解決 = 資源の解放まで済んだ | 実行を止める |
| `capabilities` | 無し | 既存の `HandleCapabilities` か `null`（起動が済む前） | 中断・設定変更・割り込みの可否を知る |

既存の呼び出し元は 3.1。

### 2.1 寿命と所有
- 1 個 = 生成から終わり（`end`）までの 1 実行。turn ごとには作らない。対話では何回 `send` しても同じ 1 個。
- 予期しない終了からの自動の起こし直しは実行部が持つ。同じ 1 個のまま続き、`restart` の出力で知らせる。
- 眠りからの起こし・リセッション・モデル変更に伴う起こし直しは、所有者が `stop` してから `conversation: { resume }` を付けて新しく生成する。終わった 1 個は使い回さない。
- 所有者は、Center の会話（`center/src/conversation/agent-conversation.ts:114` の `createAgentConversation`。呼ぶのは `center/src/agents/claude/conversation.ts:47`・`center/src/agents/codex/conversation.ts:57`・`center/src/temp/temp-chats.ts:267`）、JAI の会話（`center/src/agents/jai/supervisor.ts`。3.5）、Worker（`server/server/utils/bantou/worker.ts:185` の `runPlugin`）。host に 1 つの窓口や、実行の一覧は置かない。

### 2.2 BantouAgent が持つ責務（接合の中身）
BantouAgent は共通の実行を内側に 1 つ持ち、Bantou のアプリケーションが要る形へ接合する。今この接合は `agent-conversation.ts` の `onEvent`（`:215-277`）と操作の結果の写し（`:297`）に在り、Worker と JAI の経路は別の書き方をしている。それを 1 か所に集める。

| 実行部から受ける共通の出力 | BantouAgent が作る Bantou 用の形 | 今の位置（`agent-conversation.ts`） | 所有者に残る処理 |
|---|---|---|---|
| `provider_session` | `conversation`（会話の id） | `:218-219` | session・Worker の state への保存 |
| `ask_order`・`send_wait`（内部の印） | 出さない | `:221-223` | 無し。問いそのものは `AskBroker` が履歴に入れる |
| `status` | `state`（`starting`・`ready`・`busy`・`stopped`・`failed` への写し。起動の途中の `running` は状態を動かさない。止めている間は動かさない）と、履歴に残す物だけの `record`（`running` と `permissionMode` を運ぶ物。内部の印 `cause`・`record`・`stateOnly` を外す） | `:110`・`:255-271` | 入力の lock、budget、画面の状態、起動が済んだ事の判断 |
| `divider`（`restart`） | `restart`（何回目か）と `record` | `:244-254` | 開いた turn を閉じる事、`onRestart`、hub への保存 |
| `run_end` | `end`（1 実行に 1 回。結果は既存の `RunResult`。止める前に失敗が決まっていた印も運ぶ）。この後 `outputs` が閉じる | `:224-243` | 終わりの扱い（失敗の知らせ、開いた turn を閉じる事、起動の結果）、Worker の結果の通知 |
| それ以外（発言、文と思考、Tool Call と結果、task、問い、使用量、turn の終わり、知らせ） | `record`（既存の `ConversationEventBody` のまま。起こし直しの為の停止の間は、中断された `tool_result` の文を差し替える） | `:272-275` | hub への保存（`seq`・`epoch`）、Worker は読み捨て |
| process を起こした・終わった知らせ（既存の `RunHooks.onSpawn`・`onExit`） | `resource`（記録に入れる値。終わったら `null`） | `:425` | lock・実行中の記録への保存（3.3） |
| 診断の生の行（既存の `RunHooks.onRawLine`） | `diagnostic`（`diagnostics: true` の時だけ） | `worker.ts:253-256` | log file への書き込み |
| 操作の例外（`AgentRuntimeError`） | `BantouControlResult`（届かない・未対応・失敗の区別） | `:297` | GraphQL の結果への写し |
| 停止の完了（閉じ終わり、終わりまで読み切った事、process が残っていない事） | `stop` の解決 | `:385-392` | lock を外す事、queue の枠を返す事、待つ上限 |

BantouAgent が再実装しない物: event の正規化、Tool Call の集約、順序、終わる時に Tool Call・task を閉じる事、起動と process の寿命、起こし直し、エージェントごとの起動の差。いずれも実行部から受け取るだけ。

所有者に残す物: `ConversationHub` の保存・ページ・購読、`AskBroker` の回答者・先着・履歴、通知先、queue・tracker、session・Worker の記録、二重起動の lock、起動前の関門、起動と停止を待つ上限、最初の発言をいつ送るか、送った発言の記録、再起動の判断。`agent-conversation.ts:187-201` の「終わりに残った Tool Call・task を閉じる保険」も、hub への書き込みなので所有者に今のまま残す。

Center 用と Worker 用で、実行の操作を別々には持たない。同じ BantouAgent を使い、出力の先の処理だけが所有者ごとに違う。

### 2.3 足さない物と理由
| 足さない物 | 理由 |
|---|---|
| `query` など `send` と同じ意味の操作 | 入力は `send` 1 つ。Worker の最初の入力は生成の `worker.input` |
| `answerAsk`・`pendingAsks` | 問いの答えは、生成の `approval`（既存の `ToolApproval`）で実行部へ戻る。待ちの一覧・先着・記録は `AskBroker` |
| `runId`・`runToken`・`turnId` などの独自の id | Bantou 固有でない id を増やさない。続きに使う id は実行部が出す会話の id |
| 実行部の event を写し替えた独自の event の型 | 会話の中身は既存の `ConversationEventBody` のまま `record` で運ぶ。`BantouAgentOutput` のほかの種類は、今 所有者が callback と内部の変数で受けている Bantou の側の区切り（状態・会話の id・起こし直し・記録の値・終わり）を 1 経路に並べた物 |
| `state`・`usage()`・`conversationRef` などの写しの属性 | 値は `outputs` に出る。所有者（`ConversationSupervisor`）が既に自分の状態として持っている |
| `signal`・`instance`・`request` を受ける生成 | 前の版の形。実行部の作り方と起動の要求の組み立てを利用側に残すので撤回した（8.1） |
| pid を返す属性、kill の操作 | 止めは `stop`、記録の値は `resource`。利用側は pid で止めない・待たない（3.3） |
| `availability`・`models`・`auth`・`history`・`terminate` | 実行 1 つとは寿命も責務も違う管理の操作。既存の箇所に残す（5 章） |
| 独自のエラーコードの表 | 終わりの理由は既存の `RunResult`・`RunErrorCode` のまま運ぶ |

## 3. 対応表
位置は基点 `df0dae40`（I/F 文書の付録A と同じ基点）。path の縮め: `agent-conversation.ts` は `center/src/conversation/`、`worker.ts` は `server/server/utils/bantou/`、`resolvers/conversation.ts` は `center/src/graphql/`、`claude/conversation.ts`・`codex/conversation.ts`・`jai/conversation.ts`・`jai/supervisor.ts` は `center/src/agents/`、`temp-chats.ts` は `center/src/temp/`、`sessions.ts` は `center/src/` の下。

### 3.1 操作ごと
| 公開の操作 | 呼び出す Bantou 側の箇所（今） | 何が必要か | Bantou 側に残る処理 | 実行部から受け取る共通の結果・委譲する責務 |
|---|---|---|---|---|
| 生成（`createBantouAgent`） | `agent-conversation.ts:423-427`（`o.agent(...)` と `inst.start`）、`worker.ts:225-261`（`registry.create` と `inst.start`）、`jai/supervisor.ts:277-278` | 選んだエージェントで実行 1 つを始める。続きから始める。Worker は入力と結果の schema を渡す | エージェント・モデルの選択、意味の設定の値、env の filter、二重起動の lock、起動前の関門、起動を待つ上限、作業場所の用意 | 実行 file の解決、command・args・`providerOptions` の組み立て、起動、process と資源の寿命、エージェントごとの起動の差 |
| `outputs` | `agent-conversation.ts:283`（`for await h.events` → `onEvent`）、`worker.ts:262-265`、`jai/supervisor.ts:211`（`emit`）・`:221`・`:231`・`:233` | 会話の中身・状態・会話の id・起こし直し・終わりを順に受ける | 2.2 の表の右の列 | event の正規化、Tool Call の集約、順序、終わりを 1 回出す事 |
| `send` | `agent-conversation.ts:366`（`h.send`）。画面からは `resolvers/conversation.ts:148`、center の知らせは `sessions.ts:576`・`:3007`。JAI は `jai/supervisor.ts:246` | 発言・追加の発言・添付を渡す | 入力の lock、添付の保存と id、送った発言の記録（sent-log）、`SendReceipt` から GraphQL の結果への写し、知らせの再送の判断 | 渡せたか・積んだか・始まったか。busy 中に割り込むか積むか。添付の渡し方の差（JAI は path を文に足す。`jai/supervisor.ts:245`） |
| `interrupt` | `agent-conversation.ts:479`（画面からは `resolvers/conversation.ts:207`）、`jai/supervisor.ts:289` | 今の turn を止める | 止め始めた後は届かない扱いにする事（`:479`）、GraphQL の結果 | turn を止める事。止まった事は `record` の `turn_end` |
| `setModel` | `agent-conversation.ts:480`（画面からは `resolvers/conversation.ts:192`、`schema-mutation.ts:53`）、`jai/supervisor.ts:292` | 動いている実行のモデルを変える | 選べるモデルの決まり、未対応の時に `stop` → 続きから生成し直す判断、区切り | 効く時（`capabilities.setModel`） |
| `setPermissionMode` | `agent-conversation.ts:481`（画面からは `resolvers/conversation.ts:179`）、`jai/supervisor.ts:297` | 許可の mode を変える | 一時チャットでは断る決まり、mode の選び方 | 効く時（`capabilities.setPermissionMode`）。未対応は `BantouControlResult` の `unsupported` |
| `stop` | `agent-conversation.ts:385-392`・`:447`、`worker.ts:132-145`・`:269-271`、`jai/supervisor.ts:304` | 実行を止め、資源の解放まで待つ | 停止・眠り・リセッション・削除の判断、開いた問いの取り消し（`:384`）、待つ上限（`:388`）、lock・queue の枠を返す事 | 穏やかに待ってから強く止める事、子と孫を残さない事、解放が済んだ知らせ（3.3） |
| `capabilities` | `agent-conversation.ts:489`、`jai/supervisor.ts:317` | 中断・設定変更・割り込み・画像・使用量・続きの可否を知る | 画面に出す可否、代わりの道の選び | 既存の `HandleCapabilities` |

問いには公開の操作が無い。生成の `approval`（既存の `ToolApproval`）が答えの道で、Center は `approvalBridge`（`agent-conversation.ts:73`）で `AskBroker` に繋ぎ、一時チャットは判定してから繋ぎ（`temp-chats.ts:277-287`）、Worker は全部 deny する（`server/server/utils/bantou/agents.ts:57`）。

### 3.2 起動の設定（確定 1）。利用側の command／args・実行 file・`providerOptions` の全件
分類: **値** = Bantou が目的の値として渡す（I/F 文書 4.1 の項目）。**委譲** = 実行部が担う（この文書では中身を作らない）。

| 位置 | 今 利用側が持つ物 | 分類 | 置換先 |
|---|---|---|---|
| `sessions.ts:557-558`・`:627`・`:881`・`:924` | `conversationLaunch`。端末の起動と同じ command・args を組み、会話の所有者へ渡す | 値 | session の設定から `BantouAgentOptions` の値を直に決める。args を経由しない。`:643` の session の token は Bantou のまま |
| `claude/conversation.ts:41` | 実行 file（`launch.command`・`configuredExecutable`） | 委譲 | 実行 file の解決。利用側は `agentId` だけ |
| `claude/conversation.ts:43` | `claudeStreamOptsFromArgs(launch.args)`。args からモデル・許可の mode・追加指示・plugin の dir・MCP・設定を拾い直す | 値 | `modelValue`・`permissionPolicy.mode`・`instructions`・`settings.pluginDirs`・`mcpServers`・`settings.agentSettings` |
| `claude/conversation.ts:44-45`・`:54` | plugin と registry を作り、`"claude"` で `create` | 委譲 | `createBantouAgent` の内側。test の差し替え（`overrides` の path・`prefixArgs`・`driverFactory`）も実行部の側 |
| `claude/conversation.ts:62-68` | `providerOptions.claude` | 値 | 上の 4 つの値（追加指示・plugin の dir・MCP・設定）。`providerOptions` を組むのは実行部 |
| `codex/conversation.ts:34` | `codexAppServerFromArgs(launch.args)`。モデルと追加の引数を拾う | 値／委譲 | モデルは `modelValue`。追加の引数は `settings.userPassthrough`（中身は 8.3 の 4） |
| `codex/conversation.ts:35` | 実行 file | 委譲 | 実行 file の解決 |
| `codex/conversation.ts:33`・`:74` | 書ける dir（`addDirs` → `writableRoots`） | 値 | `settings.writableDirs` |
| `codex/conversation.ts:76` | 利用者の codex の設定の読み（network の可否） | 委譲 | エージェント自身の設定の読み |
| `codex/conversation.ts:41-48`・`:78` | `onResumed`。続きの時に前の会話（thread の turns）を受けて hub へ取り込む | 委譲／Bantou | 前の会話を受ける事は実行部。hub が空の時だけ取り込む判断と取り込み（`importHistoryIfEmpty`）は Bantou（5 章 #26）。受け渡しの形は 8.3 の 5 |
| `codex/conversation.ts:50-56`・`:64` | plugin と registry を作り、`"codex"` で `create` | 委譲 | `createBantouAgent` の内側 |
| `codex/conversation.ts:72-80` | `providerOptions.codex` | 値／委譲 | 上の各行の通り |
| `temp-chats.ts:227` | 実行 file・前置きの引数・引数 | 委譲 | 実行 file の解決と引数の組み立て |
| `temp-chats.ts:229-245` | 書き込みを止める壁（macOS の sandbox）。profile と一時 dir の用意・確かめ（`:232-236`）、command の包み（`:239`）、引数と env の直し（`:237-240`） | 値／委譲 | 壁を掛けるという設定と、用意した profile・一時 dir は `settings.sandbox`。用意と確かめ、用意できない時に開かない判断は Bantou のまま。command の包みと引数の直しは実行部 |
| `temp-chats.ts:251`・`:295-302` | args から拾い直した値と `providerOptions.claude` | 値 | `claude/conversation.ts:43`・`:62-68` と同じ |
| `temp-chats.ts:252-266`・`:275` | plugin と registry、`resolveClaude`（`:255`）、前置きの引数（`:256`） | 委譲 | `createBantouAgent` の内側。一時チャットのエージェント（今は `"claude"` 固定）は `agentId` で渡す |
| `temp-chats.ts:258-262` | `driverFactory` の横取り（stderr の尻尾、pid） | 委譲 | 起動の失敗の理由は `end` の `result.error`。pid は `resource`（3.3）。stderr の尻尾を今と同じに出せるかは 8.3 の 6 |
| `temp-chats.ts:263` | `maxRestarts: 0`（会話の記録を書かないので続きから戻せない） | 値 | `settings.noAutoRestart` |
| `temp-chats.ts:264` | 起動の段の上限 | 委譲 | 段ごとの上限は実行部（`agent-conversation.ts:56-57` の注記）。値を渡している所は 8.3 の 6 |
| `worker.ts:229-234` | 作業場所・profile・モデル・env・追加指示・MCP | 値 | 同じ名前の項目 |
| `worker.ts:235`・`:244`・`:258` | 結果の schema・時間切れ・入力 | 値 | `worker.outputSchema`・`worker.timeoutMs`・`worker.input` |
| `worker.ts:236-241` | 許可の方針。`:238` はエージェント名で許可の書き方を変える（`toServerLevelTools`） | 値／委譲 | Bantou は 1 つの書き方で `permissionPolicy` を渡す。エージェントごとの書き換えは実行部 |
| `worker.ts:242` | 続きの id。新しい会話の id は Claude の時だけ渡す | 値 | `conversation` を常に渡す。`fresh` を使うかは実行部 |
| `worker.ts:243` | `providerOptions.claude`（利用者が設定に書いた追加の引数、Worker の引数） | 値 | `settings.userPassthrough`（8.3 の 4） |
| `jai/conversation.ts:16-19`・`:24`・`:33-34` | JAI の子の command・args（center 自身 + `jai-session`） | 委譲 | 実行 file の解決（3.5） |
| `jai/conversation.ts:36` | 子の env の作り（`jaiChildEnv`） | 委譲 | エージェントごとの env の差 |
| `jai/conversation.ts:38` | `jaiStartFromArgs(launch.args)`。args から起動の中身を拾い直す | 値 | `instructions`・`mcpServers` ほか（`jai/supervisor.ts:190-197` が使う値） |

### 3.3 停止と資源（確定 2）。利用側の `onSpawn`・pid・`process.kill`・`groupGone` の全件
意味の契約。
1. `end` は、実行が止まった事（終わりが決まった事）を表す。1 実行に 1 回。
2. `stop()` の解決は、この実行が起こした process が残っていない事を実行部が知らせた後。`end` より後か同時で、前にはならない。実行の停止と資源の解放は、この 2 つで区別する。
3. BantouAgent は実行部の完了の知らせを待つだけで、pid を見て生存を確かめたり、signal を送ったりしない。下層の実行の管理を複製しない。
4. lock を外す・queue の枠を返す・記録を消す・再起動を判断するのは所有者で、`stop()` の解決の後に行う。待つ上限も所有者が持つ（今の `agent-conversation.ts:388`。上限を過ぎた時は、解放を確かめられないまま片付ける今の動き `:394-395` を保つ）。
5. `resource` は、所有者が既存の記録（二重起動の lock、実行中の記録、一時チャットの記録）へ入れる値。host の再起動の後に残った実行を回収する既存の管理（5 章 #22）が読む。動いているインスタンスを止める・待つ為には使わない。

今の実行部でこの知らせに当たるのは、閉じ終わり（`close` の完了）と `RunHooks.onExit`。Worker は Claude の中止の時に、共有の入口が events をすぐ閉じる為、pid の poll（`groupGone`）で補っている（`worker.ts:191` の注記、`:271`）。この補いを無くすには、中止の時にも完了の知らせが届く事が実行部の側に要る。それは実行部の責務で、この文書では作らない。

| 位置 | 今 利用側が持つ物 | 置換先 |
|---|---|---|
| `agent-conversation.ts:425`（`onSpawn`） | pid を覚え、lock の記録に付ける（`attachNow`） | `resource` を受けて記録へ入れる |
| `agent-conversation.ts:425`（`onExit`） | pid を消す | `resource` の `null` |
| `agent-conversation.ts:490` | `ConversationSupervisor.pid` | 所有者が `resource` で覚えた値を返す。`ConversationSupervisor` の形は変えない |
| `agent-conversation.ts:385-392` | `close` → 終わりまで読み切るのを待つ → 中止の `abort` | `stop()` 1 つ |
| `agent-conversation.ts:447` | 起動を諦めた時の `close`（子が終わってから lock を外す） | `stop()` |
| `temp-chats.ts:260`・`:322-323` | driver から取った pid を、失敗の log と壁の拒否の調べに使う | `resource` で覚えた値。log と壁の調べは Bantou のまま |
| `temp-chats.ts:328-329` | 一時チャットの記録（pid・開始時刻） | `resource` で覚えた値。回収は既存の管理のまま |
| `worker.ts:127`・`:132`・`:260` | 中止の `AbortController` | `stop()` |
| `worker.ts:126`・`:133-145`・`:249` | Claude 以外の時に子を自分で止める（SIGTERM → 猶予 → SIGKILL） | `stop()`。穏やかな止めと強い止めは実行部 |
| `worker.ts:192`・`:247`・`:271`、`:110-116` | pid を覚え、Claude の中止の後に `groupGone`（`process.kill(-pid, 0)` の poll）で子の終わりを待つ | `stop()` の解決を待つ |
| `worker.ts:250` | 実行中の記録へ pid を入れる（`running.setPid`） | `resource` を受けて記録へ入れる |
| `worker.ts:251` | 起きる前に中止されていたら、起きた時に止める | 生成の後すぐ `stop()` を呼べる。起きる途中の止めは実行部 |
| `worker.ts:269` | `handle.close` | `stop()` |
| `jai/supervisor.ts:214` | `onProcess` で lock の記録に pid を付ける | `resource` |
| `jai/supervisor.ts:216-220` | `onStopped` で lock を外し budget を戻す | `stop()` の解決（か `end`）の後に所有者が行う |
| `jai/supervisor.ts:318-320` | `pid` | `resource` で覚えた値 |

### 3.4 エージェント名の分岐（確定 1・2）。利用側の全件
| 位置 | 今の分岐 | 置換先 |
|---|---|---|
| `claude/conversation.ts`・`codex/conversation.ts`・`jai/conversation.ts` | エージェントごとに会話の所有者を組む file が在る | 所有者は 1 つの組み立てで `agentId` を渡す。エージェントごとの差は 3.2 の「委譲」 |
| `temp-chats.ts:275` | `"claude"` 固定 | `agentId`（一時チャットで使うエージェントは Bantou の決め） |
| `worker.ts:186` | `isClaude` の定義 | 無くす |
| `worker.ts:221-224` | Claude の時だけ log の先頭行を書く | log の先頭行は Worker の log の物（Bantou）。エージェント名で分けずに書く（今と変わる点。8.3 の 3） |
| `worker.ts:238`・`:242`・`:243` | 許可の書き方、新しい会話の id、`providerOptions` | 3.2 |
| `worker.ts:249`・`:271` | 止め方、子の終わりの待ち方 | 3.3 |
| `worker.ts:356`・`:367`・`:373` | state に書く項目の名前（Claude は前の版が読む `session_id`、ほかは `provider_session_id`）と、結果に付ける id | Bantou の state の書式の互換。state を書く側（`stateStore`。`worker.ts:124`）に閉じ、実行の流れからは外す。値は `end` の `result.providerSessionId` |
| `worker.ts:375` | 結果の文の作り分け | Bantou のまま。分けているのは launch に plugin の指定が在るかで、エージェント名ではない |

### 3.5 JAI の会話（確定 3）
JAI の会話（`jai/supervisor.ts` の `createJaiConversationSupervisor`）は、今は契約の plugin を通さない専用の経路。到達点は、ほかのエージェントと同じ BantouAgent の外形へ置き換える事。JAI 固有の実行の方式（center 自身の `jai-session` の子で SDK を動かす）は変えない。その方式を外形に合わせるのは実行部の内側で、この文書では作らない。

| JAI の利用側が今使う物（`jai/supervisor.ts`） | 置換先 |
|---|---|
| 生成と開始（`:203`・`:277-278`）。`command`・`args`（`:204-205`）、`cwd`・`env`（`:206-207`）、`plan`（`:190-197`・`:208`）、`model`（`:209`）、`resumeSessionId`（`:210`） | `createBantouAgent`。`agentId`・`cwd`・`env`・`instructions`・`mcpServers`・`modelValue`・`conversation`。command・args は実行部（3.2） |
| `emit`（`:211`。出力を hub へ直に入れる） | `outputs` の `record` を所有者が hub へ入れる |
| `decide`（`:212`。問いの判定） | 生成の `approval` |
| `onAsksCancelled`（`:213`） | 所有者が `stop` の前と `end` の後に `AskBroker.cancelAll` を呼ぶ（`agent-conversation.ts:384`・`:396` と同じ） |
| `onProcess`（`:214`）・`pid`（`:318`） | `resource`（3.3） |
| `onRunning`（`:215`）・`onStopped`（`:216-220`） | 生成の時と、`stop()` の解決の後に、所有者が budget と lock を動かす |
| `onStateChange`（`:221-226`）・`state`（`:311`） | `outputs` の `state`。入力の lock（`:223`）は所有者 |
| `onTurnStart`（`:227-230`。最初の発言の結末） | `send` の `SendReceipt` の `started` と `state`。結末の覚えは所有者 |
| `onSessionId`（`:231`）・`sessionId`（`:314-316`） | `outputs` の `conversation` |
| `onUsage`（`:232`。JAI の実測の使用量） | `outputs` の `record`（`context`）。実測の値がこの形に収まるかは 8.3 の 7 |
| `onRestart`（`:233`）・`restarts`（`:321`） | `outputs` の `restart` |
| 起動・turn の始まりを待つ上限、起こし直しの回数（`:234-236`） | 実行部。起動を待つ最後の保険は所有者（`agent-conversation.ts:56`） |
| `send`（`:242-247`・`:286`。添付は path を文に足す） | `send`。添付の渡し方の差は実行部 |
| `interrupt`（`:289-291`） | `interrupt` |
| `setModel`（`:292-296`） | `setModel` |
| `setPermissionMode`（`:297-299`。必ず `unsupported`） | `setPermissionMode`。`capabilities.setPermissionMode` が false で、結果は `unsupported` |
| `stop`（`:300-310`） | `stop` |
| `capabilities: null`（`:317`） | `capabilities`。今は `null` なので、値が付くと画面の可否が変わりうる（8.3 の 7） |
| 二重起動の lock（`:253`）、起動前の関門（`:263-264`）、最初の発言（`:280`）、`inputLocked`（`:324`） | 所有者に今のまま |

## 4. インスタンスが出す物と、Bantou 固有の管理の分け
| BantouAgent の出力 | Bantou 固有の管理（既存の持ち主） |
|---|---|
| `state` | `SupervisorState` の持ち・入力の lock・budget（会話の所有者） |
| `record` の `user_message`・`assistant_block`・`tool_call`・`tool_result`・`task`・`turn_end`・`notice`・`divider`・`status` | 会話の履歴の保存・ページ・購読（`ConversationHub`） |
| `record` の `ask`・`ask_resolved` | 回答者・先着・履歴（`AskBroker`） |
| `record` の `context`（使用量） | 画面の使用量への繋ぎ（`usage-wiring.ts`） |
| `conversation`（会話の id） | session・Worker の state への保存 |
| `restart` | 区切りのうち resession・wake は Bantou が入れる（`sessions.ts`） |
| `resource` | 二重起動の lock（`process-guard.ts`）、実行中の記録（`server/server/utils/bantou/running.ts`）、一時チャットの記録 |
| `diagnostic` | Worker の log file |
| `end` | Worker の結果の通知、queue・tracker、終わりの扱い |

`resync` は BantouAgent から出ない。型（`ConversationEventBody`）には含まれるが、実行部の source（`agent-bridge/src`。test を除く）に出す箇所は無く、出しているのは `ConversationHub`（`conversation-hub.ts:126-127`）で、購読者への取り直しの合図。

## 5. 旧 I/F 文書の 28 項目の再分類
分類: **実行** = BantouAgent の公開の操作。**管理** = 実行 1 つとは寿命・責務が違い、既存の箇所に残す（新しい管理クラスは設計しない）。**Bantou** = 所有者の側の既存の処理。**実行部** = 共通実行部の責務で、BantouAgent は受け取るだけ。

| # | 機能 | 分類 | 置き場 |
|---|---|---|---|
| 1 | 使えるかの確かめ | 管理 | 既存の `AgentInstance.probe`（`center/src/agents/registry.ts:73`、`server/.../agents.ts:123`・`:176`）、`center/src/named-agents.ts:338` |
| 2 | モデルの一覧 | 管理 | 既存の catalog（`runtime/model-list.ts`・`runtime/catalog.ts`、`center/src/agent-catalogs.ts`、`server/.../agents.ts:154`） |
| 3 | 対話の起動 | 実行 | 生成（`createBantouAgent`、`mode: interactive`）。JAI の会話も同じ外形へ置き換える（3.5） |
| 4 | 続きから・新しい会話の id | 実行 | 生成の `conversation`（`resume`・`fresh`）。どちらを渡すかは Bantou |
| 5 | 逐次出力・確定・Tool・task | 実行 | `outputs` の `record`。正規化と集約は実行部 |
| 6 | 会話の id の知らせ | 実行 | `outputs` の `conversation`。保存は Bantou |
| 7 | 状態 | 実行／Bantou | `outputs` の `state`（実行部の `status` から BantouAgent が導く）。lock・budget・画面への反映は Bantou |
| 8 | 発言・追加の発言・添付 | 実行 | `send` |
| 9 | 最初の発言 | Bantou | いつ送るか・結末の覚え（`firstMessage`・`onFirstMessage`）。送る操作は `send` |
| 10 | 中断 | 実行 | `interrupt` |
| 11 | 承認・質問・計画 | Bantou／実行部 | `AskBroker` と、生成の `approval`（既存の `ToolApproval`）。出た事は `outputs` の `record`（`ask`・`ask_resolved`） |
| 12 | 許可の mode の変更 | 実行 | `setPermissionMode`。可否は `capabilities` |
| 13 | モデルの変更 | 実行 | `setModel`。可否は `capabilities`。未対応の時の起こし直しは Bantou |
| 14 | 停止・起こし直し・眠り・リセッション | 実行／Bantou | `stop` と新しい生成。判断と区切りは Bantou |
| 15 | 予期しない終了からの復帰 | 実行部 | 実行部が起こし直す。`outputs` の `restart` と `record`（`divider`）で受ける |
| 16 | 使用量 | 実行 | `outputs` の `record`（`context`）。JAI の実測（`onJaiUsage`）を同じ道へ載せる対応は3.5 |
| 17 | 追加指示・MCP | 実行 | 生成の `instructions`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | 実行 | 生成（`mode: worker`・`worker.input`・`worker.outputSchema`）と `outputs` の `end` |
| 19 | Worker の中止・時間切れ | 実行 | `stop`、生成の `worker.timeoutMs` |
| 20 | 子の終わりを待つ | 実行／実行部 | `stop` の解決（資源の解放まで済んだ時点）。完了の知らせは実行部。queue の枠は Bantou（3.3） |
| 21 | 診断の記録 | 実行 | `outputs` の `diagnostic`（`diagnostics: true` の時）。log file は Bantou |
| 22 | 残った実行の後始末 | 管理 | 既存の箇所のまま。記録に入れる値は `outputs` の `resource`（3.3） |
| 23 | 一時チャット | 実行 | 所有者の 1 つ。生成と `stop` |
| 24 | ログイン | 管理 | 既存の `center/src/agent-login.ts`（`AgentLoginManager`） |
| 25 | 資格情報の投入 | 管理 | 既存の `center/src/agent-credential.ts` |
| 26 | 履歴の取り込み | 管理 | 既存の `center/src/conversation/history-import.ts` |
| 27 | エージェント固有の起動の設定 | 実行／実行部 | 生成の `settings`（意味の設定）。`providerOptions`・command・args を組むのは実行部（3.2） |
| 28 | 画面（UI・Web・Desktop） | Bantou | 変えない（Center の GraphQL だけを呼ぶ） |

## 6. 付録A（I/F 文書）の再分類
行は I/F 文書の付録A の順。

### 6.1 A.2 会話（14 行）
| 位置 | 分類 | 置き場 |
|---|---|---|
| `sessions.ts:761`（`s.start()`） | 実行／Bantou | 所有者の中で生成。`running`・`locked`・`gate` は Bantou |
| `sessions.ts:881`・`:924`・`:627`（`conversationLaunch`） | Bantou | 生成に渡す意味の設定を決める所。command・args を組む今の作りは、設定から直に値を渡す形へ置き換える（3.2） |
| `sessions.ts:576`・`:3007`（`s.send`） | 実行 | `send` |
| `resolvers/conversation.ts:148` | 実行／Bantou | `send`。lock と結果の写しは Bantou |
| `resolvers/conversation.ts:207` | 実行 | `interrupt` |
| `schema-mutation.ts:53`、`resolvers/conversation.ts:192`、`agents/jai/supervisor.ts:294` | 実行／Bantou | `setModel`。起こし直しの判断は Bantou |
| `resolvers/conversation.ts:179` | 実行／Bantou | `setPermissionMode`。一時チャットの断りは Bantou |
| `resolvers/conversation.ts:82`・`:166` | Bantou | `AskBroker` |
| `sessions.ts:797`（`s.stop`） | 実行 | `stop` |
| `sessions.ts:3003`・`:3127` | Bantou | 会話の supervisor の状態 |
| `agent-conversation.ts:218` | 実行 | `outputs` の `conversation` |
| `temp/temp-chats.ts:314`・`:328`・`:334` | 実行／管理 | 生成・`stop`。記録の値は `outputs` の `resource`。host の再起動の後の回収は既存のまま（3.3） |
| `agents/jai/supervisor.ts:203`・`:246`・`:278` | 実行 | 同じ外形へ置き換える（3.5）。JAI 固有の実行の方式は変えない |
| `process-guard.ts:43`・`:59` | 管理 | 二重起動の lock と残りの回収。既存のまま |

### 6.2 A.3 端末の道（10 行）
基点ではこの道でエージェントを起こさない（I/F 文書 A.3）。

| 位置 | 分類 | 置き場 |
|---|---|---|
| `remote-control.ts:615`（`start`） | 無し | 基点で必ず断る経路 |
| `remote-control.ts:710`・`:766`（`buildLaunch`） | Bantou | A.2 の `conversationLaunch` と同じ |
| `remote-control.ts:685`・`:1020` ほか（止め） | 無し | 基点で到達しない。会話の停止は `stop` |
| `daemon.ts:610`・`:659`・`:632` | Bantou | 終了の時に所有者が `stop`。同期の止めは既存のまま |
| `remote-control.ts:435`（`reap`）ほか | 管理 | 既存の後始末 |
| `remote-control.ts:938`・`:959`（`enqueueNotice`） | 実行／Bantou | `send`。道の選びと再送の判断は Bantou |
| `status`・`list` | Bantou | session の一覧 |
| `noticeProbe` ほか | Bantou | `outputs`（`user_message`・`status`・`turn_end`）を見て決める |
| `add`・`remove`・`setInstructions` ほか | Bantou | session の設定。次の生成の `request` に入る |
| `resetLogin` ほか、`agents/claude/login.ts` | 管理 | ログインの既存の箇所 |

### 6.3 A.4 Worker（7 行）
| 位置 | 分類 | 置き場 |
|---|---|---|
| `worker.ts:226` | 実行 | 生成 |
| `worker.ts:262` | 実行 | `outputs` |
| `worker.ts:127`・`:191` | 実行／実行部 | `stop`。解決は資源の解放まで済んだ時点。今の `groupGone`（`:271`）と `killGroup`（`:136`・`:142`）は置き換える（3.3） |
| `worker.ts:269` | 実行 | `stop` |
| `worker.ts:367` | Bantou | `outputs` で受けた会話の id を state へ保存 |
| `server/.../agents.ts:57` | Bantou | 全部 deny の `ToolApproval` を渡す |
| `server/.../running.ts:92` | 管理 | 実行中の記録。既存のまま |

### 6.4 A.5（6 行）
| 位置 | 分類 | 置き場 |
|---|---|---|
| 使えるかの確かめ | 管理 | 5 章 #1 |
| モデルの一覧 | 管理 | 5 章 #2 |
| ログイン・資格情報（`schema-mutation.ts:15`・`:23`） | 管理 | 5 章 #24・#25 |
| 使用量（`usage-wiring.ts:12`、`agent-events.ts:17`） | 実行／Bantou | `outputs` の `record`（`context`）。画面への繋ぎは Bantou |
| 履歴（`history-import.ts`） | 管理 | 5 章 #26 |
| 眠り・再起動・option（`schema-mutation.ts:40`・`:51`・`:55`） | Bantou | `stop` と新しい生成の組み合わせ |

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
| 背景の task は通常の turn の終わりで閉じず、実行の終わりで閉じる | 実行部（`contract.ts` の `AgentHandle` の注記にある plugin の責任）。BantouAgent は `record` の `task` を運ぶだけ |

## 8. 撤回した物・確定した事・未検証の事

### 8.1 撤回した設計
- host に 1 つの `BantouAgent`（`agentId` を毎回渡す窓口）、`BantouAgentRun`、`BantouAgentAuthService`、生成窓口と注入の型（`BantouAgentDeps`）。
- 旧 I/F 文書の `availability`・`models`・`history`・`terminate`・`auth` を BantouAgent の操作とした割り当て。
- 独自の id（`runId`・`runToken`・`turnId`）、`ready`・`released`・`usage()`・`pendingAsks`・`answerAsk`、独自のエラーコード（`AgentErrorCode`）。
- 前の版の外形: `instance`（`AgentInstance`）・`request`（`RunRequest`）・`signal` を受ける生成と、`AgentHandle` と同じ `events`・`close` をそのまま転送する形。利用側に `providerOptions`・`RunHooks`・pid を残す割り当て。

### 8.2 サムの確定 5 点（PR #109 のコメント 7940145153）と反映先
| # | 確定 | 反映先 |
|---|---|---|
| 1 | 利用側が渡すのは意味の設定と入力。command／args・spawn・`providerOptions` の分岐・実行 file の path は利用側から無くす。現行の箇所を全件分類する | I/F 文書 4.1、この文書の 3.2・3.4 |
| 2 | 利用側に `onSpawn`・pid・`process.kill`・`groupGone` を直に残さない。停止は、実行の停止と資源の解放の完了を区別できる。実行部の完了の知らせを使う | I/F 文書 4.2・5.2、この文書の 3.3 |
| 3 | JAI 専用の経路も同じ外形へ置き換える。JAI 固有の実行の方式は変えない | 3.5 |
| 4 | `AgentHandle` の再定義は不可。共通の実行を内側に持ち、Bantou の形へ接合する。hub の保存・`AskBroker`・通知先・queue は所有者 | 2.2、I/F 文書 4.3 |
| 5 | 置き場は `packages/agent-bridge/src/bantou-agent/` を予定。外へ出すのは型と生成の窓口だけ。実コードは変えない | 2 章の頭 |

### 8.3 未検証の事・サムへ返す事
1. 型の置き場。`state` の値（`SupervisorState`）と `BantouControlResult` の元の `ControlResult` は、今は `center/src/conversation/conversation-supervisor.ts:9`・`:13` に在る。`agent-bridge` は center を読めないので、同じ値の型を `bantou-agent/` に置いて center の側が合わせるのか、center の側に写しを残すのかは実装の時に決める事になる。`ControlResult` の定義の全文は今回読んでいない（使われ方は `agent-conversation.ts:298`・`:479` と `jai/supervisor.ts:290`・`:294`・`:298` で見た）。
2. `resource` の中身。既存の記録が pid と開始時刻なので、当面は pid を運ぶ値になる。利用側が動いているインスタンスへ pid を使わない事は 3.3 で決めたが、host の再起動の後の回収（5 章 #22）は記録の pid を読む今の作りのまま。ここまで実行部へ寄せるかは決めていない。
3. Worker の log の先頭行（`worker.ts:221-224`）を全エージェントで書く、とした。Claude 以外の Worker の log に 1 行増える。今と変わる点なので、不可なら別の置き方が要る。
4. `settings.userPassthrough`。利用者が設定に書いた追加の引数（`worker.ts:243` の `config.session.extraArgs`・`workerArgs`、`codex/conversation.ts:34` の `extraArgs`）は、中身が生の引数。Bantou は組み立ても解釈もせずに運ぶだけ、としたが、「生の引数を利用側から無くす」の例外になる。`codexAppServerFromArgs` が返す `extraArgs` の中身は読んでいない。
5. Codex の続きの時の前の会話（`codex/conversation.ts:41-48`）。今は plugin が thread の生の形を渡し、center が Codex 用の読み（`codexTurnsOutputs`）で直している。実行部が共通の形で渡すなら `record` と同じ形で受けられるが、受け渡しの形は実行部の側の事で、ここでは決めていない。
6. 一時チャットの起動の失敗の log（`temp-chats.ts:319-323`）は stderr の尻尾を使う。`end` の `result.error.message` で同じ文を出せるかは確かめていない。`initializeTimeoutMs`（`temp-chats.ts:264`・`:320`）の値を渡している所も読んでいない。
7. JAI。`jai/supervisor.ts` の 1〜189 行と、`createJaiSession` の中（`center/src/agents/jai/` のほかの file）、`jai/launch.ts` は今回読み直していない。実測の使用量（`onUsage`）が `context` の形に収まるか、`capabilities` に値が付いた時に画面の可否が今と変わらないかは確かめていない。
8. `agent-conversation.ts` の 136〜179 行・301〜354 行（`recordOne` など）は今回読み直していない。`send` の結果の写しを所有者に残す根拠は `:362-374` まで。
9. 端末の道（`remote-control.ts` の `buildLaunch`。6.2）の command・args は、基点ではエージェントを起こさない経路の物で、3.2 の表には入れていない。

## 9. 独立レビューの結果
前の版（`38f979e3` まで）の独立レビュー 4 回の経過は、PR #109 と #107 のコメント（`issue-107-report-v4`）に在る。前の版はサムの再レビューで差し戻された。

この版の独立レビューの結果は、下に記す。

（未実施）
