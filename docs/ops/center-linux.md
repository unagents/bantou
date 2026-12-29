# center を Linux で動かす（固定配置の単体バイナリ + Go 版 supervisord + systemd）

Issue #203（親 #200）。元は #141（PR #142）の文書で、配置と unit を #203 の形へ置き換えた。macOS の配布（launchd、`docs/ops/center-server.md`）は変えていない。設置の契約は `docs/ops/install-layout.md`。

**実機への配備は未実施。systemd からの起動は、systemd の動く container の中でだけ確かめた。** 下の「確かめた事」は、作業 Mac の Docker（debian:12、aarch64）の中で supervisord を直接起こした結果。実機の停止・sudo・再起動は、利用者の承認を得てから行う。

## 構成

```
systemd（system unit bantou-center、User=bantou）
  └ /opt/bantou/bin/supervisord -c /opt/bantou/center/supervisor/supervisord.conf   （foreground。-d を付けない）
      └ program:center = /opt/bantou/bin/bantou-center --service --transport http --bind <addr> --config <file>
```

- binary は固定の path に置く。版ごとの dir も `current`・`previous` の symlink も作らない（PR #142 の `releases/<版>` は廃止）。
- supervisord は ochinchina/supervisord の固定版 `v0.7.7`。digest は `center-linux.sh` が持ち、合わない物は置かない。
- supervisord の操作は unix socket だけ。`inet_http_server` は置かない（TCP の管理 port を開けない）。
- 更新の入口の program（#204）は、この config に入れていない。

## 前提（重要）

- **この branch（基点 `ec270025`）の center は Linux の state 排他を含まない。** `packages/center/src/state-lock.ts` に Linux 対応の行が無い（PR #142 の側に在る）。PR #142 の文書は、排他を含まない binary が Linux で終了 78 になると記録している（この branch では再確認していない）。
- **Linux 用の build の入口（`build-linux.ts`）もこの branch に無い**（PR #142 に在る）。この branch が持つのは、置く側（unit・config・配置の script）だけ。
- サービスモード（`--service`）は root を断る（終了 78）。supervisord も center も同じ非 root の user で動かす。
- state の dir（config の親 dir）は center が作らない。先に作る。

## 置く物

| 物 | 場所 |
|---|---|
| unit の雛形 | `packages/center/linux/bantou-center.service.in` |
| supervisord の config の雛形 | `packages/center/linux/supervisord.conf.in` |
| 配置の script | `packages/center/linux/center-linux.sh`（`render` / `render-conf` / `supervisord` / `place` / `updater` / `status`。systemctl は呼ばない） |
| 更新の script | `packages/center/linux/update-center-linux.sh`（`center-linux.sh updater` で `<bin-dir>` に置く。unit の `ExecStartPre` / `ExecStartPost` が呼ぶので、unit を入れる前に置く） |
| test | `packages/center/test/linux-dist.test.ts`（render と雛形。macOS でも流れる） |

host の上の配置（既定）:

```
/opt/bantou/bin/supervisord                              Go 版 supervisord（固定版）
/opt/bantou/bin/bantou-center                            center の単体 binary
/opt/bantou/bin/update-center-linux.sh                   更新の script（updater で置く）
/opt/bantou/center/                                      HOME = WorkingDirectory
/opt/bantou/center/supervisor/supervisord.conf           700 の dir の中。600
/opt/bantou/center/supervisor/supervisord.sock           unix socket（実行 user だけ）
/opt/bantou/center/.local/state/bantou-center/center.json  config。親 dir が state
/etc/systemd/system/bantou-center.service
```

`supervisor/` の場所の既定は `<home>/supervisor`（2026-12-28 の決定）。変える時は `--supervisor-dir` で指定する。

## 1. 初回の導入（Linux の host、root。未実施の手順）

