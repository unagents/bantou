# report: openspec-mcp の指定方法に合わせる

## 結果: 完了

## 新しい指定方法の根拠
openspec-mcp の gitea には届かなかった為、手元の写し（/opt/bantou-server/openspec-mcp-cap/origin、読むだけ）を使った。df416e7 は在り、その後の 4daff89（9.3.0 "support schemaSource connection URL discovery"）が新方式。
- README.md:57-68（4daff89 時点）: 接続 URL `http://host/mcp?schemaSource=<schema を出す MCP server の URL>`。`schemaSource` は 1 個だけ、他の query 併用不可、URL 内の認証情報・fragment 不可、値は encodeURIComponent / searchParams.set。
- README.md:65: 認証 header が要る時だけ従来の `x-schema-discovery` を使う。両方式の同時指定はエラー。
- README.md:34: schemas tool は schemaSource query か x-schema-discovery header のどちらか（両方はエラー）。
- 実装: src/mapping/schema-discovery.ts:238（searchParams.getAll('schemaSource')）、:249（他の query はエラー）。
- `x-schema-discovery` = 取得先 MCP server の設定 JSON `{"type":"http","url":…,"headers":{…}}` を載せる header（docs/schema-discovery-protocol.md:28）。今は「認証 header が要る時の代替」であり、bantou（protocol 2.2.0 以降、schema に Authorization 無し）では要らない。

## 変更（branch fix/openspec-mcp-spec）
- packages/server/server/utils/bantou/worker.ts:141-148: `x-schema-discovery` header の自動付与を削除。openspec の url に `?schemaSource=<schema.url>` を付ける（`withSchemaSource`、同 :235-240）。headers は付けない。
- packages/server/test/server/utils/bantou/worker.test.ts（193-230 付近の 2 test）: URL の query 検証、header 無し・mcpConfig に x-schema-discovery が無い事の検証に直した。
- packages/server/README.md:78（openspecUrl の説明）、:95（旧 header の記述を新方式に置換）。
- docs/protocol.md:151。

## 検索
`x-schema-discovery`・`schema-discovery`・`openspec`（大小無視、node_modules・.git 除く、リポ全体）。openspec-mcp を MCP server として生成する箇所は worker.ts の 1 箇所のみ（center・plugin・設定の雛形に無し）。docs/design/guardrail-schema-server.md は「プロトコル待ち」の設計書で、header 名の記述が歴史的に在るが未変更（範囲外。要なら別途更新）。

## test
packages/protocol を build 後、packages/server で `npm test`: 318 pass / 0 fail。

## 判断・注意
- 旧 center（2.1.0、schema に headers.Authorization）の launch でも headers は openspec に渡さない（ユーザー指示「header 自動付与の削除」に従った）。旧 center の /mcp/schemas が Authorization を要求する場合、取得は失敗する。
- config の `openspecUrl` に既に query が在ると openspec-mcp はエラーにする（README に「query は付けない」と明記）。`schemaSource` だけ上書きする。
- gitea 本体は未確認（写しが最新かは 4daff89 が df416e7 以降である事のみ確認）。
- worktree に bun install と packages/protocol の build を行った（node_modules・dist は gitignore 対象）。
