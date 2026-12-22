# #103 突き合わせ（103-XC-S）: Server・Worker・agent-bridge・CLI の行と、漏れの行（X）

## 照らした物

- 正の文書: `packages/agent-bridge/docs/bantou-agent-interface.md`（1〜8 章と付録A）。`origin/develop` = `6c8e8f128a161c22dae6044cc61383694862ed57`。この文書の最後の commit = `df0dae40aced47342b3737fb6cf01c1ac64283f7`（PR #104・#106 の版）。
- 棚卸し: `origin/docs/103-bantou-agent-interface`（先頭 `66fe516f4ba02ea09e6e86a8d81bd4874d8d30a8`）の `packages/agent-bridge/docs/bantou-agent-interface/usage-server.md`（S 行 43 本。S-28 は a〜f、S-29・S-30 は a〜c に分かれている）と `usage-coverage.md`（X-01〜X-06）。2 file の最後の commit はどちらも `f2f1d36522c08e70e0d81876ece93ab4b979e9fe`。
- コードの基: `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`（この branch の基。コードは変えていない）。
- 照らし方:
  1. S・X の 1 行ずつについて、その行の file:line の範囲と目的を、正の文書の付録A（A.2〜A.9）と 6 章の対応表（#1〜#28）・6.1・7 章に照らした。file 名が出るだけでは「載っている」にしていない。**行の範囲と目的の両方**が合う時だけ「載っている」。
  2. 「載っていない」「違う」の行は、基 e4cc39e9 の実物を読んで、エージェントの実行（起動・入出力・停止・承認・認証・状態）に届くかを確かめた。届かなければ「棚卸しの誤り」。届けば、4〜6 章のどの操作で受けられるか（受け口）を書いた。
  3. 分け方: 「載っている」/「載っていない」/「違う」（載っているが中身が違う）。確かめた後に「誤り」（棚卸しの誤り）を足した。
- 行番号の確かめ: `usage-server.md` の file:line のうち、分けに使った所（agents.ts:35〜57・:113〜176、worker.ts:126〜375、queue.ts:158・:176、running.ts:92・:276・:384、daemon.ts:203・:561、catalog-prepare.ts:127・:153・:201、routes/mcp.ts、supervisor.mjs:162、claude.ts:36・:40）は基の実物と合っていた。
- 範囲外: Center の行（C・CD）、Desktop・Web・UI の行（U）は照らしていない。

## 結果の件数（49 行 = S 43 + X 6。表の「分け方」の列の集計）

| 分け方 | S | X | 計 | 行 |
|---|---|---|---|---|
| 載っている | 31 | 2 | 33 | S-01・03・04・05・06・07・08・10・13・14・15・16・17・18・22・25・26・27・28a・28b・28d・28e・28f・29a・29b・29c・30a・30b・30c・31・34、X-04・X-05 |
| 載っているが中身が違う（違う） | 3 | 2 | 5 | S-02・S-09・S-20、X-02・X-06 |
| 載っていない | 7 | 1 | 8 | S-11・S-12・S-19・S-24・S-28c・S-32・S-33、X-01 |
| 棚卸しの誤り（確かめた結果） | 2 | 1 | 3 | S-21（`:40` の部分。`:36` は載っている）・S-23、X-03（status-line の部分。hook は実行に届くが結果が捨てられる） |

- 「載っていない」8 行は、どれも実行に届く。S-32・S-33 は Bantou の側の入口（protocol の message）で、実行へは終点（S-14・S-15・S-05。載っている）を通って届く。直接の spawn・入出力は無い。
- S の行に無く、実物で見つかった物が 1 件（W-1。表の後ろ）。
- S-08 は「載っている」。ただし `:351` の `mcpConfig` は使われない変数（実物で確かめた）。

## 突き合わせの表

凡例: 正の文書の「A.4」などは付録A の節、「#n」は 6 章の対応表の番号。位置は `packages/server/server/utils/bantou/` を `U/`、`packages/agent-bridge/src/` を `AB/`、`packages/center/src/` を `C/` と縮める。

### Server・Worker（S-01〜S-21）