```bash
# user bantou と /opt/bantou は install-layout.md 1 章のとおりに在る前提
install -d -o bantou -g bantou -m 750 /opt/bantou/center
for d in supervisor .local .local/state .local/state/bantou-center; do
  install -d -o bantou -g bantou -m 700 /opt/bantou/center/$d
done
# config を置く（owner は bantou、mode 600）。項目は packages/center/README.md
$EDITOR /opt/bantou/center/.local/state/bantou-center/center.json

# packages/center/linux/ の 3 file と center の binary を host へ運んでから
bash center-linux.sh supervisord                      # 公式の release から取り、digest が合えば /opt/bantou/bin/supervisord に置く
bash center-linux.sh place --binary <center の binary> --sha256 <hash>

bash center-linux.sh render-conf --path /opt/bantou/center/.local/bin:/usr/local/bin:/usr/bin:/bin \
  > /opt/bantou/center/supervisor/supervisord.conf
chown bantou:bantou /opt/bantou/center/supervisor/supervisord.conf
chmod 600 /opt/bantou/center/supervisor/supervisord.conf
bash center-linux.sh render --path /opt/bantou/center/.local/bin:/usr/local/bin:/usr/bin:/bin \
  > /etc/systemd/system/bantou-center.service
systemd-analyze verify /etc/systemd/system/bantou-center.service
systemctl daemon-reload
systemctl enable --now bantou-center
```

- `render`・`render-conf` は何も書かない（標準出力へ出すだけ。macOS でも動く）。`--path` は絶対パスだけ・空の要素なし。
- 既定: `--user bantou`、`--home /opt/bantou/center`、`--bin-dir /opt/bantou/bin`、`--supervisor-dir <home>/supervisor`、`--bind 127.0.0.1`、`--config <home>/.local/state/bantou-center/center.json`、`--unit bantou-center`。
- `supervisord` は `--binary <file>` で、先に運んだ file を使える（外へ出られない host）。`--arch` は `amd64`・`arm64`。
- `supervisord`・`place` は hash が合わなければ置かない。別の hash の物が既に在れば、`--replace yes` が無い限り断る。置く時は 1 回の rename で入れ替える。
- 雛形は `CLAUDE_CONFIG_DIR` を書いていない（`install-layout.md` 3 章）。

## 設定と理由

unit（`bantou-center.service.in`）:

| 設定 | 理由 |
|---|---|
| `User=` / `Group=` 非 root | サービスモードは root を断る。supervisord と center を同じ user で動かす |
| `ExecStart=<bin-dir>/supervisord -c <supervisor-dir>/supervisord.conf` | 固定の入口。`-d` を付けない（foreground） |
| `Restart=on-failure` `RestartSec=5` `StartLimitIntervalSec=300` `StartLimitBurst=5` | supervisord 自身の異常終了だけを起こし直す。center を起こし直すかは supervisord の config が決める |
| `KillMode=mixed` `KillSignal=SIGTERM` `TimeoutStopSec=30` | supervisord だけに SIGTERM。supervisord が center を止める（上限は `stopwaitsecs=20`）。30 秒で残りを SIGKILL |
| `UMask=0077` | supervisord は socket の mode を自分で設定しない。umask で実行 user だけに絞る |
| `Environment=BANTOU_UPDATE_BIN_DIR=<bin-dir>` `BANTOU_UPDATE_HOME=<home>` `BANTOU_UPDATE_CONF=<supervisor-dir>/supervisord.conf` | 更新の script（`update-center-linux.sh`）が見る場所。unit と同じ値を渡す |
| `ExecStartPre=<bin-dir>/update-center-linux.sh recover-pre` | 更新が確かめの前に止まっていた時（`.bantou-center.prev` が残っている時）は、supervisord を起こす前に前の binary へ戻す。supervisord には触らない。戻せなければ `rollback_failed` を書いて exit 1（unit は起きない）。残り物が無い時と、別の更新が lock を持つ時は何もせず exit 0 |
| `ExecStartPost=<bin-dir>/update-center-linux.sh recover-post` | `recover-pre` が戻した時だけ、center が Running を続ける事と binary の sha256 を確かめて `rolled_back` を書く。確かめられなければ `rollback_failed` で exit 1（unit は失敗）。戻していない時は何もせず exit 0 |

