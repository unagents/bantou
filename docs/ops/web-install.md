# bantou web backend 設置手順書

- 対象: npm の package `bantou-web`（`packages/web`。web backend。Nitro の node server）。npm で入れて `bantou-web --config <path>` で起こす。
- 手作業は**設置時の 1 回だけ**。以後の起動・再起動・host 再起動後の復帰は systemd に任せる。
- この文書には host 名・IP・port の実値・user 名・token・Cloudflare の識別子を書かない。`<...>` は設置者が自分の環境の値に置き換える。実測した値は、この文書でなく設置者の記録に残す。
- web backend は center（`bantou-center`）の**クライアント**で、center は起動しない（v1 は `enabled: true` を拒否する）。center は別に用意してあるものとし、その設置はこの文書の範囲外。

## 0. 前提（一般の言葉）

| もの | 前提 |
|---|---|
| OS | systemd が動く Linux |
| node | 22 以上（system 全体に入れた node と npm。package の `engines`）。実行に要るのは node だけ（package の `.output` は自己完結） |
| 実行 user | web backend 専用の OS user、または作業用に用意された専用の実行 user。**人が login に使う user では動かさない**。以下 `<run-user>` |
| 常駐 | systemd の **user unit** + **linger**（4 章）。管理者の password を打つ手順は含めない（前提の用意は 0.1） |
| reverse proxy | nginx 相当（TLS 終端は前段）。要件は 6 章 |
| 認証の前段 | Cloudflare Access 相当（JWT を `Cf-Access-Jwt-Assertion` header で渡す）と、そこへ中継する経路（tunnel・中継 host） |
| center | web backend から HTTP で届く center と、その Bearer token（12 文字以上）。置き場は問わない |
| 外向き通信 | backend の host から `<team>.cloudflareaccess.com`（JWT の署名鍵の取得）と、center の url へ |

### 0.1 設置前に管理者が済ませておく事（設置後の運用では不要）

次は 1 回だけの前提で、設置の手順（2〜5 章）は管理者の password を使わずに進む。

1. `<run-user>` が存在し、HOME が `750` 以下（他の user が読めない）。
2. `<run-user>` の linger が有効（`loginctl show-user <run-user> -p Linger` が `Linger=yes`）。**host を再起動しても、login なしで unit が戻る**ための前提。
3. 実行 user と unit の持ち主が違う形（4.2）を使う場合のみ: 2 つの script（`web-run.sh` / `web-stop.sh`）と、`<install-dir>`・`<install-dir>/bin` とその親 dir が `<unit-owner>` に書けない事、および引数なしに限った `sudo -n` の許可（4.2 の sudoers 例）。
4. 設置先 dir と config の置き場（2 章）を `<run-user>` が書ける。

## 1. 構成と route（実物）

| route | 内容 |
|---|---|
| `GET /api/me` | JWT を検証して利用者の email を返す |
| `GET /api/health` | center への到達可否と、つながらない訳の種類（token・center の host・address・error の原文は出さない） |
| `GET /api/events` | SSE（center の events を全ブラウザへ配る） |
| `POST /api/rpc/:cmd` | 許可リストの command のみ。設定を書く command は既定で拒否（2.3） |
| `GET /api/sessions/:name/output` | SSE（端末の出力。`Last-Event-ID` / `?after=`） |
| `POST /api/sessions/:name/input` / `resize` | 入力・大きさ（JSON、1 MiB まで） |
| `POST /api/sessions/:name/attachments` | 画像 1 枚（png/jpeg/gif/webp、20 MB まで） |

- 守りは**全 route に掛かる**（server middleware）。順序は ①共有鍵 `X-Bantou-Proxy-Key`（無い・違うは 403）→ ②`Cf-Access-Jwt-Assertion` の署名・`iss`・`aud`・`exp`（401）と email の許可一覧（403）→ ③変更系は `Origin` が `Host` と一致（403）。したがって `/api/health` も proxy key と JWT 無しでは見えない。
- **現状の develop は画面（SPA）を持たない**（`pages: false`）。配信するのは `/api/*` だけ。画面が入った後に 6 章の `location /` を足す。

