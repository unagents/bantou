/** GraphQL schema: Query（設計書 2.3 / 3 節）。resolver は resolvers/query.ts（ga-query が埋める）。 */
export const queryTypeDefs = /* GraphQL */ `
  type Query {
    """ session の一覧（MCP session_list、list_sessions / refresh_sessions）。 """
    sessions: SessionList!
    """ center が使えるエージェントの一覧（名前・使えるか・使えない理由）。sessions とは別の要求。 """
    agents: [AgentInfo!]!
    """ 名前つきの agent の一覧（既定の claude・codex を含む）。version は path ごとに覚えた値（path が変わった時に取り直す）。refreshVersions: true で取り直す（「確かめる」）。 """
    namedAgents(refreshVersions: Boolean): [NamedAgent!]!
    """ 削除の見積り（移る数・移り先・実行中の数・0 件になるか）。 """
    agentDeleteEstimate(id: String!): AgentDeleteEstimate!
    """ 0.1.112: 新しい session の既定の行の id（無し = null）。 """
    defaultAgentId: String
    """ 名前つきの agent の login の試み。無い・期限が過ぎた物は null。 """
    agentLoginAttempt(attemptId: String!): AgentLoginAttempt
    """ 1 session（同上）。無ければ null。 """
    session(name: String!): Session
    """ session と同名の OpenSpec store で、status が draft でない requirement から取った change 名（出現順・重複なし）。 """
    sessionChanges(session: String!): [SessionChange!]!
    """ project 設定（session_settings_get）。 """
    sessionSettings(name: String!): ProjectSettings!
    """ center 共通の設定（center_settings_get）。launcher の有無は返さない（決定 6）。 """
    centerSettings: CenterSettings!
    """ workspace と system instructions の一覧（center_info。session_path_hints の素）。 """
    centerInfo: CenterInfo!
    """ center の版（#13。client が自分の版と比べる）。 """
    centerVersion: CenterVersion!
    """ remote-cap の記録（remote_list）。 """
    remotes: [RemoteRecord!]!
    """ broker に protocol「bantou」で登録されている peer の一覧（listPeers）。 """
    servers: [ServerInfo!]!
    """ center が知っている server（broker に居る物と server-info の控えの在る物）ごとの同時実行数（protocol 2.4.0）。つながっている server には毎回 server-info を聞く（server ごとに並べて、答えを 5 秒まで待ち、来なければ控え）。broker に聞けない時は brokerError に訳（servers は控えだけ）。値の正本は server の config.json。 """
    serverMaxParallel: ServerMaxParallelList!
    """ 使える Server の一覧と、それぞれの能力（pluginId・モデルの id と表示名・既定）と状態（protocol 2.5.0）。つながっている server に server-info を聞く（同時の問いは 1 つにまとめ、済んだ答えは 5 秒だけ使い回す）。約 2 秒の内に答えない server は state = checking で先に返す。起動・保存の照合はこの答えを使わず、その時に聞く。 """
    remoteAgentServers: RemoteAgentServerList!
    """ エージェントプラグインの実行カタログ（catalogId・revision・項目ごとの配布元・採用版・execution・準備の状態と失敗理由）。centerSettings と同じ守り（読みは鍵の種類を問わない）。 """
    agentPluginCatalog: AgentPluginCatalog!
    """ Server ごとの、マスタの適用（applied / matchesMaster）とプラグインの準備（plugins）。別の物として返す """
    agentPluginCatalogSync: [AgentPluginCatalogSync!]!
    """ rc の状態（rc_list）。 """
    rcStatus: [RcStatus!]!
    """ 端末の出力の取り直し（GET /sessions/<n>/output?after=）。通常は subscription terminalOutput を使う。 """
    terminalOutputSince(session: String!, after: Int): TerminalOutputSince!
    """ 待ちの問い（状態が asked の件）。承認の画面の一覧。 """
    pendingApprovals: [Approval!]!
    """ center の更新の今の状態。常駐の center-app の control socket の status だけを読み、外へ通信しない（調べるのは checkCenterUpdate だけ）。socket が無い時も error にせず canUpdate: false で返す。 """
    centerUpdate: CenterUpdate!
    """ プロジェクトのリポジトリの接続の一覧（center に付く。秘密の値は返さない）。 """
    repoConnections: [RepoConnection!]!
    """ 接続で見えるリポジトリの一覧（Gitea は利用者の物と、入っている org の物。GitHub は接続の org の物）。接続が無い・接続し直しが要る・権限が足りない時は OPERATION_FAILED（extensions.repoCode = no_connection / needs_reauth / forbidden / failed）。 """
    repoConnectionRepos(connection: String!): [RemoteRepo!]!
    """ GitHub の接続の流れ（startGithubConnect の flowId）の今の状態。authorized なら installation の候補を GitHub から読み直して返す（利用者がブラウザで org に app を入れた後、もう 1 度読めば出る）。流れが無い（期限切れ・取り消し・center の再起動）時は OPERATION_FAILED（extensions.repoCode = not_found）。 """
    githubConnectStatus(flowId: String!): GithubConnectFlow!
    """ 既に在る GitHub の接続（repoConnections の id）と同じ利用者で見える installation の候補。org を足す時に、新しいコード無しで使える（addGithubInstallations で足す）。その利用者の接続し直しが要る時は OPERATION_FAILED（repoCode = needs_reauth。startGithubConnect からやり直す）。 """
    githubInstallations(connection: String!): GithubInstallations!
    """ 承認の台帳（追記の履歴から作った今の状態）。session・status で絞れる。 """
    approvals(session: String, status: [ApprovalStatus!]): [Approval!]!
  }
`;
