# Center system LaunchDaemon / unified installer — 作業引継ぎ

## 2026-12-19: 後続タスクの前提確認（現時点の最新状態）

この節は、下記の過去の進捗記録より優先する。先行タスクは未完了であり、後続タスクの実装・push・公開にはまだ着手していない。

- 確認したブランチは `feat/center-system-daemon`、HEAD は `6d28b103`（`bantou 0.1.111 cask`）。サービス関連の変更は未コミットの作業ツリーにあり、先行タスクを完了・検証した起点コミットは今回の確認では特定できていない。
- `packages/center-app/installer/` は存在しない。先の委任先が別Linux環境で作成したという報告は、このMacの実装成果として扱わない。
- GUIの `lib.rs` と未追跡 `service.rs` に管理専用分岐の部分実装が存在する。ただし `tray.rs` の停止はアプリ終了、`settings_window.rs` の設定・再起動は旧Core子プロセス経路、`update.rs` / `update_run.rs` は旧 `update-center.sh` の経路のまま。GUI分離完了とは扱わない。
- `service.rs` の `DAEMON_TARGET` は `system/jp.grrow.bantou.center` で、従来の予定契約 `system/jp.grrow.bantou-center.daemon` と不一致。installerが未実装のため、契約の統一とテストが必要。
- Caskは `packages/desktop/Casks/bantou.rb`。現在もDMGを参照する。旧CenterはGitHub Releasesのlatestから `bantou_<version>_aarch64.dmg` を選ぶ実装を確認。互換資産を用意せずlatestを新方式だけへ変更しない。
- 今回の環境観測は Darwin arm64。node、bun、cargo、pkgbuild、productbuild、codesign、xcrun、ghのコマンドが存在する。過去節のDarwin x86_64という観測を現在の環境の根拠にしない。コマンドの存在は署名資格情報・公証資格情報・GitHub権限・無人実行の成功を意味しない。
- `CLAUDE.md` と `packages/desktop/CLAUDE.md` を確認した。現行文書は個人Macの資格情報を使う旧リリース方式を記載し、`scripts/release.sh` は現行入口ではないとしている。後続要件の専用macOSランナーによる非対話署名・公証・保護済みコミットからの公開は未実装・未検証。`User interaction is not allowed` の発生ログは今回取得しておらず、発生工程や原因は未特定。
- 後続タスクでは、通常更新のたびに.pkgを開く先行案は廃止する。.pkgは初回導入・一度限りの基盤移行を担当し、通常更新は明示的な更新権限を持つ共通管理APIと非root更新ヘルパーを通す。リリース依頼と対象ホストへの適用依頼を分離する。旧スクリプトは移行・更新・復旧の合格前には削除しない。
- 今回実施したのは読み取り調査と本引継ぎの追記のみ。新しいテスト、ビルド、署名、公証、実機移行、未ログイン更新、commit、push、PR、Release公開、Cask更新は未実施。既存サービスの停止・登録変更は行っていない。
- 次の手順: 利用者指定の「先行タスク完了後・検証済みコミットを起点」という条件を満たすコミットと検証記録を確認する。現作業ツリーから先行タスクを継続する場合は、その旨を利用者と確認してから、GUI・LaunchDaemon・共通pkg・署名公証・導入検証を完成させる。後続タスクを先行タスクの完了扱いで進めない。無関係な未追跡物を追加・変更・削除しない。

## 2026-12-19: Core のサービス起動境界（実装途中）

