# MCP の認証用の page の中継（#286）

登録済みの MCP 接続が出す認証用の page を、Bantou Web の既存の認証済みの入口から読める様にする。新しい公開先・常駐は足さない。
page の意味（state の照合・1 回限り・期限・接続元の分離）は MCP server だけが持つ。Bantou は中身を読まない。

## 1. 流れ

```
端末の browser
  → Web の公開 URL（既存の Cloudflare Access、nginx、全 route の守り: 共有鍵 → JWT → Origin）
  → GET /api/mcp-auth/<範囲>/<接続名>/credential/...      packages/web、center-client の mcp-auth.ts
  → GET /mcp-auth/<範囲>/<接続名>/credential/...          packages/center の mcp-auth-relay.ts（Web が Center の token を付ける）
  → GET <登録済みの接続の URL の隣>/credential/...         MCP server
```

1. 利用者が MCP App で登録を始め、App が標準の `ui/open-link` で form の URL を開く。
2. form の page から、利用者の操作で provider へ進む（POST）。
3. 利用者が provider で同意すると、browser が callback の URL へ戻る。provider から Bantou へ直接は来ない。
4. MCP server が state を照合して完了する。App は今まで通り道具で状態を読む。

## 2. URL

| 接続 | MCP server に渡す入口（例: `--callback-base-url`） |
|---|---|
| Center 共通の接続 | `https://<Web の host>/api/mcp-auth/common/<接続名>` |
| session の接続 | `https://<Web の host>/api/mcp-auth/session/<session 名>/<接続名>` |

- 入口に `?`・`#`・`@` を含めない。範囲は query でなく path で表す。
- 範囲は App を開いた接続と同じ物にする。session の上書きで URL が違う事が在る。
- 前置きを外すのは Bantou の役で、MCP server は `/credential/form/<id>` と `/credential/callback` をそのまま受ける。
- 宛先は、接続の URL の最後の segment を page に替えた物（`https://h/tools/mcp` なら `https://h/tools/credential/...`）。

## 3. 通す物と断る物

- 通すのは `GET` の `credential/form/<英数字 1〜128 字>` と `credential/callback` だけ。生の path を固定の形と比べ、復号も正規化もしない。配布する Center（bun）では runtime が先に `..` を畳むが、畳んだ後の path を同じ形と比べるので、届くのは許された page だけ。Web（node）は畳まずに断る。
- `/mcp`・他の path・`..`・`%`・`//`・末尾の `/` は 404。他の method は 405（守りの Origin 検査が先に 403 にする事が在る）。
- 宛先は接続の設定だけで決める。未登録・その範囲に無い接続・stdio・sse は 404。
- Center の口は外向けの認証が要る。種類が `mcp` の鍵は 403。
- redirect は追わず、`Location` も渡さず 502。html / plain でない応答、256 KiB 超、15 秒超も 502。
- MCP server へ送るのは、path と、callback の query（4096 字まで。中身は見ない）だけ。browser の Cookie・Authorization・転送の header と、接続の設定の header・鍵は送らない。例外は、4 章の自動の送信で付ける固定の値の 2 つの header。

## 4. 応答の header

page は Web の画面と同じ origin で開く。MCP server の page が画面の権限で動かない様に、次を固定で守る。

- 先の `Content-Security-Policy` をそのまま残し、`sandbox allow-forms; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` を重ねる。複数の CSP は全部が効くので、緩む事は無い。先に無ければ `default-src 'none'` も足す。
- `form-action` は `default-src` を継がない。先の CSP に、送り先を host まで決めた `form-action` が無ければ（無い、`*`、`https:` だけ、`'self'` など）、`form-action 'none'` を足して送信を閉じる。page の表示は変わらないので、form を持たない callback はそのまま出る。
- `allow-same-origin` を付けないので、page からの POST は `Origin: null` になり、Web の Origin 検査が断る。
- `Cache-Control: no-store`・`Referrer-Policy: no-referrer`・`X-Content-Type-Options: nosniff` は常に付ける。
- 他の header（`Set-Cookie` を含む）は渡さない。

