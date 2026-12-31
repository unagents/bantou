# center を Linux で npx の起動ラッパーから動かす（systemd の再起動で版を上げる入口）

Issue #273。設計と決定の理由は `docs/design/center-npx-systemd.md`。既存の入口（固定配置の binary + Go 版 supervisord。`docs/ops/center-linux.md`）とは別の unit、別の手順で、既存の入口の file は変えていない。

**実機への配備は未実施。npm の package `bantou-center` は未公開（2026-12-31 の `npm view` で 404）。下の手順は、公開の後に正規の担当（Sam と CAP 経由）と行う物で、この文書の時点では流していない。** 確かめた範囲は末尾の「確かめた事」「未検証」に分けて書く。

## 構成

```
systemd（system unit bantou-center-npx、User=bantou）
  ├ （latest の時だけ、起動の前）npm view bantou-center@latest version を空の cache で問い、版を確定する
  └ /usr/bin/npx -y --prefer-online --package=bantou-center@<確定した版か、固定版> -c "exec bantou-center --service --transport http --bind <addr> --config <file>"
      └ node の起動ラッパー（package bantou-center の bin）
          └ bantou-center の単体 binary（package bantou-center-linux-<x64|arm64> の中。正式成果物と同じ file）
```

- 監督は systemd が直接行う。supervisord は挟まない。
- 起動ラッパーは network へ取りに行かない。host の CPU に合う arch 別 package の binary を探し、sha256 を package の metadata と照合してから、引数・環境・stdio をそのまま渡して起こす（例外: npx が足す `npm_config_call` と `npm_config_package` は除く。#287）。対応は linux/x64 と linux/arm64 だけで、他は 1 行を stderr に出して終了 78。
- 版が `latest` の unit は、起こし直す度にその時点の npm の `latest` を 1 度だけ確定し、その版だけを起こす。固定版（`x.y.z`）の unit は、起こし直しても版は変わらない。
- state・config・workspace は HOME の下に在り、package（npx の cache、`<HOME>/.npm/_npx`）の外。版が替わっても消えない。

## 既存の入口との違い

| | 既存（`center-linux.md`） | この入口 |
|---|---|---|
| unit | `bantou-center.service` | `bantou-center-npx.service` |
| 監督 | systemd → supervisord → binary | systemd → npx → 起動ラッパー → binary |
| 版を上げる手段 | 画面からの更新（入れ替え script）、手での入れ替え | `systemctl restart`（latest の時）、unit の固定版の書き換え |
| 画面からの更新 | 使える（x64） | 使わない。unit が `BANTOU_UPDATE_SCRIPT=disabled-by-npx-unit` を渡して無効にする |
| 取得物の検証 | manifest の署名と sha256 | npm registry の integrity と、起動ラッパーの sha256 の照合。**manifest の署名は実行時に検証しない（既存より弱い点）** |
| host に要る物 | supervisord、binary、更新の script | node 22 以上と npm / npx |

**同じ state を 2 つの入口で同時に使わない。** 2 つ目は center の state の排他で終了 73 になり、unit は起こし直さない。

## 前提

- node 22 以上と npm / npx が system 全体に入っている（`/usr/bin/npx` など、実行 user が実行できる場所。人の HOME 配下の NVM は不可）。入れ方は `docs/ops/server-install.md` 2 章と同じ。
- 外向き通信: `registry.npmjs.org`。起こす度に版を問い合わせる。
- 実行 user（既定 `bantou`）、HOME（既定 `/opt/bantou/center`）、config（既定 `<HOME>/.local/state/bantou-center/center.json`）は既存の入口と同じ物を使う。サービスモードは root を断る。state の dir（config の親）は center が作らないので先に作る（`center-linux.md` 1 章の `install -d` と同じ）。
- arch 別 package は binary を 1 個持つ（0.1.131 で x64 が約 107 MB、arm64 が約 105 MB）。初回と版が替わった時の起動は、取得の分だけ遅い。公開 npm からの所要は未計測。

## 置く物

| 物 | 場所 |
|---|---|
| unit の雛形 | `packages/center/linux/bantou-center-npx.service.in` |
| 描画の script | `packages/center/linux/center-npx.sh`（`render` だけ。stdout に unit を出す。file は書かず、systemctl も呼ばない） |
| 起動ラッパー | `packages/center/npm/launcher/`（`bin/bantou-center.mjs`、`lib/launch.mjs`） |
| package を作る script | `packages/center/scripts/build-npm.mjs`（正式成果物と `manifest.json` から 3 つの package の dir を作る。publish はしない） |
| test | `packages/center/test/linux-npx-dist.test.ts`（render と雛形）、`packages/center/npm/test/launch.test.mjs`（起動ラッパー） |

