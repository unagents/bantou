# bantou-web の設置 kit

`docs/ops/web-install.md` の 0.1・3〜8 章を `setup-root.sh` 1 本にした物。利用者の手作業は 2 つ（Cloudflare の画面での登録と、設置先の host で root として 1 行）。それ以外（run-user・linger・npm install・config・nginx・systemd の user unit・起動・host の中での確かめ）は script がする。冪等（流し直してよい。proxyKey と center.token は既存の config の物を保つ）。

この文書と script には host 名・IP・email・token・Cloudflare の識別子の実値を書かない。全部引数で渡すか、設置先の上で作る。

## 前提（script は入れない。無ければ訳を出して止まる）

- systemd の Linux（x86_64 / amd64）、nginx、curl、xz。
- node: system の node が 22 以上ならそれを使う。22 未満か無ければ、system は変えず、run-user の HOME（`~/.local/node`）へ nodejs.org の公式 build（linux-x64 の tar.xz、版は script で固定）を入れ、script に固定した sha256（と `SHASUMS256.txt`）で照合してから使う（npm install も unit の起動もその node）。
- cloudflared: `--tunnel`（既定で有効。`--no-tunnel` で飛ばす）で、Cloudflare の公式 release の `.deb`（版と sha256 は script で固定）を照合して入れ、`cloudflared tunnel run --token-file` で起こす system unit `cloudflared-bantou-web` を書く。
- center（`bantou-center`）が LAN の address で待ち受けている（center-app は `--bind 0.0.0.0`、port は既定 7910）。
- center の鍵: 既定は、script が設置先の上で center の `POST /auth/key`（`{"kind":"desktop"}`）を呼び、desktop の種類の鍵を受け取って config に直接書く。これには設置先の address が center の `keyRanges`（`center-server.json`。menu bar「設定」）に入っている事が要る。

## 1. Cloudflare の画面で登録する物（Zero Trust）

| 登録 | 1 行の引数に写す値 |
|---|---|
| Access > Applications に self-hosted の application（公開の hostname） | team 名 → `--team`、application の AUD tag → `--aud`、hostname → `--hostname` |
| その application の policy（Allow、許可する email） | 同じ email → `--email`（複数なら繰り返す） |
| Networks > Tunnels で tunnel を作る（connector は cloudflared）。Public Hostname: 公開の hostname → service `http://127.0.0.1:80` | tunnel の token は引数にしない。1 行を打った後に聞かれたら貼る |

値の見つけ方:

- `--team`: Zero Trust の team domain `<team>.cloudflareaccess.com` の `<team>` の所だけ（Settings の Custom Pages などに出る team domain）。
- `--aud`: Access > Applications で作った application の設定（Overview）に出る「Application Audience (AUD) Tag」の値。
- tunnel の token: tunnel の connector の install 画面に出る command（`cloudflared service install <token>` または `cloudflared tunnel run --token <token>`）の、`service install` / `--token` の後ろの文字列だけ（command 全体を貼らない）。

cloudflared は設置先の上で動くので、nginx の allow は `127.0.0.1`（既定。`--relay-source` は触らない）。nginx の server block の `server_name` は `--hostname` の値。

## 2. 設置先の host で root として打つ 1 行

```bash
curl -fsSL https://raw.githubusercontent.com/unagents/bantou/<commit>/docs/ops/web-setup/setup-root.sh \
  | sudo bash -s -- --team <team> --aud <aud-tag> --email <email> \
      --center-url http://<center の LAN address>:7910 --hostname <公開の hostname>
```

