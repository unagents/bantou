# #103 の文書と棚卸し（Center の行）の突き合わせ（103-XC-C）

- 照らした正の文書: `origin/develop` = `6c8e8f128a161c22dae6044cc61383694862ed57` の `packages/agent-bridge/docs/bantou-agent-interface.md`（572 行）。その文書の最後の commit = `df0dae40aced47342b3737fb6cf01c1ac64283f7`（PR #106）。基点は `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。
- 棚卸し: `origin/docs/103-bantou-agent-interface` = `66fe516f4ba02ea09e6e86a8d81bd4874d8d30a8` の `usage-center.md`（C 行 71）と `usage-center-detail.md`（CD 行 41）。2 file とも最後の commit は `f2f1d36522c08e70e0d81876ece93ab4b979e9fe`。同 branch の本体の §4 は参考にだけ読み、照らす先にしていない。
- 照らし方: C・CD の 1 行ずつについて、正の文書の付録A（A.2〜A.9）と 6 章の対応表（#1〜#28）で、(1) 同じ file:line の範囲か、(2) 同じ目的の別の行が載っているかを見た。file 名だけでは一致にしていない。「載っていない」「違う」の行は、`e4cc39e9` の実物（この branch の tree）を読んで、エージェントの実行に届くかを確かめた。
- 実物で確かめた事（行の判定の根拠）:
  - 端末（pty）の道は起動しない。`packages/center/src/remote-control.ts:603-613`（`launch`）は state を `error` にして戻るだけ。`sendText`・`createSignals`・`canResume`・`resumeFailed` は `agents/` の外から呼ぶ所が無い（`grep` の結果。呼び出しは `remote-control.ts` に無く、型の宣言と各 adapter の定義だけ）。`remote-control.ts:1503`（`if (isConversation(name)) return first;`）で、`:1508` の `remoteUrl` の待ちは会話の session では走らない。
  - 会話の道の起動は `remote-control.ts:710`（`conversationLaunch`）→ `adapter.buildLaunch`（`:766`）で args を組み、`agents/claude/conversation.ts:43`（`claudeStreamOptsFromArgs(i.launch.args)`）が引数列から拾い直して `startInteractive` に渡す。
  - `agents/claude/launch.ts:60-112` は、会話の起動の `--settings` に statusLine・hook の command（Center の URL）、`outputStyle`、`permissions.allow`（bantou の MCP の許可）、`deny`、`additionalDirectories` を入れる。MCP の接続は `mcpConfigJson`（`:110`）。
  - `agents/{claude,codex,jai}/adapter.ts` の `AgentCapabilities`（`agents/types.ts:12-47`）は 12 項目（`remoteUrl`・`backgroundCount`・`instructions`・`outputStyle`・`conversationId`・`messenger`・`centerModel`・`conversation`・`tempChat`・`modelExample`・`launchContext`・`history`）。正の文書の `AgentCapabilities`（4.3。`interrupt`・`setModel`・`setPermissionMode`・`steer`・`images`・`usage`・`resume`・`assignConversationRef`・`history: boolean`）とは別の集まり。
  - codex の履歴は `agents/codex/conversation.ts:40-47`（`onResumed`）で、`thread/resume` の答えの turns から取り込む。claude は `sessions.ts:950-957` で Center が jsonl を読む。JAI は `history: "self"`。
- 見方: 分け方 = 載（載っている）／無（載っていない）／違（載っているが中身が違う）／誤（棚卸しの誤り。実物で届かない・目的が別）。受け口 = 正の文書の 4〜6 章のどの操作か。
- 時間の制約で全 112 行の本文を読み切っていない行は、確かめの欄に「未確認」と書いた。

## 件数

| 分け方 | C（71） | CD（41） | 計（112） |
|---|---|---|---|
| 載 | 29 | 21 | 50 |
| 無 | 18 | 5 | 23 |
| 違 | 4 | 1 | 5 |
| 誤 | 20 | 14 | 34 |

（件数は下の 2 つの表の「分け方」の列を awk で数えた値。）

## 表 1: C 行（`usage-center.md`）