## 2. config の file・権限

web backend の設定は **config の file（JSON）1 つ**に置き、`bantou-web --config <path>` で渡す。bin は path を絶対 path にして env `BANTOU_WEB_CONFIG` に入れ、build 済みの Nitro（`.output/server/index.mjs`）を起こす。file の中身（token・鍵）は env にも command line にも載らない。
config の file を渡した時は、つなぐ先・待ち受け・守りの値を **この file だけ**から決める（旧来の env `CF_TEAM`・`CENTER_URL`・`HOST`・`PORT`・`NITRO_HOST`・`NITRO_PORT` などと、`WEB_SETTINGS_FILE` の設定 file は読まない）。bin は server を起こす前に file の中身を検査し、誤りなら項目ごとの文を出して**起動せずに 0 でない code で終わる**（2.1 の末尾）。
bin を通さず `.output/server/index.mjs` を直に起こした時だけ、env `BANTOU_WEB_CONFIG` が無い・空なら旧来の env（`CENTER_URL`・`CF_TEAM` など）を読む。この時 `BANTOU_WEB_CONFIG` が空白だけ・file の誤りは、config の誤りとして全 request を 500 で拒否する。設置では bin を通して起こす。

### 2.1 config の file の項目

| 項目 | 必須 | 意味 |
|---|---|---|
| `center.url` | 必須 | center の URL（`http(s)://`。userinfo（`user:pass@`）を入れない）。`/mcp` に正規化される |
| `center.token` | 必須 | center の Bearer token。**12 文字以上**（center の決まりに合わせ、読み込みでも検査する。短いと config の誤り）。承認の確定・取り消しを web から使うには、**承認の操作が呼べる種類の鍵**（center の schema で `desktop` の種類）が要る（`mcp` の種類の鍵では承認の操作が FORBIDDEN）。この種類の鍵は center の側では center の更新も呼べるが、web の守り（GraphQL の中継の許可一覧）が更新を 403 で断るので、web からは呼べない |
| `listen.host` | 任意 | 待受の address。省くと `127.0.0.1`（外へ開かない）。env の `HOST`・`NITRO_HOST` は混ざらない |
| `listen.port` | 必須 | 待受 port `<web-port>`（1〜65535 の整数）。無いと config の誤り（起動しない）。env の `PORT`・`NITRO_PORT` は混ざらない。空き port を `ss -tlnp` で確かめて選ぶ。nginx の `proxy_pass` と一致させる |
| `guard.team` | 必須 | Access の team 名（英数字と `-`）。`iss`（`https://<team>.cloudflareaccess.com`）と鍵の取得先を決める |
| `guard.aud` | 必須 | Access application の AUD tag |
| `guard.allowedEmails` | 必須 | 許可する email の配列（小文字化して照合）。Access の許可一覧と二重にして、ここでも独立に絞る |
| `guard.proxyKey` | 必須 | nginx だけが付ける共有鍵。十分長い乱数（例 `openssl rand -hex 32` の出力） |
| `guard.certsUrl` | **本番では書かない** | 署名鍵の取得先を差し替える test 用。本番では既定（team から決まる URL）を使う |

例（値は全て placeholder。自分の環境の値に置き換える）:

```json
{
  "center": { "url": "https://center.example.invalid/mcp", "token": "<center-token>" },
  "listen": { "host": "127.0.0.1", "port": <web-port> },
  "guard": {
    "team": "<team>",
    "aud": "<aud-tag>",
    "allowedEmails": ["<user>@example.invalid"],
    "proxyKey": "<proxy-key>"
  }
}
```

