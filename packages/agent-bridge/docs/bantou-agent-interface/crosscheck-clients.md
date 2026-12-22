# 突き合わせ: 画面側の利用箇所（U 行）と、案の決めの照合（Issue #103 / 103-XC-U）

## 0. 照らした物と照らし方

| 物 | commit・位置 |
|---|---|
| 正の文書（develop） | `packages/agent-bridge/docs/bantou-agent-interface.md`（572 行）。`git rev-parse origin/develop` = `6c8e8f128a161c22dae6044cc61383694862ed57`。その文書の最後の commit = `df0dae40aced47342b3737fb6cf01c1ac64283f7`（`git log -1 origin/develop -- <文書>`）。文書の基点の宣言 = `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f` |
| 別に作った棚卸し（U 行） | `origin/docs/103-bantou-agent-interface` = `66fe516f4ba02ea09e6e86a8d81bd4874d8d30a8` の `packages/agent-bridge/docs/bantou-agent-interface/usage-clients.md`（172 行、U-01〜U-49 の 49 行。基 e4cc39e9） |
| 案 | 同 branch の `packages/agent-bridge/docs/bantou-agent-interface.md`（1055 行。案の基 25e5bc88）。**正ではない**（入れない事に決まった）。ここでは「正の文書に無い・違う所」を拾う為に読んだ |
| 実物のコード | `e4cc39e9` の `packages/`（`git show e4cc39e9:<path>`・`git grep e4cc39e9`）。develop の現在の head（6c8e8f12）の tree は読んでいない |

照らし方:
- U 行の 1 行ずつを、正の文書の **付録 A.6（画面）・A.7（対象外の子 process）と 6 章の対応表**の記載と比べた。比べる軸は「file（と行）」と「目的」。file 名だけで一致にしていない。
- **正の文書の A.6 は file 単位の表で、行番号を持たない**（A.6 の表は `ui/api/conversation.ts` 等の file と「使う操作」だけ）。このため「載っている」は **file と目的が合う**事を指し、行の一致は確かめられない（A.7 の 2 件だけ行を持つ）。
- 「載っていない」「違う」の行は、`e4cc39e9` の実物で file の存在と、行の中身（下に書いた物）を確かめた。**行の範囲が実在するかの機械的な確認は 49 行全部**（file が在り、行番号が file の長さに収まる）。**中身を読んで確かめたのは下の「確かめた物」の分だけ**。
- 案の中身の照合は、正の文書の 4〜8 章の記述と、案の該当の節（§2.7〜2.9・§4.8・§5・§7）を並べた。動かしてはいない（読んだだけ）。

確かめた実物（`e4cc39e9`。file:line）:
- `ui/composables/toolRun.ts:200`（`ToolKind` 8 種）・`:202-215`（`KIND_OF` = `Bash`・`Read`・`Edit`・`Grep`・`WebFetch`・`Task` 等、claude の道具名）・`:217-220`（`toolKindOf`。`mcp__` 始まりは `mcp`）。
- `ui/components/ContextUsage.vue:18`・`:22`（`props.agent === "jai"`）。`ui/composables/agentLoginStep.ts:8`（`kind === "codex"`）。`ui/composables/tempChat.ts:22`（`agent === undefined || agent === "claude"`）。`ui/composables/agentView.ts:6`（`DEFAULT_AGENT = "claude"`）。`ui/composables/conversationAsk.ts:127-128`、`ui/composables/namedAgents.ts:9`。
- `ui/api/conversation.ts:88-104`（`sendMessage`・`interrupt`・`answerAsk`・`pendingAsks`）。`ui/components/conversation/Composer.vue:440`（`store.sendMessage(s, RESESSION_TEXT)`）。`ui/api/center.ts:94-97`（`startSessionLogin`）・`:112-116`（`restartSession`）・`:129`（`sessionSetModel`）。`ui/api/sessions.ts:240`・`:247`、`ui/api/stop-session.ts:8`。
- `desktop/src-tauri/src/center.rs:44`（`STOP_GRACE` 15 秒）・`:679`（`c.kill()`）・`:701`（`.sidecar(SIDECAR_NAME)`）・`:706`（`cmd.spawn()`）・`:960`（`Command::new("kill")`）。`desktop/src-tauri/src/attachment.rs:17`（`UPLOAD_TIMEOUT` 120 秒）。`desktop/src-tauri/src/center_graphql.rs:21-23`（`CONNECT_TIMEOUT` 5 秒・`PROBE_TIMEOUT` 10 秒）。
- `center-client/src/events.ts:21`（`READ_TIMEOUT_MS` 45 秒）。`center-client/src/graphql-guard.ts:12`（`WEB_ALLOWED_MUTATIONS`）。`center-client/src/graphql.ts:20`（`MAX_GRAPHQL_BYTES`）。
- `ui/composables/conversationView.ts:74`・`:78`（`results` は `Map<toolUseId, 結果>`。`results.set` なので 2 つ目の結果は 1 つ目を**上書き**する）。
- `center/src/agents/descriptor.ts:129`（`launchTrust`）、`center/src/sessions.ts:676-682`（`launchTrust?.(env)`）、`center/src/agents/descriptor.ts:33`（`preflight`）。
- `center/src/agents/types.ts:25-28`（`messenger: "in-session" | "stand-in"`）、`agents/claude/adapter.ts:23`・`codex/adapter.ts:25`・`jai/adapter.ts:19`、`agents/jai/launch.ts:14`・`:53`（`JAI_EXCLUDED_MCP = ["bantou-messenger"]`）。
- `center/src/graphql/resolvers/conversation.ts:172-179`（`setPermissionMode`）・`:192`（`supervisor.setModel`）。`center/src/conversation/process-guard.ts:11-12`・`:59`（`claim`）・`:233`・`:240`（`kill`）。`center/src/conversation/ask-broker.ts:42`・`:199`（`join(", ")`）。`agent-bridge/src/plugins/jai/context-usage.ts:12-19`（`runModel`・`runAgeMs`）。