- `<commit>` は固定の commit の sha（branch 名にしない）。
- 途中で聞かれる物（端末 `/dev/tty` から読む。表示しない。引数・unit・log・履歴に出ない）: Cloudflare の tunnel の token（画面の connector の install 手順に出る token）。2 回目以降は聞かれない（`/etc/cloudflared/bantou-web.token`、root だけ 600）。
- center が鍵を断った時（設置先が `keyRanges` の外など）は、訳を 1 行出して止まる。center の側で範囲を足して同じ 1 行を流し直すか、同じ 1 行に `--token-stdin` を足して流し直し、聞かれたら center の desktop の token を貼る。
- 誤った token を一度入れた時: tunnel の token は `--reset-tunnel-token`、center の token（`--token-stdin` で貼った物、または center から受け取った物）は `--reset-center-token` を同じ 1 行に足して流し直すと、聞き直して（取り直して）置き換える。足さなければ保存済みの物を保つ。
- 秘密は端末から読むので、ssh で入る時は端末を付ける（`ssh -t`）。秘密を読む必要がある時（tunnel の token が未保存、`--token-stdin`）に端末が無いと「端末が要る」と出して止まる。tunnel の token を使わない道は 2b 章。
- 任意: `--run-user`（既定 `bantou-web`）、`--port`（既定 8787。使用中なら止まる）、`--no-tunnel`、`--tunnel-mode token|login`（既定 token。2b 章）。
- bantou-web の版は既定で script の中の固定値（0.1.94）。`--web-version <x.y.z>`（数字と点だけ。`latest` などは止まる）で選べる（root の道・`--user-only`・`--rootless` で同じ意味）。同じ版が入っていれば入れ直さない。違う版なら早い段で別の dir（`web.next`）に入れておき、入れ替え（`web` → `web.prev`、`web.next` → `web`）は unit の restart の直前に行う。それまで動いている `web/` には触れない。
  - npm install が失敗 → 前の版のまま（動いている unit に触れず、訳を出して止まる）。center の鍵・config・nginx の conf などの途中の段で止まった時も、`web/` は前の版のまま（`web.next` は次の流し直しで作り直す）。
  - 新しい版が起動しない（restart の失敗・待ち受けない。rootless では nginx の restart と待ち受けまで。途中の Ctrl-C・TERM も同じ）→ 前の版（`web.prev`）へ自動で戻し、前から active だった unit を前の版で restart する（`setup: 戻した: ...` と、戻しの restart の成否を出す。rc は非 0）。起動が確かめられたら `web.prev` を消す。
  - 最後の確かめ（`確かめ OK / NG` の行）が NG → 新しい版のまま（戻さない。NG を出して rc 1）。手で前の版へ戻す時は、同じ引数に `--web-version <前の版>` を足して流し直す。
  - 入れ替えの途中で切れて `web` が無く `web.prev` だけ在る時は、次の流し直しの始めで `web.prev` を `web` に戻してから進む。

script がする事: run-user の作成（login shell なし、HOME 750）→ linger → node（上の通り）→ run-user として `npm install bantou-web@0.1.94` → proxyKey を乱数で作る → center から鍵を受け取る → config（600、dir 700）→ nginx の server block（`/` 以下を全部 backend へ中継。file 名は `zz-bantou-web` で既存より後ろに読ませ、既定の server を奪わない。書く前後で既存の `:80` の答え（IP 宛てと既存の server_name 宛ての status）を比べ、変わったら戻して止まる）と鍵の file（640、`nginx -t` が通らなければ戻す。既存の site には触らない）→ cloudflared を入れて tunnel の unit を起動 → run-user の systemd user unit を enable して起動 → 確かめ（`確かめ OK / NG` の行: 共有鍵なしの `/api/health` が 403、`127.0.0.1` だけで待ち受け、center へ届くか、nginx 経由の `/` が backend の `401 jwt_missing` を返すか、tunnel が今回の起動で繋がったか、linger）→ 利用者が残りする事を 1 行。

最後に残る確かめ（ブラウザ。web-install.md 8 章）: 公開の hostname を開いて Access の login が出る、許可した email で `/api/me` が email を返す、許可外が止まる。

## 2b. tunnel を login で作る道（`--tunnel-mode login`）

既定（`--tunnel-mode token`）は、画面（Networks > Tunnels）で作った tunnel の token を端末から貼る。`--tunnel-mode login` では、画面で tunnel を作らず token も使わない。script が `cloudflared tunnel login` で Cloudflare の承認を取り、tunnel と DNS の record を作る。

```bash
curl -fsSL https://raw.githubusercontent.com/unagents/bantou/<commit>/docs/ops/web-setup/setup-root.sh \
  | sudo bash -s -- --team <team> --aud <aud-tag> --email <email> \
      --center-url http://<center の LAN address>:7910 --hostname <公開の hostname> \
      --tunnel-mode login [--tunnel-name <名前>] [--login-timeout-sec 900] [--keep-cert] [--adopt-tunnel] [--reroute-dns]
```

- 必要な引数は 2 章と同じ（`--hostname` の値が DNS の record と ingress の hostname になる）に `--tunnel-mode login` を足すだけ。1 章の表の「Networks > Tunnels で tunnel を作る」は要らない（Access の application と policy は要る）。
- 承認の URL: script は次の決まった 1 行を標準出力に出す。この URL を、hostname の zone を持つ Cloudflare の account で開き、zone を選んで承認する。
  ```
  setup: CLOUDFLARE-LOGIN-URL https://dash.cloudflare.com/argotunnel?...
  ```