### form を自動で送る時（opt-in）

理由と設定の項目は [ADR 0002](../adr/0002-auth-form-auto-submit.md)。既定では動かず、上の header がそのまま付く。

```
mcpAppAuthPage が path を返す → Center が許可を 1 件残す（利用者・接続の設定・form、60 秒）
  → GET /api/mcp-auth/...   Web が通常の移動かを確かめ、利用者の識別と X-Bantou-Web-Navigation: document を付ける
  → GET /mcp-auth/...       Center が許可を取り出して消す。揃えば Sec-Fetch-Mode: navigate と Sec-Fetch-Dest: document を付ける
  → GET <MCP server>        2 つが在る時だけ、自動で送る page を返す
```

- Web は browser の header をそのまま渡さない。確かめた結果の固定の値だけを付け、条件を欠けば何も付けない。その時は MCP server へも `Sec-Fetch-` の header を 1 つも送らない。browser が `X-Bantou-` の header を送っても使わない。`Sec-Fetch-User` は送らない browser が在るので見ない。
- Web は `Sec-Fetch-` と先読みの印を見て、form への要求を 3 つに分ける。callback は分けず、今までどおり通す。

  | 要求 | 扱い |
  |---|---|
  | `navigate`・`document`・`same-origin` が揃う | 画面からの移動。許可が在れば自動 |
  | 住所の直接の入力、別の site からの link、`Sec-Fetch-` が無いか一部だけ | 手動の page |
  | `navigate` でない `Mode`、`document` でない `Dest`、`Sec-Purpose`・`Purpose` などの先読みの印 | 403。Center にも MCP server にも送らないので、form も許可も残る |
