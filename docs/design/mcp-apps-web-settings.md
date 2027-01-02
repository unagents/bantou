# Web の設定画面から設定用の MCP App を開く（#290）

[mcp-apps-host.md](./mcp-apps-host.md)（以下「親の契約」）の API と Host を使い、Web では接続の「設定」ボタンから開く App だけを動かす。Desktop の動作は変えない。認証用の page の中継は #286 が扱う。

> [!IMPORTANT]
> Sandbox は仕様 2026-01-26 のとおり、Web と別の origin に置く。今の方針は、同じ host の別の port（2027-01-01、利用者の判断）。**配信側の設定を変えるまで使えない**（3 章の「配信の条件」）。この形では、App は `localStorage` や cookie などの保存域を使えない。実環境には適用していない。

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
  participant V as View（Sandbox の origin）
  participant B as Web の画面（Host）
  participant W as Web backend
  participant S as Sandbox の待ち受け
  participant C as Center
  participant M as MCP server
  B->>W: mcpAppOpen(settingsOnly: true)
  W->>W: Access の JWT、Origin、mutation の検査
  W->>C: 同じ要求 + 利用者の識別
  C->>M: tools/list、resources/read
  C->>C: 唯一の直接起動の道具かを検査し、利用者に固定した App session を作る
  C-->>B: appSessionId、HTML
  B->>W: GET /api/mcp-app-sandbox
  W-->>B: Sandbox の URL
  B->>S: iframe で GET（csp の query）
  S-->>B: proxy の page（CSP、親と自分の origin）
  B->>V: HTML
  B->>C: 直接起動の道具を引数なしで実行（W を経由）
  C->>C: 結果の resource_link を画面として紐付ける
  V->>B: tools/call、resources/read
  B->>C: 同じ App session で中継（W を経由）
  C->>C: 利用者、画面専用の道具、紐付いた画面かを検査