- 知らない項目・型の誤り・`center`・`listen`・`listen.port` の欠け・12 文字未満の `center.token`・URL の誤りは、`bantou-web --config` が項目ごとに「どの項目がどう誤りか」の文を出し（値は出さない）、**起動せずに 0 でない code で終わる**（待ち受けない）。
- 全 request を 500 で拒否するのは、`guard` の必須項目（`team`・`aud`・`allowedEmails`・`proxyKey`）が欠けた時（`guard_misconfigured`）と、bin を通さず `.output` を直に起こして config・env が誤っている時。検証を緩めて続行はしない。検証を切るモードは無い。
- file は起動時に 1 度だけ読む。値を変えたら process を再起動する。
- `--config` が無い・file が無い・読めない時は、bin が訳を 1 行出して 0 でない code で終わる（token の値は出さない）。

### 2.2 置き場と権限

| もの | 場所 | 権限 |
|---|---|---|
| config の file | `<config-dir>/web.json` | `600`、持ち主 `<run-user>`。dir は `700`。持ち主の他から読める時は起動時に警告が出る |
| 共有鍵（nginx 側） | `<nginx-conf-dir>/bantou-proxy-key.conf`（`proxy_set_header X-Bantou-Proxy-Key "<鍵>";` の 1 行） | nginx の master process だけが読める（例 `640`、group は nginx の読む group）。config の `guard.proxyKey` と同じ値 |
| package | `<install-dir>`（`npm install --prefix` の先） | `<run-user>` が読める。他の user が書けない |

- 鍵・token・JWT を、コマンドライン引数・unit file の `Environment=`・ログ・shell の履歴に出さない。config の file だけに置く。
- `--config` には **絶対 path** を渡す（unit の cwd の違いで別の file を読むのを避ける）。
- `<run-user>` の HOME が `750` 以下である事を設置者が確かめる（8 章 0）。

## 3. 入れ方と起動 command

npm の package `bantou-web` で入れる（`.output` は workspace の部品を取り込み済みで自己完結。実行に要るのは node 22 以上だけ）。

```bash
# <run-user> として（管理者の password は使わない）
npm install --prefix <install-dir> bantou-web@<version>
<install-dir>/node_modules/.bin/bantou-web --version
```

- 起動 command: `<install-dir>/node_modules/.bin/bantou-web --config <config-dir>/web.json`
- 引数: `--config <path>`（必須）・`--version`・`--help`。
- 手で動かして確かめる時も同じ command（値は config の file から読むので、command line に値を書かない）。止めるのは Ctrl-C か、その pid への `kill -TERM`。
- repo から build して使う場合（開発用）: `bun install` の後 `cd packages/web && bun run build && node bin/bantou-web.mjs --config <path>`。

## 4. 常駐（systemd user unit + linger）

web backend は `<run-user>` で動かし、systemd の **user unit** として常駐させる。linger が有効なので、host の再起動後も login 無しで戻る。unit の置き場は **unit の持ち主の** `~/.config/systemd/user/bantou-web.service`。

### 4.1 持ち主 = 実行 user の場合（基本形）

`<run-user>` 自身の user manager に unit を置く。

```ini
# <run-user> の ~/.config/systemd/user/bantou-web.service
[Unit]
Description=bantou web backend
# user unit では After=network-online.target は効かない（system の target を待てない）ので書かない。
# 起動時に center へ届かなくても backend は起動し、/api/health が到達不可を返す

[Service]
Type=simple
WorkingDirectory=<install-dir>
ExecStart=<install-dir>/node_modules/.bin/bantou-web --config <config-dir>/web.json
Restart=on-failure
RestartSec=5
TimeoutStopSec=15

[Install]
WantedBy=default.target
```

```bash
# <run-user> として（管理者の password は使わない）
systemctl --user daemon-reload
systemctl --user enable --now bantou-web
systemctl --user status bantou-web
journalctl --user -u bantou-web -e
```