| 行 ID | file:line（棚卸し） | 分け方 | 正の文書の該当 | 確かめた結果（実物） | 受け口 / 受け口無し |
|---|---|---|---|---|---|
| C-01 | `agent-conversation.ts:401,424` | 載 | A.2 行1（`sessions.ts:761`）、6章 #3（`agent-conversation.ts:424`） | — | `start`＋`ready`。pid の guard 渡しは 6.1 で除外 |
| C-02 | `agent-conversation.ts:362,474,459` | 載 | A.2（`sessions.ts:576`・`:3007`、`resolvers/conversation.ts:148`）、6章 #8・#9 | `deliver` の行そのものは載っていないが、目的（発言・添付・queued）は同じ | `send`。sent-log は 7章で Bantou |
| C-03 | `agent-conversation.ts:283,213` | 載 | 6章 #5（`:283`・`:218-275`） | — | `events` |
| C-04 | `agent-conversation.ts:255,111` | 載 | 6章 #7（`:255`） | — | `state` の event |
| C-05 | `agent-conversation.ts:224,244` | 載 | 6章 #15（`restarted`）、A.2 行 `s.stop`（`run_end`） | `:224`・`:244` の行は載っていない（目的は同じ） | `run_end`・`restarted` |
| C-06 | `agent-conversation.ts:34-105`、`ask-broker.ts:97` | 載 | 6章 #11（`:73`）、A.9（`ask-broker.ts:15,145`） | — | `ask`・`answerAsk`。AskBroker は 7章で Bantou |
| C-07 | `agent-conversation.ts:479` | 載 | A.2（`resolvers/conversation.ts:207`）、6章 #10 | — | `interrupt` |
| C-08 | `agent-conversation.ts:480-481` | 違 | A.2（`resolvers/conversation.ts:179,192`、`schema-mutation.ts:53`）、6章 #12・#13 | 実物は `resolvers/conversation.ts:179`（`supervisor.setPermissionMode`）・`:192`（`supervisor.setModel`）で会話中に直接変える。棚卸しは「決定: 変更の口は作らず、Bantou が設定を持ち次の start に渡す」と書く。正の文書は `setModel`・`setPermissionMode` を 4.3 の操作に持つ（`close({restarting})`→`start({resume})` は未対応の時だけ） | `setModel`・`setPermissionMode`（6章 #12・#13）。違いは棚卸し側の方針の記述 |
| C-09 | `agent-conversation.ts:381,482` | 載 | A.2（`sessions.ts:797`）、6章 #14 | — | `close` |
| C-10 | `sessions.ts:732`（`conversationFactoryFor`）、`:761` | 無 | A.2 行1（`:761`）は載る。`:716`・`:732`（`agentOf` で工場を選ぶ）は無い | `sessions.ts:716` の `launchKind = agentOf(rec.agent)`、`:732` の `conversationFactoryFor(agentOf(rec.agent))({...})` は起動に届く | `start` の `agentId`（4.2）。名前の表引きは `agentId` を渡すだけに置き換わる。`launch.args` を運び屋にする作りは 4.2 の「引数に直すのは BantouAgent」で受ける |
| C-11 | `agents/claude/conversation.ts:39,29` | 無 | file が載っていない（A.2 は「作るのは `agent-conversation.ts`」と書く） | `claude/conversation.ts:43` が args を拾い直して `startInteractive` を呼ぶ。届く | `start` の中（実行基盤の内側）。A.2 か A.8 に足す候補 |
| C-12 | `agents/codex/conversation.ts:30,41` | 違 | 6章 #26（`ProviderOptions.codex.onResumed`）→`history`、#27（`codex.writableRoots`） | 実物は `codex/conversation.ts:40-47`: `thread/resume` の答えの turns を、再開の `start` の最中に hub へ取り込む。正の文書の `history` は run の外で読む操作（4.1）で、codex が run 無しで読める保証が文書に無い | `history`（4.1）。codex は `capabilities.history` と読み方の定義が要る（返す物の 3） |
| C-13 | `agents/jai/conversation.ts:21`、`jai/supervisor.ts` | 載 | A.2（`jai/supervisor.ts:203,246,278`）、6章 #3、A.8（`sdk-driver.ts:86`） | `jai/conversation.ts` の行は載っていない（目的は同じ） | `start`・`send` |
| C-14 | `temp/temp-chats.ts:245-335` | 載 | A.2（`temp-chats.ts:314,328,334`）、6章 #22・#23 | — | `start`（interactive・`permission.sandbox`）・`close`・`terminate` |
| C-15 | `resolvers/conversation.ts:112-150` | 載 | A.2（`:148`）、6章 #8（`:136-148`） | 実物 `:118`（`sendMessage`）〜`:148` | `send` |
| C-16 | `resolvers/conversation.ts:150`、`ask-broker.ts` | 載 | A.2（`:166`）、6章 #11 | 実物 `:150`（`answerAsk`）、`:166`（`askBroker.answer`） | `answerAsk` |
| C-17 | `resolvers/conversation.ts:172-210` | 載 | A.2（`:179`・`:192`・`:207`） | 実物 `:172`〜`:207` | `setPermissionMode`・`setModel`・`interrupt` |
| C-18 | `sessions.ts:570-576,3003-3008` | 載 | A.2（`:576`・`:3007`） | — | `send` |
| C-19 | `sessions.ts:953-957`、`history-import.ts:35,87,453,475,528` | 違 | A.5（`history-import.ts:35,453,475`）、6章 #26 | 実物 `sessions.ts:950-957`: Center が jsonl を読み、`readTranscriptTailAsync`・`AttachmentMatcher`・`sent-messages.jsonl` で hub へ入れる（claude）。codex は C-12、JAI は `history: "self"`（`jai/adapter.ts:24`）。正の文書は 1 つの `history(agentId,{conversationRef,cwd,profile})` と `capabilities.history: boolean` | `history`。ただし `center-transcript`／`self` の 3 通りを boolean に畳んだ時の扱いが文書に無い（返す物の 3） |
| C-20 | `agent-events.ts:50`、`usage-wiring.ts:12`、`context-usage.ts:33` | 載 | A.5（`usage-wiring.ts:12`、`agent-events.ts:17`）、6章 #16 | — | `usage` の event、`run.usage()` |
| C-21 | `process-guard.ts:90,158`、`agent-conversation.ts:157` | 載 | A.2 最終行（`process-guard.ts:43,59`）、7章 | 行は同じ file の別の関数（`kill(pid,0)` の生死）で目的は同じ | Bantou の二重起動の lock（7章）。残りの回収は `terminate(runToken)` |
| C-22 | `agents/registry.ts:126,131,162`（`probeAgents`）、`:69`・`:79` | 違 | A.5（`registry.ts:73`）、6章 #1 | `AgentAvailability.capabilities` の中身が違う。実物は 12 項目（上の「実物で確かめた事」）で、正の文書は別の 9 項目。`tempChat`・`messenger`・`backgroundCount`・`instructions`・`outputStyle`・`launchContext`・`remoteUrl` の対応が文書に無い。呼出元 `sessions.ts:2052,2236,3452` も載っていない | `availability`。足りない能力の受け口は無し（返す物の 1） |
| C-30 | `remote-control.ts:433,766`、`agents/types.ts:LaunchPlan` | 誤 | A.3 行1（`launch` が必ず断る）・行2（`:766` `buildLaunch`） | 「端末の道で agent を起動する」は実物と違う（`remote-control.ts:603-613` が起動を断る）。`:766` の `buildLaunch` は会話の起動の args 組みとして使われ、A.3 行2・A.2 行2 に載る | 受け口無し（端末の起動は無い）。`buildLaunch` は `start` の中 |
| C-31 | `agents/types.ts:sendText`、`claude|codex adapter`、`codex/notice.ts` | 誤 | A.3 冒頭（基点で端末の道は起こさない） | `sendText` の呼び出しは `agents/` の外に無い | 届かない。会話の送信は `send` |
| C-32 | `agents/types.ts:AgentSignals`、`codex/signals.ts`、`codex/osc.ts`、`claude/hook-events.ts`、`hook-routing.ts:10`、`status-line.ts:57` | 誤 | A.3 冒頭、A.9（`hook-events.ts`） | `createSignals` の呼び出しは `agents/` の外に無い。`conversation/hook-routing.ts:13`（`if (o.conversation) return;`）で、会話の session の hook の event は捨てる。`status-line.ts` は `cli.ts:37`・`http.ts:38` で今も受け、`daemon.ts:231-233` のコメントでは claude の使用量の元の 1 つ（実際の流れは未確認） | 届かない（signals・osc・hook）。statusLine は `usage`（CD-23） |
| C-33 | `remote-control.ts:682-690,1020`、`stop.ts:5`、`wrapper.ts:30` | 載 | A.3 行3（`:685`・`:1020`・`:130-139`） | — | `close`（`closeGraceMs`）。A.3 が「基点で到達しない」と書く |
| C-34 | `remote-control.ts:938`、`codex/notice.ts`、`codex/queue.ts:43`、`daemon.ts:468,486` | 載 | A.3（`:938`・`:959`、`daemon.ts:486`、`notice.ts:67`、`queue.ts:26`） | `daemon.ts:480-488`: 会話の session は `convNotice.enqueue`（発言として渡す）、そうでない時だけ端末の `enqueueNotice` | `send`。`messenger: "stand-in"` の能力の受け口は無し（C-59b） |
| C-35 | `claude/reap.ts:1-52`、`types.ts:reapOrphans`、`remote-control.ts:435` | 載 | A.3（`:435`、`reap.ts:50`、`adapter.ts:108`） | — | `terminate(runToken)` |
| C-36 | `types.ts:canResume`・`resumeFailed`、`claude|codex adapter` | 誤 | 載っていない（A.3 は触れない） | `.canResume`・`.resumeFailed` の呼び出しは `agents/` の外に無い | 届かない |
| C-37 | `resession.ts:458`、`sessions.ts` の `restartFresh` | 載 | 6章 #14（`sessions.ts:972-989`）、#9 | `resession.ts:458` の行は載っていない。`restartFresh`→`start`＋最初の発言で届く | `close`→`start`＋`send`（区切りは Bantou） |
| C-40 | `agent-login.ts:388,592,649,715,325` | 載 | 6章 #24（`:388`・`:592`・`:715`）、A.5 | `:649`（stdin に code）は `submitCode`、`:325` は `cancelLogin` の kill | `auth.*` |
| C-41 | `agent-credential.ts:133,215,290` | 載 | 6章 #25（`:136`）、A.5 | `runChild` で agent を 1 回走らせて検証する中身は文書に書かれていない（`submitCredential` の目的は同じ） | `auth.submitCredential` |
| C-42 | `named-agents.ts:338`、`descriptor.ts` の `version` | 載 | 6章 #1・A.5（`named-agents.ts:338`） | — | `availability`（`version`） |
| C-43 | `agents-migrate.ts`、`agent-catalogs.ts`、`plugin-catalog-*.ts`、`official-plugin-declarations.ts` | 載 | A.9（同じ file 名と 7 file）、6章 #2 | — | `models`。plugin catalog は対象外 |
| C-44 | `session-model.ts`、`resolvers/mutation.ts:227` | 載 | A.9（`session-model.ts`）、6章 #13（`schema-mutation.ts:53`） | 実物 `resolvers/mutation.ts:227` は `sessions.setModel`（`schema-mutation.ts:53` の resolver 側）。同じ操作 | `setModel`・`close`→`start` |
| C-45 | `agents/claude/mcp.ts:11-62`、`codex/mcp.ts`、`coordinator-mcp.ts`、`mcp-session.ts` | 無 | `claude/mcp.ts`・`codex/mcp.ts` の file は無い。`coordinator-mcp.ts:326` は A.7（対象外）。MCP の変換は 4.2・6章 #17 | `launch.ts:102,110` が `mcpConfigJson`・`bantouAllowRules` を `--settings`／`--mcp-config` に入れ、会話の起動に届く。`McpServer`（4.2）には許可の規則（`mcp__<server>__*`）の欄が無い | `mcpServers`（4.2）。許可の規則の受け口は無し（`permission.allowedTools` に claude の名前を呼ぶ側が書くことになる。返す物の 2） |
| C-48 | `server-link.ts:94-96`、`daemon.ts:583-584`、`worker-args.ts`、`project-settings.ts:74-76` | 無 | A.4 に載らない（6章 #27 の `ProviderOptions` は別の位置） | 実物 `server/server/utils/bantou/worker.ts:243`: `workerArgs` が `providerOptions.claude.extraArgs` として claude の引数に付く。Center は protocol で運ぶだけ。中身は cap が決める CLI の引数の生の文字列 | `agentOptions`（#27）。ただし利用者の設定ではなく cap が送る生の引数列で、「CLI の引数を I/F に出さない」（2章）と食い違う（返す物の 4） |
| C-50 | `sessions.ts:53`（`agentCaps`） | 無 | 載っていない | 能力表を引く小関数。起動に直接は届かない | `availability().capabilities`。C-51〜 の入口 |
| C-51 | `sessions.ts:564` | 無 | 載っていない | 一時チャットを断る門。届くのは `tempChats.start`（C-14） | 受け口無し（`tempChat` の能力が無い。C-22） |
| C-52 | `sessions.ts:676`（`launchTrust`）、`:716`・`:732` | 無 | A.2 行2（`:627`）に近いが `launchTrust` は無い。7章に `preflight` | `codexLaunchTrust`（`codex/conversation.ts:22`）は codex の `config.toml` を起動前に確かめる関門 | Bantou の関門（7章）。中身が agent 固有な点の受け口は無し |
| C-53 | `sessions.ts:1078-1079` | 無 | 載っていない（`conversationRef` は 3章・4.3） | 停止の前に `agent-assigned` の会話 id を待つ（`:1076-1100`）。実行に届く | `run.conversationRef`・`conversation` の event。待つ上限は Bantou |
| C-54 | `sessions.ts:1140` | 誤 | 載っていない | 記録の書き込みの可否で、agent の実行に届かない | 届かない（Bantou の保存） |
| C-55 | `sessions.ts:1223` | 誤 | 同上 | 保存先の振り分け | 届かない |
| C-56 | `sessions.ts:1271,1276` | 誤 | 同上 | 記録の `agentId` の補い | 届かない |
| C-57 | `sessions.ts:1298` | 無 | 載っていない | 一覧に `availability` の理由を出す | `availability`（6章 #1） |
| C-58 | `sessions.ts:1320,1330,1336` | 無 | 載っていない（6章 #16 は `usage`） | `freshStart: !isClaudeKind`・`jaiKeyField` の名前の分岐が Center に残る | `usage` の event。名前の分岐は Bantou に残る（2章の「名前で分岐しない」と食い違う） |
| C-59 | `sessions.ts:1349`〜`:1461` | 無 | 載っていない（6章 #27） | 一覧・設定項目・`launchRefusal` を記述表から引く | `agentOptions`・`availability` |
| C-59a | `sessions.ts:1508` | 誤 | A.3 冒頭 | `:1503` の `if (isConversation(name)) return first;` で会話の session は通らない | 届かない |
| C-59b | `sessions.ts:1808` | 無 | A.7（`stand-in.ts:807`）は対象外 | `messenger === "stand-in"` で眠る時の待ちを決める。stand-in の起動自体は agent でない | 受け口無し（`messenger` の能力が無い） |
| C-59c | `sessions.ts:1871,1876,1879` | 無 | 載っていない（A.5 `:469` は option のみ） | `setAgent` で supervisor の agent を差し替え、起こし直す | `close`→`start`（`agentId` を替える） |
| C-59d | `sessions.ts:1896-1901`、`:2052`〜`:2104` | 無 | 載っていない | restore で `available` の物だけ起こす | `availability` |
| C-59e | `sessions.ts:2219,2230-2259` | 無 | 載っていない | create で kind を確かめ、`probeAgentsFresh` | `availability` |
| C-59f | `sessions.ts:2450`、`:3198-3199` | 誤 | 載っていない | 眠ったまま付け替えるか、記録の `agent` 欄を消すか | 届かない（Bantou の記録） |
| C-59g | `sessions.ts:2716,2736,2830,3101,3119-3121` | 無 | A.5（`schema-mutation.ts:55`）は option のみ | `setModel`・`setOption`・`setAgent` の可否を記述表で決める | `models`・`agentOptions` |
| C-59h | `sessions.ts:3440-3446` | 無 | 載っていない | 使えない agent の起動を断る | `availability` |
| C-59i | `sessions.ts:3452` | 無 | 載っていない | 使えない記録の起動で確かめ直す | `availability` |
| C-60 | `resolvers/conversation.ts:216-239` | 誤 | 6章 #28、7章（hub） | hub の購読で agent には触れない | 届かない（7章で Bantou） |
| C-61 | `resolvers/conversation.ts:84-98` | 誤 | 7章 | hub の頁 | 届かない |
| C-62 | `resolvers/conversation.ts:77-83` | 載 | A.2（`:82`）、6章 #11（`pendingAsks`） | — | `pendingAsks` |
| C-63 | `resolvers/conversation.ts:73-76,100-117` | 載 | 6章 #23（`schema-conversation.ts:88-90`） | `claudeSessionId` の名前の棚卸しの指摘は正の文書に無い（未確認） | `start`・`close` |
| C-64 | `subscription.ts:130-135,152` | 誤 | 載っていない | session 一覧の通知。agent に届かない | 届かない |
| C-65 | `subscription.ts:136-148` | 誤 | 載っていない | 案内の 1 行を流すだけの殻 | 届かない |
| C-66 | `subscription.ts:159,178-199` | 誤 | A.5（`schema-mutation.ts:15`）に近い | 承認・名前つき agent・状態の通知。login の進みは `auth` の結果を流す | 届かない（`auth.*` の結果の通知） |
| C-67 | `resolvers/query.ts`（`agents`） | 載 | 6章 #1（`registry.ts:73`） | — | `availability` |
| C-70 | `conversation-hub.ts:134` | 誤 | 7章（`ConversationHub`） | normalize の後の出力。agent 名で分岐しない | 届かない（7章） |
| C-71 | `conversation-hub.ts:81-93,165-195` | 誤 | 7章 | 頁の組み立て。`toolUseId` 1 つで対を結ぶ | 届かない（7章） |
| C-72 | `conversation-hub.ts:216-240` | 誤 | 7章 | 購読 | 届かない |
| C-73 | `conversation-hub.ts:253-273` | 誤 | 7章 | 改名・削除 | 届かない |
| C-74 | `event-log.ts:122,94-103,41-49` | 誤 | 7章 | buffer | 届かない |
| C-75 | `buffer-budget.ts:84-97,117-125,126-140` | 誤 | 7章 | 全体の上限 | 届かない |
| C-76 | `agent-conversation.ts:283`→`agent-events.ts:50` | 載 | 6章 #5・#16 | — | `events`・`usage` |

