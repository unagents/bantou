# 棚卸しの漏れの突き合わせ（Issue #103 作業 1 の「全経路を洗い出す」「漏れなく」の確認、103-INV-X）

- 基の SHA: `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`（file:line は全てこの SHA の物）。コード・test・他の file は変えていない。
- 突き合わせた 4 文書（origin の各 branch の先頭を `git show` で読んだ。`usage-center-detail.md` は別の worker が足している最中で、読んだ時点の版）:
  - C 行: `usage-center.md`（71 行。`origin/docs/103-inv-center`）
  - CD 行: `usage-center-detail.md`（37 行。`origin/docs/103-inv-center-detail`）。この文書には「他の範囲」の節が無い。
  - S 行: `usage-server.md`（43 行。`origin/docs/103-inv-server`）
  - U 行: `usage-clients.md`（49 行。`origin/docs/103-inv-clients`）

## 調べ方

1. 3 つの文書（C・S・U）の「他の範囲」の節の全行を拾った。C = 16 件、S = 24 件、U = 64 件、計 104 行（同じ file の重複を含む）。file 単位に直した物が A の表。
2. 各 file が、4 文書の表の行（行頭が `| C-xx |` 等）のどれかに書かれているかを、file 名で grep して ID を出した。行が無い物は、基の SHA の実物を読み、エージェントの実行（起動・入出力・停止・承認・認証・状態）に届くかを確かめた。
3. 自分でも repo 全体を grep し直した（下の式と件数）。4 文書のどこにも file 名が出ない file を実物で分けた（B の表）。
4. 突き合わせの粒度は **file 単位**。行番号まで一致するかは見ていない（文書が file 名だけで書いている行が多いため）。

### grep の式と件数（`git grep -nE`、基 e4cc39e9、対象 = `packages scripts .github`、test・spec・e2e・node_modules・lock を除く）

| 式 | 件数 |
|---|---|
| `child_process` | 48 |
| `spawn\(\|spawnSync\|Bun\.spawn` | 73 |
| `execFile\|execSync` | 57 |
| `Deno\.Command\|Command::new` | 18（全て Rust。center-app・desktop の src-tauri） |
| `fork\(` | 0 |
| `\.stdin` | 45 |
| `\.stdout` | 55 |
| `\.kill\(\|process\.kill` | 66 |
| `\.pid\b\|process group\|detached` | 269 |
| `@anthropic-ai\|@openai\|claude-agent-sdk\|codex-sdk\|jai-tui\|@jai-tools` | 37 |
| （参考）test・e2e で `child_process\|spawn\(` を持つ file | 78（数えない） |

- `.stdin`・`.kill(`・`.pid`・SDK の import・MCP SDK を持つ src の file 計 52（重複は除いていない）のうち、4 文書に file 名が一度も出ない 27 file を実物で分けた（B）。
- `.github/ci`・`.github/smoke`・`docs/ops`・`packages/protocol`・`packages/ui`・`packages/web`・`packages/center-client`・`packages/desktop/src`（ts）には、エージェントを起こす・止める・読み書きするコードは無かった（偽の claude・codex を作る test 用の file、本物を起こさせない番人のみ）。

## A. 他の範囲の突き合わせ（file 単位）

凡例: 「扱い済み」= 受け持ちの文書の表に、その file を書いた行がある（ID）。「漏れ」= 表に行が無く、エージェントの実行に届く。「対象外」= 届かない（理由）。