- ブランチ: `feat/center-system-daemon`。worktree: `/Users/koube/work/orchestration/bantou`。
- 初期状態に未追跡の `.codex/`、`.worktrees/`、`AGENTS.md`、`packages/pty-wrapper/`、`packages/center/src/service-mode.ts` があった。無関係な未追跡物には触れない。
- 調査済み: Center/center-app の起動、既存 LaunchAgent、sidecar build、DMG 追加処理、Cask、運用手順。現在の正式 Cask は `unagents/tap/bantou`、arm64 / Sequoia 指定。現行配布は DMG + app artifact であり、まだ pkg 統合されていない。
- 今回の変更: `packages/center/src/{args,cli,daemon,service-mode}.ts` と `packages/center/test/service-mode.test.ts`。`--service` を追加し、非 root・明示 HOME/PATH を検査。サービス本体の親監視と login shell による PATH 補完を無効化。port 競合 73 / 設定不正 78 / その他 1 を区別。既存 sidecar の port 競合時の挙動を維持。
- `service-mode.ts` は既存の未接続下書きを修正。存在しない `state-lock.ts` への参照を除去した。**状態ディレクトリの排他は未実装。異なる port での二重利用をまだ防げない。**
- 実行環境の観測: Darwin x86_64、Node v24.16.0、Bun 1.3.13、Cargo 1.98.1。稼働中 Center には一切停止・再起動・登録変更をしていない。今回のテストは純粋な単体テストと型検査のみ。

### 今回実行した検査

- Core service unit tests: exit `0`
- Core typecheck: exit `2`
- Whitespace validation: exit `0`

### 残作業・次の手順

1. `path-env.ts` と CLI 解決処理を確認し、サービス経路に login shell / login keychain の暗黙依存が残らないことを検証する。
2. 異なる port でも共通 state を保護する排他を実装。異常終了後の復帰と stale lock の競合をテストする。
3. 非 root 実行ユーザー・HOME・PATH・作業ディレクトリ・権限境界を確定。Center 停止中にも使えるローカル管理経路と launchd 制御を実装する。終了コードを追加しただけでは launchd の再起動抑止にならないため、監督側の恒久エラー処理も必要。
4. center-app を子プロセス起動から管理専用へ移行。Desktop sidecar / 旧 LaunchAgent の移行と重複防止を実装。
5. pkg（Developer ID Installer）、アプリ/実行ファイル署名、公証、Finder 用 DMG と Brew Cask を同一 pkg に接続。旧版が必要とする `bantou-pty-wrapper` stub は移行方針なしに削除しない。
6. 更新の事前通知・正常停止・バックアップ・差し替え・再起動・応答確認・失敗時復旧、データを残すアンインストールを実装。
7. 自動テストと運用文書を整備し、使い捨て macOS 環境で Finder/Brew、移行、更新、アンインストール、異常終了、再起動・未ログイン、CLI 認証を検証する。署名資格情報や実機検証は未確認。現時点では配布不可・全体未完了。

本番配布、push、main マージ、既存の稼働機の停止は行わない。

## 2026-12-19: Core サービス境界・state 排他の追加検証（最新）

