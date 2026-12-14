/** GraphQL schema: 会話の表示（設計 docs/design/conversation-view.md 3.2・3.4、計画 C1）。resolver は resolvers/conversation.ts。 */
export const conversationTypeDefs = /* GraphQL */ `
  """ 会話の event（確定した event・resync・partial）。kind ごとの中身は data（center の ConversationEvent / PartialEvent の JSON そのまま）。 """
  type ConversationEventGql {
    kind: String!
    """ 確定した event と resync の seq。partial は null。 """
    seq: Int
    """ 起きた時刻（epoch ms）。partial は null。 """
    at: Float
    sessionId: String!
    data: JSON!
  }
  """ 進行中の block の今の姿。 """
  type PartialGql {
    sessionId: String!
    messageId: String!
    index: Int!
    textDelta: String!
  }
  type ConversationPage {
    """ 古い → 新しい の順 """
    events: [ConversationEventGql!]!
    oldestSeq: Int
    headSeq: Int!
    epoch: String!
    hasOlder: Boolean!
    truncatedBefore: Boolean!
    partial: [PartialGql!]!
  }
  """ ok | not_running """
  type SendResult {
    result: String!
  }
  extend type Query {
    """ 会話の頁。before 無し = 最新から。limit の既定 40、上限 200（越えたら 200 に丸める）。会話の表示でない session は空の頁（epoch は空文字）。 """
    conversationPage(session: String!, before: Int, limit: Int = 40): ConversationPage!
  }
  extend type Subscription {
    """ after より後の確定した event と partial を live で。差分が buffer に無い・epoch が違えば最初に resync（購読は閉じずに続く。client は latest の頁を取り直す）。 """
    conversation(session: String!, after: Int!, epoch: String): ConversationEventGql!
  }
  extend type Mutation {
    """ 発言を送る（user_message の event は supervisor が入れる）。会話の表示でない session は OPERATION_FAILED。attachmentIds は今は空だけ受ける。 """
    sendMessage(session: String!, text: String!, attachmentIds: [String!]): SendResult!
    """ 今の turn を止める（control の interrupt）。届いて claude が受けたら true。 """
    interrupt(session: String!): Boolean!
  }
`;
