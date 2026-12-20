# agent-plugins 移行の下調べ（地図）

親 Issue #2、子 #3〜#14。元 = origin/develop 3e58eeed。code は変えていない。行数・file は 2026-12 時点の実測。「推測」は読んで確かめていない所。
前提の事実: 今の repo に `packages/agent-runtime`・`packages/agent-plugins` は無い。Claude/Codex の対話の駆動は `agents/` の外の `packages/center/src/conversation/` にある（#5・#6 の範囲に入れる要否は下の「割り方」）。

## 1. Claude（#5）

### 1.1 Center 側 `packages/center/src/agents/claude/`

| file | 行 | 役割 | 方針 | 依存（center 内） / deps にする物 |
|---|---|---|---|---|
| adapter.ts | 122 | InteractiveAdapter（TUI 版の起動・停止） | 移す | log, mcp-session, startup-prompt, ./launch, ./path, ./reap, ./reference-plugins。log・mcp-session・startup-prompt を deps に |
| launch.ts | 279 | TUI/wrapper/RC/stream の引数組み立て（`buildClaudeStreamArgs` :219, `claudeStreamOptsFromArgs` :257） | **割る**: stream 引数（:130-:260）は移す、wrapper/RC（:18-:130, :164, :199）は center に残す案 | config, mcp-server-def, mcp-session, session-name, status-line, wrapper。ProjectConfig・wrapper は center の物なので deps／型に |
| mcp.ts | 84 | MCP 定義→claude の entry / allow・deny rule | 移す（server の `--mcp-config` 組み立てと共通化の候補） | mcp-server-def, session-name, wrapper |
| path.ts | 122 | 実行 file の解決（login shell 探索を含む） | 移す。codex/path.ts が import（共用） | log |
| reap.ts | 165 | 孤児 process の検出・掃除、`isPidAlive`/`listProcesses`（codex adapter と conversation/process-guard が import） | 移す（共有 util 化。process 層の共通部品） | log, session-name |
| parent-env.ts | 51 | 親 claude の印の env を外す（`withoutClaudeParentMarkers`） | 移す | なし |
| context-usage.ts | 301 | 使用量の読み（transcript から） | 移す | context-usage, log, types |
| transcript.ts | 178 | 記録の照合（起動の確認） | 移す | context-usage |
| hook-config / hook-events | 23 / 100 | hook→正規化 event | 移す（Center 専用。worker は使わない） | types |
| settings.ts / output-style.ts / reference-plugins.ts | 32 / 42 / 225 | `--settings` 組み立て・style・参照 plugin の置き場 | settings は status-line に依るので center 残し寄り（推測）。reference-plugins は移す | status-line, log |
| login.ts / auth-url.ts / named.ts | 129 / 59 / 49 | login 流れ（pty）・URL 検出・記述表 | login は core/login/remote-control に依る → **center に残す**。auth-url と named は deps 化して移すか center 残し（#8 で決める） | core, login, remote-control |
| conversation.ts | 34 | registry→supervisor 結合 | center に残す（#8） | conversation-supervisor |
| launch-types / wording | 3 / 10 | 型・語 | 移す | |

隣接（agents/ の外）: `conversation/claude-stream-driver.ts`（207。stream-json 子の起動・停止、`buildClaudeStreamArgs` と `withoutClaudeParentMarkers` を import）、`conversation/normalize.ts`（573、claude の event→正規化。codex も同居）。`temp/temp-chats.ts` が `claudeStreamOptsFromArgs` を使う。registry.ts :170 以降の再 export が agents/ 外の入り口。

### 1.2 Server 側 `packages/server/server/utils/bantou/`

| file | 行 | 役割 | 方針 |
|---|---|---|---|
| claude.ts | 390 | `-p` の 1 run: 引数（`buildClaudeArgs` :102）、worker 用 settings（:94）、result 解析（:136,:165）、`killGroup`（:220）、`runClaude`（:234） | 移す（`runClaude` 本体）。worker.ts が `killGroup`・`RunMode` を import している |
| runner.ts | 16 | `AgentRunner` 差し替え口（`cliRunner`、未実装 `claudepRunner`） | 契約の `AgentRunner` に置き換え。`claudepRunner` は削除 |
| child-env.ts | 62 | npx の env を外す `stripNpxEnv`（worker.ts:221） | 共有に移す or server 残しで deps 注入（worker の env は server が作って渡す形が安全） |
| model.ts | 81 | model の検証 `assertModel`（MODEL_PATTERN）と記録 | #4 で扱う。server 残し |
| extra-mcp.ts / mcp.ts | 33 / 123 | extraMcp と worker 用 MCP 定義 | server 残し。MCP→claude 形への変換は plugin 側（deps で定義を渡す） |

### 1.3 Center（stream-json）と Server（-p）の重なり・違い

| 項目 | Center 対話 | Server worker | 備考 |
|---|---|---|---|
| 引数 | `buildClaudeStreamArgs`（launch.ts:219） | `buildClaudeArgs`（claude.ts:102）: `-p --output-format stream-json --verbose --permission-mode … --allowedTools … --settings <JSON> --setting-sources project,local --mcp-config --append-system-prompt --json-schema extraArgs workerArgs --model --session-id/--resume id -- prompt` | 重なるのは permission/mcp/model/resume。worker は user 設定を読まず（setting-sources）、remember plugin を切り、sandbox を既定で切る（:84-:100）。**順序が意味を持つ**（後勝ち）ので共通化時に並びを固定 |
| 環境 filter | `withoutClaudeParentMarkers`（parent-env.ts）+ mergeChildEnv | `stripNpxEnv` + config.session.env + `WORKER_MARK_ENV`（worker.ts:221） | **別の filter**。両方を保持。plugin は `env` を受け取って filter しない形にし、呼ぶ側が作る案 |
| 認証 home | agent-homes / terminal login（named-agents の home） | server は process の HOME・config.session.env（server 側に login の概念は無い） | deps: `authHome` / `env` |
| 実行 file | `resolveClaude`（path.ts） | `config.session.claude`（固定文字列、config.ts:56 既定 `claude`） | resolve は center だけ。plugin は path を受け取る |
| MCP | mcp.ts で entry 化 | worker.ts で `--mcp-config` の JSON を組む（buildExtraMcp ほか） | 変換器は共通化可（推測：要比較） |
| 許可 | permissionMode＋ approval を center 経由 | `--permission-mode`＋allowed/disallowed 固定 | |
| resume | `--resume`（center の state） | mode new/resume＋ session-id を state.json から | `sessionMissing` 文言検出（claude.ts:80）は worker だけ |
| 終了 | stdin 閉じ→猶予→SIGTERM→猶予→SIGKILL（claude-stream-driver） | timeout で `killGroup(SIGKILL)`、exit 後 `closeGraceMs`=5s で pipe を destroy（claude.ts:96, :330） | どちらも detached＋process group。`killGroup` 実装が 3 箇所（claude.ts:220, stream-driver:157, codex-driver:255）に重複 |