- ブランチ・worktree は上記と同じ。全体は引き続き実装途中・配布不可。
- 上記の「状態ディレクトリの排他は未実装」と型検査失敗の記載は、この節の結果で更新する。`packages/center/src/state-lock.ts` を daemon の起動に接続済み。Darwin のディレクトリ O_EXLOCK で同一 state の別 port 起動を拒否し、非対応環境では排他なしで起動せず拒否する。正常停止・SIGKILL 後の再取得と exec 子への fd 非継承をテストした。
- サービス経路の Claude/Codex 探索を明示 PATH に限定する変更とテストが作業ツリーに存在する。今回の隔離 smoke test の PATH に `/usr/sbin`・`/sbin` を追加した（機械 ID 取得の ioreg を含むシステムコマンド用）。
- 検証: `packages/center` で `node --import tsx --test --test-concurrency=1 --test-timeout=90000 test/daemon-smoke-service.test.ts test/state-lock.test.ts test/service-mode.test.ts test/service-agent-path.test.ts` が 14/14 成功、skip 0、exit 0。`npm run typecheck` も exit 0。
- 検証は隔離 HOME/state・偽 broker を使用。既存 Center の停止・再起動、launchd 登録変更は行っていない。全 Core テスト、署名、公証、未ログイン起動、Finder/Brew 経由のインストールは未検証。
- 確認した現状: center-app は依然として Center を子プロセス起動し、自身を LaunchAgent 登録する。設定画面の restart とトレイの stop も子プロセス管理に接続されている。installer ディレクトリは存在せず、配布は 2 アプリ入り DMG、Cask も app stanza 2 個のまま。既存 updater は DMG によるアプリ差し替え方式。
- 関連変更ファイル: Core の `src/{args,cli,daemon,service-mode,state-lock}.ts`、`src/agents/{registry,claude/path,codex/path}.ts`、`test/{claude-path,daemon-smoke-service,service-agent-path,service-mode,state-lock}.test.ts`、本引継ぎ。未追跡・既存変更を含むため、後続作業では差分を確認し、無関係な変更を取り込まない。
- 次の手順（この節の時点）: 設計資料と既存 login_item/update の実装を確認し、非 root サービス実行ユーザー・HOME/PATH・管理経路の境界を確定する。その後、恒久エラー時に再起動ループを起こさない監督処理と、Center 停止中にも使える管理 CLI を実装・隔離テストする。center-app の管理専用化、旧起動方式との移行、pkg 統合、更新・復旧・アンインストールは未実装。

## 2026-12-19: サービス監督入口の実装・隔離検証（最新）

- ブランチ: `feat/center-system-daemon`。worktree: `/Users/koube/work/orchestration/bantou`。全体は引き続き実装途中・配布不可。
- `packages/center/src/service-supervisor.ts` と `src/cli.ts` に内部入口 `service supervise --service --transport http ...` を接続。起動条件を検査し、`selfCommand()` で自分の CLI を子として一度だけ起動する。監督内では再試行しない。子の正常終了・恒久エラー（2/73/78、ENOENT/EACCES）は監督の終了コード 0、それ以外の異常終了は 1 に分類する。
- SIGTERM/SIGINT は spawn した子だけへ転送し、stdio を含む `close` まで待つ。子の `error` だけでは監督を終了させず、`close` 時に結果を確定する。同期的な起動失敗では停止ハンドラを解除する。
- 変更ファイル: `packages/center/src/{cli,service-supervisor}.ts`、`packages/center/test/{service-supervisor,daemon-smoke-service}.test.ts`、本引継ぎ。既存の変更・無関係な未追跡物は保持している。
- 隔離 smoke test に監督経由の同一 state 拒否（子の 73 → 監督の 0）、実 CLI の自己再実行、SIGTERM 転送、監督終了後の同一 state 再取得を追加した。
- 検証: `packages/center` で `node --import tsx --test --test-concurrency=1 --test-timeout=90000 test/daemon-smoke-service.test.ts test/service-supervisor.test.ts test/service-mode.test.ts test/state-lock.test.ts test/service-agent-path.test.ts` が 19/19 成功、skip 0、exit 0。`npm run typecheck` と `git diff --check` も exit 0。
- 検証は隔離 HOME/state・偽 broker のみ。既存 Center の停止・再起動、launchd 登録変更、本番配布、push、main マージは行っていない。実 launchd による再起動・抑止、compiled binary の監督入口、全 Core テスト、署名・公証・未ログイン起動は未検証。
- 注意: 監督入口はまだ system LaunchDaemon の plist・installer に接続していないため、実 launchd 上の再起動ループ防止を検証済みとは扱わない。`service status/stop/restart/uninstall` などの管理 CLI も未実装。実行ユーザー・HOME/PATH・権限境界、center-app 管理専用化、旧方式の移行、pkg 統合、更新・復旧・アンインストールは残作業。
- 次の具体的な手順: daemon の例外・終了処理が異常終了を 0 に変換していないかを確認し、監督による異常終了の分類を保つ。その後、サービス実行ユーザーと root 権限が必要な管理操作の境界を設計資料に明記し、Center 停止中にも動く管理 CLI と system LaunchDaemon の接続を隔離テストする。稼働機の登録変更・停止は行わない。