- Center は、`X-Bantou-Web-Navigation` か利用者の識別の形が違う要求を 403 で断る。この時も form と許可は残る。
- MCP server へ届く GET では、自動にならない時も許可は消える。callback には効かない。
- 許可は App の操作に結ぶ。`mcpAppAuthPage` へ渡した URL が、その App session の一番新しい操作の結果に在った時だけ残す。次の道具の呼び出し（断る物も含む）・中止・form の受け渡し・session の終了（閉じる、無操作、上限、設定の変更）で取り消す。path を渡す条件（6 章）は変わらない。
- MCP server の答えが 200 の html で、CSP が 1 つだけで、`script-src` が固定の hash だけ、`form-action` が設定に書いた origin の 1 つだけの時に、重ねる CSP を次に替える。違えば今までの CSP のままなので、script は動かず、button を押す page になる。

  `sandbox allow-forms allow-scripts; default-src 'none'; script-src <固定の hash>; form-action <その origin>; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
- form の本文は 256 KiB を超えた所で読むのをやめ、接続を切る。読み方は node と bun で違う（`mcp-auth-grant.ts` の `getForm`）。node の `fetch` は `Sec-Fetch-Mode: cors` を必ず付け、bun の `node:http` は時間切れが効かない。
- `allow-same-origin` は付けない。script が動いても opaque origin のままで、Web の cookie・保存領域・API は読めない。
- 固定の script は次の 1 つで、前後に空白も改行も無い。Center は hash だけを持ち（`MCP_AUTH_SUBMIT_HASH`）、page の本文は見ない。

  `if(window.top===window.self&&document.prerendering!==true){document.querySelector("button").disabled=true;HTMLFormElement.prototype.submit.call(document.forms[0])}`
- MCP server の page は、form を 1 つと、手動の button を常に置く。Center は POST を作らず、送り先の名前で分けない。

## 5. 記録

- form の id・`code`・`state`・本文・先の error の文を、Center と Web の log に出さない。Center は接続名と status、Web は status だけを出す。
- GraphQL・道具の結果・台帳は通らない。
- nginx は `location /api/mcp-auth` の access log と error log を切る（`docs/ops/web-install.md` 6 章。`setup-root.sh` が作る conf に入っている）。**前からの設置は、流し直すまで `code`・`state` を残す。**

## 6. 認可の画面の開き方

- Web の Host は `experimental["auth-webview"]` を示さない。App は標準の `ui/open-link` を使える。URL の確認は毎回出す。例外は、下の条件を全部満たす認証用の form だけ。
- Desktop は今まで通り `available` を常に示し、`false`・拒否・失敗を既定の browser で代替しない。

### 設定用の App からの受け渡し（T5）

MCP server は自分の住所で form の URL を作るので、そのままでは端末の loopback などを指す。Web の画面は、App が開こうとする URL を Center に見せ、中継の path を受け取って、確認を出さずに同じ tab で移る。

- mutation `mcpAppAuthPage(appSessionId, url)` が `/api/mcp-auth/<範囲>/<接続名>/credential/form/<id>` を返す。開く先はいつも、App を開いた接続の中継。渡した URL は使用済みになるので、query にはしない。
- 返すのは次の全部を満たす時だけ。1 つでも欠ければ `null` で、画面は今までどおり URL を見せて同意を取る。
  1. その App session が生きていて、同じ鍵・同じ利用者の物。Desktop は対象外。
  2. その session の画面専用の道具の結果（`structuredContent`）に、同じ URL が在った。View が作った URL は受けない。
  3. その form をまだ渡していない。記録は中継の path で持つので、同じ form を接続の URL と Web の公開の URL のどちらで示しても、合わせて 1 回だけ。使用済みの記録は session が終わるまで捨てず、1 つの session で 64 件に達したら以後は渡さない。form 自身の 1 回限りと期限は、MCP server が見る。
  4. URL が次のどちらかと、文字列として完全に同じ。
     - 登録済みの接続の form の page の URL
     - この Web の公開の origin + この接続の中継の path（MCP server に 2 章の入口を渡した時）。origin は、Web の backend が守りで `Host` との一致を確かめた `Origin` を `X-Bantou-Web-Origin` で Center へ伝えた物で、無ければ一致しない。
- 一般の外部リンクと、provider の画面への直接の link は変わらない。form の page の HTML も変えない。CSP が変わるのは、4 章の自動の送信の時だけ。

**まだ出来ない事**

- 届くのは form まで。provider からの戻り先は MCP server が決めるので、2 章の入口を渡すまで、戻りは届かない。
- 同じ tab で移ると App は消え、登録の状態の問い合わせも止まる。Superbash 0.7.4 は、callback を受けた後、次の `register_status` で登録を完了する。戻りが届く様になっても、問い合わせを続ける物が無ければ、登録は期限で終わる。

## 7. Cloudflare Access

[公式文書](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/)（2027-01-01 に確認）による。

- application の cookie の `SameSite` は管理者が選び、既定は `None`。provider から戻る時は他の site からの top-level の GET なので、`None` と `Lax` では送られ、`Strict` では送られない。`Strict` にしない。
- Cookie Path の設定を有効にすると path ごとに再認証になる。画面と `/api/mcp-auth/` で認証が分かれるので、有効にしない。
- **未確認**: 認証が切れていた時、再ログインの後に query 付きの元の URL へ戻るか。この文書には記述が無い。戻らない時、登録は完了せず期限で終わり、やり直しになる。実環境の設定値と合わせて #214 で確かめる。

## 8. まだ出来ない事

- **この経路だけでは、スマートフォンの Web から登録を完走できない。** Web には MCP App を隔離して表示する Sandbox が無く、App を開く mutation も Web の許可の一覧に無い。別の Issue で扱う。
- その時、5 つの mutation を無条件に許可しない。`origin: USER` を偽ると一般の道具まで呼べる。Center か Web の server 側で、設定 App 専用の操作に制約する。
- 本物の MCP server・provider・端末での確認は Superbash #214 で行う。