## 2. Codex（#6）

`packages/center/src/agents/codex/`（合計約 2,200 行）。隣接 `conversation/codex-*`（driver 332・supervisor 448・normalize 296・launch 101・types 113）。

| file | 行 | 役割 | 方針 | 依存 |
|---|---|---|---|---|
| adapter.ts | 120 | TUI 版 adapter | 移す | log, startup-prompt, **claude/reap**, claude の path |
| launch.ts / mcp.ts / toml.ts | 88/152/15 | TUI の起動 plan、MCP→`-c` TOML | 移す（mcp は `SHELL_ENV_EXCLUDE_PATTERNS` を agent-login.ts が使う） | mcp-server-def, startup-prompt |
| path.ts | 73 | 実行 file 解決、`versionAtLeast`（named-agents が使う） | 移す | **claude/path** |
| rollout.ts / rollout-file.ts / resume.ts / past-notice.ts | 376/175/10/88 | 記録 file の読み。`errorClassOf`（sessions.ts, agent-events.ts）、`classifyPastNotice`（remote-control.ts）が外から使われる | 移す。外の import は #8 で切替 | types |
| signals.ts / merge.ts / osc.ts / notice.ts / queue.ts | 390/244/107/163/55 | TUI の出力から知らせ・待ちを読む（OSC・pty） | **TUI 専用**。worker では使わない。移す（Center 用の部品として） | notice-delivery, session-activity |
| named.ts / wording.ts / conversation.ts | 37/12/110 | 記述表・語・supervisor 結合 | named/wording は移す、conversation は center 残し（#8） | |
| conversation/codex-app-server-driver.ts | 332 | `codex app-server` の JSON-RPC 子（initialize→initialized、thread/start・resume・turn/start・steer・interrupt、`request` 30s の timeout、stop は stdin→SIGTERM→SIGKILL の group） | **移す（worker の核）**。`ServerRequestHandler`（承認要求の応答口）がある | |
| conversation/codex-conversation-supervisor.ts | 448 | 1 会話の状態機械（ready/busy…、thread 保持、承認の仲介） | 割る: 1 run（thread→turn→終端）に要る部分を plugin の `run` に、会話の保持は center に | ask-broker, hub 等 |
| conversation/codex-normalize.ts | 296 | notification→正規化 event | 移す | |
| conversation/codex-launch.ts | 101 | `codexPermissionOf`、trust、network_access 読み | 移す（worker でも sandbox/approval 決定に要る） | |

worker 1 run に足りない物（推測を含む）:
- 「1 要求・1 終端」: 今の supervisor は会話を続ける前提。turn 完了／失敗／中断／driver の exit を **ちょうど 1 回の終端**に畳む層が無い（新規）。
- 認証無し・許可不足の構造化 error（今は center の UI が login を促す。worker にその口が無い）。
- 承認の扱い: 今は ask-broker 経由で center の人が答える。worker では「自動許可しない＝decline/cancel を返す」固定の handler が要る（`fallbackReply` が近い。要確認）。
- 結果取り出し: worker は `--json-schema` の structured_output を使う。codex には同等が無いので、最終 assistant 文から CapReport を取る方法の決めが要る（#3 契約の `result` の形）。
- 孤児なし: driver は detached の group kill を持つ。worker 側の running 記録（running.ts の WORKER_MARK_ENV の印）との整合（env に印を渡せること）が要る。
- CODEX_HOME・config の sanitize（`codex-config-sanitize.ts`、center 側）を server が持たない。ローカル認証設定の取り方の決め。

## 3. JAI（#7）

`packages/center/src/agents/jai/`（約 1,900 行）。

| file | 行 | 役割 | 方針 |
|---|---|---|---|
| sdk.ts | 132 | SDK／addon の在処と版の確認（`resolveJai`） | 移す。addon の探し順は下記 |
| sdk-driver.ts | 297 | 実行子を spawn（:66 `detached`、stdin/out の行 JSON）、`JaiChild*` 型を import | 移す |
| session-child.ts | 191 | 実行子の本体。SDK `query()` を持ち、JSON 行で親と話す（op: start/input/interrupt/setModel/permit/close、out: event/permission/cancel/result/error/end） | 移す。**center と server が同じ実行子実装をビルド**する対象 |
| auth-options.ts | 27 | CLI と同じ設定 file から project を補う（キーは読まない） | 移す |
| normalizer.ts | 287 | JaiEvent→正規化 event。think-split を呼ぶ | 移す（`conversation/normalize.js`・`types.js` に依る → 契約の型に） |
| think-split.ts | 72 | text.delta／run.completed の text から think タグを分ける（**#1 の直しの場所**: normalizer.ts:19-27, :62 `createThinkSplitter`、test: jai-think-split / jai-think-normalizer） | 移す。「一度だけ通す」= normalizer の 1 箇所のみで呼ぶ（worker 経路でも同じ normalizer を通す） |
| supervisor.ts | 526 | 会話の状態管理（hub・ask-broker・buffer・control-channel・process-guard に依る） | 割る。実行子との I/O と permission 往復は plugin、hub 等は center に残す |
| adapter / launch / conversation / named / options / wording / event-shape | 64/70/46/21/14/12/40 | 結合・記述表（options は model の自由入力 `MODEL_OPTION` のみ） | named/options/wording は移す。adapter・conversation は #8 |