- `Restart=on-failure`（`always` にしない）。bin の先頭は `#!/usr/bin/env node` なので、unit の `PATH` で node 22 以上が見つかる事を確かめる（見つからない時は `ExecStart=/usr/bin/node <install-dir>/node_modules/bantou-web/bin/bantou-web.mjs --config ...` と node を明示する）。
- 他の unit（center を同じ host に置く場合など）との順序は `After=` / `Wants=` だけにして `Requires=` にしない（center が落ちても web は起動し、`/api/health` が到達不可を返す）。

### 4.2 持ち主 ≠ 実行 user の場合（実行 user として動かし、実行 user として止める）

unit は持ち主（`<unit-owner>`）の user manager に置くが、**process は `<run-user>` として動かす**。`<unit-owner>` の systemd は、別 user の process を直接は止められないので、**停止処理を unit に持たせる**。

準備（0.1 で管理者が 1 回だけ。以後 password は要らない）:

1. `<install-dir>/bin/web-run.sh` と `web-stop.sh` を置く。**持ち主は `<run-user>` か root で、`<unit-owner>` が書き換えられない**事（書き換えられると `<run-user>` の権限を取れる）。script だけでなく、**`<install-dir>` と `<install-dir>/bin` の親 dir も `<unit-owner>` が書けない**ようにする（dir に書けると rename で script を差し替えられる）。`<install-dir>` は symlink を含まない実 path で書く。
2. sudoers に、`<unit-owner>` が `<run-user>` として**この 2 つの script だけ**を password 無しで実行する許可を書く。

```sudoers
# 末尾の "" は「引数なし」に限る指定
<unit-owner> ALL=(<run-user>) NOPASSWD: <install-dir>/bin/web-run.sh "", <install-dir>/bin/web-stop.sh ""
```

```sh
#!/bin/sh
# <install-dir>/bin/web-run.sh（<run-user> として実行される）
set -eu
umask 077
pid_file="<run-dir>/web.pid"
web_dir="<install-dir>"

# 旧 process が生きていたら起動しない（orphan を作らない）。判定は stop script と同じ
if [ -f "$pid_file" ]; then
  old="$(cat "$pid_file")"
  if [ -r "/proc/$old/cmdline" ] \
     && [ "$(readlink "/proc/$old/cwd")" = "$web_dir" ] \
     && tr '\0' ' ' < "/proc/$old/cmdline" | grep -q 'bantou-web'; then
    echo "bantou-web: 旧 process (pid $old) が動いている。web-stop.sh で止めてから起動する" >&2
    exit 1
  fi
fi

cd "$web_dir"
echo $$ > "$pid_file"
exec /usr/bin/node "$web_dir/node_modules/bantou-web/bin/bantou-web.mjs" --config "<config-dir>/web.json"
```

（値は config の file から bin が読む。`exec` するので pid file の pid がそのまま node の pid になる。pid file が残っていても、その pid が上の 3 条件に合わない（stale）なら上書きして起動する。）

```sh
#!/bin/sh
# <install-dir>/bin/web-stop.sh（<run-user> として実行される）。残っていなければ何もせず成功
pid_file="<run-dir>/web.pid"
web_dir="<install-dir>"
[ -f "$pid_file" ] || exit 0
pid="$(cat "$pid_file")"
# pid が今も web backend のものか（pid の使い回しで別の process を殺さない）。
# cmdline に加えて cwd が <install-dir> である事も条件にする
if [ -r "/proc/$pid/cmdline" ] \
   && [ "$(readlink "/proc/$pid/cwd")" = "$web_dir" ] \
   && tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q 'bantou-web'; then
  kill -TERM "$pid" 2>/dev/null || true
  i=0
  while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i+1)); done
  kill -0 "$pid" 2>/dev/null && kill -KILL "$pid" 2>/dev/null || true
fi
rm -f "$pid_file"
```

