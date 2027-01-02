/** GraphQL schema: MCP Apps（docs/design/mcp-apps-host.md 5 章。名前と形は親 #183 が固定）。resolver は resolvers/mcp-apps.ts。 */
export const mcpAppsTypeDefs = /* GraphQL */ `
  """ MCP Apps の操作の結果。OK〜CONFIG_ERROR は接続の確認（ProbeKind）と同じ意味。先の error の文・URL・header・鍵は返さない。 """
  enum McpAppStatus {
    OK UNREACHABLE TIMEOUT AUTH NOT_FOUND PROTOCOL CONFIG_ERROR
    UNSUPPORTED_TRANSPORT NO_UI INVALID_URI INVALID_RESOURCE
    FORBIDDEN STALE CLOSED TOO_LARGE CANCELLED
  }
  """ 道具の呼び出しの起点。USER = 利用者が実行を押した、VIEW = View からの tools/call。 """
  enum McpAppCallOrigin { USER VIEW }
  """ 登録済みの接続。session を省くと center 共通、指定するとその session から見える接続。 """
  input McpAppTargetInput { session: String, name: String! }

  type McpAppTool {
    name: String!
    title: String
    description: String
    inputSchema: JSON
    """ _meta.ui.resourceUri。無ければ非推奨の _meta["ui/resourceUri"]。UI の無い道具は null。 """
    uiResourceUri: String
    """ "model" / "app"。省略時は両方。 """
    visibility: [String!]!
    """ 既存の tools.allow / deny を通るか。 """
    allowed: Boolean!
    """ 直接起動の宣言（_meta.ui.resourceUri と _meta.ui.entrypoints の type=global の両方）が有るか。 """
    globalEntrypoint: Boolean!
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
    """ text、または blob を復号した物。 """
    html: String!
    """ resource の _meta.ui（csp / permissions / domain / prefersBorder）をそのまま。 """
    meta: JSON
  }
  type McpAppOpenResult { status: McpAppStatus!, appSessionId: ID, configHash: String!, tool: McpAppTool, resource: McpAppResource }
  """ result は CallToolResult（content / structuredContent / isError / _meta）。 """
  type McpAppCallResult { status: McpAppStatus!, result: JSON }
  """ result は ReadResourceResult。 """
  type McpAppReadResult { status: McpAppStatus!, result: JSON }

  extend type Query {
    """ 接続の道具の一覧（initialize と tools/list だけ。道具は呼ばない）。 """
    mcpAppTools(target: McpAppTargetInput!): McpAppToolsResult!
  }
  extend type Mutation {
    """
    接続を開き、その道具の UI の resource を読む（道具は呼ばない）。
    settingsOnly は Web の設定画面用で、唯一の直接起動の道具だけを開く。Web の利用者は true が必須、それ以外が true を送ると FORBIDDEN。
    """
    mcpAppOpen(target: McpAppTargetInput!, toolName: String!, settingsOnly: Boolean): McpAppOpenResult!
    """ appSessionId の接続にだけ tools/call を送る。 """
    mcpAppCallTool(appSessionId: ID!, callId: ID!, name: String!, arguments: JSON, origin: McpAppCallOrigin!): McpAppCallResult!
    """ 同じ接続への resources/read。 """
    mcpAppReadResource(appSessionId: ID!, uri: String!): McpAppReadResult!
    """
    設定用の App が開こうとする認証用の form の URL を、Web の中継の path（/api/mcp-auth/...）にする。
    その App の道具の結果に在った、この接続の form だけで、1 つの URL に 1 回だけ（渡すと使用済みになる）。他の URL、他の利用者、Desktop は null。
    """
    mcpAppAuthPage(appSessionId: ID!, url: String!): String
    """ 進行中の callId を中止する（その呼び出しは CANCELLED で返る）。進行中でなければ false。 """
    mcpAppCancel(appSessionId: ID!, callId: ID!): Boolean!
    """ 接続を閉じる。元から無ければ false。 """
    mcpAppClose(appSessionId: ID!): Boolean!
  }
`;
