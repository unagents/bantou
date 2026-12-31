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

判定（親担当の読み取りによる。2026-12-28 07:19Z に 7 章の形で確定）:

- 既存の minisign 署名の対象は Desktop の `bantou.app.tar.gz` で、Center の Linux binary を対象にした署名は見つかっていない。
- よって Linux Center は「既存の契約で足りない」に当たり、署名付き manifest（OS・arch・実 file の SHA・version を載せ、manifest を既存の方式で署名する）が候補になる。採否は 7 章で確定した。

未確認: テスト用署名の鍵の所在、`build-linux.ts` の署名処理の有無、2 枝と develop の衝突。

## 3. 実行確認に使う host（決定）

- Linux x64 は 203 の既存の隔離環境を使う。
- arm64 は既存の Linux host の経路を確かめてから使う。
- 正式な本番は変更しない。
- 実物で確かめていない arch を成功として扱わない。

## 4. Server の採用済み version（#201、決定）

- 親・子のどちらも latest を自動で採らない。
- 初回に ready になった版を固定する。
- 採用の記録は既存の状態 HOME の中に置く。`adopted.json` は既存の config／状態 HOME の直下（`server.lock` などと同じ directory）でよい。分けるのは実行コードと workspace で、状態のために新しい directory は強制しない（2026-12-28 07:33Z の指示）。
- 壊れた記録は明示のエラーにする。
- unit ごとの更新はしない。

## 5. 着手の順序と write-set

- #201 と #203 は着手できる。#202 と #204 はこの契約の確定後に着手する。
- #201: `packages/server/bin/supervisor.mjs`、`bin/bantou.mjs`、`server/utils/bantou/update.ts`、`test/server/utils/bantou/update.test.ts`、`scripts/install-service.sh`、`scripts/service/bantou-server.service.in`、`com.unagents.bantou.plist.in`、`docs/ops/server-install.md`。2026-12-28 07:33Z の Sam の承認で追加: `packages/server/bin/adopted.mjs`（新規）、`bin/adopted.d.mts`（新規）、`bin/launcher.mjs`、`bin/launcher.d.mts`、`test/server/utils/bantou/adopted.test.ts`（新規）。
- #203: `docs/ops/install-layout.md` と、Center の unit 雛形・installer・Go 版 supervisord の config（develop に無く新規。置き場所は未決定）。
- #202（build・metadata・署名）: `packages/center/scripts/build-linux.ts` など。
- #204（更新の transaction・socket）: `packages/center/src/center-update.ts` など。
- #202 と #204 に共通の schema は、親がこの契約 file（7 章）で固定する。子は 7 章の項目名を変えない。

## 6. 未決定

- x64 の canonical artifact を baseline 版にするかどうか（7.3。旧配布と最低 CPU 要件を確かめてから決める）。
- 共通 schema の型の file（7.6）を誰が作るか（場所と名前は 7.6 で決めた。file はまだ無い）。
- Linux で入れ替え役（macOS の center-app に当たるもの）を何が担うか（8 章）。
- テスト用の既存 fixture の所在（7.1。未確認）。

## 7. 確定（2026-12-28 07:19Z の指示による）

### 7.1 Linux の manifest の署名と検証

- 既存の minisign 方式で、manifest の正確な bytes に署名する。
- 検証の順序: (1) 既に持っている trusted な公開鍵で manifest の署名を検証する。(2) manifest の `version`・`os`・`arch`・`filename`・`sha256`・`size`・`commit` を検証する。(3) artifact を検証する。
- 新しい鍵は作らない。既存の秘密鍵の探索と移送はしない。
- 受入は、テスト専用の既存の正規 fixture で行う。
- 正式な鍵が配備されていない場合、正式な配布は別扱いにする。

### 7.2 共通 schema（#202 が書き、#204 が読む）