| file:line（元の文書の記載） | 判定 | 行 ID / 理由 |
|---|---|---|
| center/src/service-supervisor.ts:39・:68 | 対象外 | `bantou-center` が自分の daemon を子として再起動する。C の「対象外」の節にある。エージェントは起こさない |
| center/src/stand-in.ts:763・:786・:791・:792・:807 | 対象外 | messenger の身代わり peer（center 自身の実行 file を `stand-in` モードで再起動した子。stdin で命令、stdout で message）。実物を読んだ。エージェントの CLI ではない。C の「対象外」の節にある |
| center/src/agent-login.ts:325・:388・:391・:392・:397・:592・:649・:715・:718 | 扱い済み | C-40、C-66、CD-12、U-32、U-42 |
| center/src/agent-credential.ts:136・:140・:149 | 扱い済み | C-41、CD-12 |
| center/src/coordinator-mcp.ts:326・:347 | 扱い済み | C-45。coordinator の MCP 子 process は Bantou の道具でエージェントではない（C の対象外の節） |
| center/src/named-agents.ts:338（`--version`） | 扱い済み | C-42、CD-14・CD-16、U-19・U-32・U-43 |
| center/src/path-env.ts:29 | 漏れ（軽） | 案 X-05。daemon の PATH を login shell から取る（エージェントの CLI を探す PATH）。どの行にも無い |
| center/src/agents/codex/queue.ts:43・:48 | 扱い済み | C-34、CD-06 |
| center/src/temp/temp-refs.ts:76・:80 | 対象外 | 一時チャットの参照フォルダを `/bin/sh -c cp` で写す（env は PATH のみ・stdio 無し）。エージェントではない |
| center/src/temp/temp-ps.ts:11・:33・:35 | 漏れ | 案 X-02（孤児の一時チャットの回収。`ps` で args・起動時刻を見て `process.kill(-pid)`） |
| center/src/temp/temp-registry.ts:172・:238・:245 | 漏れ | 案 X-02（一時チャットの close の `p.stop()`→kill、起動途中の close、`reapStaleTemps` 本体） |
| center/src/conversation/process-guard.ts:90・:233・:240 | 扱い済み | C-21 |
| center/src/remote-control.ts:132・:139・:685・:1020 | 扱い済み | C-10・C-30・C-31・C-33・C-34・C-35・C-36、CD-03 |
| center/src/agents/registry.ts:10・:12・:45 | 扱い済み | C-22、S-24 |
| center/src/agent-catalogs.ts:3〜9 | 扱い済み | C-43、CD-15 |
| center/src/agents/claude/conversation.ts:8〜11 | 扱い済み | C-11 |
| center/src/agents/claude/reap.ts:12 | 扱い済み | C-35 |
| center/src/conversation/agent-conversation.ts:21 | 扱い済み | C-01〜C-09・C-11・C-13・C-17・C-21・C-76 |
| center/src/conversation/ask-broker.ts:15 | 扱い済み | C-06・C-16・C-62 |
| center/src/conversation/conversation-supervisor.ts:5 | 扱い済み | C-01 |
| center/src/conversation/agent-events.ts:22 | 扱い済み | C-04・C-20・C-64・C-76 |
| center/src/context-usage.ts:4 | 扱い済み | C-20・C-76、S-28・S-30、U-25・U-29 |
| center/src/session-model.ts:2・:3、agent-model-input.ts:3 | 扱い済み | C-44、CD-14、S-29、U-20・U-24 |
| center/src/agents-migrate.ts:4 | 扱い済み | C-43、CD-15・CD-16 |
| center/src/agents/{claude,codex,jai}/ の再 export 群（transcript.ts・rollout.ts・rollout-file.ts・resume.ts・sdk.ts ほか） | 扱い済み | C-32・CD-08・CD-09（rollout）、S-27〜S-30（本体は agent-bridge 側）。再 export の file 自体は表に無いが、本体の行が扱う |
| center/src/sessions.ts | 扱い済み | C-01〜C-09・C-18・C-51・C-59 ほか（`supervisor.*` は C の表 3） |
| center/src/resession.ts | 扱い済み | C-01・C-09・C-37、U-02・U-30 |
| center/src/core.ts | 対象外 | 実物を grep した。spawn・kill・stdin・pid の hit は 0 件 |
| center/src/daemon.ts | 扱い済み | C-34・C-48、S-05・S-13・S-20・S-33。ただし `daemon.ts:354`（`reapStaleTemps`）・`:363`（`sweepTempTmpDirs`）は X-02 |
| center/src/agent-home-switch.ts | 扱い済み | CD-13 |
| center/src/wrapper.ts | 扱い済み | C-33 |
| center/src/cli.ts | 漏れ | 案 X-01・X-03・X-04。`status-line`・`hook`・`temp-gate-hook`・`jai-session` の副 command（エージェントから呼ばれる）。`service-supervisor` を呼ぶ行（:14・:31）は対象外 |
| center/src/mcp-cli.ts | 対象外 | `mcp secret set --stdin` は利用者の端末の stdin から鍵を読む CLI。エージェントの stdin ではない |
| agent-bridge/src/plugins/claude/run.ts:54 | 扱い済み | S-21・S-25 |
| agent-bridge/src/plugins/claude/stream-driver.ts:75 | 扱い済み | S-28 |
| agent-bridge/src/plugins/claude/worker.ts:1、plugin.ts:1 | 扱い済み | S-18・S-25、S-28 |
| agent-bridge/src/plugins/codex/app-server-driver.ts:113 | 扱い済み | S-26・S-29 |
| agent-bridge/src/plugins/codex/path.ts:24 | 扱い済み | S-31 |
| agent-bridge/src/plugins/codex/run.ts:144 | 扱い済み | S-09・S-17・S-26 |
| agent-bridge/src/plugins/jai/sdk-driver.ts:86・:121・:269・:273・:289 | 扱い済み | S-27・S-30、C-13 |
| agent-bridge/src/plugins/jai/descendants.ts:21・:114 | 扱い済み | S-27 |
| agent-bridge/src/runtime/process/reap.ts・kill.ts・child-stdin.ts | 扱い済み | S-31（reap は C-35 も、kill は S-05 も） |
| agent-bridge/src/runtime/executable/index.ts:36 | 扱い済み | S-31 |
| server/server/utils/bantou/agents.ts:37・:43・:44 | 扱い済み | S-10〜S-14・S-19、C-42、U-36 |
| server/server/utils/bantou/claude.ts:1、worker.ts:1・:249 | 扱い済み | S-21、S-01〜S-09・S-14〜S-19・S-25 |
| server/server/utils/bantou/running.ts:92・:229・:282・:308・:313・:335 | 扱い済み | S-20 |
| server/server/utils/bantou/workspace.ts:88 | 対象外 | `git` を `execFile`（prepare_workspace の作業 tree の作成）。エージェントの CLI は起こさない。S の 3.5 節が既に分けている |
| server/server/utils/bantou/update.ts:41 | 対象外 | `npx … bantou --version`（Bantou 自身の最新版の確認）。CD-18 が扱う |
| packages/desktop/scripts/build-sidecar.ts、desktop/e2e/*、web/scripts/pack-check.ts | 対象外 | build・e2e・pack の確認（C の対象外の節・S の 3.6 節） |
| packages/{ui,web,center-client,center-app}（src） | 対象外 | 自分の grep でも spawn・stdin・kill・SDK の hit は無し（`AddAgentWizard.vue:45` の「npm i -g @openai/codex」は案内の文字列で U-43 の近く） |

### A の件数

- 他の範囲の行: 104 行。file（または file 群）に直した突き合わせ行: 上の表の行数（下の「件数のまとめ」）。
- 4 文書のどれにも扱われていなかった物の実物確認: temp-ps・temp-registry・cli.ts・path-env・core.ts・mcp-cli.ts・temp-refs の 7 file。うち 4 file（temp-ps・temp-registry・cli.ts・path-env）が「漏れ」、3 file が「対象外」。

## B. 自分の grep の file のうち、4 文書に file 名が無い物

27 file の実物を見て分けた。

| file:line | 判定 | 理由 / 行 |
|---|---|---|
| center/src/temp/tool-gate.ts（:101 `handleGate`、daemon.ts:690 の結線）、gate-hook.ts（`temp-gate-hook`。stdin の JSON を読み center の関門へ問う）、bash-policy.ts、path-policy.ts、temp-tools.ts | 漏れ | 案 X-01。一時チャットの claude が道具を使う前の PreToolUse hook で、allow / deny / ask を決める。C-14 は「道具の判定」と 1 語で書くだけで、行が無い |
| center/src/temp/temp-sandbox.ts:179・:192（`sandbox-exec`・`log show`）、`sweepTempTmpDirs`（daemon.ts:363） | 漏れ（軽） | 案 X-02 に含める。一時チャットの claude を包む sandbox の確認と TMPDIR の掃除。C-14 は「sandbox」と書くのみ |
| center/src/cli.ts（status-line・hook） | 漏れ | 案 X-03。main の claude の statusLine・hook が呼ぶ副 command。C-32 は `status-line.ts:57`・`hook-routing.ts:10` を書くが、entry の cli.ts と stdin の経路が無い |
| agent-bridge/src/plugins/jai/auth-options.ts、named.ts | 漏れ（軽） | 案 X-06。JAI の認証 config（`~/.config/jai-tui/config.json`）を読み、`session-child.ts:130` の SDK 起動の options に入れる。S-27 は session-child を書くが、認証の読みは無い。center 側の `agents/jai/auth-options.ts` は再 export |
| center/src/coordinator.ts・http.ts・tools.ts | 対象外 | Bantou 自身の MCP server（エージェントが呼ぶ側の道具の定義）。エージェントの実行を操作しない。MCP をエージェントへ渡す所は C-45 |
| center/src/mcp-probe.ts・memory-events.ts・openspec-session.ts・schema-server.ts、memory/server/utils/graphiti.ts | 対象外 | Bantou から外部の MCP server への client（または server）。エージェントの実行ではない |
| server/server/utils/bantou/{centers,notices,outbox,pending,ready,state}.ts | 対象外 | `process.pid` を一時 file 名・ready file に使うだけ |
| center/scripts/e2e.ts、center/scripts/jai-think-check.ts、agent-bridge/scripts/jai/*.mjs、center/scripts/build-bin.ts | 対象外 | 開発・build・検査の script |
| center/src/center-name.ts | 対象外 | `ioreg`（機械名） |
| center-app/src-tauri/src/*.rs（Command::new は launchctl・curl・osascript・open・scutil・sidecar 起動） | 対象外 | center-app の常駐・更新。agent ではない |
| desktop/src-tauri/src/center.rs:960（`kill -TERM`）、launch.rs:104・:314 | 対象外 | desktop が center の sidecar を止める・再起動する。agent ではない |
| desktop/e2e/named-agents.spec.ts、web/e2e/named-agents.shared.ts、packages/*/package.json、desktop/CLAUDE.md、agent-bridge/docs/external-plugin-catalog.md | 対象外 | test・設定・文書 |
| server/bin/launcher.mjs:75、supervisor.mjs:162・:283・:434 | 扱い済み（S-34） | Server 自身を子として起動・引き継ぐ。agent は起こさない |