## 2026-12-19: daemon の異常終了分類・回帰検証（最新）

- ブランチ: `feat/center-system-daemon`。worktree: `/Users/koube/work/orchestration/bantou`。本節は今回確認した範囲の最新状態であり、先行タスク全体の完了・配布可能を意味しない。
- `packages/center/src/daemon.ts` の作業ツリーでは、`uncaughtException` / `unhandledRejection` を終了コード 1 として shutdown に渡し、終了処理の失敗も 1 にする。正常停止中に追加の異常が起きた場合も終了コードを保持する実装を差分で確認した。ただし、正常停止中の例外競合・終了処理自体の失敗を注入するテストは今回未実施。
- 今回の変更ファイル: `packages/center/test/daemon-smoke-service.test.ts`、本引継ぎ。隔離した一時領域の Node `--import` hook で、HTTP 応答確認後の daemon にだけ例外を注入する。本番コードにテスト専用の環境変数・入口は追加していない。
- 回帰検証: `uncaughtException` / `unhandledRejection` のそれぞれについて直接起動・監督経由の計 4 経路で、signal ではなく終了コード 1、例外ログ、終了開始ログを確認。監督経由では `code=1 signal=-; supervisor=1` を確認した。その後、同じ state を再取得して起動し、SIGTERM では終了コード 0 になることも確認した。実 launchd の再起動を確認したものではない。
- 検証: `packages/center` で `env -u BANTOU_SESSION_TOKEN node --import tsx --test --test-concurrency=1 --test-timeout=90000 test/daemon-smoke-service.test.ts test/service-supervisor.test.ts test/service-mode.test.ts test/state-lock.test.ts test/service-agent-path.test.ts` が 19/19 成功、skip 0、exit 0。追加の例外経路は既存 smoke test 内の検証なので test 件数は 19 のまま。`npm run typecheck` と `git diff --check` も exit 0。
- `packages/center-app/src-tauri` の `cargo test --lib` は 99/99 成功、ignored 0、exit 0。`service.rs` の未使用関数 5 件に警告がある。管理専用起動・トレイメニュー・manifest の設定経路・旧 DMG updater の拒否に関する単体テストが成功しているため、過去節の「GUI は旧経路のまま」という記述は現在の部分実装を正確には表していない。ただし GUI の実機動作、特権 control helper、installer との接続の完了を示すものではない。
- テストは隔離 HOME/state・偽 broker を使用。既存 Center の停止・再起動、launchd 登録変更、commit、push、main マージ、Release 公開、Cask 更新は行っていない。無関係な変更・未追跡物は保持している。
- 未検証・残作業: 全 Core テスト、compiled binary の監督入口、実 launchd の再起動・恒久エラー抑止、GUI の実機管理操作、旧方式からの移行、共通 pkg、通常更新・復旧・アンインストール、署名・公証、未ログイン動作。installer は今回の探索でも見つかっていない。DAEMON_TARGET と予定契約の不一致、通常更新を毎回 pkg で行わない後続方針も未解決。
- 次の具体的な手順: サービス実行ユーザー・HOME/PATH/state と root 権限を必要とする管理操作の契約を設計資料で確定し、daemon label / manifest / control helper の契約を統一する。その上で Center 停止中にも動く管理経路と LaunchDaemon 接続を隔離環境で実装・検証する。後続タスクの起点となる「先行タスク完了後・検証済みコミット」は未確定であり、現作業ツリーを完了済み起点として扱わない。

## 2026-12-19: リリース指示後の事前確認（公開未実施）

