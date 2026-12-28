/**
 * GraphQL schema: Kuroco の agent ごとの認証の照会（#143。契約候補の写しは kuroco-auth.ts）。
 * 独立した塊: Query には extend で足す（schema-query.ts・schema-types.ts の行は動かさない）。resolver は resolvers/kuroco-auth.ts。
 * 照会だけ。認証の実行・入力・秘密を受ける mutation は無い（認証の画面は Kuroco の共通 MCP App が出す）。
 * 認可は agentPluginCatalog の読み取りと同じ（鍵の種類で分けない）。答えに form の項目・URL・code・秘密は入らない（方式の id・期限・説明は、契約で秘密を載せない欄）。
 */
export const kurocoAuthTypeDefs = /* GraphQL */ `
  extend type Query {
    """ Kuroco に登録された agent 1 件の認証の状態（kuroco.agents[agentName].auth の schema と status() を、呼ぶたびに読む。覚えない）。登録名が無い・未対応・読めない、も状態で返す（失敗にしない）。Kuroco の口が無い center では OPERATION_FAILED。 """
    kurocoAgentAuth(agentName: String!): KurocoAgentAuth!
  }

  """
  認証の状態。
  UNKNOWN_AGENT: その登録名が Kuroco に無い。UNSUPPORTED: 認証の契約に未対応（agent に auth が無い、または宣言が無い。認証不要でも認証済みでもない）。
  NOT_REQUIRED: 認証が要らない（宣言の方式が 0 件）。AUTHENTICATED: 認証済み。UNCONFIGURED: 未設定。EXPIRED: 期限切れ。INVALID: 無効。
  BAD_CONTRACT: 認証の宣言・状態が契約に合わない。STATUS_FAILED: 状態を読めない。
  """
  enum KurocoAgentAuthState { UNKNOWN_AGENT UNSUPPORTED NOT_REQUIRED AUTHENTICATED UNCONFIGURED EXPIRED INVALID BAD_CONTRACT STATUS_FAILED }

  """ 認証の方式の種類（plugin の宣言）。 """
  enum KurocoAgentAuthMethodType { FORM OAUTH DEVICE_CODE }

  """ 宣言された方式（種類・id・表示名だけ。form の項目は出さない）。 """
  type KurocoAgentAuthMethod {
    type: KurocoAgentAuthMethodType!
    id: String!
    label: String!
  }

  type KurocoAgentAuth {
    agentName: String!
    state: KurocoAgentAuthState!
    """ 宣言の順。宣言が無い・読めない・認証不要の時は空。 """
    methods: [KurocoAgentAuthMethod!]!
    """ 状態の対象の方式の id（plugin が返した時だけ）。 """
    method: String
    """ 期限（UTC の ISO 8601。plugin が返した時だけ）。 """
    expiresAt: String
    """ 利用者へ見せてよい非機密の説明（plugin が返した時だけ。500 文字まで）。 """
    detail: String
    """ 追加を確定してよい（NOT_REQUIRED・AUTHENTICATED の時だけ true）。 """
    confirmable: Boolean!
    """ 認証の画面を出す場面（UNCONFIGURED・EXPIRED・INVALID の時だけ true）。 """
    needsAuth: Boolean!
  }
`;
