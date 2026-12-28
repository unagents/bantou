# center を Linux で動かす（固定版の単体バイナリ + systemd）

Issue #141（親 #139）。macOS の配布（`packages/desktop/scripts/build-sidecar.ts`、launchd、`docs/ops/center-server.md`）は変えていない。この文書は Linux の側だけを書く。

**実機への配備は未実施。** 下の「確かめた事」は、作業 Mac の Docker（debian:12、aarch64）の中での結果。実機で確かめる事は「未検証」に挙げてある。

## 前提（重要）

- **binary は、Linux の state 排他（#139 の A 担当、`feat/center-linux-lock` の `ecdfc802` 以降）を含む commit から作る。** それを含まない commit（基点 `b1e7aebb` など）から作った binary は、Linux では `state の排他に未対応のため起動しない` で終了 78 になる（確認済み）。
- `/etc/machine-id` が要る。無い環境（素の container）では `機械の ID を読めない` を出して終了 1 になった（確認済み。systemd の動く host には通常在る）。
- サービスモード（`--service`）は root を断る（終了 78）。専用の非 root の user で動かす。
- state の dir（config の親 dir）は center が作らない。先に作る（無ければ終了 78）。

## 置く物

| 物 | 場所 |
|---|---|
| build の入口 | `packages/center/scripts/build-linux.ts`（`npm run build:linux`） |
| unit の雛形 | `packages/center/linux/bantou-center.service.in` |
| 配置の script | `packages/center/linux/center-linux.sh`（`render` / `stage` / `switch` / `rollback` / `status`。systemctl は呼ばない） |
| test | `packages/center/test/linux-dist.test.ts`（render と雛形。macOS でも Linux でも流れる） |

host の上の配置（既定の prefix `/opt/bantou-center`）:

```
/opt/bantou-center/releases/<版>/bantou-center
/opt/bantou-center/current  -> releases/<版>     （unit の ExecStart が指す）
/opt/bantou-center/previous -> releases/<1 つ前の版>
/var/lib/bantou-center/state/center.json          （config。親 dir が state）
/etc/systemd/system/bantou-center.service
```

## 1. binary を作る（作業 Mac）

```bash
cd packages/center
npm run build:linux                     # x64 と arm64。出力は dist-bin/linux/（git 管理外）
npm run build:linux -- --arch arm64     # 片方だけ
npm run build:linux -- --baseline       # x64 を AVX2 の無い CPU 向けに作る
```

- 出力: `bantou-center-<app の版>-linux-<arch>`、`SHA256SUMS`（`sha256sum -c` で読める）、`manifest.json`（`appVersion`・`serverVersion`・`bunVersion`・`commit`・`dirty`・file ごとの `sha256` と `bytes`）。
- 版は macOS の sidecar と同じ契約: `packages/desktop/package.json` の版を `BANTOU_PAIR_APP_VERSION`、`packages/server/package.json` の版を `BANTOU_PAIR_SERVER_VERSION` として埋め込む。埋め込まれた事は build が binary の中身で確かめ、埋まっていなければ落ちる。
- 配る binary は `manifest.json` の `dirty` が `false` の物にする（commit していない変更が在ると `true`）。
- JAI の SDK は binary に入らない（macOS と同じ。`packages/center/README.md` の「単体バイナリ」）。

## 2. 初回の導入（Linux の host、root）

```bash
useradd -m -d /var/lib/bantou-center -s /usr/sbin/nologin bantou-center
install -d -o bantou-center -g bantou-center -m 700 /var/lib/bantou-center/state
# config を置く（owner は bantou-center、mode 600）。項目は packages/center/README.md。http の token は 12 字以上
$EDITOR /var/lib/bantou-center/state/center.json

# binary と SHA256SUMS、packages/center/linux/ の 2 file を host へ運んでから
V=<版>; A=<x64|arm64>
sha256sum -c SHA256SUMS
bash center-linux.sh stage  --binary bantou-center-$V-linux-$A --version $V --sha256 "$(grep "linux-$A\$" SHA256SUMS | cut -d' ' -f1)"
bash center-linux.sh switch --version $V

bash center-linux.sh render --user bantou-center --home /var/lib/bantou-center --path /usr/local/bin:/usr/bin:/bin \
  > /etc/systemd/system/bantou-center.service
systemd-analyze verify /etc/systemd/system/bantou-center.service   # 何も出なければよい（誤りが在っても終了は 0。出力で見る）
systemctl daemon-reload
systemctl enable --now bantou-center
systemctl status bantou-center; journalctl -u bantou-center -n 30   # 「起動: app の版 <版>」を見る
```

- `render` は何も書かない（標準出力へ出すだけ。macOS でも動く）。`--path` は絶対パスだけ・空の要素なし（center が断る値は置く前に断る）。claude・codex を置いた dir を含める。
- `render` の任意の引数: `--group`（既定は user と同じ）、`--prefix`（既定 `/opt/bantou-center`）、`--bind`（既定 `127.0.0.1`）、`--config`（既定 `<home>/state/center.json`）、`--unit`（journal の識別子。既定 `bantou-center`）。
- `stage` は hash が合わなければ置かない。同じ版が別の hash で在れば上書きしない。

## unit の設定と理由