```ini
# <unit-owner> の ~/.config/systemd/user/bantou-web.service
[Unit]
Description=bantou web backend (runs as <run-user>)
# user unit では After=network-online.target は効かないので書かない

[Service]
Type=simple
ExecStart=/usr/bin/sudo -n -H -u <run-user> <install-dir>/bin/web-run.sh
# 停止: unit の持ち主は <run-user> の process を直接止められないので、実行 user として止める
ExecStop=/usr/bin/sudo -n -H -u <run-user> <install-dir>/bin/web-stop.sh
# 異常終了・sudo だけ死んだ時にも process を残さない（残っていれば止め、無ければ何もしない）
ExecStopPost=/usr/bin/sudo -n -H -u <run-user> <install-dir>/bin/web-stop.sh
Restart=on-failure
RestartSec=5
TimeoutStopSec=20
KillMode=control-group

[Install]
WantedBy=default.target
```

- `<run-dir>` は `<run-user>` だけが書ける dir（pid file 用）。`/tmp` を使わない。設置時に先に作る: `install -d -m 700 -o <run-user> <run-dir>`（`-o` で持ち主を変えるので **root か sudo で実行する**。`<run-user>` 自身では `-o` が通らないため、その場合は `mkdir -m 700` を使う）。GNU `install -d` は `-m` / `-o` を末端の dir にだけ適用し、途中の親 dir は既定の権限（root 持ちの `755` 程度）で作る。親 dir は root 所有で `755` 以下（`<run-user>` 以外が書けない）なら足りる。
- config の file は `<run-user>` 専用で `<unit-owner>` は読めない。読むのは `<run-user>` として動く bin。
- `<unit-owner>` の linger が有効である事（0.1 の 2）。`<unit-owner>` として `systemctl --user enable --now bantou-web`。
- **sudo の経路が使えない時は、この形を取らず 4.1 にする**（unit の持ち主を `<run-user>` にする）。

### 4.3 常駐の確認

- 起動後、`ss -tlnp` で `<web-port>` が `127.0.0.1` だけで LISTEN している（`0.0.0.0` や外向き address でない）。
- 停止（`systemctl --user stop bantou-web`）の後、`pgrep -u <run-user> -f 'bantou-web'` が空で、`<web-port>` が解放されている。
- 再起動（`restart`）の後、同じ確認で 1 process だけが居る（二重起動なし）。

## 5. 更新の手順

web backend だけを止める。center と session には影響しない（center は別の process）。ブラウザ側は SSE が切れて自動で再接続し、`after` で続きから受ける。

```bash
# <run-user> として
npm install --prefix <install-dir> bantou-web@<new-version>
<install-dir>/node_modules/.bin/bantou-web --version
systemctl --user restart bantou-web      # 4.2 の形でも同じ command（unit の持ち主として）
```

- **install が失敗した時は restart しない**（`--version` が新しい版を返す事を確かめてから restart）。
- 戻す時は前の版を `npm install --prefix <install-dir> bantou-web@<old-version>` で入れ直し、restart する。
- 更新後は 8 章の確認のうち、1・4・11・14 を最低限やり直す。config の項目が増えた版では、起動前にこの文書の 2.1 を見直す。
- config（鍵・許可 email など）だけ変えた時は、入れ直さずに restart する。

## 6. nginx の server block（例）

前提: 前段の中継は、この host の `:80` に平文 HTTP で来る（TLS は前段で終端）。`server_name` と `Host` は前段の route に合わせる。要件ごとの意味を併記する。