## 件数のまとめ

- 他の範囲（C・S・U）の元の行: 104 行（C 16・S 24・U 64）。file 単位に直した A の表: 50 行 = 扱い済み 37・漏れ 4・対象外 9。
- 自分の grep から拾った B の表: 13 行 = 扱い済み（既に A・S-34 が扱う）1・漏れ 4・対象外 8。
- 漏れの案: X-01〜X-06 の 6 件（A の漏れ 4 行と B の漏れ 4 行は同じ file が重なり、案にまとめた）。

## 漏れの行の案（受け持ちの文書の表と同じ列）

列: ID | file:line | 呼出元 | 目的 | 入力 | 結果 | 副作用 | 失敗 | タイミング | 既存の test。実物を読んだのは冒頭と該当行まで。**細部は未確認**（案）。

| ID | file:line | 呼出元 | 目的 | 入力 | 結果 | 副作用 | 失敗 | タイミング | 既存の test |
|---|---|---|---|---|---|---|---|---|---|
| X-01 | `temp/tool-gate.ts:101`（`handleGate`、`judgeTool`）、`temp/gate-hook.ts:20`（`runTempGateHook`、`GATE_TIMEOUT_MS=10_000`）、`cli.ts:49`、`temp/bash-policy.ts`・`path-policy.ts`・`temp-tools.ts`、`daemon.ts:690` | 一時チャットの claude（PreToolUse hook が `bantou-center temp-gate-hook` を起こす）。HTTP の口（`http.ts:39`） | 一時チャットのエージェントが道具を使う前に allow / deny / ask を決める（BantouAgent の「承認 yes/no」の別系） | hook の stdin の JSON（道具名・入力）、env の `BANTOU_SESSION_TOKEN`（役割 sub） | hook の JSON（permissionDecision と理由）で exit 0、または exit 2 | center へ HTTP で問う。道具を止める | center に届かない・時間切れ・壊れた答え → 必ず exit 2（fail closed） | 道具の呼び出しごと | `temp-gate.test.ts`、`temp-bash-policy*.test.ts`、`temp-path-policy.test.ts`、`temp-files-d14.test.ts`（題のみ確認） |
| X-02 | `temp/temp-registry.ts:172`（close の `p.stop()`→kill）、`:238-245`、`reapStaleTemps`（`daemon.ts:354`）、`temp/temp-ps.ts:11-45`（`psInspect`・`psStartTime`・`psSignal`）、`temp/temp-sandbox.ts:179・:192`・`sweepTempTmpDirs`（`daemon.ts:363`） | center の起動時、`openTempChat`・`closeTempChat`（C-63）、上限の管理 | 一時チャットのエージェントの停止（timeout 後に kill）、前の center が残した孤児の回収（記録の pid・`--session-id`・起動時刻が合う物だけ `process.kill(-pid)`）、sandbox の確認、TMPDIR の掃除 | 記録（trace store）の pid・session id・起動時刻、`ps` の出力 | 回収の件数、記録の更新 | プロセスを止める。TMPDIR を消す | `ps` が無い・居ない → 何もしない。stop が終わらない → kill | 起動時、close 時 | `temp-registry.test.ts`、`temp-lifetime.test.ts`、`temp-daemon.test.ts`、`temp-sandbox*.test.ts`（題のみ） |
| X-03 | `cli.ts:36-47`（`status-line`・`hook`）、`status-line.ts` の `runStatusLine`・`runHook` | main の claude（statusLine・hooks が呼ぶ） | claude の状態・hook の通知を stdin の JSON で受け、center へ POST する（C-32・C-20 の入口） | stdin の JSON（上限 `MAX_STDIN_BYTES`。`runHook` は発火時刻を足す） | 終了コード 0（hook は stdout 無し。status-line.ts:63・:67・:81 で `return 0`） | `--url` の center へ POST | 不達でも 0 を返す形（claude を止めない）。細部は未確認 | hook・statusLine の発火ごと | `status-line.test.ts` |
| X-04 | `cli.ts`（`jai-session` の分岐。「JAI の会話 1 件の子 process。center が子として起動」） | center（`agents/jai/supervisor.ts`） | JAI の会話の実行子の入口 | 未確認 | `runJaiSessionChild()` の終了コード（`cli.ts:58`） | 子 process（jai-tui の SDK をこの中で動かす。`agents/jai/supervisor.ts:51` の起動 file = center 自身 + `jai-session`） | 未確認 | 会話ごと | 未確認（C-13・S-27 と同じ実体の入口。重複かもしれない） |
| X-05 | `path-env.ts:29`（`defaultPathResolveDeps.exec` = `execFile`）、`:93`（`resolveSessionPath`）、`daemon.ts:145` | daemon の起動 | エージェントの CLI を探す PATH を、login shell（上限 `PATH_LOGIN_SHELL_TIMEOUT_MS=5000`）または固定の候補から決める | env・home・platform | `process.env.PATH` を書き換える | daemon 全体の PATH | login shell が出せない → 固定の候補 → 変えない（`PathSource`） | daemon の起動時 1 回 | `path-env.test.ts` |
| X-06 | `agent-bridge/src/plugins/jai/auth-options.ts:6`（`jaiAuthOptions`）、`named.ts:10`（`jaiDefaultDir`）、`plugins/jai/plugin.ts:23`（`jaiAuthPresent`）、`session-child.ts:130` | JAI の実行子の起動、probe | JAI の認証 config（`$XDG_CONFIG_HOME` か `~/.config` の `jai-tui/config.json`）を読み、SDK の起動 options に入れる。無ければ `auth_config` の失敗 | env、config | SDK options | config の読み | 読めない・壊れ → `JaiStartError("auth_config")` | 起動時・probe | 未確認 |