| 設定 | 理由 |
|---|---|
| `User=` / `Group=` 非 root | サービスモードは root を断る |
| `Environment=HOME=` `PATH=` | center は login shell に問い合わせない。明示が要る |
| `Restart=on-failure` `RestartSec=5` | 異常終了（終了 1、signal）だけ起こし直す |
| `RestartPreventExitStatus=2 73 78` | 2（引数の誤り）・73（port か state が使用中）・78（設定・起動条件の誤り）は直すまで起こし直さない。test が `service-mode.ts` の定数と突き合わせる |
| `StartLimitIntervalSec=300` `StartLimitBurst=5` | 異常終了が続く時は 5 分に 5 回で止める |
| `KillMode=mixed` `KillSignal=SIGTERM` `TimeoutStopSec=20` | center だけに SIGTERM（center が子を順に止める）。20 秒で残りを SIGKILL（launchd の `ExitTimeOut` と同じ長さ） |
| `UMask=0077` | state・log を他の user に読ませない |

`service supervise`（launchd 向けの内部入口）は使わない。systemd は終了コードで起こし直すかを決められる。

## 3. 更新

```bash
sha256sum -c SHA256SUMS
bash center-linux.sh stage --binary bantou-center-$V-linux-$A --version $V --sha256 <hash>   # 動かしたまま置ける
systemctl stop bantou-center
cp -a /var/lib/bantou-center/state /var/lib/bantou-center/state.bak-$(date +%Y%m%d%H%M)       # 止めてから控える
bash center-linux.sh switch --version $V      # current を新しい版へ、今までの版を previous へ
systemctl start bantou-center
journalctl -u bantou-center -n 30             # 「起動: app の版 $V」
```

unit の雛形が変わった版では、`render` をやり直して `systemctl daemon-reload` してから start する。

## 4. 復旧

- **前の版へ戻す**: `systemctl stop bantou-center` → `bash center-linux.sh rollback`（current と previous を入れ替える）→ `systemctl start bantou-center`。新しい版が state を書き換えた後に古い版が読める事は確かめていない。読めない時は、止めた状態で更新の時の控えを戻す。
- **`failed` で止まっている**: `systemctl status bantou-center` の終了コードと `journalctl -u bantou-center` の最後の行を見る。
  - 78: config が無い・読めない、state の dir が無い、HOME・PATH の誤り、root、state の排他に未対応の binary。
  - 73: port か state を別の center が使っている。
  - 2: unit の引数の誤り（`render` をやり直す）。
  - 直した後: `systemctl reset-failed bantou-center && systemctl start bantou-center`。
- **起こし直しの上限で止まった**（5 分に 5 回）: 原因を journal で見てから、同じく `reset-failed` と `start`。
- **今の配置を見る**: `bash center-linux.sh status`。

## 確かめた事（2026-12-24、作業 Mac。Docker の debian:12、aarch64）

- build: x64・arm64 の ELF が出来、両方の binary の中身に app の版 `0.1.127` と server の版 `0.15.2` が埋まっている。`sha256sum -c SHA256SUMS` は両方 OK。
- `center-linux.sh`: stage（置く・同じ hash は変更なし・hash 違いは断る・同じ版の別 hash は断る）、switch（previous を残す・置いていない版は断る）、rollback、status、render の断る値 5 通り。macOS では stage・switch・rollback を断る。
- `systemd-analyze verify`: 出力なし。
- systemd の動く container（`--privileged`）で、A の `ecdfc802` の `packages/center/src` の差分を当てて作った arm64 の binary を使い:
  - start → `active (running)`、user は `bantou-center`、port を待ち受け、journal に `起動: app の版 0.1.127`。
  - stop → 終了 0、`inactive`（19 ms）。
  - `kill -9` → `NRestarts=1` で起こし直され、待ち受けに戻る。
  - config が無い → 終了 78、`failed`、`NRestarts=0`。port が使用中 → 終了 73、`failed`、`NRestarts=0`。直して `reset-failed` と start → `active`。
  - 別の版へ switch → 動いている binary が `releases/0.1.128`、rollback → `releases/0.1.127`。
  - container の journal に `Failed to kill control group ... Input/output error` が 1 回出た（`kill -9` の後）。実機で出るかは未確認。
- `test/linux-dist.test.ts`: 5 件 pass（macOS）。

## 未検証

- 実機（Linux の host）への配備・再起動をまたぐ自動起動（`enable`）・実際の session を持った状態での停止（20 秒の上限）。配備は A 担当。
- x64 の binary の実行（作ったのみ）。`--baseline` の build。
- 版をまたぐ state の互換（rollback の後に古い版が読めるか）。
- claude・codex・JAI の SDK を置いた host での動き。
- center の全 test・CI は流していない（#141 の指示）。

## 作業状況（引継ぎ。#141、担当 LC-B）

### 2026-12-24（最新）

- branch `feat/center-linux-dist`（基点 `b1e7aebb`）。worktree は作業 Mac の `.scratch/center-linux/B`。
- 変更 file: `packages/center/scripts/build-linux.ts`（新規）、`packages/center/linux/bantou-center.service.in`（新規）、`packages/center/linux/center-linux.sh`（新規）、`packages/center/test/linux-dist.test.ts`（新規）、`packages/center/package.json`（`build:linux` を追加）、`packages/center/README.md`（この文書への案内）、この文書。state-lock・core・macOS の経路は変えていない。
- この branch は A の排他を含まない。**この branch だけから作った binary は Linux で起動しない（終了 78）。** A の `feat/center-linux-lock` と合わせた commit から作る。
- 残り: 上の「未検証」。実機配備（A）。合流の後に `npm run build:linux` を `dirty: false` で作り直す。
- 再開の手順: A の branch と合流 → `cd packages/center && npm run build:linux` → この文書の 2 節。