```

## 3. Sandbox

Web とは別の origin の page（proxy）が、その中の iframe で View を動かす。page は Desktop と同じ `packages/ui/mcp-app/sandbox-proxy.html`。外側の iframe の属性は仕様のとおり `allow-scripts allow-same-origin`。

| 仕様 2026-01-26（MUST） | この実装 |
|---|---|
| Host と Sandbox の origin は違う | 設定で決める。同じ origin は、設定の検査と画面の両方で拒否する |
| Sandbox は `allow-scripts` と `allow-same-origin` を持つ | 満たす（外側の iframe） |

- **配る物**: Cloudflare の Worker（採用）か、bantou-web と同じ process の別の port。page、CSP、答える条件は、どちらも `server/utils/mcp-app-sandbox-page.ts` で決まる。守り、API、画面の file は無い。答えるのは設定の path への `GET` と `HEAD` だけで、host 名も照合する。cookie と `Authorization` は読まず、log にも出さない。
- **設定**: config の `mcpAppSandbox`（`url`、`parentOrigin` と、`port` か `external: true`）。`external` は Worker が配る時に書き、bantou-web は待ち受けない。設定が無い時、待ち受けられない時、`parentOrigin` 以外で開いた画面では、App を表示しない。同じ origin や opaque origin で代わりに開く道は無い。
- **埋め込み**: `frame-ancestors` は `parentOrigin` だけ。
- **CSP**: query は、画面側の `buildMcpAppCsp` が作る文と全体が一致する物だけを受け、違う時、重複や他の項目が在る時、長すぎる時は既定の制限にする。App が宣言した source のうち、`parentOrigin` の host を指す物は port を問わず除く。`'self'` も除く。tunnel と Access は port を分けないので、Sandbox の port の他の path は Web に届き得るため。
- **内側の iframe**: Web と host 名が同じ（port だけ違う）時は、`allow-scripts allow-forms` に固定し、View を opaque origin で動かす。仕様は、内側の `sandbox` を Host が決める事を認めている（`sandbox-resource-ready` の `sandbox`）。server が設定から決めて page に書くので、message では緩められない。host 名が違う時と Desktop は、今までどおり `allow-same-origin` を含む。
- **View との message**: 内側が opaque の時、window と origin（`null`）では、iframe が移った先の文書を見分けられない。page は View の HTML の先頭に短い script を置き、最初の文書が作った `MessagePort` を 1 つだけ受け取る。受け取りは一度だけで、page ごとの使い捨ての値で最初の文書の物と確かめる。page から window へ port を送る事は無い。以後の中継は port だけで行い（View へ送る物と、View から受ける物の 2 本）、JSON-RPC 2.0 の形の物だけを通す。port は文書に結び付くので、移った先の文書は 1 件も送れず、受け取れない。View からは `window.parent` が port に見え、公式の SDK はそのまま動く。1 つの page は 1 つの View だけを動かす。
- **移動先の読み込み**: App が宣言していない origin への移動は、page の CSP の `frame-src` で読み込まれない。`frameDomains` に宣言した origin へは移れるが、上のとおり中継されない。
- **message の照合**: 画面は、iframe の window で、かつ Sandbox の origin からの message だけを受け、送り先もその origin に限る。page は、親の window で、かつ `parentOrigin` からの message だけを受け、送り先も限る。
- **port が落ちた時**: page は自分の origin を設定と比べ、違えば何もしない。Access が port を落として Web の origin へ redirect しても、View は親の origin では動かない。

配信の手順は `docs/ops/web-setup/mcp-app-sandbox.md`。認証の外に置く。page は秘密も利用者の情報も持たず、`frame-ancestors` で Web だけが埋め込める。Access の login page は `X-Frame-Options: DENY` と `frame-ancestors 'none'` を返すので（2027-01-01 に実測）、内側に置くと login が要る時に iframe の中で進めない。

### 配信の条件（Cloudflare）

| 確かめた事 | 根拠 |
|---|---|
| 8443 は Cloudflare が中継する HTTPS の port | [Network ports](https://developers.cloudflare.com/fundamentals/reference/network-ports/)。実測でも応答する |
| 8443 も今は Access の login へ送られる | 実測（302） |
| Access は port を区別せず、要求の port を外して既定の port へ redirect する | [Application paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) |
| 特定の path だけを認証の外に出せる（public path override） | 同じ頁 |
| tunnel の規則の照合は hostname と path。port の記載は無い | [Configuration file](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/) |

override した path で port が保たれるかは文書に無いが、2027-01-01 に一時の Worker と override で測り、成立した（maintainer の実測。設定は撤収済み）。`/mcp-app-sandbox/index.html` の完全一致の override で、443 と 8443 のどちらも `GET` と `HEAD` が 200、`POST` が 405、root・隣の path・API は login へ 302。query 付きは、route の末尾に `*` が無い時に 403 だった。末尾に `*` を付けた形は、実環境では未確認。

### cookie

cookie は port で分かれない。内側に `allow-same-origin` を与えた時、合成の cookie で、同じ host の別の port の View から次の事ができた（2027-01-01）。

| 親の `CF_Authorization` | 読む | 上書き・削除 | `Path=/api` で同名を足す | cookie を 400 個足す |
|---|---|---|---|---|
| HttpOnly なし | できた | できた | できた | Chromium は本物が消えた。WebKit は残った |
| HttpOnly あり | できない | できない | **できた**。親の `/api` への要求で、本物より前に送られた | 同じ |

このため、host 名が同じ時は内側を opaque origin にする。その時は、HttpOnly の有無に関わらず、上の操作はどれも親の cookie に影響しない（両方の browser で試験あり）。

- HttpOnly は、この対策が破れた時の備えとして勧める。[Access の文書](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/)では、新しい application の既定は off。実際の値は確かめていない。
- `CF_AppSession` は `HttpOnly`、`Path=/`、`Domain` なし（実測）。Web 自身は cookie を使わない。
- 別の hostname では、内側は `allow-same-origin` を持つ。親の cookie に `Domain` が無い限り、読み書きは起きない。

### App の保存域

host 名が同じ時、App は `localStorage`、`sessionStorage`、IndexedDB、cookie を使えない。使おうとすると例外になる。App から出る要求の `Origin` は `null`。保存域に頼る App をこの形で動かす方法は無く、別の hostname が要る。

### CSRF

- View からの送信は、CSP の `connect-src` と、外側の iframe に `allow-forms` が無い事で止まる。
- Web の守りは、変更系の要求の `Origin` を `Host` と比べる。`mcpAppSandbox` の設定が在る Web では、`parentOrigin` との完全一致も要る。Sandbox の port の他の path から Web に届き、`Host` に port が残っていても、403 になる（試験あり）。
- その Web では、`parentOrigin` 以外の住所（LAN の名前など）で開いた画面からの変更も 403 になる。設定が無い Web は変わらない。

### 確かめた App

Superbash v0.7.4（`4c394623b765ebc2e0c83ce0886f203073fc638f`）の実物の page を、この Sandbox と本物の Center で動かした（Chromium と WebKit）。一覧、登録の画面、追加の入力、完了、一覧へ戻る、まで同意なしで通る。道具の宣言と URI は v0.7.4 の `src/mcp/apps.rs` の写し、道具の結果は合成で、Superbash の server は動かしていない。画面の URI は `ui://superbash/register` に `?command=` か `?step=` を付けた物だけで、`open_settings` の `resource_link` に全て紐付く。`register_tool` は model にも見せる道具なので Web では拒否するが、v0.7.4 の設定画面は使わない。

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
| `mcpAppAuthPage` | 自分の App session で、中継した道具の結果に在った form の URL。1 つの URL に 1 回だけ（[mcp-auth-relay.md](./mcp-auth-relay.md)） |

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