- manifest の全体: `version`（app の版。正式な manifest は `X.Y.Z` のみ。公式の更新の parser である `update_release.rs` の `Version::parse` と `update-center.sh` の `is_version` が X.Y.Z のみを通すので、その契約を維持する。接尾辞付きの版（指示で挙がった例は `0.1.127-jaisdk0102.4`）はローカルの版として別扱いにし、この契約では広げない。2026-12-28 07:33Z の指示）、`commit`（build 元の commit）、`files`（配列）。
- `files` の各要素: `os`、`arch`、`filename`、`sha256`（hex）、`size`（byte 数）。
- 現状との差: 未合流の枝の `build-linux.ts`（7a7d858、a11eee1 で同じ内容）は各 file に `name`・`arch`・`bunTarget`・`sha256`・`bytes` を持ち、`os` は無い。#202 で上の項目名に合わせる。
- 署名 file の名前と型の置き場所は 7.6 で定めた。manifest の上記以外の項目は、この契約では定めていない。

### 7.3 x64 の artifact

- x64 は単一の canonical artifact にする。
- baseline 対応は、旧配布と最低 CPU 要件を確かめた上で最適な方を選ぶ（未確認。6 章）。
- file 名の衝突を起こさない。現状の枝は `--baseline` の有無に関係なく `bantou-center-<版>-linux-x64` という同じ名前で出力する。

### 7.4 更新用の socket

- path は既存の HOME 配下のもの（`packages/center/src/center-update.ts` の `DEFAULT_CONTROL_SOCKET`。`~/.local/share/bantou/center-update/control.sock`）を使う。
- service の user 専用にする（0700、`UMask=0077`）。
- op は既存の契約（`status`・`check`・`start`）を使う。

### 7.5 未合流の枝と分担

- 未合流の枝からは必要な file だけを取り込み、出所を記録する。枝全体の merge はしない。
- #203 の固定配置（1 章）と競合させない。
- 子への分担は Sam が行う。親は子へ追加の依頼をしない。

### 7.6 型・file 名・共有 module の場所（2026-12-28 07:21Z の指示により親が決定）

- 共有 module: `packages/center/src/update-manifest.ts`。#202（`packages/center/scripts/build-linux.ts`）と #204（`packages/center/src/center-update.ts`）の両方がここから import する。
  - 根拠: 両者とも `packages/center` の中にある。`scripts` から `../src/` を import する既存例がある（`scripts/jai-sdk-check.ts`、`scripts/jai-think-check.ts`）。`packages/protocol` は center から `^0.2.0` の版指定で参照されていて、そこへ置くと版上げが絡む。
  - この file はまだ無い。作る担当は Sam の分担による（6 章）。
- manifest の file 名: `manifest.json`（未合流の枝の `build-linux.ts` の出力名のまま）。
- 署名 file の名前: `manifest.json.sig`。既存の形（`bantou.app.tar.gz.sig`。対象の file 名に `.sig` を付ける）に合わせた。
- 型（項目名は 7.2 のまま）:

```ts
export interface UpdateManifestFile {
  os: string; // "linux"
  arch: string; // "x64" | "arm64"（枝の出力名 `linux-<arch>` の値）
  filename: string;
  sha256: string; // hex
  size: number; // byte 数
}
export interface UpdateManifest {
  version: string;
  commit: string;
  files: UpdateManifestFile[];
}
```

- 未確認: 未合流の枝の `build-linux.ts` に署名処理は見つかっていない（検索で該当 0 行）。minisign のテスト用 fixture は file 名の検索では見つかっていない。

## 8. #204 向けの既存実装の整理（2026-12-28 に読み取りで確かめた事実）

専任の担当が決まるまでの整理。実装の変更はしていない。

### 8.1 socket（`packages/center-app/src-tauri/src/update_socket.rs`、556 行）

- 1 接続 1 要求。JSON 1 行を受け、JSON 1 行を返す。
- `{"op":"status"}`・`{"op":"check"}` → `{"ok":true,"status":{…}}`。`{"op":"start","version":"X.Y.Z","workingSessions":[…]}` → `{"ok":true}`。拒否は `{"ok":false,"code":"…","message":"…"}`。
- この file にある拒否 code: `bad_request`（要求を解釈できない）、`failed`（check の失敗）。start の拒否 code は `update.rs` の `Refusal` から来る（一覧は未確認）。
- 上限: 要求 64 KiB、要求全体と応答の時間 5 秒、同時接続 32。
- directory は 0700 で作る（`update_run.rs` の `ensure_dir`）。別の instance が listen 中なら bind しない。居ない instance の socket file は消す。