- 承認されて cert が出来るまで待つ（既定 900 秒。`--login-timeout-sec` で変える）。過ぎたら訳を出して止まる（rc=1）。承認してから同じ 1 行を流し直す。途中で止めた時（時間切れ・Ctrl-C・TERM）も、login の process と作業用の dir は片付ける。
- tunnel の名前: 既定は `bantou-web-<この host の短い hostname>`（`--tunnel-name` で変える）。host ごとに別の tunnel になる。
- 置き場（root だけ。dir 700・file 600）: `/etc/cloudflared/bantou-web-cert.pem`（login の cert。この script 専用の置き場だけを使い、他の物が置いた `/etc/cloudflared/cert.pem` は使わない）、`/etc/cloudflared/<tunnel の名前>.json`（tunnel の credentials）、`/etc/cloudflared/<tunnel の名前>.yml`（config。ingress は `<hostname> → http://127.0.0.1:80`、最後は `http_status:404`。`origincert` は載せない。run は credentials だけで動く）。
- cert は tunnel と DNS の用意が済んだら消す（既定）。残す時は `--keep-cert`。
- 同じ名前の tunnel が Cloudflare に既に在り、この host に credentials が無い時は、別の host の tunnel に加わらないよう、取り直さずに訳を出して止まる。別の名前を `--tunnel-name` で渡すか、その tunnel をこの host で引き継ぐと決めた時だけ `--adopt-tunnel` を付ける（cert で credentials を取り直す）。
- DNS は `cloudflared tunnel route dns <tunnel の名前> <hostname>`。同じ tunnel を指す record が在れば そのまま。別の tunnel・record を指す物が在って失敗した時は、上書きせず訳を出して止まる（Cloudflare の DNS で要らない record を消してから流し直す）。cloudflared の出力に出る名前が `--hostname` と違う時（zone の外の名前を渡した時など）も訳を出して止まる。出力から名前を読めない時は、その旨を出して進む。
- `cloudflared tunnel list` が失敗した時は「無い」とみなさず、cloudflared の出力を出して止まる。
- cloudflared を呼ぶ時は、`TUNNEL_*`・`CLOUDFLARED_*` などの env を外す（script が引数で渡す物だけを効かせる）。
- 流し直し: この host に credentials と config が在る時は、login・tunnel の作成・DNS を飛ばし、config と unit の確かめと書き直しだけをする（cert が無くても流せる）。DNS をやり直す時は `--reroute-dns`（cert が無ければ login からやり直す）。
- `--reset-tunnel-token` は login の道では効かない（その旨を 1 行出す）。
- system unit は同じ `cloudflared-bantou-web`（`cloudflared tunnel --config /etc/cloudflared/<tunnel の名前>.yml run`）。
- 端末は要らない: center の鍵を `/auth/key` で受け取れる時（既定）は秘密を端末から読まないので、`ssh -T` や端末の無い経路でも最後まで流せる（`--token-stdin` を足した時だけ端末が要る）。
- 切り替え: token の道 → login の道、login の道 → token の道は、`--tunnel-mode` を変えて同じ 1 行を流し直すだけ（unit を書き直して再起動する。もう一方の道の file は残すので、戻す時も聞き直さない。token の道へ戻す時に token の file が無ければ端末で聞かれる）。どちらの道でも同じ hostname の DNS は 1 つの tunnel しか指せないので、画面で作った tunnel の Public Hostname と login の道の record が食い違う時は、要らない方を Cloudflare の側で消す。
- test 用の口 `--cf-dry-dir <dir>`（空の値は引数の誤りとして止まる）: root 無しで cloudflared の段だけを `<dir>` の中に流す（systemctl と .deb の install はしない）。生成される config.yml と unit の中身を見る為の物で、本番では使わない。

## 試し（root なし）

`--user-only --base <dir>`: root の段（user・linger・nginx・cloudflared・systemd）を飛ばし、今の user で node（要れば公式 build を `<dir>` の中に入れて照合）・install・config・手で起動して確かめ・止めるだけを流す。常駐させない。

## rootless（root・sudo 無し。今の一般 user の下に置く）

使い方（一般 user で流す。root で流すと止まる）:

```
bash setup-root.sh --rootless --team <team> --aud <aud-tag> --email <email> --center-url http://<center-host>:<port> --hostname <公開の hostname>
```