supervisord の config（`supervisord.conf.in`）:

| 設定 | 理由 |
|---|---|
| `[unix_http_server] file=`、`inet_http_server` なし | 操作は unix socket だけ |
| `logfile=/dev/stdout`、`stdout_logfile=/dev/stdout`、`redirect_stderr=true` | log は systemd の journal へ |
| `pidfile` なし | `logfile=/dev/stdout` の時、v0.7.7 は pid の file を書かない（source と実物で確認） |
| `environment=HOME=...,PATH=...` | center は login shell に問い合わせない |
| `autorestart=unexpected` `exitcodes=0,2,73,78` | 0 と、center の恒久エラー（2 引数の誤り・73 port か state が使用中・78 設定や起動条件の誤り）は起こし直さない。test が `service-mode.ts` の定数と突き合わせる |
| `startsecs=0` | 既定（1）のままだと、起動から 1 秒以内の終了は `exitcodes` を見ずに起動失敗として数えられ、恒久エラーでも 3 回起動して Fatal になる（実物で確認） |
| `stopsignal=TERM` `stopwaitsecs=20` | center が子を順に止める時間。過ぎたら KILL |

## 2. 操作

`bantou` として流す（socket は実行 user だけが開ける）:

```bash
/opt/bantou/bin/supervisord ctl -c /opt/bantou/center/supervisor/supervisord.conf status
/opt/bantou/bin/supervisord ctl -c /opt/bantou/center/supervisor/supervisord.conf restart center
```

- 上流の README は、ctl が unix socket に未対応と書いている。v0.7.7 の実物では、`-c` でも `-s unix://<socket>` でも `status` が返った。
- 恒久エラーで止まった center は `Exited` のまま残り、supervisord は生きているので systemd は `active` のままになる。`systemctl status` だけでは分からない。`ctl status` と journal で見て、直してから `ctl start center`。

### 起こし直しの上限で止まった後の復旧（#204）

unit が `failed` で、journal に `Start request repeated too quickly` が在る時（5 分に 5 回の上限）。root で流す。

```bash
systemctl status bantou-center                 # failed である事を見る
journalctl -u bantou-center -n 100 --no-pager  # 失敗した段（ExecStartPre / ExecStart / ExecStartPost）を見る
d=/opt/bantou/center/.local/state/bantou-center/center-update
cat $d/status.json; tail -n 40 $d/log; ls -A $d
# 原因を直してから
systemctl reset-failed bantou-center
systemctl start bantou-center
```

- `reset-failed` を流さないと、上限に掛かった unit は `start` を受け付けない。
- `status.json` が `rollback_failed` で `recover-pending` が残っている間は、起こす度に `recover-post` が確かめ直す（待ちは 10 秒）。確かめるのは、center が Running を続ける事と、binary の sha256 が `recover-pending` の中身と同じ事。確かめられなければ unit はまた失敗する。
- 戻した binary（hash が `recover-pending` と同じ）のまま原因を直した時は、上の `reset-failed` と `start` だけでよい。確かめられれば `recover-post` が `rolled_back` を書き、`recover-pending` を消す。
- 手で別の binary を置いた時は、hash が `recover-pending` と合わないので、そのままでは `rollback_failed` が続く。`center-update/` を別の場所へ写してから `recover-pending` を消し、`reset-failed` と `start` を流す。`recover-pending` が無ければ `recover-post` は何もしない（script の読み取り）。この時は script が起動を確かめないので、`ctl status` が Running である事と journal を手で見る。
- 確かめた範囲（2026-12-29、203 の user unit、隔離した dir）: 別の binary の hash を持つ `recover-pending` が残ったまま起こすと `recover-post` が `rollback_failed` を書いて unit は失敗した。`recover-pending`・`status.json`・`lock`・`.cap.*` を消して `reset-failed` と `start` を流すと unit は active になった（NRestarts=0）。`recover-pending` だけを消す形と、system unit（`/opt/bantou`）では確かめていない。

