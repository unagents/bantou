/** GraphQL schema: Mutation（設計書 2.3 / 3 節）。resolver は resolvers/mutation.ts（ga-mutation が埋める）。 */
export const mutationTypeDefs = /* GraphQL */ `
  type Mutation {
    """ 名前つきの agent を作る（path は省けば既定。center が検査する）。defaultModelId は項目ごと省くと plugin の推奨（古い画面の補い）。項目が在って null・空・catalog に無い値は断る（extensions.agentCode: model_required / unknown_model / wrong_plugin / catalog_unavailable）。 """
    createNamedAgent(name: String!, kind: String!, path: String, color: String, defaultModelId: String): NamedAgent!
    """ 名前・path を変える（既定の agent は path だけ）。clearPath で既定の探し方に戻す。defaultModelId は項目ごと省くと今の値を保つ（検証しない。今の id が catalog に無くても名前・path・色は変えられる。未定の行は、catalog が在れば推奨、無ければ未定のまま）。 """
    updateNamedAgent(id: String!, name: String, path: String, clearPath: Boolean, color: String, defaultModelId: String): NamedAgent!
    """ 0.1.112: 新しい session の既定の行を決める。null（無し）は行が 0 件の時だけ（行が在る間は default_required で断る）。変わった行（前と後）を返す。 """
    setDefaultAgent(agentId: String): [NamedAgent!]!
    """ 外す。既定の agent と、使う session が在る agent は断る（OPERATION_FAILED）。 """
    deleteNamedAgent(id: String!): Boolean!
    """ 見積りを確かめた上で外す（使う session を既定の agent へ移す）。confirmed: false は deleteNamedAgent と同じく、使う session が在れば断る。expected（確認で見せた見積りの要点）が無い時も、使う session が在れば断る。移行先・モデル・未割当かが違えば実行せず新しい見積りを返す（executed: false）。数だけが違えば実行し、実際の数を返す。 """
    deleteNamedAgentWithHandover(id: String!, confirmed: Boolean!, expected: AgentDeleteExpectedInput): AgentDeleteResult!
    """ 名前つきの agent の login を始める（docs/design/named-agents.md の credential の取得）。既定の agent・無い agent・10 秒の間隔・同時の上限は OPERATION_FAILED。動いている login が在ればそれを返す。 """
    startAgentLogin(agentId: String!): AgentLoginAttempt!
    """ claude の login に code を入れる。形の違う code・codex・code を受けられない状態は OPERATION_FAILED。 """
    submitAgentLoginCode(attemptId: String!, code: String!): AgentLoginAttempt!
    """ login を取り消す（process を止める）。 """
    cancelAgentLogin(attemptId: String!): AgentLoginAttempt!
    """ login の状態を確かめ直し（status を流す）、新しい login の値の入った agent を返す。既定の agent は OPERATION_FAILED。 """
    checkAgentLogin(agentId: String!): NamedAgent!
    """ クレデンシャルの貼り付け。値は戻さず・log に出さない。成功した時だけ保存される。 """
    submitAgentCredential(agentId: String!, credential: String!): AgentCredentialResult!
    """ エージェントプラグインを追加する（desktop の種類の鍵だけ。FORBIDDEN）。source は contract の配布元（npm 3 種か repo Release。任意 URL・branch は BAD_USER_INPUT）。採用の前は state = preparing。同じ pluginId の別の配布元は断る。 """
    addAgentPlugin(pluginId: String!, source: JSON!): AgentPluginCatalog!
    """ 有効・無効（desktop の種類の鍵だけ）。値が変わらなければ revision を進めない。 """
    setAgentPluginEnabled(pluginId: String!, enabled: Boolean!): AgentPluginCatalog!
    """ 削除（desktop の種類の鍵だけ）。 """
    removeAgentPlugin(pluginId: String!): AgentPluginCatalog!
    """ 実行設定の変更（desktop の種類の鍵だけ。同じ版でも revision が進む。秘密値・shell・env・path は断る）。 """
    setAgentPluginExecution(pluginId: String!, execution: JSON!): AgentPluginCatalog!
    """ 保存前の実行 file の検査（版・理由）。 """
    checkAgentExecutable(kind: String!, path: String!): ExecutableCheck!
    """ model は一覧の id（省く = そのエージェントの定義の既定モデル。引数の無い旧い画面は既定のエージェントと既定モデルで作る）。一覧に無い・別の種類・知らないエージェントは断る（extensions.agentCode: unknown_model / wrong_plugin / unknown_agent）。repository はプロジェクトのリポジトリの選び方（省く = ローカル git を作る）。置き場は <path>/repo で、session の起点はそこになる。断りは extensions.repoCode（no_connection / needs_reauth / exists / not_found / forbidden / git_unavailable / layout_conflict / failed）。 """
    createSession(name: String!, path: String, settings: ProjectSettingsInput, agent: String, agentId: String, model: String, repository: RepositoryChoiceInput): Session!
    """ session の agent を入れ替える（名前つきの agent の id。同じ種類は動いていれば resume で起こし直す。種類が替わる時は acknowledgeNewConversation: true が要り、眠っている・止まっている session だけ） """
    setSessionAgent(name: String!, agentId: String!, acknowledgeNewConversation: Boolean): Session!
    updateSession(name: String!, newName: String, path: String, move: Boolean): Session!
    """ session をスリープさせる（MCP の session_sleep と同じ入口。起動しないリセッション）。その session の agent に引継ぎを書かせ、turn が終わった後に止める。受理して即返す: { accepted: true, sleeping: false, pending: true }（眠るのは引継ぎが渡って turn が終わった後。眠った事は sessionsChanged の reason sleep と Session.sleeping で分かる）。作業中・利用者の入力待ち・未完了の remote の指示・未返答の worker_reply がある時・動いていない session は、眠らせず理由つきの error（OPERATION_FAILED）で断る。すでに眠っていれば何もしない（sleeping: true・pending: false）。裏の作業が在るか分からない session（数を数えられない agent）は断るが、acknowledgeUnknownBackground: true（利用者が画面で承知した印。省略可。省略は false と同じ）の時だけ眠らせる。 """
    sleepSession(name: String!, acknowledgeUnknownBackground: Boolean): SleepSessionResult!
    """ スリープ中の session を起こす（MCP の session_wake と同じ）。引継ぎが在れば新しい会話で起動し、最初の入力で引継ぎが渡る。引継ぎの無い眠り（この仕組みの前）は --continue で元の会話。眠っていなければ何もしない。 """
    wakeSession(name: String!): Session!
    """ session を止める（MCP の rc_stop と同じ sessions.stop）。process を止め、記録は残す。眠り（sleepSession）と違い引継ぎは作らない。作業中なら作業が止まる。眠りの起こし直しも起きない。止めた session は restartSession で起こせる。 """
    stopSession(name: String!): Boolean!
    """ settings の null = 項目を消す。 """
    updateSessionSettings(name: String!, settings: ProjectSettingsInput!): ProjectSettings!
    updateCenterSettings(settings: CenterSettingsInput!): CenterSettings!
    startSessionLogin(name: String!): LoginStart!
    submitSessionLoginCode(name: String!, code: String!): LoginCodeResult!
    """ 再起動（今は rc_stop → rc_start(resume) の 2 手）。 """
    restartSession(name: String!): Boolean!
    """ session ごとの model を保存する（null・空 = 既定）。center の再起動後も残る。restart: true で動いている session を起こし直して反映する（会話は続き）。省略・false は次の起動から効く。眠っている session は起こさない。他の session は変わらない。 """
    setSessionModel(name: String!, model: String, restart: Boolean, interrupt: Boolean): Session!
    """ session のエージェントごとの設定の 1 項目を保存する（key は agents の options の key。value が null・空 = 既定に戻す）。次の起動から効く（起こし直さない）。model は setSessionModel で保存する。 """
    setSessionAgentOption(name: String!, key: String!, value: String): Session!
    """ server の同時実行数を変える（protocol 2.4.0 max-parallel）。maxParallel は 1〜32 の整数か null（既定に戻す）。省くと OPERATION_FAILED（既定に戻すなら null を明示する）。broker に一覧を聞けない時も OPERATION_FAILED（「broker に聞けない: <訳>」）。範囲外・つながっていない・対応していない server には送らず OPERATION_FAILED。答えを 15 秒まで待ち、越えたら OPERATION_FAILED（時間切れ）。server が断った時は ok: false と server の error（maxParallel は変わらない状態）。 """
    setServerMaxParallel(server: String!, maxParallel: Int): SetServerMaxParallelResult!
    """ session の remoteAgents に、server の選択を保存する（server ごとに 1 件。同じ server は置き換え）。保存の時に server の今の能力で照らし、不達・非対応（能力の通知が無い・この Center では読めない）・知らない plugin / model・session の servers の範囲外は OPERATION_FAILED（先頭に [unreachable] / [unsupported-server] / [unknown-plugin] / [unknown-model] / [out-of-scope] と理由）で断って保存しない。server の名前が 1〜253 文字でない・制御文字を含む時も断る。ほかの server の記録は、読めない物も消さない。ローカルのモデル・エージェントは変えない。動いている worker には効かず次の remote_send から効く。返り値は保存後の remoteAgents（状態つき）。 """
    setRemoteAgent(session: String!, server: String!, pluginId: String!, modelId: String!): [RemoteAgentSelection!]!
    """ session の remoteAgents から server の選択を消す（無ければ何もしない。知らせも出さない）。server が空文字 = どの server の物か読めない記録（remoteAgents の、server が空の行）を消す。返り値は消した後の remoteAgents。 """
    removeRemoteAgent(session: String!, server: String!): [RemoteAgentSelection!]!
    """ worker_reply と同じ。server の名前と worker の session-id を指して reply を送る。order は answer / approve / reject（answer は content が本文）。送れたら true。 """
    replyWorker(server: String!, sessionId: String!, order: String!, content: String): Boolean!
    """ dataB64 = 端末へ送る bytes の base64。 """
    terminalInput(session: String!, dataB64: String!): Boolean!
    terminalResize(session: String!, cols: Int!, rows: Int!): Boolean!
    """ 画像の添付（#7 の形が決まるまでの仮の入力。dataB64 + type）。 """
    attachToSession(session: String!, type: String!, dataB64: String!): AttachmentResult!
    """ 承認の確定: 選択肢を 1 つ選ぶ（approved）。承認用の鍵（desktop の種類）だけが呼べる（mcp の種類の鍵は FORBIDDEN）。状態が asked の時だけ受け、決まっていれば ALREADY_RESOLVED（複数の desktop では最初の 1 つで決まる）。 """
    resolveApproval(id: String!, option: String!): Approval!
    """ 承認の確定: 却下（rejected）。呼べる鍵・状態の条件は resolveApproval と同じ。 """
    rejectApproval(id: String!): Approval!
    """ 承認済み（着手後を含む）の取り消し（revoked）。呼べる鍵は resolveApproval と同じ。着手前なら止まる。着手後は cap に知らせるだけで、巻き戻しは cap が改めて問う。 """
    revokeApproval(id: String!): Approval!
    """ Desktop の app が更新で再起動した後に、center につながってから 1 回知らせる（カタログの同期の確かめのきっかけ）。desktop の種類の鍵だけ（他は FORBIDDEN）。center は内部の event を出すだけで、server への書き込みはしない。 """
    reportDesktopUpdated(appVersion: String!, previousVersion: String): Boolean!
    """ ローカル git の session のリポジトリを、接続の先に新規に作ったリポジトリへ付け替える（向きはこれだけ）。接続の先に owner/repoName を作り（private を省く = true）、今の全部の branch と tag を送り、置き場に remote（origin）を付け、Session.repository を替える。session は動いたまま（名前・path・起点・会話は変わらない）。断りは OPERATION_FAILED で extensions.repoCode（layout_conflict / no_connection / needs_reauth / exists / forbidden / not_found / git_unavailable / failed）。接続の先に作った後で失敗した時は、repository はローカル git のままで、文に「owner/repoName は作成済みで、残っている」と入る。秘密の値は受けず、返さない。 """
    publishSessionRepository(name: String!, connection: String!, owner: String!, repoName: String!, private: Boolean): Session!
    """ Gitea を接続する。URL と ID・パスワード（TOTP の account は otp に 6 桁のコード）で、center が bantou 用の access token を Gitea の API で直接作って保存する。password・otp は保存せず、log・応答に出さない。同じ設置・同じ利用者の接続が在れば、id を保って token を差し替え、前の token を Gitea の側から消す（消せなかった時は remainingToken にその名前。接続は成功）。接続できない時は理由の文つきの OPERATION_FAILED（extensions.repoCode = forbidden: ID・パスワード・コードの違い、security key・passkey の account、password での API の認証を止めた設置、SSO だけの account / failed: URL の誤り・届かない・Gitea でない・古い）。 """
    connectGitea(baseUrl: String!, username: String!, password: String!, otp: String): GiteaConnectResult!
    """ GitHub の接続の追加を始める（GitHub App の device flow）。返った verificationUri を利用者が自分のブラウザ（center と別の機械でよい）で開き、userCode を入れる。center は裏で GitHub に問い合わせ続ける（device code は center の外へ出さない）。状態は githubConnectStatus で読む。流れは center の memory の中だけに在り（同時に 8 個まで。古い物から捨てる）、center を再起動すると消える。既に接続の在る利用者が承認し直すと、その利用者の接続は全部、同じ id のまま ok に戻る（org を選び直さなくてよい）。center に GitHub App が設定されていない（config の github.clientId・github.appSlug）時は OPERATION_FAILED（repoCode = failed）。エージェントが呼べる道具（MCP）には無い（コードを会話の記録に残さない）。 """
    startGithubConnect: GithubConnectFlow!
    """ 承認された流れ（state = authorized）で、選んだ installation を接続にする（1 接続 = 1 org）。既に接続の在る org は id を保って更新する。選んだ物を GitHub から読み直して確かめ、1 つでも受けられなければ何も保存しない（repoCode = forbidden: 個人の account・「選んだリポジトリだけ」の install・止められた install / not_found: installation が見えない）。token は承認した GitHub の利用者ごとに 1 組だけ保存し、その利用者の接続が共有する。 """
    completeGithubConnect(flowId: String!, installationIds: [String!]!): [RepoConnection!]!
    """ GitHub の接続の流れを捨てる（在れば true）。 """
    cancelGithubConnect(flowId: String!): Boolean!
    """ 既に在る GitHub の接続（repoConnections の id）と同じ利用者で、org を足す（githubInstallations の候補から選ぶ。新しいコードは要らない）。確かめ方・断り方は completeGithubConnect と同じ。 """
    addGithubInstallations(connection: String!, installationIds: [String!]!): [RepoConnection!]!
    """ リポジトリの接続を外す。Gitea は Gitea の側の token も消す（消せなかった時は remoteToken = remains と token の名前を返す。password は聞き直さない）。GitHub は、同じ GitHub の利用者の接続が他に無ければ center の token を消す（GitHub の側の承認は API で消せないので残る。message に、GitHub の画面での取り消し方）。その接続を使うプロジェクトの記録は変えない。 """
    disconnectRepoConnection(id: String!): RepoDisconnectResult!
    """ center-app に新しい版を調べさせる（ここだけ外へ通信する）。結果を返す。desktop の種類の鍵だけ（他は FORBIDDEN）。 """
    checkCenterUpdate: CenterUpdate!
    """ center の入れ替えを始めさせる（受理して即返す。実行は非同期で、center は止まって全 session が切れる）。version は checkCenterUpdate で確認した版。host は確かめた時の center の host（違えば断る）、acknowledgedSessions は確かめた時に止まってよいとされた作業中の session の名前（始める瞬間の作業中にこれに無い session が在れば、名前を理由にして断る）。desktop の種類の鍵だけ（他は FORBIDDEN）。center-app が断った時は理由の文つきの error（OPERATION_FAILED、version の形の誤りは BAD_USER_INPUT。extensions.updateCode = center-app の code）。 """
    startCenterUpdate(version: String!, host: String!, acknowledgedSessions: [String!]!): CenterUpdateStart!
  }
`;
