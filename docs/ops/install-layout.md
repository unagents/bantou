# Server と Center の設置契約（Linux の host。実行 user `bantou`、HOME は `/opt/bantou/` の下）

- 作成: 2026-12-25。資料だけを直した版。installer と実行 code はまだこの契約に合っていない（7 章）。
- 実機の停止・sudo・再起動は、利用者の承認を得てから行う。この文書の手順は承認の後に流す物。
- token・password・credential の値はこの文書に書かない。

## 1. 契約

| 項目 | Server（`bantou-server`） | Center（`bantou-center`） |
|---|---|---|
| 実行 user | `bantou` | `bantou`（同じ UID） |
| HOME | `/opt/bantou/server` | `/opt/bantou/center` |
| 状態 | HOME の直下（`config.json`・`server.json`・`caps/`・`workers/`） | HOME の下の状態 dir（3 章） |
| claude の設定・認証 | `/opt/bantou/server/.claude` | `/opt/bantou/center/.claude` |
| 常駐 | systemd の system unit（`User=bantou`） | systemd の system unit（`User=bantou`） |

- HOME・状態・`.claude` は Server と Center で分ける。片方の dir をもう片方が読み書きしない。
- 人の login 用 user の HOME（`/home/<人>`）は使わない。binary・設定・状態・認証・log のどれも置かない。
- user unit + linger は使わない（`docs/ops/server-install.md` 1 章と同じ理由）。
- 親の `/opt/bantou` は `bantou` の所有（`bantou:bantou` `755`）で、`bantou` が直下に書き込める。所有を変えるのは `/opt/bantou` の 1 つだけで、再帰しない（`chown -R` を使わない）。`/opt/bantou/server` と `/opt/bantou/center` は `bantou` の所有で `750` のまま、HOME・状態・`.claude` の分離は変えない。
- OS の user `bantou` の passwd 上の HOME は 1 つしか持てない。`/opt/bantou/server` にする。Center は unit の `Environment=HOME=/opt/bantou/center` で明示する（Center のサービスモードは HOME と PATH の明示を求め、login shell にも passwd にも問い合わせない。`packages/center/src/service-mode.ts`）。
- 対象は Linux の host の常駐。Mac の配置（`docs/ops/center-server.md` の形 (a)・(b)、`~/.local/share/bantou/`）は対象外で、今のまま。macOS の Server（LaunchDaemon）の HOME は未決（9 章）。

## 2. Server の配置

`docs/ops/server-install.md` 1 章の表の `$HOME` が `/opt/bantou/server` になるだけで、中の並びは変わらない。

```
/opt/bantou/server/            HOME = BANTOU_HOME = WorkingDirectory（750）
  config.json  server.json  server.log  server.lock  server.ready
  caps/  workers/
  .claude/                     CLAUDE_CONFIG_DIR（700）
  .config/git/gitconfig        GIT_CONFIG_GLOBAL
  .agent-messenger/config.json
  .local/bin/claude  .bun/bin
```

unit は雛形（`packages/server/scripts/service/bantou-server.service.in`）の `@HOME@` に `/opt/bantou/server` が入った形。設置は `install-service.sh --home /opt/bantou/server`（既定はまだ `/home/bantou`。7 章）。

## 3. Center の配置

固定の実行 path に置く（#203）。版ごとの dir も `current` の symlink も作らない。systemd は固定配置の Go 版 supervisord を起こし、supervisord が固定配置の center を監督する。unit と supervisord の config の雛形、配置の script は `packages/center/linux/`、手順と各設定の理由は `docs/ops/center-linux.md`。実機には未配備で、今 host で動いている配置（5 章）とは違う。

```
/opt/bantou/bin/               binary の固定の置き場（Server・Center の HOME の外）
  supervisord                  Go 版 supervisord（ochinchina/supervisord v0.7.7。digest は center-linux.sh が持つ）
  bantou-center
/opt/bantou/center/            HOME = WorkingDirectory（750）
  supervisor/                  700。既定は <home>/supervisor（変える時は --supervisor-dir）
    supervisord.conf           600
    supervisord.sock           unix socket（実行 user だけ。TCP の管理 port は開けない）
  .local/state/bantou-center/  状態 dir（700）
    center.json                --config で渡す file。状態はこの file と同じ dir に置かれる
    center-logs/               logDir の既定（config と同じ dir の center-logs。packages/center/src/config.ts）
    sessions.json  agents.json  center-id  ...
  .claude/                     CLAUDE_CONFIG_DIR（700）
  .local/bin/claude
```

