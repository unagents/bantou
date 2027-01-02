# ADR: Linux の center を npx の起動ラッパーで起こし、systemd の再起動で最新版へ上げる（#273）

- 作成: 2027-01-01
- 基点: `release/0.1.130` の先頭 `8616d62b`（PR #272 の merge、app の版 0.1.131）
- branch / worktree: `feat/273-center-npx-systemd` / `wt-273-center-npx`
- 範囲: この文書は T1（照合と決定）。実装は T2・T3、隔離試験は T4。現行の正式 release 作業、稼働中の unit、Server、Mac Desktop は変えない。
- 書き方: 【事実】は repo の code / docs、GitHub、npm registry を読んで確かめた事。【実測】は作業 Mac で流して見た事。【決定】はこの ADR で決める事。【未確認】は T4 までに確かめる事。

## 1. 要件（Issue #273 の原文の趣旨）

- 利用者の指示（2027-01-01 02:35 JST）: 「linuxでの起動用ラッパーを用意」「systemdに登録しておけば、今後はsystemdを再起動で版上げ出来る」。
- 現行の Linux Center 単体 binary（Bun compile）は変えない。npm で配る薄い起動ラッパーが、CPU に対応する正式 binary を実行する。
- systemd で service を明示的に再起動した時に、その時点の正式 npm 最新版を取得して起動する。固定版を明示して起こす経路も残す。
- 制約: #200 の Desktop からの更新と Go 版 supervisord 方式は壊さない。sudoers の緩和と既存 Server 設定の変更は禁止。Actions は使わない。公開版が無い状態で既存の systemd unit を置き換えない。

## 2. 照合した事実

### 2.1 現行の Center の起動経路（Linux）

- 【事実】unit の雛形 `packages/center/linux/bantou-center.service.in` は、systemd → Go 版 supervisord（`@BIN_DIR@/supervisord -c ...`）→ 固定 path の `bantou-center --service` の形。`ExecStartPre` / `ExecStartPost` に `update-center-linux.sh recover-pre` / `recover-post` が入る。
- 【事実】同 unit は `User=` / `Group=` を非 root の user にし、`HOME` と `PATH` を明示する。`KillSignal=SIGTERM`、`KillMode=mixed`、`TimeoutStopSec=30`、`UMask=0077`、`Restart=on-failure`、`StartLimitIntervalSec=300` / `StartLimitBurst=5`。
- 【事実】`docs/ops/center-linux.md` の記述: supervisord は終了 78・73・2・0 を起こし直さず、終了 1 と `kill -9` の後は起こし直す。停止の待ちは `stopwaitsecs=20`。
- 【事実】`center-linux.sh` は `systemctl` を呼ばない。binary は sha256 を照合して置く。
- 【事実】#200 と #180 は OPEN、#203 は CLOSED（2026-12-31 に `gh issue view` で読んだ状態）。

### 2.2 Center の引数・終了コード・停止

- 【事実】`packages/center/src/args.ts` が受ける引数は `--config` `--transport` `--port` `--bind` `--service`。不明な引数は Error。`--version` は無い。
- 【事実】終了 73 は port か state の排他（`flock`）が使用中、78 は設定・起動条件の誤り。サービスモードは root、http 以外、HOME 無し、絶対 path でない PATH を断る。
- 【事実】Center は SIGTERM・SIGINT・SIGHUP を `process.once` で受けて後始末する。
- 【事実】起動時に log へ `起動: app の版 <版>（center の package <版>）` を出す（`daemon.ts:129`）。GraphQL の query `centerVersion` が app の版を返す（`graphql/resolvers/query.ts:135`）。
- 【事実】binary に埋まる app の版は `packages/desktop/package.json` の版（今は 0.1.131）。`packages/center/package.json` は `@agent-hand/bantou-center` 0.2.0（private）で別の番号。

### 2.3 既存の更新機構

- 【事実】Linux の Center は、入れ替え script（既定 `/opt/bantou/bin/update-center-linux.sh`、`BANTOU_UPDATE_*` の環境変数で場所を渡す）が在る時だけ画面からの更新を受ける。無ければ使えない。取得は x64 だけ。
- 【事実】この機構は固定 path の binary を入れ替え、supervisord に起こし直させる前提（`docs/ops/update-contract.md`、`docs/ops/update-linux-artifacts.md`）。

### 2.4 正式成果物

- 【事実】release `v0.1.131` に `bantou-center-0.1.131-linux-x64`（107,379,980 byte、sha256 `682f623f…b10ece`）、`bantou-center-0.1.131-linux-arm64`（104,944,758 byte、sha256 `0886eef2…044db7`）、`manifest.json`、`manifest.json.sig`、`SHA256SUMS` が在る。`manifest.json` の `commit` は `591d71d3…`、`dirty` は false。
- 【事実】成果物は `packages/center/scripts/build-linux.ts` が `bun build --compile --target bun-linux-<arch>` で作り、mode 755 にする。