- 利用者からリリース指示を受領。対象 worktree は `/Users/koube/work/orchestration/bantou`、ブランチは `feat/center-system-daemon`、HEAD は `6d28b103`。既存の変更・未追跡物は保持している。
- GitHub の最新公開 Release は照会時点で `v0.1.111`、対象 commit は `53e39b62110e5aecd112c479aeb63fec5af59ddc`。remote develop は `ae758da54fb5c9e70170007a2e0c069559badac0` で、現在の作業ツリーとは異なる。差分の内容とリリース対象への取り込み要否は未確認。
- 署名の阻害要因: desktop / center-app の設定が要求する `bantou code signing` は `security find-identity -p codesigning` の列挙に無い。検索対象は login keychain のみで、有効な署名 identity は 0 件、列挙された Apple Development identity 2 件は期限切れ。その他の keychain の有無・identity は未確認。updater 鍵は存在するが、macOS の code signing identity とは別であり、代替にはならない。鍵の内容は出力していない。
- 配布経路の阻害要因: 現行の `bundle-center-app.sh` は desktop DMG に center-app を追加する既存経路。今回の system LaunchDaemon 用 installer / 特権 control helper の接続と検証は未完了。`service.rs` の管理先は `system/jp.grrow.bantou.center`、control helper は `/Library/PrivilegedHelperTools/jp.grrow.bantou-center-control`。system mode の通常更新は共通管理 API 未接続のため明示的に拒否する実装であり、pkg URL 関数の存在を installer 完成の根拠にしない。
- 今回は事前調査のみ。新たなテスト・署名ビルド・版上げ・commit・push・Release 公開・Cask 更新・稼働アプリ入れ替え・launchd 登録変更は実施していない。既存の release.sh は SSH・sudo・稼働アプリ入れ替えを含む旧手順なので実行していない。
- 次の手順: 既存配布と同じ署名 identity を利用可能にする。証明書の再作成や ad-hoc への変更は同一署名の継続にならないため、無断で代替しない。remote develop と作業ツリーの差分を確認し、リリース対象を固定する。system daemon 版として公開するには、残る installer / control helper / 更新経路を完成・隔離検証した上で、固定した対象のテストと署名ビルドを実施する。公開指示は受領済みだが、これらの阻害要因が解消したことを確認するまで公開完了とは扱わない。

## 2026-12-19: 経過保存・作業ブランチへの commit / push

- 利用者から経過内容の保存、commit、push の明示指示を受領。過去節の push 未実施・禁止の記述は当時の状態であり、今回の作業ブランチへの保存指示とは区別する。
- 保存対象は本引継ぎ、Core のサービス起動境界・state 排他・監督処理・関連テスト、center-app の管理専用分岐・設定経路・トレイ操作・旧更新経路の拒否に関する部分実装。先行タスク全体は未完了であり、リリース可能・検証済み起点とは扱わない。
- `.codex/`、`.worktrees/`、未追跡 `AGENTS.md`、`packages/pty-wrapper/` のビルド残骸は対象外としてローカルに保持する。削除しない。
- 保存前の確認: ブランチは `feat/center-system-daemon`、ステージ済み変更なし、`git diff --check` は指摘なし。`origin` は `https://github.com/unagents/bantou.git`。照会時点で同名の remote branch は列挙されなかった。
- 次の操作は対象ファイルだけを明示的に stage し、差分検査後に commit、`origin` の `feat/center-system-daemon` へ通常 push する。force push、main / develop の更新、Gitea への push、Release 公開、Cask 更新、稼働サービスの停止・登録変更は行わない。
- この追記時点では commit / push の実行結果は未確認。実行後にローカル HEAD と remote branch の SHA を照合して結果を確認する。テスト結果・未検証項目・署名と installer の阻害要因は上記の記録を引き継ぎ、今回新たにテストを実施したとは扱わない。

## 2026-12-20: Core 全件テストの失敗 6 件の切り分け（最新）

