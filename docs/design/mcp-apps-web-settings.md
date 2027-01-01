# Web の設定画面から設定用の MCP App を開く（#290）

[mcp-apps-host.md](./mcp-apps-host.md)（以下「親の契約」）の API と Host を使い、Web では接続の「設定」ボタンから開く App だけを動かす。Desktop の動作は変えない。認証用の page の中継は #286 が扱う。

> [!IMPORTANT]
> 3 章の Sandbox は**試験版**で、仕様 2026-01-26 の MUST を 1 つ満たさない。標準に準拠した汎用の Host ではない。この例外を採るかは、Sam の review と利用者の判断を待つ。4 章の境界は、どちらの Sandbox でも同じ。

## 1. 照合の結果

基点は `75dc55c5836edd86ea6d12c883b901aac0f7a709`（`release/0.1.130`）。

| 場所 | 事実 |
|---|---|
| `packages/web/app/tauri/platform.ts` | `mcpAppSandboxUrl` が無く、App を表示できない |
| `packages/center-client/src/graphql-guard.ts` | `mcpApp*` の 5 つの mutation が許可の一覧に無い |
| `packages/center/src/client-identity.ts` | Web の鍵も Desktop の鍵も `kind=desktop` で、Center は両者を区別できない |
| `packages/center/src/mcp-apps.ts` の `callTool` | `origin` は呼ぶ側の申告で、`USER` なら `visibility` を見ない |
| 同 `readResource` | 接続先の任意の URI を読む |
| 同 `cancel` / `close` | `appSessionId` を開いた利用者を確かめない |

このため、5 つの mutation を許可の一覧に足すだけでは、Web から接続先の任意の道具を呼べてしまう。

## 2. シーケンス

```mermaid
sequenceDiagram
  participant V as View（opaque origin）
  participant B as Web の画面（Host）
  participant W as Web backend
  participant C as Center
  participant M as MCP server
  B->>W: mcpAppOpen(settingsOnly: true)
  W->>W: Access の JWT、Origin、mutation の検査
  W->>C: 同じ要求 + 利用者の識別
  C->>M: tools/list、resources/read
  C->>C: 唯一の直接起動の道具かを検査し、利用者に固定した App session を作る
  C-->>B: appSessionId、HTML
  B->>W: GET /api/mcp-app-sandbox?csp=...
  W-->>B: proxy の page（CSP に sandbox を足す）
  B->>V: HTML
  B->>C: 直接起動の道具を引数なしで実行（W を経由）
  C->>C: 結果の resource_link を画面として紐付ける
  V->>B: tools/call、resources/read
  B->>C: 同じ App session で中継（W を経由）
  C->>C: 利用者、画面専用の道具、紐付いた画面かを検査
```

## 3. Sandbox

公開先を増やさず、Web と同じ host の `GET /api/mcp-app-sandbox` が、Desktop と同じ proxy の page を返す。page は opaque origin で動く。

- 応答の CSP に `sandbox allow-scripts` と `frame-ancestors 'self'` を足す。`allow-same-origin` は与えない。画面側の iframe の属性からも外す。
- `csp` の query は、画面側の `buildMcpAppCsp` が作る文と全体が一致する物だけを受ける。宣言の domain を読み取り、同じ builder で組み直して比べる。知らない directive、keyword、scheme、重複、順の違いは一致しないので、既定の制限に替える。
- Web では policy から `'self'` を除く。`'self'` は Web 自身を指し、Chromium では View が Web の file を script として読めた。
- App が `_meta.ui.csp` で Web 自身の host（それを含む `*.` も）を宣言しても、policy から除く。除かないと、opaque origin からでも要求が Web に届いた（応答は読めない）。比べる相手は要求の `Host` で、守りが `Origin` と比べるのと同じ値。読めない `Host` では宣言を全て捨てる。Web の config に公開 hostname の項目は無いので、それとの照合はしていない。
- 既存の守り（共有鍵、Access の JWT）の内側に置く。

仕様 2026-01-26 の「Sandbox proxy」との関係は次のとおり。

| 仕様 | この実装 |
|---|---|
| Host と Sandbox の origin は違う（MUST） | 満たす。Sandbox の origin は `null` |
| Sandbox は `allow-scripts` と `allow-same-origin` を持つ（MUST） | **`allow-same-origin` を満たさない**。同じ host で与えると View が Web の API を利用者の権限で呼べる |

この差で View は `localStorage`、`sessionStorage`、cookie、IndexedDB を使えない。View から出る要求の `Origin` は `null` になる。

Superbash の公開済みの最新版 v0.7.4（`4c394623b765ebc2e0c83ce0886f203073fc638f`）の `packages/superbash/mcp-app/` を読んだ。`register.js` と `settings.js`、同梱の SDK に、保存域、cookie、`fetch`、`XMLHttpRequest`、`WebSocket`、外の script・style の参照は無い。通信は全て Host との `postMessage` で、この App はこの差の影響を受けない。他の App は確かめていない。

同じ版の実物の page を、この Sandbox と本物の Center で動かした（Chromium と WebKit）。一覧、登録の画面、追加の入力、完了、一覧へ戻る、まで同意なしで通る。道具の宣言と URI は v0.7.4 の `src/mcp/apps.rs` の写し、道具の結果は合成で、Superbash の server は動かしていない。画面の URI は `ui://superbash/register` に `?command=` か `?step=` を付けた物だけで、`open_settings` の `resource_link` に全て紐付く。`register_tool` は model にも見せる道具なので Web では拒否するが、v0.7.4 の設定画面は使わない。