## 3. 更新と戻し（未実施の手順）

```bash
bash center-linux.sh status                       # 今の binary の hash を控える
systemctl stop bantou-center
# 旧 binary を退避する（同じ dir、root の所有のまま）。hash が status の値と同じ事を見る
cp -a /opt/bantou/bin/bantou-center /opt/bantou/bin/bantou-center.before-replace
sha256sum /opt/bantou/bin/bantou-center.before-replace
cp -a /opt/bantou/center/.local/state/bantou-center /opt/bantou/center/.local/state/bantou-center.bak-$(date +%Y%m%d%H%M)
bash center-linux.sh place --binary <新しい binary> --sha256 <hash> --replace yes
systemctl start bantou-center
# 起動を確かめる（2 節の ctl status が RUNNING、journal に恒久エラーが無い）。確かめた後で退避を消す
rm /opt/bantou/bin/bantou-center.before-replace
```

- 戻し（起動を確かめられなかった時。退避は消さない）: `systemctl stop bantou-center` → `bash center-linux.sh place --binary /opt/bantou/bin/bantou-center.before-replace --sha256 <status で控えた hash> --replace yes` → state を戻すなら `.bak-<日時>` を写し戻す → `systemctl start bantou-center`。
- この退避は、手で流す `place --replace yes`（初回の移行と手の更新）の為の物。`place` 自身は控えを作らない。通常の更新での退避と巻き戻しは #204 の担当で、この script は持たない。`previous` は無いので、控えは手順の側で持つ。新しい版が state を書き換えた後に古い版が読める事は確かめていない。
- 雛形が変わった時は `render`・`render-conf` をやり直し、unit は `systemctl daemon-reload`。
- supervisord の固定版を上げる時は、`center-linux.sh` の版と digest を変え、止めてから `supervisord --replace yes`。

## 4. 今の host の配置からの移行（未実施。案）

今の host は、人の HOME の user unit と `releases/<版>`・`current` の配置（`install-layout.md` 5 章）。移行は、今の center を止める → state を `/opt/bantou/center/.local/state/bantou-center` へ控えた上で写し、所有を `bantou` にする → 1 章の導入 → 起動を確かめてから古い user unit を無効にする、の順。戻しは、新しい unit を止めて古い user unit を起こす（古い state・binary は消さずに残す）。実機で流していない。

- 旧 binary の退避: 旧配置の binary（`releases/<版>`）と古い user unit は、移行の手順では動かさず消さない。これが退避になる。消すのは、新しい unit での起動を確かめた後。
- 固定 path に別の hash の `bantou-center` が既に在る時（`place` が `--replace yes` を求める時）は、3 節と同じ退避の command を先に流す。

## 確かめた事（2026-12-28、作業 Mac。Docker の debian:12、aarch64。supervisord を `bantou` として直接起こした）

Go 版 supervisord v0.7.7 arm64 の実物を使い、center の代わりに終了コードを選べる script を `bantou-center` として置いた。

