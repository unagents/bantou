# MCP Apps Host（設定画面からサーバー提供 UI を使う）

親 issue #183（MCA-A）。子は #185（MCA-B、Center）と #184（MCA-C、UI・Desktop）。この文書は親が固定する接合契約で、子は編集しない。変更が要る時は親へ連絡する。2026-12-25 作成。

## 1. 適用する仕様と SDK

| 項目 | 固定値 |
|---|---|
| 仕様 | SEP-1865 MCP Apps、`modelcontextprotocol/ext-apps` の `specification/2026-01-26/apps.mdx`（blob `43fef209d449c5456808ec82da8fb012c3b9b678`、1768 行、sha256 `ee452a7d1b9b7fb900acfeb4d6932d3963375b0f3f37d196a4b93eb80312af0e`）。`draft` は使わない |
| 拡張 ID | `io.modelcontextprotocol/ui` |
| UI resource | URI は `ui://`、mimeType は `text/html;profile=mcp-app` だけ |
| Host SDK | `@modelcontextprotocol/ext-apps` `1.7.5`（完全一致で固定。integrity `sha512-TjPH2S2y5UEGKhmI6+XGFuqfqOV4ppe1x6DA3txnUaEWkgtA4G5vo14jGKFZmegdkZ1H4QMLyujLvoU1BEdnAg==`）。使う入口は `./app-bridge` |
| MCP SDK | Center の既存の固定 `@modelcontextprotocol/sdk` `1.32.2` のまま |

- ext-apps `2.x` は peer が `@modelcontextprotocol/core`・`client`・`server` の `^2.0.0` で、Center の SDK 1.x と合わないので採らない。`1.7.5` の peer は `@modelcontextprotocol/sdk ^1.29.0` と `zod ^3.25.0 || ^4.0.0`。
- 未確認: SDK 1.32.2 の `ClientCapabilities` が `extensions` をそのまま通すか（B が最初に確かめ、通らなければ実装前に親へ連絡する）。`./app-bridge` を `packages/ui` の bundle に入れた時の依存と大きさ（C が最初に確かめる）。

## 2. 責務

- Center（B）: 登録済みの接続への接続、capability の申告、`tools/list` の metadata の取得、`resources/read` と `tools/call` の仲介、認可、接続の寿命。
- UI・Desktop（C）: 一覧と選択の画面、汎用の Host（sandbox、CSP、View との JSON-RPC）、同意の表示、閉じた時の破棄。
- UI は MCP サーバーへ直接つながない。接続の URL・header・env・鍵は UI にも View にも渡さない。
- サーバーごとの分岐（名前・URL・道具名での特別扱い）を Center にも UI にも書かない。

## 3. 対象の接続と transport

接続は既存の解決（`effectiveRaw(data, session)`）の結果をそのまま使う。設定の形（共通／session の上書き、旧形式と普通の MCP の設定）は変えない。

| 設定の形 | 扱い |
|---|---|
| 旧形式 `transport: "http"` | 対象。Center から Streamable HTTP で接続（`mcp-probe.ts` と同じ header の組み立て） |
| 普通の設定 `type: "http"` | 対象。Center から Streamable HTTP で接続 |
| 普通の設定 `type: "sse"` | 初版は対象外。`unsupported-transport` を返す |
| 普通の設定 stdio（`command`） | 対象外。`unsupported-transport` を返す。設定画面の操作で Center の host に process を起動する経路を新設しないため |

対象外の接続も、一覧には名前と `unsupported-transport` を出し、既存の設定・利用はそのまま続く。

## 4. 接続の識別

```
McpAppTarget { session: String  # 省略 = Center 共通の設定画面。指定 = その session の実効の接続
               name: String! }  # 接続名（mcpServers / mcpConnections の key）
```

- Center は応答ごとに `configHash`（その時の実効の設定の hash。値そのものは含まない）を返す。
- `appSessionId` は Center が発行する推測できない ID。1 つの `appSessionId` は 1 つの接続（target と configHash）に固定で、別の接続の道具・resource には届かない。
- 設定が変わって `configHash` が合わなくなった `appSessionId` は `stale` で拒否する。

## 5. Center の API（GraphQL。既存の設定の query / mutation と同じ認証）

