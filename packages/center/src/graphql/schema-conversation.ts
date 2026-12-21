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
    """ 思考の途中（文は空。画面は「考え中」を出す）。無ければ null。 """
    thinking: Boolean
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
  """ ok | not_running | locked（起動の指示を渡している間。最初の turn の前） | interrupted（渡す前に中断で取りやめた） | refused（動いているが渡せなかった。理由は会話の知らせに出る） """
  type SendResult {
    result: String!
  }
  """ answerAsk の返事。decision: allow | deny | answer。remember は permission の allow だけ。answers は問いの文 → 選んだ label の配列（answer の時。古い形の文字 1 つも受ける）。 """
  input AskReplyInput {
    decision: String!
    remember: Boolean
    message: String
    answers: JSON
    updatedInput: JSON
  }
  """ answerAsk の結果。result: ok | already_resolved | unknown | invalid。already_resolved なら by（誰が）と decision（何を）。invalid なら message。 """
  type AnswerAskResult {
    result: String!
    decision: String
    by: JSON
    message: String
    """ 一時チャットの「main へ送る」: 送れた時、main が仕事中で順番待ちに入ったか """
    queued: Boolean
    """ 同: 閉じた理由 sent | declined | cancelled | expired | closed | failed """
    resolution: String
  }
  """ 待っている問い（新しく開いた client が出す用）。中身は center の PendingAsk の JSON。 """
  type PendingAskGql {
    askId: String!
    data: JSON!
  }
  """ 一時チャット（sub cap）の状態。key は <session>#temp（会話の購読・頁・送信・割り込み・answerAsk・pendingAsks の session に渡す）。state: starting | active | parked | closing。 """
  type TempChatInfo {
    key: String!
    state: String!
    claudeSessionId: String
  }
  extend type Query {
    """ 一時チャットの状態（無ければ null）。session は main の実名。 """
    tempChat(session: String!): TempChatInfo
    """ 待っている問いの一覧（AskBroker の pending）。会話の表示でない session は空。 """
    pendingAsks(session: String!): [PendingAskGql!]!
    """ 会話の頁。before 無し = 最新から。limit の既定 40、上限 200（越えたら 200 に丸める）。会話の表示でない session は空の頁（epoch は空文字）。 """
    conversationPage(session: String!, before: Int, limit: Int = 40): ConversationPage!
  }
  extend type Subscription {
    """ after より後の確定した event と partial を live で。差分が buffer に無い・epoch が違えば最初に resync（購読は閉じずに続く。client は latest の頁を取り直す）。 """
    conversation(session: String!, after: Int!, epoch: String): ConversationEventGql!
  }
  extend type Mutation {
    """ 発言を送る（user_message の event は supervisor が入れる）。会話の表示でない session は OPERATION_FAILED。attachmentIds は attachToSession が返した id（画像）。文が空でも画像が在れば送れる。 """
    sendMessage(session: String!, text: String!, attachmentIds: [String!]): SendResult!
    """ 今の turn を止める（control の interrupt）。届いて claude が受けたら true。 """
    interrupt(session: String!): Boolean!
    """ 問い（許可・plan・質問・center の関門）に答える。最初の返事で確定し、ask_resolved を全 client に配る。会話の表示でない session は OPERATION_FAILED。 """
    answerAsk(session: String!, askId: String!, reply: AskReplyInput!): AnswerAskResult!
    """ 会話の表示の session の permission mode を変える（control の set_permission_mode）。会話の表示でない session は OPERATION_FAILED（not_conversation）。 """
    setPermissionMode(session: String!, mode: String!): Boolean!
    """ 一時チャットを開く（claude の session だけ。同じ session に開いてあれば同じ物を返す。codex・上限（4）超えは理由つきの error）。 """
    openTempChat(session: String!): TempChatInfo!
    """ 一時チャットを閉じる（process を止め、token を無効にし、記録を捨てる）。 """
    closeTempChat(session: String!): Boolean!
  }
`;