| 行 ID | file:line（棚卸し） | 分け方 | 正の文書の該当 | 確かめた結果（実物） | 正の文書の受け口 / 受け口無し |
|---|---|---|---|---|---|
| S-01 | U/worker.ts:225・:226 `registry.create`→`inst.start` | 載っている | A.4 1 行目（`worker.ts:226`。instructions・outputSchema・resumeRef・timeoutMs・cwd・モデル・許可）、#18 | 実物と一致（worker.ts:225・:226） | `start`（mode=worker） |
| S-02 | U/worker.ts:262 `for await handle.events` | 違う | A.4 2 行目（`worker.ts:262`。目的は「結果・最後の文・会話の id を取る」）、#18 | 実物: `:262` の中で `tracker?.touch()`（worker.ts:264）が event ごとに呼ばれ、worker の生存の印になる（tracker.ts:240）。正の文書の目的に「進捗の印」が無い | `events`・`run_end`。ただし「実行中は event か `log` が途切れず出る」約束は 4.4 に無い。要決定（下の返す物 3） |
| S-03 | U/worker.ts:200・:253 `rawLog`・`onRawLine` | 載っている | #21、6.1 の `onRawLine` の行 | 実物: raw 行→file（jsonl）。`worker.ts:254` で `tracker?.touch()` も呼ぶ。位置は型名（`RunHooks.onRawLine`）で書かれ、行番号は無い | `log` の event。log file の溜まり・捨てた行数の記録（worker.ts:200〜215）は Bantou の側（7 章「log file」） |
| S-04 | U/worker.ts:246〜249 `onSpawn` | 載っている | 6.1（`pid`・`onSpawn`）、#22、A.4 の `running.ts:92` | 実物: `onSpawn` で `running.setPid` を呼び、Claude 以外は `child` を pid の `process.kill` に差し替える（:249） | `runToken`・`terminate`・`close`。pid は出さない |
| S-05 | U/worker.ts:130〜146 `abort()`・queue.ts:158・:176・daemon.ts:203 | 載っている | A.4 3 行目（`worker.ts:127`）、A.9（`claude.ts:36`・`worker.ts:136` SIGTERM・`:142` SIGKILL）、#19 | 実物と一致。queue.ts:158 `j.abort()`・:176 `abortRunning`・daemon.ts:203〜204 `queue.stop` は Bantou の側の入口で、`agentAbort.abort()` に着く | `start` の `signal`・`close`（closeGraceMs が `STOP_GRACE_MS` 3000 の役目） |
| S-06 | U/worker.ts:269 `handle.close()` | 載っている | A.4 4 行目（`worker.ts:269`） | 実物と一致 | `close` |
| S-07 | U/worker.ts:375・U/result.ts:69・:77 | 載っている | A.9（`result.ts:1`・`:69`・`:77`） | 実物と一致 | `run_end` の結果を読む側。文への直しは Bantou |
| S-08 | U/worker.ts:344〜363（MCP の組立）・`:351 mcpConfig` | 載っている | #17（`worker.ts:233-234`・`mcpServers`）、4.2 `McpServer` | 実物: `mcpDefs`（:357）を `runPlugin` へ渡す（:363）。**`:351` の `mcpConfig` は代入だけで使われていない**（worker.ts を `mcpConfig` で grep: :351 の 1 件）ので、棚卸しの「旧形式の JSON」は届かない | `mcpServers`。bantou・追加 MCP・openspec の組立（`buildExtraMcp`）は Bantou の側 |
| S-09 | U/worker.ts:236〜239 `permissionPolicy`・:24・:26 | 違う | A.4 1 行目の入力「許可」、4.2 `permission`（mode・allowedTools・disallowedTools・sandbox） | 実物: `allowedTools` は Claude 以外で `toServerLevelTools(...)` に畳む（worker.ts:238、`isClaude` の分岐）。Codex は server 単位以外を断る（`codex/run.ts` の `workerApproves`）。正の文書は「mode は不透明」とだけ書き、道具名の形がエージェントで違う事を書かない | `permission`。**道具名の畳みを誰がするかは定めが無い**（今は Server が `isClaude` で分けている。2 章の 2 と合わない）。要決定（返す物 4） |
| S-10 | U/agents.ts:57 `approval` | 載っている | A.4（`agents.ts:57`）、4.5 | 実物と一致（全て deny） | BantouAgent の中（worker は問いを出さない） |
| S-11 | U/agents.ts:56 `credentials.resolve: async () => null` | 載っていない | 6.1 に型名 `AgentDeps` があるだけ（行・目的は無い） | 実物: 常に null。認証は CLI の持ち物に任せる。実行に届く（plugin の認証参照） | 受け口: `profile`（4.2。値は渡さない）。`AgentDeps` は実行基盤への注入で I/F に出さない（6.1）。受け口の問いは無し |
| S-12 | U/agents.ts:35〜48 `nodeCli.launch`（:37 spawn・:44 kill） | 載っていない | 6.1 に `CliLauncher` の型名だけ。A.8 に `agents.ts:37` は無い | 実物: `spawn(cmd,args,{detached:true,stdio:[pipe,pipe,ignore]})`・kill = group SIGKILL。Server が plugin に貸す唯一の spawn（実行に届く） | 実行基盤の内側（6.1 `CliLauncher`）。BantouAgent に統合する時に Server の側から消える。受け口の問いは無し |
| S-13 | U/agents.ts:113〜150 `probeAll`・:149 15 秒・:150 5 分 | 載っている | #1（`agents.ts:123`・`:176`）、A.5 1 行目、4.1 の `availability`（「結果の寿命は呼ぶ側が持つ」） | 実物と一致。起動時 15 秒・間隔 timer・キャッシュは Bantou の側 | `availability` |
| S-14 | U/agents.ts:154 `workerCapabilities`・:176 `check` | 載っている | #1・#2、A.5 2 行目（`agents.ts:154`） | 実物と一致 | `availability`・`models` |
| S-15 | U/worker.ts:307・:311・:319・:231 `modelValue` | 載っている | A.4 1 行目の入力「モデル」、#1（`check`）、7 章「モデルの選び方」 | 実物と一致。モデルは run 中に変えない（start 前に 1 回） | `start` の `model`。解決は Bantou |
| S-16 | U/worker.ts:242・:332・:367 | 載っている | #4（`worker.ts:242`）、A.4 5 行目（`worker.ts:367`） | 実物と一致 | `resume`・`newConversationRef`・`conversationRef` |
| S-17 | U/worker.ts:244 `timeoutMs` | 載っている | #19、A.4 1 行目 | 実物と一致 | `timeoutMs` |
| S-18 | U/worker.ts:233・:235 | 載っている | #17・#18、A.4 1 行目 | 実物と一致 | `instructions`・`outputSchema` |
| S-19 | U/worker.ts:232 `env`（`stripNpxEnv`・`WORKER_MARK_ENV`） | 載っていない | A.4 に env の行が無い。4.2（env は「呼ぶ側が filter 済み」）・7 章（env の filter は Bantou）が文として在る | 実物: Server が env を作り、`BANTOU_WORKER_ID=<workerId>`（running.ts:15）の印を入れて渡す。この印は S-20 の孤児の照合が読む | `start.env`。**env の印を孤児の照合が使う事は書かれていない**（S-20 へ） |
| S-20 | U/running.ts:276 `killWorkerGroup`・:384 `setPid`・:189 `orphanGroupVerified`・daemon.ts:561〜600 | 違う | #22・A.4 7 行目（`running.ts:92` の起動時刻の読みだけ）、3 章 `runToken`（PID と開始時刻）、4.1 `terminate`、7 章 | 実物: 起動時に前の worker の pid・起動時刻を照らして kill するのに加え、**頭が居なくても group の残りが居れば、Linux の /proc で boot id・起動時刻・環境の `BANTOU_WORKER_ID` を読んで前の worker の物と確かめた時だけ止める**（running.ts:189〜213）。確かめられなければ止めず利用者へ知らせる（daemon.ts:565〜595 の 5 種の結果: orphan・stuck・orphan_unverified・unverified・gone） | `runToken`・`terminate`。**「頭の居ない group の残り」「確かめられない時は止めない」「止めた・止められない・確かめられないの結果を返す」は 4.1 に無い**（`terminate` は wasRunning だけ）。受け口が足りない。要決定（返す物 1） |
| S-21 | U/claude.ts:36 `killGroup`・:40 `export { runClaude }` | 誤り（`:40`）。`:36` は載っている | `:36` は A.9（`claude.ts:36`） | 実物: `runClaude` を呼ぶ file は Server に無い（`server/server`・`bin` を grep: 再 export の 1 行と、worker.ts:220・tracker.ts:2 のコメントだけ）。実行に届かない（test の差替用の再 export） | `:36` は `close`・`terminate`。`:40` は不要 |