## 1. 表 1: U 行（49 行）と正の文書

「正の文書の記載」= 付録 A・6 章の何処に同じ利用箇所が在るか。分け方: **載っている** / **載っていない** / **違う**（載っているが中身が違う）。

件数: **載っている 14 / 載っていない 32 / 違う 3**（計 49）。

| U | 利用箇所（file:line と目的） | 分け方 | 正の文書の記載（節・行）と、違い・備考 |
|---|---|---|---|
| U-01 | `ui/api/conversation.ts:90` 発言の送信・追加送信・添付 id | 載っている | A.6（`bantou-agent-interface.md:478-479`。`conversation.ts`・`conversationStore.ts`・`Composer.vue`「発言・添付・中断」）。6 章 #8（発言・追加の発言・添付）。行は無い（file 単位） |
| U-02 | `ui/components/conversation/Composer.vue:440` 再セッションを発言で行う | 載っている | A.6 `:479`（`Composer.vue`）、6 章 #14（リセッション）、A.6 の既存テストに `resession-button.spec.ts`（`:486`）。実物 `Composer.vue:440` は `store.sendMessage(s, RESESSION_TEXT)`（発言で行う）。正の文書は「発言で行う」とは書かない |
| U-03 | `ui/api/attachment.ts:25` 画像を `attachToSession` で保存し path を得る | 載っていない | A.6 は `conversationAttachments.ts` を載せるが `attachment.ts` は載せない。6 章 #8 は「添付」を Center の物として扱う（保存は 7 章「添付の保存と id」= Bantou 側）。画面側の保存の呼び出しは無い |
| U-04 | `center-client/src/graphql.ts:12` `MAX_GRAPHQL_BYTES`（画像 20MB の base64 の上限） | 載っていない | A.6 は `center-client/src/graphql-guard.ts` だけ。**棚卸しの行の誤り**: 実物で `MAX_GRAPHQL_BYTES` は `graphql.ts:20`（`:12` は import の行）。上限の値は `Math.ceil((20*1024*1024)/3)*4 + 64*1024` |
| U-05 | `ui/api/conversation.ts:83` 逐次出力・確定済みの event を購読 | 載っている | A.6 `:478-479`（`conversation.ts`・`conversationStore.ts`「会話の page と購読」）。6 章 #5。購読は Center の hub（7 章） |
| U-06 | `ui/api/conversation.ts:9,70-80` 履歴の頁取得（partial も返る） | 載っている | A.6 `:479`「会話の page と購読」。7 章「会話の履歴の保存・ページ・購読（`ConversationHub`）」= Bantou |
| U-07 | `ui/api/conversation.ts:36-44` `fromGql`（partial の textDelta・thinking の写し） | 載っている | A.6 `:478`（`conversation.ts`「会話の GraphQL の文と型」）。6 章 #5。`fromGql` の thinking の扱いは書かれていない（file 単位） |
| U-08 | `ui/composables/conversationView.ts:141-171` 確定（`messageId:index` で partial と突き合わせ） | 載っていない | A.6 は `conversationStore.ts` を載せ `conversationView.ts` を載せない。4.4 の `messageId`（「確定前後で同じ」）が目的としては同じ事だが、`messageId:index` の突き合わせは書かれていない |
| U-09 | `ui/composables/conversationView.ts:77-78,128,157,558-560,650` Tool Call と結果の対 | 載っていない | `conversationView.ts` は載っていない。4.4 は「1 つの Tool Call の結果は `tool_result` 1 つ」。実物 `conversationView.ts:74,78` も 1 `toolUseId` に 1 結果（`Map`、2 つ目は上書き）。棚卸しの「複数結果」の書き方は実物の Map と合わない（記述の言い方の差。挙動は 1 つ） |
| U-10 | `ui/composables/toolRun.ts:14-134,177,295-306` Tool Call の畳み・種類別の見せ方 | 載っていない | `toolRun.ts`・`ToolCall.vue`・`ToolRun.vue` は A.6 に無い。正の文書は「畳み」を I/F に出さない、とも書いていない（7 章の表にも無い） |
| U-11 | `ui/api/conversation.ts:98` 承認・plan の承認（`answerAsk`） | 載っている | A.6 `:480`（`AskCard.vue`「問いの表示と答え」）、6 章 #11、4.5 |
| U-12 | `ui/components/conversation/AskQuestion.vue`（呼出 `AskCard.vue:33`）選択型の質問 | 載っている | A.6 `:480`（`AskCard.vue`）、4.5（`kind: "question"`）。`AskQuestion.vue` の名前は A.6 に無い（`AskCard` の子）。実物の画面に自由記述の欄は無い（`git grep freeText\|allowFreeText` が `ui`・`center/src` で 0 件）が、4.5 は `allowFreeText` を持つ |
| U-13 | `ui/api/conversation.ts:102` 待ちの問い（`pendingAsks`） | 載っている | A.6 `:478`、6 章 #11（`pendingAsks`）、4.3 の `AgentRun.pendingAsks()` |
| U-14 | `ui/components/conversation/AskSendToMain.vue:26` 一時チャットの許可を `answerAsk` で返す | 載っている | A.6 `:480`（`AskSendToMain.vue`「main への送り」）。A.6 は目的を「main への送り」とだけ書く |
| U-15 | `ui/api/conversation.ts:94` 中断 | 載っている | A.6 `:479`「中断」、6 章 #10 |
| U-16 | `ui/api/stop-session.ts:8` 停止（handoff 無し） | 載っていない | 画面の file は A.6 に無い。呼ぶ先は 6 章 #14（`schema-mutation.ts:40-51`・`close`）に在る |
| U-17 | `ui/api/sessions.ts:240` スリープ（handoff を書いて止める。背景作業が不明なら確認） | 載っていない | 画面の file は無い。6 章 #14 に「眠り」はあるが、背景作業の確認（`acknowledgeUnknownBackground`）の記載は無い |
| U-18 | `ui/api/sessions.ts:247`・`useSessionBoard.ts:116-150` 再開（wake / restart の使い分け） | 載っていない | 画面の file は無い。6 章 #14「起こし直し」。stopped の session は wake が何もしないので restart する、という使い分けは書かれていない |
| U-19 | `ui/api/center.ts:114` 再起動（`restartSession`） | 違う | A.6 `:478` は `center.ts` を「会話の GraphQL の文と型」とだけ書く。実物 `center.ts:112-116` は `sessionRestart`（再起動）で、会話の文ではない。6 章 #14 には対応が在る |
| U-20 | `ui/api/center.ts:129`・`SessionModelField.vue:104` モデルの変更（保存のみ／再起動／`interrupt` 付き） | 載っている | A.6 `:482`（`SessionModelField.vue`「モデルの変更」）、6 章 #13（`schema-mutation.ts:53`・`setModel`・`restart`・`interrupt`）。実物 `center.ts:129` `sessionSetModel(name, model, restart, interrupt)` と合う |
| U-21 | `ui/api/agent-options.ts:39,49` エージェントごとの設定項目 | 載っていない | 画面の file は無い。6 章 #27（`agentOptions` は不透明）に近いが、「設定項目の一覧（key label kind choices）を読む」側は 4 章に無い |
| U-22 | `ui/api/agent-instructions.ts:22` 追加指示（エージェントごと） | 載っていない | 画面の file は無い。6 章 #17「追加指示」は起動の入力として在る |
| U-23 | `ui/api/sessions.ts:263,267` セッションの設定の取得・更新 | 載っていない | 画面の file は無い。7 章「session（名前・置き場・設定・眠り）」= Bantou |
| U-24 | `ui/api/sessions.ts:190-209` セッション作成 | 載っていない | 同上（7 章の Bantou の物） |
| U-25 | `ui/api/sessions.ts:78-80` 状態・進捗・使用量の取得（`sessionFields`） | 載っていない | 画面の file は無い。目的は 6 章 #7・#16、4.3 の `usage()`・5.1 の状態 |
| U-26 | `ui/api/sessions-stream.ts:35` 一覧の変化の通知（古い Center は文書を落とす） | 載っていない | 画面の file は無い。古い client の互換は 8 章に無い（8 章 2 は schema と結果の値が変わらない事） |
| U-27 | `ui/api/sessions.ts:142` turn 末の最後の発言（通知用の購読） | 載っていない | 画面の file は無い。4.4 の `turn_end` は発言本文を運ばない（本文は `message`） |
| U-28 | `ui/components/conversation/StatusBar.vue:3-60`・`conversationInput.ts` 状態の表示 | 載っていない | `StatusBar.vue` は A.6 に無い。6 章 #7・#16 が目的としては近い |
| U-29 | `ui/components/ContextUsage.vue:18-49`・`jaiContext.ts` 使用量の表示（jai は別の形） | 載っていない | A.6 に無い。4.4 の `AgentUsage = {usedTokens; windowTokens: number\|null; updatedAt}` は、窓が `null` の jai を表せるが、画面が `agent === "jai"` で分岐する事は書かれていない（U-41） |
| U-30 | `ui/composables/conversationView.ts:89,544`・`toolRun.ts:54` ターン終了・実行終了 | 載っていない | `conversationView.ts` は無い。4.4 の `turn_end`・`run_end`、5.1 |
| U-31 | `ui/api/center.ts:96,103` ログイン URL・コードの送信 | 違う | A.6 は `center.ts` を「会話の GraphQL の文と型」とする。実物 `center.ts:94-97` は `startSessionLogin`（ログイン）。ログインは 4.6・6 章 #24 に在るが、画面側の呼び出しとしては A.6 に無い |
| U-32 | `ui/composables/agentLogin.ts`・`agentLoginStep.ts:8-19`・`AgentLoginStep.vue:51` 名前付きエージェントのログインの手順 | 載っていない | A.6 は既存テスト（`agent-login*.test.ts`・`named-agents-login.shared.ts`。`:486`）を挙げるだけで、画面の file は無い。4.6 |
| U-33 | `ui/api/approvals.ts:11-26,55` cap の承認台帳 | 載っていない | A.6 に無い。7 章は「問いの回答者・先着・履歴（`AskBroker`）」を Bantou とするが、cap の承認台帳には触れない。`AskBroker`（Tool の許可）とは別系統の物 |
| U-34 | `graphql-docs.ts:19-28`・`session-changes-util.ts`・`sessionChangesPoller.ts` 変更ファイル一覧 | 載っていない | A.6 は `graphql-docs.ts` を載せるが目的は「会話の GraphQL の文」。変更ファイル一覧は agent を動かさない（git の差分）が、記載は無い |
| U-35 | `ui/composables/workerArgs.ts:1-37`・`graphql-docs.ts:49` Worker の追加引数 | 載っていない | `workerArgs` は正の文書に出てこない（`grep workerArgs` = 0 件）。6 章 #27 は `ProviderOptions`・`agentOptions` を扱う |
| U-36 | `graphql-docs.ts:54-56,158-159`・`remote-agents.ts`・`remote-agent-docs.ts` Worker（remote）の一覧・状態 | 載っていない | A.4（Worker）は Server 側の呼び出しで、画面の file は無い |
| U-37 | `center-client/src/mcp.ts`（`center_call`）・`tool-policy.ts` Center の MCP tool | 載っていない | A.6 は `graphql-guard.ts` だけ。MCP tool の経路の記載は無い |
| U-38 | `center-client/src/graphql.ts:97-190`（`forward`）Web の relay | 載っていない | A.6 は `graphql-guard.ts`（`操作の名前の門`）だけで、`graphql.ts` の `forward`（許可表・秘密の伏せ・SSE の転送）は載らない |
| U-39 | `desktop/src-tauri/src/center_graphql.rs:135,396,805` Desktop の GraphQL 中継 | 載っている | A.7（`:521`）が `center_graphql.rs` を「子 process を起こさない file」に挙げる。A.6 `:483` は `web/app/tauri/transport.ts` を「Desktop からの同じ GraphQL の運び」とする。中継の timeout（`center_graphql.rs:21-23`）は書かれていない |
| U-40 | `ui/composables/toolRun.ts:295-306`・`ToolCall.vue` Tool 名で見せ方を変える | 載っていない | A.6 に無い。実物は **claude の道具名に依存**（`toolRun.ts:202-215` の `Bash`・`Read`・`Edit`・`Grep`・`WebFetch`・`Task` 等）。4.4 の `tool_call` は `toolName: string` を持つだけで、種類（kind）は無い。8 章 1 の「名前での分岐が無い」の範囲（`conversation/`・`graphql/`・`temp/`・`worker.ts`）に `ui/` は入らない |
| U-41 | `ContextUsage.vue:18-49`・`SessionBar.vue:50`・`StatusBar.vue:22`・`jaiContext.ts` `agent === "jai"` の分岐 | 載っていない | 実物 `ContextUsage.vue:18,22` に `props.agent === "jai"`。正の文書の 8 章 1 の範囲に `ui/` は無く、この分岐への言及は無い |
| U-42 | `agentLoginStep.ts:8,19`・`AgentLoginStep.vue:51` `kind === "codex"` のログイン手順 | 載っていない | 実物 `agentLoginStep.ts:8`。言及無し（同上） |
| U-43 | `agentView.ts:6,26,53,183`・`namedAgents.ts:9`・`tempChat.ts:22`・`conversationAsk.ts:123-129` ほか 既定 `claude`・表示名・一時チャットは claude だけ | 違う | `tempChat.ts` は A.6 `:481` に「一時チャット」として在る（file は一致）が、実物 `tempChat.ts:22` の **「agent が claude の時だけ有効」**という名前の分岐は書かれていない。他の file（`agentView.ts:6` の `DEFAULT_AGENT = "claude"`、`namedAgents.ts:9`、`conversationAsk.ts:127`）は載っていない |
| U-44 | `agent-plugin-docs.ts`・`agent-plugins.ts`・`center-client/src/agent-plugins.ts` エージェントの plugin の管理 | 載っていない | A.6 に無い。A.9（`:556-`）は agent-bridge を import する残りの source で、plugin の取得・配置の管理画面ではない |
| U-45 | `desktop/src-tauri/src/center.rs:706`（`cmd.spawn()`）, `:725-843` Center の sidecar の spawn・監視 | 載っている | A.7 `:495`（`center.rs:701` の `.sidecar(SIDECAR_NAME)`「Center そのものの起動」）。実物は `:701` が `.sidecar(...)`、`:706` が `cmd.spawn()` で同じ block。行は違うが同じ箇所。`:725-843` の監視・再起動は書かれていない |
| U-46 | `desktop/src-tauri/src/attachment.rs:17,137,181,188`（`UPLOAD_TIMEOUT` 120 秒）画像を Center に上げる | 載っている | A.7 `:521` が `attachment.rs` を「子 process を起こさない file」に挙げる（file のみ）。upload の目的・timeout は無い |
| U-47 | `center-client/src/events.ts:21`（`READ_TIMEOUT_MS` 45 秒）・`:250-257`・`:294`、`web/server/api/events.get.ts:6` `sessions`・`session-message` の event | 載っていない | A.6 に無い。中継の経路。4.4 の event とは別の層 |
| U-48 | `web/server/api/sessions/[name]/attachments*.ts`・`web/server/utils/terminal/uploads.ts:9,13` 添付の分割アップロード | 載っていない | A.6 に無い。7 章「添付の保存と id」は Bantou 側 |
| U-49 | `desktop/src-tauri/src/center.rs:44`（`STOP_GRACE` 15 秒）・`:679`（`kill`）・`:960`（`kill -TERM`）sidecar を止める | 載っていない | A.7 `:495` は sidecar の**起動**だけ。停止（SIGTERM→15 秒→kill）の記載は無い。実物 `center.rs:44,679,960` は確認済み |

