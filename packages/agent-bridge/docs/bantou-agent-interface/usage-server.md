# BantouAgent 外部 I/F 棚卸し（#103 作業 1・2・4）: Server・Worker・agent-bridge・protocol・CLI

- 基の SHA: `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`（develop。branch `docs/103-inv-server`）
- 範囲: `packages/server`、Worker の起動と実行（`packages/server/server/utils/bantou/worker.ts` ほか）、`packages/agent-bridge`（`src/plugins/{claude,codex,jai}`・`src/runtime`・`src/kuroco`・`src/contract`）、`packages/protocol` のうちエージェント実行に関わる message、Bantou の CLI（`packages/server/bin/*.mjs`）。
- 範囲外（Center・Desktop・Web・共有 UI・center-client）は読んでいない。grep で見つけた所だけ末尾「他の範囲」に file:line で並べた。
- 調べ方: repo 全体を `child_process|Bun.spawn|spawn(|execFile|.stdin|.stdout|.pid|.kill(|process.kill|各社 SDK の import` で grep → 範囲内の hit を全て読み、呼出元をたどった。`@anthropic-ai`・`@openai`・`claude-agent-sdk`・`codex-sdk` の import は 0 件。JAI の SDK は動的に load する（`plugins/jai/sdk.ts`）。
- 前提（#103 で決まっている事）: BantouAgent は仮の名前。Kuroco だけを知り、エージェント名の分岐を持たない。会話の途中でモデル・許可の方式を変える口は作らず、Bantou がセッションごとに設定を持ち、次の query（start）を作る時にその時点の設定を渡す。
- 全体像: Server の worker は agent-bridge の `registry.create(plugin).start(RunRequest, signal)` が返す `AgentHandle`（`events`・`send`・`interrupt`・`setModel`・`setPermissionMode`・`close`）を使う。plugin（claude・codex・jai）が各 CLI を spawn する。Server 自身が agent の CLI を spawn するのは `nodeCli.launch`（agents.ts:36）の 1 箇所で、これは plugin に渡す `deps.cli`。対話用の plugin 入口（`startInteractive`）は Center が使う（Center 側の呼出は他の範囲）。

## 1. 利用箇所の表（範囲内）

凡例: 「固有依存」の列は エージェント名の分岐／CLI の生の出力形式／PID／CLI 固有の引数／各社 SDK。test は代表の file。

