# 認証用の form の自動の送信は、接続ごとに許可先を書いた時だけ、渡した 1 回に限る

登録を押した利用者は、中継の form の page で「Continue」をもう一度押さないと provider の画面へ進めない（#286）。この 1 押下を省くには、中継の page で script を動かす必要が在る。中継の page は Web の画面と同じ origin で開き、これまで script を一切動かさない事を守りにしてきた。そこで、次の全部を満たす 1 回だけ、Bantou が中身を知っている固定の script を 1 つ動かす。2027-01-02 に利用者が「Continue」の省略を承認した。承認の範囲は GitHub の公式の画面だけで、全ての接続に広げる物ではない。

1. 接続の設定に、送り先の origin が書いてある（下の `authAutoSubmitOrigins`）。既定は空で、自動にしない。
2. `mcpAppAuthPage` が、App の一番新しい操作の結果に在った form を渡した。Center は、利用者・接続の設定・form を結んだ許可を 1 件残す。60 秒で切れ、最初の GET で消える。同じ App で次の道具の呼び出し・中止・終了が在れば、その時に取り消す。
3. 同じ利用者の、画面からの通常の移動である。Web が `Sec-Fetch-Mode: navigate`・`Sec-Fetch-Dest: document`・`Sec-Fetch-Site: same-origin` の完全一致と、先読みの印（`Sec-Purpose` など）が無い事を確かめる。
4. MCP server の page の CSP が、固定の script の hash だけを `script-src` に、1 の origin の 1 つだけを `form-action` に書いている。

1 つでも欠ければ、今までどおり script を動かさず、利用者が button を押す。ただし、先読み・枠の中・`fetch` と browser が示した要求は、手動の page も出さずに Web が断る。form は 1 回しか読めないので、Center にも MCP server にも届かせない。

## 接続の設定の項目

`mcpServers` の http の接続に、任意の項目を 1 つ足す。

```json
{ "type": "http", "url": "http://127.0.0.1:8080/mcp", "authAutoSubmitOrigins": ["https://provider.example"] }
```

- 値は `https` の origin その物の配列で、8 個まで。path・末尾の `/`・`*`・`http` は保存の時に断る。
- 効くのは http の接続だけ。接続方式を変えた時に保存を妨げない様に、他の方式でも形が正しければ受け、使わない。
- 無い時と `[]` は自動にしない。今までの設定はそのまま同じ動きをする。
- 書けるのは、他の `mcpServers` の項目と同じく、center を起動した所だけ。Web と別 host の Desktop からは書けない。
- session の設定で同じ名前の接続を書くと丸ごと置き換わるので、共通の許可は引き継がない。
- agent の起動の設定（`--mcp-config` など）には載せない。Center だけが使う。
- 旧形式（`transport`）の接続は対象外で、自動にしない。
- 設定の画面に欄は足さない。接続の form は、知らない項目を残して保存する。**URL を別の MCP server へ書き換える時も残るので、その時はこの項目を見直す。**

## 選ばなかった案

- MCP server が CSP に書いた hash を信じる: 接続先が選んだ任意の script を動かす事になる。
- 登録済みの接続の全てで自動にする: 接続先が、利用者の確認なしに任意の https の宛先へ POST させられる。
- provider の名前や URL を Center の code に書く: 特定の provider の特例になる。
- 設定に接続名の表を別に持つ: 接続を消した後や session の置き換えの時に、許可だけが残る。
- Center が provider への POST を組み立てる: page の中身と秘密を Center が扱う事になる。
- 許可を App の操作と結ばない: 取り消した登録や、遅れて届いた前の登録の form が、自動で送られ得る。

## 影響

- 許可を書いた接続の MCP server が悪意を持つと、利用者が登録を押した後に、許可先の origin へ任意の form を自動で送れる。許可先の中の path までは絞らない。
- Center は押下その物を確かめられない。押下の判定は画面の役で（mcp-apps-web-settings.md）、Center が確かめるのは利用者・接続・form・1 回・期限。
- 画面が移る前に App が次の道具を呼ぶと、手動になる。Web は同じ tab で直ちに移り、App の画面を閉じる操作を送らないので、正しい 1 回は残る。状態の問い合わせは、`ui/open-link` の答えの後に間を置いて始める。
- 固定の script が変わると hash も変わり、両方の版が揃うまで手動になる。MCP server の page は、手動の button を常に置く。
- 認証が切れて Cloudflare Access の再ログインを挟むと、`same-origin` でなくなるか期限が切れて、手動になる見込み。実環境では未確認。
