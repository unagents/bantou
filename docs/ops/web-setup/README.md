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
- 秘密は端末から読むので、ssh で入る時は端末を付ける（`ssh -t`）。端末が無いと「端末が要る」と出して止まる。
- 任意: `--run-user`（既定 `bantou-web`）、`--port`（既定 8787。使用中なら止まる）、`--no-tunnel`。
- bantou-web の版は script の中で固定（0.1.93）。

script がする事: run-user の作成（login shell なし、HOME 750）→ linger → node（上の通り）→ run-user として `npm install bantou-web@0.1.93` → proxyKey を乱数で作る → center から鍵を受け取る → config（600、dir 700）→ nginx の server block（`/` 以下を全部 backend へ中継。file 名は `zz-bantou-web` で既存より後ろに読ませ、既定の server を奪わない。書く前後で既存の `:80` の答え（IP 宛てと既存の server_name 宛ての status）を比べ、変わったら戻して止まる）と鍵の file（640、`nginx -t` が通らなければ戻す。既存の site には触らない）→ cloudflared を入れて tunnel の unit を起動 → run-user の systemd user unit を enable して起動 → 確かめ（`確かめ OK / NG` の行: 共有鍵なしの `/api/health` が 403、`127.0.0.1` だけで待ち受け、center へ届くか、nginx 経由の `/` が backend の `401 jwt_missing` を返すか、tunnel が今回の起動で繋がったか、linger）→ 利用者が残りする事を 1 行。

最後に残る確かめ（ブラウザ。web-install.md 8 章）: 公開の hostname を開いて Access の login が出る、許可した email で `/api/me` が email を返す、許可外が止まる。

## 試し（root なし）

`--user-only --base <dir>`: root の段（user・linger・nginx・cloudflared・systemd）を飛ばし、今の user で node（要れば公式 build を `<dir>` の中に入れて照合）・install・config・手で起動して確かめ・止めるだけを流す。常駐させない。