### 8.2 入れ替え役（`update_run.rs`、282 行）

- 入れ替え役は `update-center.sh`。app の bundle の resource を `~/.local/share/bantou/center-update/` へ複製し、別 session（`setsid`）で動かす。
- 引数: `--version`、`--url`、`--sha256`、`--working`。
- 結果は同じ directory の `status.json`（`schema: 1`）。file に出てくる state の語: `downloading`、`staging`、`verifying`、`rolling_back`、`succeeded`、`failed`、`rolled_back`。
- 未確認: `update-center.sh` の中身と repo 内の置き場所（`packages/center-app/src-tauri/resources` は無い）。

### 8.3 center 側（`packages/center/src/center-update.ts`、370 行）

- center-app の socket への中継。center 自身は入れ替えない。
- 待ち時間: status 2 秒、start 10 秒、check 60 秒。購読の見直し間隔 1.5 秒。応答 1 行の上限 1 MiB。
- 画面向けの state: `idle`・`checking`・`available`・`updating`・`succeeded`・`failed`。止まった run の判定 `STALE_RUN_MS` は 10 分。
- `platform|darwin|linux` で検索して、OS の分岐は無かった。socket が無い時の文言は「常駐の bantou-center.app の下で動いていない」で、macOS の app を前提にしている。

### 8.4 #204 で決める事（未決定）

- Linux で socket を持ち、入れ替えを実行するもの（macOS では center-app）。
- 7.1 の検証（署名 → manifest → artifact）を行う場所。現状の macOS の経路は sha256 だけを渡す。
- 固定 path（1 章）での入れ替えと rollback の手順。

### 8.5 既存の入れ替え役の transaction（`packages/center-app/scripts/update-center.sh`、800 行。2026-12-28 に読み取りで確かめた事実）

- state の順: `downloading` → `checking` → `staging` → `stopping` → `replacing` → `starting` → `verifying` → `succeeded`。
- 止める前（`STOPPED=0`）の失敗は `failed`（center は動いたまま。dl と stage を消す）。止めた後（`STOPPED=1`）の失敗は `rolling_back` → `rolled_back`、戻せなければ `rollback_failed`。
- 終了 code: 0 = succeeded、1 = failed・rolled_back・rollback_failed、2 = state dir を使えない、3 = 別の更新が動いている。
- lock: 1 行目が pid、2 行目がその process の開始の時刻。持ち主が居ない lock だけを消す。入れ替えの直前に `lock_mine` で持ち主を確かめる。
- 検査は center を止める前に全部行う（sha256、版、署名、戻す先になる今の app の署名、空き、stage・bak と app が同じ volume である事）。
- 入れ替えは `mv` 2 回（今の app を `bak/<時刻>/` へ、stage の app を app の場所へ）。同じ volume なので rename になる。
- rollback（`roll_back`）: 前の center が動き続けていれば何も変えない。そうでなければ、新しい app を stage へ退け、bak の app を戻し、版と署名を確かめ、起こして同じ確かめをする。
- 終わり方: `EXIT` の trap（`on_exit`）が、signal や bash の error で終わった時も同じ後始末（`recover`）をする。後始末の間は INT・TERM・HUP を無視する。
- 再起動時の復元: script に、前の run の続きを自動で行う処理は無い。次の run は、app が無ければ「前の app が bak に在る」と書いて `failed` にする。前の run の dl の残りは消す。
- 止まった run の判定は読む側が行う。center-app は、途中の state で pid が居なければ `Stalled` と見る（`update_run.rs` の `parse_run`）。center は `updatedAt` が 10 分より古い途中の state を止まったと見る（8.3）。
- macOS だけの部分: dmg、`hdiutil`、`ditto`、`codesign`、`launchctl bootout`、`open`、Info.plist の版。

### 8.6 Linux の最小具体案（案。未決定。#204 の担当が実物で確かめて確定する）