## 1. 初回の導入（Linux の host、root。未実施の手順）

前提: `bantou-center` が公開 npm に在る。既存の `bantou-center.service` が同じ state で動いている host では、先に 4 章の切替を読む。

```bash
# repo の packages/center/linux/ の 2 file（center-npx.sh、bantou-center-npx.service.in）を同じ dir に置いて流す
# 最新版を追う unit
bash center-npx.sh render --path /usr/local/bin:/usr/bin:/bin > /tmp/bantou-center-npx.service
# 固定版の unit にする時
# bash center-npx.sh render --path /usr/local/bin:/usr/bin:/bin --version 0.1.131 > /tmp/bantou-center-npx.service

# 中身を読んでから置く
cat /tmp/bantou-center-npx.service
install -o root -g root -m 644 /tmp/bantou-center-npx.service /etc/systemd/system/bantou-center-npx.service
rm /tmp/bantou-center-npx.service
systemctl daemon-reload
systemctl enable --now bantou-center-npx
```

`render` の引数（どれも値を 1 つ取る）:

| 引数 | 既定 | 断る値 |
|---|---|---|
| `--path` | 無し（必須） | 空の要素、相対 path、npx の dir を含まない物 |
| `--version` | `latest` | `latest` と `x.y.z` 以外（範囲、他の tag） |
| `--user` / `--group` | `bantou` / user と同じ | `root`、名前として不正な物 |
| `--home` | `/opt/bantou/center` | 相対 path、`.` や `..` を含む物 |
| `--config` | `<home>/.local/state/bantou-center/center.json` | 同上 |
| `--bind` | `127.0.0.1` | 空白や引用を含む物 |
| `--npx` | `/usr/bin/npx` | 相対 path |

断る時は何も出さず終了 2。

## 2. 操作

```bash
systemctl status bantou-center-npx
journalctl -u bantou-center-npx -n 100 --no-pager
systemctl stop bantou-center-npx       # SIGTERM。待ちは 30 秒
```

### 版を上げる（latest の unit）

```bash
systemctl restart bantou-center-npx
journalctl -u bantou-center-npx -n 30 --no-pager | grep -E 'npm latest|起動: app の版'   # 確定した版と、起きた版を見る
```

`systemctl restart` の終了 0 は、版の確定までの成功を示す。その後の取得が失敗した時も 0 なので、起きた版を必ず見る。版は journal の `起動: app の版 <版>` と GraphQL の `centerVersion` で確かめる。

### 固定版へ替える・戻す

1 章の `render` を `--version x.y.z`（戻す時は前の版、追う形へ戻す時は `--version` 無し）で流し直し、unit を置き換えて `systemctl daemon-reload` と `systemctl restart bantou-center-npx`。新しい版で起きない時の戻しは、この固定版の指定で行う。

## 3. 止まった時の見方と復旧

unit の設定: `Restart=on-failure`、`RestartSec=10`、`RestartPreventExitStatus=2 73 78`、5 分に 5 回の上限（`StartLimitIntervalSec=300` / `StartLimitBurst=5`）。

| 終了 | 意味 | unit |
|---|---|---|
| 0 | 正常の停止 | 起こし直さない |
| 2 | 引数の誤り | 起こし直さない |
| 73 | port か state が使用中（別の入口が同じ state で動いている時を含む） | 起こし直さない |
| 78 | 設定・起動条件の誤り。起動ラッパーの断り（未対応の CPU、arch 別 package が無い、sha256 の不一致、版の不一致）も 78 | 起こし直さない |
| 1 など、その他 | registry に届かない・版が無い（`ExecStartPre` の失敗）、center の異常終了、npx の取得の失敗 | 10 秒後に起こし直す。5 分に 5 回で `failed` |

- 起動ラッパーの断りは、journal に `bantou-center (npm launcher): ...` の 1 行で出る。
- `latest` の unit は、registry に届かない時に cache の古い版では起きない。`systemctl restart` が 1 で終わり、journal に `npm error code ECONNREFUSED` などが出る。旧版は止まった後なので、**registry に届かない間は center が止まったままになる**。隔離環境では約 42 秒で `failed` になった。急ぐ時は、cache に在る版の固定版 unit へ替えれば起こせる（起動まで 1 分強掛かる）。
- 確定の直後に registry が落ちた時も、旧版では起きない。npx が確定した版を取得できずに失敗する（journal に `npm error code ETARGET` など）。隔離環境では `failed` まで約 125 秒。確定した版が既に cache に在れば、その版で起きる。
- center が異常終了した時の自動の起こし直しも、同じ確定を通る。
- npx の cache（`<HOME>/.npm/_npx`）には、起こした版ごとに dir が増える（1 つ約 105 MB）。自動では消えない。
- 上限で `failed` になった後（journal に `Start request repeated too quickly`）は、原因を直してから:

```bash
systemctl reset-failed bantou-center-npx
systemctl start bantou-center-npx
```

- 取得した package が壊れている疑いの時（sha256 の不一致が続く時）は、unit を止めてから実行 user の npx の cache（`<HOME>/.npm/_npx`）を別の場所へ移し、起こし直す。state と config はこの dir の外に在る。未実演。

## 4. 既存の入口からの切替（未実施。この Issue では行わない）

公開版と試験結果が揃った後に、正規の担当と行う。順番だけを書く。

1. 既存の unit を止めて無効にする（`systemctl disable --now bantou-center`）。center が終わった事を見る。
2. 1 章で npx の unit を置き、有効にする。state・config はそのまま使う。
3. 戻す時は、npx の unit を `disable --now` してから既存の unit を `enable --now`。既存の binary・supervisord・更新の script は消さずに残しておく。

## 公開する側（未実施。正規の担当と行う）

```bash
# 203 の正式成果物の dir（manifest.json と 2 つの binary）から 3 つの package の dir を作る。binary は build し直さない
node packages/center/scripts/build-npm.mjs --manifest <dir>/manifest.json --bindir <dir> --outdir <出力の dir>
```

- `manifest.json` の `dirty` が false でない物、size か sha256 が合わない物は断って何も書かない。出力先に同名の dir が在る時も断る。
- 公開の順番は arch 別の 2 つが先、入口の `bantou-center` が後（入口が `optionalDependencies` で同じ版を厳密に指す）。公開 npm が約 105 MB の package を受けるかは未確認。

## 確かめた事（2027-01-01 JST、作業 Mac の隔離 container）

環境: linux/arm64、systemd 252、node 22.24.0、npm 10.9.9、container の中だけの npm 互換 registry。binary は v0.1.130 と v0.1.131 の正式成果物。center の project は 0 件。

| 見た事 | 結果 |
|---|---|
| `systemctl restart` だけの版上げ | 0.1.130 → 0.1.131。MainPID が替わり、config と目印の file の hash、state の file 一覧は同じ |
| 停止（3 回と restart） | center の `終了開始: SIGTERM` と `終了` が毎回出た。停止後の process と cgroup の残りは 0。起動直後の停止も 16 回見て残り 0（最初の 1 回だけ、固定版の停止の瞬間に process が 1 件見えた。cgroup の残りは 0 で、再現せず、正体は未確認） |
| 版の確定の直後に registry を停止（cache は 0.1.130 だけ、確定は 0.1.131） | 0.1.130 の起動 0 回、0.1.131 の起動 0 回。`failed` で止まり、復帰後に 0.1.131 で起きた。修正前の unit では同じ試験で 0.1.130 が起きた |
| 版の確定の直後に registry を停止（cache に 0.1.131 在り） | 確定した 0.1.131 で起きた（72 秒） |
| registry 停止中の restart（cache に 0.1.131 在り） | 終了 1。center は 1 度も起きず、`failed` で止まる。復帰後に `reset-failed` と `start` で起きた |
| 固定版 | registry の latest が 0.1.131 でも 0.1.130 のまま。registry 停止中も 73 秒で起きた |
| center の SIGKILL | 自動で起こし直し |
| 同じ port・state の 2 つ目 | 終了 73。1 つ目はそのまま |
| 壊れた config、binary の改変 | 終了 78。起こし直さない |
| 未対応 arch | 終了 78 と理由の 1 行。実機ではなく、起動ラッパーへ `riscv64` を渡して確かめた |

単体試験: `linux-npx-dist.test.ts` 5 件、`linux-dist.test.ts` 7 件、`launch.test.mjs` 14 件が通った。前の 2 つは別 worktree（`wt-204`）の `tsx` を借りて流した。

## 未検証

- x64。
- 公開 npm からの取得（package は未公開）と、公開 npm が約 105 MB の package を受けるか。
- project や session が在る center の停止。
- 画面で更新が無効に見える事（journal の `画面からの更新は使えない` までは見た）。
- 3 章の cache の移動、4 章の手順の実演。
- `packages/center` 全体の typecheck。