```nginx
# WebSocket の Upgrade 用（v1 は使わない。将来 WebSocket 化する時に nginx を触らずに済む）
map $http_upgrade $connection_upgrade { default upgrade; '' ''; }

server {
    listen 80;
    server_name <web-hostname>;                  # 前段の route の Host と一致させる

    # 送信元の制限: 前段の中継 host からだけ受ける
    allow <relay-source-ip>;
    deny  all;

    client_max_body_size 21m;                    # 添付 20 MB（既定は 1 MB で 413 になる）

    # 画面（/、/s/<name> など）と /api/* を全部 backend へ中継する（backend が画面も配る）
    location / {
        proxy_pass         http://127.0.0.1:<web-port>;
        proxy_http_version 1.1;
        proxy_set_header   Connection $connection_upgrade;
        proxy_set_header   Upgrade    $http_upgrade;
        proxy_set_header   Host       $host;           # backend の Origin 検査が使う
        proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;

        proxy_buffering    off;                  # SSE を溜めない
        proxy_cache        off;
        gzip               off;
        proxy_read_timeout 3600s;                # SSE（center の keep-alive は 15 秒間隔）

        # 共有鍵 header を付ける（値は別 file。config の guard.proxyKey と同じ）
        include <nginx-conf-dir>/bantou-proxy-key.conf;

        # Cf-Access-Jwt-Assertion は上書き・削除しない（そのまま backend へ渡す）

        # MCP の認証用の page: 要求の行（form の id、query の code・state）を記録しない
        location /api/mcp-auth {
            access_log off;
            error_log  /dev/null crit;
            proxy_pass http://127.0.0.1:<web-port>;
        }
    }
}
```

要件の確認表:

| 要件 | 設定 | 理由 |
|---|---|---|
| 送信元の制限 | `allow` / `deny all` | 同じ network の他の機器が `Host` を偽って直接来るのを防ぐ（backend の共有鍵と JWT の検証は、これが破られた時の予備） |
| SSE を溜めない | `proxy_buffering off`、`proxy_http_version 1.1`、`Connection` 空（または map）、`gzip off`。backend も `X-Accel-Buffering: no` を返す | 出力と keep-alive が束にならない |
| read timeout | `proxy_read_timeout 3600s` | nginx の既定（60 秒）より長く。SSE が無音で切られない |
| body の上限 | `client_max_body_size 21m` | 添付の 20 MB を通す |
| 共有鍵 header | `X-Bantou-Proxy-Key`（別 file を include） | nginx を飛ばして backend の loopback port に直接来る process を 403 にする |
| JWT の header | 触らない | `Cf-Access-Jwt-Assertion` が backend の検証に届く |
| `Host` | `proxy_set_header Host $host` | 変更系の `Origin` 検査が `Host` と比べる |

- **access log の format に header の値（`$http_cf_access_jwt_assertion`・`$http_x_bantou_proxy_key` など `$http_*`）を入れない**。JWT と共有鍵がログに残る。
- **MCP の認証用の page（`/api/mcp-auth`、`docs/design/mcp-auth-relay.md`）の要求の行を記録しない**。path の form の id と、query の `code`・`state` がログに残る。上の例の中の `location /api/mcp-auth` がその設定で、header などは外側の `location /` から継ぐ（この中に `proxy_set_header` を書くと継がなくなる）。error log も要求の行を残すので切る。`setup-root.sh` が作る conf には入っている。前からの設置は流し直すまで入らない。前段の中継（reverse proxy・tunnel）の要求の記録も同じに扱う。
- 他の vhost と同居する時は、`default_server` に Host の合わない要求が行って、他の app に届かないか確認する。既存の site が `listen 80 default_server` を明示していないと、`:80` の既定は読み込みの順で最初の server block になる。この block を既存より前に読まれる file 名で置くと、IP 宛てや知らない Host の要求がこの block の `deny` で 403 になる（既存の答えが変わる）。既存より後ろに読まれる名前（例 `zz-bantou-web`）で置き、前後で IP 宛てと既存の server_name 宛ての status が変わらない事を確かめる。
- 確かめ: 中継元から `Host: <web-hostname>` で `/` を要求し、backend の答え（JWT 無しなら `401 jwt_missing`）が返る事（nginx の既定の頁や 404 でない事）。
- `nginx -t` が通ってから reload する。設置の前後で、既存の URL の応答が変わらない事を確かめる（8 章 5）。

## 7. 前段（認証・中継）で要る登録（種類だけ。値は書かない）

