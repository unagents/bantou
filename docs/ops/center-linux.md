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
| 配置の script | `packages/center/linux/center-linux.sh`（`render` / `render-conf` / `supervisord` / `place` / `status`。systemctl は呼ばない） |
| test | `packages/center/test/linux-dist.test.ts`（render と雛形。macOS でも流れる） |

host の上の配置（既定）:

```
/opt/bantou/bin/supervisord                              Go 版 supervisord（固定版）
/opt/bantou/bin/bantou-center                            center の単体 binary
/opt/bantou/center/                                      HOME = WorkingDirectory
/opt/bantou/center/supervisor/supervisord.conf           700 の dir の中。600
/opt/bantou/center/supervisor/supervisord.sock           unix socket（実行 user だけ）
/opt/bantou/center/.local/state/bantou-center/center.json  config。親 dir が state
/etc/systemd/system/bantou-center.service
```

`supervisor/` の場所（`--supervisor-dir`）は親（#200）と調整中で、確定していない。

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

## 3. 更新と戻し（未実施の手順）

```bash
bash center-linux.sh status                       # 今の binary の hash を控える。今の binary も別の場所へ控える
systemctl stop bantou-center
cp -a /opt/bantou/center/.local/state/bantou-center /opt/bantou/center/.local/state/bantou-center.bak-$(date +%Y%m%d%H%M)
bash center-linux.sh place --binary <新しい binary> --sha256 <hash> --replace yes
systemctl start bantou-center
```

- 戻し: 止めてから、控えた binary を `place --replace yes` で置き直して start。`previous` は無いので、控えは手順の側で持つ。新しい版が state を書き換えた後に古い版が読める事は確かめていない。
- 雛形が変わった時は `render`・`render-conf` をやり直し、unit は `systemctl daemon-reload`。
- supervisord の固定版を上げる時は、`center-linux.sh` の版と digest を変え、止めてから `supervisord --replace yes`。

## 4. 今の host の配置からの移行（未実施。案）

今の host は、人の HOME の user unit と `releases/<版>`・`current` の配置（`install-layout.md` 5 章）。移行は、今の center を止める → state を `/opt/bantou/center/.local/state/bantou-center` へ控えた上で写し、所有を `bantou` にする → 1 章の導入 → 起動を確かめてから古い user unit を無効にする、の順。戻しは、新しい unit を止めて古い user unit を起こす（古い state・binary は消さずに残す）。実機で流していない。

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
- 再開の手順: `cd packages/center && node --import tsx --test test/linux-dist.test.ts` → 隔離環境で 1 節を流す → 未検証の項目を埋める。

### 2026-12-24（旧。#141、PR #142 の配置での記録）

- 当時の配置は `/opt/bantou-center/releases/<版>` と `current`・`previous`、unit は center を直接起こし `RestartPreventExitStatus=2 73 78`。#203 で廃止した。
- 当時、systemd の動く container で start・stop・`kill -9` の後の起こし直し・終了 78 と 73 で `failed`（`NRestarts=0`）を確かめている。今の配置では流し直していない。
