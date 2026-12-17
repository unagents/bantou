/** GraphQL schema: Subscription（設計書 2.3 / 3.3 節。SSE で配る #1 案 A）。resolver は resolvers/subscription.ts（ga-sub が埋める）。 */
export const subscriptionTypeDefs = /* GraphQL */ `
  type Subscription {
    """ session 増減・状態変化（center /events の sessions）。 """
    sessionsChanged: SessionsChanged!
    """ turn の終わりの最後の応答（center /events の session-message）。 """
    sessionMessage: SessionMessage!
    """ 端末の出力。切れたら after で続きから。 """
    terminalOutput(session: String!, after: Int): TerminalEvent!
    """ remote の取り直しの契機（remote の running 件数が変わった時。worker の ws がつながった・書き込みがあって running になった時と、ws が切れて 15 秒・最後の書き込みから 60 秒が過ぎて止まっている（stopped）になった時を含む）。name は session。 """
    remotesChanged: SessionsChanged!
    """ center 自身の状態。 """
    centerStatus: CenterStatus!
    """ 承認の問いの増減・状態の変化（asked・approved・rejected・acted・declined・withdrawn・revoked）。 """
    approvalsChanged: ApprovalChange!
    """ center の更新の状態の変化。購読した時に今の状態を 1 回出し、以降は変わった時だけ。入れ替えの最中は center が止まって切れる（client は戻ってから centerUpdate を取り直す）。 """
    centerUpdateChanged: CenterUpdate!
    """ 1 つの agent の状態が変わった時（確認の結果・ログインの進み・失敗の印・追加・変更）。削除は removed=true。 """
    namedAgentChanged: NamedAgentChange!
  }
`;
