/**
 * GraphQL schema: changes 一覧の依頼（requirement）の詳細・成果物・削除（change add-request-detail-to-changes-view）。
 * 独立した塊: Query・Mutation には extend で足す（schema-query.ts・schema-mutation.ts の行は動かさない）。resolver は resolvers/request.ts。
 * 認可は sessionChanges と同じ（鍵の種類で分けない）。時刻は既存の schema の慣習どおり ISO 8601 の文字列。
 */
export const requestTypeDefs = /* GraphQL */ `
  extend type Query {
    """ changes 一覧の依頼 1 件の詳細。開くたびに OpenSpec MCP の list・show・status を読み、何も残さない。依頼が無ければ NOT_FOUND。OpenSpec MCP に届かない時は、空の依頼にせず、読めない項目（null）と原因（missingSources）を返す。 """
    sessionRequest(session: String!, id: String!): SessionRequestDetail!
    """ 成果物の中身（preview 用）。開くたびに読み、残さない。名前・capability を status の成果物で確かめてから読む（無い名前・capability の過不足は BAD_USER_INPUT で、読みに行かない）。先頭の frontmatter は切って返す。 """
    sessionRequestArtifact(session: String!, id: String!, name: String!, capability: String): SessionRequestArtifact!
  }

  extend type Mutation {
    """ 依頼を削除する（change が在れば change ごと）。直前に list を読み直し、status が draft / todo の依頼だけ消す。失敗は extensions.code（NOT_FOUND・BAD_USER_INPUT・EXTERNAL_UNAVAILABLE・OUTCOME_UNKNOWN）と extensions.reason（not_deletable・multiple_stores・change_shared・delete_failed・outcome_unknown・unsupported_by_openspec_mcp）、extensions.missing（OpenSpec MCP に無い道具）で返す。結果が分からない時（OUTCOME_UNKNOWN）も送り直さない。 """
    deleteSessionRequest(session: String!, id: String!): DeletedSessionRequest!
  }

  """ 依頼の詳細。null = 読めない（空は "" や []）。読めない原因は missingSources。 """
  type SessionRequestDetail {
    id: String!
    title: String
    """ OpenSpec の list の status の語（draft の依頼は draft）。 """
    lane: String
    """ 本文の frontmatter の project。"" = 書かれていない。 """
    project: String
    kind: String
    """ "" = 未設定。 """
    protocol: String
    tags: [String!]
    change: String
    """ 更新日時（ISO 8601）。 """
    updatedAt: String
    """ frontmatter を切った後の本文。null = 読めない（原因は missingSources の item body）。 """
    body: String
    """ protocol の手順。常に空（読む元が無い）。 """
    steps: [RequestStep!]!
    """ 履歴。常に空（読む元が無い。missingSources の item history・reason no_source）。 """
    history: [RequestHistoryEntry!]!
    """ change の成果物。順は OpenSpec MCP の status の順のまま。null = 成果物を読んでいない。 """
    artifacts: [RequestArtifact]
    missingSources: [RequestMissingSource!]!
    """ list の status が draft / todo の時だけ true。 """
    deletable: Boolean!
  }

  type RequestStep {
    id: String!
    label: String
    status: String
  }

  type RequestHistoryEntry {
    source: String!
    """ ISO 8601。 """
    at: String!
    summary: String!
  }

  """ 成果物の文書 1 つ（specs は capability ごと）。 """
  type RequestArtifact {
    name: String!
    capability: String
    """ status が答えた語（archive 済みの change では list の成果物の値）。 """
    status: String!
    """ status が done（文書が在る）。完了や承認ではない。 """
    present: Boolean!
    approval: RequestApproval!
  }

  """ 承認は、成果物の文書の frontmatter に approval: approved と実在する approved_at が在る時だけ（approvedAt を付ける）。 """
  type RequestApproval {
    approved: Boolean!
    approvedAt: String
  }

  """ 読めなかった情報の 1 行。item = body・artifact・history・title, status, ... など。reason = 原因の種類（change_not_set・show_unsupported・not_found・unavailable・unreadable・no_source）。 """
  type RequestMissingSource {
    item: String
    artifact: String
    service: String!
    kind: String!
    reason: String
    detail: String!
  }

  type SessionRequestArtifact {
    name: String!
    capability: String
    content: String!
  }

  type DeletedSessionRequest {
    id: String!
    title: String!
    change: String
  }
`;