新しい HTTP の経路・公開 proxy は作らない。名前と形は次で固定する。

```graphql
enum McpAppStatus {
  OK UNREACHABLE TIMEOUT AUTH NOT_FOUND PROTOCOL CONFIG_ERROR   # 既存の ProbeKind と同じ意味
  UNSUPPORTED_TRANSPORT NO_UI INVALID_URI INVALID_RESOURCE
  FORBIDDEN STALE CLOSED TOO_LARGE CANCELLED
}
enum McpAppCallOrigin { USER VIEW }
input McpAppTargetInput { session: String, name: String! }

type McpAppTool {
  name: String!
  title: String
  description: String
  inputSchema: JSON
  uiResourceUri: String        # _meta.ui.resourceUri。無ければ非推奨の _meta["ui/resourceUri"]
  visibility: [String!]!       # "model" / "app"。省略時は両方
  allowed: Boolean!            # 既存の tools.allow / deny を通るか
  globalEntrypoint: Boolean!   # _meta.ui.resourceUri と _meta.ui.entrypoints の type=global の両方が有る（直接起動の宣言、#261）
}
type McpAppToolsResult {
  status: McpAppStatus!
  httpStatus: Int
  serverName: String
  serverVersion: String
  configHash: String!
  tools: [McpAppTool!]!
}
type McpAppResource {
  uri: String!
  mimeType: String!
  html: String!                # text、または blob を復号した物
  meta: JSON                   # resource の _meta.ui（csp / permissions / domain / prefersBorder）をそのまま
}
type McpAppOpenResult { status: McpAppStatus!, appSessionId: ID, configHash: String!, tool: McpAppTool, resource: McpAppResource }
type McpAppCallResult { status: McpAppStatus!, result: JSON }   # result は CallToolResult（content / structuredContent / isError / _meta）
type McpAppReadResult { status: McpAppStatus!, result: JSON }   # result は ReadResourceResult

extend type Query    { mcpAppTools(target: McpAppTargetInput!): McpAppToolsResult! }
extend type Mutation {
  mcpAppOpen(target: McpAppTargetInput!, toolName: String!): McpAppOpenResult!
  mcpAppCallTool(appSessionId: ID!, callId: ID!, name: String!, arguments: JSON, origin: McpAppCallOrigin!): McpAppCallResult!
  mcpAppReadResource(appSessionId: ID!, uri: String!): McpAppReadResult!
  mcpAppCancel(appSessionId: ID!, callId: ID!): Boolean!
  mcpAppClose(appSessionId: ID!): Boolean!
}
```

動作の規則:

1. `mcpAppTools` は `initialize` と `tools/list`（ページを辿る）だけを行う。道具は呼ばない。`initialize` の `capabilities.extensions["io.modelcontextprotocol/ui"]` に `{ mimeTypes: ["text/html;profile=mcp-app"] }` を申告する。
2. UI の有無は道具の `uiResourceUri` で判定する。独自の JSON は要求しない。`uiResourceUri` が無い道具もそのまま一覧に出す。
3. `mcpAppOpen` は接続を開き、`resources/read` でその道具の `uiResourceUri` を読むだけ。道具は呼ばない。
   - `ui://` で始まらない → `INVALID_URI`。mimeType が違う、`text` も `blob` も無い → `INVALID_RESOURCE`。`uiResourceUri` が無い → `NO_UI`。`allowed` が false → `FORBIDDEN`。
4. `mcpAppCallTool` は `appSessionId` の接続にだけ `tools/call` を送る。
   - 既存の `tools.allow` / `deny` を通らない道具 → `FORBIDDEN`。
   - `origin: VIEW` で、道具の `visibility` に `"app"` が無い → `FORBIDDEN`（仕様 401 行）。
   - `tools/list` に無い名前 → `NOT_FOUND`。
5. `mcpAppReadResource` は同じ接続への `resources/read` だけ。
6. `mcpAppCancel` は進行中の `callId` に `notifications/cancelled` を送り、その呼び出しは `CANCELLED` で返る。
7. `mcpAppClose`、Center の終了、無操作の期限（初期値 10 分）で接続を閉じる。閉じた後の `appSessionId` は `CLOSED`。同時に開ける数の上限（初期値 8）を超える open は古い物から閉じる。
8. 大きさの上限（初期値）: `html` 4 MiB、`result` 1 MiB。超えたら `TOO_LARGE`。
9. 失敗の応答には先の error の文・URL・header・鍵を含めない（`mcp-probe.ts` と同じ）。log には接続名・道具名・status だけを出す。