### 別 origin の専用 proxy との比較

| | 同じ host、opaque origin（試験版） | 別の hostname の専用 proxy |
|---|---|---|
| 仕様の MUST | `allow-same-origin` を満たさない | 両方を満たせる |
| View の保存域 | 使えない | 使える。全ての App が同じ origin を共有するので、App ごとに分けるなら hostname も分ける |
| 公開先 | 増えない | 1 つ増える |
| 認証 | 今の守りの内側 | page に秘密も API も無いので、認証の外に置く案と、Access の application を足す案が在る |

別の hostname で要る変更（実施していない）:

- Cloudflare: DNS の record と tunnel の Public Hostname を 1 つずつ。認証の内側に置くなら Access の application も 1 つ。
- nginx: その `server_name` の block を足し、proxy の page の `GET` だけを通す。`setup-root.sh` が受ける hostname は今 1 つだけ。
- Web: config に Sandbox の URL の項目を足し、画面へ渡す。page の `frame-ancestors` は Web の origin を名指しする。Web の API はその hostname では応じない様にする。
- Center と 4 章の境界は変わらない。画面側の `mcpAppSandboxSrc` は別 origin の URL を今も受ける。

既存の DNS、tunnel、nginx の仕組みで供給できる形だが、公開先と運用の変更が要る。Access の内側に置いた時、iframe の中で login の redirect が通るかは確かめていない。

### 測定

使い捨ての page で測った結果（2027-01-01、Playwright の Chromium と WebKit）:

| 確かめた事 | 結果 |
|---|---|
| `proxy-ready`、`resource-ready`、`ui/initialize` の往復 | 両方で通る。Host が見る `event.origin` は `null` |
| 親の document、`localStorage` | 両方で `SecurityError` |
| cookie | 読めない（Chromium は例外、WebKit は空） |
| `fetch` で Web の API を呼ぶ | 両方で失敗し、要求は届かない |
| 属性に `allow-same-origin` が残った時 | 応答の CSP が効き、origin は `null` のまま |

`PostMessageTransport` は origin でなく `event.source` で相手を確かめるので、bridge は変えない。

## 4. Center の境界

### 利用者の識別

- Web backend は、検証済みの Access の email の SHA-256（hex）を `x-bantou-web-subject` で Center へ送る。browser が付けた同名の header は届かない。
- Center はこの header の在る要求を、制限つきの要求として扱う。header は権限を減らすだけなので、鍵を持つ他の client が付けても得る物は無い。
- App session の持ち主は、鍵の識別と利用者の識別の組。5 つの操作のうち `mcpAppOpen` 以外は持ち主の一致を見る。合わなければ、存在を教えず `CLOSED`（`mcpAppCancel` と `mcpAppClose` は `false`）を返す。

### 古い Center

古い Center は header を無視するので、そのままでは制限なしで開く。`mcpAppOpen` に省略できる引数 `settingsOnly: Boolean` を足し、Web backend は値が literal の `true` でない open を拒否する。古い Center は知らない引数を検証で断るので、App は開かない。Desktop はこの引数を送らない。

### 制限つきの要求で通る物

| 操作 | 通る条件 |
|---|---|
| `mcpAppOpen` | `settingsOnly: true` で、許可された直接起動の道具が接続に 1 つだけ在り、それを指す |
| `mcpAppCallTool` | 直接起動の道具を引数なし（または空の object）で呼ぶ。または `VIEW` で、`visibility` が `["app"]` だけで、`uiResourceUri` が紐付いた画面の道具を呼ぶ |
| `mcpAppReadResource` | 紐付いた画面の URI |
| `mcpAppCancel` / `mcpAppClose` | 自分の App session |

- 紐付いた画面は、直接起動の道具の `uiResourceUri` と、Center が中継した直接起動の成功の結果に在る `resource_link`。比べ方は ADR 0001 と同じ（query を除いた全体の一致）。View の申告や、他の道具の結果からは紐付かない。
- 利用者の識別が不正な要求は、header が無い物とは扱わず、`mcpAppOpen` は `FORBIDDEN`、他は `CLOSED` か `false` にする。
- 上以外は、同意の有無に関わらず `FORBIDDEN`。Desktop なら同意して呼べる道具（`visibility` に `"model"` を含む物）も Web では呼べない。
- `settingsOnly: true` で利用者の識別が無い要求は `FORBIDDEN`。

### 同時に開ける数

上限は全体で 8 つのまま（親の契約 5 章 7）。上限に達した時に閉じる物だけを、開く側で分ける。

| 開く側 | 閉じる物 |
|---|---|
| Web の利用者 | 自分の最も古い App session。無ければ何も閉じず、容量の error（`OPERATION_FAILED`）で断る |
| Desktop | 今までどおり、持ち主を問わず最も古い物。Web の利用者の物も閉じ得る |

Desktop の側を変えないのは、Web の物を除くと、Web の利用者が 8 つ開いた時に Desktop が開けなくなるため。失敗する open は、自分の物も閉じない。

## 5. 残る制限

- Web の利用者や Desktop が 8 つを使っている間、App を 1 つも開いていない Web の利用者は開けない。閉じるか、無操作の期限（10 分）で空く。
- `mcpAppTools`（道具の一覧）は query なので、今までどおり Web からも読める。

## 6. 確かめていない事

- 本物の Superbash の server との結合（3 章の確認は page だけが実物）。
- 実際のスマートフォン、iOS Safari、Cloudflare Access の内側での表示と GitHub の認可（Superbash #214 で確認）。