unit の要点（全文は `center-linux.sh render` の出力）:

```ini
[Service]
User=bantou
Group=bantou
WorkingDirectory=/opt/bantou/center
Environment=HOME=/opt/bantou/center
ExecStart=/opt/bantou/bin/supervisord -c /opt/bantou/center/supervisor/supervisord.conf
Restart=on-failure
KillMode=mixed
TimeoutStopSec=30
UMask=0077
```

supervisord の config の要点（全文は `center-linux.sh render-conf` の出力）:

```ini
[unix_http_server]
file=/opt/bantou/center/supervisor/supervisord.sock

[program:center]
command=/opt/bantou/bin/bantou-center --service --transport http --bind 127.0.0.1 --config /opt/bantou/center/.local/state/bantou-center/center.json
environment=HOME="/opt/bantou/center",PATH="..."
autorestart=unexpected
exitcodes=0,2,73,78
startsecs=0
stopwaitsecs=20
```

- center を起こし直すかは supervisord が決める（終了 0・2・73・78 は起こし直さない）。systemd が起こし直すのは supervisord 自身の異常終了だけ。
- `--bind` の既定は `127.0.0.1`。外から受ける host では `render-conf --bind` で指定する。
- `--config` は必ず明示する（既定は `~/.config/bantou/center.json`。`packages/center/src/args.ts`）。
- 雛形は `CLAUDE_CONFIG_DIR` を書いていない。Center は `CLAUDE_CONFIG_DIR` が無い時 `~/.claude` を使う（`packages/center/src/agents/claude/named.ts`）ので、HOME の明示で `/opt/bantou/center/.claude` になる。雛形には足さない（2026-12-28 の決定: 今の Center の起動環境を保ち、求められていない環境変数を新設しない）。
- 更新の入口の program（#204）は config に入れていない。

## 4. 認証と依存（service ごとに持つ）

HOME と `.claude` を分けるので、次は Server と Center で別々に用意する。片方の物をもう片方へ symlink しない。

| 物 | Server | Center |
|---|---|---|
| claude の認証 | `/opt/bantou/server/.claude`（設置手順は `server-install.md` 3 章） | `/opt/bantou/center/.claude`（`bantou` として、Center の HOME と `CLAUDE_CONFIG_DIR` を付けて login する） |
| claude CLI | `/opt/bantou/server/.local/bin/claude` | `/opt/bantou/center/.local/bin/claude`（system 全体に入れた物を PATH で引いてもよい） |
| git の身元・credential | `/opt/bantou/server/.config/git/` | Center が git を使う構成の時だけ `/opt/bantou/center/.config/git/` |
| messenger の broker 指定 | `/opt/bantou/server/.agent-messenger/config.json` | `center.json` の `brokerUrl`。session が messenger の MCP を使う時は `/opt/bantou/center/.agent-messenger/` |
| node | system 全体の node 22 以上（人の HOME の NVM は使えない） | 単体 binary なので Center 自身には不要。session の MCP が `npx` を使う時は system 全体の node |
| JAI の SDK | — | `${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/<版>/` = `/opt/bantou/center/.local/share/bantou/jai-sdk/<版>/`（`packages/center/README.md`） |
| skills | `/opt/bantou/server/.claude/skills` | `/opt/bantou/center/.claude/skills`（6 章） |

## 5. 今の host の配置（1 台。移行前の記録と、移行後の現状）

### 移行前の記録（2026-12-25、07:41 UTC の移行より前に読み取りで確かめた物）

下の表と箇条書きは移行前の配置で、今の配置ではない。6 章の手順の「今」もこの配置を指す。

| service | unit | 実行 user | HOME | 主な path |
|---|---|---|---|---|
| bantou-server | system unit | `bantou` | `/opt/bantou-server` | `--config /opt/bantou-server/config.json`、`CLAUDE_CONFIG_DIR=/opt/bantou-server/.claude`、`EnvironmentFile=-/opt/bantou-server/.config/claude/oauth-token.env`（雛形に無い行） |
| bantou-center | **user unit**（`~/.config/systemd/user/`、`WantedBy=default.target`） | `vagrant`（人の user） | `/home/vagrant` | binary `/home/vagrant/.local/opt/bantou-center/current/bantou-center`、`--config /home/vagrant/.local/state/bantou-center/center.json` |
| skillvol-agent | system unit | `bantou` | `/opt/bantou-server`（`Environment=HOME`） | `WorkingDirectory=/opt/bantou-server/skillvol-agent`、`PYTHONPATH`・`FUSE_LIBRARY_PATH` も同じ dir の下 |

