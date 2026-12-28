/**
 * GraphQL schema: 共有の型（docs/design/center-graphql-server.md 2.3）。
 * 形は `packages/ui/types/index.ts`（今の画面が使う型）に合わせる（名前も snake_case のまま。画面側の写しをなくすため）。
 * null は「古い center が送らない」の意味を含む（ui の注記と同じ）。field の追加だけを許す（#13 案 A）。
 * 配置: Query / Mutation / Subscription は schema-query.ts / schema-mutation.ts / schema-subscription.ts。
 */
export const typeDefs = /* GraphQL */ `
  """ 任意の JSON 値（mcpServers・memory のような開いた形の設定、ui の Record<string, unknown>）。 """
  scalar JSON

  """ connected = 準備完了（入力を受けて働ける）。遠隔の URL が在る事ではない（URL は sessionUrl、無ければ null）。値の名前は変えない。 """
  enum SessionState { stopped starting connected error }
  enum SessionSource { config session }
  """ needs-input は GraphQL の名前に使えないので needs_input（内部の値は resolvers/enums.ts で写す）。 """
  enum SessionActivityState { working needs_input idle unknown }
  enum AgentLoginState { OK NONE UNKNOWN IN_PROGRESS }
  enum AuthState { ok login_required keychain_locked }
  """ 再ログインの失敗の理由の種類（invalid_code = コード不正 / save_failed = ログインを保存できない / other）。 """
  enum LoginFailureKind { invalid_code save_failed other }
  """ running = worker の ws がつながっている間（切れて 15 秒まで）と、最後の書き込みから 60 秒以内 / stopped = 止まっている（ws が切れて 15 秒を越え、書き込みからも 60 秒を越えた）。remote_list の state と同じ 2 値。 """
  enum RemoteState { running stopped }
  enum RemoteIssueKind { failed no_result }
  """ connected = 準備完了（入力を受けて働ける）。遠隔の URL が在る事ではない。 """
  enum RcState { stopped starting connected error }
  enum CenterRunState { stopped running restarting error }

  # ---- session ----

  type ContextUsage {
    usedTokens: Int!
    windowTokens: Int
    percent: Float
    updatedAt: String
  }

  type SessionBackground {
    subagents: Int!
    tasks: Int!
  }

  type RemoteIssue {
    server: String!
    remoteId: String!
    lastOkAt: String
    at: String
    kind: RemoteIssueKind
    taskId: String
    detail: String
  }

  type SessionRemote {
    running: Int!
    waitingReply: Int!
    unreachable: [RemoteIssue!]
    lost: [RemoteIssue!]
    stopped: [RemoteIssue!]
  }

  """ session の表示の種類（C3）。conversation = 会話の表示（端末の入力・出力は無い）、terminal = 端末（TUI）。 """
  enum SessionView {
    conversation
    terminal
  }

  enum SessionModelSource {
    OVERRIDE
    DEFAULT
  }

  type Session {
    name: String!
    """ 会話の表示の session は conversation、端末（TUI）の session は terminal（C3）。 """
    view: SessionView!
    state: SessionState
    sessionUrl: String
    source: SessionSource
    lastError: String
    path: String
    contextUsage: ContextUsage
    instructions: Boolean!
    activity: SessionActivityState
    activityAt: String
    background: SessionBackground
    """ background の数が分かっているか。false の間、background は 0 / 0 だが本当に無いとは限らない。 """
    backgroundKnown: Boolean!
    remote: SessionRemote
    """ Server で動かすエージェントとモデルの保存（今の能力で照らした状態つき。選択の在る、範囲の中の server だけに聞く）。無ければ空。保存が変わった時は sessionsChanged の reason updated、checking だった照合が済んだ時は reason changed で知らせる。 """
    remoteAgents: [RemoteAgentSelection!]!
    auth: AuthState
    loginUrl: String
    loginError: String
    sleeping: Boolean!
    """ 起動直後の入力の停止中か。true の間、terminalInput は端末の自動応答の列以外を理由つきの error（OPERATION_FAILED）で断る。変わった時は sessionsChanged の reason changed で知らせる。 """
    inputLocked: Boolean!
    """ エージェントの種類（claude など）。 """
    agent: String!
    """ 名前つきの agent の id（agentId の無い記録は種類の既定の agent = 種類と同じ値）。 """
    agentId: String!
    """ 名前つきの agent の名前（画面に出す。外された agent は id）。 """
    agentName: String!
    """ session ごとに選んだ model。null = 既定（claude は center 共通の model 設定、無ければ部品の既定）。 """
    model: String
    """ 次の起動で実際に使う model（session の model > center 共通の model（claude だけ）> null = 部品の既定）。 """
    effectiveModel: String
    """ model 以外の、エージェントごとの設定の今の値（agents の options の key で、値の在る物だけ）。 """
    agentOptions: [AgentOptionValue!]
    """ 使っているモデルの一覧の id（一覧の無い種類・旧い記録専用の値は値のまま）。決まっていない時は null。 """
    modelId: String
    """ 使っているモデルの表示名（一覧に在る時だけ）。 """
    modelLabel: String
    """ 使っているモデルが、この版の一覧に在るか。false = 今は一覧に無い（記録は残す。起動は理由つきで断る）。null = 一覧を取れない・一覧の無い種類で分からない。 """
    modelListed: Boolean
    """ モデルが session の上書きか、エージェントの定義の既定か。 """
    modelSource: SessionModelSource
    """ setSessionModel の答えだけ: restart を頼んで起こし直したか（true / false）。頼まない時・他の問い合わせでは null。 """
    modelRestarted: Boolean
    """ setSessionModel の答えだけ: 起こし直さなかった・失敗した理由（保存は済み。次の起動から反映）。 """
    modelRestartReason: String
    """ そのエージェントのできる事。この版の center が使えないエージェントの session は null（理由は lastError）。 """
    capabilities: AgentCapabilities
    """ プロジェクトのリポジトリの定義。null = この仕組みの前の session（起点は path そのまま）。在る時の起点（cap の cwd）は <path>/repo。 """
    repository: ProjectRepository
    """ 新しい配置への移行の途中の状態（#228）。null = 途中でない（移行済み・新しい session・config 由来）。 """
    repositoryMigration: RepositoryMigration
  }

  """ 既存の session を新しい配置（<path>/repo）へ移す途中の状態。state = prepared（置き場は用意済み。次のリセッション・引継ぎつきの起床で起点を替える）/ blocked（用意できず、旧い配置のまま動く。reason に理由）。 """
  type RepositoryMigration {
    state: String!
    reason: String
  }

  """ プロジェクトのリポジトリの定義（1 プロジェクトに 1 つ）。layout = 配置の版（今は 1）。 """
  type ProjectRepository {
    layout: Int!
    ref: RepositoryRef!
  }

  """ リポジトリの在りか。kind = local（ローカル git だけ。他の項目は null）/ github / gitea（connection = 接続の id、owner・name = 先のリポジトリ）。 """
  type RepositoryRef {
    kind: String!
    connection: String
    owner: String
    name: String
  }

  """ 作成時のリポジトリの選び方。mode = local（ローカル git を作る）/ existing（接続の先の既存のリポジトリを取得）/ new（接続の先に新規に作って取得。private 省略 = true）。existing・new は connection・owner・name が要る。 """
  input RepositoryChoiceInput {
    mode: String!
    connection: String
    owner: String
    name: String
    private: Boolean
  }

  """ エージェントのできる事のうち画面が使う物。 """
  type AgentCapabilities {
    label: String!
    """ 遠隔の URL を持つか。 """
    remoteUrl: Boolean!
    """ 裏の作業の数を出せるか。 """
    backgroundCount: Boolean!
    """ output style を使えるか。 """
    outputStyle: Boolean!
    """ 常設の指示をいつ変えられるか: every-launch / frozen-at-conversation-start。 """
    instructions: String!
    """ 一時チャットを使えるか。 """
    tempChat: Boolean!
    """ model の名前の例（「、」区切り）。例を持たない時は null。 """
    modelExample: String
  }

  """ 名前つきの agent（docs/design/named-agents.md 5.1）。既定の claude・codex を含む。 """
  type AgentDeleteMove {
    session: String!
    running: Boolean!
    sleeping: Boolean!
    kindChange: Boolean!
    toAgentId: String
    toKind: String
    toModelId: String
    "実行中なので turn の後、次の送信の前に移す"
    deferred: Boolean!
  }
  type AgentDeleteEstimate {
    agentId: String!
    movingCount: Int!
    deferredCount: Int!
    willBeUnassigned: Boolean!
    newDefaultId: String
    newDefaultModelId: String
    moves: [AgentDeleteMove!]!
  }
  """ 画面が確認で見せた見積りの要点。Center は削除の直列の中で取り直した見積りと比べる。 """
  input AgentDeleteExpectedInput {
    "移行先（新しい既定）の agent の id。未割当になる時は null"
    targetAgentId: String
    "移行先のモデルの id"
    targetModelId: String
    willBeUnassigned: Boolean!
    movingCount: Int!
    deferredCount: Int!
  }
  type AgentDeleteResult {
    """ false = 見せた見積りと移行先・モデル・未割当かが違うので実行していない（estimate が新しい見積り。画面がもう一度確かめる）。省略時の画面向けに既定は true の意味。 """
    executed: Boolean!
    removed: Boolean!
    movedCount: Int!
    deferredCount: Int!
    "見積りとの違い（空 = 同じ）"
    differences: [String!]!
    estimate: AgentDeleteEstimate!
  }
  type NamedAgent {
    id: String!
    name: String!
    """ claude | codex """
    kind: String!
    isDefault: Boolean!
    """ 指定された実行 file の path。null = 既定の探し方。 """
    path: String
    """ 実行 file の版（path が在り確かめられた時）。 """
    version: String
    """ version が null の理由（取れない・既定の探し方）。 """
    versionReason: String
    """ 使えるが気をつける事（group の書き込み権など）。断る理由ではない。 """
    warning: String
    """ 古い画面の為。loginStatus から導く（OK / NONE / UNKNOWN / IN_PROGRESS）。 """
    login: AgentLoginState!
    """ この agent を使う session の名前。 """
    sessions: [String!]!
    sessionCount: Int!
    loginStatus: AgentLoginStatus!
    """ NEEDS_LOGIN・UNAVAILABLE の理由の文。秘密を含まない。 """
    loginReason: String
    """ epoch ms。claude の loginExpiresAt があれば。無ければ null。 """
    loginExpiresAt: Float
    loginHome: AgentLoginHome!
    """ 不明は null。 """
    loginMethod: AgentLoginMethod
    """ epoch ms。最後に確かめた時刻。確認中・まだ無いは null。 """
    checkedAt: Float
    """ 0.1.112: 色の名前（indigo sky emerald lime amber orange rose fuchsia）。session 一覧・見出しのアイコンの色。 """
    color: String!
    """ 0.1.112: 「新しい session の既定」の行（全体で 1 つか無し）。 """
    isNewSessionDefault: Boolean!
    """ この agent の既定のモデル（catalog の id）。null = モデル未定（catalog が得られていない。次の起動で埋める）。 """
    defaultModelId: String
    """ defaultModelId が今の catalog で使えるか。false = 今は使えない（catalog に無い・catalog が得られない。id は替えない。モデルを触らない編集は通る）。null = モデル未定。 """
    defaultModelUsable: Boolean
  }

  enum AgentLoginStatus { SIGNED_IN NEEDS_LOGIN CHECKING UNAVAILABLE IN_PROGRESS }
  enum AgentLoginHome { TERMINAL OWN }
  enum AgentLoginMethod { BROWSER TOKEN }

  """ クレデンシャルの貼り付けの結果。値は含まない。 """
  type AgentCredentialResult {
    ok: Boolean!
    reason: String
    agent: NamedAgent
  }

  """ 1 つの agent の変化。削除は removed=true（agent は null）。 """
  type NamedAgentChange {
    id: String!
    removed: Boolean!
    agent: NamedAgent
  }

  enum AgentLoginAttemptState { STARTING WAITING_CODE WAITING_DEVICE VERIFYING SUCCEEDED FAILED CANCELLED TIMEOUT }

  """ 名前つきの agent の login の試み（loginUrl・deviceCode は終わると消える）。 """
  type AgentLoginAttempt {
    attemptId: String!
    agentId: String!
    """ claude | codex """
    kind: String!
    state: AgentLoginAttemptState!
    loginUrl: String
    """ codex の device code。 """
    deviceCode: String
    """ failed・timeout・cancelled の理由。 """
    reason: String
    """ epoch ms """
    startedAt: Float!
    """ epoch ms """
    expiresAt: Float!
  }

  """ 実行 file の検査の結果。 """
  type ExecutableCheck {
    ok: Boolean!
    kind: String
    resolvedPath: String
    version: String
    reason: String
    """ 使えるが気をつける事（group の書き込み権など）。断る理由ではない。 """
    warning: String
  }

  """ center が使えるエージェントの 1 件。 """
  type AgentInfo {
    id: String!
    label: String!
    available: Boolean!
    """ 使えない理由。使える時は null。 """
    reason: String
    capabilities: AgentCapabilities
    """ 設定画面に出す項目（session の agentConfig の鍵）。 """
    options: [AgentOption!]!
    """ 画面上の login を bantou から扱う種類か。false の種類は、画面が login の段と button を出さない。 """
    login: Boolean!
    """ 選べるモデルの一覧（catalog。無ければ空）。 """
    models: [AgentModel!]!
    """ 推奨のモデルの id（catalog が無ければ null）。 """
    recommendedModelId: String
    """ モデルの一覧を用意できるか。false の種類は定義を作れない（catalog_unavailable）。 """
    catalogAvailable: Boolean!
    """ catalogAvailable が false の理由。 """
    catalogReason: String
  }

  type AgentModel {
    id: String!
    label: String!
  }

  """ session のエージェントごとの設定の 1 項目の今の値。 """
  type AgentOptionValue {
    key: String!
    value: String!
  }

  type AgentOptionChoice {
    value: String!
    label: String!
  }

  """ エージェントごとの設定の 1 項目。 """
  type AgentOption {
    key: String!
    label: String!
    """ text | select """
    kind: String!
    """ 選べる値。null = 選択肢を持たない（自由入力）。 """
    choices: [AgentOptionChoice!]
    help: String
    """ いつ効くか: next-launch | live """
    applies: String!
  }

  type SessionList {
    sessions: [Session!]!
    """ false: 一覧を信用できない（center に聞けなかった、または center が session の記録を読めていない）。sessions は古いか、欠けている。理由は reason。 """
    reachable: Boolean!
    reason: String
  }

  type SessionChange {
    """ 依頼（requirement）の id。1 件 1 行の行の識別子（同じ change 名の行が複数在り得る）。詳細は sessionRequest(id) で開く。 """
    requirementId: String!
    name: String!
    """ この行の依頼（requirement）の title。OpenSpec の list が返さない時は null。 """
    title: String
    """ この行の依頼自身の status（todo / plan / doing / done）。OpenSpec の list が requirement ごとに返す導出済みの値をそのまま返す（まとめない）。知らない値・無い時は null。 """
    status: String
  }

  """ session_sleep の応答の形（{ name, state, accepted, sleeping, pending }）。pending: true は引継ぎを頼んだ段階で、まだ眠っていない（眠った事は sessionsChanged の reason sleep と Session.sleeping で分かる）。すでに眠っていれば sleeping: true・pending: false。 """
  type SleepSessionResult {
    name: String!
    state: String
    accepted: Boolean
    sleeping: Boolean
    pending: Boolean
  }

  # ---- 設定 ----

  """
  project（= session）の設定。決定 6: launcher 鍵で守っていた 7 項目（memory / mcpServers / projectMemory / mcp / mcpConnections / mcpSecrets / coordinator）も client の画面から変えられる。
  7 項目の field の形・値を画面に出すか入れるかは実装の task が決める（#6）。ここでは開いた JSON で置く。
  """
  type ProjectSettings {
    instructions: String
    addDirs: [String!]
    outputStyle: String
    servers: [String!]
    """ エージェントごとの追加指示（エージェントの id → 文）。session の設定だけ。入力では id の値が null か空文字でその id の文を消す。 """
    agentInstructions: JSON
    mcpServers: JSON
    memory: JSON
    projectMemory: JSON
    mcp: JSON
    mcpConnections: JSON
    mcpSecrets: JSON
    coordinator: JSON
  }

  """ 更新の入力。null = その項目を消す。入力に出さない項目は変えない。 """
  input ProjectSettingsInput {
    instructions: String
    addDirs: [String!]
    outputStyle: String
    servers: [String!]
    """ エージェントごとの追加指示（エージェントの id → 文）。session の設定だけ。入力では id の値が null か空文字でその id の文を消す。 """
    agentInstructions: JSON
    mcpServers: JSON
    memory: JSON
    projectMemory: JSON
    mcp: JSON
    mcpConnections: JSON
    mcpSecrets: JSON
    coordinator: JSON
  }

  """ center 共通の設定（ProjectSettings から servers を除いた物）。 """
  type CenterSettings {
    instructions: String
    addDirs: [String!]
    outputStyle: String
    """ guardrail の schema 定義: 名前 → { schema（schema.yaml の文字列）, templates（templates/ からの相対 path → 中身） }。center 共通の設定だけ。 """
    guardrailSchemas: JSON
    """ openspec-mcp の URL。あれば全 session に openspec の MCP を自動で渡す。 """
    openspecUrl: String
    """ worker の claude に足す引数（1 行の文字のまま）。launch の時に center が空白で分け（'…'・"…" の囲みは 1 つの引数）、server は extraArgs の後ろに付ける。 """
    workerArgs: String
    mcpServers: JSON
    memory: JSON
    projectMemory: JSON
    mcp: JSON
    mcpConnections: JSON
    mcpSecrets: JSON
    coordinator: JSON
  }

  input CenterSettingsInput {
    instructions: String
    addDirs: [String!]
    outputStyle: String
    """ openspec-mcp の URL（http / https の絶対 URL）。"" または null で消す。 """
    openspecUrl: String
    """ worker の claude に足す引数（1 行の文字のまま）。"" または null で消す。閉じていない引用符は error。 """
    workerArgs: String
    """ 名前ごとにマージ（定義は丸ごと置き換え）。名前の値 null でその schema を消し、guardrailSchemas 自体が null で全部消す。 """
    guardrailSchemas: JSON
    mcpServers: JSON
    memory: JSON
    projectMemory: JSON
    mcp: JSON
    mcpConnections: JSON
    mcpSecrets: JSON
    coordinator: JSON
  }

  type SystemInstructionPart {
    id: String!
    version: Int
    title: String
  }

  type CenterInfo {
    workspace: String
    """ この呼び出し元が center を起動した所か（desktop が自分の sidecar へ渡す起動元の鍵 X-Bantou-Launcher が合う時だけ true）。画面が出す項目を決めるだけで、権限は変えない（決定 6）。 """
    launcher: Boolean!
    """ この呼び出しの鍵の種類（desktop / mcp）。素性が無い時は null。承認を確定できるのは desktop だけ。画面が確定の button を出すかを決めるだけで、権限は変えない。 """
    clientKind: String
    systemInstructions: [SystemInstructionPart!]!
    """ center が持つ機能の印（C3。少なくとも conversation-v1）。無い center は古い center（docs/design/conversation-view.md 3.3）。 """
    protocolFeatures: [String!]!
  }

  """ client が center の版を取って、自分の版と比べる（#13 案 A）。version は center を同梱して配っている app の版。埋め込みの無い center（開発で直に動かす）は null。 """
  type CenterVersion {
    version: String
    """ center が持つ機能の印（C3。少なくとも conversation-v1）。無い center は古い center（docs/design/conversation-view.md 3.3）。 """
    protocolFeatures: [String!]!
  }

  # ---- remote / server / rc ----

  """ remote_list の 1 件（session × server の cap）。state は worker の ws の最後の書き込みから（running / stopped = 止まっている）。finishedAt は止まっている時の最後の書き込みの時刻。 """
  type RemoteRecord {
    remote_id: String!
    session: String
    owners: [String!]!
    server: String!
    serverName: String
    server_label: String
    state: RemoteState!
    model: String
    """ 保存した選択（remoteAgents）を付けて起動した時だけ: 使ったエージェントとモデルの id。 """
    pluginId: String
    modelId: String
    createdAt: String!
    finishedAt: String
  }

  """ broker に protocol「bantou」で登録されている peer（server）。version は server-info の答えで控えた npm bantou の版（未取得は null）。 """
  type ServerInfo {
    name: String!
    host: String
    """ peer が宣言している protocol「bantou」の版。 """
    protocol: String
    lastSeen: String
    version: String
  }

  """ server の同時実行数（protocol 2.4.0）。setting = config.json の session.maxParallel（未設定は null）、default = 既定、effective = 効いている値。 """
  type MaxParallelState {
    setting: Int
    default: Int!
    effective: Int!
  }

  """ server ごとの同時実行数の読み。connected = broker に居る（ServerMaxParallelList.brokerError が在る時は判断できず false）。supported = server-info の答えに maxParallel が在る（2.4.0 以後）。未対応・未取得は maxParallel が null。 """
  type ServerMaxParallel {
    name: String!
    connected: Boolean!
    supported: Boolean!
    version: String
    maxParallel: MaxParallelState
  }

  """ serverMaxParallel の答え。brokerError = broker に一覧を聞けなかった時の訳（「broker に聞けない: <訳>」。この時どの行も connected は判断できず false。行が 0 でも返る）。聞けた時は null。servers = server ごとの読み。 """
  type ServerMaxParallelList {
    brokerError: String
    servers: [ServerMaxParallel!]!
  }

  """ setServerMaxParallel の結果（server の答え）。ok: false は server が断った（error は server の文、maxParallel は変わらない状態）。 """
  type SetServerMaxParallelResult {
    server: String!
    ok: Boolean!
    error: String
    maxParallel: MaxParallelState!
  }

  """ サーバーが動かせるエージェントのモデル（protocol 2.5.0 の workerCapabilities）。 """
  type RemoteAgentModel {
    modelId: String!
    """ 画面に出す名前（server が決める 1〜200 文字）。 """
    label: String!
  }

  """ サーバーが今動かせるエージェント 1 つ（使える物だけ）。defaultModelId は models の 1 つ。 """
  type RemoteAgentPlugin {
    pluginId: String!
    models: [RemoteAgentModel!]!
    defaultModelId: String
  }

  """ 使える Server 1 件の能力。state = known（能力の通知が在る。agents に中身）/ unsupported（答えは在るが選択を送れない: 能力の通知が無い、または通知は在るがこの Center では読めない。version では判断しない）/ checking（聞いている途中。答えの遅い server を待たずに返した。もう一度問えば続きの答えが出る。長くても約 5 秒で決まる）/ unknown（今は不明: 切れた・答えが無い。古い値は出さない）。agents は known の時だけ。message = known 以外の分かる文（「選択に対応していない」と「この Center では読めない」は、どちらも unsupported で、文が分かれる）。 """
  type RemoteAgentServer {
    name: String!
    connected: Boolean!
    state: String!
    version: String
    agents: [RemoteAgentPlugin!]
    message: String
  }

  """ remoteAgentServers の答え。brokerError = broker に一覧を聞けなかった時の訳。 """
  type RemoteAgentServerList {
    brokerError: String
    servers: [RemoteAgentServer!]!
  }

  """ session に保存した、Server で動かすエージェントとモデル（server ごとに 1 件まで）。state = usable / unreachable / unsupported-server / unknown-plugin / unknown-model（今の能力で照らした結果）/ out-of-scope（server が session の servers の範囲の外。聞かない。送れない）/ checking（聞いている途中。済んで状態が変われば sessionsChanged の reason changed で知らせる。もう一度問えば続きの答えが出る）/ unreadable（保存した記録を読めないか、同じ server の記録が 2 つ以上在るので、黙って Claude を起動しないように起動を断る。pluginId・modelId は読めなければ空文字。その server を保存し直すか消せば直る）。server が空文字の行 = どの server の物か読めない記録（在る間はその session の全部の行が unreadable で、どの server にも送らない。removeRemoteAgent に空文字を渡して消せば直る）。message = usable 以外の分かる文。ローカルのモデル・エージェントとは別の項目。 """
  type RemoteAgentSelection {
    server: String!
    pluginId: String!
    modelId: String!
    state: String!
    message: String
  }

  type RcStatus {
    project: String!
    path: String!
    state: RcState!
    pid: Int
    sessionUrl: String
    restarts: Int!
    lastError: String
  }

  # ---- mutation の結果 ----

  type LoginStart {
    name: String!
    loginUrl: String
  }

  type LoginCodeResult {
    name: String!
    ok: Boolean!
    auth: AuthState!
    error: String
    """ 失敗の理由の種類。ok の時は null。 """
    reason: LoginFailureKind
  }

  """ 添付の保存結果（POST /sessions/<n>/attachments の 201。#7 の形が決まるまでの仮の形）。 """
  type AttachmentResult {
    path: String!
    bytes: Int!
  }

  # ---- subscription の payload ----

  """ center の session 増減・状態変化（reason は events.ts の 10 種）。client は取り直す。 """
  enum SessionsChangeReason { created deleted restored updated context activity remote changed sleep restarted sleepFailed }

  type SessionsChanged {
    reason: SessionsChangeReason!
    name: String!
    """ reason = sleepFailed の時だけ: スリープに至らなかった理由（短い日本語）。 """
    detail: String
    """ 利用者の操作でなく、エージェントの削除の引き継ぎによる自動の変更の時だけ "agent-deleted"。利用者が替えた時は null。旧い画面は無視してよい。 """
    cause: String
  }

  type SessionMessage {
    session: String!
    text: String!
    at: String!
  }

  enum TerminalEventType { output reset status }

  """ 端末の出力。output = id + data（base64）、reset = queue を捨てて積み直す、status = end を含む状態。 """
  type TerminalEvent {
    type: TerminalEventType!
    id: Int
    data: String
    status: String
  }

  """ 端末の取り直し（after 以降のチャンク）。 """
  type TerminalChunk {
    id: Int!
    data: String!
  }

  type TerminalOutputSince {
    chunks: [TerminalChunk!]!
    reset: Boolean!
  }

  enum CenterUpdateState { idle checking available updating succeeded failed }
  enum CenterUpdateWorkingState { working needs_input unknown remote }

  """ 更新すると切れる作業中の session。 """
  type CenterUpdateWorkingSession {
    name: String!
    state: CenterUpdateWorkingState!
  }

  """ center の更新の状態（docs/design/center-update-button.md 3.4）。 """
  type CenterUpdate {
    """ 動いている center の版（center を同梱して配っている app の版）。埋め込みの無い center（開発で直に動かす）は「不明」で、available は立たない。 """
    currentVersion: String!
    """ /Applications の bantou-center.app の版。 """
    appVersion: String
    latestVersion: String
    """ 最後に調べた時刻（ISO8601）。 """
    checkedAt: String
    state: CenterUpdateState!
    """ 入れ替えの段階（status.json の state そのまま。無ければ null）。 """
    step: String
    message: String
    canUpdate: Boolean!
    """ canUpdate が false の理由。 """
    canUpdateReason: String
    """ center の host 名。 """
    host: String!
    workingSessions: [CenterUpdateWorkingSession!]!
    """ 今の版より新しい版が分かっている。state が failed / succeeded でも立つ（結果と並べて更新の口を出す）。 """
    available: Boolean!
    """ 結果（state が succeeded / failed）の時刻（ISO8601）。結果が無ければ null。 """
    resultAt: String
  }

  type CenterUpdateStart {
    accepted: Boolean!
  }

  """ center 自身の状態。 """
  type CenterStatus {
    version: String
    """ center が持つ機能の印（C3。少なくとも conversation-v1）。無い center は古い center（docs/design/conversation-view.md 3.3）。 """
    protocolFeatures: [String!]!
    running: Boolean!
    authRequired: Boolean
  }

  """ 承認の状態（docs/design/approval-via-center.md 3.1）。asked → approved / rejected → acted / declined。withdrawn = cap が取り下げ。revoked = 利用者が取り消し。 """
  enum ApprovalStatus {
    asked
    approved
    rejected
    acted
    declined
    withdrawn
    revoked
  }

  """ 確定・取り消しをした client。kind = 鍵の種類（desktop / mcp）、id = 鍵の識別（鍵そのものではない）。 """
  type ApprovalClient {
    kind: String!
    id: String!
  }

  """ 承認の台帳の 1 件。問い・選択肢・対象は center の台帳の原文（画面はこれを出す）。 """
  type Approval {
    id: String!
    """ 問いを出した session。 """
    session: String!
    question: String!
    options: [String!]!
    """ 操作の種類（merge・publish など）。 """
    operation: String!
    """ 対象（repo・branch・commit など。値は文字列）。 """
    target: JSON!
    """ 問い・選択肢・操作・対象の要約値（SHA-256）。 """
    digest: String!
    status: ApprovalStatus!
    askedAt: String!
    """ 確定で選ばれた選択肢。 """
    option: String
    resolvedBy: ApprovalClient
    resolvedAt: String
    revokedBy: ApprovalClient
    revokedAt: String
    withdrawnAt: String
    """ cap の ack（着手 / 拒む）の時刻。 """
    ackedAt: String
    """ cap が拒んだ理由の種類（mismatch / superseded / unclear / safety / blocked）。 """
    declineReason: String
    """ 問いを出した session が消された時刻（無ければ null）。消された session の件は、cap が答える見込みが無い。 """
    sessionGoneAt: String
  }

  """ 問いの増減・状態の変化。reason = 増えた時は asked、ほかは変わった後の状態。 """
  type ApprovalChange {
    reason: ApprovalStatus!
    approval: Approval!
  }

  type AgentPluginEntry {
    pluginId: String!
    enabled: Boolean!
    source: JSON!
    """ 採用前（preparing / failed）は null。 """
    pluginVersion: String
    contractVersion: String
    execution: JSON
    """ ready / preparing / not-installed / failed """
    state: String!
    lastError: String
    """ 採用した版のモデル [{ id, displayName, default? }]（Kuroco の ModelInfo）。default は省略可で 0 件もある。採用前は null。 """
    models: JSON
    """ 採用した版の設定（Kuroco の settings）{ key: { type: string|number|boolean, default?, required? } }。採用前は null。 """
    settingsSchema: JSON
    """ 新しい版の検知の最後の時刻（epoch ms）。未検知・採用前は null。 """
    lastCheckAt: Float
    """ 新しい版を採用できず現行を維持している理由。なければ null。 """
    updateError: String
  }
  type CatalogRef { catalogId: String! revision: Int! }
  type PluginPrepareStatus {
    pluginId: String!
    pluginVersion: String
    """ ready / preparing / failed """
    state: String!
    reason: String
  }
  type AgentPluginCatalogSync {
    server: String!
    """ Server が適用したと返した rev。未返答は null。通知を送っただけでは入らない """
    applied: CatalogRef
    matchesMaster: Boolean!
    """ 最後に通知を送った rev（適用ではない） """
    notified: CatalogRef
    plugins: [PluginPrepareStatus!]!
  }
  type AgentPluginCatalog {
    catalogId: String!
    revision: Int!
    plugins: [AgentPluginEntry!]!
  }
  """ プロジェクトのリポジトリの接続 1 件（秘密の値は含めない）。docs/design/project-repository.md の 4 節 """
  type RepoConnection {
    id: String!
    """ github / gitea """
    kind: String!
    """ 画面に出す名前（Gitea は 利用者@host。GitHub は org の login） """
    label: String!
    baseUrl: String!
    """ リポジトリを作れる owner（Gitea は利用者と、作れる org。GitHub は接続の org だけ） """
    owners: [String!]!
    """ ok / needs-reauth（接続し直しが要る） """
    state: String!
    """ needs-reauth の理由 """
    reason: String
  }
  """ 接続の先のリポジトリ 1 件。defaultBranch は空のリポジトリで null """
  type RemoteRepo {
    owner: String!
    name: String!
    private: Boolean!
    defaultBranch: String
  }
  """ Gitea の接続の結果。接続し直しで前の token を Gitea の側から消せなかった時だけ、remainingToken（その token の名前）と message（消し方）が入る（接続自体は成功） """
  type GiteaConnectResult {
    connection: RepoConnection!
    remainingToken: String
    message: String
  }
  """ 接続を外した結果。remoteToken: deleted = 接続の先の token も消した / remains = 消せず残った（tokenName の物。message に消し方） / none = 消す token が無い。GitHub は接続の先の承認を消せない: remains = center の token は消した（GitHub の側の承認は残る。message に取り消し方。tokenName は無い）/ none = 同じ GitHub の利用者の接続が他に在り、token は center に残した """
  type RepoDisconnectResult {
    id: String!
    removed: Boolean!
    remoteToken: String!
    tokenName: String
    message: String
  }
  """ GitHub App の installation の候補 1 件（GitHub の接続の追加で選ぶ物） """
  type GithubInstallation {
    """ installation の id（数字の文字列） """
    installationId: String!
    """ org（または利用者）の login """
    login: String!
    """ 接続として受けられるか（org で、全リポジトリが対象で、止められていない） """
    acceptable: Boolean!
    """ 受けられない理由（個人の account・「選んだリポジトリだけ」の install・止められた install） """
    reason: String
    """ 既にこの org の接続が在る時、その接続の id（選ぶと、id を保って更新する） """
    connection: String
  }
  """ GitHub の接続の流れ（device flow）の今の状態。秘密の値（token・device code）は含めない。流れは center の memory の中だけに在り、center を再起動すると消える """
  type GithubConnectFlow {
    flowId: String!
    """ waiting = 利用者がまだコードを入れていない / authorized = 承認された（installations から選べる）/ expired = コードの期限切れ / denied = 利用者が断った / failed = 失敗（message に理由） """
    state: String!
    """ 利用者が verificationUri で入れるコード（waiting の間だけ。短い間だけ効く認証の値なので、log・エージェントの会話に残さない） """
    userCode: String
    """ 利用者が自分のブラウザ（center と別の機械でよい）で開く URL（waiting の間だけ） """
    verificationUri: String
    """ epoch ms。waiting = コードの期限 / authorized = 流れを捨てる時刻 / 他 = 状態を残す期限 """
    expiresAt: Float!
    """ org へ GitHub App を入れる画面の URL（入れた後、状態を読み直すと installations に出る） """
    installUrl: String!
    """ 承認した GitHub の利用者の login（authorized の時） """
    login: String
    """ installation の候補（authorized の時だけ。読むたびに GitHub から取り直す） """
    installations: [GithubInstallation!]
    """ expired・denied・failed の理由 """
    message: String
  }
  """ 既に在る GitHub の接続と同じ利用者で見える installation の候補 """
  type GithubInstallations {
    """ 承認した GitHub の利用者の login """
    login: String!
    """ org へ GitHub App を入れる画面の URL（入れた後、読み直すと installations に出る）。null = GitHub App が設定されていない """
    installUrl: String
    installations: [GithubInstallation!]!
  }
`;
