/**
 * GraphQL schema: 名前をつけて保存した Kuroco の agent（#238。保存の実体は kuroco-agents.ts）。
 * 独立した塊: Query・Mutation には extend で足す（schema-query.ts・schema-mutation.ts の行は動かさない）。resolver は resolvers/kuroco-agents.ts。
 * 保存（createKurocoAgent）は、center の認証の関門を通る: その登録名が認証不要か認証済みの時だけ行が出来る。
 * 断りは OPERATION_FAILED で、認証が理由の時は extensions に reason = KUROCO_AUTH_REQUIRED と authState（kurocoAgentAuth の状態）が付く。行は残らない。
 * 認証の実行・入力・秘密を受ける項目は無い。認可は名前つきの agent（createNamedAgent）と同じ（鍵の種類で分けない）。
 */
export const kurocoAgentsTypeDefs = /* GraphQL */ `
  extend type Query {
    """ 保存した Kuroco の agent の一覧（保存の順）。保存を扱えない center では OPERATION_FAILED。 """
    kurocoAgents: [KurocoSavedAgent!]!
  }

  extend type Mutation {
    """ Kuroco に登録された agent を、名前をつけて保存する。name は名前つきの agent と同じ規則で、名前つきの agent とも重複不可。agentName は Kuroco の登録名（完全一致）。modelKey は省略可（省略 = 起動の時にその agent の既定の model）。認証不要・認証済みの時だけ保存する（未設定・期限切れ・無効・未対応・読めない時は断り、行を作らない）。 """
    createKurocoAgent(name: String!, agentName: String!, modelKey: String): KurocoSavedAgent!
    """ 保存した Kuroco の agent を消す。在れば true、無ければ false。 """
    removeKurocoAgent(id: String!): Boolean!
  }

  """ 保存した Kuroco の agent。session の作成の Kuroco の選択（登録名と model の key）へそのまま渡せる物だけを持つ。 """
  type KurocoSavedAgent {
    id: String!
    name: String!
    """ Kuroco の登録名。 """
    agentName: String!
    """ model の key。null = 起動の時にその agent の既定の model。 """
    modelKey: String
    """ ISO 8601。 """
    createdAt: String!
  }
`;