分け方ごとの件数: 載っている 14（U-01・02・05・06・07・11・12・13・14・15・20・39・45・46）。違う 3（U-19・31・43）。載っていない 32（残り）。

## 2. 表 2: 案の中身と正の文書の照合

分け方: **扱われている**（正の文書に同じ扱い）/ **違う扱い**（正の文書に在るが扱いが違う）/ **扱いが無い**（正の文書に記載が無い）。正の文書の節は `bantou-agent-interface.md` の章。根拠のコードは `e4cc39e9`。

### 2.1 案 §2.7（作業 4 の項目の受け方）と §2.8（追加の項目）

| 案の項目 | 判定 | 正の文書の節と、違い | 今の挙動に合う側（根拠） |
|---|---|---|---|
| §2.7 #1 起動・再開・リセッション（`startSession`・`continuation`） | 扱われている | 4.2（`start`・`resume`・`newConversationRef`）、6 章 #3・#4・#14。名前は違う（`startSession`/`continuation` ↔ `start`/`resume`） | 名前の差のみ。挙動は同じ |
| #2 送信・#2b 追加送信（`queued`）・#2c 添付 | 扱われている | 4.3 の `send`・`SendReceipt.queued`・`capabilities.steer`、4.2 の `AgentInput.attachments`、6 章 #8 | 同じ |
| #3・#4 逐次出力・確定 | 扱われている | 4.4 の `message_delta`・`message`、順序の約束（確定の後に同じ id の delta は出ない） | 同じ |
| #5 Tool Call と結果（1 call に結果は最大 1） | 扱われている（言い方が違う） | 4.4（1 つの Tool Call の結果は `tool_result` 1 つ。複数の結果は `content` の配列）。案の `getToolCall`・`listToolCalls`・`kind` は正に無い | 結果が 1 つの点は同じ（UI `conversationView.ts:74,78` は 1 `toolUseId` に 1 結果）。案の「2 つ目は捨てて notice」（N7）は今と違う: UI は 2 つ目で**上書き**（`results.set`）。Center 側（`agent-conversation.ts:186-190`）の `track` は `openCalls.delete` するだけで、重複を弾く処理は無い（読んで確かめた）。よって案の「捨てて notice」は今に無い新しい挙動 |
| #6・#7・#7c 承認・選択型質問・計画 | 扱われている | 4.5（`kind: "permission"\|"question"\|"plan"`・`answerAsk`） | 同じ |
| #7b 自由記述（`freeText` は全 agent で false） | 違う扱い | 4.5 は `allowFreeText: boolean` を問いごとに持ち、`AskAnswer.answers` は `string \| string[]`（自由記述または選んだ label）。案は「型を足さない。`answers[問い] = string[]`」 | 画面に自由記述の欄は無い（`git grep freeText\|allowFreeText` が `ui`・`center/src` で 0 件。`AskQuestion.vue`）。今の挙動は「選択肢だけ」で案に合う。正は先に自由記述を契約へ入れている（現行に無い機能。**推測**: 将来の拡張を見込んだ物） |
| #8・#8b・#8c 状態・進捗・使用量 | 扱われている（細部は違う） | 4.4 の `state`・`usage`、5.1。**進捗（`progress.changed`・背景作業の数）は正に無い**: `task` event（`status` running/completed 等）だけ | 画面は背景作業の数を使う（U-28 `StatusBar.vue`、`sessionFields` の `background`）。正の `task` で数えられるかは未確認（**推測**） |
| #9・#9b ターン終了・実行終了 | 扱われている | 4.4 の `turn_end`・`run_end` | 同じ |
| #10・#10b 中断・停止 | 扱われている | 4.3 の `interrupt`・`close`、5.2 | 同じ |
| #11・#11b 再開・リセッション | 扱われている | 6 章 #4・#14（区切りは Bantou） | 同じ |
| #12・#12b モデル・許可の方式の変更（**操作を作らない**。次の `startSession` に渡す。決め U3） | 違う扱い | 正は `AgentRun.setModel`・`setPermissionMode`（`effective: now\|next_turn`）を持ち、未対応は `unsupported_operation` で、利用側が `resume` 付きの起こし直しに落とす（4.3・5.2・6 章 #12・#13）。`capabilities.setModel`・`setPermissionMode` も持つ | 今の Center は両方を supervisor に持つ: `resolvers/conversation.ts:179`（`supervisor.setPermissionMode`）・`:192`（`supervisor.setModel`）。**正の方が今の呼び出しに沿う**（案は操作を消す変更）。ただし画面の再起動付きの変更（`center.ts:129` `restart`・`interrupt`）は、どちらの設計でも Bantou の側 |
| #12c 追加指示の変更（`capabilities.instructions`・`restartKeepsConversation`） | 扱いが無い | 正は追加指示を起動の入力（4.2 `instructions`、6 章 #17）としてだけ扱い、「起動後に変える口・反映の能力」は無い | 実物で未確認（#94 の話は読んでいない） |
| #13・#13b Worker 実行・構造化結果 | 扱われている | 4.2（`mode: "worker"`・`outputSchema`）、4.3 の `result`、6 章 #18 | 同じ |
| #14 MCP 設定 | 扱われている | 4.2 の `McpServer`、6 章 #17 | 同じ |
| #15 認証参照 | 扱われている | 4.6（`auth.*`）、4.2 の `profile` | 同じ |
| #16 タイムアウト | 扱われている | 4.2 の `timeoutMs`・`closeGraceMs`、5.3 の `timed_out`、6.1 の `sendTimeoutMs` | 同じ |
| #17 履歴取得 | 扱われている | 4.1 の `history`・`AgentHistory`、`capabilities.history` | 同じ |
| §2.8 能力表・モデル一覧（`listAgents`・`getCapabilities`・`listModels`） | 扱われている（名前が違う） | 4.1 の `availability`・`models`、4.2 の `AgentCapabilities`、6 章 #1・#2 | 名前の差のみ。正の `AgentCapabilities`（4.3）は 9 項目。案の `messenger`・`login.kind`・`restore`・`tempChat`・`instructions` 等は正に無い（下の U7・U9・U13 を参照） |
| 二重起動の防止（`sessionKey`・`locked`）と孤児の回収（`reclaimOrphans`） | 違う扱い | 正は **Bantou が持つ**: 7 章「同じ session の二重起動の断り（`process-guard.ts` の `claim`）。`start` の前に決める」。`BantouAgent` は session の名前を受け取らない（3 章）。孤児は `runToken`＋`terminate`（4.1・6 章 #22・7 章）。`reclaimOrphans`・`sessionKey` は無い | 今の `process-guard` は Center の `conversation/` に在り、`claim`（`process-guard.ts:59`）・`kill`（`:233,:240`）をここで行う。**正（Bantou 側に残す）が今の配置に合う**。案は BantouAgent の向こう側へ移す設計の変更 |
| 知らせの差し込み（`send` の `origin: "peer"\|"system"`・`message.delivered`） | 違う扱い | 正は 4.3 の `send`・`SendReceipt`（`started`）で受ける。`origin` は無い（`AgentInput` は `text`・`attachments` だけ）。「発言元（peer・center）」は 6 章 #8 の外 | 今の Center は `conversation-notice.ts` の `running`・`enqueue`・`alreadyDelivered`（案の根拠）。送り手を持つ物は `sessions.ts` の `s.send`（A.2 `:409`「text・送り手」）。**正は送り手を I/F に出さず Bantou が持つ形**。どちらかは今の挙動からは決められない（送り手が agent に届くかは未確認） |
| 実行 file の確認・版（`available`・`unavailableReason`・`version`） | 扱われている | 4.1 の `AgentAvailability`（`available:false` の `code`・`message`、`version`）。5.3 の `executable_missing`。実行 file の path は出さない（8 章 8） | 同じ |
| 一時チャット（`startSession({tempChat:{toolPolicy}})`・`capabilities.tempChat`） | 違う扱い | 正は `permission.sandbox`・`allowedTools`・`disallowedTools`（4.2）と、6 章 #23（`start`（interactive）・`close`）。`tempChat`・`toolPolicy` の能力は無い。「claude 以外は無効」は正に無い | 実物 `ui/composables/tempChat.ts:22`（claude 以外は無効。agent 名の分岐）。正は 8 章 1 の範囲（`temp/`）で名前分岐を禁じるが、画面側の分岐（U-43）は範囲外 |
| 使用量・context（`usage.updated`・`UsageReport`・`model`） | 違う扱い | 正は 4.4 の `usage` event、`AgentUsage = {usedTokens; windowTokens; updatedAt}`。`percent`・`model` は無い | 実物の JAI は `runModel`・`runAgeMs` を持つ（`plugins/jai/context-usage.ts:12-19`）。Center は別の run・別のモデルの古い値を捨てる（`center/src/context-usage.ts:14` の `jaiUsageKey`、`:40-48` で `runModel`・`runAgeMs` を見て古い物を捨てる。読んで確かめた）。正の `AgentUsage` にはこの情報が無く、古い値の判定は `runId`＋`updatedAt` だけになる。**案の指摘（モデルが変わった時の古い値）は、実物に在る要件**。ただし正の 4.4 の `runId` で足りるかは未確認 |
| 自動の起こし直し・agent が始めた turn・発言が届いた確認 | 扱われている / 違う（届いた確認のみ） | `restarted`（4.4）、`state` の `cause: "self"`（4.4）。「届いた確認」は `SendReceipt.started`（4.3） | 近い。`message.delivered`（案）は `delivered\|queued\|unknown` の 3 値で、正の `queued`・`started` とは粒度が違う |
| Worker の許可の問いに全て deny | 扱われている | 4.5（worker は BantouAgent が全部 deny）、現行 `agents.ts:57` | 同じ |
| Worker の生ログ（`diagnostic`） | 違う扱い | 正は `log` event（4.4）。名前違い。資格情報・env の値を落とす約束（4.4・8 章 8）が在る | 名前の差のみ（案 U8 は不透明な 1 行で、正の `log` と同じ） |