## 表 2: CD 行（`usage-center-detail.md`）

| 行 ID | file:line（棚卸し） | 分け方 | 正の文書の該当 | 確かめた結果（実物） | 受け口 / 受け口無し |
|---|---|---|---|---|---|
| CD-01 | `agents/claude/adapter.ts:111`（`sendText`） | 誤 | A.3 冒頭 | 呼び出しが無い（C-31） | 届かない |
| CD-02 | `claude/adapter.ts:116,118,32` | 誤 | 載っていない | 呼び出しが無い（C-36） | 届かない |
| CD-03 | `claude/adapter.ts:61,103,17` | 載 | A.3 行2（`:766`）、A.3 見出し（`adapter.ts:61`） | `buildProjectLaunch` の `:103` は載っていない（未確認） | `start` の中 |
| CD-04 | `codex/notice.ts:36`（`codexSendText`） | 誤 | A.3 冒頭 | 呼び出しが無い | 届かない |
| CD-05 | `codex/notice.ts:65`、`adapter.ts:213` | 載 | A.3（`notice.ts:67`） | — | `send` |
| CD-06 | `codex/queue.ts:43` | 載 | A.3（`queue.ts:26`） | — | `send` |
| CD-07 | `codex/osc.ts` | 誤 | 載っていない | `createSignals` が呼ばれない（C-32） | 届かない |
| CD-08 | `codex/signals.ts:72,21` | 誤 | A.3 の既存テストの列に file 名のみ | 同上 | 届かない |
| CD-09 | `codex/{rollout,rollout-file,resume,path}.ts`、`merge.ts` | 載 | A.9（`rollout-file.ts`・`rollout.ts`・`resume.ts`） | `path.ts`・`merge.ts` は A.9 に無い。`merge.ts` は再 export でなく reducer（CD-32） | 実行基盤の内側 |
| CD-10 | `codex/adapter.ts:171,185,190,228,226,140` | 載 | A.3 見出し（`adapter.ts:79`） | — | `start` の中 |
| CD-11 | `jai/adapter.ts:262,284,287,290,292` | 載 | A.3 見出し（`jai/adapter.ts:49`） | — | 同上 |
| CD-12 | `agent-auth.ts:95,11` | 誤 | 載っていない（A.5 は test のみ） | login の状態の導出。agent に届かない | 届かない（7章 login の覚え） |
| CD-13 | `agent-home-switch.ts:48,70,103,241,16` | 誤 | 載っていない | 設定 file のコピー。spawn も agent-bridge の import も無い（grep） | 届かない（7章 名前つき agent の置き場） |
| CD-14 | `agent-model-input.ts:9,20` | 載 | A.9（`agent-model-input.ts`） | — | `models` |
| CD-15 | `agent-catalogs.ts:14,33,20` | 載 | 6章 #2（`agent-catalogs.ts:17`）、A.9 | — | `models` |
| CD-16 | `agents-migrate.ts:39,109,86,83` | 載 | A.9（`agents-migrate.ts`） | — | `models`。移行は Bantou |
| CD-17 | `agent-delete-handover.ts` | 誤 | 載っていない | `agentOf`・`isClaudeKind` を使うが、記録の付け替えで agent に届かない | 届かない |
| CD-18 | `catalog-sync.ts` ほか | 載 | A.9（`plugin-catalog-*.ts` 等、対象外） | — | 対象外 |
| CD-19 | `conversation-compat.ts:1-10` | 誤 | 載っていない | protocol の feature の定数 | 届かない |
| CD-20 | `normalize.ts`・`codex-normalize.ts` | 載 | A.9（同名 2 file） | — | `events` |
| CD-21 | `claude/launch.ts:48,140,168,187,208` | 載 | A.9（`claude/launch.ts`）、A.3 行2 | 出力スタイル・hook・許可の規則を 1 つの `--settings` に入れる中身は文書に書かれていない（CD-23・CD-24 参照） | `start` の中 |
| CD-22 | `claude/mcp.ts:30,55` | 無 | 載っていない（C-45 と同じ） | C-45 | `mcpServers`。許可の規則は受け口無し |
| CD-23 | `claude/settings.ts:9,19,30`、`hook-config.ts` | 無 | A.9（`hook-config.ts`・`hook-events.ts`）は載る。`settings.ts` は無い | `launch.ts:96-99` が会話の起動の `--settings` に statusLine・hook の command を入れる。Center の URL を agent に渡す逆向きの道で、`agentOptions`（利用者の値だけ）には入らない。hook は会話の session では `hook-routing.ts:13` で捨てるので届かない（hook の部分は棚卸しの誤り）。statusLine は使量の元として今も受ける（`http.ts:38`） | statusLine の受け口は無し（返す物の 5）。hook は届かない |
| CD-24 | `claude/output-style.ts:12,22,36` | 無 | 載っていない（A.3 `:441` の `setOutputStyle` は「次の `start` の引数で渡す」） | `launch.ts:78` が project の `.claude/output-styles/bantou.md` を書いて `--settings` に名前を入れる。`AgentStartRequest`（4.2）に出力スタイルの欄が無く、file を書く副作用の持ち主も未定 | 受け口無し（返す物の 5） |
| CD-25 | `claude/login.ts:57,7,36` | 載 | A.3 行（`agents/claude/login.ts`） | — | `BantouAgentAuth` |
| CD-26 | `claude/named.ts:15,22,27,32` | 載 | A.5（`named-agents.ts:338`） | `named.ts` 自体は載っていない（目的は同じ） | `availability` |
| CD-27 | `claude/conversation.ts:49,20,31` | 無 | C-11 と同じ | C-11 | `start` の中 |
| CD-28 | `claude/reap.ts:33,49,52`、`parent-env.ts:12` | 載 | A.3（`reap.ts:50`）、A.9（`parent-env.ts`） | — | `terminate` |
| CD-29 | `jai/launch.ts:18,22,50,60` | 無 | 載っていない | `jaiStartFromArgs` が `--bantou-start <JSON>` を拾い直して JAI の `start` に渡す。届く | `start`（model・`instructions`・`mcpServers`） |
| CD-30 | `jai/conversation.ts:25,32`、`jai/supervisor.ts:129,81` | 載 | A.2（`jai/supervisor.ts:203,246,278`）、A.8（`sdk-driver.ts:86`） | — | `start`・`send` |
| CD-31 | `jai/named.ts`・`options.ts`・`adapter.ts:56` | 載 | A.9（`named.ts`・`options.ts`） | — | `agentOptions` |
| CD-32 | `codex/merge.ts:52,20,23,26` | 誤 | 載っていない | 端末の列と記録を畳む reducer。`createSignals` が呼ばれない（C-32） | 届かない |
| CD-33 | `codex/signals.ts:72,21,30` | 誤 | 載っていない | CD-08 と同じ | 届かない |
| CD-34 | `codex/launch.ts:14,17`、`mcp.ts:12` | 載 | A.9（`codex/launch.ts`）。`codex/mcp.ts` は無い | `mcp.ts` は C-45 と同じ | `start`、`mcpServers` |
| CD-35 | `codex/conversation.ts:40,22,16` | 違 | 6章 #26（`onResumed`）、#27 | C-12 と同じ（`:40-47`） | `history`（C-12） |
| CD-36 | `agent-delete-handover.ts:153,203,227,253` | 誤 | 載っていない | 記録の書き換え | 届かない |
| CD-37 | `agent-home-switch.ts:22,103,241,294,297` | 誤 | 載っていない | CD-13 と同じ | 届かない |
| CD-38 | `agent-auth.ts:95,43` | 誤 | 載っていない | CD-12 と同じ | 届かない |
| CD-39 | `agent-login.ts:586,386,715` | 載 | 6章 #24（`:388`・`:592`・`:715`）、A.5 | 実物と行が数行ずれる（`:586`/`:592`、`:386`/`:388`）が同じ関数 | `auth.*` |
| CD-40 | `agent-credential.ts:164,133,283,308,318` | 載 | 6章 #25（`:136`）、A.5 | `codex login --with-api-key`・`--with-access-token` を stdin で渡す中身は文書に無い | `auth.submitCredential` |
| CD-41 | `plugin-catalog-distribution.ts:64` ほか | 載 | A.9（同 file 群、対象外） | — | 対象外 |