- 移行前は `/opt/bantou` が無かった（`/opt/bantou/.claude/skills` も無かった）。
- `server-install.md` の旧既定（`/home/bantou`）で設置した host は、下の手順の `/opt/bantou-server` を `/home/bantou` に読み替える。
- `bantou` の所有の dir の中（`config.json`、`.claude`、SkillVol の mount の指定）は、`vagrant` からは読めず確かめていない（9 章）。

### 移行後の現状（2026-12-25 08:33 UTC に読み取りで確かめた物）

- HOME の分離: `bantou-server` は system unit・`User=bantou`・`HOME=/opt/bantou/server`・`CLAUDE_CONFIG_DIR=/opt/bantou/server/.claude`。`bantou-center` は system unit（`/etc/systemd/system/bantou-center.service`）・`User=bantou`・`HOME=/opt/bantou/center`・`CLAUDE_CONFIG_DIR=/opt/bantou/center/.claude`。どちらも active。`vagrant` の user unit の `bantou-center` は disabled で動いていない。
- 親: `/opt/bantou` は `bantou:bantou` `755`。`/opt/bantou/server` と `/opt/bantou/center` は `bantou:bantou` `750`。
- SkillVol: `/opt/bantou/.claude/skills` に mount が在る（`findmnt` で SOURCE `SkillVol`、`fuse`）。`skillvol-agent` は再起動していない（Main PID と起動の時刻 2026-12-24 01:02:32 UTC が移行前と同じ）。unit の path は `/opt/bantou-server`（今は `/opt/bantou/server` への symlink）のまま。mount の中は `vagrant` からは読めず、`SKILL.md` の見え方はこの読み取りでは確かめていない。
- 未完: JAI の会話の再開。上の 3 行とは別で、まだ済んでいない。

## 6. 移行（承認の後。停止を伴う）

保つ物: Server の `server.json`（`server_id`）・`caps/`・`workers/`・`config.json`・`.claude`（認証）・git の credential・messenger の設定。Center の状態 dir の全部（`center.json`・`center-id`・`sessions.json`・`agents.json`・`agent-sessions.json`・`client-keys.json`・`mcp-*.json`・`handoffs/` など）と `center-logs/`。**file を選んで写さず、dir ごと移す。**

1. 止める前に記録する: 両 unit の `systemctl cat`、`server.json` の `server_id`、Center の `center-id`、desktop から見えている session の一覧、`findmnt` の SkillVol の mount。
2. 止める: Center（`systemctl --user stop bantou-center` を `vagrant` で。`disable` もする）→ `sudo systemctl stop bantou-server skillvol-agent`。`bantou` の process が残っていない事を `pgrep -u bantou` で見る。
3. 親を作る: `sudo install -d -o bantou -g bantou -m 755 /opt/bantou`（`bantou` の所有。既に `root` の所有で在る時は `sudo chown bantou:bantou /opt/bantou`。`-R` は付けない）。
4. Server: `sudo mv /opt/bantou-server /opt/bantou/server`（同じ file system なら rename で、所有・mode・中身は変わらない）。passwd の HOME を合わせる: `sudo usermod -d /opt/bantou/server bantou`（`-m` は付けない。`install-service.sh` は既存 user の HOME が `--home` と違うと止まる）。
5. Server の unit: `install-service.sh --home /opt/bantou/server --version <今の版>` を流し直す（unit の path が全部替わる）。雛形に無い行（5 章の `EnvironmentFile`）は流し直すと消えるので、drop-in（`/etc/systemd/system/bantou-server.service.d/`）へ新しい path で移す。`config.json` の中に旧 path の絶対 path（`workspace`、`session.env` など）が在れば直す。
6. Center: `sudo install -d -o bantou -g bantou -m 750 /opt/bantou/center`。binary の dir（`.local/opt/bantou-center`）と状態 dir（`.local/state/bantou-center`）を `/home/vagrant` から写し（`sudo cp -a` の後 `sudo chown -R bantou:bantou /opt/bantou/center`）、**元は消さずに残す**（rollback 用）。`center.json` と状態の file の中の `/home/vagrant` の絶対 path（`workspace`、`logDir`、`remoteControl.claude`、project の dir、session の作業 dir）を洗い出して直す。project の作業 dir が人の HOME に在る時は、`bantou` が読み書きできる場所へ移すかを project ごとに決める（9 章）。
7. Center の認証: `/opt/bantou/center/.claude` で claude の login をやり直す（`vagrant` の `~/.claude` は写さない。人の認証を service に持ち込まない）。JAI の SDK を 4 章の場所へ置き直す。
8. Center の unit: 3 章の system unit を `/etc/systemd/system/bantou-center.service` に置く。`vagrant` の user unit は disable のまま残す。
9. SkillVol: `skillvol-agent` の dir を Server の HOME と一緒に動かした（4 の `mv`）ので、unit の `WorkingDirectory`・`Environment=HOME`・`PYTHONPATH`・`FUSE_LIBRARY_PATH`・`ExecStart` の `/opt/bantou-server` を `/opt/bantou/server` に直す。mount 先の指定を `/opt/bantou/server/.claude/skills` と `/opt/bantou/center/.claude/skills` に合わせる（指定の在り処と、2 か所へ出せるかは未確定。9 章）。
10. 起こす: `sudo systemctl daemon-reload` → `skillvol-agent` → `bantou-server` → `bantou-center`。
11. 確かめる: `server_id` と `center-id` が 1 の記録と同じ。Server が broker に同じ名前で出る。desktop から Center に同じ鍵でつながり、session の一覧が 1 と同じ。両方の `.claude/skills` に `SKILL.md` が見える。両 service の process の `HOME` が契約どおり（`sudo cat /proc/<pid>/environ`）。host を再起動しても両方戻る。