| ID | file:line | 呼出元 | 目的 | 入力 | 結果 | 副作用 | 失敗の時 | タイミング | 既存の test | エージェント固有の依存 |
|---|---|---|---|---|---|---|---|---|---|---|
| S-01 | server/utils/bantou/worker.ts:225 `agents.registry.create(plug, agents.deps)` → `inst.start(RunRequest, agentAbort.signal)` :226 | `createWorkerJob.start`→`runPlugin`（worker.ts:185。launch・reply の起こし直しの job） | worker に 1 回分の仕事（prompt）をさせ、構造化結果を得る | RunRequest: mode=worker、cwd、profileRef="default"、modelValue、env、instructions=WORKER_GUIDE、mcpServers、outputSchema=WORKER_SCHEMA_JSON、permissionPolicy、resumeRef／newSessionId、providerOptions、timeoutMs、hooks、input.text | AgentHandle | 子 process 起動（plugin 内） | start が投げる→catch で `outcome:error, code:crashed`（worker.ts:266） | queue の枠が空いた時 | server/test/server/utils（worker 系）、agent-bridge/test/plugins/*/plugin.test.ts | `plug`（"claude" か否か）で分岐: newSessionId は claude のみ（:242）、providerOptions.claude（:243）、許可の道具名の書式 `toServerLevelTools`（:240、codex は server 単位） |
| S-02 | worker.ts:263 `for await (ev of handle.events)` | runPlugin | 実行の終わりと結果（run_end）を待つ。逐次の event は読み捨て、進捗の印（tracker.touch）にだけ使う | handle.events | `run_end.result`（RunResult） | `tracker.touch()`（ws の生存の書込） | 終端が無ければ crashed「終端が無かった」（:273） | 実行中ずっと | 同上 | event 語彙は共通。固有依存なし |
| S-03 | worker.ts:260 `onRawLine` → `rawLog`（:205） | RunHooks | provider の生の 1 行を log file（jsonl）に残す（調査用） | 生の行（CLI 出力形式そのまま） | `<dir>/<workerId>.jsonl` に追記（溜まりの上限・捨てた行数の記録） | file 書込・`tracker.touch` | 溜まり超過は捨てる（結果に影響しない） | 行ごと | server/test/server/utils（log 系） | **CLI の生の出力形式**（行をそのまま保存。claude は先頭に Server が `# <時刻> mode=…` を書く :222） |
| S-04 | worker.ts:252 `onSpawn`／agent-bridge `runtime/contract.ts` RunHooks | plugin→host | 子の pid を記録し、停止・孤児回収に使う | `{pid,pgid}` | `child` 差替（claude 以外）・`running.setPid` | state の running 記録（pid） | — | 子の起動直後（対話の起こし直しでは複数回） | server/test/server/utils（running）、agent-bridge/test/runtime/guard | **PID**。`isClaude` で kill を plugin に任せるか Server が持つか分岐（:249） |
| S-05 | worker.ts:129 `abort()`、:155 queue.ts `j.abort()`、:176 | daemon の stop message（daemon.ts:204、:501 `queue.stop`）・server 停止（daemon.ts:754 付近） | cap 単位・server 停止で worker を止める | parentId | `agentAbort.abort()`＋`killGroup(SIGTERM)`→STOP_GRACE_MS 後 SIGKILL（claude.ts:36→`runtime/process/kill.ts`） | 結果は cap に送らない（:369）。claude は `groupGone` で group の消滅を待つ（:271） | kill 失敗は log | stop・shutdown 時 | server/test/server/utils（queue・worker の stop） | **PID・process group・signal**。`isClaude` で二重送信を避ける分岐（:249・:271） |
| S-06 | worker.ts:268 `handle.close()` | runPlugin の finally | 実行の後始末（子と孫を止める） | — | 終端後は何も出ない | 子・孫の停止 | `.catch` で無視 | run_end の後・例外の後 | agent-bridge/test/plugins/close-contract.test.ts、close-decided.test.ts | なし（plugin の責任） |
| S-07 | worker.ts:366〜367 `interpretAgentResult`／`interpretClaudeResult`（result.ts:69・:77） | runPlugin の戻り→`send` | worker の最終出力（structuredOutput）を cap への message（質問・承認の依頼）か report（完了・失敗）にする | RunResult | CapMessage／CapReport（status は ask・request_approve・success・failed） | outbox へ enqueue（worker.ts:402）→cap へ送る | cancelled→「worker が止められた」、error→`AGENT_ERROR_TEXT[code]`、structuredOutput 無→failed | 実行の終了後 | server/test/server/utils（result） | `pluginId` 無（Claude 旧 launch）と有で文が別（:366）。claude は error 文「outputSchema was given but no structuredOutput」を文字列で見る（result.ts:72）＝**CLI／plugin 固有の文言** |
| S-08 | worker.ts:361〜363 McpServerDef の組立、:351 `mcpConfig` | start 前 | worker から Bantou の MCP（bash・prepare_workspace）・追加 MCP・openspec に繋がせる | mcp url、WORKER_ID_HEADER、`buildExtraMcp`、openspecUrl | `McpServerDef[]`（stdio・http） | — | mcp 未起動は throw（:339） | 起動の前 | server/test/server/utils（extra-mcp） | 変換は plugin（claude=JSON、codex=TOML `plugins/codex/mcp.ts`）。呼び手は共通形。許可の道具名 `mcp__<server>__…` の規則は Claude 流（:24〜37） |
| S-09 | worker.ts:230〜240 `permissionPolicy`、:24・:26 SERVER_ALLOWED_TOOLS／DISALLOWED | start の入力 | worker に許す・禁じる道具、許可の mode、sandbox を渡す | `config.session.{permissionMode,allowedTools,disallowedTools,capBashSandbox}` | PermissionPolicy | — | codex は server 単位以外を断る（agent-bridge `codex/run.ts` `workerApproves`） | start の時 | server/test に `workerApproves` を直接 import する test あり（codex 許可の突合）／agent-bridge/test/plugins/codex/run.test.ts | `isClaude` で道具名の書式を変える（:240）＝**エージェント名での分岐** |
| S-10 | agents.ts:57 `makeAgentDeps.approval` | plugin が許可の問いを出した時 | worker では許可の問いに答えない（全て deny） | ApprovalRequest | `{decision:"deny", reason}` | なし | — | 問いの度 | agent-bridge/test/runtime（approval）、server/test/helpers/ctl-daemon.ts | なし |
| S-11 | agents.ts:56 `credentials.resolve: async () => null` | plugin の認証参照 | 認証の参照を Server は持たない（CLI 側の認証に任せる） | profileRef="default" | 常に null | なし | auth_missing は probe／run の error code で出る | start・probe の時 | 同上 | **認証は CLI の持ち物に依存**（profileRef は形だけ） |
| S-12 | agents.ts:34〜46 `nodeCli.launch`（`spawn(cmd,args,{detached:true,stdio:[pipe,pipe,ignore]})`） | plugin（`deps.cli`）。Server の plugin 起動の唯一の spawn | plugin に「CLI を起こして stdin 書込・stdout 読取・kill・終了待ち」を貸す | cmd、args、cwd、env | CliProcess（stdout・write・kill=group SIGKILL・exited） | 子 process（process group を持つ） | error は exited=-1 | plugin の start の中 | server/test（偽 CLI: fixtures/fake-claude.sh、test/helpers/fake-claude.ts） | **spawn・stdin/stdout・PID・SIGKILL**。cmd・args は plugin が決める（CLI 固有の引数） |
| S-13 | agents.ts:98〜135 `createAgentHost.start/probe`（`inst.probe({platform, env})` :44） | daemon 起動（daemon.ts）と 5 分間隔（PROBE_INTERVAL_MS） | 各 plugin が今この host で使えるか（実行 file・認証・版）を確かめ、使える物だけ cap に知らせる | platform、env | ProbeResult（available／code・reason）のキャッシュ | 子を起こす（`--version` 等。plugin 内）。失敗は `crashed` として保持 | probe 失敗でも server は止めない（:47〜49） | 起動時（15 秒上限）・5 分ごと | server/test/server/utils（agents）、agent-bridge/test/plugins/*/plugin.test.ts | claude は `findExecutable`（config.session.claude）を渡す（agents.ts:16）＝**実行 file の場所**。probe の理由 code は共通（REASON_TEXT） |
| S-14 | agents.ts:175〜200 `workerCapabilities()`／`check()`（:97〜） | server-info の応答／launch・reply の受付（worker.ts:311） | 使える plugin・model の一覧を protocol で知らせ、launch の plugin・model を起動前に検査 | pluginId、modelId | WorkerCapabilities／LaunchCheck（modelValue を解決） | なし | 不許可・catalog 無・model 不明は `failed`（unavailable-plugin）を 1 回 | server-info 毎・launch 毎 | server/test/server/utils、protocol/test/catalog-sync.test.mjs | `registry.manifest(id).catalog`（モデル一覧）。名前の分岐なし |
| S-15 | worker.ts:305〜319 `modelValue`／`chk.modelValue` | start の入力 | cap が選んだ model（catalogの値）を run に渡す | input.model・agentSelection.modelId | RunRequest.modelValue | — | check 失敗で起こさない | start 前（run ごとに 1 回。run 中の変更はしない） | 同上 | 値の意味は plugin |
| S-16 | worker.ts:242 `resumeRef`／`newSessionId`、:376 `state.provider_session_id` | resume の起こし直し（`resumeInput` worker.ts:442） | 前の会話の続きで再実行する／新しい会話 id を指定する | providerSessionId（無ければ sessionId） | RunResult.providerSessionId を state に保存 | state.json 更新（worker.ts:374） | session 無は error code `session_missing` | reply 時 | server/test/server/utils（worker・state） | claude は新規の id を指定可、他は provider が決めた id を保存する分岐（:242・:365） |
| S-17 | worker.ts:244 `timeoutMs` | start の入力 | worker 1 回の時間切れ（既定 config.session.timeoutMs） | ms | `RunResult.timedOut`／error `timed_out` | plugin が子を止める | failed で報告（result.ts） | run 全体 | agent-bridge/test/plugins/*/run.test.ts | codex の既定 60 分（`codex/run.ts:25`）、jai は run.ts:73。plugin ごとに既定が違う |
| S-18 | worker.ts:236〜239 `outputSchema`、:237 `instructions=WORKER_GUIDE` | start の入力 | worker に最終出力を JSON schema で返させる／追加指示を足す | schema・文 | `RunResult.structuredOutput` | — | schema 外は output_invalid | start 時 | server/test/server/utils（result）、agent-bridge worker 系 | claude=`--json-schema`（claude/worker.ts:127）、codex=turn/start の outputSchema、jai=文で頼む（jai/run.ts:7）＝**各 CLI／SDK の実現方式**（plugin 内に隠れる） |
| S-19 | agents.ts:36 の env／worker.ts:233 `env`（`stripNpxEnv`・`config.session.env`・WORKER_MARK_ENV） | start の入力 | worker の環境変数を Server が決める | env | 子の env | — | — | start 時 | server/test/server/utils（child-env） | なし（呼び手が決めた物をそのまま渡す。plugin は足し引きしない） |
| S-20 | running.ts:384 `setPid`、daemon.ts:561〜600、running.ts:272〜 `killWorkerGroup` | daemon 起動時の「前の実行の worker の残り」の回収 | server が落ちた後に残った worker の process（と孫）を安全に止める | state の pid・pid_started | 止めた／残っている／確かめられない を cap に報告 | `kill` signal（group） | 確かめられなければ止めない（誤殺を避ける） | daemon の起動時 | server/test/server/utils（running・daemon）、fixtures/crash-job.ts | **PID・process group・起動時刻**（process の仕組みが Server に出ている。BantouAgent 側が隠せるかは未決） |
| S-21 | server/utils/bantou/claude.ts:40 `export { runClaude }`、:2 `killGroup` | worker.ts:5・test | 旧 runner の再 export と killGroup の窓口 | — | — | — | — | — | agent-bridge/test/plugins/claude/run.test.ts | 旧 `runClaude`（`plugins/claude/run.ts:54` が `claude -p` を spawn）。Server 本体の経路では S-01 に置換済み。test の差替用に残存 |
| S-22 | server/utils/bantou/catalog-prepare.ts:3・:153・:201 `createKurocoPrepareHost`／`preparePlugin` | catalog-sync（centers からの catalog 更新）・日次の先取り | catalog の enabled の plugin の配布物を Kuroco で用意する（実行ではなく準備） | source.url、version、target、expectedDigest | PreparedResult（info・ref） | store dir に版別に置く | `prepareFailureReason` で理由を state に（`failed`） | 起動・catalog 適用・日次 | agent-bridge/test/kuroco、server/test/server/utils | Kuroco の窓口のみ。エージェント名の分岐なし |
| S-23 | agent-bridge/src/kuroco/host.ts:63〜（`buildKurocoOptions`）／prepare.ts | S-22 | Kuroco に渡す host の方針（配布元の許可・資格の解決窓口・上限） | policy | KurocoOptions | — | 不正な limits・origin は throw | Server 起動時 | agent-bridge/test/kuroco | なし。**実行側（createAgent・start）はまだ無い**（prepare.ts:35 のコメント） |
| S-24 | agent-bridge/src/runtime/registry.ts:15 `createRegistry`、runtime/guard.ts:198 `guardHandle`・:424 `guardInstance` | Server（`createBuiltinRegistry`）・Center | plugin の共通の包み: run_end を 1 回、close 後は出さない、send の返事の順、deadlines | plugin | AgentHandle | — | 規約違反は AgentRuntimeError | start ごと | agent-bridge/test/runtime/*（guard・contract） | なし。ここが現状の「共通 I/F」の実体 |
| S-25 | agent-bridge/src/plugins/claude/worker.ts:106 `buildClaudeArgs`、plugins/claude/run.ts:54 `spawn(claude, args, {detached})` | claude plugin の worker 実行（plugin.ts:164〜177 の handle） | `claude -p --output-format stream-json …` で 1 run。最後の result 行（structured_output・usage）を結果にする | RunRequest | RunResult（stdout の stream-json の最終行を読む） | 子（detached）。SIGTERM→猶予→SIGKILL（CLOSE_GRACE_MS 5000） | exit・signal・session 無（"No conversation found…" 文字列照合 worker.ts:85）・auth を error code に写す | S-01 の中 | agent-bridge/test/plugins/claude/{run,worker,worker-argv,worker-parity,plugin}.test.ts、golden/argv.json | **全部**: spawn・stdout の stream-json・CLI 引数（--session-id/--resume/--json-schema/--mcp-config/--settings/--permission-mode）・エラー文言の照合。能力: interrupt のみ（setModel・setPermissionMode・steer・images・resume は false。plugin.ts:164） |
| S-26 | agent-bridge/src/plugins/codex/run.ts:106 `startCodexWorker`、app-server-driver.ts:113 `spawn(codex, ["app-server", …])` | codex plugin の worker 実行（plugin.ts:79 以外の分岐） | `codex app-server`（JSON-RPC）で initialize→thread/start|resume→turn/start→終端 | RunRequest | RunResult（threadId を providerSessionId、usage を contextTokens） | 子と孫の kill（run.ts:144 `process.kill(-pid,"SIGKILL")`）、`-c` で MCP・許可を渡す（run.ts:87） | spawn 失敗→`executable_missing`（:173・:321）、時間切れ | S-01 の中 | agent-bridge/test/plugins/codex/{run,run-review,app-server-driver,contract}.test.ts | **JSON-RPC の method 名**（thread/start 等）・approvalPolicy／sandbox の対応表（launch.ts:18）・`-c` 引数。能力: interrupt・resume（:357） |
| S-27 | agent-bridge/src/plugins/jai/run.ts:11 `startWorkerRun`、sdk-driver.ts:86 `spawn(command,args,{detached})`（実行子は session-child.ts が SDK を load し stdin/stdout で JSON 行） | jai plugin の worker 実行 | JAI の SDK（動的に load）で query。許可の問いは断る | RunRequest | RunResult（outputSchema は文で依頼） | 実行子と孫の停止（descendants.ts: `ps` で子孫を列挙して kill） | 時間切れ run.ts:73、start 失敗 `start-failure.ts` | S-01 の中 | agent-bridge/test/plugins/jai/{sdk-driver,descendants,plugin,start-failure,session-interrupt}.test.ts | **SDK**（sdk.ts で load）・stdin/stdout の JSON 行・`ps` の出力形式（descendants.ts:21）。能力: interrupt・resume |
| S-28 | agent-bridge/src/plugins/claude/plugin.ts:204 `startInteractive`／claude/interactive.ts:73、stream-driver.ts:75 `spawn(claude --input-format stream-json …)` | **Center**（対話の会話。範囲外が呼ぶ）。plugin の実装は範囲内 | 対話の会話の起動・発言・中断・モデルと許可の mode の変更・許可の問い | RunRequest（mode=interactive、input 空）、send(RunInput) | AgentHandle。capabilities: interrupt・setModel "now"・setPermissionMode "now"・steer・images・contextUsage・resume（interactive.ts:55） | 子の起動・起こし直し（provider_session の変更を event で知らせる） | spawn 失敗は `spawnFailure`（interactive.ts:334） | Center の会話開始・発言・画面操作 | agent-bridge/test/plugins/claude/{interactive,interactive-contract,interactive-supervisor,control-channel,stream-driver}.test.ts | **全部**（stream-json の入出力・control request・`--permission-prompt-tool`・transcript の jsonl 読み） |
| S-29 | agent-bridge/src/plugins/codex/interactive.ts:73、session.ts:141、app-server-driver.ts:113 | Center（同上） | codex の対話。thread・turn・承認・rollout（履歴 file）追従 | 同上 | AgentHandle（setModel は next_turn 相当。session-model-table.test.ts） | 子（app-server）、rollout file の読み | spawn 失敗 `reason: "spawn"`（session.ts:325） | 同上 | agent-bridge/test/plugins/codex/{interactive,send-*,turn-*,rollout-file}.test.ts、session-model-table.test.ts | **JSON-RPC・rollout file の形式・thread 識別子** |
| S-30 | agent-bridge/src/plugins/jai/interactive.ts:21、session.ts:~319 `startJaiSdkChild` | Center（同上） | JAI の対話。実行子に query を送り続ける。setModel あり・setPermissionMode は `unsupported`（interactive.ts:157・:160） | 同上 | AgentHandle | 実行子・孫 | spawn→`start: spawn`（session.ts:318） | 同上 | agent-bridge/test/plugins/jai/{interactive-port,session-*,sdk-driver}.test.ts | **SDK**・stdin/stdout の JSON 行 |
| S-31 | agent-bridge/src/runtime/process/{kill.ts,reap.ts,child-stdin.ts}、runtime/executable/index.ts:36（`--version` の `execFile`）、plugins/codex/path.ts:24 | plugin・Center・Server の共通の部品 | 子の process group の停止、孤児の回収（`ps` の列挙）、stdin の書込、実行 file の版の確認 | pid・signal・path | — | signal・`ps` の実行 | 孤児の回収は確かめられなければ殺さない | 停止時・起動時 | agent-bridge/test/runtime/process | **PID・signal・`ps` の出力形式**（reap.ts:29） |
| S-32 | protocol/src/envelope.ts:58〜114 launch の `agentSelection`（version 1・2）・`workerArgs`、:145 `WorkerCapabilities`、server.ts | cap・Center→Server の launch／reply、server-info | 何の plugin・model で worker を起こすかの指定と、使える物の通知。CLI の引数・env・実行 path・資格・permission は載せない（:110） | pluginId・modelId（v2 は plugin の版・catalog revision・requestId） | `launch` の受理／拒否の reply（2.6.0 の拒否理由） | — | 無効な selection は旧 launch と読まず拒否（classifyLaunch） | launch・reply・server-info | protocol/test/{compat,catalog-sync}.test.mjs、fixtures/catalog-sync | `workerArgs`（claude の `--session-id`/`--resume` と `--` の前後の引数の素通し。envelope.ts:75〜78）＝**CLI 固有の引数が protocol に出ている**（旧 launch 互換の為） |
| S-33 | protocol/src/envelope.ts:283 `order:"stop"`、daemon.ts:204 | cap／Center→Server | cap 配下の worker をまとめて止める | parent-id | 止めた数の reply | S-05 | — | stop 受信時 | server/test/server/utils（daemon） | なし |
| S-34 | server/bin/supervisor.mjs:162・:283・:434、bin/launcher.mjs:75 | `bantou` CLI | **Server 自身**（と更新版 `npx … bantou --handoff-protocol`）を子として起動・引き継ぐ。**エージェントの CLI は起こさない** | node 実行 file・config | Server の子 process | detached の子、更新の handoff | — | CLI 起動・更新 | server/test（fixtures/fake-supervise.mjs、supervisor-0.3.0.mjs、host-lock-cli.mjs） | エージェント固有の依存なし（grep: bin 内に claude/codex/jai の語なし） |

## 2. 作業 4 の項目ごとの利用箇所（この範囲）

| 項目 | 利用箇所の ID | 備考・根拠 |
|---|---|---|
| 起動 | S-01・S-12・S-13・S-25〜S-30・S-24 | worker は `start(RunRequest, signal)` を 1 回。対話は S-28〜S-30（呼び手は Center） |
| 送信（最初の発言） | S-01（`input.text`）・S-28〜S-30 | worker は start の `input.text` のみ。`send` は worker では `unsupported_mode`（claude/plugin.ts:173、codex/run.ts:369） |
| 追加送信 | S-28〜S-30（`send`／steer） | Server の worker は未使用。根拠: worker.ts に `handle.send(` 無し。reply は「起こし直し」（S-16）で、同じ子への追加送信ではない |
| 添付 | S-28（claude interactive.ts:469 `claudeContentOf`・images:true） | Server の worker は未使用（`RunInput.attachments` を渡す箇所が worker.ts に無い） |
| 逐次出力 | S-02・S-03・S-28〜S-30 | Server は event を中身まで使わない（進捗の印と生 log のみ） |
| メッセージ確定（assistant_block 等） | S-28〜S-30 | Server の worker は未使用: worker.ts:263〜265 は `run_end` 以外の event を読み捨てる |
| Tool Call と結果・複数結果の参照 | S-28〜S-30（`tool_call`・`tool_result`、`toolUseId`・`parentToolUseId`） | Server の worker は未使用（同上）。語彙は `runtime/events.ts:13〜14` |
| 承認 yes/no | S-10（全 deny）・S-28〜S-30 | Server は常に deny。対話は Center の ask-broker（範囲外） |
| 選択型／自由記述の質問と回答 | S-10（deny のみ）・S-28〜S-30（`kind:"question"`・`answer` 決定、contract.ts） | Server の worker は「質問」を受けず、worker 自身の質問は **cap への message（status=ask）** として S-07 が扱う（別の仕組み） |
| 状態・進捗・使用量 | S-02（tracker.touch）・S-28〜S-30（status・context event）、S-25〜S-27（`RunResult.usage`） | Server は `usage` を使わない（worker.ts に `usage` の参照無し） |
| ターン終了と実行終了 | S-02（`run_end`）・S-28〜S-30（`turn_end`） | worker は 1 run＝1 turn。終端は `run_end` のみ使用 |
| 中断・停止 | S-05・S-06・S-33・S-20 | 中断（interrupt）は Server 未使用。停止は abort＋close＋kill（PID 依存あり） |
| 再開・リセッション | S-16・S-28〜S-30（`provider_session`・`divider`） | worker の reply は resumeRef で新しい run（S-16） |
| モデルの変更 | S-15（start 時のみ）・S-28〜S-30（`setModel`） | Server は run 中の変更を使わない（`setModel` の呼出が範囲内に無い） |
| 許可の変更 | S-09（start 時のみ）・S-28・S-30（`setPermissionMode`。jai は unsupported） | 同上 |
| 追加指示の変更 | S-18（`instructions` は start 時のみ） | run 中の変更は範囲内に無い |
| Worker での実行・構造化結果 | S-01・S-07・S-18・S-25〜S-27 | `outputSchema`→`structuredOutput` |
| MCP 設定 | S-08・S-25〜S-26 | 呼び手は `McpServerDef[]`。claude=JSON、codex=`-c` |
| 認証参照 | S-11・S-13（probe の auth_missing） | Server は `profileRef:"default"`・`resolve→null`。実際の認証は CLI の持ち物 |
| タイムアウト | S-17・S-13（probe 15 秒上限）・S-24（send の返事 60 秒 `DEFAULT_SEND_TIMEOUT_MS`、close 猶予） | |
| 履歴取得 | この範囲では未使用（Server・worker は履歴を読まない）。plugin 側の実装はあり（claude/transcript.ts、codex/rollout-file.ts）で Center が使う（範囲外） | 根拠: server/ 配下に transcript・rollout の import が無い（grep） |
| カタログ・モデル一覧 | S-13・S-14・S-22・S-23 | 見つけた物（ほか）。plugin の manifest／catalog を protocol で配る |
| 子の process の後始末（孤児・PID） | S-04・S-05・S-20・S-31 | 見つけた物（ほか）。BantouAgent が隠すか、Bantou が持つかは未決 |
| 実行 file の探索・版の確認 | S-13・S-31 | 見つけた物（ほか）。`resolveExecutable`（contract.ts） |
| 生 log の保存 | S-03 | 見つけた物（ほか） |

使用 / 未使用の内訳（#103 作業 4 の指定 21 項目。上表では 21 項目＋見つけた 4 項目）: Server・worker が使う = 16（起動、最初の発言、逐次出力〔読み捨て〕、承認〔常に deny〕、質問〔deny〕、状態・進捗、ターン/実行終了、中断・停止〔停止のみ。interrupt は未使用〕、再開、モデル・許可・追加指示〔start 時のみ〕、Worker・構造化結果、MCP、認証参照、タイムアウト）。この範囲で未使用 = 5（追加送信、添付、メッセージ確定、Tool Call と結果、履歴取得）。使用量は Server が RunResult.usage を読まないので未使用寄り。数え方は目安。行番号（特に agents.ts・worker.ts の一部）は入口の近似で、全行を再検証していない。

## 3. 範囲内で気付いた点

- Server が agent 名で分岐している所は `isClaude`（worker.ts:186・249・271・240・243・242・365）と `plug ?? "claude"`（:355）。BantouAgent に寄せるなら、これらは「plugin が持つ能力・設定」へ移す対象。
- `workerArgs`（protocol envelope.ts:75）は claude の CLI 引数そのもの（旧 launch 互換）。agentSelection（2.5.0 以降）側は CLI 固有の物を載せない設計。
- Server の worker は handle の `events` を `run_end` 以外使わない。BantouAgent を worker 用に絞るなら「start → 結果」＋「中止」で足りる可能性が高い（対話の Center は別）。
- 孤児の回収（S-20・S-31）は PID・`ps`・process group に依存し、「実行基盤の内部」か「Bantou の責務」かの切り分けが必要。
- 旧 `runClaude` の再 export（S-21）が残っている。

## 4. 未調査

- test の中身（表の「既存の test」は file 名の対応。各 test が何を保証するかは未確認。`server/test/server/utils` の file 単位の対応は代表のみ）。
- agent-bridge の plugin 内部の詳細（normalize・context-usage・auth-url・transcript・hook-events・reference-plugins・control-channel の呼出元）。対話は S-28〜S-30 に束ねた。行番号は呼出の入口のみ。
- server の `web`（Nuxt）側 API（`packages/server/server/api` 等）からの agent 実行への経路（grep の hit は無かったが、routes を全件は読んでいない）。
- `packages/memory`・`packages/legacy-wrapper-stub`・`scripts/`・`reports/` は読んでいない。
- jai の SDK 側（動的 load の先）と、各 CLI の実際の出力形式の網羅。
- 表の 23 行の使用／未使用の数え方の再点検。

## 5. 他の範囲（grep で見つけた物。file:line のみ、読んでいない）

- packages/center/src/agent-login.ts:388・:592・:715（login・logout の spawn）
- packages/center/src/agent-credential.ts:136
- packages/center/src/coordinator-mcp.ts:326
- packages/center/src/named-agents.ts:338（`--version`）
- packages/center/src/stand-in.ts:192・:807
- packages/center/src/service-supervisor.ts:68
- packages/center/src/path-env.ts:29
- packages/center/src/temp/temp-ps.ts:11
- packages/center/src/temp/temp-refs.ts:76
- packages/center/src/agents/registry.ts:10・:12・:45（`createBuiltinRegistry` の共有）
- packages/center/src/agent-catalogs.ts:3〜9
- packages/center/src/agents/claude/conversation.ts:8〜11（`startInteractive`）
- packages/center/src/agents/claude/reap.ts:12（`runtime/process`）
- packages/center/src/conversation/agent-conversation.ts:21
- packages/center/src/conversation/ask-broker.ts:15
- packages/center/src/conversation/conversation-supervisor.ts:5
- packages/center/src/conversation/agent-events.ts:22
- packages/center/src/context-usage.ts:4
- packages/center/src/session-model.ts:2・:3、agent-model-input.ts:3、agents-migrate.ts:4
- packages/center/src/agents/{claude,codex,jai}/ 配下の再 export 群（transcript.ts:1・rollout.ts:2・rollout-file.ts:2・resume.ts:2・sdk.ts:2 ほか）
- packages/center/src/{sessions,resession,core,daemon,remote-control,agent-home-switch,wrapper,cli,mcp-cli}.ts（1 回目の grep に hit。未確認）
- packages/desktop/scripts/build-sidecar.ts:42・:65・:83・:92、packages/desktop/e2e/{named-agents.spec,global-setup}.ts（build・e2e の spawn。agent 実行ではない可能性）
- packages/web/scripts/pack-check.ts:33〜89（pack の確認。agent 実行ではない）
- Web・共有 UI（packages/ui）・center-client・center-app: spawn 系の hit は無し
