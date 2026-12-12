# bantou-web の設置 kit

`docs/ops/web-install.md` の 0.1・3〜8 章を `setup-root.sh` 1 本にした物。利用者の手作業は 2 つ（Cloudflare の画面での登録と、設置先の host で root として 1 行）。それ以外（run-user・linger・npm install・config・nginx・systemd の user unit・起動・host の中での確かめ）は script がする。冪等（流し直してよい。proxyKey と center.token は既存の config の物を保つ）。

この文書と script には host 名・IP・email・token・Cloudflare の識別子の実値を書かない。全部引数で渡すか、設置先の上で作る。

## 前提（script は入れない。無ければ訳を出して止まる）

- systemd の Linux、node 22 以上と npm、nginx、curl。
- center（`bantou-center`）が LAN の address で待ち受けている（center-app は `--bind 0.0.0.0`、port は既定 7910）。
- center の「鍵を渡す IP の範囲」（`center-server.json` の `keyRanges`。menu bar「設定」）に設置先の host の address が入っている。script はこの範囲の内から center の `POST /auth/key`（`{"kind":"desktop"}`）を呼び、承認の操作が呼べる desktop の種類の鍵を設置先の上で受け取って config に直接書く（token を host から host へ運ばない。引数・unit・log・履歴に出ない）。範囲に入れられない時は `--token-stdin` で標準入力から渡す。

## 1. Cloudflare の画面で登録する物

| 登録 | 1 行の引数に写す値 |
|---|---|
| Zero Trust > Access > Applications に self-hosted の application（公開の hostname） | team 名 → `--team`、application の AUD tag → `--aud`、hostname → `--hostname` |
| その application の policy で許可する email | 同じ email → `--email`（複数なら繰り返す） |
| Tunnel の Public Hostname（ingress）: 公開の hostname → `http://localhost:80`（設置先の host で cloudflared が動く場合）。HTTP Host Header は公開の hostname のまま | cloudflared が別の host なら、その送信元 address → `--relay-source`（既定 `127.0.0.1`） |

## 2. 設置先の host で root として打つ 1 行

```bash
curl -fsSL https://raw.githubusercontent.com/unagents/bantou/<commit>/docs/ops/web-setup/setup-root.sh \
  | sudo bash -s -- --team <team> --aud <aud-tag> --email <email> \
      --center-url http://<center の LAN address>:7910 --hostname <公開の hostname>
```

- `<commit>` は固定の commit を使う（branch 名にしない）。
- 任意: `--run-user`（既定 `bantou-web`）、`--port`（既定 8787。`ss -tlnp` で空きを確かめる）、`--relay-source`、`--token-stdin`。
- bantou-web の版は script の中で固定（0.1.93）。

script がする事: run-user の作成（login shell なし、HOME 750）→ linger → node 22 以上・nginx の確かめ → run-user として `npm install bantou-web@0.1.93` → proxyKey を乱数で作る → center から鍵を受け取る → config（600、dir 700）→ nginx の server block と鍵の file（640、`nginx -t` が通らなければ戻す）→ run-user の systemd user unit を enable して起動 → 確かめ（共有鍵なしの `/api/health` が 403、`127.0.0.1` だけで待ち受け、center へ届くか、linger）。

最後に残る確かめ（ブラウザ。web-install.md 8 章）: 公開の hostname を開いて Access の login が出る、許可した email で `/api/me` が email を返す、許可外が止まる、`/api/health` が到達可。

## 試し（root なし）

`--user-only --base <dir>`: root の段（user・linger・nginx・systemd）を飛ばし、今の user で install・config・手で起動して確かめ・止めるだけを流す。常駐させない。