- 設置: 取得物の sha256 は script の arm64 の値と一致。改変した binary と arch 違いは終了 2 で断り、正しい物は置き、2 回目は「同じ hash」で何もしない。`place` は hash 違いと、別 hash で `--replace` 無しを終了 2 で断り、`--replace yes` で置き換えた。
- `--binary` 無しの取得: 公式の release から取り、digest が一致して置かれた。2 回目は「同じ hash」で何もしない。置いた物の `version` は `v0.7.7`（commit `6fd3c4c`）。
- amd64 の取得物: 14311584 bytes、sha256 は script の amd64 の値と一致し、`--arch amd64` で置けた（実行はしていない）。
- `systemd-analyze verify`: `render` した unit に対して出力なし、終了 0（systemd は動かしていない container）。
- socket: `srwx------ bantou:bantou`。TCP の待ち受けは 0。`nobody` からの ctl は permission denied。
- 実行: supervisord と center は user `bantou`、center の cwd は `/opt/bantou/center`、環境変数は `HOME`・`PATH`・`PWD`・`OLDPWD` だけ。
- 起こし直し（`startsecs=0` の雛形）: 即時の終了 78・73・2・0 は、どれも起動 1 回で `Exited` のまま。即時の終了 1 は 40 秒で 8 回起動され、正常に戻すと操作なしで `Running` に戻った。3 秒後の終了 78・0 は起こし直さず、3 秒後の終了 1 は起こし直す。`kill -9` の後は起こし直された。
- 停止: supervisord への SIGTERM で、center は TERM を受けて 1 秒で終わり、supervisord は終了 0。TERM を無視する子は 22 秒後に KILL され、supervisord は終了 0。
- systemd からの起動（systemd 252 が PID 1 の `--privileged` の container。`render` した unit を `enable --now`。center は代わりの script）:
  - `active (running)`、`is-enabled` は `enabled`。MainPID は `/opt/bantou/bin/supervisord`、supervisord と center は user `bantou`、center の cwd は `/opt/bantou/center`。socket は `srwx------ bantou:bantou`。supervisord と center の log は journal に出た。
  - center の環境変数は `HOME`・`PATH` のほか、systemd が足す `LANG`・`LOGNAME`・`USER`・`INVOCATION_ID`・`JOURNAL_STREAM`・`SYSTEMD_EXEC_PID`。
  - center を `kill -9` → supervisord が起こし直す（unit の `NRestarts` は 0 のまま）。即時の終了 78 → 起動 1 回で `Exited`、unit は `active` のまま。
  - supervisord を `kill -9` → 2 秒後に古い center は残っていない。11 秒後には `NRestarts=1` で supervisord と center が起き、center は `Running`。
  - `systemctl stop` → 1017 ms で `inactive`、center は TERM を受けて終わる。TERM を無視する子では 22 秒で `inactive`（journal に `force to kill the program`）、`Result=success`。
- `test/linux-dist.test.ts`: 7 件 pass（macOS、node v24.16.0）。

## 権限の境界（`<bin-dir>`。読み取りで確かめた事と、未決の事）

- `center-linux.sh` の `put` は `install -d -m 0755 <bin-dir>` の後、同じ dir の一時 file から `mv -T` で置く。所有者は変えない（`chown` を呼ばない）。1 節のとおり root で流すと、`/opt/bantou/bin` と中の 2 file は root の所有になる。既に在る dir の mode を `install -d` が書き換えるかは確かめていない。
- script は `<bin-dir>` の中の、置く対象以外の file の所有・mode に触らない。
- 置き先が通常 file でない時の `place`（2026-12-28、debian:12 の使い捨て container、root で実行。拒否の検査は足していない）:
  - 別の hash の file を指す symlink: `--replace` 無しは終了 2 で何も変えない。`--replace yes` は symlink 自体を通常 file（`0755`）に置き換え、link 先の file の中身は変わらなかった。
  - directory（空、中身あり）: `--replace yes` でも終了 1（`mv` が断る）。directory と中の file は残った。一時 file `.bantou-center.tmp.<pid>` が `<bin-dir>` に残るので、手で消す。
- この配置では、service の user（`bantou`）は `/opt/bantou/bin` の中で file を作れず、rename もできない。`bantou` が `bantou-center` を 1 回の rename で置き換える更新（#204）は、このままでは通らない（Linux で流してはいない。mode からの帰結）。
- `supervisord` は同じ dir に在る。dir を `bantou` が書けるようにすると、`bantou` は `supervisord` も置き換えられる。監督する側を、監督される user から守る境界がここに在る。
- 未決（親 #200 と調整中。この PR では権限を変えない）: 更新を root の側の入口で行うか、`bantou` が `bantou-center` だけを置き換えられる形にするか。後者の案は、どれも試していない。