### 2.2 案 §2.9（I/F に入れない物）

| 案の項目 | 判定 | 正の文書 |
|---|---|---|
| セッション設定・履歴の保存・tool call の畳み・cap の承認台帳・添付・入力 lock | 扱われている | 7 章（Bantou が持つ表）。**tool call の畳み・cap の承認台帳は 7 章の表に明記は無い**（承認は「問いの回答者・先着・履歴」だけ） |
| plugin の取得・配置・catalog の採用（決め U1） | 扱いが無い | 正は触れない（A.8・A.9 は agent-bridge の import の一覧）。範囲外の扱いとして書かれていない |
| 端末の道（pty）・`remote-control` | 扱われている | A.3（`:429`「基点では端末の道でエージェントを起こさない。`launch` が断る」）。案 U10 と同じ結論 |
| Desktop の sidecar・Web の relay・Center の MCP tool・launch の protocol | 一部のみ | sidecar は A.7（U-45）。relay・MCP・`workerArgs` は無し（U-35・37・38） |

### 2.3 案の決め U1〜U12・未決 U13・受け口無し C-52

| 案 | 内容 | 判定 | 正の文書の節と、違い |
|---|---|---|---|
| U1 | plugin の取得・配置・採用は BantouAgent に入れない | 扱いが無い | 正に記載無し（入れない扱いが書かれていない）。範囲外の旨の追記が要るかは判断事項 |
| U2 | `sessionKey` は不変の id（名前は鍵にしない） | 違う扱い | 正は session の名前を BantouAgent に**渡さない**（3 章）。鍵は `runId`・`conversationRef`・`runToken`。`sessionKey` は無い。正は二重起動の防止を Bantou に残す（7 章） |
| U3 | 会話を保った再起動 = `stop`＋`startSession({continuation})`。モデル・許可の方式を変える操作を作らない | 違う扱い | 正は `setModel`・`setPermissionMode`（4.3）。未対応の時に `close({restarting})`→`start({resume})`（6 章 #13）。今の Center は `supervisor.setModel`・`setPermissionMode` を呼ぶ（`resolvers/conversation.ts:179,192`）。**正が今の呼び出しに合う** |
| U4 | `readHistory` は `AgentEvent` 列で返す | 扱われている | 4.1 `history`（`AgentHistoryItem` は `AgentEvent` の部分集合。`user_message`・`message`・`tool_call`・`tool_result` の 4 種）。案は「共通の `AgentEvent` 列」。正の方が範囲を絞っている |
| U5 | `workerArgs` を `agentOptions` に置き換え。既存の設定は移行で読み替える | 扱いが無い（`workerArgs` の記載が無い） | 正は `agentOptions`（4.2。不透明）と 6 章 #27。`workerArgs` の移行は書かれていない。画面は `workerArgs`（U-35。引数は claude 向け）を持つ |
| U6 | 自由記述の型を足さない | 違う扱い | 4.5 は `allowFreeText`・`answers: string \| string[]` を持つ（上の #7b） |
| U7 | 知らせの届き方・`messenger` を `capabilities.notice.inSession`（bool）に写す | 扱いが無い | 正の `AgentCapabilities`（4.3）に無い。**実物では agent ごとの値で、起動の MCP を変える**: `agents/types.ts:25-28`、`jai/launch.ts:14,53`（JAI は `bantou-messenger` を除く）。正は MCP を呼ぶ側が渡す（4.2 `mcpServers`）ので、JAI だけ除く判断を Bantou が agent 名で行う事になり、8 章 1（名前分岐を持たない）と衝突する疑い（**推測**） |
| U8 | Worker の生ログは `diagnostic` | 扱われている | 4.4 の `log`（名前違い） |
| U9 | restore で claude 無条件に起こす特例を `capabilities.restore.wakeWithoutAvailability` に置換 | 扱いが無い | 正の `AgentCapabilities` に無い。実物の特例は `sessions.ts` の `isClaudeKind`（`sessions.ts:1140,1223`）。**正の 8 章 1（名前分岐なし）の範囲は `conversation/`・`graphql/`・`temp/`・`worker.ts` で、`sessions.ts` は入らない**（範囲外の分岐が残る） |
| U10 | pty の道は使われていない | 扱われている | A.3（`:429`）。案が「`remote-control.ts` 全体を消す話ではない」と添えるのと、A.3 の書き方は同じ向き |
| U11 | `ToolCallRecord.kind` は 8 種（`mcp` を足す） | 扱いが無い | 正は `toolName: string`・`input: unknown` だけで kind を持たない（4.4）。実物は 8 種（`toolRun.ts:200`）で案と一致。分類は claude の道具名の表（`:202-215`）に依存 |
| U12 | `usage.updated`・`UsageReport.model` | 違う扱い | 4.4 の `usage` event は有り。`model` は無い（上の「使用量」） |
| U13（未決） | `ToolCallRecord.input` の欄名を契約で保証するか | 扱いが無い | 正は `input: unknown`（4.4）。画面は `description`→`command`・`file_path`→`notebook_path`・`pattern`・`query`→`url`・`prompt` の欄名を読む（`toolRun.ts:289-310` の `toolTargetOf`。読んで確かめた。案の記述と合う） |
| C-52（受け口無し） | codex の起動前の信頼の関門（`launchTrust`） | 違う扱い（正は Bantou 側） | 正は 7 章「起動前の関門（`preflight`・`requestGate`）」を Bantou に置き、6.1 で `SupervisorStartResult.gate` を I/F に出さない。実物: `agents/descriptor.ts:129`（`launchTrust`）、`sessions.ts:676-682`（`launchTrust?.(env)` を Center が起動前に使う）。**今の配置は Bantou 側（Center）で、正に合う**。案の「§2 に表す所が無い」は、案が関門を BantouAgent の側に置く前提での指摘 |