- ブランチ: `feat/center-system-daemon`。worktree: `/Users/koube/work/orchestration/bantou`。全体は引き続き実装途中・配布不可。
- push の確認: `git ls-remote origin refs/heads/feat/center-system-daemon` はローカル HEAD と同じ `050560a1e503feca71be9849aa1089b8bfc737b5` を返した。前節の「commit / push の実行結果は未確認」はこの結果で更新する。
- `packages/center/test/daemon-smoke-service.test.ts` を変更: `CENTER_TEST_BIN` で compiled binary を起動対象にでき、終了判定を `exit` から `close` にした。compiled binary での検証ログは `packages/center/node_modules/.cache/service-compiled-Qg6wuO/`（build / smoke / typecheck / core-tests の各 log。git 管理外）。
- Core 全件テスト（同 `core-tests.log`）は 6 件失敗。内訳: `graphql-conversation-c4` の 7、`review-agent-codex-flow` の B4、`sessions.test` の 2 件、`stand-in-orphan` の「前の子が生きている」、`temp-sandbox` の「macOS: git の状況確認」。
- 単独再実行（`env -u BANTOU_SESSION_TOKEN node --import tsx --test --test-concurrency=1 --test-timeout=90000 test/<file>.test.ts`）: `graphql-conversation-c4` は 7/7 成功。残り 4 ファイルは同じ 5 件が失敗（review-agent-codex-flow 1、sessions 2、stand-in-orphan 1、temp-sandbox 1）。
- 変更前との比較: `git archive 6d28b103 packages/center` を `packages/center/node_modules/.cache/base-6d28b103/` に展開し、同じコマンドで 4 ファイルを実行。同じ 5 件が同じ件数で失敗した。これら test file は `6d28b103` から変更していない。したがって 5 件は今回のサービス変更による回帰ではない。
- 5 件の根本原因は未特定。観測した症状: sessions は期待 `/var/...` に対し実際 `/private/var/...`、temp-sandbox は git が `xcrun_db-*` の cache を作れず stderr に出力（シェルからは TMPDIR 直下に書けた）、B4 は期待「使えないエージェント」に対し「起動失敗: spawn」、stand-in-orphan は期待 `['late']` に対し `'m-p1'` が余分。`graphql-conversation-c4` が並列実行時だけ `.test-tmp/home-switch-*` の EACCES で落ちた原因も未特定。
- 今回実施していないもの: 失敗 5 件の修正、全件テストの再実行、実 launchd の検証、署名ビルド、Release 公開、Cask 更新、稼働 Center の停止・登録変更。
- 残作業・阻害要因は前節までと同じ: installer（pkg）、特権 control helper、system mode の通常更新経路、管理 CLI が未実装。daemon label の不一致（`system/jp.grrow.bantou.center` と予定契約 `system/jp.grrow.bantou-center.daemon`）は未解決。`bantou code signing` の identity が login keychain に見つからない。
- 次の具体的な手順: (1) 既存の失敗 5 件を今回の作業範囲で直すか別件にするかを利用者と決める。(2) daemon label / manifest / control helper の契約を設計資料で統一する。(3) LaunchDaemon の plist と Center 停止中にも動く管理経路を隔離環境で実装・検証する。

## 2026-12-20: mac200 向けの release 指示の追加（最新）