## 未検証

- 再起動をまたぐ自動起動（`enable` は `is-enabled` が `enabled` になる事だけ確かめた）。
- 実機（Linux の host）への配備と、4 節の移行・戻し。
- 本物の center の binary での起動（Linux の排他と build の入口がこの branch に無い）。
- amd64 の supervisord の実行（取得と digest の照合だけ確かめた）。
- 実際の session を持った状態での停止（20 秒の上限）。
- center の全 test・typecheck（clone に `node_modules` が無い）。CI（Actions は repo で無効）。

## 作業状況（引継ぎ）

### 2026-12-28（最新。#203）

- branch `feat/center-supervisord-203`（基点 `ec2700255becb1d9fef2a9a4a4d562275593a185` = 親 `feat/update-center-server-200`）。作業 Mac の `.cache/b203/bantou`。
- 実施: PR #142（`a11eee1ada08`）から 4 file（`center-linux.sh`・`bantou-center.service.in`・`linux-dist.test.ts`・この文書）だけを取り出し、配置と unit を固定配置 + supervisord へ置き換えた。`supervisord.conf.in` を新設。`install-layout.md` の 3 章と 7 章を合わせた。PR #142 の他の変更（Linux の排他、`build-linux.ts`）は取り込んでいない。
- 変えていない物: Server の unit・installer（#201）、`center-update.ts`（#204）、macOS の経路、実機。
- 検証の結果と未実施は上の 2 節。
- 決まった事（2026-12-28）: `supervisor/` は `<home>/supervisor` の専用 dir。`CLAUDE_CONFIG_DIR` は雛形に足さない（今の Center の起動環境を保つ）。
- PR: #216（draft、base `feat/update-center-server-200`、`Closes #203`）。作成時点で親に未追従の commit は 0（merge で追従）、`linux-dist.test.ts` は 7 件 pass。Actions は repo で無効のため CI は走っていない。
- 残り: 「未検証」の項目（実機を含む）、PR #216 の review と draft の解除。
- 独立レビュー（2026-12-28）への対応: `supervisor/` の場所の「調整中」を削除（この文書と `install-layout.md` 3 章）、`install-layout.md` 7 章を 3 章と「確かめた事／未検証」に合わせた、値の `@` を `plain` で断る（直す前の版は `render-conf --bind @CONFIG@` を通していた。対照の出力は作業 Mac の `.cache/b203/ctl/`）、test に `@` の場合と `CLAUDE_CONFIG_DIR`・`inet_http_server` が無い事の assert を足した、3・4 節に旧 binary の退避と復元を書いた、「権限の境界」の節を足した。
- 入れていない指摘: `put` が置き先の symlink・directory を断らない点（Linux でしか流せないので、試験なしでは入れていない）。
- Linux の state 排他: この branch の `state-lock.ts` は Darwin の `O_EXLOCK` の値を直に書いている。Linux の排他は PR #142 に在り、ここには取り込んでいない（#142 全体は merge しない。`docs/ops/update-contract.md` 1 章）。
- 再開の手順: `cd packages/center && node --import tsx --test test/linux-dist.test.ts` → 隔離環境で 1 節を流す → 未検証の項目を埋める。

### 2026-12-24（旧。#141、PR #142 の配置での記録）

- 当時の配置は `/opt/bantou-center/releases/<版>` と `current`・`previous`、unit は center を直接起こし `RestartPreventExitStatus=2 73 78`。#203 で廃止した。
- 当時、systemd の動く container で start・stop・`kill -9` の後の起こし直し・終了 78 と 73 で `failed`（`NRestarts=0`）を確かめている。今の配置では流し直していない。