### 2.5 npm の現行規約と名前の衝突

- 【事実】Server は scope 無しの `bantou`（`packages/server/package.json`、0.15.6、`bin` は `bin/bantou.mjs`、`engines.node >=22`）。registry の dist-tag は `latest` 0.15.1、`next` 0.15.6（2026-12-31 に `npm view` で読んだ値）。
- 【事実】Server の unit は `npx -y --prefer-online bantou@<version> --config <HOME>/config.json`。`<version>` の既定は `latest` で、固定版も指定できる（`bantou-server.service.in`、`docs/ops/server-install.md`）。`--prefer-online` の理由は、npx の cache に在る古い版で起動しない為、と同資料に書かれている。
- 【事実】公開 npm で `bantou-center`、`bantou-center-linux-x64`、`bantou-center-linux-arm64` と、`@unagents/` 配下の同名は 404 だった（2026-12-31 の `npm view`）。404 は「今その名前で公開物が見えない」事だけを示す。名前を確保できる事は公開の時まで分からない。
- 【事実】`@agent-hand` scope は、作業 Mac では私設 registry へ向いている。公開 npm の正式 latest を引く名前には使えない。
- 【事実】`docs/ops/release.md` に書かれた npm 公開は Server の `bantou` だけで、検査済みの tgz を `npm publish <tgz>` で出す。

### 2.6 npx の伝播（作業 Mac の実測）

- 【実測】npm 11.13.0 / node v24.16.0、合成 package を `npx -y --package <tgz> <bin>` で起動。npx の pid へ送った SIGTERM は子の node へ届き、子の終了コード 42 が npx の終了コードになった。残った process は無かった。
- 【実測】signal 無しで子が 73 で終わると npx も 73。引数 `--a b` はそのまま子へ渡った。同梱した実行 file は cache へ展開した後も実行可能だった（mode 700）。
- 【実測】Linux（node:22-bookworm-slim、npm 10.9.9 と 11.21.3）では、上と同じ形の `npx <package> <引数>` で SIGTERM が center へ届かなかった。npm が `sh -c` を挟み、npm が渡した SIGTERM で sh だけが終わる。npm も終了 143 で先に終わり、center が残る。sh の子の起動ラッパーへ直に送れば、center は後始末をして 0 で終わった。
- 【実測】`npx --package=<package> -c "exec bantou-center ..."` では sh が起動ラッパーに置き換わる。npm への SIGTERM で center の後始末が終わり、npx は 0 で終わった。後始末に 4 秒掛かる子でも、npm は待って子の終了コードを返した（npm 10.9.9 と 11.21.3）。

## 3. 決定

### 3.1 責務の境界（既存の更新機構との関係）

- 【決定】npx の入口は、既存の「supervisord + 固定 binary + 入れ替え script」とは別の unit、別の導入手順にする。既存の unit 雛形、`center-linux.sh`、`update-center-linux.sh`、`supervisord.conf.in` は変えない。
- 【決定】npx の入口では、版を上げる手段は systemd の再起動（`latest` の時）と unit の固定版の書き換えだけ。画面からの更新（入れ替え script）は使わない。npx の unit は `BANTOU_UPDATE_BIN_DIR` / `BANTOU_UPDATE_HOME` / `BANTOU_UPDATE_CONF` を渡さず、`BANTOU_UPDATE_SCRIPT=disabled-by-npx-unit` だけを渡して画面からの更新を無効にする。
- 【事実】`linuxUpdateOptions`（`packages/center/src/update-linux.ts`）は、`BANTOU_UPDATE_SCRIPT` が絶対 path でない時に更新を使わない分岐へ入る。空文字は既定の `/opt/bantou/bin/update-center-linux.sh` へ落ちるので、無効にするには絶対 path でない値を書く。同じ host に入れ替え script が残っていても、この値で無効になる（`packages/center/test/linux-npx-dist.test.ts` で、script が在る前提の `exists` を渡して確かめた。実機の画面では未確認）。
- 【決定】1 つの state を 2 つの入口が同時に使わない。同じ state で 2 つ目が起きた時は、Center の state の排他で終了 73 になり、unit は起こし直さない（3.5）。旧 unit から移る時は、旧 unit を止めて無効にしてから npx の unit を有効にする。この切替は T5 の後に正規の担当と行い、この Issue では実施しない。
- 【決定】取得物の真正性は npm registry の integrity（lockfile 無しの npx では packument の `dist.integrity`）に依る。既存の更新機構が持つ manifest の署名検証は、npx の入口では実行時に行わない。代わりに、公開前の検査（3.3）で正式成果物との一致を確かめる。これは既存機構より弱い点として導入手順に書く。