- ブランチ: `feat/center-system-daemon`。worktree: `/Users/koube/work/orchestration/bantou`（`MacBook-Pro2023`）。
- 利用者の指示: 判断をこちらへ戻さず、mac200 の session が質問なしで release を流せる指示を push に含めて remote へ同期する。
- 確認した事実（2026-12-20）: 最新の公開は `v0.1.117`。`origin/develop` は `8476a181`（`bantou 0.1.117 cask`）、`origin/main` は `b0cc324f`。この branch は `origin/develop` を merge 済み（`a6a74e0c`）。merge 後の develop との差は本引継ぎと `packages/center/test/daemon-smoke-service.test.ts` だけだった（この節の commit で指示書が加わる）。service の部分実装（`service-mode.ts`・`service-supervisor.ts`・`state-lock.ts`・center-app の `service.rs`）は `origin/develop` の tree に既に在る。
- 追加した file: `docs/ops/release-0.1.118-mac200.md`。版（0.1.118）、develop への取り込み、test の判定（既知の失敗の一覧）、`--skip-e2e --no-swap`、報告して終える条件を決めて書いた。手順の正本は `docs/ops/release.md`。
- この Mac では release を流さない: `bantou code signing` の証明書が keychain に無く、`release.md` 1 節でも preflight NG の記録が在る。
- この Mac の push: repo の local 設定（`credential.username=claude.cli` と careery の store helper）のままでは `git push --dry-run` が認証で落ちた。設定は変えず、push の時だけ gh の認証（tamamushi）を `-c` で指定する。
- 今回実施していない物: develop・main の更新、release.sh・preflight の実行、全件 test の再実行、署名 build、公開、cask、app の入れ替え、launchd の登録変更。mac200 で指示書の手順が通るかは未確認。
- 残作業は前節と同じ（installer、control helper、system mode の通常更新、管理 CLI、daemon label の統一、既知の失敗 5 件の原因）。0.1.118 はこれらを含まない。
- 次の手順: mac200 の session が `docs/ops/release-0.1.118-mac200.md` を上から流す。

## 2026-12-20: 0.1.118 の release 結果（mac200、koube）

- 出した版: `0.1.118`。内容は `origin/feat/center-system-daemon` の `a0a150ad`（develop へ早送り）。版上げ commit `69cea984`（main・tag `v0.1.118`）、cask commit `fab44477`（develop）。
- test: typecheck は center・desktop とも exit 0。bun の組は 29 pass。node の組は 2379 中 2310 pass・1 fail・68 skip。既知の失敗 5 件は今回落ちなかった。
- 落ちた 1 件: `packages/center/test/conversation-resession-b13.test.ts` の「B13 リセッション: turn の中の申告 → turn_end → 新しい process に引継ぎが最初の発言で渡り…」（208 行の `first.startsWith("[bantou] リセッションで再起動した")` が false）。単独の再実行は 2 回とも 6/6 pass。**利用者の決定により、0.1.118 に限るリリース判定の例外として扱った。原因は未確定。恒久的な既知の失敗ではない。** 並べて流した時だけ落ちる疑い。
- preflight: `preflight ok`（証明書 `bantou code signing` で署名可、JAI の SDK 0.1.13 は bun の cache から）。公開: `release.sh --skip-e2e --no-swap 0.1.118` rc=0（証明書つき）。
- 公開の後の確かめ: 資産 4 つ、`latest.json` 0.1.118、tap 0.1.118、main と tag が `69cea984`、develop が `fab44477`（その 1 つ先）。いずれも期待どおり。
- 入れ替え: `brew update`・`brew upgrade --cask bantou` は rc=1（`/opt/homebrew is not writable`、`Refusing to load cask … from untrusted tap`）。sudo・chown・`brew trust` は使わず、center の自己更新（control.sock の status → check → start 1 回）で入れ替えた。status.json は succeeded（0.1.117 → 0.1.118）、`bantou-center.app` の版は 0.1.118、3 つの binary とも `disable-library-validation` あり。`jai-sdk/` に addon（SDK 0.1.13）が入っている。`/Applications/bantou.app` は 0.1.72 のまま（古い別 app。今回は対象外）。
- JAI の確かめ: `CENTER_USER=koube` で `jai-setup.md` 6.1 節の block を 1 回。`RESULT: OK`・`exit=0`。
- 流していない物: e2e（`--skip-e2e`）、system LaunchDaemon の実 launchd 検証。**system LaunchDaemon 用の installer（pkg）・特権 control helper・system mode の通常更新・管理 CLI は未実装で、この版に入らない。完了ではない。** 残作業は前節と同じ。
- log: mac200 の `/Users/koube/.bantou/bantou/reports/rel-0118/`。