- 版の形: 正式な manifest の `version` は `X.Y.Z` のみ（7.2 と共有 module のまま。2026-12-28 07:33Z の指示）。
- 入れ替え役は、center の unit とは別の process にする（center を止めても一緒に止まらない事。macOS では `setsid`）。何がそれを起こすかは未決定（8.4）。
- state の語・終了 code・lock・`status.json`（`schema: 1`）は 8.5 のものをそのまま使う。center 側（8.3）の読み方を変えない。
- 順:
  1. `manifest.json`・`manifest.json.sig`・artifact を取る（`downloading`）。
  2. 7.1 の順で検証する（`checking`）。署名 → manifest の項目（共有 module `packages/center/src/update-manifest.ts`）→ 自分の `os`・`arch` の要素の `sha256` と `size`。あわせて、今の実行 file の sha256 を記録し、戻す先として使える事、空き、stage・bak と `/opt/bantou/bin` が同じ filesystem である事を確かめる。1 つでも通らなければ止めない。
  3. stage に置き、実行 bit を付け、sha256 をもう一度確かめる（`staging`）。
  4. center を止める（`stopping`）。ここから後の失敗は戻す。
  5. 今の `/opt/bantou/bin/bantou-center` を bak へ rename し、stage の file を固定 path へ rename する（`replacing`）。
  6. center を起こす（`starting`）。
  7. 新しい版で応答する事を確かめる（`verifying`）→ `succeeded`。
- 4 と 6 の止める・起こすの手段: Go 版 supervisord の Unix API を想定する。ただし未確認。repo を `supervisord|unix_http_server|supervisorctl|xmlrpc|RPC2` で検索して、この契約 file の 5 章以外に記述は無かった。socket の path、呼び出しの名前、権限、止めた後に supervisord が自動で起こし直すかどうかは、3 章の隔離環境の実物で確かめてから決める。
- rollback: 8.5 と同じ判定にする。前の center が動き続けていれば何も変えない。そうでなければ、固定 path の file を退け、bak の file を戻し、sha256 が手順 2 で記録した値と同じ事を確かめ、起こして同じ確かめをする。戻せなければ `rollback_failed` と、手で戻す手順を log に書く。
- 再起動時の復元（既存の script に無い部分。新規の案）:
  - 手順 4 の前に、transaction の記録（前の版、前の file の sha256、bak の path、新しい版）を state dir へ一時 file からの rename で書く。
  - 入れ替え役の起動時に、lock の持ち主が居らず、`status.json` が途中の state なら、前の run が止まったと見る。
  - 止まった state が `downloading`・`checking`・`staging` なら、dl と stage を消して `failed` にする（center は触らない）。
  - `stopping` より後なら、記録を使って rollback と同じ手順で前の版へ戻し、`rolled_back` か `rollback_failed` にする。新しい版のまま続行はしない。
  - 実装（2026-12-28、`packages/center/linux/update-center-linux.sh` の `recover`）: file を戻した後に `ctl start center`（apply と同じ限定回数のやり直し）で起こし、Running を確かめられた時だけ `rolled_back`（exit 0）。supervisord が応答しない、または起こせない時は、binary は戻っているが起動は未確認なので `rollback_failed`（exit 1）にし、成功として扱わない。
  - 誰がいつ呼ぶか（2026-12-29）: unit の起動時に二段で呼ぶ。`ExecStartPre` の `recover-pre` は supervisord が起きる前なので file だけを戻し（`.bantou-center.prev` が在る時。`recover-pending` に戻す binary の sha256 を置き、state は `rolling_back`）、戻せなければ `rollback_failed` で exit 1。`ExecStartPost` の `recover-post` は印が在る時だけ、Running が続く事と sha256 を確かめて `rolled_back`（exit 0）か `rollback_failed`（exit 1）を書き、印を消す。別の更新が lock を持つ時は両方とも何もせず exit 0。手で流す `recover`（supervisord が動いている時用）は残す。
  - 確認の範囲: `packages/center/linux/test/update-center-linux.test.mjs`（fake の supervisord）で 19 pass。実物の systemd の unit からの呼び出しは未検証。

### 8.7 受入試験（案。実物で確かめていない arch を成功として扱わない。3 章）

隔離環境で、7.1 のテスト専用の fixture を使う。fixture の所在は未確認（6 章）。