## 補足（判定の根拠が弱い所）

- `usage-center-detail.md` の最新（`5757e7d8`、117 行）が出ていたのを確認したが、突き合わせは読んだ版（93 行）のまま。ただし最新版の表を file 名で再確認したところ、CD-23 が status-line、CD-30 が jai-session を扱っている（X-03・X-04 は最新の CD では部分的に扱い済みの可能性。cli.ts の entry としての行は無い）。X-01・X-02・X-05・X-06 は最新版でも行が無い。
- X-04 は C-13・S-27 と同じ実体の入口かもしれない。読んだのは `cli.ts` の分岐の行までで、中身は読んでいない。
- C-14 は X-01・X-02 を「道具の判定」「sandbox」の語で名指しだけしている。行を足すか C-14 を広げるかは、受け持ちの文書の側で決める。
- 「扱い済み」は file 名が行に出ることを見た。行の記述が file の中の spawn・kill の行まで合っているかは見ていない。

## 未調査

- 4 文書の表の**行の中身**が実物と合うか（file:line が正しいか、言い切りが正しいか）。今回は有無の突き合わせのみ。
- `usage-center-detail.md` は別の worker が足している最中。今回読んだ版より後の追加は反映していない。
- X-01〜X-06 の「入力・結果・副作用・失敗」の細部、既存 test の本文（題の名前だけ確認した物もある）。
- `status-line.ts` と `hook-routing.ts` の本文、`temp/temp-launch.ts` の hook 設定の本文。
- Rust（center-app・desktop）の `Command::new` 18 件は、全件の呼出先を読んでいない。引数から agent の CLI ではないと分けたのみ（launchctl・curl・osascript・open・scutil・sidecar・kill・true・sleep）。
- `scripts/`・`.github/` の file は、冒頭と grep の行のみ。
- 各 CLI の SDK の中（repo 外）。
