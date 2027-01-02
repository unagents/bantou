# Web の MCP App 用 Sandbox の配信設定

`docs/design/mcp-apps-web-settings.md` 3 章の配信側。page を配る方法は 2 つ在り、**Cloudflare の Worker を使う**。もう 1 つは bantou-web 自身が配る形で、最後の章に残す。実環境への適用は review と承認の後に行う。host 名などの実値は書かない。

```
browser ── https://<Web の host>/ ──────────────── Access ── tunnel ── nginx ── bantou-web
   └─ iframe: https://<Web の host>:8443/mcp-app-sandbox/index.html ── Worker（page 1 枚。origin へは行かない）
```

## 1. Worker の artifact を作る

```bash
cd packages/web
bun run build:sandbox-worker \
  --url https://<Web の host>:8443/mcp-app-sandbox/index.html \
  --parent-origin https://<Web の host> \
  --zone <zone>
```

- `packages/web/.sandbox-worker/` に `worker.mjs`、`wrangler.json`、`SHA256SUMS` が出来る。commit しない。`--out` で場所を変えられる。
- 同じ source、引数、bun の版（確認は 1.3.13）なら、同じ bytes になる。配備の前に SHA-256 を照合する。
- Worker は、設定した host、https、その path、`GET` と `HEAD` だけに答える。他は 404、405、421 で、origin へ要求を送らない。binding、env、log を持たない。
- page と CSP は bantou-web の待ち受けと同じ code（`server/utils/mcp-app-sandbox-page.ts`）で作る。

## 2. Cloudflare に置く設定

| 項目 | 値 |
|---|---|
| Worker の route | `https://<Web の host>/mcp-app-sandbox/*`（`wrangler.json` に入っている） |
| `workers.dev`、preview URL、log、binding | 全て無し（同上） |
| Access の public path override | `/mcp-app-sandbox/index.html` の完全一致だけ。`*` を付けない |
| Access の cookie の HttpOnly | on を勧める。App の分離が破れた時の備え |

- route の末尾の `*` は、query 付きの URL に要る（[Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)）。画面は CSP を query で渡す。
- この route は `/mcp-app-sandbox/` の下を全て取る。Web はこの下の path を使わない（試験で見ている）。
- DNS、tunnel、nginx は変えない。

## 3. 適用の順

1. `packages/web/.sandbox-worker/` で `wrangler deploy` を実行する。この時点では、page は Access の内側に在る。
2. Access に override を足す。
3. 下を確かめる。1 つでも違えば、override と route を外して止める。
   - `https://<Web の host>:8443/mcp-app-sandbox/index.html` が、query の有無に関わらず、login へ送られずに 200 を返す。
   - 答えの `content-security-policy` の末尾が `frame-ancestors https://<Web の host>` で、page に script が足されていない（body が artifact の page と同じ）。
   - `/mcp-app-sandbox/`、`/`、`/api/me` は、443 でも 8443 でも今までどおり login へ送られる。
4. この機能を含む版の bantou-web に、次の設定を足して再起動する。

```json
"mcpAppSandbox": {
  "url": "https://<Web の host>:8443/mcp-app-sandbox/index.html",
  "parentOrigin": "https://<Web の host>",
  "external": true
}
```

- `external: true` の時、bantou-web は待ち受けず、URL だけを画面へ渡す。`port` は書かない。
- 項目が無ければ、Web では App を表示しない。誤っていれば bantou-web は起動しない。
- 項目が在ると、変更系の要求は `parentOrigin` からだけ通る。他の住所でも Web を使っているなら、そこからは変更できなくなる。
- host 名が同じ形では、App は `localStorage` などの保存域を使えない。

## 4. 戻し方

config の `mcpAppSandbox` を消して bantou-web を再起動し、Access の override、Worker の route、Worker の順に消す。

## 5. bantou-web 自身が配る形（使わない時の参考）

Worker を使わず、bantou-web が別の port で page を配り、nginx で path を分ける。Access の override は、下の path の完全一致にする。

### bantou-web の config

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

### nginx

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