- 実行子の起動: `cli.ts:55` が `process.argv[2]==="jai-session"` で `runJaiSessionChild`（動的 import）を呼ぶ。つまり **center の binary 自身（bun --compile）を `jai-session` 引数で再起動**する方式。launch.ts/supervisor が command・args を組む（推測: command=自 execPath）。
- addon の探し順（sdk.ts 冒頭）: 設定 path > env `JAI_ADDON_PATH` > 実行 file の隣 `jai-sdk/`・app の `Resources/jai-sdk/`・真横 > SDK package の `native/`。名前は `jai-addon.<platform>-<arch>.node`。単体 binary では `jai-addon.version` で版を読む。addon を親 process に読み込まない（実行子だけ）。
- Server（Node/Nitro）から使う時に要る事: (1) server は bun 単体 binary でなく `npx bantou`（Node）で動く → 「自分自身を `jai-session` で再起動」が使えない。実行子を **独立した entry file**（`node <path>/jai-session.mjs`）にしてビルドする必要。(2) addon の置き場は npm package に同梱 or 認可された配布から取得（SDK は公開依存に書かない方針）。(3) Nitro の bundle が SDK の native require を壊さない（external 指定）こと。(4) darwin/linux 以外は「選択不可＋理由」。(5) 実行子の cwd・env は server が与える。
- package.json の依存は center の `@jai-tools/agent-sdk ^0.1.13` のみ。

## 4. Center の配線（#8）切り替え点

| 場所 | 今の import | 備考 |
|---|---|---|
| agents/registry.ts:2-22 | claude/adapter・wording・named・conversation、codex/adapter・path・named・conversation・wording、jai/adapter・conversation・named・sdk・wording・options | descriptor 表。ここが loader 呼びに替わる主点 |
| registry.ts:170- | 再 export: claude/mcp・hook-config・path・reference-plugins・context-usage・hook-events | 外からの入り口。移行用に一時維持 |
| login.ts:34-35 | claude/login（`createClaudeLoginFlow`・`LOGIN_CODE`） | 残す（center 所有）、plugin に login 口があれば #8 |
| agent-login.ts:13-15 | claude/auth-url, claude/login, codex/mcp | |
| named-agents.ts:9 | codex/path `versionAtLeast` | |
| sessions.ts:6 | codex/rollout `errorClassOf` | |
| remote-control.ts:30 | codex/past-notice | |
| conversation/agent-events.ts:20 | codex/rollout `errorClassOf` | |
| conversation/claude-stream-driver.ts:10-11 | claude/launch, claude/parent-env | |
| conversation/process-guard.ts:20 | claude/reap | |
| temp/temp-chats.ts:14 | claude/launch `claudeStreamOptsFromArgs` | |
| cli.ts:57 | jai/session-child（`jai-session`） | 実行子の入口 |
| agents/codex/adapter.ts, codex/path.ts | claude/reap, claude/path | provider 間の相互依存（共有 util に出す） |
| UI の選択肢 | `AgentDescriptor.options`（model は `MODEL_OPTION` kind text、descriptor.ts:93）、GraphQL `modelExample`（schema-types.ts:121）、ui/types/index.ts:69 | manifest・probe 由来に変更（#8/#13） |

session の作成・復帰・supervisor: sessions.ts（`addOpts` :1156 agent/agentConfig、`agentOf`、setModel :2139）。supervisor の実体は conversation/conversation-supervisor.ts（409）と codex-/jai- の各版。

## 5. Server の配線（#9）

| 場所 | Claude 決め打ち |
|---|---|
| worker.ts（339） | `killGroup`・`RunMode` を `./claude` から import（:5）。`config.session.claude` を `claude:` に渡す（:205）。env は `stripNpxEnv(process.env)+config.session.env+WORKER_MARK_ENV`（:221）。`WORKER_SCHEMA_JSON`（result.ts）を structured output に使う。入力に `model`/`workerArgs`（:69-:71）。ログ文言 "claude 起動" |
| runner.ts | `AgentRunner.run(ClaudeRunOptions)` が claude 型そのもの |
| daemon.ts（694） | launch の受信で `msg.model`・`msg.workerArgs` を worker へ（:158-159）。`deps.runner ?? cliRunner`（:402、:33 import） |
| state.ts（228） | WorkerState に `model?`・`session_id`（:25-:70）。plugin・provider の項目なし。`findBySession`（:205） |
| config.ts | `session.claude`（既定 "claude"）、`session.env`・permissionMode・timeoutMs・capBashSandbox |
| protocol | `packages/protocol/src/envelope.ts:61` `model?`、`:75` workerArgs、`guards.ts:70-77`（isValidModel）、`messenger/protocol.json:15` の model pattern、`PROTOCOL.md`、`versions.json`。現在 `MESSENGER_PROTOCOL.version`=2.4.0（src/server.ts:7） |
| center 側送信 | `center/src/server-link.ts:86-87,543`（launch に model）、`remotes.ts`、`tools.ts:390`（`remote_*` の model）、`worker-args.ts`、`project-settings.ts` |

pluginId/modelId を足す時に変わる file: protocol（envelope.ts・guards.ts・protocol.json・PROTOCOL.md・versions.json・server.ts）、server（daemon.ts の受け取り、worker.ts、state.ts の保存項目、config の許可リスト）、center（server-link.ts、remotes.ts、tools.ts、sessions の保存）、ui（型・GraphQL）。