1. 正常: 新しい版へ入れ替わり、`succeeded`、固定 path の file の sha256 が manifest の値と同じ、center が新しい版で応答する。
2. 署名が違う manifest: `failed`。center は止まらず、固定 path の file は変わらない。
3. manifest の項目の不正（`version` が `X.Y.Z` でない、自分の `os`・`arch` の要素が無い、`sha256`・`size` の形が違う）: `failed`。center は止まらない。
4. artifact の sha256 または size が manifest と違う: `failed`。center は止まらない。
5. 新しくない版: 拒否 code `not_newer`（既存の `update.rs` の code）。
6. 同時に 2 つ: 後の方は終了 code 3、拒否 code `busy`。先の方は影響を受けない。
7. 止めた後の失敗（新しい版が起きない file を使う）: `rolling_back` → `rolled_back`。固定 path の file の sha256 が前の値に戻り、center が前の版で応答する。
8. 戻せない場合（bak の file を消しておく）: `rollback_failed`。log に手で戻す手順が在る。
9. 途中で止める（TERM）: 止める前なら `failed`、止めた後なら `rolled_back`。lock が残らない。
10. 再起動時の復元: `staging` の途中と `replacing` の途中で入れ替え役を KILL し、次の起動で 8.6 の通りの最後の state になる。
11. 持ち主が居ない lock: 残った lock が在っても、次の更新を始められる。
12. socket: directory が 0700、op は `status`・`check`・`start` だけ、別の user から接続できない（7.4）。
13. x64 と arm64 のそれぞれで 1 と 7 を行う。行っていない arch は「未実施」と記録する。

### 8.8 Linux の更新の取得先と公開鍵（2026-12-28 08:30Z の Sam の指示で固定）

改訂（2026-12-31 20:07Z の Sam の指示。#276）: Linux は `LATEST_URL` を使わない。Latest は Mac の公開先を指すため。

- 取得先は、同じ repo の release の一覧（`https://api.github.com/repos/unagents/bantou/releases?per_page=100`）。
- 候補は、tag が `vX.Y.Z` で、draft でも prerelease でもなく、`manifest.json` を持つ release。そのうち版が最も新しい 1 件を選ぶ。
- 選んだ release の検証（8.9 の 1〜6）、`DOWNLOAD_PREFIX`、公開鍵は変えない。検証が落ちた時は更新せず、古い版へ戻らない。
- 下の決定と 8.9 の `LATEST_URL` は、Linux では、この選び方に読み替える。Mac は変えない。

決定:

- 取得先と公開鍵は、既存の Center／Tauri updater の設定と公開鍵を再利用する（署名の信頼元は同じ）。新しい鍵と新しい URL は足さない。
- test は、fixture の URL と fixture の公開鍵を注入するだけにする。本番の URL と鍵を test から使わない。

現状（2026-12-28 に親の枝 `9eecaf80` を読み取りで確かめた事実）:

- 取得先: `packages/center-app/src-tauri/src/update_release.rs` の `LATEST_URL`（`https://api.github.com/repos/unagents/bantou/releases/latest`）と `DOWNLOAD_PREFIX`（`https://github.com/unagents/bantou/releases/download/`）。asset の URL が `DOWNLOAD_PREFIX` で始まる事を確かめている。
- 同じ file が組み立てる asset の名前は `bantou_<版>_aarch64.dmg` だけ。Linux の artifact 用の URL の組立は、既存の実装に無い。
- 公開鍵: `packages/desktop/src-tauri/tauri.conf.json` の `plugins.updater.pubkey`（文字列、152 文字）。同じ場所の `endpoints` は `https://github.com/unagents/bantou/releases/latest/download/latest.json`。
- `packages/center-app/src-tauri` の `tauri.conf.json` と `Cargo.toml` を `updater|pubkey|endpoints` で検索して、該当行は無かった。
- `packages/center/src` と `packages/center/scripts` を `tauri\.conf\.json|desktop/src-tauri` で検索して、該当行は無かった。center から Desktop の設定を読む code は無い。

未決定だった事（2026-12-28 08:40Z に Sam が決定した。決定は下の 8.9。この一覧は古い状態）:

- Linux の center が公開鍵を得る経路（既存の実装に無い）。値の正本は上の `plugins.updater.pubkey` とし、写しを別の正本として持たない。
- Linux の取得で使う asset の名前（`manifest.json`・`manifest.json.sig`・artifact）と、release の答えからの選び方。URL は `DOWNLOAD_PREFIX` で始まるものだけを受ける想定。