## #103 に返す物（漏れ・違い・受け口無し）

1. **能力表の集まりが合わない（違・受け口無し）**: Center の `AgentCapabilities`（`agents/types.ts:12-47`）の `tempChat`・`messenger`（`in-session`／`stand-in`）・`backgroundCount`・`instructions`（`every-launch`／`frozen-at-conversation-start`）・`outputStyle`・`launchContext`・`remoteUrl`・`conversation` は、正の文書の `AgentCapabilities`（4.3）に無い。`conversationId` は `assignConversationRef` に、`history` は boolean に畳まれるが、3 通りの意味（C-19）は消える。8章の 9 は「今の `HandleCapabilities` と同じ意味」としか書かず、Center の能力表との対応が無い（C-22・C-51・C-58・C-59b）。
2. **MCP の許可の規則（受け口無し）**: `launch.ts:102` は bantou の MCP の許可 `mcp__<server>__*` を作って `--settings` に入れる。`McpServer`・`permission.allowedTools`（4.2）には、この規則を誰が作るかが無い（C-45・CD-22）。
3. **codex の履歴（違）**: 正の `history`（4.1）は run の外で読む操作。実物の codex は再開の `start` の最中の `thread/resume` の答えから取る（`codex/conversation.ts:40-47`）。claude は Center が jsonl を読み、JAI は自分で持つ。3 つを 1 つの `history` で受けるには、codex の読み方の定義が要る（C-12・C-19・CD-35）。
4. **`workerArgs`（受け口が曖昧）**: cap が launch に載せる CLI の引数の生の文字列で、`worker.ts:243` が `claude.extraArgs` に付ける。`agentOptions`（#27）は「利用者の設定の値」で、2章は CLI の引数を I/F に出さないとする。付録A・6章のどちらにも `server-link.ts:94`・`daemon.ts:583` が無い（C-48）。
5. **Center が agent に渡す自前の設定（受け口無し）**: `--settings` の statusLine・hook の command（Center の URL）、出力スタイルの file 書き込み（`.claude/output-styles/bantou.md`）。`agentOptions` は利用者の設定だけなので入らない。statusLine は使用量の元として今も受けている（`http.ts:38`、`daemon.ts:231-233`）。hook の event は会話の session では捨てられる（`hook-routing.ts:13`）ので、hook の command は受け口が要らない（C-32・CD-23・CD-24）。
6. **C-08 の棚卸し側の記述が正と逆（違）**: 棚卸しは「変更の口は作らない」と書くが、正の文書は `setModel`・`setPermissionMode` を持つ。棚卸しを直す側の問題。
7. **載っていない行（目的は受けられる）**: `sessions.ts:716,732`（工場の選択）、`:1076-1100`（`agent-assigned` の会話 id を待つ）、`:1871`（`setAgent`）、`claude|codex|jai/conversation.ts`・`claude/mcp.ts`・`codex/mcp.ts`・`jai/launch.ts`・`conversation/types.ts`・`claude|codex/path.ts`・`jai/sdk-driver.ts`（A.9 に載っていない 8 file。`agent-bridge` を import する）。`sessions.ts` の名前の分岐（C-58）は 8章 の 1 の対象（`conversation/`・`graphql/`・`temp/`・`worker.ts`）に `sessions.ts` が入っておらず、残る。
8. **棚卸しの誤り（届かない）**: 端末の道の C-30〜C-32・C-36・CD-01・CD-02・CD-04・CD-07・CD-08・CD-32・CD-33（呼び出しが無い）、C-59a、記録・hub・通知の C-54〜C-56・C-59f・C-60・C-61・C-64〜C-66・C-70〜C-75・CD-12・CD-13・CD-17・CD-19・CD-36〜CD-38。正の文書は付録A.3 冒頭で端末の道を「基点で到達しない」と書き、7章で hub を Bantou とするので、正の文書は変えなくてよい。

## 未調査

- statusLine から `usage` の event までの実際の流れ（`daemon.ts:231` 前後）、`claudeSessionId`（C-63。`temp/temp-registry.ts:32` の型にある名前までは確認）、`buildProjectLaunch`（CD-03。呼び出しは `agents/` の外に無い事は確認したが、行の判定は載に置いたまま）。
- 行ごとの test の列（棚卸しの test の題と正の文書の「既存テスト」の突き合わせ）は照らしていない。
- 他の package（Server・agent-bridge）の行。