| 種類 | 内容 |
|---|---|
| hostname | web 用の hostname と、その DNS |
| 中継の route | hostname → この host の `:80`（平文 HTTP）。`Host` を保つ（`http_host_header` 相当）。path の振り分けは使わない |
| tunnel の ingress | 上の hostname の受け口（tunnel を使う構成の場合） |
| Access の application | web 用の application（または既存の共有）と、その **team 名**・**AUD tag** → config の `guard.team` / `guard.aud` |
| 利用者の許可 | Access の policy と、中継の許可一覧に許可する email → config の `guard.allowedEmails`。**Access を通れる人 = center の全操作ができる人**なので、管理者の一覧として扱う |
| 送信元 | 中継 host の送信元 address → nginx の `allow` |
| 外向き通信 | backend の host から `<team>.cloudflareaccess.com` と center の url |

## 8. 設置の時に確かめる項目（合格条件つき）

実測は設置者が行い、結果（合格・不合格・値の置き換え先）を設置者の記録に残す。**未確認のまま公開しない**。順序は 1→…。

| # | 確かめること | 合格条件 |
|---|---|---|
| 0 | 前提と権限（0・2 章）: `<run-user>` が人の login 用 user でない。HOME が `750` 以下。config の file が `600`。linger 有効 | `loginctl show-user <run-user> -p Linger` が `Linger=yes`。他の user が config の file と HOME 配下を読めない |
| 1 | team 名と AUD tag（Access の application） | config の `guard.team`・`guard.aud` の値で、本物の JWT の `aud` / `iss` が一致する（本物の JWT で `GET /api/me` が 200 と email を返す） |
| 2 | `Cf-Access-Jwt-Assertion` が backend まで届くか（前段 → 中継 → nginx → backend） | backend が受けた request に header がある（8-1 が通れば届いている）。**届かない場合は、nginx の送信元制限と共有鍵だけの運用に切り替えるか、中継を飛ばす構成にするかを、設置者が実測で決める**（backend は JWT 無しを 401 で拒否するので、そのままでは動かない） |
| 3 | 許可外の email の扱い | **許可内の email は 200（`/api/me` が email を返す）、許可外の email は 403 か前段で止まる**の両方を確かめる。許可外は backend（nginx の access log）まで届かないか、届いても 403（`email_not_allowed`）で止まる |
| 4 | 送信元の制限が効くか（中継 host の address と、nginx が見る送信元） | 同じ network の別端末から `:80` を `Host` 付きで直接打つと 403。前段経由は通る（NAT・`X-Forwarded-For` の有無も確認） |
| 5 | nginx の構成（`default_server`、他の vhost への影響、`nginx -t`） | 既存の URL が設置前後で同じ応答 |
| 6 | SSE が溜まらず届くか（前段 → 中継 → nginx → backend） | `GET /api/sessions/<name>/output` と `/api/events` を開き、端末の出力と keep-alive（`: ka`、15 秒間隔）が **1 秒以内**に手元に届く（束にならない） |
| 7 | 長時間 idle の挙動 | 5 分・30 分無操作で SSE が切れても、自動で再接続し、`after` で続きが来て出力が欠けない |
| 8 | 添付 20 MB が通るか（前段のプラン別の body 上限、中継、nginx） | 20 MB 以下の画像が保存され、path が pty に打たれる。超えた時は 413 が読める文言で出る |
| 9 | Access の session 期間と、切れた後の SSE・fetch の挙動 | 切れたら画面が再読込で Access の login に戻り、login 後に端末が再開する（画面が入った版で確認） |
| 10 | backend の host から `<team>.cloudflareaccess.com` への外向き通信 | 本物の JWT で検証が通る（401 `jwt_unknown_kid` が出ない） |
| 11 | 同じ host の別 user の process から backend の loopback port を直接叩く（nginx を飛ばす） | `X-Bantou-Proxy-Key` が無い要求は 403（`proxy_key`）。鍵の値が `ps`・ログ・`<run-user>` 以外が読める file に出ていない |
| 12 | web 用 hostname の DNS・ingress・route | ブラウザで開くと Access の login が出て、許可した利用者だけ通る |
| 13 | 空き port・arch・toolchain | `ss -tlnp` で `<web-port>` が衝突しない。`node -v` が 22 以上 |
| 14 | 待受 address と常駐（4.3） | `<web-port>` が `127.0.0.1` だけで LISTEN。stop 後に process・port が残らない。host を再起動した後、login なしで戻る |
| 15 | config の `center`（url と token）を与えて起動する | `/api/health` が到達可を返し、center につながる。**ブラウザの DevTools（ネットワーク・storage）、`/api/health`、backend のログ（`journalctl`）のどこにも token が出ない。nginx の access / error log にも、JWT（`Cf-Access-Jwt-Assertion`）と共有鍵（`X-Bantou-Proxy-Key`）の値が出ていない**（`log_format` に `$http_*` を入れていない） |
| 16 | config の file に誤りがある（`center` の欠け・知らない項目）状態で起動する | `bantou-web` が誤りの項目ごとの文を出して 0 でない code で終わり、`<web-port>` で待ち受けない（文に値は出ない）。`guard` の必須項目だけを欠いた時は起動し、全 request が 500（`guard_misconfigured`）。直して restart すると通る |
| 17 | 設定を書く経路が閉じているか | `POST /api/rpc/center_set_settings` が拒否される（接続先は config の file でだけ変えられる） |
| 18 | 更新の手順（5 章）を 1 回通す | restart 後に再接続して端末が続く。center の session は止まらない |
| 19 | スマホ実機での入力・画像選択・端末の高さ（画面が入った版） | 入力が崩れず、端末が潰れず、画像が添付できる |