## 6. Host（UI）の規則

- 表示は仕様の Sandbox proxy（470〜487 行）に従う 2 重の iframe。Host と Sandbox の origin は別にする。CSP は resource の `_meta.ui.csp` から組み立て、省略時は仕様の Restrictive Default（272〜286 行）をそのまま使う。宣言の無い domain は許さない。
- `_meta.ui.permissions` は初版では付与しない（`allow` 属性を付けない）。
- 設定画面を開く・一覧を見る・UI を開くだけでは道具を呼ばない。道具の実行は、利用者が引数を確かめて実行を押した時（`origin: USER`）と、View からの `tools/call`（`origin: VIEW`）だけ。
- 利用者の実行の順: Host → View `ui/notifications/tool-input` → `mcpAppCallTool` → Host → View `ui/notifications/tool-result`（中止は `ui/notifications/tool-cancelled`）。`tool-input-partial` は送らない。
- View からの `tools/call` は、その `appSessionId` で道具ごとに最初の 1 回、利用者の同意を取る。同意は保存しない（閉じたら消える）。例外は次の「設定画面として開いた App」だけ。
- 設定画面として開いた App（#274、理由は `docs/adr/0001-settings-app-steps-without-consent.md`）: 利用者が接続の「設定」ボタンで開き、一覧の `configHash` と直接起動の宣言が open の応答と合った App では、次の `tools/call` に同意を取らない。効くのはその `appSessionId` だけで、`origin` は `VIEW` のまま送る。
  - 画面専用の道具: ボタンを押した時の一覧に在り、`allowed` が true、`visibility` が `["app"]` だけで、`uiResourceUri`（query を除く）がこの App に紐付いた画面と同じ物。紐付く画面は、直接起動の道具が宣言した `uiResourceUri` と、Host 自身がその道具を `origin: USER` で呼んだ成功の結果の `content` に在る、標準の `resource_link` の `uri`。どちらも `ui://<名前>/<path>` の形だけを受け（fragment 付きは不正）、全体の一致で比べる（前方一致はしない）。View の `tools/call` の結果と、View が `resources/read` で読んだ画面からは紐付かない。
  - 一覧へ戻る操作: 直接起動の道具そのものを、引数なしで呼び直す時。
  - 上以外の道具の同意、`FORBIDDEN` / `STALE` / `CLOSED` の扱い、取消、`ui/open-link` と `auth-webview/open` の同意は変わらない（Web の認証用の form だけは、下の表の例外）。
- View → Host の扱い:

| method | 扱い |
|---|---|
| `ui/initialize` / `ui/notifications/initialized` / `ping` | 応じる。hostContext に接続の設定・鍵・session の中身を入れない。#269: hostContext には画面のテーマを標準の `theme`（`light` / `dark`）と `styles.variables` で入れる。色だけで、既存の `--color-cork-*` のうち 12 個を標準の key へ対応させる（対応表は `packages/ui/api/mcp-app-theme.ts`。`--color-cork-accent-hover` は対応する標準の key が無いので送らない）。bantou 独自の key は足さない。画面のテーマが変わったら `ui/notifications/host-context-changed` で変わった key だけを送る |
| `tools/call` | 同意の後 `mcpAppCallTool(origin: VIEW)`。設定画面として開いた App の例外は上のとおり（#274） |
| `resources/read` | `mcpAppReadResource` |
| `ui/open-link` | `http:` / `https:` だけ（userinfo 付きと 2048 字超は不可）。毎回 URL を見せて同意を取り、常に既定の browser で開く。認可用の窓へは行かない。例外は 1 つ: Web の設定用の App が、登録済みの接続の認証用の form を開く時は、同意を取らずに中継の page へ移る（#286 の T5、[mcp-auth-relay.md](mcp-auth-relay.md) 6 章） |
| `auth-webview/open`（拡張） | params `{ id, url }`、成功の result `{}`。Desktop の Host は hostCapabilities の `experimental["auth-webview"].available` で使えるかを常に示す。Web の Host は key を示さず、View は標準の `ui/open-link` を使える（#286、[mcp-auth-relay.md](mcp-auth-relay.md)）。認可用の窓が無い shell では同意を出さずに error を返し、既定の browser へは代替しない。url の検査は `ui/open-link` と同じ。同意の後、bantou の認可用の窓（main とは別の窓、Tauri の command 無し、cookie / storage は main と分ける）で開く。同意の拒否と窓の失敗は error で、既定の browser へは代替しない。`id` は View が付ける不透明な文字列（空は不可）で、Host は View ごとに最新の `id` だけを覚える。新しい open は同じ View の前の窓を閉じてから開く。認可用の窓は app 全体で 1 つだけで、別の View の窓が在る間の open は error。View へ窓の label は返さない |
| `auth-webview/close`（拡張） | params `{ id }`、result `{}`。`id` が最新の open の `id` と一致する時だけ閉じる（同意待ち・開く途中ならその open を取り消す）。古い `id`・未知の `id`・二重の close は何もせず成功。Host は道具の結果の status を閉じる判断に使わない。teardown・panel の終了・要求の終わり（完了・取消・失敗）では `id` に関係なく閉じ、その後の open は拒否する |
| `ui/notifications/size-changed` | 高さだけ、上限つきで反映 |
| `ui/request-display-mode` | `inline` だけ |
| `ui/message` / `ui/update-model-context` | 設定画面には会話が無いので hostCapabilities に載せず、error を返す |
| `notifications/message` | 開発時の表示だけ。Center へ送らない |
| その他 | error を返す |

- 閉じる時は `ui/resource-teardown` を送ってから iframe を捨て、`mcpAppClose` を呼ぶ。

## 7. 一覧の表示の区別

接続ごとに次を区別して出す: 取得できた（道具ごとに UI 有り／無し、許可外）、`UNSUPPORTED_TRANSPORT`、接続できない（`UNREACHABLE` / `TIMEOUT` / `NOT_FOUND`）、認証の失敗（`AUTH` / `CONFIG_ERROR`）、応答が不正（`PROTOCOL`）。

## 8. file の担当

| 担当 | 場所 |
|---|---|
| 親（子は編集しない） | この文書、`packages/center/test/fixtures/mcp-apps/`（契約の fixture） |
| B（#185、`feature/185-mcp-apps-center`） | `packages/center/src` の MCP Apps の module、`graphql/` の該当の追加、`packages/center/test`、独立の fixture MCP server |
| C（#184、`feature/184-mcp-apps-ui`） | `packages/ui`（components / composables / api / types / test / e2e）、`packages/desktop` の Host の接合 |

子の PR は親 branch `feature/183-mcp-apps-host` 宛。develop への PR は親だけが出す。

### 契約の fixture

`packages/center/test/fixtures/mcp-apps/contract.json` に、5 章の API の応答の例（`tools` / `open` / `call` / `read` / `cancel` / `close`）を置く。

- C は Center の本実装を待たず、この file の応答を GraphQL の mock として使う（`packages/ui/test` から相対 path で読む）。
- B の独立の fixture MCP server は、`tools.ok` と同じ道具（`show_counter` / `increment` / `model_only` / `plain_echo` / `denied_ui` / `bad_uri` / `bad_mime`）と `ui://fixture-apps/counter.html` を出し、Center を通した応答がこの file の `status` と形に合う事を試験する。`denied_ui` は接続の `tools.deny` で許可外にする。`configHash` と `appSessionId` の値は例で、一致は求めない。
- `open.ok.resource.html` は仕様の View の最小の例（`ui/initialize`、`ui/notifications/tool-result` の表示、View からの `tools/call`、`ui/open-link`、`ui/resource-teardown` への応答）。
- 応答の形を変える必要が出たら、子は file を直さず親へ連絡する。

## 9. 未決（実装の前に親へ連絡する事）

1. Desktop（Tauri）と Web で、Host と別 origin の Sandbox をどう用意するか（C が案を出し、親が決める）。
2. `type: "sse"` を対象に入れるか（初版は対象外）。
3. 上限と期限の初期値（5 章 7・8）。
4. `extensions` の申告が SDK 1.32.2 で通るか（1 章）。