### 3.2 package の構成と名前

- 【決定】入口の package は `bantou-center`（scope 無し。Server の `bantou` と同じ流儀）。`bin` は `bantou-center`。中身は node の起動ラッパーだけ。
- 【決定】arch 別の package は `bantou-center-linux-x64` と `bantou-center-linux-arm64`。それぞれ `os: ["linux"]` と `cpu` を宣言し、正式成果物の binary 1 個と、その sha256・元の file 名・app の版を書いた metadata を持つ。
- 【決定】入口の package は arch 別の 2 つを `optionalDependencies` に、同じ版の厳密指定で持つ。npm は host に合う方だけを入れる。
- 【決定】3 つの package の `license` は MIT とし、repo の `LICENSE` を同梱する。repo の `LICENSE`、`packages/` の各 package、公開済みの `bantou` の `license` がどれも MIT なので、それに揃える。
- 【決定】3 つの package の版は app の版（binary に埋まる版。今なら 0.1.131）と同じにする。`npx bantou-center@0.1.131` が app 0.1.131 を起こす、という対応を保つ。
- 【未確認】約 105 MB の binary を持つ package を公開 npm が受けるか、取得に掛かる時間。隔離 registry での pack・publish・取得の所要は T4 で測る。公開 npm の上限は公開の担当と確かめる。受けられない時の代案（release asset を取りに行く形）は、#273 の「同梱元以外のバイナリを取得・実行しない」に反するので、採らずに Sam へ戻す。

### 3.3 ラッパーの契約

- 【決定】arch の選択: `process.platform` と `process.arch` を読み、`linux` + `x64` / `arm64` だけを受ける。対応表に無い組は、対応する組を並べた 1 行を stderr に出して終了 78（Center の「起動条件の誤り」と同じ番号で、unit は起こし直さない）。
- 【決定】binary の解決: 対応する arch 別 package を `require.resolve` で探すだけ。network へ取りに行かない。別の path や環境変数で binary を差し替える口は作らない。見つからない時（optional の導入が落ちた時）は、理由を stderr に出して終了 78。
- 【決定】起動の前に、binary の sha256 を arch 別 package の metadata の値と照合する。合わなければ起こさず終了 78。
- 【決定】引数: ラッパーは自分用の引数を持たず、全部をそのまま binary へ渡す。ラッパーが読む環境変数は `BANTOU_CENTER_EXPECT_VERSION`（3.5）だけ。cwd は変えずに渡す。環境変数も変えずに渡すが、例外として `npm_config_call` と `npm_config_package` だけは除く（npx が自分の `-c` と `--package` を子へ渡す物で、残すと center が起こす npx が失敗する。#287）。stdio は `inherit`。
- 【決定】signal: SIGTERM・SIGINT・SIGHUP を受けたら同じ signal を子へ送り、子の終了を待つ。ラッパーは自分から先に終わらない。
- 【決定】終了: 子が終了コードで終われば同じ番号で終わる。子が signal で死んだ時は `128 + 番号` で終わる。子を起こせなかった時は理由を出して終了 78。
- 【決定】公開前の検査: arch 別 package を作る script は、release の `manifest.json` / `SHA256SUMS` の値と binary の sha256 が合わなければ止まる。binary は build し直さず、203 の正式成果物をそのまま入れる。

### 3.4 起動の形（latest と固定版）

- 【決定】`ExecStart` は Server と同じく npx で起こす。
  - 最新版: `npx -y --prefer-online --package=bantou-center@<起動の度に確定した latest の版> -c "exec bantou-center --service --config <config>"`
  - 固定版: `npx -y --prefer-online --package=bantou-center@<版> -c "exec bantou-center --service --config <config>"`
  - `-c` と `exec` は、停止の signal を center へ届かせる為に要る（2.6）。Server の unit とはここだけ違う。
- 【決定】`latest` か固定版かは、unit を描く時の引数 1 つで決める（既定は `latest`）。固定版の unit では、再起動しても版は変わらない。
- 【決定】node 22 以上と npm / npx は system 全体に入っている前提（Server の設置と同じ）。Center 専用の user、HOME、config、workspace、state は既存のまま使う。npm の cache は、その user の HOME の下（npm の既定）。

### 3.5 監督・停止・取得失敗