未確認: 上の公開鍵に対応する鍵で Linux の manifest に署名した release は、まだ無い（実物で確かめていない）。

### 8.9 Linux の公開鍵の経路と、取得する asset（2026-12-28 08:40Z の Sam の決定で固定）

決定（公開鍵）:

- 公開鍵の単一の正本は `packages/desktop/src-tauri/tauri.conf.json` の `plugins.updater.pubkey`（公開の値）。
- Linux の center へは、build の時に正本から共有または埋め込む。
- 実行の時に Desktop の file を読まない。秘密鍵と新しい鍵は要らない。

決定（取得）:

- manifest・署名・artifact は、#202 の正式な命名のものを、同じ release から、既存の `LATEST_URL` と `DOWNLOAD_PREFIX` で取る。
- 対象の os・arch・version の asset を厳密に選ぶ。
- 検証 NG と、asset が存在しない場合は fail closed（更新しない）。

既存の配布 URL の構造（`packages/center-app/src-tauri/src/update_release.rs` を読み取りで確かめた事実）:

- release の答えは `LATEST_URL` から取る。版は `tag_name` から読む（先頭の `v` は外す）。
- asset は答えの `assets[]` から `name` で選び、`browser_download_url` が `DOWNLOAD_PREFIX` で始まり、かつ asset の名前で終わるものだけを受ける。
- 同じ file の test の答えの例では、asset の URL は `<DOWNLOAD_PREFIX>v<版>/<asset の名前>`（例: `https://github.com/unagents/bantou/releases/download/v0.1.81/bantou_0.1.81_aarch64.dmg`）。
- 同じ例の release は `latest.json` という asset も持つ。下の Linux の名前と重ならない。

#202 の出力の具体名（#202 の枝 `2461085f` の `packages/center/scripts/build-linux.ts`・`sign-manifest.mjs`・`docs/ops/update-linux-artifacts.md` を読み取りで確かめた事実）:

- artifact: `bantou-center-<版>-linux-<arch>`。`<arch>` は `x64` か `arm64`。`<版>` は `packages/desktop/package.json` の版（`X.Y.Z`）。
- manifest: `manifest.json`。項目は `version`、`commit`、`files[]`（`os`、`arch`、`filename`、`sha256`、`size`）。`--arch` の既定は `all`（x64 と arm64）。
- 署名: `manifest.json.sig`。
- `SHA256SUMS` も出る。読み手の検証は 7.1 の順（署名 → manifest の項目 → artifact）。

選び方（上の決定と事実からの帰結。#204 が実装する）:

1. `LATEST_URL` の答えの `assets[]` から、名前が `manifest.json` と `manifest.json.sig` のものを選ぶ。
2. 署名を検証した manifest の `version` が、release の `tag_name` の版と同じ事を確かめる。
3. manifest の `files[]` から、`os` が `linux` で `arch` が自分の arch の 1 件を選ぶ。その `filename` が `bantou-center-<版>-linux-<arch>` と同じ事を確かめる。
4. `assets[]` から、名前がその `filename` と同じものを選ぶ。
5. どの asset も、URL が `DOWNLOAD_PREFIX` で始まり、asset の名前で終わる事を確かめる。この確認は release の答えの URL に対するもの。取得は redirect を 1 hop ずつ追い、redirect 先は https だけを許す（host は制限しない。https でない redirect 先へは通信せずに失敗し、redirect が 5 回を超えても失敗する）（中身は署名と、検証済み manifest の byte 数・sha256 で確かめる）。
6. 1〜5 のどれかが満たされない場合と、検証 NG の場合は、更新しない。

未確認・未実施:

- Linux の asset（`manifest.json`・`manifest.json.sig`・`bantou-center-<版>-linux-<arch>`）を持つ release は、実物で確かめていない。release へ載せる手順も、読んだ範囲では見つかっていない。
- build の時に公開鍵を埋め込む実装と、取得（download）の実装は、まだ無い。
- 上の具体名は #202 の担当との照合の前（照合の結果はこの節へ追記する）。