### 2.4 案の §5（受入条件）と新しく要る test N1〜N17 のうち、正の文書の 8 章に無い物

正の 8 章は 9 条件（名前分岐・schema と結果の値・event の列・6 章の全行・結果の無い呼び出しが残らない・resume 等・host 再起動・秘密が出ない・能力の意味）。

| 案の項目 | 判定 | 正の 8 章との関係 |
|---|---|---|
| A1 エージェントの差し替え / N1（dummy 2 種に同じ script） | 8 章 1・4 が近い | 8 章に dummy の契約試験は無い。条件としては含まれる（名前分岐が無い） |
| A2 未対応は契約で明示し値を捏造しない / N3（能力×操作の表） | 8 章 9 に近い | 8 章 9 は「`capabilities` が今の `HandleCapabilities` と同じ意味」。`null` で代用しない約束は 8 章に無い |
| A3 旧い設定・記録の移行 / N4（golden）・N5（`sessionKey` の不変） | 8 章に無い | 8 章 6 は resume 等の挙動が同じ事。旧い記録・設定を読ませる条件と `workerArgs` の移行は無い。N5 は `sessionKey`（正に無い） |
| B3 / N6（`AgentEvent`→hub の event の写し） | 8 章 3 に含まれる | 8 章 3（event の列が同じ）が条件。写しの test の指定は無い |
| B4 / N7（`toolcall.result` の重複・`interrupted`）・N8（kind と対象の写し） | N7 は 8 章 5 に近い。N8 は 8 章に無い | 8 章 5（結果の無い Tool Call が残らない）。N8 は kind が正に無いので対応無し |
| B5 / N9（`answers` が agent ごとの形で届く） | 8 章に無い | 8 章 2 は `AnswerAskResult.result` の値。ask の形の届き方（claude は `", "`で繋ぐ。実物 `ask-broker.ts:42,:199`）の条件は無い |
| B8 / N10（`restartKeepsConversation: false` で会話が切れる事を出す） | 8 章に無い | 能力が正に無い |
| B9 / N11（古い `runId`・変わったモデルの使用量を捨てる） | 8 章に無い | 使用量の古い値の条件は無い |
| B10 / N12（`notice.inSession` が false の agent に messenger の MCP を付けない） | 8 章に無い | 能力が正に無い（U7） |
| B11 / N13（`readHistory` の列が今の取り込みの結果と一致） | 8 章 6 に近い | resume の挙動が同じ。取り込みの結果の同値は 8 章に明記無し |
| B13 / N14（`restore.wakeWithoutAvailability` の分岐） | 8 章に無い | 能力が正に無い（U9） |
| C2 / N15（`workerArgs`→`agentOptions` で worker の引数が同じ） | 8 章に無い | U5 と同じ |
| C4 / N16（`diagnostic` から jsonl を作り今の行と同じ） | 8 章に無い | 8 章 8 は秘密が出ない事。生ログの行が今と同じ事は条件に無い |
| D1 / N17（通しを agent 3 種の dummy で流す） | 8 章に無い | 8 章は「既存のテストと E2E で確かめる」とだけ書く |

