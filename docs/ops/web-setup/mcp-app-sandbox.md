# Web の MCP App 用 Sandbox の配信設定（雛形）

`docs/design/mcp-apps-web-settings.md` 3 章の配信側。**どこにも適用していない。** 適用の前に、下の「先に確かめる事」と review が要る。host 名などの実値は書かない。

```
browser ── https://<Web の host>/ ────────────────┐
   │                                              ├─ Cloudflare（Access、tunnel）─ nginx ─┬─ bantou-web（listen.port）
   └─ iframe: https://<Web の host>:8443/mcp-app-sandbox ─┘                               └─ Sandbox の待ち受け（mcpAppSandbox.port）
```

## bantou-web の config

```json
"mcpAppSandbox": {
  "url": "https://<Web の host>:8443/mcp-app-sandbox",
  "parentOrigin": "https://<Web の host>",
  "port": <Sandbox の port>
}
```

- 項目が無ければ Sandbox は待ち受けず、Web では App を表示しない。
- 項目が在ると、変更系の要求は `parentOrigin` からだけ通る。他の住所でも Web を使っているなら、そこからは変更できなくなる。
- Sandbox は bantou-web と同じ process の別の port で、`listen.host` に待ち受ける。

## nginx

既存の `server` の中の、`location /` の前に足す。Sandbox の page だけを通し、cookie、認証の header、共有鍵を渡さない。

```nginx
location = /mcp-app-sandbox {
    limit_except GET { deny all; }   # GET を許すと HEAD も通る
    proxy_pass       http://127.0.0.1:<Sandbox の port>;
    proxy_set_header Host                    $host;
    proxy_set_header Cookie                  "";
    proxy_set_header Authorization           "";
    proxy_set_header Cf-Access-Jwt-Assertion "";
    proxy_set_header X-Bantou-Proxy-Key      "";
    proxy_hide_header Set-Cookie;
    access_log off;                  # query に App の CSP の宣言が載る
}
```

`setup-root.sh` は nginx の conf を書き直すので、手で足した block は流し直すと消える。script への取り込みは、同じ file を変える PR #289 の後に行う。

## Cloudflare

1. Access の application に、`/mcp-app-sandbox` だけの public path override を足す。完全一致で書き、`*` を付けない。
2. Access の application の cookie の設定で HttpOnly を on にする（推奨）。
3. tunnel の変更は、この形（nginx で分ける）では要らない。

## 先に確かめる事

- `CF_Authorization` が HttpOnly か。browser の開発者 tool の Cookies の一覧で見る。値は控えない。Sandbox は、host 名が同じ時に App を cookie から切り離す。HttpOnly は、それが破れた時の備え。
- override を足した後、`https://<Web の host>:8443/mcp-app-sandbox` が redirect されずに 200 を返すか。既定の port へ redirect されるなら、この方式は使えない（App は表示されない）。
- 他の path が、8443 でも login へ送られるか。
- page に Cloudflare が script を足していないか。
- 使う App が `localStorage` などの保存域を要らないか。host 名が同じ形では使えない。

## 戻し方

config の `mcpAppSandbox` を消して bantou-web を再起動し、nginx の block と Access の override を消す。