### Server の入口・protocol・agent-bridge・CLI（S-22〜S-34）

| 行 ID | file:line（棚卸し） | 分け方 | 正の文書の該当 | 確かめた結果（実物） | 正の文書の受け口 / 受け口無し |
|---|---|---|---|---|---|
| S-22 | U/catalog-prepare.ts:3・:127・:153・:201 | 載っている | A.9（`catalog-prepare.ts:3`。「対象外。配布と準備で、実行の操作ではない」） | 実物: `host.preparePlugin` は配布物を store に置くだけで、実行しない（:153・:201） | 対象外（I/F に入れない） |
| S-23 | AB/kuroco/host.ts:56・prepare.ts:24 | 誤り | A.9 は kuroco の subpath の語だけで、この 2 file の名は無い | 実物: prepare.ts:23 のコメントに「createAgent・start（実行）は含めない」。実行側が無い。棚卸し自身も「実行側はまだ無い」と書いている | 対象外（S-22 と同じ扱い） |
| S-24 | AB/runtime/registry.ts:15 `createRegistry`・guard.ts:198・:424 | 載っていない | 6.1 に `AgentDeps` 等はあるが registry・guard は無い。A.9 は `center/src/agents/registry.ts` の共有だけ | 実物: plugin の共通の包み（run_end を 1 回・close 後は出さない・send の返事の順）。実行に届く。Server は `createBuiltinRegistry`（agents.ts:95）で組む | 実行基盤の内側。4.4・5.2 の約束（run_end は 1 回・close の後は出さない）で受ける。受け口の問いは無し |
| S-25 | AB/plugins/claude/worker.ts:106・run.ts:54 ほか | 載っている | A.8 1 行目（`claude/run.ts:54`・`stream-driver.ts:75`）、6.1 | 実物の spawn 行と一致。分岐（時間切れ・孫が pipe を握る時の破棄・session 無）は内側 | 実行基盤の内側（`start` だけを見る） |
| S-26 | AB/plugins/codex/run.ts:106・app-server-driver.ts:113 | 載っている | A.8 2 行目（`app-server-driver.ts:113`） | 同上 | 同上 |
| S-27 | AB/plugins/jai/run.ts:11・sdk-driver.ts:86・descendants.ts:21 | 載っている | A.8 3 行目（`sdk-driver.ts:86`・`descendants.ts:21`） | 同上 | 同上。残った道具の回収は `close`・`terminate` の約束に含む |
| S-28a | AB/plugins/claude/stream-driver.ts:75・interactive.ts:73 | 載っている | A.8 1 行目、A.2 | 同上 | `start`（interactive） |
| S-28b | AB/plugins/claude/normalize.ts | 載っている | A.9（`center/src/conversation/normalize.ts` ほか。「正規化の結果は 4.4 の event」） | 位置は center 側の再 export の file。目的は合う | 4.4 `events` |
| S-28c | AB/plugins/claude/control-channel.ts（`interactive.ts:330・:337`） | 載っていない | A.2 に control の操作の行は無い（`agent-conversation-control-map.test` の名が既存テストに在るだけ） | 実物: setModel・setPermissionMode・interrupt・許可の問いを control request で送る（実行に届く） | 5.2 `interrupt`・`setModel`・`setPermissionMode` の内側の実現。受け口の問いは無し |
| S-28d | AB/plugins/claude/context-poll.ts:46 | 載っている | #16（`agent-events.ts:17` の `get_context_usage`）、A.5 4 行目 | 目的が同じ（context の使用量） | `usage` の event |
| S-28e | AB/plugins/claude/context-usage.ts・transcript.ts | 載っている | A.5 5 行目（`history-import.ts:35`）、A.9（`center/src/agents/claude/transcript.ts`・`context-usage.ts`） | 同上 | `history`・`usage` |
| S-28f | AB/plugins/claude/auth-url.ts・hook-events.ts・reference-plugins.ts | 載っている | A.9（center 側の同名の再 export。「実行基盤の内側」） | 位置は center 側。目的は合う（hook-events の扱いは X-03 へ） | 内側。login の URL は `beginLogin`（#24） |
| S-29a | AB/plugins/codex/interactive.ts:73・app-server-driver.ts:113 | 載っている | A.8 2 行目 | 同上 | `start`（interactive） |
| S-29b | AB/plugins/codex/normalize.ts | 載っている | A.9（`center/src/conversation/codex-normalize.ts`） | 目的が合う | 4.4 `events` |
| S-29c | AB/plugins/codex/rollout-file.ts・rollout.ts・resume.ts・past-notice.ts | 載っている | A.9（`center/src/agents/codex/` の同名）、#26 | 目的が合う | `history`・`resume` |
| S-30a | AB/plugins/jai/interactive.ts:21・sdk-driver.ts:86 | 載っている | A.8 3 行目、A.2（`supervisor.ts:203`） | 同上 | `start`（interactive） |
| S-30b | AB/plugins/jai/interactive.ts:160 `setPermissionMode` → unsupported | 載っている | 5.2（未対応 = `unsupported_operation`）、#12 | 目的が合う | `setPermissionMode` の `unsupported_operation` |
| S-30c | AB/plugins/jai/normalizer.ts・think-split.ts・context-usage.ts | 載っている | A.9（`center/src/agents/jai/normalizer.ts`・`think-split.ts`）、#16 | 目的が合う | 4.4 `events`・`usage` |
| S-31 | AB/runtime/process/{kill.ts:17・reap.ts:27・child-stdin.ts:71}・runtime/executable/index.ts:36・codex/path.ts:24 | 載っている | A.8（`kill.ts`・`child-stdin.ts`・`path.ts:24`・`executable/index.ts:36`）、`reap.ts` は A.3 の `agents/claude/reap.ts:50`（center 側の呼び手） | `reap.ts` は Server からは呼ばれない（server/utils/bantou を grep して 0 件）。center の孤児回収が使う | 内側。`terminate` |
| S-32 | protocol/src/envelope.ts:58〜114・:145・server.ts | 載っていない | A.9 は `protocol/src/guards.ts`・`server.ts` を comment だけとして対象外にするが、envelope.ts の agentSelection は無い | 実物: launch の `agentSelection`（pluginId・modelId）は Server が受けて `check`（S-14）→ `start` の model に変える。**これ自体は Bantou の通信で、BantouAgent に届くのは S-14・S-15 の経由だけ**。ただし `workerArgs`（claude の CLI 引数そのもの）が `worker.ts:243` で `providerOptions.claude` に入って届く | `start.agentId`・`model`。**`workerArgs` の受け口が無い**（次の「S の行に無い届く物」W-1） |
| S-33 | protocol/src/envelope.ts:283〜286 `StopMessage`（`order:"stop"` は :286）・daemon.ts:203 | 載っていない | A.4 3 行目（`worker.ts:127` の abort）が終点。入口の daemon・queue は載らない | 実物: `queue.stop` → `j.abort()`（queue.ts:158）→ `agentAbort.abort()`。Bantou の側の入口 | `start` の `signal`・`close`（S-05 と同じ終点） |
| S-34 | server/bin/supervisor.mjs:162・:283・:434・launcher.mjs:75 | 載っている | A.7（同じ行番号。「Server 自身の起動・見張り・引き継ぎ」） | 実物（supervisor.mjs:162 は `npx … bantou --handoff-protocol`）。エージェントの CLI は起こさない | 対象外 |