件数（案の照合。表 2.1〜2.4 の行を数えた。表 2.2 の 4 行は件数に入れない）:
- 表 2.1（作業 4 の項目と追加の項目。26 行）: 扱われている 18 / 違う扱い 7（#7b・#12・二重起動と孤児・知らせの差し込み・一時チャット・使用量・生ログの名前）/ 扱いが無い 1（#12c）。
- 表 2.3（U1〜U12・U13・C-52。14 行）: 扱われている 3（U4・U8・U10）/ 違う扱い 5（U2・U3・U6・U12・C-52）/ 扱いが無い 6（U1・U5・U7・U9・U11・U13）。
- 合計（2.1＋2.3。40 行）: 扱われている 21 / 違う扱い 12 / 扱いが無い 7。
- 表 2.4（N1〜N17）: 正の 8 章に対応が無い物 11 件（N4・N5・N8〜N12・N14〜N17）。N1・N2・N3・N6・N7・N13 は 8 章の条件に含まれる（N2 = 名前分岐の検査 = 8 章 1）。

## 3. 「#103 に返す物」（漏れ・違い・扱いが無い物だけ）

**A. U 行（画面側）の漏れ**
1. 正の A.6 は file 単位で行が無く、`U` 49 行のうち 32 行（画面の呼び出し・状態の表示・名前の分岐・Desktop/Web の中継）は載っていない。載せるなら file 名（と目的）の追記が要る。載せない事にするなら、A.6 の冒頭の「Center の GraphQL を呼ぶだけ」を根拠にする旨の書きぶりが要る（判断事項）。
2. **画面側に残る名前の分岐が正に無い**（実物）: `toolRun.ts:202-215`（claude の道具名の表）、`ContextUsage.vue:22`（`agent === "jai"`）、`agentLoginStep.ts:8`（`kind === "codex"`）、`tempChat.ts:22`（claude 以外は一時チャットが無効）、`agentView.ts:6`（既定 `claude`）。8 章 1 の対象は `conversation/`・`graphql/`・`temp/`・`worker.ts` で `ui/` を含まない。
3. 違い 3 行: U-19・U-31 は A.6 が `center.ts` を「会話の GraphQL の文と型」と書くが、実物 `center.ts:94-97`（login）・`:112-116`（restart）は会話の文でない。U-43 は `tempChat.ts` の file が在るが claude 限定の分岐が無い。
4. 棚卸しの誤り（U 行側）: **U-04 の行番号は誤り**（`MAX_GRAPHQL_BYTES` は `center-client/src/graphql.ts:20`、`:12` は import）。U-09 の「複数結果」は実物 `conversationView.ts:74,78` の Map（1 つ）と合わない書き方。

