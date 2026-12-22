# 子プロセス・依存importの調査

調査元: #103（PR #104・#106）、基点 `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。ここは**現行コードの調査事実**を保管する。新しいクラス・I/Fへの割り当ては別の設計文書で扱う。行番号は調査時の基点を指し、現在のdevelopでの一致を保証しない。

[調査目次](./README.md)

追跡で見つかった `spawn` のうち、次はエージェントの実行ではないため、エージェント実行の調査対象外。

| 物 | 理由 |
|---|---|
| coordinator の MCP の子（`center/src/coordinator-mcp.ts:326`。`coordinator-mcp serve` を spawn） | Center 自身の部品 |
| peer の代わりの子（`center/src/stand-in.ts:807`。broker へつなぐ stand-in を spawn） | Center 自身の部品 |
| Desktop の sidecar（`desktop/src-tauri/src/center.rs:701` の `.sidecar(SIDECAR_NAME)`） | Center そのものの起動 |
| `desktop/src-tauri/src/center_snippet.rs:156`（`build_claude_command`） | 利用者が貼る接続の command の文を作るだけで、実行しない |
| `center/src/service-supervisor.ts:68`（`spawn(command, args)`） | Center 自身を launchd の下で起こす見張り |
| `center/src/center-name.ts:22`・`server/server/utils/bantou/name.ts:19`（`ioreg`） | 名前の key を作る為に機械の id を読む |
| `center/src/path-env.ts:29`（login shell への問い合わせ） | PATH を取る。エージェントに渡す env の元になる |
| `server/server/utils/bantou/update.ts:41`（`npx` で最新版の確認） | Server 自身の更新 |
| `server/server/utils/bantou/workspace.ts:88`（MCP tool `prepare_workspace` の `execFile`） | Worker の作業の環境（worktree）の用意。実行の前に Bantou が済ませ、結果の `cwd` を `start` に渡す |

追加の走査（2026-12-22。基点と同じ tree。`packages/` の下の test 以外の source で、`spawn`・`spawnSync`・`execFile`・`execFileSync`・`fork`・`Command::new`・`Bun.spawn`・`child_process` を含む file）で見つかった子 process。build・検査の script、e2e、Center の app（`center-app`）、Desktop、Server の起動口の物で、エージェントの実行ではないため、エージェント実行の調査対象外。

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
基点で `@agent-hand/bantou-agent-bridge` の文字を含む source（agent-bridge 自身と test を除く）は 75 file。A.2〜A.8 に載せた 22 file の残り 53 file（import が在る 47、comment だけ 6）を、ここに全部載せる。利用側の共通コードが呼ぶ「実行の操作」ではないが、現在の依存関係として記録する。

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