### S の行に無いが、実物で届く物（確かめて見つかった）

| ID | file:line | 分け方 | 正の文書の該当 | 確かめた結果 | 受け口 |
|---|---|---|---|---|---|
| W-1 | U/worker.ts:243 `providerOptions: { claude: { extraArgs: config.session.extraArgs, workerArgs } }`（`isClaude` の時だけ）。`workerArgs` は launch の入力（worker.ts:98・:454）で state に保存され、reply の起こし直しでも使う | 載っていない | #27 は Center の `schema-mutation.ts:55` の `ProviderOptions`。A.4 の入力欄に extraArgs・workerArgs が無い | 実物: Server が `claude` の key を名指しして CLI 引数を組んで渡す。4.2 の `agentOptions`（「共通コードは key を名指ししない・値を作らない」）と合わない | `agentOptions`（不透明）で運べる。ただし **cap から来る `workerArgs`（利用者の設定の値ではない）をどう通すか、`isClaude` の分岐を誰が持つかは定めが無い**（返す物 2） |

### 漏れの行（X-01〜X-06）

| 行 ID | file:line（棚卸し） | 分け方 | 正の文書の該当 | 確かめた結果（実物） | 受け口 / 受け口無し |
|---|---|---|---|---|---|
| X-01 | C/temp/tool-gate.ts:101 `handleGate`・temp/gate-hook.ts:20・cli.ts:49・daemon.ts:690 | 載っていない | #23（一時チャット = `start`・`permission.sandbox`）、A.8（`temp-sandbox.ts`）。道具の関門（PreToolUse）の行は無い。7 章の「関門」は起動前の関門（`preflight`・`requestGate`）で別物 | 実物: 一時チャットの claude が `--settings` の PreToolUse hook で `bantou-center temp-gate-hook` を起こし（temp-launch.ts:154〜165）、hook が center の `POST /temp-gate`（http.ts:40）へ問い、allow・deny・ask を claude に返す（gate-hook.ts:64）。claude の実行の中で動き、道具の可否を決める | 設定を渡す口は `agentOptions`（#27 の `claude.settings`）。**道具ごとの可否を実行の外（Center）が決める仕組みは、4.5 の `ask`（BantouAgent が出す問い）とも `permission` とも別で、定めが無い**（返す物 5） |
| X-02 | C/temp/temp-registry.ts:172・:238・temp-ps.ts:11・daemon.ts:354・:363・temp-sandbox.ts:179・:192 | 違う | #22（`temp-chats.ts:328-334`）、#23、A.8（`temp-registry.ts:238`・`temp-sandbox.ts:192`・`:179`・`temp-ps.ts:11`）、7 章 `runToken` | 実物: 載っている物（起動・sandbox の試し・`ps`）は合う。載っていない所: `reapStaleTemps`（temp-registry.ts:344・daemon.ts:354）は起動時に記録の pid を `--session-id <記録の id>` の argv と起動時刻で照らして止め（temp-ps.ts:2-3）、`removeTempClaudeFiles`（daemon.ts:359）で claude の残り file を消す。`sweepTempTmpDirs`（daemon.ts:363）が TMPDIR を掃除する | `runToken`・`terminate` が止める所は受ける。**argv の `--session-id` の照合は「照合の仕方は BantouAgent の中」（A.3）に入るが、残り file・TMPDIR の掃除をどちらが持つかは書かれていない**（返す物 6） |
| X-03 | C/cli.ts:36〜47 `status-line`・`hook`、status-line.ts、agents/claude/launch.ts:96〜98・settings.ts | 誤り（status-line）／hook は実行に届くが結果が捨てられる | A.9（`center/src/agents/claude/hook-config.ts`・`hook-events.ts`。内側）。cli.ts の入口の行は無い | 実物: 会話の claude の起動では `claudeStreamOptsFromArgs` が `statusLine` を落とす（stream-args.ts:62。コメントに「-p では呼ばれない」）。hooks は `--settings` に残るので claude は `hook` を起こして center へ POST するが、`routeHookEvents` は会話の session では何も流さない（hook-routing.ts:15 `if (o.conversation) return`）。端末の道（TUI）は基点で起動しない（A.3 `remote-control.ts:603`） | 受け口は要らない（会話では結果が捨てられる）。BantouAgent 化の時に hook・statusLine の設定を `start` へ入れる必要は無い。Center の launch.ts の側の整理（返す物 7） |
| X-04 | C/cli.ts:55 `jai-session`・agents/jai/conversation.ts:13〜18 | 載っている | A.8 3 行目（`sdk-driver.ts:86`）、A.9（`center/src/agents/jai/session-child.ts`） | 実物: 子の実行 file は center 自身（`selfCommand()`）+ `jai-session`（conversation.ts:15〜18）。入口の `cli.ts:55` の行は載らないが、子の目的（JAI の会話の実行子）は A.8 と同じ | 内側（`start`）。実行 file の path は 4.2 で I/F に出さない |
| X-05 | C/path-env.ts:29・daemon.ts:145 | 載っている | A.7（`path-env.ts:29`。「PATH を取るだけ。env の filter は Bantou の側」） | 実物: login shell で PATH を取って `process.env.PATH` を書く（daemon.ts:145）。範囲・目的が合う | 対象外（env は呼ぶ側が決める。4.2・7 章） |
| X-06 | AB/plugins/jai/auth-options.ts:6・named.ts:10・plugin.ts:23・session-child.ts:130 | 違う | A.9（`center/src/agents/jai/auth-options.ts`・`named.ts`・`session-child.ts` の名前だけ。「JAI の plugin について同上」） | 実物: JAI の認証用 project を `$XDG_CONFIG_HOME` か `~/.config` の `jai-tui/config.json` から読み、SDK の起動 options に入れる。読めなければ `auth_config` で失敗（auth-options.ts:6〜30）。center 側は再 export で、中身は agent-bridge の側。実行に届く。正の文書に目的（認証 config の読み・`auth_config` の失敗）が無い | 受け口: 内側（`profile`・4.6 の `auth.status`）。失敗の code は `auth_missing`（jai/start-failure.ts:31 が `auth_config`→`auth_missing` に写す）で、5.3 の `auth_missing` で受けられる。**受け口の不足は無い。正の文書に、JAI は `jai-tui` の config を読んで認証に使う（`profile` の中身）という目的が書かれていないだけ**（返す物 8） |