**protocol の版**: protocol/README.md :21 は「optional 項目の追加でも必ず版を上げる」、:32 は「形を変える変更は minor 以上」。よって `pluginId`/`modelId` の追加は **minor 上げ（2.4.0→2.5.0）**で、protocol.json の version・src/server.ts の `MESSENGER_PROTOCOL.version`・versions.json に hash を足す。`isProtocolCompatible` は minor が違えば非互換（README :31）。→ 旧 server が新 center を受けない移行手順（server の更新が先／互換期間の扱い）の決めが要る。**決めるのは master-cap**。

## 6. モデルの今（#4・#10）

| 場所 | 今 |
|---|---|
| 値の検証 | `MODEL_PATTERN`（protocol。`^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]*$`）。center: config.ts:69,79,81、sessions.ts:2147（＋長さ上限 `MODEL_MAX_LENGTH` :276）。server: model.ts `assertModel` |
| 保存 | session: `sessions.json` の `agentConfig.model`（sessions.ts:76,1115）。center 共通: config の `remoteControl.model`（claude の master-cap の `--model`）、server 毎 `model`・`workerModel`（config.ts:79,81）。server: worker の state.json に `model`、run log dir に model record（model.ts） |
| 自由入力 | あり: sessions.setModel（GraphQL setSessionModel）、UI の model 欄（kind:text, choices:null）、JAI の options、tools.ts:390 の remote の model、launch の model。選択肢は無く `modelExample` の例示のみ |
| 実効値 | session の model > center 共通 model（claude だけ）> null（部品の既定）（sessions.ts:147 W38） |
| ui / desktop / web | `packages/ui`（types/index.ts:44,45,69,281、components の NamedAgentsSection・AddSessionDialog・AddAgentWizard ほか）。desktop・web は ui を extends。Tauri 固有の model 処理は見つからず（推測: 無し。要確認） |
| named-agents | `agents.json`（version 1|2、`{version, agents: NamedAgentRecord[], defaultAgentId?}`）。行 = `{id,name,kind,path?,createdAt,home?,method?,color?}`。**model は持たない**（#10 で defaultModelId を足す）。既定: key が文字列で行在り→その行、null→無し、key 無し→行 0 件なら未決、行在りなら id "claude"、無ければ null（named-agents.ts:97-103）。移行は agents-migrate.ts（v1→v2、起動時 1 回、冪等） |

## 7. test の表