- 【決定】監督は systemd が直接行う（systemd → npx → ラッパー → binary）。Go 版 supervisord は挟まない。
- 【決定】`Restart=on-failure` と `RestartPreventExitStatus=2 73 78`。終了 0 は on-failure では起こし直されないので、supervisord の「0・2・73・78 は起こし直さない」と同じ結果になる。`StartLimitIntervalSec=300` / `StartLimitBurst=5` は現行と同じ。
- 【決定】停止は `KillSignal=SIGTERM`、`KillMode=mixed`、`TimeoutStopSec=30`（現行の unit と同じ値）。main pid の npx が SIGTERM を起動ラッパーへ渡し、起動ラッパーが center へ渡す（2.6）。`KillMode=control-group` は採らない。systemd と起動ラッパーの両方から center へ SIGTERM が届き、center は signal を `process.once` で受けるので、2 回目で後始末の途中に落ちうる。
- 【決定】取得失敗は明示して失敗させる。registry に届かない時、版が無い時に、cache の古い版で黙って起きない事を完了条件にする。
- 【実測】`--prefer-online` だけでは、registry に届かない時に約 70 秒後に cache の版で起きた。`npm view --prefer-online` も cache の値を返して 0 で終わった。
- 【決定】`latest` の unit は、起動の度に版を 1 度だけ確定し、同じ起動をその厳密な版に固定する。
  - 確定: `ExecStartPre` が空の cache（`RuntimeDirectory` の下。起動の度に作り直される）で registry へ `latest` を問い、`x.y.z` の形の答えだけを file に書く。届かなければ unit が失敗する。再試行はせず（`--fetch-retries=0`）、応答待ちは 20 秒まで。
  - 起動: `ExecStart` はその file の版で `npx --package=bantou-center@<確定した版>` を起こす。npx へ `latest` は渡さない。その版を取得できなければ npx が失敗し、別の版へは落ちない。
  - 照合: 確定した版を `BANTOU_CENTER_EXPECT_VERSION` で起動ラッパーへ渡す。入っている版と違えば終了 78。
- 【実測】確定だけを足して npx へ `latest` を渡す形では、確定の直後に registry が落ちると、約 72 秒後に cache の旧版で起きた。上の形では旧版の起動は 0 回だった。
- 【事実】確定した版が既に cache に在れば、確定の直後に registry が落ちてもその版で起きる。その時点の最新版と同じなので、旧版への後戻りではない。
- 【決定】固定版の unit では確定をしない。cache に在っても指定と同じ版なので、registry が止まっていても起きられる。
- 【決定】重複起動の防止は、unit が 1 つである事と、Center の state の排他（終了 73、起こし直さない）の 2 段。
- 【決定】state は再起動で消えない。state・config・workspace は package の外（HOME の下）に在り、npx の cache の入れ替えとは別。

### 3.6 版の確かめ方（T4 で使う）

- journal の `起動: app の版 <版>`、GraphQL の `centerVersion`、`systemctl show -p MainPID` の変化、binary の sha256。
- T4 では、port の応答と、token 付きの `centerVersion` を health とした。

## 4. 採らなかった案

| 案 | 採らない理由 |
|---|---|
| ラッパーが release asset を実行時に取りに行く | #273 の「正式 npm package へ同梱元以外のバイナリを取得・実行しない」に反する |
| 1 つの package に両 arch の binary を入れる | 取得が約 212 MB になる。arch の明示的な選択は出来るが、要らない方も毎回取る |
| supervisord の下で npx を起こす | 監督が 2 段になり、systemd の再起動 1 回で版を上げる、という要件に対して部品が増える。既存の supervisord 方式を触る事にもなる |
| `@unagents/` scope で公開する | Server が scope 無しの `bantou` で、現行の規約と揃わない。scope の所有も未確認 |

## 5. 段階

- T2: `packages/center/npm/launcher/`（入口。当初の案 `packages/center-npx/` から、center の package の中へ変えた）と arch 別 package を作る script（`packages/center/scripts/build-npm.mjs`）、fixture の binary での単体試験（arch の選択、引数、signal、終了コード、sha256 の不一致、未対応 arch）。
- T3: npx 用の unit 雛形と描画 script、導入・更新・復旧の手順（`docs/ops/`）。
- T4: 隔離した systemd の環境と隔離の npm 互換 registry で、実 package の旧版 → 新版を `systemctl restart` だけで上げ、版・PID・health・state の保持を見る。取得失敗、未対応 arch、停止・再起動、固定版も見る。公開名への試験 publish はしない（Board の指示 `bb-h2eu8b`）。作業 Mac の Docker は linux/aarch64 なので、手元で見られるのは arm64。x64 は 203 が要り、203 に重い作業を足す前に Sam へ報告する。
- T5: PR（`Closes #273`）、試験結果、固定 SHA の提出。正式公開と既存 unit の切替は、正規の担当と行う。