### rollback

- Center: `sudo systemctl disable --now bantou-center` → `vagrant` で `systemctl --user enable --now bantou-center`。元の dir を残してあるので、止めた時点の状態に戻る（移行の後に新しい側で増えた session は戻らない。要る時は状態 dir を逆向きに写す）。
- Server: 止めて `sudo mv /opt/bantou/server /opt/bantou-server`、`sudo usermod -d /opt/bantou-server bantou`、`install-service.sh --home /opt/bantou-server --version <版>`、drop-in の path を戻して起こす。rename なので `server_id`・caps・認証はそのまま。
- SkillVol: unit の path と mount の指定を 1 の記録へ戻す。
- rollback を確かめ終えるまで、`/home/vagrant` の Center の dir と 1 の記録は消さない。

## 7. 実装が要る箇所（この資料の変更では直していない）

| 箇所 | 今 | 要る変更 |
|---|---|---|
| `packages/server/scripts/install-service.sh:53-54` | 既定の HOME が `/home/$USER_NAME`（macOS は `/Users/$USER_NAME`） | Linux の既定を `/opt/bantou/server` に。親 `/opt/bantou` を `bantou` の所有（`755`、非再帰）で作る |
| `packages/server/scripts/install-service.sh:103` | 既存 user の HOME が違うと止まる | 旧 HOME からの移行（`usermod -d` と dir の移動）を案内するか、移行の mode を足す |
| `packages/server/scripts/service/bantou-server.service.in` | `@HOME@` の置換だけ。path の変更は不要 | 実機に在る `EnvironmentFile`（oauth-token.env）を雛形か drop-in の手順に入れるかを決める |
| Center の Linux 用 unit・installer | #203 の branch（`feat/center-supervisord-203`）に、3 章の形の雛形（`packages/center/linux/bantou-center.service.in`・`supervisord.conf.in`）と `center-linux.sh` が在る。develop には無い。実機は人の HOME の user unit のまま | branch を入れる。Linux の state 排他と build の入口（PR #142）は別に要る。隔離環境（container）で確かめた範囲は `docs/ops/center-linux.md` の「確かめた事」に在る。実機、再起動をまたぐ自動起動、本物の center binary での試験と、実機の移行（同 4 節）は未実施 |
| `packages/center/src/args.ts:4` | `--config` の既定が `~/.config/bantou/center.json` | 変更不要（Center は `supervisord.conf` の `command` 行で `--config` を明示する）。サービスモードで `--config` の省略を断るかは検討 |
| `packages/center/src/agents/claude/named.ts:15`、`agents/codex/adapter.ts:65` | `CLAUDE_CONFIG_DIR`・`CODEX_HOME` が無い時は HOME の下 | 変更不要。Center の雛形では `CLAUDE_CONFIG_DIR` を指定しない（3 章。今の Center の起動環境を保つ） |
| `packages/center/src/service-mode.ts` | HOME と PATH の明示だけ検査 | HOME が人の HOME でない事までは見ない。検査を足すかは検討 |
| `packages/center/src/center-update.ts:13`、`packages/center-app/scripts/update-center.sh:40-41` | `~/.local/share/bantou/center-update/` | Mac の bantou-center.app 用。Linux の更新は固定 path の binary の置き換え（`center-linux.sh place --replace yes`。手順は `docs/ops/center-linux.md` 3 節）。更新の入口の program は #204 |
| `install-service.sh`・unit の test | 旧既定を前提にした検査が在れば | 既定を変える時に一緒に直す |