**B. 案との照合（扱いが違う・無い）**
5. **正に無く、実物に在る物**: 能力 `messenger`（`agents/types.ts:25-28`、JAI が `bantou-messenger` を除く `jai/launch.ts:14,53`）・`restore` の claude 特例（`sessions.ts:1140,1223`）・`ToolKind` の 8 種（`toolRun.ts:200`）・使用量の `model`（JAI の `runModel`・`runAgeMs`）。正の `AgentCapabilities`（9 項目）・`tool_call`・`AgentUsage` はこれらを持たない。
6. **案が正と違う設計**（今の挙動に合うのは正の側）: `setModel`・`setPermissionMode` を消す（今は `resolvers/conversation.ts:179,192`）、二重起動・孤児を BantouAgent の側へ移す（今は Center の `process-guard.ts`）、`launchTrust` の関門を BantouAgent に入れる（今は `sessions.ts:676-682`）。いずれも案は採らない事に決まった。
7. **正が先に持つが、実物に無い物**: `allowFreeText`（画面に自由記述の欄は無い。`freeText` の grep は 0 件）。
8. 受入条件: 案の N4・N5・N8〜N12・N14〜N17 は正の 8 章に対応が無い。正の 8 章に足すなら、旧い設定・記録の移行（A3）、使用量の古い値、`workerArgs` の移行、生ログの行の同値、が候補（判断事項）。

**C. 調べていない所（未調査）**
- develop の現在の head（`6c8e8f12`）の tree。基は `e4cc39e9` のまま。
- U 行 49 行のうち、行の中身（目的の記述）を実物で読んだのは §0 に並べた file:line の範囲だけ。残りは file の存在と行番号の収まりだけを機械的に確かめた。
- 案が引く `conversation-notice.ts`・codex/JAI の `input` の欄名（`toolTargetOf` は claude の欄名を前提とするが、codex・JAI が同じ欄名で届くかは未確認）・「背景作業の数」を正の `task` で数えられるか・`restartKeepsConversation`（#94）の中身。
- 案の §5 の「既存の test」の名前の実在（`c:`・`s:` 等）は照らしていない。