### 登録から認証の form へ

Web の設定 App で利用者が登録を押すと、確認を挟まず、同じ tab で認証の form へ移る。App は今までどおり標準の `ui/open-link` で form の URL を渡すだけで、画面は次を全て満たす時だけ確認を省く。

1. 接続の「設定」ボタンから開いた App の**中を利用者が押し**、その直後に、画面専用の道具（4 章）が 1 つ呼ばれた。
2. その呼び出しが 30 秒以内に成功し、結果の `structuredContent` に、開こうとする URL その物が在った。
3. 結果から 5 秒以内の、最初の `ui/open-link` である。1 回の押下で 1 回だけ使える。失敗、`isError`、取消、次の道具の呼び出し、別の link、画面を閉じた時に無くなる。4 の答えを待つ間に別の操作が在った時と、答えが 5 秒の期限を過ぎた時も、移らない。
4. Center の `mcpAppAuthPage` が、その URL に対する Web 自身の中継の path を返した。Center が見る条件は [mcp-auth-relay.md](./mcp-auth-relay.md)。
5. 返った path が、中継の form の形（`/api/mcp-auth/.../credential/form/<英数字>`）に一致する。

1 つでも欠ければ、今までの URL の確認を出す。普通の外部リンク、任意の URL、`model` にも見せる道具の同意、Desktop は変わらない。古い Center では 4 が失敗するので、確認が出る。

App の中の押下かどうかは、Sandbox の page が決める。

- **数え方**: page が View の HTML の先頭に置く script（3 章）が、利用者の押下だけを 1 回ずつ数える。指とマウスは `pointerup`（主の button と 1 本目の指だけ。右や中の button、2 本目の指は数えない）、key は Enter と空白の最初の `keydown` で、どれも browser が本物と印を付けた物（`isTrusted`）に限る。`click` は使わない。key を押し続けると、本物の印の付いた物が何度も出るため。
- **伝え方**: 押下と View の要求は、View の script が届かない `MessagePort` で page へ送る。View は同じ realm で動き、組み込みの関数を全て差し替えられるので、この port では event を受けず、使う関数は View の script より先に取っておく。
- **知らせ**: 親の画面の押下（「設定」ボタンなど）は、View の文書にも、別の origin の page の `navigator.userActivation` にも現れない。page は、5 秒以内の押下と印の両方が在る時だけ、中継する `tools/call` の前に、その要求の id と押下の番号を画面へ知らせる（`ui/notifications/sandbox-user-activation`）。View が同じ形の message を送っても、page が捨てる。
- **使い方**: 画面は、Sandbox の window と origin からの知らせだけを受け、1 秒以内に届いた同じ id の呼び出しにだけ使う。1 つの番号で数える呼び出しは、道具や結果に関わらず 1 つだけ。2 つ目は押下として数えない。別の押下なら、間が短くても数える。番号の無い知らせ（前の版の page）は使わない。
- 押下から呼び出しまでの間に画面を読んでもよいが、約 5 秒を過ぎると確認が出る。読み上げの機能などが `click` だけを起こす時も、確認が出る。

この知らせを使うのは、Sandbox の host 名が Web と同じ時（View が opaque origin で動く時）だけである。host 名が違う時は、View が Sandbox の page と同じ origin になり、page の名で知らせを偽れるので、今までの確認を出す。

この知らせは Sandbox の page の変更なので、**Worker の artifact の作り直しと再配備が要る**。前の page のままでは 1 が成り立たず、今までの確認が出る。

- App が渡す URL が端末の loopback の住所でも、移る先は Web の中継になる。画面と log に元の URL を出さない。
- form へ移ると決めた後は、page が来るまで、App からの道具の呼び出しを Center へ送らずに断る。App が自動で状態を読むと、Center にはそれが次の操作になり、この form のために渡した物が消えるため。利用者が App の中を新しく押した時、画面の側から道具を実行した時、60 秒を過ぎた時は、断るのをやめる。画面を読む事、普通の link、画面を閉じる事は変わらない。
- 新しい tab は使わない。server の答えを待った後に開く tab は、browser が止める事が在る。
- 移ると App は画面から消える。provider から戻った後の完了は、MCP server の側で決まる。provider のログインと同意は今までどおり要る。

## 5. 残る制限

- Web の利用者や Desktop が 8 つを使っている間、App を 1 つも開いていない Web の利用者は開けない。閉じるか、無操作の期限（10 分）で空く。
- `mcpAppTools`（道具の一覧）は query なので、今までどおり Web からも読める。

## 6. 確かめていない事

- 本物の Superbash の server との結合（3 章の確認は page だけが実物）。
- 3 章の「配信の条件」と「cookie」で、確かめていないと書いた事。
- 実際のスマートフォン、iOS Safari、Cloudflare Access の内側での表示と GitHub の認可（Superbash #214 で確認）。
