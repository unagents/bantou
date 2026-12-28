# bantou-server 設置手順書（標準形: 専用ユーザーの HOME = server root）

- 更新: 2026-12-25（Server HOME を `/opt/bantou/server` にする設置契約を反映。Server と Center の配置・移行・rollback・実装が要る箇所は `docs/ops/install-layout.md`）。2026-11-08（旧版は 192.168.1.209 向け手順書。204 の実測を元にしていた）。
- 手作業は**設置時の 1 回だけ**。以後の起動・再起動・host 再起動後の復帰は OS の監督（systemd / launchd）に任せる。
- token・パスワード・credential の値はこの文書に書かない。

## 1. 標準形

host ごとに server 専用の OS ユーザー（既定名 `bantou`）を 1 つ作る。このユーザーの **HOME が server の root dir**。次を全部その配下に置く。

| もの | 場所 |
|---|---|
| config | `$HOME/config.json` |
| log / lock / ready | `$HOME/server.log` / `server.lock` / `server.ready`（`server.exit`, `update.json` も） |
| server の安定 id | `$HOME/server.json`（`{"server_id":"srv-...","created_at"}`。初回起動で 1 回生成。再起動・自己更新でも変わらない） |
| cap 記録・worker 作業 dir | `$HOME/caps/`、`$HOME/workers/` |
| claude の設定・認証 | `$HOME/.claude`（`CLAUDE_CONFIG_DIR`） |
| git の身元・credential | `$HOME/.config/git/gitconfig`（`GIT_CONFIG_GLOBAL`）、`credentials` |
| messenger の broker 指定 | `$HOME/.agent-messenger/config.json` |
| claude CLI / toolchain | `$HOME/.local/bin/claude`、`$HOME/.bun/bin` など |

- host の他ユーザー（vagrant など）と HOME も ACL も共有しない（HOME は `750`）。
- **設置後は ssh しない**（人が bantou の HOME に入る運用にしない）。やむを得ず状態を見る時は、設置者が sudo で `sudo tail server.log`（server と npx の出力の本体。起動失敗の原因もここ）、`sudo systemctl status bantou-server`（active/failed と直近の行）、`sudo journalctl -u bantou-server -e`（systemd の起動/停止メッセージ程度。server の出力は出ない）を見る。bantou ユーザーでログインはしない（パスワードログイン不可）。
- 起動は `npx -y bantou@<ver> --config $HOME/config.json`。既存の `--supervise` 自己更新はそのまま動き、その上に OS 監督が乗る。
- Linux は **systemd の system unit**（`User=bantou`、`Restart=always`、`WantedBy=multi-user.target`）に決めた。user unit + linger は使わない（linger の設定漏れで host 再起動後に戻らない事故を避けるため）。macOS は launchd の **LaunchDaemon**（`UserName=bantou`、`KeepAlive`）。
- server 本体の対応: config の `workspace` を省略すると config.json のある dir が root になり、その場合 `session.env.CLAUDE_CONFIG_DIR` の既定は `<root>/.claude`。`--config` を省略すると `$BANTOU_HOME`（無ければ `$HOME`）の `config.json` を使う。そこに無く、旧既定の `~/.config/bantou/config.json` があればそれを使う（後方互換）。`--config` と `workspace` を明示する従来の指定もそのまま動く。install script は明示形の config を書く（root 既定に未対応の公開版でも動く）。

## 2. 事前条件（設置者が host に入れておくもの）