補足: center が返した誤りは、401・403・5xx（と 3xx）なら決まった文（「center が認証を断った（token を確かめる）」・「center が接続を断った（center の側の Host・Origin の許可を確かめる）」・「center が誤りを返した（<status>）」）になり、center の本文は画面に出ない（log にだけ頭が出る）。center の形の本文が画面に通るのは、その他の 4xx（400〜499 のうち 401・403 以外）だけ。

補足: 8-1・8-3・8-6〜8-9 は本物の JWT が要るので、ブラウザ（前段経由）で確かめる。設置した host の中から proxy key と JWT 無しで叩くと、backend は 403（`proxy_key`）か 401（`jwt_missing`）を返す。これは「守りが効いている」ことの確認であって、疎通の確認ではない。

## 9. トラブル時の見方

| 症状 | 見る所 |
|---|---|
| 起動しない（すぐ終わる） | config の file の誤り。`journalctl --user -u bantou-web -e` の `bantou-web:` の行（項目ごとの文） |
| 全 request が 500 | `guard` の必須項目（`team` `aud` `allowedEmails` `proxyKey`）の欠け、または bin を通さず `.output` を直に起こした時の config・env の誤り。`journalctl --user -u bantou-web -e` の `[config]` の行 |
| 403 `proxy_key` | nginx の include が効いていない、または `guard.proxyKey` と値が違う |
| 401 `jwt_missing` | `Cf-Access-Jwt-Assertion` が届いていない（8-2）。経路のどこかが落としている |
| 401 `jwt_aud` / `jwt_iss` | `guard.aud` / `guard.team` が違う |
| 401 `jwt_unknown_kid` | 署名鍵を取れない（外向き通信、8-10） |
| 403 `email_not_allowed` | `guard.allowedEmails` |
| 403 `origin`（変更系） | nginx が `Host` を保っていない、または前段が `Origin` を変えている |
| 413（添付） | nginx の `client_max_body_size`、前段の body 上限 |
| SSE が遅れる・束になる | どこかの層の buffering（8-6）。nginx は `proxy_buffering off` |
| `/api/health` が到達不可 | config の `center.url`・`center.token`、center の bind・経路 |