| 対象 | test / fixture | 置き場の案 |
|---|---|---|
| server claude.ts | server/test/server/utils/bantou/claude.test.ts（490）、test/fixtures/fake-claude.sh | → agent-plugins/claude/test（偽 CLI は fixtures へ）。server 側には runner 経由の薄い test を残す |
| server worker/daemon/state | worker.test.ts(745), daemon.test.ts(1679), state.test.ts(232)。runner を差し替えて使う | server に残す（#9）。fake runner を契約の型へ |
| center claude | claude-path, auth-url, context-usage, claude-notice-*, conversation-stream-driver, conversation-real-stream, agent-wording-golden, golden/claude/texts.md, fixtures/fake-claude-{ask,control,stream,supervisor,temp}.mjs, helpers/fake-claude.mjs | 部品単体は plugin へ。supervisor 系（conversation-supervisor 等）は center 残し |
| center codex | agents-codex-{adapter,delivery,launch,notice,osc,rollout,signals}, codex-*（live3b・op-races・paste-hold 等）, conversation-codex-{app-server-driver,launch-args,normalize,supervisor,sessions-x4}, golden/codex/*.md, fixtures/fake-codex-app-server.mjs, fake-codex-conversation.mjs, fixtures/codex/, helpers/fake-codex*.mjs・codex-replay.ts, test/fake-codex.ts・fake-codex-input.ts | driver・normalize・launch・rollout は plugin。TUI 系（osc・signals・paste-hold）も plugin（Center 用）。golden は plugin の test/golden へ（`helpers/golden.ts` も共有） |
| center jai | jai-adapter, jai-auth-options, jai-sdk-driver, jai-sdk, jai-supervisor, jai-think-split, jai-think-normalizer, fixtures/fake-jai-session.mjs（偽の実行子） | sdk/driver/think/normalizer/auth は plugin。supervisor は割り方次第 |
| center 全体 | agents/ 以下を見る test は 81 file（`grep agents/(claude|codex|jai)|conversation/(claude-stream|codex-)`）。import path の機械置換が要る | 移動 step ごとに旧 path に一時 re-export を置き、test の移動と分ける |

## 8. 作業の切り方

**並行可否（結論）**: #4・#5・#6・#7 は #3（契約）後に並行できる。衝突点は (a) `agents/claude/reap.ts`・`path.ts` を codex が import、(b) `conversation/normalize.ts` が claude・codex・jai 共用、(c) registry.ts の再 export、(d) protocol/中央の package.json・bun.lock・tsconfig。対策: 先に step 0 で共有 util（reap・path・killGroup・LineSplitter・env）を `agent-runtime` 側に出す、各 plugin は自分のディレクトリだけ触る、旧 path に re-export を残して registry.ts は #8 まで触らない、bun.lock は #3 で全 package 分を先に入れる。#4 は各 `agent-plugins/src/<id>/models.json` だけを足すので、plugin 本体の移動とは別 file。

各 step は 1 つ 14 分で終わる大きさ。完了条件と流す test:

| 担当 | step | 内容 | 完了の条件 / test |
|---|---|---|---|
| 共有 | S0 | reap・killGroup・LineSplitter・parent-env を agent-runtime へ（旧 path は re-export） | 既存 test 変更なし・緑（center `conversation-process-guard`, `claude-path`, server `claude.test`） |
| #5 | C1 | claude の純関数（path, parent-env, mcp, wording, auth-url, named）を移す | center 全 test 緑。移動 file の test を plugin へ |
| #5 | C2 | server claude.ts の引数・result 解析（buildClaudeArgs, readResult*, buildWorkerSettings）を移す | `claude.test.ts` の該当部の移動後緑 |
| #5 | C3 | `runClaude`＋偽 CLI を移し、server の runner.ts を契約の型へ | worker/daemon test 緑、偽 CLI で新規・継続・分断出力・失敗・停止・孫終了 |
| #5 | C4 | claude の launch.ts の stream 部分・context-usage・transcript・hook・reference-plugins | conversation-stream-driver・context-usage・claude-notice-* 緑 |
| #5 | C5 | claude-stream-driver.ts を plugin へ | conversation-stream-driver, conversation-real-stream 緑 |
| #6 | X1 | codex の純関数（toml, mcp, path, rollout*, resume, past-notice, wording, named, conversation/codex-launch） | agents-codex-*, golden/codex 緑 |
| #6 | X2 | codex-app-server-driver＋types＋normalize | conversation-codex-app-server-driver・normalize 緑 |
| #6 | X3 | TUI 系（adapter, launch, signals, merge, osc, notice, queue）を移す | agents-codex-*, codex-paste-hold* 緑 |
| #6 | X4 | worker 用 1 run（新規。1 要求・1 終端、権限拒否、構造化 error） | 偽 app-server で新規/再開/拒否/失敗/中断、孤児なし |
| #7 | J1 | sdk.ts, auth-options, think-split, normalizer, event-shape を移す | jai-sdk, jai-auth-options, jai-think-* 緑 |
| #7 | J2 | session-child＋sdk-driver を移し、実行子の entry を独立 file でビルド | jai-sdk-driver 緑、偽実行子（fake-jai-session.mjs）で start→event→close |
| #7 | J3 | supervisor を割る（実行子 I/O は plugin） | jai-supervisor, jai-adapter 緑 |
| #7 | J4 | worker 用 1 run（模擬 API で両モード・permission 拒否・クラッシュ隔離・close） | 新 test |
| #4 | M1〜M3 | models.json（claude/codex/jai）、検証関数、取得失敗・旧記録の読取値 | 重複・未知 ID・旧モデル・推奨なし・誤 plugin・取得失敗の各 test |

1 回で終わらない大きい file: `supervisor.ts`（jai 526）→ (実行子 I/O / 状態機械 / 承認往復) に 3 分割。`codex-conversation-supervisor.ts`（448）→ run 部と会話保持。`launch.ts`（claude 279）→ stream／wrapper・RC に 2 分割。`signals.ts`（390）・`rollout.ts`（376）は無分割で丸ごと移動（純関数）。`daemon.test.ts`（1679）は #9 で fake runner の型だけ直す。

## 9. 壊れ易い所（動きを変えずに移す時）

1. **引数の並びと後勝ち**: `--settings`→extraArgs→workerArgs→`--model`→`--session-id/--resume`→`--`（claude.ts:102-130）。順が変わると利用者の指定が負ける。argv の golden（center の golden と server の test）を先に固定。
2. **`--` の後ろの prompt**: 先頭が `-` の prompt の扱い。可変長フラグ（`--allowedTools` `--mcp-config`）の直後の区切り。
3. **env の filter が 2 種**: center は `withoutClaudeParentMarkers`、server は `stripNpxEnv`＋`WORKER_MARK_ENV`（印は設定 env より後に置き上書きさせない、worker.ts:220）。1 つに統合しない。
4. **終了処理**: detached＋`process.kill(-pid)`。exit 後 `closeGraceMs` で pipe を destroy して onClosed を呼ぶ（孫が pipe を握る対策）。onExit は同期 1 回で await を挟まない（running の登録順に効く、worker.ts:235-238）。
5. **`killGroup` が 3 重**: 統一するなら ESRCH/EPERM の握りと pid>1 の条件を揃える。
6. **center の `agents/` の外にある駆動**（conversation/*-driver, normalize.ts）を移し忘れる／片方だけ移して provider 間 import が循環する（codex→claude/reap, claude/path）。
7. **registry の再 export と動的 import**: cli.ts:57 の `jai-session` は bun --compile の遅延 import（cli.ts:7 のコメント: zod の遅延初期化の問題）。パス移動で compile の挙動が変わる。bun compile／Nitro の bundle で再確認。
8. **addon の在処**: 実行 file 相対（`jai-sdk/`・`Resources/jai-sdk/`）は build script（stage-jai-addon、desktop の build-sidecar）が前提。移動で壊れる。
9. **think-split を二重に通す／通さない**: #1 の直しは normalizer の 1 箇所。worker 経路で別の変換を足すと二重分割。
10. **protocol の版**: pluginId/modelId の追加は minor。versions.json の hash を上げ忘れると `protocol` の test が落ちる。互換判定（minor 差は非互換）で旧 server との接続が切れる。

## 10. #3（契約）に要ると分かった事

今の形で足りない物:
- **1 run の結果型**: server の `ClaudeRunResult`（ok / sessionMissing / timedOut / detail / signal / errorText / usage{contextTokens, contextWindow} / structuredOutput / durationMs）を表せる共通の `RunResult`。特に `sessionMissing`（resume の失敗理由）と `timedOut`・`signal` を分けて持つこと。
- **run の入力**: `mode: new|resume`＋providerSessionId、`extraArgs`・`workerArgs`（Claude 互換引数。許可済み文法に限定）、`model`、`mcpConfig`・`appendSystemPrompt`・`jsonSchema`（構造化結果）、`allowed/disallowedTools`、`permissionMode`、`capBashSandbox`、`timeoutMs`、`closeGraceMs`、`env`、`cwd`、`logFile`。
- **コールバック**: `onSpawn(child)`・`onLine(line)`・`onExit()`（**同期 1 回**の保証）。契約に「await を挟まない」を明記。
- **終端は 1 回**: codex・jai は 1 要求・1 終端を契約で保証（二重 finish の防止）。
- **構造化 error**: 認証無し／許可不足／非対応 platform／binary 無しの kind と理由（UI の「選択不可＋理由」と worker の終端に共通）。
- **許可の応答口**: 対話は人に尋ねる、worker は自動許可しない（deny 固定）を deps で切り替える `permission` handler。
- **deps**: `log`、`env`（filter 済みを受ける）、`resolveExecutable`、`authHome`、`spawn`（テスト用の差し替え）、`killGroup`、clock/timer。
- **対話**: stream の `start/input/interrupt/setModel/close`（jai-child の op と同形）と、Center の hub に流す正規化 event の型（`conversation/types.ts`）を契約側に置くか。契約が center の型に依らないこと。
- **manifest / probe**: plugin id・label・capabilities・options・`models.json`・probe（実行 file／addon／認証の有無と理由）。`AgentDescriptor`（descriptor.ts:99）が出発点。
- **実行子の entry**: JAI は center の binary 自己再起動（`jai-session`）に依らず、独立 file として呼べる起動仕様（command・args・addon path の解決）。
- **process 共通部品**: reap・killGroup・LineSplitter を契約パッケージの util に。

## 付記
- 書けなかった所: ui/desktop/web の model 欄の個別 component の確認、MCP 変換の center／server 差の厳密な比較（推測と明記）、jai の launch/supervisor が実行子 command をどう組むかの細部。

## 11. protocol の版と、新旧の混在（#9・#14）
元 = origin/develop 3e58eeed。protocol は今 2.4.0（`packages/protocol/src/server.ts:7`）。

### 11.1 過去の minor の上げで、旧い相手との接続をどう保ったか
- 版の履歴（`git log -- packages/protocol/messenger/versions.json`）: 2.0.0 = f013456c（2026-11-23）、2.1.0 = 10f7fd7e・53d6adfa（12-02、launch の任意 `center`・`center-info`）、2.2.0 = b7e03803（12-02、schema の Authorization 必須を外す）、2.3.0 = 246522b7（12-02、任意 `workerArgs`）、2.4.0 = 2d5864ad・17f22375（12-10、`max-parallel` と server-info の任意 `maxParallel`）。どれも「足す」変更で、毎回 `versions.json` に hash を 1 行足している。
- 守り方は版の判定ではなく**形（guard）の互換**。`isProtocolCompatible`（`src/server.ts:14`、minor が違えば false）は **test 以外から呼ばれていない**（`grep -rn isProtocolCompatible packages`: 定義と `test/` のみ）。`compat.test.mjs` も「minor が違うので false。判定を使う所は無い」と書く（:67・:120・:168・:172）。
- `test/compat.test.mjs` と `test/fixtures/v2.0.0|v2.1.0|v2.2.0`（旧版の dist をそのまま置いた物。2.3.0 の fixture は無い）が守る物:
  - 旧 server × 新 center: 新しい項目が付いた launch を旧 guard が launch と読み、項目は使わずに動く（2.0.0 × `center`、2.2.0 × `workerArgs`）。
  - 新 server × 旧 center: 項目の無い launch を新 guard が読む。
  - **例外（起きた事の記録）**: 2.1.0 × 2.2.0 は、Authorization の無い schema 入りの launch を旧 server が launch と見ず**捨てる**（:87）。つまり「任意項目の追加は無害」ではなく、既存項目の形を緩めると旧 server が黙って捨てる。
- minor が違う時に実際に起きる事（code で確かめた所）:
  - center の発見: `listPeers("all", { protocol: "bantou" })`（`center/src/server-link.ts:359,471,601`）。**名前だけで絞る。版では選別しない**。一覧（`listServers`）には peer の宣言した版を `protocol` として出すだけ（:606）。旧 1.x だけは `isLegacyPeer`（:281）で移行の橋（update_server）に回す。
  - server の受信: `classifyMeta`（`server/server/utils/bantou/daemon.ts:42`）は `meta.protocol` が bantou かだけを見て、版は見ない。他 protocol なら無視（:120）。
  - 版が効くのは broker 側（`@unagents/messenger-broker`）の登録: 同じ版で定義の hash が違うと `PROTOCOL_CONFLICT` で断り、その server が発見から消える（protocol/README.md の 2026-11-11 の事故）。broker の中で minor 差を弾くかは**この調べでは確かめていない**（node_modules が無く broker の code を読めず）。center の側に弾く code は無い。
  - 結論: minor が違っても「受けない / 一覧に出ない」は起きない。起きるのは「旧 guard が知らない項目を黙って捨てる（launch は通る）」と、2.2.0 のように形が変わった時の「launch ごと捨てる」。warn も出ない。

### 11.2 guard の実測（手元）
`packages/protocol/src` を tsc で /tmp に build（2.4.0 の guard）し、2.2.0 の fixture guard と並べて `isLaunchMessage` を実行（`pluginId`/`modelId` は未実装の仮の名前）:

| launch | 旧（2.2.0 fixture） | 今（2.4.0） |
|---|---|---|
| 項目なし（今の形） | 通す | 通す |
| `pluginId:"codex"`, `modelId:"gpt-5.4"` 付き | **通す**（項目を無視） | **通す**（未知の項目は見ない） |
| `pluginId` のみ | 通す | 通す |

- `src/guards.ts:72-83` は項目ごとに型を見るだけで、未知の key を断らない。よって旧 server は新しい launch を**断らず、Claude として黙って動かす**。`model` も同じ launch に入るので、`modelId` の他に `model:"gpt-5.4"` を載せれば旧 server は `claude --model gpt-5.4` を起こし、失敗は server 側で遅れて出る。
- 新 server が項目の無い launch を通す事は上の表のとおり（#9 の「旧送信は既存 Claude 経路」はそのまま成り立つ）。

### 11.3 自己更新の順（実際に起こる組み合わせ）
- server: `checkIntervalMs: 600_000`（10 分、`server/server/utils/bantou/config.ts:25`）ごとに `npx -y --package=<spec@latest> -- bantou --version` で npm の最新を見て（`update.ts`）、動いている worker が全部終わるのを待ってから supervisor が入れ替える。つまり npm に出せば**数十分以内に全 server が新版**になる。待ちが長引く・失敗（`update.json` の failed）・停止中の server は旧版が残る。
- center: center-app の更新（button／cask。`docs/design/center-update-button.md`）で、利用者の操作か配布の時機に依る。
- 組み合わせ: 新 server を npm に出した直後から、center が更新されるまで **「旧 Center + 新 Server」が長く続く**（中心の状態。#14 が要求する側）。「新 Center + 旧 Server」は、更新が遅れた・失敗した・worker が終わらない server が在る間だけ（通常は 10 分〜数時間、止まった host は無期限）。center を先に出す運用なら逆になる。どちらも起こり得るので両方を守る。

### 11.4 選べる形
| 案 | 中身 | 旧 Center + 新 Server | 新 Center + 旧 Server | README の決まり |
|---|---|---|---|---|
| (a) minor を上げ（2.5.0）、guard は両方読む | 任意項目 `pluginId`/`modelId` と server-info の任意の能力欄を足す。center は旧 server に新項目を送らない | 旧 center の launch は項目無し → 新 server が Claude 経路で動く（2.0→2.4 と同じ型） | Claude は従来どおり。Codex/JAI は能力欄が無いので**送る前に center が断る**（11.5） | 合う（版を上げ、hash・fixture v2.4.0・compat test を足す） |
| (b) minor を上げ、center が版で互換を緩める | `isProtocolCompatible` を使って center が旧 server を弾く／緩める | 同上 | 版で弾くと旧 server を丸ごと使えなくなる（Claude も） | 合うが、今は判定を使う所が無く、緩める根拠も README に無い。**#14 の「止めない」に反する** |
| (c) 定義の版を上げず別の道（`workerArgs` や schema の経由など）で渡す | 定義を変えない | 動くが旧 server は未知を無視 | **旧 server が Codex を Claude として黙って動かす**（11.2）。検出の手段も無い | **反する**（optional の追加でも版を上げる） |
| (d) patch だけ上げる | — | — | — | 反する（形が変わる。patch は付け直し専用） |

**おすすめ: (a)**。理由: (1) 過去 5 回の minor の上げと同じ型で、guard の互換（`compat.test` の型）で新旧とも守れる。(2) 旧 Center の launch は新項目が無い＝今の形のまま。Claude の経路は変わらない。(3) 旧 server が Codex/JAI を黙って Claude にする危険は、(a) でも**版ではなく能力の宣言で**防ぐ必要がある（11.5）。版を上げるのは README の決まりと、能力欄・fixture を載せる器の為。(b) は Claude まで巻き込み、(c) は決まりに反し黙って誤動作する。
- 実装の注意: 新項目の無い launch（旧形）は Claude の場合は**従来の形のまま**送る（新項目を常に付けない）と、新 Center + 旧 Server の Claude が一番安全。2.2.0 の例のとおり、既存項目の形は変えない。

### 11.5 旧 Server に Codex/JAI を頼む前に確実に断る為に見る物
- 旧 server は新 launch を断らない（11.2）ので、**送り手の center が送る前に判断する**しかない。
- 見る物（優先順）:
  1. server-info の答えの新しい任意の能力欄（案: `plugins: [{id, models?}]` の様な、server が実行できる plugin の一覧）。`maxParallel` と同じ型（`protocol/src/envelope.ts:127`「Absent = 旧版」、center の `server-link.ts:142,489-492`「形が崩れれば未対応と同じ」）。**欄が無い・形が崩れている・目的の id が無い = 送らず center が拒否**（`setMaxParallel` が持つ「対応していない server には送らず投げる」と同じ型）。能力欄は新 server が「SDK が無く JAI は無効」（#14）の時に JAI を載せない事にも使える（版では表せない）。
  2. 補助: `listPeers` の peer の宣言版（`protocols[bantou].version` ≥ 2.5.0）。ただし版が新しくても JAI の SDK が無い server は在るので、**版だけでは足りず**、能力欄が本命。
- 控えが無ければ server-info を取り直してから判断する（`setMaxParallel` と同じ）。取れなければ Claude 以外は送らない（安全側）。

## 12. Server の npm package と private workspace の取り込み（#9・#14）
**確かめた範囲**: `packages/server/package.json`・`nuxt.config.ts`・`scripts/`・`bin/` を読んだ。この host には bun・node_modules が無く、`nuxt build`・`npm pack` は**実行できなかった**（手元の試しは未実施。下の「入れ方」は code の読みと Nitro の既知の動きによる推定）。また develop には `agent-runtime`・`agent-plugins` の package が**まだ無い**（`packages/` の一覧に無い）ので、同じ道で入れる試しは出来ない。
- 今の取り込み: `@agent-hand/bantou-protocol`・zod・messenger の client/broker 等は**全部 `devDependencies`**（`dependencies` は 0）。`package.json` の `files` は `bin`・`.output`・`protocol`。つまり npm 利用者は何も install せず、`nuxt build`（Nitro の `node-listener`）が作る `.output/` に **bundle された**物を使う。`bundledDependencies` は使っていない。`protocol/`（protocol.json・PROTOCOL.md）は `scripts/copy-protocol.mjs` が build・prepack の先頭で `packages/protocol/messenger/` からコピーして同梱する（実行時に broker へ登録する為の素の file）。
- agent-runtime / agent-plugins（private・生の ts を export）: workspace の symlink は node_modules ではなく実 path に解決されるので、protocol と同じく Nitro（rollup + esbuild）が ts のまま取り込めるはず。**同じ道（devDependencies + bundle）で入る**のが第一候補。要確認: package の `exports` が ts を指す事、`.output` を別の場所で動かした時に import が残らない事（`npm pack` → 空 dir で起動の試験。#14 の「workspace 外で起動」）。
- 別 entry の file（JAI の実行子）: bundle に入らない。足し方は (1) `scripts/copy-protocol.mjs` と同じ型の copy script を `build`/`prepack` に足し、`files` に dir を足す。(2) 起動側（`bin/*.mjs`）が `import.meta.url` からの相対で解く。Nitro の `externals.traceInclude`／`serverAssets` でも入れられるが、copy + `files` のほうが `npm pack` の中身を目で確かめやすい。native addon・非公開 SDK は bundle も `files` も入れず、実行時に取得済みの物を解く（#14: 無ければ JAI のみ無効）。
- models.json が抜けない形: 実行時に `readFile` で読むと `files` から漏れる事故が起きる（`protocol/` を copy している理由と同じ）。**`import x from "./models.json"` で bundle に入れる**（rollup が inline）か、copy script + `files` に載せて、`npm pack --dry-run` の file 一覧に 3 つの models.json が在る事を test で見る（#14 の「3 種の model JSON が欠落しない」）。JAI の json は build 時生成なので、生成を `prepack` の先頭に置く（`gen-instructions.mjs` の位置）。

## 13. Codex のモデル一覧（#4）
**出どころ**: この host に codex は無く**実測していない**。今の code と、公式文書 https://developers.openai.com/codex/app-server.md の「List models (`model/list`)」節（line 1074-1120、2026-12-20 に取得）による。center の型は 0.177.4 の `generate-ts` を写した物（`center/src/conversation/codex-app-server-types.ts:2`）。
- **今の code に呼ぶ所は在るか**: 本番 code には**無い**。`rg model/list packages/center/src` は 0 件。在るのは `test/conversation-codex-app-server-driver.test.ts:53` が汎用の `driver.request("model/list", {})` を fake に投げて echo を見る test だけ。driver は汎用の `request<T>(method, params, {timeoutMs})`（`codex-app-server-driver.ts:77,269`）を持ち、結果は `RpcResult`（`{ok:true,result}` / `{ok:false,kind:"exited"|"not_sent"|"timeout",method,error?}`、:43-44）で**投げずに返す**。model/list 用の名前つき method と型を足せばよい。
- method・引数（文書）: `model/list`、params = `{ limit?: number, cursor?: string, includeHidden?: boolean, modelProvider?: string }`（文書の例は `{limit:20, includeHidden:false}`）。cursor は文書の例に出ない（下の nextCursor で送る値。送る名前は `cursor` と思われるが**文書の本文では確認できていない**。第三者の mirror の commit は limit・cursor・include_hidden を渡す）。**既定は picker に出る物だけ**。全部が要るなら `includeHidden:true` にして client 側で `hidden` を見て除く。
- 返り（文書）: `{ data: Model[], nextCursor: string|null }`。Model = `{ id, model, displayName, hidden, defaultReasoningEffort, supportedReasoningEfforts:[{reasoningEffort,description}], inputModalities?, supportsPersonality(常に false), isDefault, upgrade?, upgradeInfo? }`。
  - ページの送り: `nextCursor` が null になるまで `cursor` に入れて繰り返す。
  - 隠す印: `hidden: true`。表示名: `displayName`。正規の ID: `id` と `model`（同じ値の例。違う場合は turn/start に渡すのは `model`。**どちらが正かは実測が要る**）。
  - `inputModalities` が無ければ `["text","image"]`。
- #4 の「表示可能な正規 ID と名称のみ検証後に追加」= `hidden !== true` かつ `id`・`displayName` が空でなく ID が `MODEL_PATTERN`（`protocol/src/server.ts:27`）に合う物だけ採る、で足りる。
- 認証が無い時・古い codex: **文書・code の範囲では確認できていない**（実測不可）。文書にあるのは、未知の `modelProvider` で `-32600`（`data.type: "modelProviderNotConfigured"`）。method が無い古い codex は JSON-RPC の標準なら `-32601`（Method not found）の error が返り、driver では `{ok:false, kind:?, error}`（response の error は `RpcFailureKind` のどれかに入る。`codex-app-server-driver.ts:193` 付近を実装時に確認）になるはず。どちらも「取得失敗 = 固定カタログだけで続ける」（#4 のテストの「取得失敗」）に落とす。認証が無くても固定カタログ（claude/codex の models.json）は読める。
- 偽の app-server に足す物: `test/fixtures/fake-codex-app-server.mjs` の末尾は未知 method を `{echo: method}` で返す（:36）。足す: `model/list` で(1) 2 ページ（1 ページ目 `nextCursor:"c2"`、2 ページ目 null）、(2) `hidden:true` の entry、(3) `displayName` 無し・不正 ID の entry、(4) `FAKE_MODE=no-model-list` で `error:{code:-32601,message:"Method not found"}`、(5) `FAKE_MODE=unauth` でエラー、(6) 応答しない（timeout）。
- **`turn/start` の出力 schema**: **在る**。文書（line 1691・1749）の例の param は `outputSchema`（JSON Schema の object）で、「`outputSchema` は今の turn だけに効く」。`turn/steer` は受けない（line 1814）。今の center の `TurnStartParams`（`codex-app-server-types.ts:52`）は `outputSchema` を持たない（`& Loose` なので渡す事は出来る）。型に足すだけ。古い codex が知らない時の挙動は未確認。

## 14. この調べで確かめられなかった所
- 12 の `nuxt build`・`npm pack`・agent-runtime/agent-plugins の取り込みの手元の試し（bun・node_modules 無し、develop に package も無い）。
- broker（`@unagents/messenger-broker`）が minor 差で何かするか。
- 13 の実測（codex 無し）。`cursor` の param 名、認証無し・古い codex の返り。
- 2.3.0 の fixture は無い（compat.test は 2.2.0 × 2.3.0 を 2.2.0 の fixture で見ている）。