## #103 に返す物

漏れ・違い・受け口無しだけを書く。

1. **孤児の回収（S-20）**: 正の文書の `terminate(runToken)` は「実行が無ければ ok（wasRunning:false）」まで。実物の Server は、頭が死んでいても group の残りを `/proc` の boot id・起動時刻・環境の `BANTOU_WORKER_ID` で前の worker の物と確かめた時だけ止め、確かめられなければ止めず利用者へ知らせる（running.ts:189〜213・daemon.ts:565〜600）。**group の残りの扱いと、「止めた／止められない／確かめられない」の結果を `terminate` が返す定めが無い**。env の印（S-19）を BantouAgent が使う事も書かれていない。
2. **`workerArgs`・`extraArgs`（W-1・S-32）**: Server が `isClaude` で `providerOptions.claude` を組む（worker.ts:243）。cap の launch から来る `workerArgs` は claude の CLI 引数そのもの。`agentOptions`（利用者の設定の値を運ぶ）で運べるかは未決。
3. **進捗の印（S-02）**: Worker の生存の印（tracker）は event・生の行ごとに更新している。新 I/F に「event か `log` が実行中は途切れず出る」約束が無く、`log` は診断で形式を約束しない（4.4）。
4. **許可の道具名（S-09）**: Codex は server 単位の道具名しか受けない。今は Server が畳んでいる（worker.ts:238）。BantouAgent が畳むのか、呼ぶ側が渡すのかが未決。
5. **道具ごとの関門（X-01）**: 一時チャットの PreToolUse の関門（center の `/temp-gate` へ問う）。4.5 の `ask` とも `permission` とも別の仕組みで、定めが無い。設定を `agentOptions` で渡すだけなら受けられる。
6. **一時チャットの孤児掃除（X-02）**: `runToken`・`terminate` で止める所は受ける。残り file（`removeTempClaudeFiles`）と TMPDIR の掃除の持ち主が未記載。
7. **棚卸しの誤り**: S-21 の `claude.ts:40`（`runClaude` は呼ばれない）・S-23（kuroco の prepare に実行側が無い）・X-03 の `status-line`（会話の起動で落とされ、hook の結果も会話では捨てられる）。`S-08` の `:351 mcpConfig` は使われない変数。
8. **JAI の認証 config（X-06）**: `jai-tui` の config.json を読んで SDK の起動に入れる目的が、正の文書に無い（失敗は `auth_missing` で 5.3 に入る。受け口の不足ではなく、記述の不足）。

## 未調査

- 4 文書（C・CD・U）の行は照らしていない（範囲外）。
- S-25〜S-30 の plugin の内側の分岐（時間切れ・孫の pipe・rpcFailure の code）の 1 つずつは、正の文書の「内側」の方針に入るとして実物を読み直していない。
- S-28c の control request の 1 つずつ、S-24 の guard の規約違反の扱いは、実物の本文を読んでいない。
- X-02 の `temp-files.ts`（`removeTempClaudeFiles`）・`temp-sandbox.ts:136` の中身は読んでいない（呼び出しの行まで）。
- 正の文書の 5.3 のエラーの code の表との突き合わせは、X-06（`auth_config`→`auth_missing`）の 1 件しか見ていない。
