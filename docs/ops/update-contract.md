# Center／Server の更新機構の固定契約（#200、最小版）

親 Issue #200 の子（#201 UPD-E、#202 UPD-B、#203 UPD-D、#204 UPD-C）が共有する契約。決定は 2026-12-28 07:13Z の指示による。「現状」は同日に読み取りで確かめた事実で、確かめていない事は「未確認」と書く。

## 1. 配置（決定）

- Center の実行 file の固定 path は `/opt/bantou/bin/bantou-center`。
- HOME は Server と Center で分ける（`docs/ops/install-layout.md` 1 章。Server `/opt/bantou/server`、Center `/opt/bantou/center`）。
- 旧配置の `releases/<版>/` と `current` の symlink は廃止する。
- unit と installer の固定 path への移行は #203、更新の transaction は #204 が担当する。
- PR #142 は全体を merge しない。必要な既存の file・commit だけを、出所を照合した上で再利用する。lock の安全機構は維持する。

現状:

- `docs/ops/install-layout.md` 3 章の Center の ExecStart は `/opt/bantou/center/.local/opt/bantou-center/current/bantou-center` で、固定 path とは別（#203 で書き直す）。
- develop に Center の Linux 用 unit の雛形と installer は無い。
- 未合流の枝 `feat/center-linux-dist`（7a7d858）と `feat/center-linux-lock`（a11eee1）に `packages/center/linux/`、`scripts/build-linux.ts`、`docs/ops/center-linux.md` がある。枝の unit は `@PREFIX@/current/` を起動し、`center-linux.sh` は `/opt/bantou-center/releases/<版>` と `current`・`previous` の symlink を使う（廃止の対象）。

## 2. 成果物の metadata と署名

決定:

- metadata に OS、arch、実 file の SHA、version を入れる。
- 既存の署名が binary を対象にしているなら、それを維持し、metadata との結び付きも検証する。
- 既存の契約で足りない場合は、署名付き manifest を候補とし、根拠を示す。
- 新しい鍵の作成と鍵の移送はしない。実証は既存のテスト用署名で、隔離した環境で行う。

現状（既存の署名検証方式と公開鍵の所在）:

- Desktop: `packages/desktop/src-tauri/tauri.conf.json` に updater の `endpoints`（GitHub Releases の `latest.json`）と `pubkey` がある。`packages/desktop/scripts/make-latest-json.sh` は `bantou.app.tar.gz.sig`（minisign 署名）を `latest.json` に入れる。platform は `darwin-aarch64` だけ。署名の対象は `bantou.app.tar.gz`。
- Center（macOS、`packages/center-app/src-tauri/src/update_release.rs`）: release の asset の `digest`（`sha256:`）から dmg の sha256 を取り、更新の実行へ `--sha256` で渡す（`update_run.rs`）。`packages` の `.rs` を `minisign|pubkey` で検索して、該当行は無かった。
- `packages/center/src/center-update.ts` を `sha256|minisign|signature|pubkey|verify` で検索して、該当行は無かった。
- Linux（未合流の枝の `build-linux.ts`）: 出力は `bantou-center-<版>-linux-<arch>`、`SHA256SUMS`、`manifest.json`。`manifest.json` に OS・署名・URL の項目は無い。

判定（親担当の読み取りによる。承認待ち）:

- 既存の minisign 署名の対象は Desktop の `bantou.app.tar.gz` で、Center の Linux binary を対象にした署名は見つかっていない。
- よって Linux Center は「既存の契約で足りない」に当たり、署名付き manifest（OS・arch・実 file の SHA・version を載せ、manifest を既存の方式で署名する）が候補になる。採否は未決定。

未確認: テスト用署名の鍵の所在、`build-linux.ts` の署名処理の有無、2 枝と develop の衝突。

## 3. 実行確認に使う host（決定）

- Linux x64 は 203 の既存の隔離環境を使う。
- arm64 は既存の Linux host の経路を確かめてから使う。
- 正式な本番は変更しない。
- 実物で確かめていない arch を成功として扱わない。

## 4. Server の採用済み version（#201、決定）

- 親・子のどちらも latest を自動で採らない。
- 初回に ready になった版を固定する。
- 採用の記録は既存の状態 HOME の中に置く。
- 壊れた記録は明示のエラーにする。
- unit ごとの更新はしない。

## 5. 着手の順序と write-set

- #201 と #203 は着手できる。#202 と #204 はこの契約の確定後に着手する。
- #201: `packages/server/bin/supervisor.mjs`、`bin/bantou.mjs`、`server/utils/bantou/update.ts`、`test/server/utils/bantou/update.test.ts`、`scripts/install-service.sh`、`scripts/service/bantou-server.service.in`、`com.unagents.bantou.plist.in`、`docs/ops/server-install.md`。
- #203: `docs/ops/install-layout.md` と、Center の unit 雛形・installer・Go 版 supervisord の config（develop に無く新規。置き場所は未決定）。
- #202・#204 の write-set は未確定。

## 6. 未決定

- Linux Center の署名の形（2 章の判定の採否）。
- `--baseline` の file 名、更新用 socket の path の所有と権限、2 枝からの取り込み方。