- 置き場: 全部を `--dir`（既定 `~/.local/share/bantou-web`、dir 700）の下に置く。node（PATH や system に node 22 以上が在っても使わず、いつも `.local/node` に固定版の公式 build を sha256 固定で照合して入れる。unit もその node で起こす）、`web/`（bantou-web。npm は `npm_config_*`・`NPM_CONFIG_*` の env を外し、`--userconfig`・`--globalconfig` を専用の dir の空の file に向け、`--registry https://registry.npmjs.org/`・`--cache <dir>/npm-cache` を明示する。nvm・user・system の npmrc は読まない）、`config/web.json`（600）、`bin/cloudflared`（2026.12.0 の .deb を sha256 で照合し `dpkg-deb -x` で取り出す）、`cloudflared/`（cert・credentials・config。700/600）、`nginx/`（conf 600・pid・logs・temp。700）。
- 常駐: user の systemd unit 3 つ（`bantou-web`・`bantou-web-nginx`・`bantou-web-cloudflared`）。Linger=yes が要る。unit の先頭の行に kit の印（`# bantou-web-rootless: ...`）を書く。同じ名前の unit が在って印が無ければ、上書きせずに訳を出して止まる。
- 途中で失敗した時（訳を出して止まる時、`systemctl --user daemon-reload`・`restart` などの失敗、INT・TERM）: 今回の実行で新しく起動・enable した unit だけを止めて disable する（前から動いていた物は触らない。`--no-tunnel` の時は `bantou-web-cloudflared` に触れない）。専用の dir は残す（直して流し直せる）。
- port: `--port`・`--nginx-port` の空きを確かめる。今 listen しているのが自分の unit（同じ port のまま流し直し）の時だけ飛ばす。
- 守りの形: cloudflared の ingress `<hostname> → http://127.0.0.1:<--nginx-port 既定 8788>` に `originRequest.access`（required・teamName・audTag）→ 専用の nginx（host に在る binary を一般 user で別に起こす。system の nginx には触れない）が共有鍵の header を付けて（client の同名 header は上書き）`127.0.0.1:8787` の web へ中継 → web が Access の JWT を確かめる。web は常に 127.0.0.1 だけで待ち受ける。nginx は既定で 127.0.0.1 だけ。
- LAN の中継器から直接つなぐ形: `--nginx-bind <address>`（既定 127.0.0.1。nginx の listen の address。この host の address の 1 つ。0.0.0.0・:: は不可）と `--nginx-allow <address|CIDR>`（何回でも）。nginx の conf は `allow 127.0.0.1;`・`allow <各 address>;`・`deny all;`。bind が loopback でない時は `--nginx-allow` が 1 つ以上要り（無ければ止まる）、`--no-tunnel` で流す（cloudflared は 127.0.0.1 の nginx へつなぐ形だけ）。最後の確かめは「nginx が `<bind>:<port>` だけで listen」と「allow に無いこの host の LAN の address から `<bind>:<port>` へは 403」を見る（allow に CIDR が在る・host の address が全部 allow に在る時は、その旨を出して飛ばす）。例: `--nginx-bind 192.0.2.10 --nginx-allow 192.0.2.250 --no-tunnel`。
- tunnel は `--tunnel-mode login` の道だけ。`--tunnel-mode token` と一緒に渡すと訳を出して止まる（黙って切り替えない）。`--no-tunnel` で tunnel の段を飛ばし、web と nginx までで終える（URL の 1 行・承認待ち・名前の既定・`--adopt-tunnel`・`--reroute-dns`・`--keep-cert` は root の道と同じ）。
- 秘密を端末から読まない: center の鍵は center の `/auth/key`。`--token-stdin` は rootless では端末でなく標準入力の 1 行を読む（例: `printf '%s\n' "$TOKEN" | bash setup-root.sh --rootless --token-stdin ...`）。
- 止まる場合: root で流した／HOME が空（uninstall も）／同じ名前の user unit が在り kit の印が無い／`--nginx-bind` が loopback でなく `--nginx-allow` が無い／nginx の binary が PATH・/usr/sbin・/usr/local/sbin に無い（入れない。`--nginx-bin` で渡せる）／専用の conf の `nginx -t` が通らない／user の systemd に届かない（`XDG_RUNTIME_DIR` が無い、Linger が無いなど。`loginctl enable-linger` は管理者に頼む）／`--dir` が HOME の下でない、または空でなく印 `.bantou-web-rootless` が無い／port が使用中／center の `/auth/key` が 403（訳を出す）／sha256 が合わない。
- 版を上げる時: 入れた時と同じ引数に `--web-version <新しい版>` を足して流し直す（例: `bash setup-root.sh --rootless --no-tunnel ... --web-version 0.1.95`）。新しい版を `web.next` に入れ、restart の直前に入れ替える。npm install の失敗 → 前の版のまま動き続ける。新しい版が起動しない → 前の版へ自動で戻し、前から active だった unit を restart し直す。最後の確かめが NG → 新しい版のまま（手での戻し方: 同じ引数に `--web-version <前の版>`）。詳しくは 2 章の `--web-version` の項。
- `--dir`・`--nginx-port`・`--nginx-bin`・`--nginx-bind`・`--nginx-allow` は rootless の時だけの引数。rootless でない道（root・`--user-only`）で渡すと、黙って捨てずに訳を出して止まる（`--dir` は `--rootless-uninstall` でも使える）。
- 片付け: `bash setup-root.sh --rootless-uninstall [--dir <dir>]`（印の在る user unit を止めて消し（印の無い同名の unit は止めない・消さない。その旨を出し、最後の表示でも飛ばした unit の名前を出す）、専用の dir を消す。dir は setup が置いた印 `.bantou-web-rootless` が在る時だけ消し、無ければ消さずに止まる。Cloudflare の側の tunnel と DNS は消さない）。