## 8. 資料の旧 path の整理

直した物: `docs/ops/server-install.md`（設置の command・unit を消す手順・移行の節を `/opt/bantou/server` に）、`docs/ops/center-server.md`・`packages/center/README.md`・`CLAUDE.md`（この文書への案内）。

意図して残した物:

| 場所 | 残した記載 | 理由 |
|---|---|---|
| `docs/ops/server-install.md` §2・§6.3 | `/home/bantou`・`/Users/bantou` | script の今の既定と、旧既定で設置済みの host の説明 |
| `docs/ops/server-install.md` §7 | 旧手順書の要点（204 の実測） | 経緯の記録 |
| `docs/ops/center-server.md`、`packages/center-app/README.md`、`packages/desktop/`、`docs/design/center-*.md`、`docs/design/approval-via-center.md`、`docs/ops/jai-setup.md` | `~/.local/share/bantou/` | Mac の配置（login している利用者の HOME）。契約の対象外 |
| `docs/ops/jai-agent-cleanup.md`、`docs/jai-agent-decisions.md` | `/Users/koube/.local/share/bantou` | mac200 の実測の記録 |
| `packages/center/README.md` | `--config ~/.config/bantou/center.json` | 開発時の起動例と CLI の既定 |
| `packages/server/README.md`、`packages/server/bin/bantou.mjs` | `~/.config/bantou/config.json` | 旧既定の読み替えの説明 |
| `docs/ops/web-install.md`、`docs/ops/web-setup/` | user unit + linger、`~/.local/share/bantou-web` | bantou-web（別の service、`<run-user>`）。契約の対象外 |
| `packages/memory/` | user unit + linger、`~/.config/bantou-memory/env` | bantou-memory（別の service）。契約の対象外 |
| `docs/ops/release.md`、`docs/ops/desktop-signing.md` | `~/.config/bantou/signing-identity` など | release をする人の機械の設定 |
| `docs/history/`、`docs/handoff.md`、`docs/ops/center-system-daemon-handoff.md` | 当時の path | 履歴 |

## 9. 他 repo の関係箇所と、未確定の事

他 repo（一覧と対応案だけ。起票・変更はしていない）:

- SkillVol（agent の unit と mount の指定）: unit の `/opt/bantou-server/skillvol-agent` の path 5 か所と `Environment=HOME`、mount 先。対応案は 6 章の 9。`vagrant` の HOME に同じ agent の user unit の file（`~/.config/systemd/user/skillvol-agent.service`、`%h/work/skillvol-agent`）が残っている。動いているのは system unit の方で、user unit の file を消すかは SkillVol 側で決める。
- Center の Linux 用の installer（`center-linux.sh`）を持つ作業 branch: 7 章の 4 行目。
- agent-messenger: 設定は HOME の下（`.agent-messenger/`）なので、HOME を分ければ service ごとに分かれる。repo 側の変更は見込んでいない。

未確定（skills 由来を含む）:

1. SkillVol の mount 先の指定がどこに在るか（agent の dir の設定か、SkillVol の API 側か）。`bantou` の所有で読めていない。
2. 1 つの agent で 2 か所（Server と Center の `.claude/skills`）へ mount できるか。できない時の案: agent を 2 つ動かす／mount は 1 か所にして、もう片方は読み取りだけの bind mount にする。symlink で済ませるかは「`.claude` を分ける」契約との兼ね合いで利用者が決める。
3. 今の Server の `.claude/skills` が mount か、ただの dir か（`/opt/bantou-server` の中は読めていない）。
4. Center の project の作業 dir が人の HOME（`/home/vagrant/...`）に在る時の扱い（`bantou` へ移すか、group の権限で読ませるか）。
5. Center の状態の file の中に絶対 path がどれだけ入っているか（移行の 6 で洗い出す）。
6. macOS の Server（LaunchDaemon）の HOME を `/opt/bantou/server` に揃えるか、`/Users/bantou` のままか。
7. `usermod -d` の時点で `bantou` の process が残っていると変更できない事が在る（2 で全部止める前提）。