- Linux(systemd) または macOS。root（sudo）で入れる設置者。
- node 22 以上と npm/npx、git を **system 全体**に（`/usr/bin/node` 等。bantou ユーザーが実行できる場所）。git は worker の作業の環境（cap の origin と worktree。`prepare_workspace`）の用意に使う。`git worktree add` と `rev-parse --path-format=absolute`（git 2.31 以上）を使い、2.36.1（仕様の実測）・2.43.0（実装の test）で確かめてある。**NVM など人の HOME 配下の node は不可**（bantou から実行できない。script は `sudo -u bantou test -x <node>` で検査して die する）。
  Ubuntu 24.04 での node 22（NodeSource。[nodesource/distributions](https://github.com/nodesource/distributions) の手順）:
  ```bash
  sudo apt install -y curl git
  curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh
  sudo -E bash nodesource_setup.sh
  sudo apt install -y nodejs        # npm / npx も入る（/usr/bin/node）
  rm nodesource_setup.sh
  node -v                           # v22.x
  ```
- 外向き通信: `registry.npmjs.org`、`github.com`、Anthropic API、LAN の messenger broker。
- 同じ host に既に別の bantou server が居る場合は port が衝突する（内蔵 broker 7901、mcp 7902、UDP 7902 discovery）。第 2 instance には `--broker-port` / `--mcp-port` / `--discovery off` を付ける。

## 3. 設置（1 回だけ）

`packages/server/scripts/install-service.sh` を使う（unit の雛形は `scripts/service/`）。npm package `bantou` に `scripts/` は入らないので、**作業用に repo を git clone して実行し、終わったら消す**。repo（https://github.com/unagents/bantou）は公開で、clone に認証は要らない（未認証の HTTPS で 200 を確認済み）。

```bash
# 設置者の作業 dir に clone（設置後は消す。bantou の HOME には置かない）
WORK="$(mktemp -d)"
git clone --depth 1 https://github.com/unagents/bantou.git "$WORK/bantou"
S="$WORK/bantou/packages/server/scripts/install-service.sh"

# まず dry-run（何も変更しない）
sudo "$S" --dry-run

sudo "$S" \
  --home /opt/bantou/server [--user bantou] [--version 0.6.2] \
  [--broker http://192.168.1.202:7901 ...] \
  [--broker-port N --mcp-port N --discovery off] [--no-start]

# 設置が済んだら clone を消す（unit は /etc/systemd/system に置かれ、clone を参照しない）
rm -rf "$WORK"
```

- **`--home /opt/bantou/server` は必ず付ける**（設置契約。`docs/ops/install-layout.md`）。script の既定は今も user=`bantou`、home=`/home/bantou`（macOS は `/Users/bantou`）のままで、既定の変更は実装側の残作業（同資料の「実装が要る箇所」）。親 dir `/opt/bantou` は先に作る（`sudo install -d -m 755 /opt/bantou`。script が親 dir を作るかは未確認の為）。親は `bantou` の所有にする契約なので、user `bantou` が出来た後（script の後）に `sudo chown bantou:bantou /opt/bantou` を流す（`-R` は付けない。user `bantou` が既に在る host は、最初から `sudo install -d -m 755 -o bantou -g bantou /opt/bantou` でよい）。version の既定は `latest`。**`--version` での固定は非推奨**（下記）。
- やること: ユーザー作成（パスワードログイン不可。HOME が先にあって所有が違えば `chown` で bantou にする。**HOME 直下の 1 つだけで再帰しない**）→ bantou から node が実行できるか検査 → HOME 配下の雛形（`.claude` `.config/git` `.agent-messenger` `.local/bin`、`server.log` を bantou 所有・`640` で先に作成）→ `config.json` / `gitconfig` 生成 → unit（plist）配置 → enable・起動 → 「次に手でやること」を表示。
- `latest` が既定なのは、server の自己更新（npm の最新版へ自分で上がる。§4「版の更新」）と整合するため。unit の `ExecStart` は `npx -y --prefer-online bantou@<version>` で（`--prefer-online` は npx の cache にある古い版で起動しないよう registry に問い直す。無いと restart で cache の古い版が起動することがある。既存の unit は script の再実行で入る。それまでは server の自己更新が npm の最新版へ上げる。protocol 1.x の server だけは center の `update_server` が移す）、採用済みの版の記録（`adopted.json`。§4「採用済みの版」）が無い時は、restart / host 再起動でこの版を起動する。記録が在る時は記録の版で起動し、unit の版（`latest` でも `--version` の固定版でも）へは戻らない。`--version` を変えて再実行しても記録の版は変わらない。
- 冪等: 既存のユーザー・config.json・gitconfig・認証は上書きしない。HOME が違う既存ユーザーには die する。unit は内容が変わった時だけ置き換えて **restart する**。内容が同じなら start のみ。
  - 特に **`--version` で固定して設置した後に、`--version` 無しで再実行すると unit が `latest` に変わり restart される**（逆に `--version` を付け直しても同じ）。script は設置の作業に入る**前**に「既存 unit の内容が変わる / restart する / 採用済みの版が在ればその版で起動し、`--version` の再実行では変わらない（記録が無い時だけ unit の版で起動する）」を警告表示する。確認だけなら `--dry-run`。
  - restart で実行中の cap / worker は中断されるので、再実行は cap が空の時に行う。
  - `--no-start`: unit の配置と enable までで起動しない（移行で caps を移してから起動する用。6.1）。
  - 値の検査: `--broker-port` / `--mcp-port` は 0..65535 の整数、`--discovery` は `on` / `off`、`--broker` は `http(s)://host[:port]` 形式でなければ die する。
- 既存の HOME を `--home` に指定する場合は、空の dir を推奨する。HOME 直下の所有しか直さないので、中身の所有が違う（別ユーザーのファイルが入っている）なら、事前に中身を整理するか、設置者が `sudo chown -R bantou: <home>` を手で行う（中身が本当に bantou のものでよいか確認してから）。
- `--home` は絶対パスで、使える文字は英数字と `. _ / -` のみ（空白や `|` `&` などは sed 置換と systemd の `ExecStart` / `Environment` を壊すため die する）。
- macOS(launchd) は script を用意したが**実機では未検証**（209 は Linux）。初回は dry-run で内容を確認すること。

### 設置後に手でやること（正規手順）

以下の `/opt/bantou/server` は設置契約の Server HOME（`--home` に渡した値）。`--user` を変えた場合は、ユーザー名を読み替える（`bantou` → `--user` の値）。5・6 章のパスも同じ。

```bash
# 1. claude CLI を bantou ユーザーで入れる（公式 native installer。/opt/bantou/server/.local/bin/claude に入る。
#    https://code.claude.com/docs/en/setup の "Native Install"）
sudo -u bantou -H bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
sudo -u bantou -H /opt/bantou/server/.local/bin/claude --version
#    ログイン（対話が要る。browser が開けない host は、表示された URL を別端末で開き、出た code を貼る）
sudo -u bantou -H env CLAUDE_CONFIG_DIR=/opt/bantou/server/.claude /opt/bantou/server/.local/bin/claude auth login
sudo -u bantou -H env CLAUDE_CONFIG_DIR=/opt/bantou/server/.claude /opt/bantou/server/.local/bin/claude auth status

# 2. GitHub の鍵/credential は bantou の HOME 配下に、この host 専用のものを置く
#    /opt/bantou/server/.config/git/credentials  （https://<user>:<token>@github.com 形式、chmod 600）
#    または sudo -u bantou -H gh auth login
#    token は最小権限（対象 repo の contents read/write 程度）。他 host の token を使い回さない。

# 3. 認証を置いた後 restart
sudo systemctl restart bantou-server        # macOS: sudo launchctl kickstart -k system/com.unagents.bantou
```

他ユーザーの claude credentials のコピーは正規手順ではない（OAuth セッションの共有になる）。

## 4. 起動・再起動・停止（以後の運用）

| 操作 | Linux | macOS |
|---|---|---|
| 状態 | `systemctl status bantou-server` | `sudo launchctl print system/com.unagents.bantou` |
| 再起動 | `sudo systemctl restart bantou-server` | `sudo launchctl kickstart -k system/com.unagents.bantou` |
| 停止 | `sudo systemctl stop bantou-server` | `sudo launchctl bootout system/com.unagents.bantou` |
| 自動起動の確認 | `systemctl is-enabled bantou-server` | plist が `/Library/LaunchDaemons` にあること |

host 再起動後は OS が自動で起動し、server が peer 登録して center の discovery（`server_peers` / `remote_list`）に再び現れる。**peer id は起動のたびに変わる**ので、再起動後は新しい id を見る。peer 名は全 instance 共通の `bantou-server`（host 名は messenger の host で区別）。

### 版の更新（自己更新）

版の更新は server が自分で行う（center の `update_server` は、protocol 1.x の server を今の版へ移すための物）。unit が追うのは launcher で、launcher は更新の間も残るため systemd と競合しない。npm に新しい版を公開した時、動いている server では次の事が起きる。

- いつ替わるか: server は `update.checkIntervalMs`（既定 10 分）ごとに npm の最新版を見る。新しい版を見つけると新しい launch を取り出さなくなり、動いている worker が全部終わった所で終了し、supervisor が新しい版で起こし直す。新しい版が起動できなければ前の版に戻し、その版は再び試さない。
- 待つ時間: 動いている worker を最大 `update.maxWaitMs`（既定 30 分）待つ。worker が無ければ見つけてすぐ替わる。
- 動いている worker: 上限までに終わった worker の結果は普段どおり cap に返る。上限を越えた worker は止められ、その結果は cap に送られない。待ちの間に届いた launch・返事は `pending-jobs.json` に残り、新しい版の server が続きを流す。
- 起こした直後・待ちから外す書き込みの前に server が落ちると、起動し直した時にその job が 1 回余分に走り得る（Claude も plugin の job も同じ条件。余分に走るのは最大 1 回で、結果の知らせは走った run ごとに 1 回＝最大 2 つ届く）。待ちの順（queue）は変えない。
- 止めたい時: 自己更新を切る設定は無い（`update.spec` は `{version}` を含む必要があり、固定版は書けない）。`--version` で固定しても自己更新は動き、上がった後の restart / host 再起動では採用済みの版（下記）で起動する。公開を避けられない時は、cap が空の時間に公開するか、`update.maxWaitMs` を長くして worker が止められないようにする。

#### 採用済みの版（`adopted.json`）

server は、起動に成功した版を `adopted.json` に記録し、次の起動でその版を使う。unit の `npx` が指す版（`latest` でも `--version` の固定版でも）と記録の版が違う時は、記録の版で起動する。

- 場所: `config.json` と同じ dir（`workspace` を別の dir にしていても、workspace には置かない）。中身は `{spec, version, at}` で、`spec` は `npx --package` に渡す固定の版（`update.spec` の `{version}` を置き換えた物。既定は `bantou@<版>`）。
- 書かれる時: その版の server が ready になった後。記録が無い初回の起動、自己更新の成功、次期 supervisor への引き継ぎの成功の 3 つ。記録が在る時の通常の起動と、更新の失敗（前の版へ巻き戻した時）では書き換えない。
- 起動の時: 起動入口は記録を読み、記録が無いか記録の版が自分と同じなら自分で起動する。違う版なら、その版を `npx` で取得して `--version` の答えが記録と合う事を確かめてから、その版で起動する（`server.log` に「採用済みの版で起動」と出る）。
- 起動しない時: 記録が読めない・壊れている、記録の版を取得できない、取得物の版が記録と合わない。この時は別の版（`latest` や unit の版）では起動せず、理由を `server.log` に出して終了する。
- 記録を外したい時: server を止めて `adopted.json` を消すと、次の起動は unit の `npx` が指す版で起動し、ready になったその版が新しい記録になる。
- `--version` の固定: 自己更新で上がった版は restart / host 再起動後も保たれる（固定版へは戻らない）。固定は非推奨のまま。

### 多重起動 guard（host lock）

1 host に bantou-server は 1 つだけ。launcher は起動時に host 共通の lock `/tmp/bantou-server.lock`（user をまたぐ固定パス。0666、中身は pid / user / workspace / 起動時刻）を取り、既に別の bantou-server が生きていれば、既存の pid・user・止め方を stderr（`server.log`）に出して **専用の exit code 75** で終了する。symlink・hardlink・通常 file でない・読めない/書けない lock（他 user が置いた不正な file を含む）も、辿らず/触らず同じく 75 で止まり、message に消し方（root が `rm /tmp/bantou-server.lock`）が出る。systemd unit には `RestartPreventExitStatus=75` が入っており、無効にし忘れた 2 つ目の unit は 75 で再起動が止まる（`Restart=always` でも 10 秒ごとに `npx` が走り続けない）。launchd の plist は exit code ごとの再起動除外ができないため同等の設定は無く、2 つ目を無効にし忘れると `ThrottleInterval` の 10 秒ごとに再試行して `server.log` に message が追記され続ける（`sudo launchctl bootout system/com.unagents.bantou` で止める）。test・開発で意図して複数動かす時だけ env `BANTOU_SERVER_ALLOW_MULTI=1` で外せる（取得も解放もしない）。lock は正常終了で消え、SIGKILL・OOM・host 再起動で残った lock は、pid の生存と起動時刻（pid 再利用の判別）で stale と判断して次の起動が取り直すため、手で消す必要はない。`<workspace>/server.lock` は別物で、supervisor の交代・引き継ぎを workspace 内で守るもの（host lock は launcher の寿命の間だけ保持され、自己更新で supervisor が替わっても自分の lock と衝突しない）。既に配置済みの unit には `RestartPreventExitStatus=75` が無いので、`install-service.sh` を再実行して unit を更新する。

## 4.5 使う agent の許可（`agents.allowed`）

worker を動かせる agent は `$HOME/config.json` の `agents.allowed`（plugin id の配列）で許可する。**省略時の既定は `["claude"]` だけ**で、codex など他の agent は許可しない限り launch が断られる（断りは cap へ `failed` の report で返る）。

```json
{ "agents": { "allowed": ["claude", "codex"] } }
```

- 許可しても、その host に実行 file と認証が無ければ server-info の `plugins` で使えない物（理由つき）として載り、launch は断られる。
- `pluginId` を省いた launch は従来どおり Claude で動く。許可を外した後の reply は、その worker を起こさず `failed` を返す。
- 設定を変えたら server を再起動する。

## 4.5 server の見分け方（server_id）

- 各 server は workspace ごとに安定した `server_id`（`srv-` + hex 10 桁）を持ち、`hello_result` / `status_result` が `server_id`・`host`・`user`・`workspace`・`server_version` を返す（protocol 1.7.0 以降の server。旧い server は返さず、messenger の peer id で扱う）。
- 保存先は `$HOME/server.json`（標準形では bantou の HOME）。消すと次の起動で別の `server_id` が振られる（center の記録が旧 id に残る）ので、設置・移行で HOME を作り直す時は `server.json` も引き継ぐ。
- workspace や VM をコピーして `server.json` ごと複製すると、同じ `server_id` の server が 2 つできる。複製した側は `server.json` を消してから起動する（新しい id が生成される）。
- 識別情報（`host` / `user` / `workspace` / `server_id`）は、`hello` / `status` を送れる messenger の peer に見える。`server.json` に secret は無く、読み取り可（umask 次第の既定権限）でよい。
- **同じ host に 2 つ server がある時**（例: 移行中に旧 vagrant 直の server と bantou ユーザーの server が並ぶ）は、`host` が同じでも `user` と `workspace` と `server_id` が違うので、それで見分ける。名前（`bantou-server`）は全部同じで、見分ける材料にならない。
- 確認: `sudo grep server_id= /opt/bantou/server/server.log | tail -1`（起動行 `server_id=... host=... user=...`）、または `sudo cat /opt/bantou/server/server.json`。

## 4.6 退役（server を外す）

host に入って root で止めずに、center から server を退役させる（protocol 1.8.0 の `retire_server`。center の tool / desktop から）。**不可逆**: 印 `<workspace>/server.retired` が残り、消すまで起動しない。

1. **center から退役を指示する**（`server_id` を付ける。名前は全 server が `bantou-server` なので、host・user・workspace・`server_id` で対象を確かめる。4.5）。server は新しい task / worker_start を断り、動いている cap・worker を止め、messenger の登録を外し、**exit 76** で終わる（launcher・supervisor も一緒に終わる）。返信 `retire_result` に止めた cap / worker の数、終了予定時刻、host で消す手順（`host_steps`）が入る。
2. **host で消す**（設置者が sudo で。server は専用ユーザーで動き権限が無いので、自分の unit は消せない）。`host_steps` の例（systemd、workspace = HOME）:
   ```bash
   sudo systemctl disable --now 'bantou-server.service' && sudo rm -f '/etc/systemd/system/bantou-server.service' && sudo systemctl daemon-reload
   sudo userdel -r 'bantou'      # 専用ユーザーの時だけ。HOME（= workspace）ごと消える
   # 同じ host の Center も bantou で動かしている時は userdel しない（Center が動かなくなる）。
   # Server だけ外す時は unit を消した後に sudo rm -rf '/opt/bantou/server'（docs/ops/install-layout.md）
   ```
   workspace が HOME の外なら 3 行目に `sudo rm -rf '<workspace>'`。macOS は `sudo launchctl bootout 'system/<label>'; sudo rm -f '/Library/LaunchDaemons/<label>.plist'` と `sudo sysadminctl -deleteUser`。専用でないユーザー（人のアカウント）では user 削除を**実行しない**。
3. **戻らない仕組み**: 子の exit 76 が既存の経路（supervisor の `server.exit` → launcher の終了コード）で launcher の終了コードになる。unit は `RestartPreventExitStatus=75 76` で再起動しない。host lock と `server.lock` は解放される。印がある間 `bin/bantou.mjs` は起動せず exit 75。
4. **再び使う**: 印 `<workspace>/server.retired` を消してから起動する（unit を消していない場合）。

制約:
- **旧 unit**（`RestartPreventExitStatus=75` だけ）は、76 で一度（10 秒後）起動し直すが、印の拒否（exit 75）で止まる。unit を更新するなら `install-service.sh` を再実行する（restart が走るので cap が空の時に）。
- 旧 unit かつ `--version` で**旧版に固定**した構成では、起動し直しで走る旧版の `bantou.mjs` が印を見ないため、server が戻る。固定を外して `install-service.sh` で unit を更新してから退役するか、host の手順（1 の unit 削除）を先に行う。
- **launchd**: plist は `KeepAlive` の `PathState` で `<HOME>/server.retired` がある間は起動し直さない（launchd.plist(5) の記述に基づく。**macOS 実機は未検証**）。path は plist に固定なので `workspace = HOME` の標準形が前提。旧 plist（`KeepAlive true`）は 10 秒ごとに起動し直し、そのたびに exit 75 の message が `server.log` に残る（止めるには plist の更新か `sudo launchctl bootout system/com.unagents.bantou`）。
- protocol 1.8.0 未満の旧 server は `retire_server` を知らず、無返信になる。center はその server には送らない（手で止める）。無返信を退役済みと見なさない。

## 5. トラブル時に見る場所

見るのは設置者が sudo で（ssh して bantou の HOME に入らない。1 章）。

- `/opt/bantou/server/server.log`（起動・設定読込・broker・`peer 登録: name=bantou-server id=...`・`指示受信`/`返信`）。所有は bantou、`640`（script が先に作る）。他ユーザーは読めないので `sudo tail -f /opt/bantou/server/server.log`。
  - 運用メモ: `server.log` は追記のみでローテーションしない。放置すると無限に伸びるので、`du -h /opt/bantou/server/server.log` を時々見て、大きければ設置者が `sudo logrotate` 等で整理する（`copytruncate` が安全。`append:` で開いたままなので mv だけでは書き先が変わらない）。
  - worker の log（`<workspace>/<cap>/jsonl/<worker_id>.jsonl`）: 書き込みが遅い disk で溜まる文字列は 4 MiB まで。越えた行は file へ書かずに捨て、終わりに「何行を捨てた」を 1 行だけ残す（結果・報告は減らない）。worker の終わりが log の書き終わりを待つのは最大 5 秒。
- `sudo journalctl -u bantou-server -e`: systemd の起動/停止/再起動のメッセージ程度。unit は `StandardOutput` / `StandardError` を `append:` で `server.log` に向けているので、**server と npx の出力（起動失敗の本文を含む）は journal に出ず `server.log` にだけ出る**。起動失敗の原因は必ず `server.log` を見る（macOS は `server.log` のみ）。
- `sudo systemctl status bantou-server` が failed → 原因は `server.log` の末尾（`sudo tail -n 50 /opt/bantou/server/server.log`）。journal は「いつ落ちて再起動したか」の確認用。`Restart=always` / `RestartSec=10` なので連続失敗でも 10 秒間隔で再試行する。
- 起動しない: `config.json` の JSON と `workspace`、node ≥ 22 が bantou の PATH にあるか、ポート衝突（`ss -tulnp | grep -E ':79[01][0-9]'`）。
- 「既に起動中 pid=...」: `server.lock` の pid が生きている。旧手動プロセスが残っていないか `pgrep -af bantou`。
- messenger に出ない: `$HOME/.agent-messenger/config.json` の broker に host から届くか（`curl <broker>/health`）。
- claude が動かない: `sudo -u bantou -H env CLAUDE_CONFIG_DIR=$HOME/.claude $HOME/.local/bin/claude auth status`。
- git/push できない: `sudo -u bantou -H env GIT_CONFIG_GLOBAL=$HOME/.config/git/gitconfig git ls-remote <repo>`。

## 6. 移行手順

### 6.1 204（claudeAgent が /home/vagrant を共用していた構成。廃止対象）

旧構成: `claudeAgent` が `/home/vagrant/work/bantou-server-ws`（以下 `$WS`）を workspace に、手動 `npx` で起動（unit 無し）。claude の設定は `/home/vagrant/.claude-agent`。204 は **先に旧 server を止めてから**移す（並走しない）。順序は「旧 server 停止 → caps 移送 → 新 server 起動」。設置者が sudo で行う（204 の sudo はパスワードが要る）。

**0. 事前確認**

```bash
WS=/home/vagrant/work/bantou-server-ws
command -v rsync || sudo apt install -y rsync      # 無ければ入れる（代わりに cp -a でも可）
# 進行中の cap / worker が無いこと（state が running のものが 0 件）
sudo sh -c "grep -l '\"state\": \"running\"' $WS/caps/*/state.json $WS/workers/*/state.json"   # 何も出なければ OK
```

- 旧パスの記録について（実コードの確認結果）: `caps/*/state.json` のフィールドは `session_id` / `state` / `last_started_at` / `last_finished_at` / `last_error`（任意）/ `retries` だけで、**パスのフィールドは無い**。`logs/center.json`（center の peer）、`logs/task.json`、worker の `logs/owner.json`（`cap_id`）にもパスは無い。
- 旧パスが効くのは `session_id` の先。cap / worker は `<root>/caps/<id>`（`workers/<id>`）を cwd に claude を `resume` する。claude の会話記録は旧 `CLAUDE_CONFIG_DIR`（`/home/vagrant/.claude-agent`）側にあり、新 HOME の `.claude` には無い。そのため移した cap を再開すると `session が無いので新規に切り替え`（`server.log`）となり、**会話の文脈は引き継がれず新しい session で始まる**。cap の作業 dir の中身（clone など）と `logs/` は移る。進行中の cap があると中断されるので、上の確認で 0 件にしてから移す。

**1. 旧 server を止める**

```bash
# 旧の起動引数（--config の指定）と launcher を控える。launcher の PID は server.lock の launcher フィールド
sudo cat "$WS/server.lock"          # 例: {"pid":1234,"version":"0.6.2","started_at":"...","launcher":1200}
L="$(sudo node -p "JSON.parse(require('fs').readFileSync('$WS/server.lock','utf8')).launcher")"
ps -o pid,user,args -p "$L"          # node ... bantou（launcher）であること。--config の値を控える
# launcher フィールドが無い（旧い launcher）時は lock の pid（supervisor）を使う
sudo kill -TERM "$L"
# server.lock が消えるまで待つ（最大 60 秒）
timeout 60 bash -c "while [ -e '$WS/server.lock' ]; do sleep 1; done" && echo "lock 消えた"
pgrep -af bantou                     # 旧プロセスが残っていないこと
# 0 章の確認から停止までの間に cap が走り出した可能性があるので、停止後にもう一度確認する
sudo sh -c "grep -l '\"state\": \"running\"' $WS/caps/*/state.json $WS/workers/*/state.json"
```

- 停止後の再確認で `running` が残っていたら、その cap / worker は停止で中断されたもの（state が `running` のまま残る）。どの cap かを控え、移送・起動の後に center から再度 kick する。

**2. 旧 config を退避する**（新 HOME には使わない）

旧 config は、上で控えた `--config` の指定先。省略して起動していた場合は旧既定の `~/.config/bantou/config.json`（起動ユーザーの HOME 側）、claudeAgent 側にあればそれ。

```bash
mkdir -p ~/bantou-migration                       # 設置者の HOME。bantou の HOME ではない
cp -a <旧 config.json> ~/bantou-migration/config.json.old
# 中の broker / mcp / discovery / model 等の値を控え、新 config は script の引数で作る（旧 config を /opt/bantou/server に置かない）
```

旧 config は**移行が完了するまで消さない**（問題があれば旧 server をこの config で起動し直して戻せるようにする）。消すのは 6 の後片付けで、旧 workspace と一緒に。

**3. 新ユーザーを設置（起動はしない）**

旧 server は止まっているので既定 port のままでよい。`--no-start` で unit の配置と enable までにし、caps を移す前に新 server が空の caps で起動しないようにする。

```bash
sudo "$S" --home /opt/bantou/server --no-start --broker <旧 config の broker> ...      # $S は 3 章の script
```

**4. caps を移す**（新 server は未起動）

```bash
sudo rsync -a "$WS/caps/" /opt/bantou/server/caps/
sudo rsync -a "$WS/workers/" /opt/bantou/server/workers/        # worker の owner 記録（logs/owner.json）を引き継ぐため
sudo chown -R bantou:bantou /opt/bantou/server/caps /opt/bantou/server/workers
# HOME は 750 だが bantou 自身が所有者なので読める。確認:
sudo -u bantou ls /opt/bantou/server/caps | head
sudo -u bantou sh -c 'for f in /opt/bantou/server/caps/*/state.json; do test -r "$f" || echo "NG $f"; done'
```

**5. 認証を用意して起動**

claude CLI の導入・login と GitHub 鍵を 3 章の手順で bantou の HOME に用意する（claudeAgent / vagrant の credentials は共有しない）。

```bash
sudo systemctl start bantou-server
sudo tail -n 30 /opt/bantou/server/server.log          # 「起動」と「peer 登録」
```

center の discovery（`server_peers` / `remote_list`）に現れることを確認する。

**6. 後片付け**

数日 center から問題なく見えたら旧 workspace（`$WS`）と `claudeAgent` ユーザー、`~/bantou-migration` を片付ける（設置者判断）。

### 6.2 209 / 206 / mini10（vagrant 直で動かしている構成）

同じ標準形へ移行する。vagrant 配下の server は worker（cap）自身を動かしていることがあるので、**新 instance を先に別 port で立ち上げて動作確認し、切替は cap が空の時に行う**。順序は 6.1 と同じ「旧 server 停止 → caps 移送 → 新 server 起動」で、旧と新を並走させてよいのは移送前の動作確認だけ。**旧が動いている間は caps を rsync しない**。

1. `install-service.sh` を `--home /opt/bantou/server` と `--broker-port` / `--mcp-port` / `--discovery off` 付きで実行し、第 2 instance として起動・確認（209 でこの手順を実施済み。`docs/history/20261108-*-service-user-install/report.md`）。この時の caps は空。
2. claude CLI の導入・login と GitHub 鍵を bantou の HOME に用意（3 章）。
3. cap が空になるのを待つ（6.1 の 0 章の確認。running が 0 件）。旧 server を停止する（6.1 の 1 章。`server.lock` の `launcher` に SIGTERM、`server.lock` が消えるまで待つ）。旧 config は 6.1 の 2 章のとおり退避する。
4. 新 instance を止めて旧 workspace の `caps/` と `workers/` を移す（6.1 の 4 章。旧パスの扱いも同じ）。
5. 新 instance の port を既定に戻す: `config.json` の `broker` / `mcp` を **`sudo -u bantou` で**消し（例: `sudo -u bantou -H nano /opt/bantou/server/config.json`。root で編集すると所有が root になり bantou が読めなくなる）、`sudo systemctl restart bantou-server`（旧は 3 で止まっているので衝突しない）。
6. 旧 workspace は退避してから削除。

### 6.3 `/home/bantou` で設置済みの host（旧既定の HOME）

2026-12-25 より前にこの手順で設置した host は、Server HOME が `/home/bantou`。`/opt/bantou/server` への移し方、`server_id`・caps・認証の引き継ぎ、戻し方（rollback）は `docs/ops/install-layout.md` の「移行」「rollback」。実機の停止・sudo は利用者の承認を得てから行う。

## 7. 参考: 旧手順書の要点（204 実測 2026-11-03）

- 204 は systemd 無し・手動 `npx`・claudeAgent が vagrant の HOME を共有。launcher は凍結（更新されない）、supervisor と常駐本体は自己更新。
- messenger は先頭から `/health` に応答する broker を使う（`~/.agent-messenger/config.json`）。202（mini10）・210（air-7）は mesh 有効。token の有無は未確認。
- config の全キーと既定値は `packages/server/README.md`。

## JAI の SDK（server を上げた後）

- server の npm package に JAI の SDK は入らない。**server を上げた後に、JAI を使う host で SDK を置く**（`node packages/agent-bridge/scripts/jai/sdk.mjs`。`jai-setup.md` の 3 節）。置くまで JAI だけが理由つきで使えない（ほかは普通に動く）。起こし直しは要らない。

## JAI の実行子を server 単独の npm 配布で届ける（#131。bantou 0.15.2 から）

> 2026-12-24 の状態: branch `fix/server-jai-worker`（#131 の `fix/server-jai-pack` を合流済み）の中身。**npm へは dist-tag `next` で 0.15.2 を公開済み（`latest` は 0.15.1 のまま）。初回の対象 host 1 台だけを 0.15.2 に固定し、SDK・Project の鍵を置いて JAI を有効にし、service 本体を通した実応答を確かめた（2026-12-24。下の「確かめた事」）。その後、指定の追加 5 台も 0.15.2 に切り替えて同じ確認をした（計 6 台。下の「指定の 6 台への展開」）。`latest` への移行はしていない。** 実行子の entry とその場所を常駐本体へ渡す所は #131、それを使って JAI の worker を起こす側（registry・Worker・実行経路）は #130 の分で、`fix/server-jai-worker` で両方を合わせた（合流 e8d4055b）。両方が入った版（0.15.2）でないと server で JAI は動かない。

### 何が package に入るか

- `bin/jai-session.mjs`: JAI の実行子の entry（Node で動く単一 file）。`packages/server/scripts/build-jai-session.mjs` が、agent-bridge の `build:jai-session` と同じ入口（`packages/agent-bridge/scripts/jai/build-jai-session.mjs`）へ出力先を渡して作る。`build` / `dev` / `prepack` の先頭で流れる。git 管理外（`.gitignore`）。**build に bun が要る**（test は従来どおり node だけ）。
- `bin/jai-entry.mjs`: `bin/bantou.mjs`（常駐本体の枝）が呼ぶ。自分の `binDir` から `bin/jai-session.mjs` の絶対 path を決め、内部用の env `BANTOU_JAI_SESSION_ENTRY` に入れる。外から渡された値は使わない（在れば上書き、entry が無ければ消す）。
- **SDK 本体・addon・鍵は入らない。** 実行子は実行の時に host の置き場から SDK を読む。置き場に無ければ JAI だけが理由つき（`sdk_missing`）で断られる。

### 公開する側: 版・検査・手順（server 単独）

版は `packages/server/package.json` と `bun.lock` の `packages/server` の 2 か所（0.15.1 → 0.15.2）。npm の `latest` は 0.15.1（2026-12-24 に `npm view bantou` で確認）。

```bash
cd packages/server
npm run build && npm run check:no-jai-sdk            # bin・.output・protocol に SDK が無い事
npm pack --pack-destination <dir>                    # prepack が実行子と nuxt を build し直す
tar -tzf <dir>/bantou-0.15.2.tgz | grep -c '^package/bin/jai-session.mjs$'   # 1
node ../agent-bridge/scripts/jai/check-no-jai-sdk.mjs <dir>/bantou-0.15.2.tgz
mkdir <dir>/x && tar -xzf <dir>/bantou-0.15.2.tgz -C <dir>/x
node ../../.github/smoke/check-artifact.mjs <dir>/x/package   # 秘密と SDK。tgz を渡すと中を開かない（1 file と数える）ので、開いた dir を渡す
node <dir>/x/package/bin/bantou.mjs --version        # 0.15.2
npm publish <dir>/bantou-0.15.2.tgz                  # 検査した tgz をそのまま出す。dir から publish しない（docs/ops/release.md の 8 節と同じ理由）
```

- `packages/desktop/scripts/release.sh` は、develop の server の版が npm に無ければ desktop の release の中で同じ検査と publish を行う（`docs/ops/release.md`）。**版を上げた commit が develop に入ると、次の desktop の release が server も公開する。** server だけ先に出す時は上の手順を手で流す。
- `npm publish` は取り消せない。`latest` で出すと、`latest` を追う全ての server が `update.checkIntervalMs`（既定 10 分）以内に自己更新で上がる（4 節「版の更新」）。
- 初回の対象 host だけへ先に届ける案（**未検証**。`server/utils/bantou/update.ts` を読んだ限り、自己更新は `latest` の版が今の版より新しい時だけ動く）: `npm publish <tgz> --tag next` で出して `latest` を 0.15.1 のままにし、初回の対象 host の unit だけ `--version 0.15.2` で置き直す。全体へ広げる時に `npm dist-tag add bantou@0.15.2 latest`。どちらで出すかは公開の担当が決める。

### host 側: SDK 0.10.2 を置く

SDK の版と SHA-256 の固定は `packages/agent-bridge/scripts/jai/sdk.lock.json`（`@jai-tools/agent-sdk` 0.10.2）。置き場は `${XDG_DATA_HOME:-~/.local/share}/bantou/jai-sdk/0.10.2/`。手順の正本は `docs/ops/jai-setup.md` の 3 節。server で違うのは次の点。

- **server を動かす利用者（service の `User`。unit の `HOME` = server root）で置く。** unit は `XDG_DATA_HOME` を入れないので、既定では `<server root>/.local/share/bantou/jai-sdk/0.10.2/` を読む。別の利用者の HOME に置いても読まれない。
- repo の無い host は `sdk.mjs` と `sdk.lock.json` の 2 file を同じ dir に置いて流す: `sudo -n -H -u <利用者> node <dir>/sdk.mjs --tgz <SDK の tgz>`（gh で取るなら取得元の設定が要る。`jai-setup.md` の 3 節）。確かめは `... node <dir>/sdk.mjs check`。
- `JAI_SDK_HOME` で置き場を替えた時は、unit の env にも同じ値を入れる（入れないと既定の置き場を見る）。
- 置くのは server の更新の前でも後でもよい。起こし直しは要らない。

### host 側: 認証（Project の鍵）

SDK 0.2.0 は Project の鍵だけを読む（`jai-setup.md` の 2 節の注記）。server を動かす利用者の `${XDG_CONFIG_HOME:-~/.config}/jai-tui/project.json`（`{"apiKey": "..."}`、file は 600、dir は 700）に置く。鍵は管理者から受け取り、repo・Issue・log に書かない。配る手順（tokenbox）はまだ無い。

### host 側: server の更新（通常の npx / service）

- service が `latest` を追う host（install-service.sh の既定）: `latest` に公開されれば自己更新で上がる。手の操作は要らない。急ぐ時は 4 節の表の再起動。
- `--version` で固定した host: `sudo ./install-service.sh --version 0.15.2`（他の引数は設置の時と同じ）で unit を置き直す。config・認証は上書きされない。
- 手で起こす host: `npx -y --prefer-online bantou@0.15.2 --config <config.json>`。
- 上がった事: `server.log` の起動の行の版、または center の server-info の `version`。

### JAI を有効にする

`<server root>/config.json` の `agents.allowed` に `jai` を足して再起動する（4.5 節。既定は `["claude"]` だけ）。

```json
{ "agents": { "allowed": ["claude", "jai"] } }
```

SDK か鍵が無い host では、許可しても server-info の `agents` に `jai` は載らず、`jai` を指定した launch は `unknown-plugin` で断られる（ほかの agent には替えない）。SDK と鍵が在っても、一覧に無い model は `unknown-model` で断られる。どちらも pack した実物と偽の SDK で確かめた（実 SDK では未確認）。

### 切戻し

軽い順。

1. **JAI だけ止める**: `agents.allowed` から `jai` を外して再起動。版はそのまま。ほかの agent に影響しない。
2. **SDK・鍵を戻す**: `sdk.mjs` は `--prune` を付けない限り前の版を残す。鍵の file を退ければ JAI だけが理由つきで使えなくなる。
3. **版を戻す**（**未検証**。update.ts を読んだ限り）: `npm unpublish` はしない。`npm dist-tag add bantou@0.15.1 latest` で `latest` を戻し、host を再起動（固定の host は `install-service.sh --version 0.15.1`）。`latest` を戻さずに固定だけ下げると、次の確認でまた上がる。新しい版が起動できない時は supervisor が前の版へ自動で戻す（4 節）。直した版を上の番号で出す方が確実。

### 確かめた事・確かめていない事（2026-12-24、作業 host、node 24.16.0・bun 1.3.13）

- 確かめた: `npm pack` の tgz に `bin/jai-session.mjs` が入る／開いた package の `applyJaiSessionEntry` が絶対 path を返し、外から渡した値を上書きする／SDK の無い HOME で実行子が `sdk_missing` を返して exit 1／`check-no-jai-sdk`（tgz）と `check-artifact`（開いた dir）が通る。結果の数字は `docs/handoff.md` の追記 38。
- 合流後（e8d4055b）に確かめた: 常駐本体が `BANTOU_JAI_SESSION_ENTRY` を読んで JAI の worker を起こす経路（pack した実物と偽の SDK・偽の鍵。同梱の entry で起き、失敗の report で終わり、server は残る。外から渡した entry は使われず、鍵と SDK の path は log に出ない）／server の test 全体と CI。数字は `docs/handoff.md` の追記 40。
- 合流後も確かめていない: 実 SDK・実鍵での JAI の実応答、npm への公開、実 host での更新と切戻し。
- 初回の対象 host で確かめた前提（2026-12-24、読み取りだけ）: service は専用の利用者で動き、server root はその利用者だけが読める（750）。接続に使う利用者が password なしで出来るのは service の start/stop/restart/status・daemon-reload・journal の読み取りまでで、service の利用者にはなれなかった。JAI の有効化（SDK の配置と Project の鍵の有無の確認、`config.json` の `agents.allowed` の変更）は service の利用者か root で行う。その権限が無い接続では進められない。unit は `bantou@latest` を追うので、`latest` へ公開すると `latest` を追う host は対象 1 host に限らず上がる。1 host だけで試すなら `next` で出し、その host の unit だけを版指定に替える（unit の書換えにも root が要る）。この回は公開・配備・実応答とも未実施。
- 公開の試し（2026-12-24）: 既存の release 経路の host で `npm publish <tgz> --tag next` の dry-run は通った。実行は `+ bantou@0.15.2`・`PUT 202` を返したが、その後の registry の読み戻しに 0.15.2 は現れず、**公開の成立は未確認**。対象 host の版固定は行っていない（`docs/handoff.md` の追記 43）。実 SDK 0.2.0 での JAI の実応答は、pack の実物の隔離起動で成立した（対象 host ではない）。
- 初回の対象 host での配備と実応答（2026-12-24。**上の 2 行の「未確認」「未実施」を置き換える最新の状態**。数字と手順は `docs/handoff.md` の追記 44）:
  - 公開: registry を 1 回読み直し、`dist-tags` は `latest=0.15.1`・`next=0.15.2`、0.15.2 の shasum は公開した tgz と同じ、tarball は 200 だった。再公開はしていない。
  - 版固定: 対象 host の unit を `/var/backups/bantou-server.service.pre-0.15.2` に退避し、`ExecStart` を `bantou@0.15.2` にした。`server.ready` の版は 0.15.2。
  - SDK: 既存の release 経路の host の `gh` の認証で正規の tgz を取り、SHA-256 が `sdk.lock.json` と合う事を両側で見てから、service の利用者で `sdk.mjs --tgz` を流した。置き場は `<server root>/.local/share/bantou/jai-sdk/0.2.0/`（700、完了の印あり）。
  - 認証: Project `jai` の鍵 1 項目だけを `<server root>/.config/jai-tui/project.json`（600、dir 700、key は `apiKey` だけ）に置いた。値は ssh の pipe だけを通し、引数・log・Issue に出していない。個人の認証と旧設定の全体は写していない。
  - 有効化: `config.json` を `config.json.pre-jai` に退避し、`agents.allowed` を `["claude","jai"]` にして再起動した。**再起動の直後は broker への登録の前で、server-info が「peer が見つからない」で返らない事がある**（1 回目は返らず、約 1 分半後の問い合わせでは返った）。返った server-info は version 0.15.2、agents は `claude` と `jai`（既定 model `gpt-6.1-sol`、model 23 件）。
  - 実応答: service 本体へ `jai`・`gpt-6.1-sol` の launch を 1 回送り、report は `status=success`（約 7.6 秒）。その間の server log に鍵と SDK の path は無く、実行子の残りは 0、service の再起動は 0 回。受入で出来た cap dir は消した。
  - 確かめていない: desktop の画面からの JAI 指定・停止・再開、実 SDK での `unknown-model`・`unknown-plugin` の断り、切戻しの実演（退避の書き戻し）、`latest` への移行と自己更新での波及。
- 指定の 6 台への展開（2026-12-24。**上の「他の host の切替はしていない」を置き換える最新の状態**。host ごとの結果は `docs/handoff.md` の追記 45）:
  - 追加の 5 台（どれも user unit で `bantou@latest` を追っていた host。うち 2 台は service の利用者が接続の利用者と別）を 0.15.1 から 0.15.2 に切り替え、SDK 0.2.0 と Project の鍵を service の利用者の HOME に置き、`agents.allowed` に `jai` を足した。初回の 1 台は再配備せず、0.15.2・`claude` と `jai` の許可・active を読み取りで照合した。
  - 5 台とも、動いている service 本体が server-info に version 0.15.2 と `jai`（既定 model `gpt-6.1-sol`、model 23 件）を返し、`jai`・`gpt-6.1-sol` の launch 1 回の report は `status=success`（7.6 秒前後）だった。返信と server の log に鍵は無い。
  - **unit を再起動せずに版を替えた手順（実機で通った形）**: 1) 版が 0.15.1、常駐本体と supervisor が生きている、SDK の印と鍵が在る、`update.json` が無い、`running*.json` が空、を見る。2) `config.json` を `config.json.pre-jai` に退避して `agents.allowed` に `jai` を足す。3) workspace に `update.json`（`state` は `restart`、`to` は `0.15.2`、`spec` は `bantou@0.15.2`）を置く。4) `server.ready` の pid（常駐本体）だけへ TERM を送る。supervisor が 0.15.2 を起こして引き継ぎ、2〜4 秒で `server.ready` と `server.lock` の版が 0.15.2 になった。unit の MainPID と起動時刻は変わらず、切替の前から居た claude の process（多い host で 7）は全部残った。5) 成立を見てから unit file を `<unit>.pre-0.15.2` に退避し、`bantou@latest` を `bantou@0.15.2` に替えて `daemon-reload`。
  - `latest` は 0.15.1 のまま。自己更新は `latest` が動いている版より新しい時だけ入れ替えるので、0.15.2 から下がらない（`update.ts` の読みによる）。
  - 確かめていない: 5 台で版を固定した unit からの起動（unit の restart・host の再起動）、desktop の画面からの JAI 指定・停止・再開、実 SDK での断り、切戻しの実演、`latest` への移行。
- 確かめていない（#131 の時点の記録。上の 4 項が新しい）: npm への公開、初回の対象 host を含む実 host での更新・SDK の配置・JAI の起動、`--tag next` による段階の配布と `dist-tag` による切戻し、常駐本体が `BANTOU_JAI_SESSION_ENTRY` を読んで worker を起こす経路（別 branch）、server の test 全体と CI。
